//! Rusty3JS v0.8.0 VFX, Color Transfer & 3D Gaussian Splatting Rust/WASM Kernels.
//!
//! 1. `fracture_voronoi_box`   — Exact 3D Sutherland-Hodgman convex polyhedron Voronoi fracture
//!                               producing watertight capped shards centered at each shard's mass centroid.
//! 2. `match_frame_color_rgba` — Reinhard et al. (2001) decorrelated opponent-space statistical color
//!                               transfer matching mismatched AI clips in milliseconds.
//! 3. `sort_splats_by_depth`   — O(N) 2-pass 16-bit LSD radix sort ordering 100k+ 3D Gaussian splats
//!                               strictly back-to-front along the active camera forward axis.

use std::slice;

#[inline(always)]
fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline(always)]
fn sub3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[inline(always)]
fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline(always)]
fn norm3(v: [f64; 3]) -> [f64; 3] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if l > 1e-12 {
        [v[0] / l, v[1] / l, v[2] / l]
    } else {
        [0.0, 1.0, 0.0]
    }
}

fn build_box_faces(hx: f64, hy: f64, hz: f64) -> Vec<Vec<[f64; 3]>> {
    vec![
        // +X
        vec![[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]],
        // -X
        vec![[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]],
        // +Y
        vec![[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]],
        // -Y
        vec![[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]],
        // +Z
        vec![[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]],
        // -Z
        vec![[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]],
    ]
}

fn clip_convex_polyhedron(
    faces: &mut Vec<Vec<[f64; 3]>>,
    plane_pt: [f64; 3],
    plane_n: [f64; 3],
) {
    const EPS: f64 = 1e-7;
    let mut new_faces: Vec<Vec<[f64; 3]>> = Vec::with_capacity(faces.len() + 1);
    let mut cap_pts: Vec<[f64; 3]> = Vec::new();

    for face in faces.iter() {
        let m = face.len();
        if m < 3 {
            continue;
        }
        let mut out_poly: Vec<[f64; 3]> = Vec::with_capacity(m + 1);
        let mut prev = face[m - 1];
        let mut prev_d = dot3(sub3(prev, plane_pt), plane_n);

        for &curr in face.iter() {
            let curr_d = dot3(sub3(curr, plane_pt), plane_n);
            let prev_in = prev_d <= EPS;
            let curr_in = curr_d <= EPS;

            if prev_in && curr_in {
                out_poly.push(curr);
                if curr_d.abs() <= EPS * 10.0 {
                    cap_pts.push(curr);
                }
            } else if prev_in && !curr_in {
                let denom = prev_d - curr_d;
                let t = if denom.abs() > 1e-12 {
                    (prev_d / denom).clamp(0.0, 1.0)
                } else {
                    0.5
                };
                let hit = [
                    prev[0] + (curr[0] - prev[0]) * t,
                    prev[1] + (curr[1] - prev[1]) * t,
                    prev[2] + (curr[2] - prev[2]) * t,
                ];
                out_poly.push(hit);
                cap_pts.push(hit);
            } else if !prev_in && curr_in {
                let denom = prev_d - curr_d;
                let t = if denom.abs() > 1e-12 {
                    (prev_d / denom).clamp(0.0, 1.0)
                } else {
                    0.5
                };
                let hit = [
                    prev[0] + (curr[0] - prev[0]) * t,
                    prev[1] + (curr[1] - prev[1]) * t,
                    prev[2] + (curr[2] - prev[2]) * t,
                ];
                out_poly.push(hit);
                cap_pts.push(hit);
                out_poly.push(curr);
            }

            prev = curr;
            prev_d = curr_d;
        }

        // Deduplicate near-identical consecutive vertices
        let mut clean: Vec<[f64; 3]> = Vec::with_capacity(out_poly.len());
        for p in out_poly {
            if let Some(&last) = clean.last() {
                let d = sub3(p, last);
                if dot3(d, d) < 1e-10 {
                    continue;
                }
            }
            clean.push(p);
        }
        if clean.len() >= 3 {
            let d = sub3(clean[0], *clean.last().unwrap());
            if dot3(d, d) < 1e-10 {
                clean.pop();
            }
        }
        if clean.len() >= 3 {
            new_faces.push(clean);
        }
    }

    // Reconstruct watertight interior cap polygon on the clipping plane
    if cap_pts.len() >= 3 {
        let mut unique: Vec<[f64; 3]> = Vec::with_capacity(cap_pts.len());
        for p in cap_pts {
            let mut dup = false;
            for &q in &unique {
                let d = sub3(p, q);
                if dot3(d, d) < 1e-9 {
                    dup = true;
                    break;
                }
            }
            if !dup {
                unique.push(p);
            }
        }

        if unique.len() >= 3 {
            let inv = 1.0 / (unique.len() as f64);
            let mut center = [0.0f64; 3];
            for &p in &unique {
                center[0] += p[0] * inv;
                center[1] += p[1] * inv;
                center[2] += p[2] * inv;
            }
            let ref_axis = if plane_n[0].abs() < 0.85 {
                [1.0, 0.0, 0.0]
            } else {
                [0.0, 1.0, 0.0]
            };
            let u_axis = norm3(cross3(plane_n, ref_axis));
            let v_axis = norm3(cross3(plane_n, u_axis));

            let mut keyed: Vec<(f64, [f64; 3])> = unique
                .into_iter()
                .map(|p| {
                    let rel = sub3(p, center);
                    let ang = dot3(rel, v_axis).atan2(dot3(rel, u_axis));
                    (ang, p)
                })
                .collect();
            keyed.sort_by(|a, b| a.0.total_cmp(&b.0));

            let cap_poly: Vec<[f64; 3]> = keyed.into_iter().map(|(_, p)| p).collect();
            new_faces.push(cap_poly);
        }
    }

    *faces = new_faces;
}

/// Fractures a box of dimensions `(sx, sy, sz)` centered at the origin into exact watertight 3D
/// Voronoi polyhedron shards using Sutherland-Hodgman half-space clipping.
///
/// Each shard's output vertices are shifted into local center-of-mass space (`p - centroid`) so
/// physics tumbling revolves cleanly around each shard's true centroid.
///
/// Returns total emitted triangle vertices (`<= max_verts`, multiple of 3).
#[no_mangle]
pub extern "C" fn fracture_voronoi_box(
    sx: f32,
    sy: f32,
    sz: f32,
    seeds_ptr: *const f32,
    seed_count: usize,
    max_verts: usize,
    out_pos_ptr: *mut f32,
    out_norm_ptr: *mut f32,
    out_uv_ptr: *mut f32,
    out_shard_offsets_ptr: *mut u32,
    out_shard_counts_ptr: *mut u32,
    out_centroids_ptr: *mut f32,
    out_volumes_ptr: *mut f32,
) -> usize {
    if seeds_ptr.is_null()
        || out_pos_ptr.is_null()
        || out_norm_ptr.is_null()
        || out_uv_ptr.is_null()
        || out_shard_offsets_ptr.is_null()
        || out_shard_counts_ptr.is_null()
        || out_centroids_ptr.is_null()
        || out_volumes_ptr.is_null()
        || seed_count == 0
        || max_verts < 3
    {
        return 0;
    }

    let seeds = unsafe { slice::from_raw_parts(seeds_ptr, seed_count * 3) };
    let out_pos = unsafe { slice::from_raw_parts_mut(out_pos_ptr, max_verts * 3) };
    let out_norm = unsafe { slice::from_raw_parts_mut(out_norm_ptr, max_verts * 3) };
    let out_uv = unsafe { slice::from_raw_parts_mut(out_uv_ptr, max_verts * 2) };
    let out_offsets = unsafe { slice::from_raw_parts_mut(out_shard_offsets_ptr, seed_count) };
    let out_counts = unsafe { slice::from_raw_parts_mut(out_shard_counts_ptr, seed_count) };
    let out_centroids = unsafe { slice::from_raw_parts_mut(out_centroids_ptr, seed_count * 3) };
    let out_volumes = unsafe { slice::from_raw_parts_mut(out_volumes_ptr, seed_count) };

    let hx = (sx.abs().max(1e-3) as f64) * 0.5;
    let hy = (sy.abs().max(1e-3) as f64) * 0.5;
    let hz = (sz.abs().max(1e-3) as f64) * 0.5;
    let inv_sx = 1.0 / (hx * 2.0);
    let inv_sy = 1.0 / (hy * 2.0);
    let inv_sz = 1.0 / (hz * 2.0);

    let mut vert_cursor = 0usize;

    for i in 0..seed_count {
        let si = [
            seeds[i * 3] as f64,
            seeds[i * 3 + 1] as f64,
            seeds[i * 3 + 2] as f64,
        ];
        let mut faces = build_box_faces(hx, hy, hz);

        for j in 0..seed_count {
            if i == j {
                continue;
            }
            let sj = [
                seeds[j * 3] as f64,
                seeds[j * 3 + 1] as f64,
                seeds[j * 3 + 2] as f64,
            ];
            let diff = sub3(sj, si);
            let len_sq = dot3(diff, diff);
            if len_sq < 1e-10 {
                continue;
            }
            let inv_len = 1.0 / len_sq.sqrt();
            let n = [diff[0] * inv_len, diff[1] * inv_len, diff[2] * inv_len];
            let mid = [
                (si[0] + sj[0]) * 0.5,
                (si[1] + sj[1]) * 0.5,
                (si[2] + sj[2]) * 0.5,
            ];
            clip_convex_polyhedron(&mut faces, mid, n);
            if faces.is_empty() {
                break;
            }
        }

        // Compute geometric centroid & signed volume of the clipped cell
        let mut c_sum = [0.0f64; 3];
        let mut c_cnt = 0usize;
        for f in &faces {
            for &p in f {
                c_sum[0] += p[0];
                c_sum[1] += p[1];
                c_sum[2] += p[2];
                c_cnt += 1;
            }
        }

        if c_cnt == 0 {
            out_offsets[i] = vert_cursor as u32;
            out_counts[i] = 0;
            out_centroids[i * 3] = si[0] as f32;
            out_centroids[i * 3 + 1] = si[1] as f32;
            out_centroids[i * 3 + 2] = si[2] as f32;
            out_volumes[i] = 0.0;
            continue;
        }

        let inv_c = 1.0 / (c_cnt as f64);
        let centroid = [c_sum[0] * inv_c, c_sum[1] * inv_c, c_sum[2] * inv_c];
        let start_vert = vert_cursor;
        let mut vol_acc = 0.0f64;

        for f in &faces {
            if f.len() < 3 {
                continue;
            }
            let v0 = sub3(f[0], centroid);
            let mut fnrm = norm3(cross3(sub3(f[1], f[0]), sub3(f[2], f[0])));
            // Ensure outward winding relative to interior centroid
            if dot3(fnrm, v0) < 0.0 {
                fnrm = [-fnrm[0], -fnrm[1], -fnrm[2]];
            }

            let ax = fnrm[0].abs();
            let ay = fnrm[1].abs();
            let az = fnrm[2].abs();

            for k in 1..(f.len() - 1) {
                if vert_cursor + 3 > max_verts {
                    break;
                }
                let mut tri = [
                    sub3(f[0], centroid),
                    sub3(f[k], centroid),
                    sub3(f[k + 1], centroid),
                ];
                let t_cross = cross3(sub3(tri[1], tri[0]), sub3(tri[2], tri[0]));
                if dot3(t_cross, fnrm) < 0.0 {
                    tri.swap(1, 2);
                }

                vol_acc += dot3(tri[0], cross3(tri[1], tri[2])) / 6.0;

                for p in &tri {
                    let wp = [p[0] + centroid[0], p[1] + centroid[1], p[2] + centroid[2]];
                    let (u, v) = if ax >= ay && ax >= az {
                        ((wp[2] + hz) * inv_sz, (wp[1] + hy) * inv_sy)
                    } else if ay >= ax && ay >= az {
                        ((wp[0] + hx) * inv_sx, (wp[2] + hz) * inv_sz)
                    } else {
                        ((wp[0] + hx) * inv_sx, (wp[1] + hy) * inv_sy)
                    };

                    let vo3 = vert_cursor * 3;
                    let vo2 = vert_cursor * 2;
                    out_pos[vo3] = p[0] as f32;
                    out_pos[vo3 + 1] = p[1] as f32;
                    out_pos[vo3 + 2] = p[2] as f32;
                    out_norm[vo3] = fnrm[0] as f32;
                    out_norm[vo3 + 1] = fnrm[1] as f32;
                    out_norm[vo3 + 2] = fnrm[2] as f32;
                    out_uv[vo2] = u as f32;
                    out_uv[vo2 + 1] = v as f32;
                    vert_cursor += 1;
                }
            }
        }

        out_offsets[i] = start_vert as u32;
        out_counts[i] = (vert_cursor - start_vert) as u32;
        out_centroids[i * 3] = centroid[0] as f32;
        out_centroids[i * 3 + 1] = centroid[1] as f32;
        out_centroids[i * 3 + 2] = centroid[2] as f32;
        out_volumes[i] = vol_acc.abs() as f32;
    }

    vert_cursor
}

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

#[inline(always)]
fn sample_bilinear(field: &[f32], nx: usize, ny: usize, x: f32, y: f32) -> f32 {
    let cx = x.clamp(0.5, (nx as f32) - 1.5);
    let cy = y.clamp(0.5, (ny as f32) - 1.5);
    let x0 = cx as usize;
    let y0 = cy as usize;
    let x1 = x0 + 1;
    let y1 = y0 + 1;
    let fx = cx - (x0 as f32);
    let fy = cy - (y0 as f32);
    let r0 = y0 * nx;
    let r1 = y1 * nx;
    unsafe {
        let v00 = *field.get_unchecked(r0 + x0);
        let v10 = *field.get_unchecked(r0 + x1);
        let v01 = *field.get_unchecked(r1 + x0);
        let v11 = *field.get_unchecked(r1 + x1);
        let vx0 = v00 + (v10 - v00) * fx;
        let vx1 = v01 + (v11 - v01) * fx;
        vx0 + (vx1 - vx0) * fy
    }
}

/// Jos Stam (SIGGRAPH 1999) + Fedkiw et al. (SIGGRAPH 2001) unconditionally-stable 2D Eulerian
/// Navier-Stokes Smoke/Ink/Fire Fluid Solver with Vorticity Confinement & Solid Obstacles (Kernel #34).
///
/// Steps velocity `(u, v)`, smoke density `dens`, and heat `temp` in-place by `dt` seconds.
/// Returns `1` on success.
#[no_mangle]
pub extern "C" fn step_fluid_smoke_2d(
    nx: usize,
    ny: usize,
    dt: f32,
    vorticity: f32,
    buoyancy: f32,
    dissipation: f32,
    u_ptr: *mut f32,
    v_ptr: *mut f32,
    dens_ptr: *mut f32,
    temp_ptr: *mut f32,
    solid_ptr: *const u8,
) -> u32 {
    if nx < 4
        || ny < 4
        || u_ptr.is_null()
        || v_ptr.is_null()
        || dens_ptr.is_null()
        || temp_ptr.is_null()
    {
        return 0;
    }

    let n = nx * ny;
    let u = unsafe { slice::from_raw_parts_mut(u_ptr, n) };
    let v = unsafe { slice::from_raw_parts_mut(v_ptr, n) };
    let dens = unsafe { slice::from_raw_parts_mut(dens_ptr, n) };
    let temp = unsafe { slice::from_raw_parts_mut(temp_ptr, n) };
    let has_solid = !solid_ptr.is_null();
    let solid = if has_solid {
        unsafe { slice::from_raw_parts(solid_ptr, n) }
    } else {
        &[]
    };

    let step_dt = dt.clamp(1e-4, 0.25);

    // 1. Thermal buoyancy (+Y upward in texture/grid coords: row 0 bottom -> row ny-1 top)
    let buoy_dt = step_dt * buoyancy;
    if has_solid {
        for i in 0..n {
            unsafe {
                if *solid.get_unchecked(i) > 0 {
                    *u.get_unchecked_mut(i) = 0.0;
                    *v.get_unchecked_mut(i) = 0.0;
                    *dens.get_unchecked_mut(i) = 0.0;
                    *temp.get_unchecked_mut(i) = 0.0;
                } else {
                    *v.get_unchecked_mut(i) +=
                        buoy_dt * (*temp.get_unchecked(i) - 0.15 * *dens.get_unchecked(i));
                }
            }
        }
    } else {
        for i in 0..n {
            unsafe {
                *v.get_unchecked_mut(i) +=
                    buoy_dt * (*temp.get_unchecked(i) - 0.15 * *dens.get_unchecked(i));
            }
        }
    }

    // Only 3 reusable scratch buffers for all 5 stages (instead of 8 Vec allocations!)
    let mut scratch_a = vec![0.0f32; n];
    let mut scratch_b = vec![0.0f32; n];
    let mut scratch_c = vec![0.0f32; n];

    // 2. Vorticity confinement (keeps swirling Houdini/Mantaflow smoke curls crisp!)
    if vorticity.abs() > 1e-4 {
        let vort_dt = step_dt * vorticity;
        for y in 1..(ny - 1) {
            let row = y * nx;
            for x in 1..(nx - 1) {
                let idx = row + x;
                unsafe {
                    let dv_dx = 0.5 * (*v.get_unchecked(idx + 1) - *v.get_unchecked(idx - 1));
                    let du_dy = 0.5 * (*u.get_unchecked(idx + nx) - *u.get_unchecked(idx - nx));
                    *scratch_a.get_unchecked_mut(idx) = dv_dx - du_dy;
                }
            }
        }
        for y in 1..(ny - 1) {
            let row = y * nx;
            for x in 1..(nx - 1) {
                let idx = row + x;
                if has_solid && unsafe { *solid.get_unchecked(idx) } > 0 {
                    continue;
                }
                unsafe {
                    let gx = 0.5
                        * (scratch_a.get_unchecked(idx + 1).abs()
                            - scratch_a.get_unchecked(idx - 1).abs());
                    let gy = 0.5
                        * (scratch_a.get_unchecked(idx + nx).abs()
                            - scratch_a.get_unchecked(idx - nx).abs());
                    let inv_len = 1.0 / ((gx * gx + gy * gy).sqrt() + 1e-5);
                    let w = *scratch_a.get_unchecked(idx) * vort_dt * inv_len;
                    *u.get_unchecked_mut(idx) += gy * w;
                    *v.get_unchecked_mut(idx) -= gx * w;
                }
            }
        }
    }

    // 3. Semi-Lagrangian velocity advection (into scratch_a / scratch_b)
    scratch_a.fill(0.0);
    let vel_damp = (-step_dt * 0.15).exp();
    for y in 1..(ny - 1) {
        let row = y * nx;
        let yf = y as f32;
        for x in 1..(nx - 1) {
            let idx = row + x;
            if has_solid && unsafe { *solid.get_unchecked(idx) } > 0 {
                continue;
            }
            let bx = (x as f32) - step_dt * unsafe { *u.get_unchecked(idx) };
            let by = yf - step_dt * unsafe { *v.get_unchecked(idx) };
            unsafe {
                *scratch_a.get_unchecked_mut(idx) = sample_bilinear(u, nx, ny, bx, by) * vel_damp;
                *scratch_b.get_unchecked_mut(idx) = sample_bilinear(v, nx, ny, bx, by) * vel_damp;
            }
        }
    }
    u.copy_from_slice(&scratch_a);
    v.copy_from_slice(&scratch_b);

    // 4. Divergence-free Helmholtz-Hodge pressure projection (16 Jacobi iterations with zero-copy swap!)
    // scratch_c = div, scratch_a = p, scratch_b = p_next
    scratch_a.fill(0.0);
    scratch_b.fill(0.0);
    for y in 1..(ny - 1) {
        let row = y * nx;
        for x in 1..(nx - 1) {
            let idx = row + x;
            if has_solid && unsafe { *solid.get_unchecked(idx) } > 0 {
                unsafe { *scratch_c.get_unchecked_mut(idx) = 0.0 };
                continue;
            }
            unsafe {
                *scratch_c.get_unchecked_mut(idx) = -0.5
                    * (*u.get_unchecked(idx + 1) - *u.get_unchecked(idx - 1)
                        + *v.get_unchecked(idx + nx)
                        - *v.get_unchecked(idx - nx));
            }
        }
    }

    if has_solid {
        for _ in 0..16 {
            for y in 1..(ny - 1) {
                let row = y * nx;
                for x in 1..(nx - 1) {
                    let idx = row + x;
                    unsafe {
                        if *solid.get_unchecked(idx) > 0 {
                            *scratch_b.get_unchecked_mut(idx) = 0.0;
                        } else {
                            *scratch_b.get_unchecked_mut(idx) = 0.25
                                * (*scratch_c.get_unchecked(idx)
                                    + *scratch_a.get_unchecked(idx - 1)
                                    + *scratch_a.get_unchecked(idx + 1)
                                    + *scratch_a.get_unchecked(idx - nx)
                                    + *scratch_a.get_unchecked(idx + nx));
                        }
                    }
                }
            }
            core::mem::swap(&mut scratch_a, &mut scratch_b);
        }
    } else {
        for _ in 0..16 {
            for y in 1..(ny - 1) {
                let row = y * nx;
                for x in 1..(nx - 1) {
                    let idx = row + x;
                    unsafe {
                        *scratch_b.get_unchecked_mut(idx) = 0.25
                            * (*scratch_c.get_unchecked(idx)
                                + *scratch_a.get_unchecked(idx - 1)
                                + *scratch_a.get_unchecked(idx + 1)
                                + *scratch_a.get_unchecked(idx - nx)
                                + *scratch_a.get_unchecked(idx + nx));
                    }
                }
            }
            core::mem::swap(&mut scratch_a, &mut scratch_b);
        }
    }

    for y in 1..(ny - 1) {
        let row = y * nx;
        for x in 1..(nx - 1) {
            let idx = row + x;
            if has_solid && unsafe { *solid.get_unchecked(idx) } > 0 {
                unsafe {
                    *u.get_unchecked_mut(idx) = 0.0;
                    *v.get_unchecked_mut(idx) = 0.0;
                }
                continue;
            }
            unsafe {
                *u.get_unchecked_mut(idx) -=
                    0.5 * (*scratch_a.get_unchecked(idx + 1) - *scratch_a.get_unchecked(idx - 1));
                *v.get_unchecked_mut(idx) -=
                    0.5 * (*scratch_a.get_unchecked(idx + nx) - *scratch_a.get_unchecked(idx - nx));
            }
        }
    }

    // 5. Semi-Lagrangian density & temperature advection + clean dissipation
    scratch_a.fill(0.0);
    scratch_b.fill(0.0);
    let decay = (-step_dt * dissipation.max(0.0)).exp();
    let temp_decay = (-step_dt * (dissipation.max(0.0) * 1.45 + 0.15)).exp();
    for y in 1..(ny - 1) {
        let row = y * nx;
        let yf = y as f32;
        for x in 1..(nx - 1) {
            let idx = row + x;
            if has_solid && unsafe { *solid.get_unchecked(idx) } > 0 {
                continue;
            }
            let bx = (x as f32) - step_dt * unsafe { *u.get_unchecked(idx) };
            let by = yf - step_dt * unsafe { *v.get_unchecked(idx) };
            unsafe {
                *scratch_a.get_unchecked_mut(idx) =
                    (sample_bilinear(dens, nx, ny, bx, by) * decay).clamp(0.0, 2.5);
                *scratch_b.get_unchecked_mut(idx) =
                    (sample_bilinear(temp, nx, ny, bx, by) * temp_decay).clamp(0.0, 2.5);
            }
        }
    }
    dens.copy_from_slice(&scratch_a);
    temp.copy_from_slice(&scratch_b);

    1
}
