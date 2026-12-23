//! Seamless PBR texture generator behind `generateSeamlessPBRTextureSet()` in `MeshTextureBaker.js`.
//!
//! `generate_seamless_pbr_maps`: toroidal periodic seamless PBR 2D texture set synthesis
//! (Albedo, Tangent-Space Normal, Roughness, Micro-AO) across 6 studio presets. The bakers that trace
//! rays against a mesh are in `smp/rays.smp`.

use std::slice;

const PI: f32 = core::f32::consts::PI;
const TAU: f32 = core::f32::consts::TAU;

#[inline(always)]
fn normalize3(x: f32, y: f32, z: f32) -> (f32, f32, f32) {
    let len = (x * x + y * y + z * z).sqrt();
    if len > 1e-8 {
        let inv = 1.0 / len;
        (x * inv, y * inv, z * inv)
    } else {
        (0.0, 1.0, 0.0)
    }
}

#[inline(always)]
fn hash_u32(mut x: u32) -> f32 {
    x ^= x >> 16;
    x = x.wrapping_mul(0x7feb352d);
    x ^= x >> 15;
    x = x.wrapping_mul(0x846ca68b);
    x ^= x >> 16;
    (x as f32) * (1.0 / 4294967296.0)
}

#[inline(always)]
fn float_to_u8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

// ---------------------------------------------------------------------------
// Seamless Periodic 2D PBR Texture Set Synthesis (Albedo, Normal, Roughness, AO)
// ---------------------------------------------------------------------------

#[inline(always)]
fn wrap_period(i: i32, period: i32) -> u32 {
    if i >= 0 && i < period {
        i as u32
    } else if i == period {
        0
    } else {
        i.rem_euclid(period) as u32
    }
}

#[inline(always)]
fn hash_grid(px: u32, py: u32, seed_mix: u32) -> f32 {
    hash_u32(px.wrapping_mul(374761393) ^ py.wrapping_mul(668265263) ^ seed_mix)
}

#[inline(always)]
fn periodic_hash2(ix: i32, iy: i32, period: i32, seed: u32) -> f32 {
    let px = wrap_period(ix, period);
    let py = wrap_period(iy, period);
    hash_grid(px, py, seed.wrapping_mul(1442695041))
}

#[inline(always)]
fn periodic_noise2(u: f32, v: f32, period: i32, seed: u32) -> f32 {
    let pf = period as f32;
    let x = u * pf;
    let y = v * pf;
    let ix = x as i32;
    let iy = y as i32;
    let fx = x - (ix as f32);
    let fy = y - (iy as f32);
    let sx = fx * fx * (3.0 - 2.0 * fx);
    let sy = fy * fy * (3.0 - 2.0 * fy);

    let px0 = wrap_period(ix, period);
    let px1 = if px0 + 1 == (period as u32) { 0 } else { px0 + 1 };
    let py0 = wrap_period(iy, period);
    let py1 = if py0 + 1 == (period as u32) { 0 } else { py0 + 1 };
    let sm = seed.wrapping_mul(1442695041);

    let n00 = hash_grid(px0, py0, sm);
    let n10 = hash_grid(px1, py0, sm);
    let n01 = hash_grid(px0, py1, sm);
    let n11 = hash_grid(px1, py1, sm);
    let nx0 = n00 + (n10 - n00) * sx;
    let nx1 = n01 + (n11 - n01) * sx;
    nx0 + (nx1 - nx0) * sy
}

#[inline(always)]
fn periodic_fbm(u: f32, v: f32, base_period: i32, octaves: u32, seed: u32) -> f32 {
    let mut sum = 0.0f32;
    let mut norm = 0.0f32;
    let mut amp = 1.0f32;
    let mut per = base_period.max(2);
    for o in 0..octaves {
        sum += periodic_noise2(u, v, per, seed.wrapping_add(o.wrapping_mul(1013904223))) * amp;
        norm += amp;
        amp *= 0.5;
        per *= 2;
    }
    if norm > 0.0 {
        sum / norm
    } else {
        0.5
    }
}

/// Synthesizes 100% tileable seamless PBR texture maps (Albedo, Tangent-Space Normal, Roughness, AO).
///
/// `preset_id`: `0=PLASTER`, `1=BRICK_STONE`, `2=WOOD_PLANKS`, `3=BRUSHED_METAL`, `4=CONCRETE`, `5=FABRIC_WEAVE`.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn generate_seamless_pbr_maps(
    width: usize,
    height: usize,
    preset_id: u32,
    seed: u32,
    scale: f32,
    normal_strength: f32,
    base_r: f32,
    base_g: f32,
    base_b: f32,
    out_albedo_ptr: *mut u8,
    out_normal_ptr: *mut u8,
    out_rough_ptr: *mut u8,
    out_ao_ptr: *mut u8,
) -> usize {
    if width < 2
        || height < 2
        || out_albedo_ptr.is_null()
        || out_normal_ptr.is_null()
        || out_rough_ptr.is_null()
        || out_ao_ptr.is_null()
    {
        return 0;
    }

    let total = width * height;
    let out_albedo = unsafe { slice::from_raw_parts_mut(out_albedo_ptr, total * 4) };
    let out_normal = unsafe { slice::from_raw_parts_mut(out_normal_ptr, total * 4) };
    let out_rough = unsafe { slice::from_raw_parts_mut(out_rough_ptr, total * 4) };
    let out_ao = unsafe { slice::from_raw_parts_mut(out_ao_ptr, total * 4) };

    let mut heights = vec![0.0f32; total];
    let per = (scale.max(1.0).round() as i32).clamp(2, 64);
    let inv_w = 1.0 / (width as f32);
    let inv_h = 1.0 / (height as f32);

    for y in 0..height {
        let v = (y as f32) * inv_h;
        for x in 0..width {
            let u = (x as f32) * inv_w;
            let idx = y * width + x;
            let o = idx * 4;

            let (h_val, rough_val, ao_val, tint_mul) = match preset_id {
                // 1: BRICK_STONE
                1 => {
                    let rows = (per * 2) as f32;
                    let cols = per as f32;
                    let ry = v * rows;
                    let row_i = ry.floor() as i32;
                    let row_f = ry - (row_i as f32);
                    let rx = u * cols + if (row_i & 1) != 0 { 0.5 } else { 0.0 };
                    let col_i = rx.floor() as i32;
                    let col_f = rx - (col_i as f32);

                    let mortar_x = (col_f.min(1.0 - col_f) / 0.055).clamp(0.0, 1.0);
                    let mortar_y = (row_f.min(1.0 - row_f) / 0.085).clamp(0.0, 1.0);
                    let brick_mask = mortar_x.min(mortar_y);
                    let grain = periodic_fbm(u, v, per * 2, 4, seed);
                    let var = periodic_hash2(col_i, row_i, per * 2, seed.wrapping_add(77));
                    let h = brick_mask * (0.68 + grain * 0.28 + var * 0.08);
                    let rough = 0.92 - brick_mask * (0.18 + var * 0.08) + grain * 0.06;
                    let ao = 0.42 + brick_mask * 0.58;
                    let tint = 0.72 + brick_mask * (0.18 + var * 0.22);
                    (h, rough, ao, tint)
                }
                // 2: WOOD_PLANKS
                2 => {
                    let planks = per.max(4) as f32;
                    let px_coord = u * planks;
                    let plank_i = px_coord.floor() as i32;
                    let plank_f = px_coord - (plank_i as f32);
                    let seam = (plank_f.min(1.0 - plank_f) / 0.035).clamp(0.0, 1.0);
                    let p_var = periodic_hash2(plank_i, 0, per.max(4), seed.wrapping_add(31));
                    let warp = periodic_fbm(u, v, per, 3, seed) * 0.14;
                    let ring = (((u * planks + p_var * 3.7 + warp) * PI * 6.0).sin() * 0.5 + 0.5)
                        * 0.55
                        + periodic_fbm(u, v, per * 2, 3, seed.wrapping_add(9)) * 0.45;
                    let h = seam * (0.55 + ring * 0.45);
                    let rough = 0.46 + (1.0 - ring) * 0.26 + (1.0 - seam) * 0.25;
                    let ao = 0.55 + seam * 0.45;
                    let tint = 0.78 + p_var * 0.22 + ring * 0.14;
                    (h, rough, ao, tint)
                }
                // 3: BRUSHED_METAL
                3 => {
                    let streak = periodic_fbm(u, v, per, 3, seed) * 0.35
                        + periodic_noise2(u, v, per * 4, seed.wrapping_add(19)) * 0.45
                        + (((v * (per as f32) * 16.0 * PI).sin()) * 0.5 + 0.5) * 0.20;
                    let h = 0.4 + streak * 0.35;
                    let rough = 0.20 + streak * 0.22;
                    let ao = 0.88 + streak * 0.12;
                    let tint = 0.90 + streak * 0.16;
                    (h, rough, ao, tint)
                }
                // 4: CONCRETE
                4 => {
                    let macro_n = periodic_fbm(u, v, per, 4, seed);
                    let pits = periodic_noise2(u, v, per * 4, seed.wrapping_add(53));
                    let pit_mask = if pits < 0.22 { pits / 0.22 } else { 1.0 };
                    let h = macro_n * 0.72 + pit_mask * 0.28;
                    let rough = 0.68 + (1.0 - h) * 0.26;
                    let ao = 0.65 + pit_mask * 0.25 + macro_n * 0.1;
                    let tint = 0.82 + macro_n * 0.24 - (1.0 - pit_mask) * 0.16;
                    (h, rough, ao, tint)
                }
                // 5: FABRIC_WEAVE
                5 => {
                    let threads = (per * 4) as f32;
                    let wu = (u * threads * TAU).sin() * 0.5 + 0.5;
                    let wv = (v * threads * TAU).sin() * 0.5 + 0.5;
                    let cell_x = (u * threads).floor() as i32;
                    let cell_y = (v * threads).floor() as i32;
                    let over = ((cell_x + cell_y) & 1) == 0;
                    let weave = if over { wu * 0.78 + wv * 0.22 } else { wv * 0.78 + wu * 0.22 };
                    let fuzz = periodic_fbm(u, v, per * 2, 3, seed);
                    let h = weave * 0.82 + fuzz * 0.18;
                    let rough = 0.82 + (1.0 - weave) * 0.15;
                    let ao = 0.58 + weave * 0.42;
                    let tint = 0.84 + weave * 0.20 + (fuzz - 0.5) * 0.08;
                    (h, rough, ao, tint)
                }
                // 0: PLASTER (default)
                _ => {
                    let n = periodic_fbm(u, v, per, 4, seed);
                    let fine = periodic_noise2(u, v, per * 4, seed.wrapping_add(13));
                    let h = n * 0.78 + fine * 0.22;
                    let rough = 0.74 + (1.0 - h) * 0.20;
                    let ao = 0.78 + h * 0.22;
                    let tint = 0.88 + n * 0.18;
                    (h, rough, ao, tint)
                }
            };

            heights[idx] = h_val;
            out_albedo[o] = float_to_u8(base_r * tint_mul);
            out_albedo[o + 1] = float_to_u8(base_g * tint_mul);
            out_albedo[o + 2] = float_to_u8(base_b * tint_mul);
            out_albedo[o + 3] = 255;

            let rb = float_to_u8(rough_val);
            out_rough[o] = rb;
            out_rough[o + 1] = rb;
            out_rough[o + 2] = rb;
            out_rough[o + 3] = 255;

            let ab = float_to_u8(ao_val);
            out_ao[o] = ab;
            out_ao[o + 1] = ab;
            out_ao[o + 2] = ab;
            out_ao[o + 3] = 255;
        }
    }

    // Wrap-around Sobel normal derivation (100% seamless across UV edges)
    let strength = normal_strength.max(0.0);
    for y in 0..height {
        let ym = if y == 0 { height - 1 } else { y - 1 };
        let yp = if y + 1 == height { 0 } else { y + 1 };
        for x in 0..width {
            let xm = if x == 0 { width - 1 } else { x - 1 };
            let xp = if x + 1 == width { 0 } else { x + 1 };

            let tl = heights[ym * width + xm];
            let tc = heights[ym * width + x];
            let tr = heights[ym * width + xp];
            let ml = heights[y * width + xm];
            let mr = heights[y * width + xp];
            let bl = heights[yp * width + xm];
            let bc = heights[yp * width + x];
            let br = heights[yp * width + xp];

            let dx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
            let dy = (bl + 2.0 * bc + br) - (tl + 2.0 * tc + tr);
            let (nx, ny, nz) = normalize3(-dx * strength, -dy * strength, 1.0);
            let o = (y * width + x) * 4;
            out_normal[o] = float_to_u8(nx * 0.5 + 0.5);
            out_normal[o + 1] = float_to_u8(ny * 0.5 + 0.5);
            out_normal[o + 2] = float_to_u8(nz * 0.5 + 0.5);
            out_normal[o + 3] = 255;
        }
    }

    total
}
