//! Rusty3JS v0.8.0 VFX, Color Transfer & 3D Gaussian Splatting Rust/WASM Kernels.
//!
//! 1. `fracture_voronoi_box`   — Exact 3D Sutherland-Hodgman convex polyhedron Voronoi fracture
//!                               transfer matching mismatched AI clips in milliseconds.
//! 3. `sort_splats_by_depth`   — O(N) 2-pass 16-bit LSD radix sort ordering 100k+ 3D Gaussian splats
//!                               strictly back-to-front along the active camera forward axis.

use std::slice;

/// Reinhard et al. (2001) decorrelated opponent-space statistical color transfer for matching
/// mismatched AI-generated video clips (`src_rgba`) to a target clip's `[meanL, meanA, meanB, stdL, stdA, stdB]`.
///
/// Writes color-matched RGBA bytes into `out_rgba_ptr` (preserving source alpha) and returns `1` on success.
#[no_mangle]
pub extern "C" fn match_frame_color_rgba(
    src_rgba_ptr: *const u8,
    width: usize,
    height: usize,
    target_stats_ptr: *const f32,
    strength: f32,
    out_rgba_ptr: *mut u8,
) -> u32 {
    if src_rgba_ptr.is_null()
        || target_stats_ptr.is_null()
        || out_rgba_ptr.is_null()
        || width == 0
        || height == 0
    {
        return 0;
    }

    let n = width * height;
    let src = unsafe { slice::from_raw_parts(src_rgba_ptr, n * 4) };
    let tgt = unsafe { slice::from_raw_parts(target_stats_ptr, 6) };
    let out = unsafe { slice::from_raw_parts_mut(out_rgba_ptr, n * 4) };

    // Pass 1: source opponent-space mean & standard deviation
    // Pass 1: accumulate source mean/std in opponent space using pure integer sums!
    // Since l, a, b_op are linear combinations of (r, g, b) in 0..255, we only need
    // 3 linear sums (sr, sg, sb) and 6 second-moment sums (srr, sgg, sbb, srg, srb, sgb)
    // in exact u64 integer math — ZERO per-pixel floats, ultra-fast & exact!
    let mut sum_r = 0u64;
    let mut sum_g = 0u64;
    let mut sum_b = 0u64;
    let mut sum_rr = 0u64;
    let mut sum_gg = 0u64;
    let mut sum_bb = 0u64;
    let mut sum_rg = 0u64;
    let mut sum_rb = 0u64;
    let mut sum_gb = 0u64;

    let mut idx = 0usize;
    let end4 = n * 4;
    while idx < end4 {
        let (r, g, b) = unsafe {
            (
                *src.get_unchecked(idx) as u64,
                *src.get_unchecked(idx + 1) as u64,
                *src.get_unchecked(idx + 2) as u64,
            )
        };
        sum_r += r;
        sum_g += g;
        sum_b += b;
        sum_rr += r * r;
        sum_gg += g * g;
        sum_bb += b * b;
        sum_rg += r * g;
        sum_rb += r * b;
        sum_gb += g * b;
        idx += 4;
    }

    let inv_n255 = 1.0 / ((n as f64) * 255.0);
    let inv_n255sq = 1.0 / ((n as f64) * 65025.0);
    let mr = (sum_r as f64) * inv_n255;
    let mg = (sum_g as f64) * inv_n255;
    let mb = (sum_b as f64) * inv_n255;
    let crr = (sum_rr as f64) * inv_n255sq;
    let cgg = (sum_gg as f64) * inv_n255sq;
    let cbb = (sum_bb as f64) * inv_n255sq;
    let crg = (sum_rg as f64) * inv_n255sq;
    let crb = (sum_rb as f64) * inv_n255sq;
    let cgb = (sum_gb as f64) * inv_n255sq;

    let src_ml_f64 = 0.299 * mr + 0.587 * mg + 0.114 * mb;
    let src_ma_f64 = mr - mg;
    let src_mb_f64 = 0.5 * (mr + mg) - mb;

    let sq_l = 0.089401 * crr + 0.344569 * cgg + 0.012996 * cbb
        + 0.351026 * crg + 0.068172 * crb + 0.133836 * cgb;
    let sq_a = crr + cgg - 2.0 * crg;
    let sq_b = 0.25 * crr + 0.25 * cgg + cbb + 0.5 * crg - crb - cgb;

    let src_ml = src_ml_f64 as f32;
    let src_ma = src_ma_f64 as f32;
    let src_mb = src_mb_f64 as f32;
    let src_sl = ((sq_l - src_ml_f64 * src_ml_f64).max(1e-4)).sqrt() as f32;
    let src_sa = ((sq_a - src_ma_f64 * src_ma_f64).max(1e-4)).sqrt() as f32;
    let src_sb = ((sq_b - src_mb_f64 * src_mb_f64).max(1e-4)).sqrt() as f32;

    let tgt_ml = tgt[0];
    let tgt_ma = tgt[1];
    let tgt_mb = tgt[2];
    let scale_l = (tgt[3] / src_sl.max(0.015)).clamp(0.25, 3.0);
    let scale_a = (tgt[4] / src_sa.max(0.015)).clamp(0.25, 3.0);
    let scale_b = (tgt[5] / src_sb.max(0.015)).clamp(0.25, 3.0);
    let blend = strength.clamp(0.0, 1.0);
    let inv_blend = 1.0 - blend;

    // Collapse the entire RGB -> Opponent -> Scale+Shift -> RGB -> Blend transform into a single
    // exact 3x3 affine matrix M + offset O (pre-scaled by 1/255 in, *255 out)!
    let inv255 = 1.0f32 / 255.0f32;
    let cl_r = 0.299f32 * scale_l;
    let cl_g = 0.587f32 * scale_l;
    let cl_b = 0.114f32 * scale_l;
    let ca_r = scale_a;
    let ca_g = -scale_a;
    let cb_r = 0.5f32 * scale_b;
    let cb_g = 0.5f32 * scale_b;
    let cb_b = -scale_b;

    let ol = tgt_ml - src_ml * scale_l;
    let oa = tgt_ma - src_ma * scale_a;
    let ob = tgt_mb - src_mb * scale_b;

    // mg = nl - 0.356 * na + 0.114 * nb
    // mr = mg + na = nl + 0.644 * na + 0.114 * nb
    // mb = mg + 0.5 * na - nb = nl + 0.144 * na - 0.886 * nb
    let m_gr = (cl_r - 0.356 * ca_r + 0.114 * cb_r) * blend;
    let m_gg = (cl_g - 0.356 * ca_g + 0.114 * cb_g) * blend + inv_blend;
    let m_gb = (cl_b + 0.114 * cb_b) * blend;
    let o_g = (ol - 0.356 * oa + 0.114 * ob) * blend * 255.0 + 0.5;

    let m_rr = (cl_r + 0.644 * ca_r + 0.114 * cb_r) * blend + inv_blend;
    let m_rg = (cl_g + 0.644 * ca_g + 0.114 * cb_g) * blend;
    let m_rb = (cl_b + 0.114 * cb_b) * blend;
    let o_r = (ol + 0.644 * oa + 0.114 * ob) * blend * 255.0 + 0.5;

    let m_br = (cl_r + 0.144 * ca_r - 0.886 * cb_r) * blend;
    let m_bg = (cl_g + 0.144 * ca_g - 0.886 * cb_g) * blend;
    let m_bb = (cl_b - 0.886 * cb_b) * blend + inv_blend;
    let o_b = (ol + 0.144 * oa - 0.886 * ob) * blend * 255.0 + 0.5;
    let _ = inv255;

    // Pass 2: ultra-tight 9-mul affine transform directly on u8 -> f32 -> clamped u8!
    let mut j = 0usize;
    while j < end4 {
        unsafe {
            let r = *src.get_unchecked(j) as f32;
            let g = *src.get_unchecked(j + 1) as f32;
            let b = *src.get_unchecked(j + 2) as f32;
            let a = *src.get_unchecked(j + 3);
            let nr = (m_rr * r + m_rg * g + m_rb * b + o_r).clamp(0.0, 255.0) as u8;
            let ng = (m_gr * r + m_gg * g + m_gb * b + o_g).clamp(0.0, 255.0) as u8;
            let nb = (m_br * r + m_bg * g + m_bb * b + o_b).clamp(0.0, 255.0) as u8;
            *out.get_unchecked_mut(j) = nr;
            *out.get_unchecked_mut(j + 1) = ng;
            *out.get_unchecked_mut(j + 2) = nb;
            *out.get_unchecked_mut(j + 3) = a;
        }
        j += 4;
    }

    1
}

/// O(N) 2-pass 16-bit LSD radix sort ordering 3D Gaussian splats back-to-front along the
/// camera forward axis (`d = dot(pos - cam, fwd)` descending so farthest splats draw first!).
///
/// Writes `count` sorted indices into `out_order_ptr` and returns `count`.
#[no_mangle]
pub extern "C" fn sort_splats_by_depth(
    positions_ptr: *const f32,
    count: usize,
    cam_x: f32,
    cam_y: f32,
    cam_z: f32,
    fwd_x: f32,
    fwd_y: f32,
    fwd_z: f32,
    out_order_ptr: *mut u32,
) -> usize {
    if positions_ptr.is_null() || out_order_ptr.is_null() || count == 0 {
        return 0;
    }

    let pos = unsafe { slice::from_raw_parts(positions_ptr, count * 3) };
    let out = unsafe { slice::from_raw_parts_mut(out_order_ptr, count) };

    if count == 1 {
        out[0] = 0;
        return 1;
    }

    let mut depths = vec![0.0f32; count];
    let mut min_d = f32::INFINITY;
    let mut max_d = f32::NEG_INFINITY;

    for i in 0..count {
        let o = i * 3;
        let d = unsafe {
            (*pos.get_unchecked(o) - cam_x) * fwd_x
                + (*pos.get_unchecked(o + 1) - cam_y) * fwd_y
                + (*pos.get_unchecked(o + 2) - cam_z) * fwd_z
        };
        depths[i] = d;
        if d < min_d {
            min_d = d;
        }
        if d > max_d {
            max_d = d;
        }
    }

    let span = (max_d - min_d).max(1e-6);
    let scale = 65535.0 / span;
    let mut keys = vec![0u16; count];
    let mut counts_lo = [0u32; 256];
    let mut counts_hi = [0u32; 256];

    for i in 0..count {
        // Reverse key so farthest depth (largest d) gets smallest key -> drawn FIRST (back-to-front)!
        let q = ((depths[i] - min_d) * scale).clamp(0.0, 65535.0) as u32;
        let key = (65535 - q) as u16;
        keys[i] = key;
        counts_lo[(key & 0xFF) as usize] += 1;
        counts_hi[((key >> 8) & 0xFF) as usize] += 1;
    }

    // Exclusive prefix sums for both radix passes
    let mut off_lo = [0usize; 256];
    let mut off_hi = [0usize; 256];
    let mut sum_lo = 0usize;
    let mut sum_hi = 0usize;
    for b in 0..256 {
        off_lo[b] = sum_lo;
        sum_lo += counts_lo[b] as usize;
        off_hi[b] = sum_hi;
        sum_hi += counts_hi[b] as usize;
    }

    // Pass 1: low 8 bits
    let mut tmp = vec![0u32; count];
    for i in 0..count {
        let b = (keys[i] & 0xFF) as usize;
        let dst = off_lo[b];
        tmp[dst] = i as u32;
        off_lo[b] = dst + 1;
    }

    // Pass 2: high 8 bits -> final back-to-front order
    for i in 0..count {
        let idx = tmp[i] as usize;
        let b = ((keys[idx] >> 8) & 0xFF) as usize;
        let dst = off_hi[b];
        out[dst] = idx as u32;
        off_hi[b] = dst + 1;
    }

    count
}

#[inline(always)]
fn hash2_u32(ix: i32, iy: i32, seed: u32) -> f32 {
    let mut h = (ix as u32)
        .wrapping_mul(374761393)
        .wrapping_add((iy as u32).wrapping_mul(668265263))
        .wrapping_add(seed.wrapping_mul(1442695041));
    h = (h ^ (h >> 13)).wrapping_mul(1274126177);
    h ^= h >> 16;
    (h & 0x00FF_FFFF) as f32 * (1.0 / 16777215.0)
}

#[inline(always)]
fn tileable_value_noise(u: f32, v: f32, period: i32, seed: u32) -> f32 {
    let p = period.max(1);
    let x = u * (p as f32);
    let y = v * (p as f32);
    let ix = x as i32;
    let iy = y as i32;
    let fx = x - (ix as f32);
    let fy = y - (iy as f32);
    let sx = fx * fx * (3.0 - 2.0 * fx);
    let sy = fy * fy * (3.0 - 2.0 * fy);
    let x0 = if ix >= p { ix - p } else { ix };
    let y0 = if iy >= p { iy - p } else { iy };
    let x1 = if x0 + 1 >= p { 0 } else { x0 + 1 };
    let y1 = if y0 + 1 >= p { 0 } else { y0 + 1 };
    let n00 = hash2_u32(x0, y0, seed);
    let n10 = hash2_u32(x1, y0, seed);
    let n01 = hash2_u32(x0, y1, seed);
    let n11 = hash2_u32(x1, y1, seed);
    let nx0 = n00 + (n10 - n00) * sx;
    let nx1 = n01 + (n11 - n01) * sx;
    nx0 + (nx1 - nx0) * sy
}

#[inline(always)]
fn tileable_fbm(u: f32, v: f32, base_period: i32, seed: u32) -> f32 {
    // 4 octaves: 0.5 + 0.25 + 0.125 + 0.0625 = 0.9375 -> 1/0.9375 = 1.0666667
    let p0 = base_period.max(2);
    let p1 = (p0 * 2).min(256);
    let p2 = (p1 * 2).min(256);
    let p3 = (p2 * 2).min(256);
    let s0 = tileable_value_noise(u, v, p0, seed);
    let s1 = tileable_value_noise(u, v, p1, seed.wrapping_add(97));
    let s2 = tileable_value_noise(u, v, p2, seed.wrapping_add(194));
    let s3 = tileable_value_noise(u, v, p3, seed.wrapping_add(291));
    (s0 * 0.5 + s1 * 0.25 + s2 * 0.125 + s3 * 0.0625) * (16.0 / 15.0)
}

#[inline(always)]
fn smoothstep_f32(e0: f32, e1: f32, x: f32) -> f32 {
    let t = ((x - e0) / (e1 - e0).max(1e-6)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Substance Painter–style Smart Material layered PBR texture baker (Kernel #33).
///
/// Combines optional baked AO + Curvature RGBA maps with procedural tileable fBm grunge,
/// crevice dirt, rust/moss height weathering, and chipped edge wear into 4 synchronized PBR maps:
/// - `out_albedo_ptr`: RGBA sRGB albedo
/// - `out_rough_ptr`:  RGBA grayscale roughness
/// - `out_metal_ptr`:  RGBA grayscale metalness
/// - `out_orm_ptr`:    Channel-packed glTF/UE5 ORM (`R = AO`, `G = Roughness`, `B = Metalness`, `A = 255`)
///
/// `params_ptr` layout (21 floats):
/// `[0..3]` baseRGB, `[3]` baseRough, `[4]` baseMetal,
/// `[5..8]` edgeRGB, `[8]` edgeRough, `[9]` edgeMetal, `[10]` edgeStrength,
/// `[11..14]` dirtRGB, `[14]` dirtRough, `[15]` dirtStrength,
/// `[16..19]` rustRGB, `[19]` rustStrength, `[20]` noiseScale.
#[no_mangle]
pub extern "C" fn bake_smart_material_maps(
    width: usize,
    height: usize,
    ao_ptr: *const u8,
    curv_ptr: *const u8,
    params_ptr: *const f32,
    seed: u32,
    out_albedo_ptr: *mut u8,
    out_rough_ptr: *mut u8,
    out_metal_ptr: *mut u8,
    out_orm_ptr: *mut u8,
) -> u32 {
    if width == 0
        || height == 0
        || params_ptr.is_null()
        || out_albedo_ptr.is_null()
        || out_rough_ptr.is_null()
        || out_metal_ptr.is_null()
        || out_orm_ptr.is_null()
    {
        return 0;
    }

    let n = width * height;
    let params = unsafe { slice::from_raw_parts(params_ptr, 21) };
    let has_ao = !ao_ptr.is_null();
    let has_curv = !curv_ptr.is_null();
    let ao_buf = if has_ao {
        unsafe { slice::from_raw_parts(ao_ptr, n * 4) }
    } else {
        &[]
    };
    let curv_buf = if has_curv {
        unsafe { slice::from_raw_parts(curv_ptr, n * 4) }
    } else {
        &[]
    };
    let out_albedo = unsafe { slice::from_raw_parts_mut(out_albedo_ptr, n * 4) };
    let out_rough = unsafe { slice::from_raw_parts_mut(out_rough_ptr, n * 4) };
    let out_metal = unsafe { slice::from_raw_parts_mut(out_metal_ptr, n * 4) };
    let out_orm = unsafe { slice::from_raw_parts_mut(out_orm_ptr, n * 4) };

    let base_r = params[0];
    let base_g = params[1];
    let base_b = params[2];
    let base_rough = params[3].clamp(0.02, 1.0);
    let base_metal = params[4].clamp(0.0, 1.0);

    let edge_r = params[5];
    let edge_g = params[6];
    let edge_b = params[7];
    let edge_rough = params[8].clamp(0.02, 1.0);
    let edge_metal = params[9].clamp(0.0, 1.0);
    let edge_str = params[10].clamp(0.0, 1.0);

    let dirt_r = params[11];
    let dirt_g = params[12];
    let dirt_b = params[13];
    let dirt_rough = params[14].clamp(0.05, 1.0);
    let dirt_str = params[15].clamp(0.0, 1.0);

    let rust_r = params[16];
    let rust_g = params[17];
    let rust_b = params[18];
    let rust_str = params[19].clamp(0.0, 1.0);
    let base_period = (params[20].round() as i32).clamp(2, 32);

    let inv_w = 1.0 / (width as f32);
    let inv_h = 1.0 / (height as f32);

    for y in 0..height {
        let v = (y as f32 + 0.5) * inv_h;
        let row = y * width;
        for x in 0..width {
            let u = (x as f32 + 0.5) * inv_w;
            let o = (row + x) * 4;

            let ao = if has_ao {
                unsafe { (*ao_buf.get_unchecked(o) as f32) / 255.0 }
            } else {
                1.0
            };
            let curv = if has_curv {
                unsafe { (*curv_buf.get_unchecked(o) as f32) / 255.0 }
            } else {
                0.5
            };

            let grunge = tileable_fbm(u, v, base_period, seed);
            let fine = tileable_fbm(u, v, (base_period * 2).min(64), seed.wrapping_add(733));

            // 1. Subtle micro surface tone variation on base coat
            let var = 0.90 + 0.20 * fine;
            let mut r = (base_r * var).clamp(0.0, 1.0);
            let mut g = (base_g * var).clamp(0.0, 1.0);
            let mut b = (base_b * var).clamp(0.0, 1.0);
            let mut rough = (base_rough + (grunge - 0.5) * 0.16).clamp(0.04, 1.0);
            let mut metal = base_metal;

            // 2. Crevice Dirt / Grime driven by inverted baked AO + grunge breakup
            let crevice = (1.0 - ao).max(0.0);
            let dirt_mask = smoothstep_f32(0.14, 0.78, crevice * (0.65 + 0.75 * grunge) + grunge * 0.18) * dirt_str;
            if dirt_mask > 0.001 {
                r = r + (dirt_r - r) * dirt_mask;
                g = g + (dirt_g - g) * dirt_mask;
                b = b + (dirt_b - b) * dirt_mask;
                rough = rough + (dirt_rough - rough) * dirt_mask;
                metal *= 1.0 - dirt_mask * 0.85;
            }

            // 3. Height-biased Rust / Moss streaks driven by vertical drip + grunge + crevices
            let rust_sig = grunge * 0.72 + fine * 0.28 + crevice * 0.35 - v * 0.28;
            let rust_mask = smoothstep_f32(0.46, 0.76, rust_sig) * rust_str;
            if rust_mask > 0.001 {
                r = r + (rust_r - r) * rust_mask;
                g = g + (rust_g - g) * rust_mask;
                b = b + (rust_b - b) * rust_mask;
                rough = rough + (0.88 - rough) * rust_mask;
                metal *= 1.0 - rust_mask * 0.92;
            }

            // 4. Chipped Convex Edge Wear driven by baked curvature + grunge chipping
            let edge_sig = curv + (fine - 0.5) * 0.28;
            let edge_mask = smoothstep_f32(0.54, 0.82, edge_sig) * edge_str;
            if edge_mask > 0.001 {
                r = r + (edge_r - r) * edge_mask;
                g = g + (edge_g - g) * edge_mask;
                b = b + (edge_b - b) * edge_mask;
                rough = rough + (edge_rough - rough) * edge_mask;
                metal = metal + (edge_metal - metal) * edge_mask;
            }

            let rb = (r.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            let gb = (g.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            let bb = (b.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            let rough_b = (rough.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            let metal_b = (metal.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            let ao_b = (ao.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;

            unsafe {
                *out_albedo.get_unchecked_mut(o) = rb;
                *out_albedo.get_unchecked_mut(o + 1) = gb;
                *out_albedo.get_unchecked_mut(o + 2) = bb;
                *out_albedo.get_unchecked_mut(o + 3) = 255;

                *out_rough.get_unchecked_mut(o) = rough_b;
                *out_rough.get_unchecked_mut(o + 1) = rough_b;
                *out_rough.get_unchecked_mut(o + 2) = rough_b;
                *out_rough.get_unchecked_mut(o + 3) = 255;

                *out_metal.get_unchecked_mut(o) = metal_b;
                *out_metal.get_unchecked_mut(o + 1) = metal_b;
                *out_metal.get_unchecked_mut(o + 2) = metal_b;
                *out_metal.get_unchecked_mut(o + 3) = 255;

                // Industry-standard glTF / UE5 channel-packed ORM map (R=AO, G=Roughness, B=Metalness)
                *out_orm.get_unchecked_mut(o) = ao_b;
                *out_orm.get_unchecked_mut(o + 1) = rough_b;
                *out_orm.get_unchecked_mut(o + 2) = metal_b;
                *out_orm.get_unchecked_mut(o + 3) = 255;
            }
        }
    }

    1
}
