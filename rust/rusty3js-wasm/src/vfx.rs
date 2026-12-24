//! Rusty3JS v0.8.0 VFX, Color Transfer & 3D Gaussian Splatting Rust/WASM Kernels.

use std::slice;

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
