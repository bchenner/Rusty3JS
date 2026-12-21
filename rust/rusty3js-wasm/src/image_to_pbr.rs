//! Rust/WASM Chord-Inspired Photo-to-PBR Material Decomposer (Kernel #37).
//!
//! Converts any raw RGB photograph or AI-generated image into a seamlessly tileable
//! 5-map studio PBR bundle:
//! 1. `albedo`    — Multi-scale Retinex/box delighted & physically calibrated sRGB albedo
//!                  (clamping dielectrics to `[30..240]` sRGB while preserving metallic F0)
//! 2. `normal`    — Toroidally wrapped multi-scale 3×3 Scharr + 5×5 meso-slope tangent normal
//!                  encoded in OpenGL tangent space `(nx*0.5+0.5, ny*0.5+0.5, nz*0.5+0.5)`
//! 3. `roughness` — Frequency-energy micro-contrast + cavity dampness roughness calibrated
//!                  around `roughness_base ± roughness_variance` strictly inside `[0.06..0.92]`
//! 4. `ao`        — 8-direction, 4-step toroidal horizon-based cavity ambient occlusion (HBAO)
//! 5. `height`    — Multi-band high-pass + mid-band normalized relief map `[0..255]`
//!
//! Zero external crate dependencies; targets `wasm32-unknown-unknown` (`+simd128`) with a flat
//! C ABI over WASM linear memory (`decompose_image_to_pbr`).

use std::slice;

const SQRT_2: f32 = core::f32::consts::SQRT_2;

/// 8 compass directions `(dx, dy, step_euclidean_length)` for horizon-based cavity AO.
const COMPASS_DIRS: [(i32, i32, f32); 8] = [
    (1, 0, 1.0),
    (1, 1, SQRT_2),
    (0, 1, 1.0),
    (-1, 1, SQRT_2),
    (-1, 0, 1.0),
    (-1, -1, SQRT_2),
    (0, -1, 1.0),
    (1, -1, SQRT_2),
];

#[inline(always)]
fn float_to_u8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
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
fn wrap_coord(v: i32, len: usize) -> usize {
    v.rem_euclid(len as i32) as usize
}

/// Builds a 256-entry IEC 61966-2-1 sRGB u8 -> Linear f32 LUT.
fn build_srgb_to_linear_lut() -> [f32; 256] {
    let mut lut = [0.0f32; 256];
    let mut i = 0;
    while i < 256 {
        let s = (i as f32) * (1.0 / 255.0);
        lut[i] = if s <= 0.04045 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        };
        i += 1;
    }
    lut
}

/// Builds a 4096-entry IEC 61966-2-1 Linear f32 -> sRGB u8 LUT.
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

/// Physical dielectric sRGB calibration into `[30..240]` with soft toe/shoulder roll-off
/// so dark crevices and bright micro-highlights preserve subtle tonal gradation.
#[inline(always)]
fn calibrate_dielectric_srgb(v: f32) -> u8 {
    let c = if v < 38.0 {
        30.0 + (v * (1.0 / 38.0)) * 8.0
    } else if v > 232.0 {
        232.0 + ((v - 232.0) * (1.0 / 23.0)) * 8.0
    } else {
        v
    };
    (c.clamp(30.0, 240.0) + 0.5) as u8
}

#[inline(always)]
fn sample_index_1d(k: isize, len: isize, wrap: bool) -> usize {
    if wrap {
        k.rem_euclid(len) as usize
    } else {
        k.clamp(0, len - 1) as usize
    }
}

/// O(W*H) separable box blur (horizontal then vertical) using `f64` sliding accumulators
/// for drift-free bit/numerical equivalence with JavaScript `Float64` arithmetic.
#[allow(clippy::too_many_arguments)]
fn box_blur_1pass(
    src: &[f32],
    tmp: &mut [f32],
    dst: &mut [f32],
    col_sum: &mut [f64],
    w: usize,
    h: usize,
    radius: usize,
    wrap: bool,
) {
    let r = radius.max(1) as isize;
    let wi = w as isize;
    let hi = h as isize;
    let inv_win = 1.0 / ((2 * r + 1) as f64);

    // Horizontal pass: src -> tmp
    for y in 0..h {
        let row = y * w;
        let mut sum = 0.0f64;
        for k in -r..=r {
            let sx = sample_index_1d(k, wi, wrap);
            sum += src[row + sx] as f64;
        }
        tmp[row] = (sum * inv_win) as f32;

        for x in 1..w {
            let xi = x as isize;
            let left = sample_index_1d(xi - r - 1, wi, wrap);
            let right = sample_index_1d(xi + r, wi, wrap);
            sum += (src[row + right] as f64) - (src[row + left] as f64);
            tmp[row + x] = (sum * inv_win) as f32;
        }
    }

    // Vertical pass: tmp -> dst (row-major sequential access via `col_sum`)
    col_sum.fill(0.0);
    for k in -r..=r {
        let sy = sample_index_1d(k, hi, wrap);
        let srow = sy * w;
        for x in 0..w {
            col_sum[x] += tmp[srow + x] as f64;
        }
    }
    for x in 0..w {
        dst[x] = (col_sum[x] * inv_win) as f32;
    }

    for y in 1..h {
        let yi = y as isize;
        let top = sample_index_1d(yi - r - 1, hi, wrap);
        let bot = sample_index_1d(yi + r, hi, wrap);
        let trow = top * w;
        let brow = bot * w;
        let drow = y * w;
        for x in 0..w {
            col_sum[x] += (tmp[brow + x] as f64) - (tmp[trow + x] as f64);
            dst[drow + x] = (col_sum[x] * inv_win) as f32;
        }
    }
}

/// 2-pass separable box blur approximating a smooth Bartlett/Gaussian low-pass filter.
#[allow(clippy::too_many_arguments)]
fn box_blur_2pass(
    src: &[f32],
    pass1: &mut [f32],
    tmp: &mut [f32],
    dst: &mut [f32],
    col_sum: &mut [f64],
    w: usize,
    h: usize,
    radius: usize,
    wrap: bool,
) {
    box_blur_1pass(src, tmp, pass1, col_sum, w, h, radius, wrap);
    box_blur_1pass(pass1, tmp, dst, col_sum, w, h, radius, wrap);
}

#[inline(always)]
fn roughness_class_weights(material_class: u32) -> (f32, f32) {
    match material_class {
        0 => (0.55, 0.45), // STONE
        1 => (0.50, 0.50), // WOOD
        2 => (0.60, 0.40), // METAL
        3 => (0.65, 0.35), // FABRIC
        4 => (0.70, 0.30), // PLASTIC
        _ => (0.55, 0.45), // ORGANIC
    }
}

/// Decomposes any raw RGBA8 photograph or AI-generated image into a 5-map studio PBR bundle:
/// Albedo (delighted & physically calibrated), Tangent Normal (multi-scale Scharr),
/// Roughness (frequency-energy + cavity dampness), Cavity AO (8-direction HBAO), and Height.
///
/// Material class IDs:
///   `0` = STONE, `1` = WOOD, `2` = METAL, `3` = FABRIC, `4` = PLASTIC, `5` = ORGANIC.
///
/// Returns `1` on success, `0` on invalid arguments.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn decompose_image_to_pbr(
    src_rgba_ptr: *const u8,
    width: u32,
    height: u32,
    material_class: u32,
    make_seamless: u32,
    delight_strength: f32,
    normal_strength: f32,
    roughness_base: f32,
    roughness_variance: f32,
    out_albedo_ptr: *mut u8,
    out_normal_ptr: *mut u8,
    out_roughness_ptr: *mut u8,
    out_ao_ptr: *mut u8,
    out_height_ptr: *mut u8,
) -> i32 {
    if material_class > 5
        || width < 2
        || height < 2
        || width > 4096
        || height > 4096
        || !delight_strength.is_finite()
        || !normal_strength.is_finite()
        || !roughness_base.is_finite()
        || !roughness_variance.is_finite()
        || src_rgba_ptr.is_null()
        || out_albedo_ptr.is_null()
        || out_normal_ptr.is_null()
        || out_roughness_ptr.is_null()
        || out_ao_ptr.is_null()
        || out_height_ptr.is_null()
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

    let src = unsafe { slice::from_raw_parts(src_rgba_ptr, byte_len) };
    let out_albedo = unsafe { slice::from_raw_parts_mut(out_albedo_ptr, byte_len) };
    let out_normal = unsafe { slice::from_raw_parts_mut(out_normal_ptr, byte_len) };
    let out_roughness = unsafe { slice::from_raw_parts_mut(out_roughness_ptr, byte_len) };
    let out_ao = unsafe { slice::from_raw_parts_mut(out_ao_ptr, byte_len) };
    let out_height = unsafe { slice::from_raw_parts_mut(out_height_ptr, byte_len) };

    let delight = delight_strength.clamp(0.0, 1.0);
    let n_strength = normal_strength.clamp(0.0, 16.0);
    let r_base = roughness_base.clamp(0.05, 0.95);
    let r_var = roughness_variance.clamp(0.0, 0.45);
    let seamless = make_seamless != 0;
    let is_metal = material_class == 2;
    let min_dim = w.min(h);

    let srgb_to_lin = build_srgb_to_linear_lut();
    let lin_to_srgb = build_linear_to_srgb_lut();

    // 1. Decode input RGBA8 into linear RGB + Rec.709 linear luminance
    let mut lin_r = vec![0.0f32; total];
    let mut lin_g = vec![0.0f32; total];
    let mut lin_b = vec![0.0f32; total];
    let mut lum = vec![0.0f32; total];

    for i in 0..total {
        let o = i * 4;
        let r = srgb_to_lin[src[o] as usize];
        let g = srgb_to_lin[src[o + 1] as usize];
        let b = srgb_to_lin[src[o + 2] as usize];
        lin_r[i] = r;
        lin_g[i] = g;
        lin_b[i] = b;
        lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }

    let mut scratch_a = vec![0.0f32; total];
    let mut scratch_b = vec![0.0f32; total];
    let mut scratch_c = vec![0.0f32; total];
    let mut col_sum = vec![0.0f64; w];

    // 2. Multi-Scale Retinex / Box Delighting in linear luminance space
    if delight > 1e-4 {
        let r_coarse = (min_dim / 12).max(4);
        let r_wide = (min_dim / 6).max(6);

        box_blur_2pass(
            &lum,
            &mut scratch_a,
            &mut scratch_b,
            &mut scratch_c,
            &mut col_sum,
            w,
            h,
            r_coarse,
            false,
        );

        let mut illum_wide = vec![0.0f32; total];
        box_blur_2pass(
            &lum,
            &mut scratch_a,
            &mut scratch_b,
            &mut illum_wide,
            &mut col_sum,
            w,
            h,
            r_wide,
            false,
        );

        let mut log_sum = 0.0f64;
        for i in 0..total {
            let ill = scratch_c[i] * 0.75 + illum_wide[i] * 0.25;
            illum_wide[i] = ill;
            log_sum += (ill.max(0.005) as f64).ln();
        }
        let ref_lum = (log_sum / (total as f64)).exp() as f32;

        for i in 0..total {
            let denom = illum_wide[i].max(0.005);
            let ratio = (ref_lum / denom).clamp(0.06, 16.0);
            let gain = ratio.powf(delight);
            lin_r[i] = (lin_r[i] * gain).clamp(0.0, 1.0);
            lin_g[i] = (lin_g[i] * gain).clamp(0.0, 1.0);
            lin_b[i] = (lin_b[i] * gain).clamp(0.0, 1.0);
        }
    }

    // 3. Optional Seamless Toroidal Synthesis: separable half-shift smoothstep cross-fade
    if seamless {
        let hw = w / 2;
        let hh = h / 2;
        let inv_w = 1.0 / (w as f32);
        let inv_h = 1.0 / (h as f32);

        let mut wx = vec![0.0f32; w];
        for (x, slot) in wx.iter_mut().enumerate() {
            let u = ((x as f32) + 0.5) * inv_w;
            let d = u.min(1.0 - u);
            *slot = smoothstep(0.10, 0.40, d);
        }

        let mut wy = vec![0.0f32; h];
        for (y, slot) in wy.iter_mut().enumerate() {
            let v = ((y as f32) + 0.5) * inv_h;
            let d = v.min(1.0 - v);
            *slot = smoothstep(0.10, 0.40, d);
        }

        for y in 0..h {
            let row = y * w;
            for x in 0..w {
                let sx = (x + hw) % w;
                let a = wx[x];
                let b = 1.0 - a;
                let i = row + x;
                let si = row + sx;
                scratch_a[i] = lin_r[i] * a + lin_r[si] * b;
                scratch_b[i] = lin_g[i] * a + lin_g[si] * b;
                scratch_c[i] = lin_b[i] * a + lin_b[si] * b;
            }
        }

        for y in 0..h {
            let sy = (y + hh) % h;
            let a = wy[y];
            let b = 1.0 - a;
            let row = y * w;
            let srow = sy * w;
            for x in 0..w {
                let i = row + x;
                let si = srow + x;
                lin_r[i] = scratch_a[i] * a + scratch_a[si] * b;
                lin_g[i] = scratch_b[i] * a + scratch_b[si] * b;
                lin_b[i] = scratch_c[i] * a + scratch_c[si] * b;
            }
        }
    }

    // 4. Write physically calibrated Albedo RGBA8 and extract perceptual luminance `pl`
    let mut pl = vec![0.0f32; total];
    let mut pl_sum = 0.0f64;

    for i in 0..total {
        let o = i * 4;
        let sr = linear_to_srgb_u8(&lin_to_srgb, lin_r[i]);
        let sg = linear_to_srgb_u8(&lin_to_srgb, lin_g[i]);
        let sb = linear_to_srgb_u8(&lin_to_srgb, lin_b[i]);

        let p = (0.2126 * (sr as f32) + 0.7152 * (sg as f32) + 0.0722 * (sb as f32))
            * (1.0 / 255.0);
        pl[i] = p;
        pl_sum += p as f64;

        if is_metal {
            out_albedo[o] = sr;
            out_albedo[o + 1] = sg;
            out_albedo[o + 2] = sb;
        } else {
            out_albedo[o] = calibrate_dielectric_srgb(sr as f32);
            out_albedo[o + 1] = calibrate_dielectric_srgb(sg as f32);
            out_albedo[o + 2] = calibrate_dielectric_srgb(sb as f32);
        }
        out_albedo[o + 3] = 255;
    }

    let mean_pl = (pl_sum / (total as f64)) as f32;

    // 5. Height Relief Extraction: multi-band high-pass + mid-band structure normalized to [0..255]
    let r_fine = (min_dim / 32).clamp(2, 12);
    let r_mid = (min_dim / 10).clamp(4, 32);

    let mut low_fine = vec![0.0f32; total];
    box_blur_2pass(
        &pl,
        &mut scratch_a,
        &mut scratch_b,
        &mut low_fine,
        &mut col_sum,
        w,
        h,
        r_fine,
        seamless,
    );

    let mut low_mid = vec![0.0f32; total];
    box_blur_2pass(
        &pl,
        &mut scratch_a,
        &mut scratch_b,
        &mut low_mid,
        &mut col_sum,
        w,
        h,
        r_mid,
        seamless,
    );

    let mut heights = vec![0.0f32; total];
    let mut min_h = f32::INFINITY;
    let mut max_h = f32::NEG_INFINITY;

    for i in 0..total {
        let hp = pl[i] - low_fine[i];
        let mid = low_fine[i] - low_mid[i];
        let base_relief = pl[i] - mean_pl;
        let hv = base_relief * 0.50 + hp * 0.30 + mid * 0.20;
        heights[i] = hv;
        if hv < min_h {
            min_h = hv;
        }
        if hv > max_h {
            max_h = hv;
        }
    }

    let range_h = max_h - min_h;
    if range_h < 1e-5 {
        for i in 0..total {
            heights[i] = 0.5;
            let o = i * 4;
            out_height[o] = 128;
            out_height[o + 1] = 128;
            out_height[o + 2] = 128;
            out_height[o + 3] = 255;
        }
    } else {
        let span = range_h.max(0.12);
        let mid_h = 0.5 * (min_h + max_h);
        let inv_span = 1.0 / span;
        for i in 0..total {
            let hn = (0.5 + (heights[i] - mid_h) * inv_span).clamp(0.0, 1.0);
            heights[i] = hn;
            let hb = float_to_u8(hn);
            let o = i * 4;
            out_height[o] = hb;
            out_height[o + 1] = hb;
            out_height[o + 2] = hb;
            out_height[o + 3] = 255;
        }
    }

    // 6. Multi-Scale Tangent Normal Map: toroidally wrapped 3×3 Scharr + 5×5 meso-slope gradient
    let res_scale = (((min_dim as f32) * (1.0 / 256.0)).sqrt()).clamp(0.5, 2.0);
    let n_scale = n_strength * 4.0 * res_scale;
    let mut grad_mag = vec![0.0f32; total];

    for y in 0..h {
        let ym1 = if y == 0 { h - 1 } else { y - 1 };
        let yp1 = if y + 1 == h { 0 } else { y + 1 };
        let ym2 = wrap_coord(y as i32 - 2, h);
        let yp2 = wrap_coord(y as i32 + 2, h);

        let r_m2 = ym2 * w;
        let r_m1 = ym1 * w;
        let r_c = y * w;
        let r_p1 = yp1 * w;
        let r_p2 = yp2 * w;

        for x in 0..w {
            let xm1 = if x == 0 { w - 1 } else { x - 1 };
            let xp1 = if x + 1 == w { 0 } else { x + 1 };
            let xm2 = wrap_coord(x as i32 - 2, w);
            let xp2 = wrap_coord(x as i32 + 2, w);

            let tl = heights[r_m1 + xm1];
            let tc = heights[r_m1 + x];
            let tr = heights[r_m1 + xp1];
            let ml = heights[r_c + xm1];
            let mr = heights[r_c + xp1];
            let bl = heights[r_p1 + xm1];
            let bc = heights[r_p1 + x];
            let br = heights[r_p1 + xp1];

            let gx3 = (3.0 * (tr - tl) + 10.0 * (mr - ml) + 3.0 * (br - bl)) * (1.0 / 32.0);
            let gy3 = (3.0 * (bl - tl) + 10.0 * (bc - tc) + 3.0 * (br - tr)) * (1.0 / 32.0);

            let tl2 = heights[r_m2 + xm2];
            let tc2 = heights[r_m2 + x];
            let tr2 = heights[r_m2 + xp2];
            let ml2 = heights[r_c + xm2];
            let mr2 = heights[r_c + xp2];
            let bl2 = heights[r_p2 + xm2];
            let bc2 = heights[r_p2 + x];
            let br2 = heights[r_p2 + xp2];

            let gx5 = (3.0 * (tr2 - tl2) + 10.0 * (mr2 - ml2) + 3.0 * (br2 - bl2)) * (1.0 / 64.0);
            let gy5 = (3.0 * (bl2 - tl2) + 10.0 * (bc2 - tc2) + 3.0 * (br2 - tr2)) * (1.0 / 64.0);

            let gx = gx3 * 0.65 + gx5 * 0.35;
            let gy = gy3 * 0.65 + gy5 * 0.35;

            let idx = r_c + x;
            grad_mag[idx] = (gx * gx + gy * gy).sqrt();

            let nx_raw = -gx * n_scale;
            let ny_raw = -gy * n_scale;
            let inv_len = 1.0 / (nx_raw * nx_raw + ny_raw * ny_raw + 1.0).sqrt();
            let nx = nx_raw * inv_len;
            let ny = ny_raw * inv_len;
            let nz = inv_len;

            let o = idx * 4;
            out_normal[o] = float_to_u8(nx * 0.5 + 0.5);
            out_normal[o + 1] = float_to_u8(ny * 0.5 + 0.5);
            out_normal[o + 2] = float_to_u8(nz * 0.5 + 0.5);
            out_normal[o + 3] = 255;
        }
    }

    // 7. 8-Direction Horizon-Based Cavity AO (4 toroidal march steps per compass ray)
    let s3 = (min_dim / 20).clamp(4, 10) as i32;
    let s4 = (min_dim / 10).clamp(6, 20) as i32;
    let ao_steps: [i32; 4] = [1, 2, s3, s4];
    let h_ao_scale = 7.0 + n_strength * 2.5;
    let mut ao_field = vec![1.0f32; total];

    for y in 0..h {
        let yi = y as i32;
        let row = y * w;
        for x in 0..w {
            let xi = x as i32;
            let idx = row + x;
            let hc = heights[idx];
            let mut occ_sum = 0.0f32;

            for &(dx, dy, base_dist) in &COMPASS_DIRS {
                let mut max_sin = 0.0f32;
                for &st in &ao_steps {
                    let sx = wrap_coord(xi + dx * st, w);
                    let sy = wrap_coord(yi + dy * st, h);
                    let dh = heights[sy * w + sx] - hc;
                    if dh > 0.0 {
                        let d = base_dist * (st as f32);
                        let dh_s = dh * h_ao_scale;
                        let sin_h = (dh_s / (dh_s * dh_s + d * d).sqrt()) / (1.0 + d * 0.04);
                        if sin_h > max_sin {
                            max_sin = sin_h;
                        }
                    }
                }
                occ_sum += max_sin;
            }

            let ao_val = (1.0 - (occ_sum * 0.125) * 0.90).clamp(0.15, 1.0);
            ao_field[idx] = ao_val;
            let ab = float_to_u8(ao_val);
            let o = idx * 4;
            out_ao[o] = ab;
            out_ao[o + 1] = ab;
            out_ao[o + 2] = ab;
            out_ao[o + 3] = 255;
        }
    }

    // 8. Frequency-Energy Calibrated Roughness Map strictly clamped inside [0.06..0.92]
    let mut energy_raw = vec![0.0f32; total];
    for i in 0..total {
        energy_raw[i] = (pl[i] - low_fine[i]).abs() * 2.5 + grad_mag[i] * 3.0;
    }

    let (w_energy, w_cavity) = roughness_class_weights(material_class);
    let mut raw_rough = vec![0.0f32; total];
    let mut sum_r = 0.0f64;

    for y in 0..h {
        let ym = if y == 0 { h - 1 } else { y - 1 };
        let yp = if y + 1 == h { 0 } else { y + 1 };
        let r_m = ym * w;
        let r_c = y * w;
        let r_p = yp * w;

        for x in 0..w {
            let xm = if x == 0 { w - 1 } else { x - 1 };
            let xp = if x + 1 == w { 0 } else { x + 1 };

            let local_e = (energy_raw[r_m + xm]
                + energy_raw[r_m + x]
                + energy_raw[r_m + xp]
                + energy_raw[r_c + xm]
                + energy_raw[r_c + x]
                + energy_raw[r_c + xp]
                + energy_raw[r_p + xm]
                + energy_raw[r_p + x]
                + energy_raw[r_p + xp])
                * (1.0 / 9.0);

            let idx = r_c + x;
            let cavity = 1.0 - ao_field[idx];
            let score = w_energy * local_e + w_cavity * cavity;
            raw_rough[idx] = score;
            sum_r += score as f64;
        }
    }

    let mean_r = sum_r / (total as f64);
    let mut var_sum = 0.0f64;
    for &v in &raw_rough {
        let d = (v as f64) - mean_r;
        var_sum += d * d;
    }
    let std_r = (var_sum / (total as f64)).sqrt() as f32;
    let mean_rf = mean_r as f32;

    if std_r < 1e-5 {
        let rb = float_to_u8(r_base.clamp(0.063, 0.917));
        for i in 0..total {
            let o = i * 4;
            out_roughness[o] = rb;
            out_roughness[o + 1] = rb;
            out_roughness[o + 2] = rb;
            out_roughness[o + 3] = 255;
        }
    } else {
        let inv_denom = 1.0 / (std_r * 2.0);
        for i in 0..total {
            let z = ((raw_rough[i] - mean_rf) * inv_denom).clamp(-1.0, 1.0);
            let rv = (r_base + z * r_var).clamp(0.063, 0.917);
            let rb = float_to_u8(rv);
            let o = i * 4;
            out_roughness[o] = rb;
            out_roughness[o + 1] = rb;
            out_roughness[o + 2] = rb;
            out_roughness[o + 3] = 255;
        }
    }

    1
}
