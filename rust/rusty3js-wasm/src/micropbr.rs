//! Rust/WASM SIMD128 Micro-Detail PBR Texture Synthesizer (Kernel #36).
//!
//! Generates 100% seamlessly tileable 4-map PBR suites (`Albedo`, `Tangent-Space Sobel Normal`,
//! `Micro-Roughness`, `Cavity AO`) across 6 architectural & industrial cinema presets, calibrated
//! strictly to Blender Cycles physical albedo discipline (`[0.04..0.82]`) and organic roughness
//! micro-breakup.
//!
//! Zero external crate dependencies; targets `wasm32-unknown-unknown` (`+simd128`) with a flat
//! C ABI over WASM linear memory (`synthesize_micro_pbr`).

use std::slice;

const TAU: f32 = core::f32::consts::TAU;
const INV_U32_MAX_P1: f32 = 1.0 / 4_294_967_296.0;

#[inline(always)]
fn clamp01(v: f32) -> f32 {
    v.clamp(0.0, 1.0)
}

#[inline(always)]
fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[inline(always)]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let denom = edge1 - edge0;
    if denom.abs() < 1e-8 {
        return if x >= edge1 { 1.0 } else { 0.0 };
    }
    let t = ((x - edge0) / denom).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline(always)]
fn float_to_u8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

/// Builds a 4096-entry IEC 61966-2-1 Linear -> sRGB u8 LUT once per synthesis call
/// (eliminating ~3*W*H software `powf` calls in WASM while preserving exact sRGB accuracy).
fn build_linear_to_srgb_lut() -> [u8; 4096] {
    let mut lut = [0u8; 4096];
    for (i, slot) in lut.iter_mut().enumerate() {
        let x = (i as f32) * (1.0 / 4095.0);
        let srgb = if x <= 0.003_130_8 {
            x * 12.92
        } else {
            1.055 * x.powf(1.0 / 2.4) - 0.055
        };
        *slot = float_to_u8(srgb);
    }
    lut
}

#[inline(always)]
fn linear_to_srgb_u8(lut: &[u8; 4096], c: f32) -> u8 {
    let idx = (c.clamp(0.0, 1.0) * 4095.0 + 0.5) as usize;
    lut[idx]
}

#[inline(always)]
fn wrap_period(i: i32, period: i32) -> u32 {
    if (period & (period - 1)) == 0 {
        (i & (period - 1)) as u32
    } else if i >= 0 && i < period {
        i as u32
    } else {
        i.rem_euclid(period) as u32
    }
}

#[inline(always)]
fn hash_u32(mut x: u32) -> u32 {
    x ^= x >> 16;
    x = x.wrapping_mul(0x7feb_352d);
    x ^= x >> 15;
    x = x.wrapping_mul(0x846c_a68b);
    x ^= x >> 16;
    x
}

#[inline(always)]
fn hash_grid(px: u32, py: u32, seed: u32) -> f32 {
    let k = px.wrapping_mul(374_761_393)
        ^ py.wrapping_mul(668_265_263)
        ^ seed.wrapping_mul(1_442_695_041);
    (hash_u32(k) as f32) * INV_U32_MAX_P1
}

#[inline(always)]
fn periodic_hash2(ix: i32, iy: i32, px: i32, py: i32, seed: u32) -> f32 {
    hash_grid(wrap_period(ix, px), wrap_period(iy, py), seed)
}

/// Strictly periodic C2-continuous quintic value noise on the 2D torus `[0, 1)^2`
/// with independent integer lattice periods `(px, py)` for anisotropic grains.
#[inline(always)]
fn periodic_noise2(u: f32, v: f32, px: i32, py: i32, seed: u32) -> f32 {
    let x = u * (px as f32);
    let y = v * (py as f32);
    let ix = x.floor() as i32;
    let iy = y.floor() as i32;
    let fx = x - (ix as f32);
    let fy = y - (iy as f32);
    let sx = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0);
    let sy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0);

    let x0 = wrap_period(ix, px);
    let x1 = if x0 + 1 >= (px as u32) { 0 } else { x0 + 1 };
    let y0 = wrap_period(iy, py);
    let y1 = if y0 + 1 >= (py as u32) { 0 } else { y0 + 1 };

    let n00 = hash_grid(x0, y0, seed);
    let n10 = hash_grid(x1, y0, seed);
    let n01 = hash_grid(x0, y1, seed);
    let n11 = hash_grid(x1, y1, seed);
    let nx0 = n00 + (n10 - n00) * sx;
    let nx1 = n01 + (n11 - n01) * sx;
    nx0 + (nx1 - nx0) * sy
}

/// Strictly periodic anisotropic multi-octave fBM (every octave doubles integer periods).
#[inline(always)]
fn periodic_fbm(
    u: f32,
    v: f32,
    base_px: i32,
    base_py: i32,
    octaves: u32,
    persistence: f32,
    seed: u32,
) -> f32 {
    let mut sum = 0.0f32;
    let mut norm = 0.0f32;
    let mut amp = 1.0f32;
    let mut px = base_px.max(1);
    let mut py = base_py.max(1);
    for o in 0..octaves {
        let s = seed.wrapping_add(o.wrapping_mul(1_013_904_223));
        sum += periodic_noise2(u, v, px, py, s) * amp;
        norm += amp;
        amp *= persistence;
        px = px.saturating_mul(2);
        py = py.saturating_mul(2);
    }
    if norm > 0.0 {
        sum / norm
    } else {
        0.5
    }
}

/// Strictly periodic 2D Voronoi cellular distance field on the torus `[0, 1)^2`.
/// Returns `(f1, f2_minus_f1, cell_id)`.
#[inline(always)]
fn periodic_voronoi(u: f32, v: f32, cx: i32, cy: i32, jitter: f32, seed: u32) -> (f32, f32, f32) {
    let x = u * (cx as f32);
    let y = v * (cy as f32);
    let ix = x.floor() as i32;
    let iy = y.floor() as i32;
    let fx = x - (ix as f32);
    let fy = y - (iy as f32);

    let mut f1 = 10.0f32;
    let mut f2 = 10.0f32;
    let mut best_id = 0.0f32;
    let seed_x = seed.wrapping_add(17);
    let seed_y = seed.wrapping_add(89);
    let seed_id = seed.wrapping_add(233);

    for oy in -1..=1 {
        let gy = wrap_period(iy + oy, cy);
        for ox in -1..=1 {
            let gx = wrap_period(ix + ox, cx);
            let jx = 0.5 + (hash_grid(gx, gy, seed_x) - 0.5) * jitter;
            let jy = 0.5 + (hash_grid(gx, gy, seed_y) - 0.5) * jitter;
            let dx = (ox as f32) + jx - fx;
            let dy = (oy as f32) + jy - fy;
            let d = (dx * dx + dy * dy).sqrt();
            if d < f1 {
                f2 = f1;
                f1 = d;
                best_id = hash_grid(gx, gy, seed_id);
            } else if d < f2 {
                f2 = d;
            }
        }
    }

    (f1, (f2 - f1).max(0.0), best_id)
}

struct SampleOut {
    height: f32,
    r: f32,
    g: f32,
    b: f32,
    roughness: f32,
    base_ao: f32,
}

/// Preset 0: TRAVERTINE_ASHLAR — cut architectural limestone blocks, recessed mortar seams,
/// sedimentary horizontal pores, quarry block tonal variation, and chiseled edge wear.
#[inline(always)]
fn eval_travertine_ashlar(u: f32, v: f32, s: i32, seed: u32) -> SampleOut {
    let rows = 4 * s; // strictly even so half-brick running bond wraps seamlessly
    let cols = 2 * s;

    // Organic subtle hand-dressed edge perturbation along mortar lines
    let edge_warp_x = (periodic_fbm(u, v, 8 * s, 8 * s, 3, 0.5, seed.wrapping_add(11)) - 0.5) * 0.016;
    let edge_warp_y = (periodic_fbm(u, v, 8 * s, 8 * s, 3, 0.5, seed.wrapping_add(29)) - 0.5) * 0.022;

    let ry = (v + edge_warp_y * 0.35) * (rows as f32);
    let row_i = ry.floor() as i32;
    let row_f = ry - (row_i as f32);

    let row_offset = if (row_i & 1) != 0 { 0.5 } else { 0.0 };
    let rx = (u + edge_warp_x * 0.35) * (cols as f32) + row_offset;
    let col_i = rx.floor() as i32;
    let col_f = rx - (col_i as f32);

    // Distance to nearest block border (in normalized block fractions)
    let dx_edge = col_f.min(1.0 - col_f);
    let dy_edge = row_f.min(1.0 - row_f);
    // Normalize vertical/horizontal seam widths to equal physical width (blocks are 2:1)
    let edge_dist = (dx_edge * 2.0).min(dy_edge);

    let chip_noise = periodic_fbm(u, v, 16 * s, 16 * s, 3, 0.55, seed.wrapping_add(47));
    // Hairline precision-cut architectural limestone mortar seam (subtle, never cartoon black!)
    let mortar_half = 0.0085 + (chip_noise - 0.5) * 0.003;
    let bevel_width = 0.019;

    let stone_mask = smoothstep(mortar_half, mortar_half + bevel_width, edge_dist);
    let edge_wear = smoothstep(mortar_half + 0.002, mortar_half + bevel_width * 0.65, edge_dist)
        * (1.0 - smoothstep(mortar_half + bevel_width * 0.65, mortar_half + bevel_width * 1.65, edge_dist));

    // Per-block quarry variation
    let block_var = periodic_hash2(col_i, row_i, cols, rows, seed.wrapping_add(73));
    let block_warm = periodic_hash2(col_i, row_i, cols, rows, seed.wrapping_add(131));

    // Substance Designer Directional Warp + Slope-Blur sedimentary travertine bedding & fine mineral pores
    let warp_u = (periodic_fbm(u, v, 4 * s, 4 * s, 3, 0.5, seed.wrapping_add(173)) - 0.5) * 0.032;
    let strata_warp = (periodic_fbm(u + warp_u, v, 3 * s, 6 * s, 3, 0.5, seed.wrapping_add(199)) - 0.5) * 0.042;
    let u_warped = u + warp_u;
    let v_strata = v + strata_warp;
    let veins = periodic_fbm(u_warped, v_strata, 2 * s, 18 * s, 4, 0.52, seed.wrapping_add(257));
    let macro_cloud = periodic_fbm(u, v, 2 * s, 2 * s, 3, 0.5, seed.wrapping_add(281));
    // Slope-blurred directional mineral pits (subtle elongated millimeters, not dark blobs)
    let pore_a = periodic_fbm(u_warped, v_strata, 10 * s, 44 * s, 3, 0.54, seed.wrapping_add(313));
    let pore_b = periodic_fbm(u_warped + 0.004, v_strata + 0.001, 10 * s, 44 * s, 3, 0.54, seed.wrapping_add(313));
    let pore_field = pore_a.min(pore_b * 0.55 + pore_a * 0.45);
    let micro_grain = periodic_noise2(u, v, 64 * s, 64 * s, seed.wrapping_add(401));
    let fine_speck = periodic_noise2(u, v, 112 * s, 112 * s, seed.wrapping_add(463));

    // Subtle recessed sedimentary travertine micro-cavities
    let pore_cut = smoothstep(0.27, 0.18, pore_field) * stone_mask;
    let block_height_step = (block_var - 0.5) * 0.035;

    // Mortar surface has gritty aggregate height
    let mortar_h = 0.44 + micro_grain * 0.05 + chip_noise * 0.04;
    let stone_h = 0.74 + block_height_step + (veins - 0.5) * 0.065 + (micro_grain - 0.5) * 0.028 - pore_cut * 0.16;
    let height = clamp01(lerp(mortar_h, stone_h, stone_mask));

    // Calibrated Roman travertine linear albedo (subtle natural limestone variance, 30..240 sRGB)
    let base_r = 0.43 + block_var * 0.065 + (block_warm - 0.5) * 0.030 + (veins - 0.5) * 0.075 + (macro_cloud - 0.5) * 0.035 + (fine_speck - 0.5) * 0.018;
    let base_g = 0.385 + block_var * 0.058 + (block_warm - 0.5) * 0.018 + (veins - 0.5) * 0.068 + (macro_cloud - 0.5) * 0.030 + (fine_speck - 0.5) * 0.016;
    let base_b = 0.32 + block_var * 0.048 - (block_warm - 0.5) * 0.012 + (veins - 0.5) * 0.055 + (macro_cloud - 0.5) * 0.025 + (fine_speck - 0.5) * 0.014;

    // Subtle dusty paler edge wear on block chamfers
    let wear_boost = edge_wear * (0.028 + chip_noise * 0.022);
    let stone_r = lerp(base_r + wear_boost, 0.28, pore_cut * 0.42);
    let stone_g = lerp(base_g + wear_boost * 0.94, 0.245, pore_cut * 0.42);
    let stone_b = lerp(base_b + wear_boost * 0.88, 0.205, pore_cut * 0.42);

    // Warm lime-cement mortar (realistic recessed grey-sandstone, never black!)
    let mortar_r = 0.245 + micro_grain * 0.028;
    let mortar_g = 0.228 + micro_grain * 0.025;
    let mortar_b = 0.204 + micro_grain * 0.022;

    let r = lerp(mortar_r, stone_r, stone_mask).clamp(0.06, 0.64);
    let g = lerp(mortar_g, stone_g, stone_mask).clamp(0.06, 0.64);
    let b = lerp(mortar_b, stone_b, stone_mask).clamp(0.06, 0.64);

    // Multi-layer honed stone roughness breakup (satin honed stone 0.40..0.62, pores 0.78, mortar 0.86)
    let smudge = periodic_fbm(u, v, 5 * s, 5 * s, 3, 0.5, seed.wrapping_add(521));
    let stone_rough = 0.44 + (1.0 - veins) * 0.11 + (smudge - 0.5) * 0.12 + (micro_grain - 0.5) * 0.06 + edge_wear * 0.06;
    let stone_rough_pored = lerp(stone_rough, 0.78, pore_cut * 0.65);
    let roughness = lerp(0.84 + (micro_grain - 0.5) * 0.05, stone_rough_pored, stone_mask).clamp(0.28, 0.90);

    let base_ao = (lerp(0.68, 0.98, stone_mask) - pore_cut * 0.18).clamp(0.45, 1.0);

    SampleOut {
        height,
        r,
        g,
        b,
        roughness,
        base_ao,
    }
}

/// Preset 1: BOARD_FORMED_CONCRETE — Tadao Ando museum architectural cast concrete:
/// horizontal timber formwork plank impressions, crisp formwork seams, circular tie-rod
/// cone dimples, and cast aggregate pinholes.
#[inline(always)]
fn eval_board_formed_concrete(u: f32, v: f32, s: i32, seed: u32) -> SampleOut {
    let planks = 6 * s;
    let py_coord = v * (planks as f32);
    let plank_i = py_coord.floor() as i32;
    let plank_f = py_coord - (plank_i as f32);

    let plank_var = periodic_hash2(0, plank_i, 1, planks, seed.wrapping_add(19));
    let plank_shift = periodic_hash2(1, plank_i, 2, planks, seed.wrapping_add(53));

    // Hairline architectural formwork seam between timber boards (subtle realistic impression)
    let seam_edge = plank_f.min(1.0 - plank_f);
    let seam_mask = smoothstep(0.005, 0.022, seam_edge);
    let fin_ridge = smoothstep(0.006, 0.024, seam_edge) * (1.0 - smoothstep(0.024, 0.055, seam_edge));

    // Vertical formwork butt joints staggered per plank
    let cols = 2 * s;
    let butt_offset = if (plank_i & 1) != 0 { 0.5 } else { 0.0 };
    let ux_coord = u * (cols as f32) + butt_offset;
    let col_i = ux_coord.floor() as i32;
    let col_f = ux_coord - (col_i as f32);
    let v_seam_mask = smoothstep(0.004, 0.015, col_f.min(1.0 - col_f));
    let panel_var = periodic_hash2(col_i, plank_i, cols, planks, seed.wrapping_add(97));

    // Directional-Warped subtle cedar formwork grain transferred onto cast concrete
    let warp_u = (periodic_fbm(u, v, 3 * s, 3 * s, 3, 0.5, seed.wrapping_add(127)) - 0.5) * 0.025;
    let grain_warp = (periodic_fbm(u + warp_u, v, 3 * s, 6 * s, 3, 0.5, seed.wrapping_add(149)) - 0.5) * 0.032;
    let wood_imprint = periodic_fbm(
        u + warp_u + plank_shift * 0.5,
        v + grain_warp,
        2 * s,
        36 * s,
        4,
        0.54,
        seed.wrapping_add(211),
    );

    // Realistic architectural tie-rod mortar plugs (tiny 1.6% radius, subtle concrete tone — NEVER cartoon holes!)
    let tie_cols = 2 * s;
    let tie_rows = 2 * s;
    let tx = (u * (tie_cols as f32)).fract() - 0.5;
    let ty = (v * (tie_rows as f32)).fract() - 0.5;
    let tie_dist = (tx * tx + ty * ty).sqrt();
    let tie_r_inner = 0.013;
    let tie_r_outer = 0.023;
    let tie_cone = smoothstep(tie_r_outer, tie_r_inner, tie_dist);
    let tie_lip = smoothstep(tie_r_outer + 0.010, tie_r_outer, tie_dist) * (1.0 - tie_cone);

    // 3-tier aggregate paste: macro curing moisture cloud + meso sand paste + fine pinprick air bubbles
    let macro_cloud = periodic_fbm(u + warp_u, v, 3 * s, 3 * s, 4, 0.52, seed.wrapping_add(283));
    let meso_paste = periodic_fbm(u, v, 14 * s, 14 * s, 3, 0.52, seed.wrapping_add(311));
    let fine_grit = periodic_noise2(u, v, 72 * s, 72 * s, seed.wrapping_add(347));
    let bughole_a = periodic_noise2(u, v, 78 * s, 78 * s, seed.wrapping_add(419));
    let bughole_b = periodic_noise2(u + 0.002, v + 0.003, 78 * s, 78 * s, seed.wrapping_add(419));
    let bughole = smoothstep(0.085, 0.035, bughole_a.min(bughole_b));

    // Combine precision cast heightfield
    let plank_step = (plank_var - 0.5) * 0.042 + (panel_var - 0.5) * 0.018;
    let seam_total = seam_mask * (0.55 + 0.45 * v_seam_mask);
    let base_h = 0.68
        + plank_step
        + (wood_imprint - 0.5) * 0.075
        + fin_ridge * 0.026
        + (macro_cloud - 0.5) * 0.045
        + (meso_paste - 0.5) * 0.035
        + (fine_grit - 0.5) * 0.025
        - bughole * 0.11;
    let h_with_seams = lerp(0.52, base_h, seam_total);
    let height = clamp01(h_with_seams + tie_lip * 0.018 - tie_cone * 0.18);

    // Museum-grade architectural concrete linear albedo (soft calibrated grey-mineral 0.18..0.38)
    let tonal = 0.275
        + (plank_var - 0.5) * 0.032
        + (panel_var - 0.5) * 0.018
        + (macro_cloud - 0.5) * 0.068
        + (meso_paste - 0.5) * 0.032
        + (wood_imprint - 0.5) * 0.026
        + (fine_grit - 0.5) * 0.018;
    let tone_seamed = lerp(0.205, tonal, seam_total);
    let tone_pitted = lerp(tone_seamed, 0.175, bughole * 0.45);
    let tone_final = lerp(tone_pitted, 0.185, tie_cone * 0.62);

    let r = (tone_final * 1.012).clamp(0.06, 0.55);
    let g = (tone_final * 1.000).clamp(0.06, 0.55);
    let b = (tone_final * 0.980).clamp(0.06, 0.55);

    // Realistic cast cement paste multi-layer roughness breakup (0.52..0.86)
    let face_rough = 0.62
        + (1.0 - macro_cloud) * 0.14
        + (meso_paste - 0.5) * 0.09
        + (1.0 - wood_imprint) * 0.06
        + (fine_grit - 0.5) * 0.05;
    let rough_seamed = lerp(0.82, face_rough, seam_total);
    let rough_pitted = lerp(rough_seamed, 0.85, bughole * 0.55);
    let roughness = lerp(rough_pitted, 0.84, tie_cone * 0.65).clamp(0.42, 0.90);

    let base_ao = (lerp(0.76, 0.98, seam_total) - bughole * 0.12 - tie_cone * 0.24).clamp(0.48, 1.0);

    SampleOut {
        height,
        r,
        g,
        b,
        roughness,
        base_ao,
    }
}

/// Preset 2: BRUSHED_TITANIUM — anisotropic fine linear brushed Grade-5 titanium metal grain,
/// subtle rolled-sheet undulation, machined diagonal micro-scratches, satin metallic sheen.
#[inline(always)]
fn eval_brushed_titanium(u: f32, v: f32, s: i32, seed: u32) -> SampleOut {
    // Multi-frequency anisotropic horizontal brushed streaks
    let brush_coarse = periodic_fbm(u, v, 2 * s, 44 * s, 3, 0.55, seed.wrapping_add(13));
    let brush_fine = periodic_fbm(u, v, 4 * s, 112 * s, 3, 0.55, seed.wrapping_add(67));
    let brush_ultra = periodic_noise2(u, v, 8 * s, 192 * s, seed.wrapping_add(137));

    // Subtle low-frequency machined sheet undulation so broad specular reflections breathe organically
    let sheet_wave = periodic_fbm(u, v, 2 * s, 2 * s, 3, 0.5, seed.wrapping_add(191));

    // Strictly periodic diagonal micro-scratches using integer lattice shear (2u + v) and (u - 3v)
    let diag1_u = u * 2.0 + v;
    let diag1_v = u - v * 2.0;
    let scratch1_raw = periodic_noise2(diag1_u, diag1_v, 4 * s, 48 * s, seed.wrapping_add(271));
    let scratch1_mask = periodic_noise2(u, v, 5 * s, 5 * s, seed.wrapping_add(281));
    let scratch1 = smoothstep(0.86, 0.96, scratch1_raw) * smoothstep(0.52, 0.78, scratch1_mask);

    let diag2_u = u - v * 3.0;
    let diag2_v = u * 3.0 + v;
    let scratch2_raw = periodic_noise2(diag2_u, diag2_v, 6 * s, 56 * s, seed.wrapping_add(353));
    let scratch2_mask = periodic_noise2(u, v, 6 * s, 6 * s, seed.wrapping_add(367));
    let scratch2 = smoothstep(0.88, 0.97, scratch2_raw) * smoothstep(0.55, 0.80, scratch2_mask);

    let scratches = (scratch1 + scratch2 * 0.75).clamp(0.0, 1.0);
    let brush = brush_coarse * 0.42 + brush_fine * 0.38 + brush_ultra * 0.20;

    let height = clamp01(
        0.52 + (brush - 0.5) * 0.32 + (sheet_wave - 0.5) * 0.10 - scratches * 0.24,
    );

    // Grade-5 Ti-6Al-4V physical metallic F0 reflectance: warm silver-titanium linear ~(0.54, 0.51, 0.47)
    let metal_mod = 0.90 + brush * 0.18 + (sheet_wave - 0.5) * 0.06 + scratches * 0.08;
    let r = (0.545 * metal_mod).clamp(0.32, 0.64);
    let g = (0.515 * metal_mod).clamp(0.30, 0.62);
    let b = (0.475 * metal_mod).clamp(0.28, 0.59);

    // Satin brushed metallic roughness breakup [0.16 .. 0.36]
    let roughness = (0.19 + (1.0 - brush) * 0.14 + (sheet_wave - 0.5) * 0.04 + scratches * 0.07)
        .clamp(0.14, 0.42);

    let base_ao = (0.86 + brush * 0.14 - scratches * 0.16).clamp(0.65, 1.0);

    SampleOut {
        height,
        r,
        g,
        b,
        roughness,
        base_ao,
    }
}

/// Preset 3: CARBON_FIBER_TWILL — crisp 2x2 diagonal twill woven carbon fiber with domed
/// tow cross-sections, micro-filament striations, anisotropic warp/weft reflectance, and
/// epoxy-resin interstitial valleys.
#[inline(always)]
fn eval_carbon_fiber_twill(u: f32, v: f32, s: i32, seed: u32) -> SampleOut {
    // Strictly multiple of 4 so 2x2 diagonal twill phase (ix + iy) % 4 tiles 100% seamlessly
    let cells = 16 * s;
    let cf = cells as f32;
    let gx = u * cf;
    let gy = v * cf;
    let ix = gx.floor() as i32;
    let iy = gy.floor() as i32;
    let fx = gx - (ix as f32);
    let fy = gy - (iy as f32);

    let phase = (ix + iy).rem_euclid(4);
    let is_warp = phase < 2;

    // Cross-section dome across tow width + gentle longitudinal arch over the under-crossing
    let (across, along, sub_phase) = if is_warp {
        // Warp runs along V, arches across U; 2-cell long span along V (phase 0 -> 1)
        let span = if phase == 0 { fy * 0.5 } else { 0.5 + fy * 0.5 };
        (fx, span, 0.0f32)
    } else {
        // Weft runs along U, arches across V; 2-cell long span along U (phase 2 -> 3)
        let span = if phase == 2 { fx * 0.5 } else { 0.5 + fx * 0.5 };
        (fy, span, 1.0f32)
    };

    // Crisp domed tow profile across width with narrow epoxy gap between neighboring tows
    let across_centered = (across - 0.5).abs() * 2.0; // 0 at tow crown, 1 at tow edge
    let tow_base = (1.0 - across_centered * across_centered).max(0.0);
    let tow_cross = tow_base.sqrt() * (0.76 + 0.24 * tow_base);
    let gap_mask = smoothstep(0.96, 0.78, across_centered);

    // Longitudinal sinusoidal wave as tow rises over two perpendicular tows and dips under
    let arch = (along * core::f32::consts::PI).sin().max(0.0).sqrt();
    let tow_dome = tow_cross * (0.34 + 0.66 * arch) * gap_mask;

    // Fine carbon micro-filament striations aligned strictly along each tow's fiber axis
    let filament = 0.5 + 0.5 * (across * 6.0 * TAU).sin();
    let micro_var = periodic_noise2(u, v, 32 * s, 32 * s, seed.wrapping_add(61));
    let cell_jitter = periodic_hash2(ix, iy, cells, cells, seed.wrapping_add(113));

    let height = clamp01(0.14 + tow_dome * 0.78 + filament * 0.055 * gap_mask + (micro_var - 0.5) * 0.02);

    // Anisotropic warp vs weft light-catch albedo (never crushed below 0.04 linear!)
    let warp_albedo = 0.125 + tow_dome * 0.065 + filament * 0.018 + (cell_jitter - 0.5) * 0.012;
    let weft_albedo = 0.062 + tow_dome * 0.036 + filament * 0.012 + (cell_jitter - 0.5) * 0.008;
    let tow_val = lerp(warp_albedo, weft_albedo, sub_phase);
    let resin_val = 0.042 + micro_var * 0.008;

    let lum = lerp(resin_val, tow_val, gap_mask);
    let r = (lum * 0.96).clamp(0.04, 0.35);
    let g = (lum * 0.99).clamp(0.04, 0.36);
    let b = (lum * 1.05).clamp(0.04, 0.38);

    // Anisotropic roughness under clearcoat: glossy resin pockets, satin-sheen directional tows
    let tow_rough = lerp(0.24, 0.38, sub_phase) + (1.0 - tow_cross) * 0.10 + (1.0 - filament) * 0.05;
    let roughness = lerp(0.16, tow_rough, gap_mask).clamp(0.14, 0.54);

    let base_ao = (0.38 + tow_dome * 0.62).clamp(0.30, 1.0);

    SampleOut {
        height,
        r,
        g,
        b,
        roughness,
        base_ao,
    }
}

/// Preset 4: DARK_WALNUT_WOOD — rich American black walnut hardwood with organic cathedral
/// growth rings, fine longitudinal wood fibers, recessed open vessel pores, and satin oil finish.
#[inline(always)]
fn eval_dark_walnut_wood(u: f32, v: f32, s: i32, seed: u32) -> SampleOut {
    // Substance Designer Directional-Warped fine longitudinal American black walnut grain (NO zebra stripes!)
    let warp_x = (periodic_fbm(u, v, 2 * s, 2 * s, 4, 0.50, seed.wrapping_add(23)) - 0.5) * 0.16;
    let warp_y = (periodic_fbm(u, v, 2 * s, 2 * s, 3, 0.48, seed.wrapping_add(79)) - 0.5) * 0.08;

    // Gentle elongated cathedral ring flow with soft natural wood-fiber dominance
    let cathedral = 0.22 * ((v + warp_y) * (s as f32) * TAU).sin();
    let ring_phase = (u + warp_x) * ((3 * s) as f32) + cathedral;
    let raw_wave = 0.5 + 0.5 * (ring_phase * TAU).sin();
    let growth_ring = raw_wave * 0.55 + raw_wave.sqrt() * 0.45;

    // Fine directional hardwood fibers running cleanly along V (high anisotropy!)
    let fibers_coarse = periodic_fbm(u + warp_x * 0.35, v, 36 * s, 3 * s, 3, 0.54, seed.wrapping_add(163));
    let fibers_fine = periodic_fbm(u + warp_x * 0.20, v, 96 * s, 6 * s, 3, 0.52, seed.wrapping_add(197));
    let fibers = fibers_coarse * 0.58 + fibers_fine * 0.42;
    let heart_var = periodic_fbm(u, v, 3 * s, 2 * s, 3, 0.5, seed.wrapping_add(227));

    // Delicate open walnut vessel pores (fine thin longitudinal dashes, never dark spots)
    let pore_noise = periodic_noise2(u + warp_x * 0.2, v, 72 * s, 10 * s, seed.wrapping_add(307));
    let pore_cluster = periodic_noise2(u, v, 14 * s, 6 * s, seed.wrapping_add(379));
    let open_pore = smoothstep(0.14, 0.055, pore_noise) * smoothstep(0.38, 0.72, pore_cluster);

    let height = clamp01(
        0.64 + (growth_ring - 0.5) * 0.08 + (fibers - 0.5) * 0.10 - open_pore * 0.20,
    );

    // Rich satin American black walnut heartwood (natural ~1.9x wood contrast, zero zebra banding!)
    let late_r = 0.088;
    let late_g = 0.054;
    let late_b = 0.036;
    let early_r = 0.172 + (heart_var - 0.5) * 0.038;
    let early_g = 0.106 + (heart_var - 0.5) * 0.024;
    let early_b = 0.064 + (heart_var - 0.5) * 0.015;

    let band = (growth_ring * 0.48 + fibers * 0.52).clamp(0.0, 1.0);
    let wood_r = lerp(late_r, early_r, band);
    let wood_g = lerp(late_g, early_g, band);
    let wood_b = lerp(late_b, early_b, band);

    // Subtle recessed walnut pores
    let r = lerp(wood_r, 0.055, open_pore * 0.42).clamp(0.045, 0.45);
    let g = lerp(wood_g, 0.042, open_pore * 0.42).clamp(0.040, 0.35);
    let b = lerp(wood_b, 0.034, open_pore * 0.42).clamp(0.032, 0.28);

    // Hand-rubbed Danish oil satin roughness breakup (0.24..0.58)
    let oil_smudge = periodic_fbm(u, v, 4 * s, 4 * s, 3, 0.5, seed.wrapping_add(443));
    let satin = 0.30 + band * 0.10 + (1.0 - fibers) * 0.08 + (oil_smudge - 0.5) * 0.09;
    let roughness = lerp(satin, 0.66, open_pore * 0.65).clamp(0.22, 0.80);

    let base_ao = (0.88 + growth_ring * 0.08 - open_pore * 0.20).clamp(0.45, 1.0);

    SampleOut {
        height,
        r,
        g,
        b,
        roughness,
        base_ao,
    }
}

/// Preset 5: HAMMERED_ANTIQUE_BRONZE — artisan Voronoi hand-forged hammered metal dimples,
/// burnished raised bronze ridges, aged umber cups, and oxidized verdigris patina tucked
/// selectively into deep forging crevices.
#[inline(always)]
fn eval_hammered_antique_bronze(u: f32, v: f32, s: i32, seed: u32) -> SampleOut {
    // Fine artisan hand-peened bronze (subtle shallow hammered facets + Directional-Warped micro-polish — NO giant bubbles!)
    let cells = 18 * s;
    let warp_u = (periodic_fbm(u, v, 4 * s, 4 * s, 3, 0.5, seed.wrapping_add(17)) - 0.5) * 0.022;
    let warp_v = (periodic_fbm(u, v, 4 * s, 4 * s, 3, 0.5, seed.wrapping_add(59)) - 0.5) * 0.022;
    let (f1, edge_dist, cell_id) = periodic_voronoi(u + warp_u, v + warp_v, cells, cells, 0.80, seed.wrapping_add(31));
    let (f1_sub, _, _) = periodic_voronoi(u + warp_u, v + warp_v, cells * 2, cells * 2, 0.76, seed.wrapping_add(157));

    // Gentle shallow hammered facet (real hand-beaten metalwork has subtle 0.2mm dimples, not deep craters)
    let cup_t = (f1 / 0.72).clamp(0.0, 1.0);
    let cup = cup_t * cup_t;
    let ridge = smoothstep(0.14, 0.0, edge_dist);
    let sub_t = (f1_sub / 0.74).clamp(0.0, 1.0);
    let sub_peen = sub_t * sub_t;

    // Fine directional satin hand-buffing + subtle aged patina cloud
    let brush = periodic_fbm(u + warp_u, v, 4 * s, 48 * s, 3, 0.54, seed.wrapping_add(211));
    let patina_cloud = periodic_fbm(u, v, 4 * s, 4 * s, 4, 0.54, seed.wrapping_add(241));
    let metal_grit = periodic_noise2(u, v, 64 * s, 64 * s, seed.wrapping_add(331));

    let inv_cup = (1.0 - cup).max(0.0);
    let crevice_weight = inv_cup * inv_cup * (1.0 - ridge * 0.85);
    let patina_mask = smoothstep(0.56, 0.82, patina_cloud + crevice_weight * 0.22 - ridge * 0.20)
        * smoothstep(0.16, 0.62, crevice_weight);

    let height = clamp01(
        0.48 + cup * 0.16 + ridge * 0.045 + (sub_peen - 0.5) * 0.04 + (brush - 0.5) * 0.05 + (metal_grit - 0.5) * 0.025
            - patina_mask * 0.03,
    );

    // Physical architectural antique bronze F0 reflectance: refined burnished bronze with subtle aged variation
    let burnish = (0.45 + cup * 0.25 + ridge * 0.22 + (brush - 0.5) * 0.14 + (cell_id - 0.5) * 0.08).clamp(0.0, 1.0);
    let bronze_r = lerp(0.32, 0.54, burnish);
    let bronze_g = lerp(0.22, 0.385, burnish);
    let bronze_b = lerp(0.13, 0.225, burnish);

    // Subtle warm-umber & faint oxidized bronze tarnish in deep micro-recesses
    let patina_r = 0.19 + patina_cloud * 0.04;
    let patina_g = 0.235 + patina_cloud * 0.05;
    let patina_b = 0.185 + patina_cloud * 0.04;

    let r = lerp(bronze_r, patina_r, patina_mask * 0.34).clamp(0.08, 0.64);
    let g = lerp(bronze_g, patina_g, patina_mask * 0.34).clamp(0.08, 0.60);
    let b = lerp(bronze_b, patina_b, patina_mask * 0.34).clamp(0.06, 0.50);

    // Refined metallic roughness breakup (satin hand-finished bronze 0.24..0.52)
    let metal_rough = lerp(0.42, 0.23, burnish) + (1.0 - brush) * 0.06 + (patina_cloud - 0.5) * 0.08 + (metal_grit - 0.5) * 0.04;
    let roughness = lerp(metal_rough, 0.64, patina_mask * 0.55).clamp(0.20, 0.78);

    let base_ao = (0.80 + cup * 0.14 + ridge * 0.06 - patina_mask * 0.10).clamp(0.55, 1.0);

    SampleOut {
        height,
        r,
        g,
        b,
        roughness,
        base_ao,
    }
}

#[inline(always)]
fn eval_preset(preset_id: u32, u: f32, v: f32, scale_int: i32, seed: u32) -> SampleOut {
    match preset_id {
        0 => eval_travertine_ashlar(u, v, scale_int, seed),
        1 => eval_board_formed_concrete(u, v, scale_int, seed),
        2 => eval_brushed_titanium(u, v, scale_int, seed),
        3 => eval_carbon_fiber_twill(u, v, scale_int, seed),
        4 => eval_dark_walnut_wood(u, v, scale_int, seed),
        _ => eval_hammered_antique_bronze(u, v, scale_int, seed),
    }
}

#[inline(always)]
fn preset_cavity_gain(preset_id: u32) -> f32 {
    match preset_id {
        0 => 2.2, // TRAVERTINE_ASHLAR
        1 => 2.3, // BOARD_FORMED_CONCRETE
        2 => 1.1, // BRUSHED_TITANIUM
        3 => 2.1, // CARBON_FIBER_TWILL
        4 => 1.9, // DARK_WALNUT_WOOD
        _ => 2.2, // HAMMERED_ANTIQUE_BRONZE
    }
}

/// Scalar wrapped 3x3 Sobel normal + multi-scale Laplacian cavity AO kernel for one texel.
#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn write_normal_and_ao_pixel(
    x: usize,
    y: usize,
    width: usize,
    height: usize,
    r2: usize,
    scale_x: f32,
    scale_y: f32,
    cavity_gain: f32,
    heights: &[f32],
    base_aos: &[f32],
    normal_out: &mut [u8],
    ao_out: &mut [u8],
) {
    let ym = if y == 0 { height - 1 } else { y - 1 };
    let yp = if y + 1 == height { 0 } else { y + 1 };
    let xm = if x == 0 { width - 1 } else { x - 1 };
    let xp = if x + 1 == width { 0 } else { x + 1 };

    let row_m = ym * width;
    let row_c = y * width;
    let row_p = yp * width;

    let tl = heights[row_m + xm];
    let tc = heights[row_m + x];
    let tr = heights[row_m + xp];
    let ml = heights[row_c + xm];
    let hc = heights[row_c + x];
    let mr = heights[row_c + xp];
    let bl = heights[row_p + xm];
    let bc = heights[row_p + x];
    let br = heights[row_p + xp];

    let gx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
    let gy = (bl + 2.0 * bc + br) - (tl + 2.0 * tc + tr);

    let nx_raw = -gx * scale_x;
    let ny_raw = -gy * scale_y;
    let inv_len = 1.0 / (nx_raw * nx_raw + ny_raw * ny_raw + 1.0).sqrt();
    let nx = nx_raw * inv_len;
    let ny = ny_raw * inv_len;
    let nz = inv_len;

    let idx = row_c + x;
    let o = idx * 4;
    normal_out[o] = float_to_u8(nx * 0.5 + 0.5);
    normal_out[o + 1] = float_to_u8(ny * 0.5 + 0.5);
    normal_out[o + 2] = float_to_u8(nz * 0.5 + 0.5);
    normal_out[o + 3] = 255;

    // Multi-radius wrapped Laplacian cavity depression
    let ym2 = (y + height - r2) % height;
    let yp2 = (y + r2) % height;
    let xm2 = (x + width - r2) % width;
    let xp2 = (x + r2) % width;

    let avg_r1 = (tl + tc + tr + ml + mr + bl + bc + br) * 0.125;
    let avg_r2 = (heights[ym2 * width + x]
        + heights[yp2 * width + x]
        + heights[row_c + xm2]
        + heights[row_c + xp2]
        + heights[ym2 * width + xm2]
        + heights[ym2 * width + xp2]
        + heights[yp2 * width + xm2]
        + heights[yp2 * width + xp2])
        * 0.125;

    let avg_local = avg_r1 * 0.6 + avg_r2 * 0.4;
    let depression = (avg_local - hc).max(0.0);
    let cavity = (1.0 - depression * cavity_gain).clamp(0.28, 1.0);
    let ao_u8 = float_to_u8((base_aos[idx] * cavity).clamp(0.18, 1.0));

    ao_out[o] = ao_u8;
    ao_out[o + 1] = ao_u8;
    ao_out[o + 2] = ao_u8;
    ao_out[o + 3] = 255;
}

/// WASM SIMD128 (`f32x4`) accelerated interior Sobel + Laplacian row pass.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[allow(clippy::too_many_arguments)]
fn derive_normals_and_cavity_ao_simd(
    width: usize,
    height: usize,
    r2: usize,
    scale_x: f32,
    scale_y: f32,
    cavity_gain: f32,
    heights: &[f32],
    base_aos: &[f32],
    normal_out: &mut [u8],
    ao_out: &mut [u8],
) {
    use core::arch::wasm32::*;

    let v_two = f32x4_splat(2.0);
    let v_one = f32x4_splat(1.0);
    let v_zero = f32x4_splat(0.0);
    let v_half = f32x4_splat(0.5);
    let v_eighth = f32x4_splat(0.125);
    let v_w1 = f32x4_splat(0.6);
    let v_w2 = f32x4_splat(0.4);
    let v_nsx = f32x4_splat(-scale_x);
    let v_nsy = f32x4_splat(-scale_y);
    let v_cg = f32x4_splat(cavity_gain);
    let v_cav_min = f32x4_splat(0.28);
    let v_ao_min = f32x4_splat(0.18);

    for y in 0..height {
        let ym = if y == 0 { height - 1 } else { y - 1 };
        let yp = if y + 1 == height { 0 } else { y + 1 };
        let ym2 = (y + height - r2) % height;
        let yp2 = (y + r2) % height;

        let row_m = ym * width;
        let row_c = y * width;
        let row_p = yp * width;
        let row_m2 = ym2 * width;
        let row_p2 = yp2 * width;

        // Handle wrapped left border [0 .. r2)
        let left_end = r2.min(width);
        for x in 0..left_end {
            write_normal_and_ao_pixel(
                x, y, width, height, r2, scale_x, scale_y, cavity_gain,
                heights, base_aos, normal_out, ao_out,
            );
        }

        // Vectorized interior [r2 .. width - r2) processing 4 pixels per iteration
        let right_start = width.saturating_sub(r2);
        let mut x = left_end;
        while x + 4 <= right_start {
            unsafe {
                let p_m = heights.as_ptr().add(row_m + x);
                let p_c = heights.as_ptr().add(row_c + x);
                let p_p = heights.as_ptr().add(row_p + x);
                let p_m2 = heights.as_ptr().add(row_m2 + x);
                let p_p2 = heights.as_ptr().add(row_p2 + x);

                let tl = v128_load(p_m.sub(1) as *const v128);
                let tc = v128_load(p_m as *const v128);
                let tr = v128_load(p_m.add(1) as *const v128);

                let ml = v128_load(p_c.sub(1) as *const v128);
                let hc = v128_load(p_c as *const v128);
                let mr = v128_load(p_c.add(1) as *const v128);

                let bl = v128_load(p_p.sub(1) as *const v128);
                let bc = v128_load(p_p as *const v128);
                let br = v128_load(p_p.add(1) as *const v128);

                let gx = f32x4_sub(
                    f32x4_add(f32x4_add(tr, f32x4_mul(v_two, mr)), br),
                    f32x4_add(f32x4_add(tl, f32x4_mul(v_two, ml)), bl),
                );
                let gy = f32x4_sub(
                    f32x4_add(f32x4_add(bl, f32x4_mul(v_two, bc)), br),
                    f32x4_add(f32x4_add(tl, f32x4_mul(v_two, tc)), tr),
                );

                let nx_raw = f32x4_mul(gx, v_nsx);
                let ny_raw = f32x4_mul(gy, v_nsy);
                let len = f32x4_sqrt(f32x4_add(
                    f32x4_add(f32x4_mul(nx_raw, nx_raw), f32x4_mul(ny_raw, ny_raw)),
                    v_one,
                ));
                let inv_len = f32x4_div(v_one, len);

                let nx_enc = f32x4_add(f32x4_mul(f32x4_mul(nx_raw, inv_len), v_half), v_half);
                let ny_enc = f32x4_add(f32x4_mul(f32x4_mul(ny_raw, inv_len), v_half), v_half);
                let nz_enc = f32x4_add(f32x4_mul(inv_len, v_half), v_half);

                // Multi-radius Laplacian cavity AO
                let s_r1 = f32x4_add(
                    f32x4_add(f32x4_add(tl, tc), f32x4_add(tr, ml)),
                    f32x4_add(f32x4_add(mr, bl), f32x4_add(bc, br)),
                );
                let avg_r1 = f32x4_mul(s_r1, v_eighth);

                let r2_n = v128_load(p_m2 as *const v128);
                let r2_s = v128_load(p_p2 as *const v128);
                let r2_w = v128_load(p_c.sub(r2) as *const v128);
                let r2_e = v128_load(p_c.add(r2) as *const v128);
                let r2_nw = v128_load(p_m2.sub(r2) as *const v128);
                let r2_ne = v128_load(p_m2.add(r2) as *const v128);
                let r2_sw = v128_load(p_p2.sub(r2) as *const v128);
                let r2_se = v128_load(p_p2.add(r2) as *const v128);

                let s_r2 = f32x4_add(
                    f32x4_add(f32x4_add(r2_n, r2_s), f32x4_add(r2_w, r2_e)),
                    f32x4_add(f32x4_add(r2_nw, r2_ne), f32x4_add(r2_sw, r2_se)),
                );
                let avg_r2 = f32x4_mul(s_r2, v_eighth);

                let avg_local = f32x4_add(f32x4_mul(avg_r1, v_w1), f32x4_mul(avg_r2, v_w2));
                let dep = f32x4_max(f32x4_sub(avg_local, hc), v_zero);
                let cav = f32x4_min(f32x4_max(f32x4_sub(v_one, f32x4_mul(dep, v_cg)), v_cav_min), v_one);

                let b_ao = v128_load(base_aos.as_ptr().add(row_c + x) as *const v128);
                let fin_ao = f32x4_min(f32x4_max(f32x4_mul(b_ao, cav), v_ao_min), v_one);

                let mut nx_arr = [0.0f32; 4];
                let mut ny_arr = [0.0f32; 4];
                let mut nz_arr = [0.0f32; 4];
                let mut ao_arr = [0.0f32; 4];
                v128_store(nx_arr.as_mut_ptr() as *mut v128, nx_enc);
                v128_store(ny_arr.as_mut_ptr() as *mut v128, ny_enc);
                v128_store(nz_arr.as_mut_ptr() as *mut v128, nz_enc);
                v128_store(ao_arr.as_mut_ptr() as *mut v128, fin_ao);

                for lane in 0..4 {
                    let o = (row_c + x + lane) * 4;
                    normal_out[o] = float_to_u8(nx_arr[lane]);
                    normal_out[o + 1] = float_to_u8(ny_arr[lane]);
                    normal_out[o + 2] = float_to_u8(nz_arr[lane]);
                    normal_out[o + 3] = 255;

                    let ao_b = float_to_u8(ao_arr[lane]);
                    ao_out[o] = ao_b;
                    ao_out[o + 1] = ao_b;
                    ao_out[o + 2] = ao_b;
                    ao_out[o + 3] = 255;
                }
            }
            x += 4;
        }

        // Tail interior + wrapped right border
        while x < width {
            write_normal_and_ao_pixel(
                x, y, width, height, r2, scale_x, scale_y, cavity_gain,
                heights, base_aos, normal_out, ao_out,
            );
            x += 1;
        }
    }
}

/// Synthesizes seamlessly tileable micro-detail PBR texture maps (Albedo, Normal, Roughness, Cavity AO).
///
/// Material preset IDs:
///   0 = TRAVERTINE_ASHLAR (cut architectural stone blocks, recessed dark mortar seams, sedimentary horizontal pores, edge wear)
///   1 = BOARD_FORMED_CONCRETE (Tadao Ando cast concrete: horizontal timber plank impressions, formwork seams, tie-rod dimples, aggregate pores)
///   2 = BRUSHED_TITANIUM (anisotropic fine linear brushed metal grain, subtle machined micro-scratches, satin sheen)
///   3 = CARBON_FIBER_TWILL (crisp 2x2 diagonal woven carbon twill normals + specular anisotropy)
///   4 = DARK_WALNUT_WOOD (organic wood grain rings, fine longitudinal wood fibers & open pores, satin oil roughness)
///   5 = HAMMERED_ANTIQUE_BRONZE (artisan Voronoi hammered metal dimples + oxidized patina tucked in crevices)
///
/// Outputs (each `width * height * 4` bytes, RGBA8):
///   `albedo_out`, `normal_out` (tangent-space XYZ packed in RGB, A=255),
///   `roughness_out` (grayscale in RGB, A=255), `ao_out` (cavity AO grayscale in RGB, A=255).
/// Returns: `1` on success, `0` on invalid input.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn synthesize_micro_pbr(
    preset_id: u32,
    width: u32,
    height: u32,
    seed: u32,
    detail_scale: f32,
    normal_strength: f32,
    albedo_out: *mut u8,
    normal_out: *mut u8,
    roughness_out: *mut u8,
    ao_out: *mut u8,
) -> u32 {
    if preset_id > 5
        || width < 2
        || height < 2
        || width > 4096
        || height > 4096
        || !detail_scale.is_finite()
        || !normal_strength.is_finite()
        || albedo_out.is_null()
        || normal_out.is_null()
        || roughness_out.is_null()
        || ao_out.is_null()
    {
        return 0;
    }

    let w = width as usize;
    let h = height as usize;
    let total = match w.checked_mul(h) {
        Some(v) => v,
        None => return 0,
    };
    let byte_len = match total.checked_mul(4) {
        Some(v) => v,
        None => return 0,
    };

    let albedo = unsafe { slice::from_raw_parts_mut(albedo_out, byte_len) };
    let normal = unsafe { slice::from_raw_parts_mut(normal_out, byte_len) };
    let roughness = unsafe { slice::from_raw_parts_mut(roughness_out, byte_len) };
    let ao = unsafe { slice::from_raw_parts_mut(ao_out, byte_len) };

    let scale_int = (detail_scale.max(0.5).round() as i32).clamp(1, 16);
    let strength = normal_strength.max(0.0);

    let mut heights = vec![0.0f32; total];
    let mut base_aos = vec![1.0f32; total];

    let srgb_lut = build_linear_to_srgb_lut();
    let inv_w = 1.0 / (w as f32);
    let inv_h = 1.0 / (h as f32);

    // Pass 1: Strictly periodic heightfield, calibrated linear->sRGB albedo, micro-roughness, base AO
    for y in 0..h {
        let v = (y as f32) * inv_h;
        let row_off = y * w;
        for x in 0..w {
            let u = (x as f32) * inv_w;
            let idx = row_off + x;
            let o = idx * 4;

            let sample = eval_preset(preset_id, u, v, scale_int, seed);
            heights[idx] = sample.height;
            base_aos[idx] = sample.base_ao;

            albedo[o] = linear_to_srgb_u8(&srgb_lut, sample.r);
            albedo[o + 1] = linear_to_srgb_u8(&srgb_lut, sample.g);
            albedo[o + 2] = linear_to_srgb_u8(&srgb_lut, sample.b);
            albedo[o + 3] = 255;

            let rb = float_to_u8(sample.roughness);
            roughness[o] = rb;
            roughness[o + 1] = rb;
            roughness[o + 2] = rb;
            roughness[o + 3] = 255;
        }
    }

    // Pass 2: Wrapped 3x3 Sobel Tangent-Space Normal + Multi-Radius Laplacian Cavity AO
    let scale_x = strength * 0.5 * ((w as f32) / 256.0).sqrt().clamp(0.5, 2.0);
    let scale_y = strength * 0.5 * ((h as f32) / 256.0).sqrt().clamp(0.5, 2.0);
    let r2 = (w.min(h) / 128).clamp(2, 6);
    let cavity_gain = preset_cavity_gain(preset_id);

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        derive_normals_and_cavity_ao_simd(
            w,
            h,
            r2,
            scale_x,
            scale_y,
            cavity_gain,
            &heights,
            &base_aos,
            normal,
            ao,
        );
    }

    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        for y in 0..h {
            for x in 0..w {
                write_normal_and_ao_pixel(
                    x,
                    y,
                    w,
                    h,
                    r2,
                    scale_x,
                    scale_y,
                    cavity_gain,
                    &heights,
                    &base_aos,
                    normal,
                    ao,
                );
            }
        }
    }

    1
}
