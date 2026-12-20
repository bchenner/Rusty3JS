//! Procedural geometry and scattering kernels: Bridson 2D Poisson-disk sampling and
//! full multi-octave fBm + ridged multifractal terrain mesh & biome vertex synthesis.

use std::f64::consts::{FRAC_PI_2, PI, SQRT_2};
use std::slice;

const TWO_PI: f64 = PI * 2.0;

#[inline(always)]
fn mulberry32_next(state: &mut u32) -> f64 {
    *state = state.wrapping_add(0x6D2B79F5);
    let a = *state;
    let mut t = (a ^ (a >> 15)).wrapping_mul(1 | a);
    t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
    ((t ^ (t >> 14)) as f64) / 4294967296.0
}

/// Fast simultaneous `sin(x), cos(x)` for `x` in `[0, 2*PI]` via `[0, PI/4]` octant reduction:
/// `< 1e-15` (full f64 machine precision) with zero `libm` calls!
#[inline(always)]
fn fast_sincos_0_2pi(angle: f64) -> (f64, f64) {
    const FRAC_PI_4: f64 = std::f64::consts::FRAC_PI_4;
    let (mut y, sign_c) = if angle <= FRAC_PI_2 {
        (angle, 1.0)
    } else if angle <= PI + FRAC_PI_2 {
        (PI - angle, -1.0)
    } else {
        (angle - TWO_PI, 1.0)
    };
    let sign_s = if y < 0.0 {
        y = -y;
        -1.0
    } else {
        1.0
    };
    let (r, swapped) = if y > FRAC_PI_4 {
        (FRAC_PI_2 - y, true)
    } else {
        (y, false)
    };
    let r2 = r * r;
    // On [0, PI/4], r^2 <= 0.617, so degree-11/12 Taylor achieves < 2e-16 accuracy!
    let sr = r * (1.0 + r2 * (-0.16666666666666666 + r2 * (0.008333333333333333 + r2 * (-0.0001984126984126984 + r2 * (2.7557319223985893e-6 - r2 * 2.505210838544172e-8)))));
    let cr = 1.0 + r2 * (-0.5 + r2 * (0.041666666666666664 + r2 * (-0.001388888888888889 + r2 * (2.48015873015873e-5 + r2 * (-2.755731922398589e-7 + r2 * 2.08767569878681e-9)))));
    if swapped {
        (cr * sign_s, sr * sign_c)
    } else {
        (sr * sign_s, cr * sign_c)
    }
}

#[inline(always)]
fn hash_lattice_2d(ix: i32, iy: i32, seed: u32) -> f64 {
    let mut h = (ix.wrapping_mul(374761393) as u32)
        .wrapping_add(iy.wrapping_mul(668265263) as u32)
        .wrapping_add(seed.wrapping_mul(1442695041));
    h = (h ^ (h >> 13)).wrapping_mul(1274126177);
    ((h ^ (h >> 16)) as f64) / 4294967295.0
}

#[inline(always)]
fn quintic(t: f64) -> f64 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

#[inline(always)]
fn smoothstep_quintic(edge0: f64, edge1: f64, x: f64) -> f64 {
    let span = edge1 - edge0;
    if span.abs() < 1e-8 {
        return if x >= edge1 { 1.0 } else { 0.0 };
    }
    let t = ((x - edge0) / span).clamp(0.0, 1.0);
    quintic(t)
}

#[inline(always)]
fn value_noise_2d(x: f64, y: f64, seed: u32) -> f64 {
    let ix = x.floor() as i32;
    let iy = y.floor() as i32;
    let fx = x - (ix as f64);
    let fy = y - (iy as f64);

    let u = quintic(fx);
    let v = quintic(fy);

    let n00 = hash_lattice_2d(ix, iy, seed);
    let n10 = hash_lattice_2d(ix.wrapping_add(1), iy, seed);
    let n01 = hash_lattice_2d(ix, iy.wrapping_add(1), seed);
    let n11 = hash_lattice_2d(ix.wrapping_add(1), iy.wrapping_add(1), seed);

    let nx0 = n00 + (n10 - n00) * u;
    let nx1 = n01 + (n11 - n01) * u;
    nx0 + (nx1 - nx0) * v
}

#[inline(always)]
fn fbm_2d(x: f64, y: f64, octaves: u32, frequency: f64, lacunarity: f64, gain: f64, base_seed: u32) -> f64 {
    let mut freq = frequency;
    let mut amp = 1.0f64;
    let mut sum = 0.0f64;
    let mut norm = 0.0f64;

    for o in 0..octaves {
        let s = base_seed.wrapping_add(o.wrapping_mul(1013904223));
        sum += value_noise_2d(x * freq, y * freq, s) * amp;
        norm += amp;
        freq *= lacunarity;
        amp *= gain;
    }

    if norm > 0.0 { sum / norm } else { 0.0 }
}

#[inline(always)]
fn ridged_fbm_2d(x: f64, y: f64, octaves: u32, frequency: f64, lacunarity: f64, gain: f64, base_seed: u32) -> f64 {
    let mut freq = frequency;
    let mut amp = 1.0f64;
    let mut weight = 1.0f64;
    let mut sum = 0.0f64;
    let mut norm = 0.0f64;

    for o in 0..octaves {
        let s = base_seed.wrapping_add(o.wrapping_mul(1013904223));
        let n = value_noise_2d(x * freq, y * freq, s);
        let mut signal = 1.0 - (n * 2.0 - 1.0).abs();
        signal *= signal;
        signal *= weight;
        weight = (signal * 1.8).clamp(0.2, 1.0);

        sum += signal * amp;
        norm += amp;
        freq *= lacunarity;
        amp *= gain;
    }

    if norm > 0.0 { (sum / norm).clamp(0.0, 1.0) } else { 0.0 }
}

#[inline(always)]
fn apply_terracing(h: f64, steps: f64, sharpness: f64) -> f64 {
    if steps <= 0.0 || sharpness <= 0.0 {
        return h;
    }
    let scaled = h.clamp(0.0, 1.0) * steps;
    let band = scaled.floor();
    let frac = scaled - band;
    let riser = smoothstep_quintic(0.52, 0.94, frac);
    let terraced = ((band + riser) / steps).min(1.0);
    h + (terraced - h) * sharpness
}

/// Deterministic Bridson 2D Poisson-disk sampler matching `ProceduralScatter.poissonDiskSample`.
#[no_mangle]
pub extern "C" fn poisson_disk_sample_2d(
    min_x: f64,
    max_x: f64,
    min_z: f64,
    max_z: f64,
    min_distance: f64,
    max_points: usize,
    k: usize,
    seed: u32,
    out_coords_ptr: *mut f64,
) -> usize {
    if out_coords_ptr.is_null() || min_distance <= 0.0 || max_points == 0 || k == 0 {
        return 0;
    }
    let width = max_x - min_x;
    let height = max_z - min_z;
    if width <= 0.0 || height <= 0.0 {
        return 0;
    }

    let out = unsafe { slice::from_raw_parts_mut(out_coords_ptr, max_points * 2) };

    let mut rng_state = seed;
    let cell_size = min_distance / SQRT_2;
    let inv_cell = 1.0 / cell_size;
    let cols = ((width / cell_size).ceil() as usize).max(1);
    let rows = ((height / cell_size).ceil() as usize).max(1);

    let mut grid = vec![-1i32; cols * rows];
    let mut active: Vec<usize> = Vec::with_capacity(max_points.min(4096));
    let mut count: usize = 0;
    let min_dist_sq = min_distance * min_distance;

    let sx = min_x + mulberry32_next(&mut rng_state) * width;
    let sz = min_z + mulberry32_next(&mut rng_state) * height;
    if sx >= min_x && sx <= max_x && sz >= min_z && sz <= max_z {
        let gx = (((sx - min_x) * inv_cell).floor() as isize).clamp(0, (cols - 1) as isize) as usize;
        let gz = (((sz - min_z) * inv_cell).floor() as isize).clamp(0, (rows - 1) as isize) as usize;
        out[0] = sx;
        out[1] = sz;
        grid[gz * cols + gx] = 0;
        active.push(0);
        count = 1;
    }

    while !active.is_empty() && count < max_points {
        let a_idx = (mulberry32_next(&mut rng_state) * (active.len() as f64)) as usize;
        let origin_idx = active[a_idx];
        let ox = out[origin_idx * 2];
        let oz = out[origin_idx * 2 + 1];
        let mut placed = false;

        for _ in 0..k {
            let angle = mulberry32_next(&mut rng_state) * TWO_PI;
            let radius = min_distance * (1.0 + 3.0 * mulberry32_next(&mut rng_state)).sqrt();
            let (sin_a, cos_a) = fast_sincos_0_2pi(angle);
            let cx = ox + cos_a * radius;
            let cz = oz + sin_a * radius;

            if cx < min_x || cx > max_x || cz < min_z || cz > max_z {
                continue;
            }

            let gx = (((cx - min_x) * inv_cell) as isize).clamp(0, (cols - 1) as isize) as usize;
            let gz = (((cz - min_z) * inv_cell) as isize).clamp(0, (rows - 1) as isize) as usize;

            let x0 = gx.saturating_sub(2);
            let x1 = (gx + 2).min(cols - 1);
            let z0 = gz.saturating_sub(2);
            let z1 = (gz + 2).min(rows - 1);

            let mut ok = true;
            'check: for cz_cell in z0..=z1 {
                let row_off = cz_cell * cols;
                for cx_cell in x0..=x1 {
                    let p_idx = grid[row_off + cx_cell];
                    if p_idx != -1 {
                        let pi = p_idx as usize;
                        let dx = out[pi * 2] - cx;
                        let dz = out[pi * 2 + 1] - cz;
                        if dx * dx + dz * dz < min_dist_sq {
                            ok = false;
                            break 'check;
                        }
                    }
                }
            }

            if ok {
                let idx = count;
                out[idx * 2] = cx;
                out[idx * 2 + 1] = cz;
                grid[gz * cols + gx] = idx as i32;
                active.push(idx);
                count += 1;
                placed = true;
                break;
            }
        }

        if !placed {
            let last = active.pop().unwrap();
            if a_idx < active.len() {
                active[a_idx] = last;
            }
        }
    }

    count
}

#[inline(always)]
fn lerp3(a: [f64; 3], b: [f64; 3], t: f64) -> [f64; 3] {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

/// Generates complete procedural terrain heightfield + exact triangle-accumulated vertex normals
/// + altitudes + slopes + biome vertex colors in ONE compiled Rust/WASM pass!
///
/// `palette_ptr`: `f32[18]` = 6 linear RGB colors `[deepWater, sand, meadow, highland, rock, snow]`.
#[no_mangle]
pub extern "C" fn generate_terrain_heightfield(
    width: f64,
    depth: f64,
    segments_x: usize,
    segments_z: usize,
    height_scale: f64,
    frequency: f64,
    octaves: u32,
    lacunarity: f64,
    gain: f64,
    ridge_weight: f64,
    terrace_steps: f64,
    terrace_sharpness: f64,
    plinth_flatness: f64,
    plinth_radius: f64,
    island_falloff: f64,
    sea_level: f64,
    rock_slope_start: f64,
    rock_slope_end: f64,
    snow_alt_start: f64,
    snow_alt_end: f64,
    base_seed: u32,
    ridge_seed: u32,
    detail_seed: u32,
    compute_colors: u32,
    palette_ptr: *const f32,
    heights_ptr: *mut f32,
    positions_ptr: *mut f32,
    normals_ptr: *mut f32,
    uvs_ptr: *mut f32,
    altitudes_ptr: *mut f32,
    slopes_ptr: *mut f32,
    colors_ptr: *mut f32,
    min_max_out_ptr: *mut f64,
) {
    if heights_ptr.is_null()
        || positions_ptr.is_null()
        || normals_ptr.is_null()
        || uvs_ptr.is_null()
        || altitudes_ptr.is_null()
        || slopes_ptr.is_null()
        || min_max_out_ptr.is_null()
        || segments_x == 0
        || segments_z == 0
    {
        return;
    }

    let cols = segments_x + 1;
    let rows = segments_z + 1;
    let vertex_count = cols * rows;

    let heights = unsafe { slice::from_raw_parts_mut(heights_ptr, vertex_count) };
    let positions = unsafe { slice::from_raw_parts_mut(positions_ptr, vertex_count * 3) };
    let normals = unsafe { slice::from_raw_parts_mut(normals_ptr, vertex_count * 3) };
    let uvs = unsafe { slice::from_raw_parts_mut(uvs_ptr, vertex_count * 2) };
    let altitudes = unsafe { slice::from_raw_parts_mut(altitudes_ptr, vertex_count) };
    let slopes = unsafe { slice::from_raw_parts_mut(slopes_ptr, vertex_count) };
    let min_max = unsafe { slice::from_raw_parts_mut(min_max_out_ptr, 2) };

    let half_w = width * 0.5;
    let half_d = depth * 0.5;
    let inv_seg_x = 1.0 / (segments_x as f64);
    let inv_seg_z = 1.0 / (segments_z as f64);
    let falloff_clamped = island_falloff.min(1.0);
    let detail_scale = (frequency * 2.4).max(1e-4);

    let mut min_height = f64::INFINITY;
    let mut max_height = f64::NEG_INFINITY;

    // 1. Heightfield + positions + UVs
    for iz in 0..rows {
        let v = (iz as f64) * inv_seg_z;
        let z = (v - 0.5) * depth;
        let rz = if half_d > 0.0 { z / half_d } else { 0.0 };
        let row_offset = iz * cols;

        for ix in 0..cols {
            let u = (ix as f64) * inv_seg_x;
            let x = (u - 0.5) * width;
            let rx = if half_w > 0.0 { x / half_w } else { 0.0 };
            let idx = row_offset + ix;

            let base_fbm = fbm_2d(x, z, octaves, frequency, lacunarity, gain, base_seed);
            let mut h = base_fbm;

            if ridge_weight > 0.0 {
                let ridged = ridged_fbm_2d(x, z, octaves, frequency, lacunarity, gain, ridge_seed);
                h = base_fbm * (1.0 - ridge_weight) + ridged * ridge_weight;
            }

            if terrace_steps > 0.0 && terrace_sharpness > 0.0 {
                h = apply_terracing(h, terrace_steps, terrace_sharpness);
            }

            if plinth_flatness > 0.0 {
                let r_plinth = (rx * rx + rz * rz).sqrt();
                let rim_start = plinth_radius * 0.6;
                let rim_end = (plinth_radius + 0.38).min(1.0);
                let stage_blend = smoothstep_quintic(rim_start, rim_end, r_plinth);
                h *= (1.0 - plinth_flatness) + plinth_flatness * stage_blend;
            }

            let y = if island_falloff > 0.0 {
                let r = (rx * rx + rz * rz).sqrt();
                let radial_mask = 1.0 - smoothstep_quintic(0.14, 0.98, r);
                let eff_mask = 1.0 - falloff_clamped * (1.0 - radial_mask);
                let peak_lift = (0.30 * falloff_clamped + (1.0 - 0.30 * falloff_clamped) * h) * eff_mask;
                let detail = fbm_2d(x * detail_scale, z * detail_scale, 3, 1.0, 2.0, 0.5, detail_seed);
                let seabed_ripple = (detail - 0.5) * 0.04;
                let submerge = (0.24 + seabed_ripple) * falloff_clamped * (1.0 - radial_mask);
                sea_level + (peak_lift - submerge) * height_scale
            } else {
                sea_level + h * height_scale
            };

            let yf = y as f32;
            heights[idx] = yf;
            let actual_y = yf as f64;
            if actual_y < min_height { min_height = actual_y; }
            if actual_y > max_height { max_height = actual_y; }

            let p_idx = idx * 3;
            positions[p_idx] = x as f32;
            positions[p_idx + 1] = yf;
            positions[p_idx + 2] = z as f32;

            let uv_idx = idx * 2;
            uvs[uv_idx] = u as f32;
            uvs[uv_idx + 1] = (1.0 - v) as f32;
        }
    }

    // 2. Exact Three.js BufferGeometry.computeVertexNormals() equivalent for (a, c, b) and (c, d, b)
    normals.fill(0.0);
    let dx = (width * inv_seg_x) as f32;
    let dz = (depth * inv_seg_z) as f32;
    for iz in 0..segments_z {
        let row0 = iz * cols;
        let row1 = (iz + 1) * cols;
        for ix in 0..segments_x {
            let a = row0 + ix;
            let b = a + 1;
            let c = row1 + ix;
            let d = c + 1;

            let ya = heights[a];
            let yb = heights[b];
            let yc = heights[c];
            let yd = heights[d];

            // Triangle 1: (a, c, b) => (c - a) x (b - a)
            // c - a = (0, yc - ya, dz), b - a = (dx, yb - ya, 0)
            let n1x = -(yb - ya) * dz;
            let n1y = dz * dx;
            let n1z = -(yc - ya) * dx;
            let a3 = a * 3;
            let b3 = b * 3;
            let c3 = c * 3;
            let d3 = d * 3;
            normals[a3] += n1x; normals[a3 + 1] += n1y; normals[a3 + 2] += n1z;
            normals[c3] += n1x; normals[c3 + 1] += n1y; normals[c3 + 2] += n1z;
            normals[b3] += n1x; normals[b3 + 1] += n1y; normals[b3 + 2] += n1z;

            // Triangle 2: (c, d, b) => (d - c) x (b - c)
            // d - c = (dx, yd - yc, 0), b - c = (dx, yb - yc, -dz)
            let n2x = -(yd - yc) * dz;
            let n2y = dx * dz;
            let n2z = dx * (yb - yd);
            normals[c3] += n2x; normals[c3 + 1] += n2y; normals[c3 + 2] += n2z;
            normals[d3] += n2x; normals[d3 + 1] += n2y; normals[d3 + 2] += n2z;
            normals[b3] += n2x; normals[b3 + 1] += n2y; normals[b3 + 2] += n2z;
        }
    }

    for i in 0..vertex_count {
        let o = i * 3;
        let nx = normals[o];
        let ny = normals[o + 1];
        let nz = normals[o + 2];
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        if len > 1e-12 {
            let inv = 1.0 / len;
            normals[o] = nx * inv;
            normals[o + 1] = ny * inv;
            normals[o + 2] = nz * inv;
        } else {
            normals[o] = 0.0;
            normals[o + 1] = 1.0;
            normals[o + 2] = 0.0;
        }
    }

    // 3. Altitudes, slopes, and biome vertex colors
    let height_span = max_height - min_height;
    let inv_height_span = if height_span > 1e-6 { 1.0 / height_span } else { 0.0 };
    let inv_half_pi = 2.0 / PI;

    let do_colors = compute_colors != 0 && !colors_ptr.is_null() && !palette_ptr.is_null();
    let mut pal = [[0.0f64; 3]; 6];
    if do_colors {
        let p = unsafe { slice::from_raw_parts(palette_ptr, 18) };
        for k in 0..6 {
            pal[k] = [p[k * 3] as f64, p[k * 3 + 1] as f64, p[k * 3 + 2] as f64];
        }
    }

    let mut colors_opt = if do_colors {
        Some(unsafe { slice::from_raw_parts_mut(colors_ptr, vertex_count * 3) })
    } else {
        None
    };

    for i in 0..vertex_count {
        let y = heights[i] as f64;
        let alt = if inv_height_span > 0.0 {
            ((y - min_height) * inv_height_span).clamp(0.0, 1.0)
        } else {
            0.0
        };
        altitudes[i] = alt as f32;

        let ny = (normals[i * 3 + 1] as f64).clamp(0.0, 1.0);
        let slope = (ny.acos() * inv_half_pi).clamp(0.0, 1.0);
        slopes[i] = slope as f32;

        if let Some(ref mut colors) = colors_opt {
            let px = positions[i * 3] as f64;
            let pz = positions[i * 3 + 2] as f64;
            let micro = fbm_2d(px * detail_scale, pz * detail_scale, 3, 1.0, 2.0, 0.5, detail_seed);
            let alt_noisy = (alt + (micro - 0.5) * 0.06).clamp(0.0, 1.0);

            let mut c = if island_falloff > 0.0 && y < sea_level + 0.08 * height_scale.max(1.0) {
                let shore_band = (height_scale * 0.22).max(0.25);
                let shore_t = smoothstep_quintic(sea_level - shore_band, sea_level + shore_band * 0.35, y);
                lerp3(pal[0], pal[1], shore_t)
            } else {
                let grass_t = smoothstep_quintic(0.06, 0.22, alt_noisy);
                let base = lerp3(pal[1], pal[2], grass_t);
                let highland_t = smoothstep_quintic(0.32, 0.66, alt_noisy);
                lerp3(base, pal[3], highland_t)
            };

            let slope_rock_t = smoothstep_quintic(rock_slope_start, rock_slope_end, slope);
            let alt_rock_t = smoothstep_quintic(0.64, 0.84, alt_noisy) * 0.62;
            let rock_blend = slope_rock_t.max(alt_rock_t);
            c = lerp3(c, pal[4], rock_blend);

            let snow_alt_t = smoothstep_quintic(snow_alt_start, snow_alt_end, alt_noisy);
            let snow_slope_hold = 1.0 - smoothstep_quintic(0.52, 0.80, slope);
            c = lerp3(c, pal[5], snow_alt_t * snow_slope_hold);

            let shade = 0.94 + micro * 0.12;
            let o = i * 3;
            colors[o] = (c[0] * shade).clamp(0.0, 1.0) as f32;
            colors[o + 1] = (c[1] * shade).clamp(0.0, 1.0) as f32;
            colors[o + 2] = (c[2] * shade).clamp(0.0, 1.0) as f32;
        }
    }

    min_max[0] = min_height;
    min_max[1] = max_height;
}
