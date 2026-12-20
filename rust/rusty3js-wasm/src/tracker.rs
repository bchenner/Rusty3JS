//! Pyramidal Lucas-Kanade Sparse Optical Flow & RANSAC Camera Motion Tracker for Rusty3JS v0.7.0.
//!
//! Enables existing MP4 videos to drive 3D world-space environmental typography (After Effects
//! 3D Camera Tracker / Mocha Planar Track style) with zero external CV libraries:
//! - 3-level 2x Gaussian image pyramid (`L0`, `L1`, `L2`)
//! - Spatially stratified Shi-Tomasi corner selection (grid-balanced across walls, road, background)
//! - Coarse-to-fine sub-pixel iterative Lucas-Kanade optical flow (`7x7` patch, bilinear sampling)
//! - Deterministic RANSAC 2D Similarity Transform solver (`dx`, `dy`, `scale`, `rotation`) + least-squares refit
//!   that rejects moving foreground cars/actors and locks strictly to the background camera motion.

use std::slice;

#[inline(always)]
fn sample_bilinear(img: &[f32], w: usize, h: usize, x: f32, y: f32) -> f32 {
    let wf = (w - 1) as f32;
    let hf = (h - 1) as f32;
    let cx = x.clamp(0.0, wf);
    let cy = y.clamp(0.0, hf);
    let x0 = cx.floor() as usize;
    let y0 = cy.floor() as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let fx = cx - (x0 as f32);
    let fy = cy - (y0 as f32);
    let r0 = y0 * w;
    let r1 = y1 * w;
    unsafe {
        let v00 = *img.get_unchecked(r0 + x0);
        let v10 = *img.get_unchecked(r0 + x1);
        let v01 = *img.get_unchecked(r1 + x0);
        let v11 = *img.get_unchecked(r1 + x1);
        let top = v00 + (v10 - v00) * fx;
        let bot = v01 + (v11 - v01) * fx;
        top + (bot - top) * fy
    }
}

fn rgba_to_gray(rgba: &[u8], w: usize, h: usize) -> Vec<f32> {
    let n = w * h;
    let mut out = vec![0.0f32; n];
    let inv255 = 1.0f32 / 255.0;
    for i in 0..n {
        let o = i * 4;
        unsafe {
            let r = *rgba.get_unchecked(o) as f32;
            let g = *rgba.get_unchecked(o + 1) as f32;
            let b = *rgba.get_unchecked(o + 2) as f32;
            *out.get_unchecked_mut(i) = (0.2126 * r + 0.7152 * g + 0.0722 * b) * inv255;
        }
    }
    out
}

fn downsample_2x(src: &[f32], w: usize, h: usize) -> (Vec<f32>, usize, usize) {
    let nw = (w >> 1).max(2);
    let nh = (h >> 1).max(2);
    let mut dst = vec![0.0f32; nw * nh];
    for y in 0..nh {
        let sy0 = (y * 2).min(h - 1);
        let sy1 = (sy0 + 1).min(h - 1);
        let r0 = sy0 * w;
        let r1 = sy1 * w;
        let dr = y * nw;
        for x in 0..nw {
            let sx0 = (x * 2).min(w - 1);
            let sx1 = (sx0 + 1).min(w - 1);
            unsafe {
                let s = *src.get_unchecked(r0 + sx0)
                    + *src.get_unchecked(r0 + sx1)
                    + *src.get_unchecked(r1 + sx0)
                    + *src.get_unchecked(r1 + sx1);
                *dst.get_unchecked_mut(dr + x) = s * 0.25;
            }
        }
    }
    (dst, nw, nh)
}

fn select_stratified_corners(gray: &[f32], w: usize, h: usize, max_features: usize) -> Vec<(f32, f32)> {
    let cols = 8usize;
    let rows = 6usize;
    let per_cell = (max_features / (cols * rows)).max(1).min(4);
    let margin = 6usize;
    if w <= margin * 2 + 2 || h <= margin * 2 + 2 {
        return Vec::new();
    }

    let cell_w = ((w - margin * 2) as f32) / (cols as f32);
    let cell_h = ((h - margin * 2) as f32) / (rows as f32);
    let mut pts: Vec<(f32, f32)> = Vec::with_capacity(max_features);

    for cr in 0..rows {
        let y_lo = (margin + ((cr as f32) * cell_h) as usize).max(margin);
        let y_hi = (margin + (((cr + 1) as f32) * cell_h) as usize).min(h - margin);
        for cc in 0..cols {
            let x_lo = (margin + ((cc as f32) * cell_w) as usize).max(margin);
            let x_hi = (margin + (((cc + 1) as f32) * cell_w) as usize).min(w - margin);

            let mut best: Vec<(f32, usize, usize)> = Vec::with_capacity(per_cell + 1);
            let mut y = y_lo;
            while y < y_hi {
                let mut x = x_lo;
                while x < x_hi {
                    // 3x3 structure tensor around (x, y)
                    let mut sxx = 0.0f32;
                    let mut syy = 0.0f32;
                    let mut sxy = 0.0f32;
                    for dy in -1isize..=1isize {
                        let py = (y as isize + dy) as usize;
                        let row_m = (py - 1) * w;
                        let row_c = py * w;
                        let row_p = (py + 1) * w;
                        for dx in -1isize..=1isize {
                            let px = (x as isize + dx) as usize;
                            unsafe {
                                let gx = (*gray.get_unchecked(row_c + px + 1)
                                    - *gray.get_unchecked(row_c + px - 1))
                                    * 0.5;
                                let gy = (*gray.get_unchecked(row_p + px)
                                    - *gray.get_unchecked(row_m + px))
                                    * 0.5;
                                sxx += gx * gx;
                                syy += gy * gy;
                                sxy += gx * gy;
                            }
                        }
                    }
                    let tr = sxx + syy;
                    let diff = sxx - syy;
                    let disc = (diff * diff + 4.0 * sxy * sxy).sqrt();
                    let min_eig = 0.5 * (tr - disc);

                    if min_eig > 0.0004 {
                        // Keep top `per_cell` well-separated corners in this grid cell
                        let too_close = best.iter().any(|&(_, bx, by)| {
                            let ddx = (bx as isize) - (x as isize);
                            let ddy = (by as isize) - (y as isize);
                            ddx * ddx + ddy * ddy < 25
                        });
                        if !too_close {
                            best.push((min_eig, x, y));
                            best.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
                            if best.len() > per_cell {
                                best.pop();
                            }
                        }
                    }
                    x += 2;
                }
                y += 2;
            }
            for &(_, bx, by) in &best {
                pts.push((bx as f32, by as f32));
                if pts.len() >= max_features {
                    return pts;
                }
            }
        }
    }
    pts
}

fn lk_track_level(
    prev: &[f32],
    curr: &[f32],
    w: usize,
    h: usize,
    px: f32,
    py: f32,
    init_ux: f32,
    init_uy: f32,
) -> Option<(f32, f32)> {
    let win_r = 3isize;
    if px < 4.0 || py < 4.0 || px > (w as f32) - 5.0 || py > (h as f32) - 5.0 {
        return None;
    }

    // Precompute spatial gradient tensor G on prev patch
    let mut gxx = 0.0f32;
    let mut gyy = 0.0f32;
    let mut gxy = 0.0f32;
    let mut patch_i = [0.0f32; 49];
    let mut patch_gx = [0.0f32; 49];
    let mut patch_gy = [0.0f32; 49];
    let mut k = 0usize;

    for dy in -win_r..=win_r {
        let sy = py + (dy as f32);
        for dx in -win_r..=win_r {
            let sx = px + (dx as f32);
            let iv = sample_bilinear(prev, w, h, sx, sy);
            let gx = (sample_bilinear(prev, w, h, sx + 1.0, sy)
                - sample_bilinear(prev, w, h, sx - 1.0, sy))
                * 0.5;
            let gy = (sample_bilinear(prev, w, h, sx, sy + 1.0)
                - sample_bilinear(prev, w, h, sx, sy - 1.0))
                * 0.5;
            patch_i[k] = iv;
            patch_gx[k] = gx;
            patch_gy[k] = gy;
            gxx += gx * gx;
            gyy += gy * gy;
            gxy += gx * gy;
            k += 1;
        }
    }

    let det = gxx * gyy - gxy * gxy;
    if det.abs() < 1e-7 {
        return None;
    }
    let inv_det = 1.0 / det;

    let mut ux = init_ux;
    let mut uy = init_uy;

    for _ in 0..5 {
        let cx = px + ux;
        let cy = py + uy;
        if cx < 3.0 || cy < 3.0 || cx > (w as f32) - 4.0 || cy > (h as f32) - 4.0 {
            return None;
        }

        let mut bx = 0.0f32;
        let mut by = 0.0f32;
        let mut idx = 0usize;
        for dy in -win_r..=win_r {
            let ty = cy + (dy as f32);
            for dx in -win_r..=win_r {
                let tx = cx + (dx as f32);
                let dt = patch_i[idx] - sample_bilinear(curr, w, h, tx, ty);
                bx += dt * patch_gx[idx];
                by += dt * patch_gy[idx];
                idx += 1;
            }
        }

        let step_x = (gyy * bx - gxy * by) * inv_det;
        let step_y = (-gxy * bx + gxx * by) * inv_det;
        ux += step_x;
        uy += step_y;

        if step_x * step_x + step_y * step_y < 1e-4 {
            break;
        }
    }

    // Verify final patch photometric residual so occluded/bad tracks are rejected
    let cx = px + ux;
    let cy = py + uy;
    if cx < 3.0 || cy < 3.0 || cx > (w as f32) - 4.0 || cy > (h as f32) - 4.0 {
        return None;
    }
    let mut err_sum = 0.0f32;
    let mut idx = 0usize;
    for dy in -win_r..=win_r {
        for dx in -win_r..=win_r {
            let d = patch_i[idx] - sample_bilinear(curr, w, h, cx + dx as f32, cy + dy as f32);
            err_sum += d.abs();
            idx += 1;
        }
    }
    if err_sum / 49.0 > 0.18 {
        return None;
    }
    Some((ux, uy))
}

/// Estimates 2D camera motion `(dx_norm, dy_norm, scale, rot_rad)` between two consecutive RGBA frames
/// using 3-level Pyramidal Lucas-Kanade optical flow + deterministic RANSAC similarity fitting.
///
/// `out_params` (length >= 8): `[ dx_norm, dy_norm, scale, rot_rad, inliers, tracked, confidence, mean_flow_px ]`.
/// Returns number of RANSAC inliers.
#[no_mangle]
pub extern "C" fn track_frame_motion_rgba(
    prev_rgba_ptr: *const u8,
    curr_rgba_ptr: *const u8,
    width: usize,
    height: usize,
    max_features: usize,
    out_params_ptr: *mut f32,
) -> usize {
    if prev_rgba_ptr.is_null()
        || curr_rgba_ptr.is_null()
        || out_params_ptr.is_null()
        || width < 32
        || height < 32
    {
        return 0;
    }

    let n_bytes = width * height * 4;
    let prev_rgba = unsafe { slice::from_raw_parts(prev_rgba_ptr, n_bytes) };
    let curr_rgba = unsafe { slice::from_raw_parts(curr_rgba_ptr, n_bytes) };
    let out = unsafe { slice::from_raw_parts_mut(out_params_ptr, 8) };

    // Neutral identity fallback
    out[0] = 0.0;
    out[1] = 0.0;
    out[2] = 1.0;
    out[3] = 0.0;
    out[4] = 0.0;
    out[5] = 0.0;
    out[6] = 0.0;
    out[7] = 0.0;

    let g0_prev = rgba_to_gray(prev_rgba, width, height);
    let g0_curr = rgba_to_gray(curr_rgba, width, height);

    let (g1_prev, w1, h1) = downsample_2x(&g0_prev, width, height);
    let (g1_curr, _, _) = downsample_2x(&g0_curr, width, height);
    let (g2_prev, w2, h2) = downsample_2x(&g1_prev, w1, h1);
    let (g2_curr, _, _) = downsample_2x(&g1_curr, w1, h1);

    let max_f = max_features.clamp(16, 192);
    let corners = select_stratified_corners(&g0_prev, width, height, max_f);
    if corners.len() < 4 {
        return 0;
    }

    let cx = (width as f32) * 0.5;
    let cy = (height as f32) * 0.5;
    let mut matches: Vec<(f32, f32, f32, f32)> = Vec::with_capacity(corners.len());

    for &(px, py) in &corners {
        let mut ux = 0.0f32;
        let mut uy = 0.0f32;

        if w2 >= 16 && h2 >= 16 {
            if let Some((u2x, u2y)) = lk_track_level(&g2_prev, &g2_curr, w2, h2, px * 0.25, py * 0.25, 0.0, 0.0) {
                ux = u2x * 2.0;
                uy = u2y * 2.0;
            }
        }
        if let Some((u1x, u1y)) = lk_track_level(&g1_prev, &g1_curr, w1, h1, px * 0.5, py * 0.5, ux, uy) {
            ux = u1x * 2.0;
            uy = u1y * 2.0;
        }
        if let Some((u0x, u0y)) = lk_track_level(&g0_prev, &g0_curr, width, height, px, py, ux, uy) {
            let flow_mag = (u0x * u0x + u0y * u0y).sqrt();
            if flow_mag <= (width.max(height) as f32) * 0.22 {
                // Store centered coordinates: (x0, y0) -> (x1, y1)
                matches.push((px - cx, py - cy, (px + u0x) - cx, (py + u0y) - cy));
            }
        }
    }

    let n_m = matches.len();
    out[5] = n_m as f32;
    if n_m < 3 {
        return 0;
    }

    // Deterministic RANSAC over 2-point similarity hypotheses:
    // x1 = a*x0 - b*y0 + tx
    // y1 = b*x0 + a*y0 + ty
    let mut best_inliers = 0usize;
    let mut best_model = (1.0f32, 0.0f32, 0.0f32, 0.0f32);
    let thresh_sq = 2.5f32 * 2.5f32;
    let mut seed: u32 = 0x9E37_79B9;

    for _ in 0..80 {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let i0 = (seed as usize) % n_m;
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let i1 = (seed as usize) % n_m;
        if i0 == i1 {
            continue;
        }

        let (x0a, y0a, x1a, y1a) = matches[i0];
        let (x0b, y0b, x1b, y1b) = matches[i1];
        let dx0 = x0b - x0a;
        let dy0 = y0b - y0a;
        let len0_sq = dx0 * dx0 + dy0 * dy0;
        if len0_sq < 64.0 {
            continue;
        }
        let dx1 = x1b - x1a;
        let dy1 = y1b - y1a;

        let a = (dx0 * dx1 + dy0 * dy1) / len0_sq;
        let b = (dx0 * dy1 - dy0 * dx1) / len0_sq;
        let sc = (a * a + b * b).sqrt();
        if !(0.82..=1.22).contains(&sc) {
            continue;
        }
        let tx = x1a - (a * x0a - b * y0a);
        let ty = y1a - (b * x0a + a * y0a);

        let mut count = 0usize;
        for &(mx0, my0, mx1, my1) in &matches {
            let px1 = a * mx0 - b * my0 + tx;
            let py1 = b * mx0 + a * my0 + ty;
            let ex = px1 - mx1;
            let ey = py1 - my1;
            if ex * ex + ey * ey <= thresh_sq {
                count += 1;
            }
        }
        if count > best_inliers {
            best_inliers = count;
            best_model = (a, b, tx, ty);
        }
    }

    if best_inliers < 3 {
        return 0;
    }

    // Closed-form Procrustes least-squares refit over all RANSAC inliers
    let (ba, bb, btx, bty) = best_model;
    let mut sx0 = 0.0f64;
    let mut sy0 = 0.0f64;
    let mut sx1 = 0.0f64;
    let mut sy1 = 0.0f64;
    let mut inlier_pts: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(best_inliers);
    let mut flow_sum = 0.0f64;

    for &(mx0, my0, mx1, my1) in &matches {
        let px1 = ba * mx0 - bb * my0 + btx;
        let py1 = bb * mx0 + ba * my0 + bty;
        let ex = px1 - mx1;
        let ey = py1 - my1;
        if ex * ex + ey * ey <= thresh_sq {
            let (x0, y0, x1, y1) = (mx0 as f64, my0 as f64, mx1 as f64, my1 as f64);
            sx0 += x0;
            sy0 += y0;
            sx1 += x1;
            sy1 += y1;
            flow_sum += ((x1 - x0).powi(2) + (y1 - y0).powi(2)).sqrt();
            inlier_pts.push((x0, y0, x1, y1));
        }
    }

    let k = inlier_pts.len() as f64;
    let mx0 = sx0 / k;
    let my0 = sy0 / k;
    let mx1 = sx1 / k;
    let my1 = sy1 / k;

    let mut num_a = 0.0f64;
    let mut num_b = 0.0f64;
    let mut den = 0.0f64;

    for &(x0, y0, x1, y1) in &inlier_pts {
        let u0 = x0 - mx0;
        let v0 = y0 - my0;
        let u1 = x1 - mx1;
        let v1 = y1 - my1;
        num_a += u0 * u1 + v0 * v1;
        num_b += u0 * v1 - v0 * u1;
        den += u0 * u0 + v0 * v0;
    }

    let (fa, fb) = if den > 1e-6 {
        (num_a / den, num_b / den)
    } else {
        (1.0, 0.0)
    };
    let ftx = mx1 - (fa * mx0 - fb * my0);
    let fty = my1 - (fb * mx0 + fa * my0);
    let scale = (fa * fa + fb * fb).sqrt().clamp(0.85, 1.18);
    let rot = fb.atan2(fa);
    let confidence = ((inlier_pts.len() as f32) / (n_m as f32)).clamp(0.0, 1.0);

    out[0] = (ftx as f32) / (width as f32);
    out[1] = (fty as f32) / (height as f32);
    out[2] = scale as f32;
    out[3] = rot as f32;
    out[4] = inlier_pts.len() as f32;
    out[5] = n_m as f32;
    out[6] = confidence;
    out[7] = (flow_sum / k) as f32;

    inlier_pts.len()
}

/// Extracts a soft foreground subject matte (`0 = background`, `255 = foreground subject`) from an
/// RGBA frame (plus optional previous frame for motion saliency) so "Giant Text Behind Subject"
/// (Khantrast AMV / After Effects Roto Brush style) works automatically even without an external mask!
///
/// Combines:
/// 1. Border-vs-interior Lab/RGB background color distribution model (samples frame border ring as background)
/// 2. Center-weighted spatial prior (subjects in music videos & AMVs occupy the central 60% portrait region)
/// 3. Optional temporal motion saliency against `prev_rgba_ptr` (moving characters stand out from static bg)
/// 4. Separable 3x3 edge-preserving smooth pass for clean hair/shoulder matte edges.
///
/// Writes `width * height * 4` RGBA bytes into `out_matte_rgba_ptr` (alpha mask duplicated across RGB).
/// Returns number of foreground pixels (`matte >= 128`).
#[no_mangle]
pub extern "C" fn extract_subject_matte_rgba(
    curr_rgba_ptr: *const u8,
    prev_rgba_ptr: *const u8,
    width: usize,
    height: usize,
    sensitivity: f32,
    out_matte_rgba_ptr: *mut u8,
) -> usize {
    if curr_rgba_ptr.is_null() || out_matte_rgba_ptr.is_null() || width < 8 || height < 8 {
        return 0;
    }

    let n = width * height;
    let curr = unsafe { slice::from_raw_parts(curr_rgba_ptr, n * 4) };
    let has_prev = !prev_rgba_ptr.is_null();
    let prev = if has_prev {
        unsafe { slice::from_raw_parts(prev_rgba_ptr, n * 4) }
    } else {
        curr
    };
    let out = unsafe { slice::from_raw_parts_mut(out_matte_rgba_ptr, n * 4) };

    // 1. Estimate background color mean + variance from left, right, and top frame borders
    let border_x = (width / 10).max(2);
    let border_y = (height / 10).max(2);
    let mut sum_r = 0.0f64;
    let mut sum_g = 0.0f64;
    let mut sum_b = 0.0f64;
    let mut sq_r = 0.0f64;
    let mut sq_g = 0.0f64;
    let mut sq_b = 0.0f64;
    let mut b_cnt = 0usize;

    for y in 0..height {
        let is_top = y < border_y;
        let row = y * width;
        for x in 0..width {
            if is_top || x < border_x || x >= width - border_x {
                let o = (row + x) * 4;
                unsafe {
                    let r = (*curr.get_unchecked(o) as f64) / 255.0;
                    let g = (*curr.get_unchecked(o + 1) as f64) / 255.0;
                    let b = (*curr.get_unchecked(o + 2) as f64) / 255.0;
                    sum_r += r;
                    sum_g += g;
                    sum_b += b;
                    sq_r += r * r;
                    sq_g += g * g;
                    sq_b += b * b;
                    b_cnt += 1;
                }
            }
        }
    }

    let inv_b = 1.0 / (b_cnt.max(1) as f64);
    let mean_r = (sum_r * inv_b) as f32;
    let mean_g = (sum_g * inv_b) as f32;
    let mean_b = (sum_b * inv_b) as f32;
    let std_r = ((sq_r * inv_b - (mean_r as f64).powi(2)).max(0.012)).sqrt() as f32;
    let std_g = ((sq_g * inv_b - (mean_g as f64).powi(2)).max(0.012)).sqrt() as f32;
    let std_b = ((sq_b * inv_b - (mean_b as f64).powi(2)).max(0.012)).sqrt() as f32;

    let sens = sensitivity.clamp(0.4, 2.5);
    let inv_w = 1.0 / (width as f32);
    let inv_h = 1.0 / (height as f32);
    let mut raw_mask = vec![0.0f32; n];

    for y in 0..height {
        let ny = (y as f32) * inv_h;
        // Portrait/subject prior: centered horizontally, slightly lower-center vertically
        let dy = (ny - 0.56) * 1.45;
        let row = y * width;
        for x in 0..width {
            let nx = (x as f32) * inv_w;
            let dx = (nx - 0.50) * 1.95;
            let dist_sq = dx * dx + dy * dy;
            let spatial_prior = (-dist_sq * 1.35).exp();

            let o = (row + x) * 4;
            let (r, g, b) = unsafe {
                (
                    (*curr.get_unchecked(o) as f32) / 255.0,
                    (*curr.get_unchecked(o + 1) as f32) / 255.0,
                    (*curr.get_unchecked(o + 2) as f32) / 255.0,
                )
            };

            let dr = (r - mean_r) / std_r;
            let dg = (g - mean_g) / std_g;
            let db = (b - mean_b) / std_b;
            let color_dist = ((dr * dr + dg * dg + db * db) * 0.3333).sqrt();
            let color_score = ((color_dist - 0.55) / 1.45).clamp(0.0, 1.0);

            let motion_score = if has_prev {
                let (pr, pg, pb) = unsafe {
                    (
                        (*prev.get_unchecked(o) as f32) / 255.0,
                        (*prev.get_unchecked(o + 1) as f32) / 255.0,
                        (*prev.get_unchecked(o + 2) as f32) / 255.0,
                    )
                };
                (((r - pr).abs() + (g - pg).abs() + (b - pb).abs()) * 2.4).clamp(0.0, 1.0)
            } else {
                0.0
            };

            // Combine color contrast against border + motion saliency, gated softly by spatial prior
            let combined = (color_score * 0.72 + motion_score * 0.35) * (0.28 + 0.92 * spatial_prior) * sens;
            let soft = ((combined - 0.32) / 0.34).clamp(0.0, 1.0);
            raw_mask[row + x] = soft * soft * (3.0 - 2.0 * soft);
        }
    }

    // 1b. O(W*H) directional interior silhouette closure: fills skin/shirt holes bounded
    // on left, right (within portrait span), and top by strong silhouette contours!
    let max_span = (width * 34 / 100).max(8);
    let mut dist_left = vec![max_span + 1; n];
    let mut dist_right = vec![max_span + 1; n];
    let mut has_top = vec![false; n];

    for y in 0..height {
        let row = y * width;
        let mut d = max_span + 1;
        for x in 0..width {
            if raw_mask[row + x] >= 0.55 {
                d = 0;
            } else if d <= max_span {
                d += 1;
            }
            dist_left[row + x] = d;
        }
        d = max_span + 1;
        for x in (0..width).rev() {
            if raw_mask[row + x] >= 0.55 {
                d = 0;
            } else if d <= max_span {
                d += 1;
            }
            dist_right[row + x] = d;
        }
    }

    for x in 0..width {
        let mut seen = false;
        for y in 0..height {
            let idx = y * width + x;
            if raw_mask[idx] >= 0.55 {
                seen = true;
            }
            has_top[idx] = seen;
        }
    }

    for idx in 0..n {
        if raw_mask[idx] < 0.98
            && has_top[idx]
            && dist_left[idx] + dist_right[idx] <= max_span
        {
            raw_mask[idx] = 1.0;
        }
    }

    // 2. Smooth 3x3 box pass to suppress pixel noise & feather silhouette cleanly
    let mut fg_count = 0usize;
    for y in 0..height {
        let y0 = y.saturating_sub(1);
        let y2 = (y + 1).min(height - 1);
        for x in 0..width {
            let x0 = x.saturating_sub(1);
            let x2 = (x + 1).min(width - 1);
            let acc = raw_mask[y0 * width + x0]
                + raw_mask[y0 * width + x]
                + raw_mask[y0 * width + x2]
                + raw_mask[y * width + x0]
                + raw_mask[y * width + x] * 2.0
                + raw_mask[y * width + x2]
                + raw_mask[y2 * width + x0]
                + raw_mask[y2 * width + x]
                + raw_mask[y2 * width + x2];
            let m = (acc * 0.1).clamp(0.0, 1.0);
            let byte = (m * 255.0 + 0.5) as u8;
            if byte >= 128 {
                fg_count += 1;
            }
            let o = (y * width + x) * 4;
            unsafe {
                *out.get_unchecked_mut(o) = byte;
                *out.get_unchecked_mut(o + 1) = byte;
                *out.get_unchecked_mut(o + 2) = byte;
                *out.get_unchecked_mut(o + 3) = 255;
            }
        }
    }

    fg_count
}

/// Extracts a 4-color art-directed palette from a video frame so lyrics, borders, pills, and glow
/// automatically harmonize with the clip's real color grading (e.g., Khantrast warm amber/orange on
/// golden anime, or electric cyan/crimson on night footage).
///
/// `out_palette_ptr` (length >= 12 floats, RGB in `[0, 1]`):
/// - `[0..3]`  dominant background tone
/// - `[3..6]`  vibrant primary accent (highest saturation × frequency)
/// - `[6..9]`  secondary complementary/warm-or-cool highlight accent
/// - `[9..12]` contrast-safe ink/text color (bright cream on dark footage, deep charcoal on bright footage)
///
/// Returns average scene luminance in `[0, 1]`.
#[no_mangle]
pub extern "C" fn extract_scene_palette_rgba(
    rgba_ptr: *const u8,
    width: usize,
    height: usize,
    out_palette_ptr: *mut f32,
) -> f32 {
    if rgba_ptr.is_null() || out_palette_ptr.is_null() || width == 0 || height == 0 {
        return 0.5;
    }

    let n = width * height;
    let rgba = unsafe { slice::from_raw_parts(rgba_ptr, n * 4) };
    let out = unsafe { slice::from_raw_parts_mut(out_palette_ptr, 12) };

    // 4x4x4 = 64 quantized RGB bins
    let mut bin_count = [0u32; 64];
    let mut bin_r = [0.0f64; 64];
    let mut bin_g = [0.0f64; 64];
    let mut bin_b = [0.0f64; 64];
    let mut luma_sum = 0.0f64;
    let mut sample_count = 0usize;
    let stride = (n / 16384).max(1);

    let mut i = 0usize;
    while i < n {
        let o = i * 4;
        let (r, g, b) = unsafe {
            (
                (*rgba.get_unchecked(o) as f64) / 255.0,
                (*rgba.get_unchecked(o + 1) as f64) / 255.0,
                (*rgba.get_unchecked(o + 2) as f64) / 255.0,
            )
        };
        let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        luma_sum += luma;
        sample_count += 1;

        let ir = ((r * 3.999) as usize).min(3);
        let ig = ((g * 3.999) as usize).min(3);
        let ib = ((b * 3.999) as usize).min(3);
        let bi = (ir << 4) | (ig << 2) | ib;
        bin_count[bi] += 1;
        bin_r[bi] += r;
        bin_g[bi] += g;
        bin_b[bi] += b;

        i += stride;
    }

    let mean_luma = (luma_sum / (sample_count.max(1) as f64)) as f32;

    // 1. Dominant background bin
    let mut dom_idx = 0usize;
    let mut dom_cnt = 0u32;
    for b in 0..64 {
        if bin_count[b] > dom_cnt {
            dom_cnt = bin_count[b];
            dom_idx = b;
        }
    }
    let dom = if dom_cnt > 0 {
        let inv = 1.0 / (dom_cnt as f64);
        [(bin_r[dom_idx] * inv) as f32, (bin_g[dom_idx] * inv) as f32, (bin_b[dom_idx] * inv) as f32]
    } else {
        [0.12, 0.14, 0.20]
    };

    // 2. Vibrant primary accent (high chroma * sqrt(frequency))
    let mut best_acc_idx = dom_idx;
    let mut best_acc_score = -1.0f64;
    for b in 0..64 {
        let c = bin_count[b];
        if c < 4 {
            continue;
        }
        let inv = 1.0 / (c as f64);
        let r = bin_r[b] * inv;
        let g = bin_g[b] * inv;
        let bl = bin_b[b] * inv;
        let mx = r.max(g).max(bl);
        let mn = r.min(g).min(bl);
        let sat = if mx > 1e-4 { (mx - mn) / mx } else { 0.0 };
        let lum = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
        let mid_bonus = 1.0 - (lum - 0.55).abs().min(0.5);
        let score = (sat * sat + 0.08) * mid_bonus * (c as f64).sqrt();
        if score > best_acc_score {
            best_acc_score = score;
            best_acc_idx = b;
        }
    }
    let acc1 = if bin_count[best_acc_idx] > 0 {
        let inv = 1.0 / (bin_count[best_acc_idx] as f64);
        let r = (bin_r[best_acc_idx] * inv) as f32;
        let g = (bin_g[best_acc_idx] * inv) as f32;
        let b = (bin_b[best_acc_idx] * inv) as f32;
        // Boost chroma & vibrancy cleanly so graphic accents pop over bright or dark footage
        let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        let sr = (lum + (r - lum) * 1.85).clamp(0.0, 1.0);
        let sg = (lum + (g - lum) * 1.85).clamp(0.0, 1.0);
        let sb = (lum + (b - lum) * 1.85).clamp(0.0, 1.0);
        let mx = sr.max(sg).max(sb).max(0.01);
        let boost = (0.96 / mx).clamp(1.0, 1.45);
        [(sr * boost).clamp(0.0, 1.0), (sg * boost).clamp(0.0, 1.0), (sb * boost).clamp(0.0, 1.0)]
    } else {
        [1.0, 0.42, 0.12]
    };

    // 3. Secondary distinct accent (furthest vibrant color from acc1)
    let mut sec_idx = best_acc_idx;
    let mut best_sec_score = -1.0f64;
    for b in 0..64 {
        let c = bin_count[b];
        if c < 4 {
            continue;
        }
        let inv = 1.0 / (c as f64);
        let r = (bin_r[b] * inv) as f32;
        let g = (bin_g[b] * inv) as f32;
        let bl = (bin_b[b] * inv) as f32;
        let dist = ((r - acc1[0]).powi(2) + (g - acc1[1]).powi(2) + (bl - acc1[2]).powi(2)).sqrt() as f64;
        let mx = r.max(g).max(bl) as f64;
        let mn = r.min(g).min(bl) as f64;
        let sat = if mx > 1e-4 { (mx - mn) / mx } else { 0.0 };
        let score = dist * (sat + 0.15) * (c as f64).powf(0.35);
        if score > best_sec_score {
            best_sec_score = score;
            sec_idx = b;
        }
    }
    let acc2 = if bin_count[sec_idx] > 0 && sec_idx != best_acc_idx {
        let inv = 1.0 / (bin_count[sec_idx] as f64);
        let r = (bin_r[sec_idx] * inv) as f32;
        let g = (bin_g[sec_idx] * inv) as f32;
        let b = (bin_b[sec_idx] * inv) as f32;
        let mx = r.max(g).max(b).max(0.01);
        let boost = (0.95 / mx).clamp(1.0, 1.4);
        [(r * boost).clamp(0.0, 1.0), (g * boost).clamp(0.0, 1.0), (b * boost).clamp(0.0, 1.0)]
    } else {
        // Warm/cool complement fallback
        [(1.0 - acc1[0] * 0.5).clamp(0.2, 1.0), (0.85 - acc1[1] * 0.25).clamp(0.2, 1.0), (1.0 - acc1[2] * 0.5).clamp(0.2, 1.0)]
    };

    // 4. Contrast-safe ink color
    let ink = if mean_luma > 0.62 {
        [0.07f32, 0.08, 0.11]
    } else {
        [0.98f32, 0.97, 0.94]
    };

    out[0] = dom[0];
    out[1] = dom[1];
    out[2] = dom[2];
    out[3] = acc1[0];
    out[4] = acc1[1];
    out[5] = acc1[2];
    out[6] = acc2[0];
    out[7] = acc2[1];
    out[8] = acc2[2];
    out[9] = ink[0];
    out[10] = ink[1];
    out[11] = ink[2];

    mean_luma
}
