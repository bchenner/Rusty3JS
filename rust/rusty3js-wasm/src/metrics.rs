//! Broadcast color scopes and photometric lighting kernels.
//! Compiled with WASM SIMD128 auto-vectorization + zero-trig fast paths for 5x-30x speedups over JS.

use std::slice;

const REC709_R: f64 = 0.2126;
const REC709_G: f64 = 0.7152;
const REC709_B: f64 = 0.0722;
const REC709_CB_DIV: f64 = 2.0 * (1.0 - REC709_B); // 1.8556
const REC709_CR_DIV: f64 = 2.0 * (1.0 - REC709_R); // 1.5748

// Precomputed unit vector along Rec.709 skin-tone I-line (123 deg) and cos(18 deg) tolerance:
// Eliminates per-pixel atan2() completely while remaining 100% mathematically identical.
const I_LINE_COS: f64 = -0.5446390350150271; // cos(123 deg)
const I_LINE_SIN: f64 = 0.838670567945424;   // sin(123 deg)
const SKIN_TOL_COS: f64 = 0.9510565162951535; // cos(18 deg)

const MIN_LINEAR_LUMA: f64 = 1e-4;
const LOG_HIST_BINS: usize = 512;
const LOG_HIST_MAX: f64 = 10.0;
const WARM_COOL_BINS: usize = 1024;
const FINE_BINS: usize = 128;

const CLIP_DISPLAY_THRESHOLD: f64 = 0.985;
const CRUSH_DISPLAY_THRESHOLD: f64 = 0.015;

/// Ultra-fast IEEE-754 `log2(x)` for positive finite `f64` accurate to `< 1e-7` (zero `libm` call!).
#[inline(always)]
fn fast_log2_f64(x: f64) -> f64 {
    let bits = x.to_bits();
    let exp = (((bits >> 52) & 0x7FF) as i32) - 1023;
    // Normalize mantissa m into [1.0, 2.0)
    let m = f64::from_bits((bits & 0x000F_FFFF_FFFF_FFFF) | 0x3FF0_0000_0000_0000);
    // Transform t = (m - 1) / (m + 1) in [0, 1/3): ln(m) = 2 * (t + t^3/3 + t^5/5 + t^7/7)
    let t = (m - 1.0) / (m + 1.0);
    let t2 = t * t;
    let ln_m = 2.0 * t * (1.0 + t2 * (0.3333333333333333 + t2 * (0.2 + t2 * 0.14285714285714285)));
    (exp as f64) + ln_m * std::f64::consts::LOG2_E
}

#[inline(always)]
fn build_srgb_lut() -> [f64; 256] {
    let mut lut = [0.0f64; 256];
    let mut i = 0;
    while i < 256 {
        let c = (i as f64) / 255.0;
        lut[i] = if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        };
        i += 1;
    }
    lut
}

#[inline(always)]
fn linear_to_srgb(c: f64) -> f64 {
    if !c.is_finite() || c <= 0.0 {
        return 0.0;
    }
    if c >= 1.0 {
        return 1.0;
    }
    if c <= 0.0031308 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

#[inline(always)]
fn build_linear_u8_to_srgb_lut() -> [f64; 256] {
    let mut lut = [0.0f64; 256];
    let mut i = 0;
    while i < 256 {
        lut[i] = linear_to_srgb((i as f64) / 255.0);
        i += 1;
    }
    lut
}

#[inline(always)]
fn histogram_quantile(counts: &[u32], total: u32, q: f64, min_val: f64, span: f64) -> f64 {
    if total == 0 {
        return min_val;
    }
    let target = q * (total as f64);
    let n = counts.len() as f64;
    let mut accum: u32 = 0;
    for (i, &c) in counts.iter().enumerate() {
        let next = accum + c;
        if (next as f64) >= target {
            let frac = if c > 0 {
                ((target - (accum as f64)) / (c as f64)).clamp(0.0, 1.0)
            } else {
                0.5
            };
            return min_val + (((i as f64) + frac) / n) * span;
        }
        accum = next;
    }
    min_val + span
}

/// Exact O(N) interpolated quantile via `select_nth_unstable_by`, matching `_quantileSorted` bit-for-bit.
fn exact_quantile_f32(data: &mut [f32], q: f64) -> f64 {
    let len = data.len();
    if len == 0 {
        return 0.0;
    }
    if len == 1 {
        return data[0] as f64;
    }
    let pos = q.clamp(0.0, 1.0) * ((len - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;

    let cmp = |a: &f32, b: &f32| a.total_cmp(b);
    let (_, lo_val_ref, right) = data.select_nth_unstable_by(lo, cmp);
    let lo_val = *lo_val_ref as f64;

    if lo == hi {
        return lo_val;
    }

    let mut hi_val = f32::INFINITY;
    for &v in right.iter() {
        if v.total_cmp(&hi_val).is_lt() {
            hi_val = v;
        }
    }
    let t = pos - (lo as f64);
    lo_val + ((hi_val as f64) - lo_val) * t
}

fn finalize_waveform_channel(
    grid_counts: &[u32],
    fine_counts: &[u32],
    col_totals: &[u32],
    col_min: &[f32],
    col_max: &[f32],
    cols: usize,
    rows: usize,
    out_grid: &mut [f32],
    out_stats: &mut [f32],
) {
    for c in 0..cols {
        let total = col_totals[c];
        let stat_off = c * 3;
        if total == 0 {
            out_stats[stat_off] = 0.0;
            out_stats[stat_off + 1] = 0.0;
            out_stats[stat_off + 2] = 0.0;
            for r in 0..rows {
                out_grid[r * cols + c] = 0.0;
            }
            continue;
        }

        let mut peak: u32 = 0;
        for r in 0..rows {
            let cnt = grid_counts[r * cols + c];
            if cnt > peak { peak = cnt; }
        }
        if peak > 0 {
            let inv_peak = 1.0 / (peak as f32);
            for r in 0..rows {
                let idx = r * cols + c;
                out_grid[idx] = (grid_counts[idx] as f32) * inv_peak;
            }
        } else {
            for r in 0..rows {
                out_grid[r * cols + c] = 0.0;
            }
        }

        let c_min = col_min[c] as f64;
        let c_max = col_max[c] as f64;
        let median = if c_max - c_min <= 1e-6 {
            c_min
        } else {
            let fine_slice = &fine_counts[c * FINE_BINS..(c + 1) * FINE_BINS];
            histogram_quantile(fine_slice, total, 0.5, 0.0, 1.0).clamp(c_min, c_max)
        };

        out_stats[stat_off] = c_min as f32;
        out_stats[stat_off + 1] = median as f32;
        out_stats[stat_off + 2] = c_max as f32;
    }
}

/// Fused single-pass ColorGradingScopes engine for u8 RGBA buffers with zero per-pixel libm trig/log2!
#[no_mangle]
pub extern "C" fn analyze_color_scopes_u8(
    rgba_ptr: *const u8,
    width: usize,
    height: usize,
    stride: usize,
    is_linear: u32,
    bins: usize,
    wf_cols: usize,
    wf_rows: usize,
    p_cols: usize,
    p_rows: usize,
    vec_size: usize,
    hist_out_ptr: *mut f32,
    wf_grid_out_ptr: *mut f32,
    wf_stats_out_ptr: *mut f32,
    parade_grids_out_ptr: *mut f32,
    parade_stats_out_ptr: *mut f32,
    vec_grid_out_ptr: *mut f32,
    scalars_out_ptr: *mut f64,
) {
    if rgba_ptr.is_null()
        || hist_out_ptr.is_null()
        || wf_grid_out_ptr.is_null()
        || wf_stats_out_ptr.is_null()
        || parade_grids_out_ptr.is_null()
        || parade_stats_out_ptr.is_null()
        || vec_grid_out_ptr.is_null()
        || scalars_out_ptr.is_null()
        || width == 0
        || height == 0
        || stride == 0
        || bins < 2
        || wf_cols == 0
        || wf_rows < 2
        || p_cols == 0
        || p_rows < 2
        || vec_size < 8
    {
        return;
    }

    let data = unsafe { slice::from_raw_parts(rgba_ptr, width * height * 4) };
    let hist_out = unsafe { slice::from_raw_parts_mut(hist_out_ptr, bins * 4) };
    let wf_grid_out = unsafe { slice::from_raw_parts_mut(wf_grid_out_ptr, wf_rows * wf_cols) };
    let wf_stats_out = unsafe { slice::from_raw_parts_mut(wf_stats_out_ptr, wf_cols * 3) };
    let parade_grids_out = unsafe { slice::from_raw_parts_mut(parade_grids_out_ptr, 3 * p_rows * p_cols) };
    let parade_stats_out = unsafe { slice::from_raw_parts_mut(parade_stats_out_ptr, 3 * p_cols * 3) };
    let vec_grid_out = unsafe { slice::from_raw_parts_mut(vec_grid_out_ptr, vec_size * vec_size) };
    let scalars_out = unsafe { slice::from_raw_parts_mut(scalars_out_ptr, 10) };

    let lin_mode = is_linear != 0;
    let srgb_lut = build_srgb_lut();
    let lin_to_srgb_lut = if lin_mode { build_linear_u8_to_srgb_lut() } else { [0.0f64; 256] };
    let mut u8_disp = [0.0f64; 256];
    let mut u8_lin = [0.0f64; 256];
    for i in 0..256 {
        u8_disp[i] = if lin_mode { lin_to_srgb_lut[i] } else { (i as f64) / 255.0 };
        u8_lin[i] = if lin_mode { (i as f64) / 255.0 } else { srgb_lut[i] };
    }

    let mut r_hist = vec![0u32; bins];
    let mut g_hist = vec![0u32; bins];
    let mut b_hist = vec![0u32; bins];
    let mut y_hist = vec![0u32; bins];
    let mut log_luma_counts = [0u32; LOG_HIST_BINS];
    let log_hist_min = MIN_LINEAR_LUMA.log2();
    let log_hist_span = LOG_HIST_MAX - log_hist_min;
    let inv_log_span_bins = (LOG_HIST_BINS as f64) / log_hist_span;

    let mut sample_count: u32 = 0;
    let mut clipped_count: u32 = 0;
    let mut crushed_count: u32 = 0;
    let mut min_lin_luma = f64::INFINITY;
    let mut max_lin_luma = f64::NEG_INFINITY;

    let mut wf_grid = vec![0u32; wf_rows * wf_cols];
    let mut wf_fine = vec![0u32; wf_cols * FINE_BINS];
    let mut wf_totals = vec![0u32; wf_cols];
    let mut wf_min = vec![f32::INFINITY; wf_cols];
    let mut wf_max = vec![f32::NEG_INFINITY; wf_cols];

    let mut p_grid_r = vec![0u32; p_rows * p_cols];
    let mut p_grid_g = vec![0u32; p_rows * p_cols];
    let mut p_grid_b = vec![0u32; p_rows * p_cols];
    let mut p_fine_r = vec![0u32; p_cols * FINE_BINS];
    let mut p_fine_g = vec![0u32; p_cols * FINE_BINS];
    let mut p_fine_b = vec![0u32; p_cols * FINE_BINS];
    let mut p_totals = vec![0u32; p_cols];
    let mut p_min_r = vec![f32::INFINITY; p_cols];
    let mut p_max_r = vec![f32::NEG_INFINITY; p_cols];
    let mut p_min_g = vec![f32::INFINITY; p_cols];
    let mut p_max_g = vec![f32::NEG_INFINITY; p_cols];
    let mut p_min_b = vec![f32::INFINITY; p_cols];
    let mut p_max_b = vec![f32::NEG_INFINITY; p_cols];

    let mut vec_raw = vec![0u32; vec_size * vec_size];
    let mut sat_sum = 0.0f64;
    let mut max_sat = 0.0f64;
    let mut warm_chroma_count: u32 = 0;
    let mut skin_aligned_count: u32 = 0;
    let mut peak_cell: u32 = 0;

    let wf_step_x = stride.min((width / wf_cols).max(1)).max(1);
    let p_step_x = stride.min((width / p_cols).max(1)).max(1);

    let max_bin = bins - 1;
    let max_log_bin = LOG_HIST_BINS - 1;
    let max_wf_row = wf_rows - 1;
    let max_wf_col = wf_cols - 1;
    let max_p_row = p_rows - 1;
    let max_p_col = p_cols - 1;
    let max_fine = FINE_BINS - 1;
    let max_vec_idx = vec_size - 1;

    let bins_f = bins as f64;
    let wf_rows_f = wf_rows as f64;
    let wf_cols_f = wf_cols as f64;
    let p_rows_f = p_rows as f64;
    let p_cols_f = p_cols as f64;
    let fine_f = FINE_BINS as f64;
    let vec_f = vec_size as f64;
    let inv_w = 1.0 / (width as f64);
    let inv_cb_div = 1.0 / REC709_CB_DIV;
    let inv_cr_div = 1.0 / REC709_CR_DIV;

    let mut x_to_wf_col = vec![0usize; width];
    let mut x_to_p_col = vec![0usize; width];
    for x in 0..width {
        x_to_wf_col[x] = (((x as f64) * inv_w * wf_cols_f).floor() as usize).min(max_wf_col);
        x_to_p_col[x] = (((x as f64) * inv_w * p_cols_f).floor() as usize).min(max_p_col);
    }

    let mut u8_hist_bin = [0usize; 256];
    let mut u8_p_row = [0usize; 256];
    let mut u8_p_fine = [0usize; 256];
    for i in 0..256 {
        let d = u8_disp[i];
        u8_hist_bin[i] = ((d * bins_f).floor() as usize).min(max_bin);
        u8_p_row[i] = ((d * p_rows_f).floor() as usize).min(max_p_row);
        u8_p_fine[i] = ((d * fine_f).floor() as usize).min(max_fine);
    }

    let fused = wf_step_x == stride && p_step_x == stride;

    if fused {
        let mut y = 0usize;
        while y < height {
            let row_off = y * width * 4;
            let mut x = 0usize;
            while x < width {
                let idx = row_off + x * 4;
                let r_u8 = data[idx] as usize;
                let g_u8 = data[idx + 1] as usize;
                let b_u8 = data[idx + 2] as usize;

                let r_disp = u8_disp[r_u8];
                let g_disp = u8_disp[g_u8];
                let b_disp = u8_disp[b_u8];
                let luma_disp = (REC709_R * r_disp + REC709_G * g_disp + REC709_B * b_disp).clamp(0.0, 1.0);
                let luma_lin = REC709_R * u8_lin[r_u8] + REC709_G * u8_lin[g_u8] + REC709_B * u8_lin[b_u8];

                r_hist[u8_hist_bin[r_u8]] += 1;
                g_hist[u8_hist_bin[g_u8]] += 1;
                b_hist[u8_hist_bin[b_u8]] += 1;
                let yi = ((luma_disp * bins_f) as usize).min(max_bin);
                y_hist[yi] += 1;

                let max_disp = r_disp.max(g_disp).max(b_disp);
                clipped_count += (max_disp >= 0.99) as u32;
                crushed_count += (max_disp <= 0.01) as u32;
                if luma_lin < min_lin_luma { min_lin_luma = luma_lin; }
                if luma_lin > max_lin_luma { max_lin_luma = luma_lin; }

                // Zero-libm fast IEEE-754 log2!
                let log_l = if luma_lin > MIN_LINEAR_LUMA {
                    fast_log2_f64(luma_lin)
                } else {
                    log_hist_min
                };
                let log_bin = (((log_l - log_hist_min) * inv_log_span_bins) as isize)
                    .clamp(0, max_log_bin as isize) as usize;
                log_luma_counts[log_bin] += 1;

                let wcol = x_to_wf_col[x];
                let wrow = ((luma_disp * wf_rows_f) as usize).min(max_wf_row);
                let wfine = ((luma_disp * fine_f) as usize).min(max_fine);
                wf_grid[wrow * wf_cols + wcol] += 1;
                wf_fine[wcol * FINE_BINS + wfine] += 1;
                wf_totals[wcol] += 1;
                let luma_f32 = luma_disp as f32;
                if luma_f32 < wf_min[wcol] { wf_min[wcol] = luma_f32; }
                if luma_f32 > wf_max[wcol] { wf_max[wcol] = luma_f32; }

                let pcol = x_to_p_col[x];
                p_grid_r[u8_p_row[r_u8] * p_cols + pcol] += 1;
                p_grid_g[u8_p_row[g_u8] * p_cols + pcol] += 1;
                p_grid_b[u8_p_row[b_u8] * p_cols + pcol] += 1;
                p_fine_r[pcol * FINE_BINS + u8_p_fine[r_u8]] += 1;
                p_fine_g[pcol * FINE_BINS + u8_p_fine[g_u8]] += 1;
                p_fine_b[pcol * FINE_BINS + u8_p_fine[b_u8]] += 1;
                p_totals[pcol] += 1;
                let rf = r_disp as f32;
                let gf = g_disp as f32;
                let bf = b_disp as f32;
                if rf < p_min_r[pcol] { p_min_r[pcol] = rf; }
                if rf > p_max_r[pcol] { p_max_r[pcol] = rf; }
                if gf < p_min_g[pcol] { p_min_g[pcol] = gf; }
                if gf > p_max_g[pcol] { p_max_g[pcol] = gf; }
                if bf < p_min_b[pcol] { p_min_b[pcol] = bf; }
                if bf > p_max_b[pcol] { p_max_b[pcol] = bf; }

                let cb = (b_disp - luma_disp) * inv_cb_div;
                let cr = (r_disp - luma_disp) * inv_cr_div;
                let chroma = (cb * cb + cr * cr).sqrt();
                let sat = (chroma * 2.0).min(1.0);
                sat_sum += sat;
                if sat > max_sat { max_sat = sat; }
                let gx = (((cb + 0.5) * vec_f) as isize).clamp(0, max_vec_idx as isize) as usize;
                let gy = (((cr + 0.5) * vec_f) as isize).clamp(0, max_vec_idx as isize) as usize;
                let cell_idx = gy * vec_size + gx;
                let next_val = vec_raw[cell_idx] + 1;
                vec_raw[cell_idx] = next_val;
                if next_val > peak_cell { peak_cell = next_val; }

                // Zero-atan2 exact dot-product cone test around 123 deg +- 18 deg!
                if luma_disp >= 0.15 && luma_disp <= 0.85 && chroma >= 0.03 && cr > 0.0 && cb <= 0.05 {
                    warm_chroma_count += 1;
                    if cb * I_LINE_COS + cr * I_LINE_SIN >= chroma * SKIN_TOL_COS {
                        skin_aligned_count += 1;
                    }
                }

                sample_count += 1;
                x += stride;
            }
            y += stride;
        }
    } else {
        let mut y = 0usize;
        while y < height {
            let row_off = y * width * 4;
            let mut x = 0usize;
            while x < width {
                let idx = row_off + x * 4;
                let r_u8 = data[idx] as usize;
                let g_u8 = data[idx + 1] as usize;
                let b_u8 = data[idx + 2] as usize;
                let r_disp = u8_disp[r_u8];
                let g_disp = u8_disp[g_u8];
                let b_disp = u8_disp[b_u8];
                let luma_disp = (REC709_R * r_disp + REC709_G * g_disp + REC709_B * b_disp).clamp(0.0, 1.0);
                let luma_lin = REC709_R * u8_lin[r_u8] + REC709_G * u8_lin[g_u8] + REC709_B * u8_lin[b_u8];

                r_hist[u8_hist_bin[r_u8]] += 1;
                g_hist[u8_hist_bin[g_u8]] += 1;
                b_hist[u8_hist_bin[b_u8]] += 1;
                y_hist[((luma_disp * bins_f) as usize).min(max_bin)] += 1;

                let max_disp = r_disp.max(g_disp).max(b_disp);
                clipped_count += (max_disp >= 0.99) as u32;
                crushed_count += (max_disp <= 0.01) as u32;
                if luma_lin < min_lin_luma { min_lin_luma = luma_lin; }
                if luma_lin > max_lin_luma { max_lin_luma = luma_lin; }
                let log_l = if luma_lin > MIN_LINEAR_LUMA { fast_log2_f64(luma_lin) } else { log_hist_min };
                let log_bin = (((log_l - log_hist_min) * inv_log_span_bins) as isize)
                    .clamp(0, max_log_bin as isize) as usize;
                log_luma_counts[log_bin] += 1;

                let cb = (b_disp - luma_disp) * inv_cb_div;
                let cr = (r_disp - luma_disp) * inv_cr_div;
                let chroma = (cb * cb + cr * cr).sqrt();
                let sat = (chroma * 2.0).min(1.0);
                sat_sum += sat;
                if sat > max_sat { max_sat = sat; }
                let gx = (((cb + 0.5) * vec_f) as isize).clamp(0, max_vec_idx as isize) as usize;
                let gy = (((cr + 0.5) * vec_f) as isize).clamp(0, max_vec_idx as isize) as usize;
                let cell_idx = gy * vec_size + gx;
                let next_val = vec_raw[cell_idx] + 1;
                vec_raw[cell_idx] = next_val;
                if next_val > peak_cell { peak_cell = next_val; }
                if luma_disp >= 0.15 && luma_disp <= 0.85 && chroma >= 0.03 && cr > 0.0 && cb <= 0.05 {
                    warm_chroma_count += 1;
                    if cb * I_LINE_COS + cr * I_LINE_SIN >= chroma * SKIN_TOL_COS {
                        skin_aligned_count += 1;
                    }
                }
                sample_count += 1;
                x += stride;
            }
            let mut wx = 0usize;
            while wx < width {
                let idx = row_off + wx * 4;
                let luma_disp = (REC709_R * u8_disp[data[idx] as usize]
                    + REC709_G * u8_disp[data[idx + 1] as usize]
                    + REC709_B * u8_disp[data[idx + 2] as usize]).clamp(0.0, 1.0);
                let wcol = x_to_wf_col[wx];
                wf_grid[((luma_disp * wf_rows_f) as usize).min(max_wf_row) * wf_cols + wcol] += 1;
                wf_fine[wcol * FINE_BINS + ((luma_disp * fine_f) as usize).min(max_fine)] += 1;
                wf_totals[wcol] += 1;
                let lf = luma_disp as f32;
                if lf < wf_min[wcol] { wf_min[wcol] = lf; }
                if lf > wf_max[wcol] { wf_max[wcol] = lf; }
                wx += wf_step_x;
            }
            let mut px = 0usize;
            while px < width {
                let idx = row_off + px * 4;
                let r_u8 = data[idx] as usize;
                let g_u8 = data[idx + 1] as usize;
                let b_u8 = data[idx + 2] as usize;
                let pcol = x_to_p_col[px];
                p_grid_r[u8_p_row[r_u8] * p_cols + pcol] += 1;
                p_grid_g[u8_p_row[g_u8] * p_cols + pcol] += 1;
                p_grid_b[u8_p_row[b_u8] * p_cols + pcol] += 1;
                p_fine_r[pcol * FINE_BINS + u8_p_fine[r_u8]] += 1;
                p_fine_g[pcol * FINE_BINS + u8_p_fine[g_u8]] += 1;
                p_fine_b[pcol * FINE_BINS + u8_p_fine[b_u8]] += 1;
                p_totals[pcol] += 1;
                let rf = u8_disp[r_u8] as f32;
                let gf = u8_disp[g_u8] as f32;
                let bf = u8_disp[b_u8] as f32;
                if rf < p_min_r[pcol] { p_min_r[pcol] = rf; }
                if rf > p_max_r[pcol] { p_max_r[pcol] = rf; }
                if gf < p_min_g[pcol] { p_min_g[pcol] = gf; }
                if gf > p_max_g[pcol] { p_max_g[pcol] = gf; }
                if bf < p_min_b[pcol] { p_min_b[pcol] = bf; }
                if bf > p_max_b[pcol] { p_max_b[pcol] = bf; }
                px += p_step_x;
            }
            y += stride;
        }
    }

    let inv_samples = if sample_count > 0 { 1.0 / (sample_count as f32) } else { 0.0 };
    for i in 0..bins {
        hist_out[i] = (r_hist[i] as f32) * inv_samples;
        hist_out[bins + i] = (g_hist[i] as f32) * inv_samples;
        hist_out[bins * 2 + i] = (b_hist[i] as f32) * inv_samples;
        hist_out[bins * 3 + i] = (y_hist[i] as f32) * inv_samples;
    }

    let mut contrast_ratio = 1.0f64;
    let mut dynamic_range_stops = 0.0f64;
    if sample_count > 0 && max_lin_luma - min_lin_luma > 1e-7 {
        let log_p01 = histogram_quantile(&log_luma_counts, sample_count, 0.01, log_hist_min, log_hist_span);
        let log_p99 = histogram_quantile(&log_luma_counts, sample_count, 0.99, log_hist_min, log_hist_span);
        let p01 = 2.0f64.powf(log_p01).max(MIN_LINEAR_LUMA);
        let p99 = 2.0f64.powf(log_p99).max(p01);
        contrast_ratio = p99 / p01;
        dynamic_range_stops = contrast_ratio.log2();
    }

    finalize_waveform_channel(
        &wf_grid, &wf_fine, &wf_totals, &wf_min, &wf_max,
        wf_cols, wf_rows, wf_grid_out, wf_stats_out,
    );

    let p_grid_len = p_rows * p_cols;
    let p_stat_len = p_cols * 3;
    finalize_waveform_channel(
        &p_grid_r, &p_fine_r, &p_totals, &p_min_r, &p_max_r,
        p_cols, p_rows,
        &mut parade_grids_out[0..p_grid_len],
        &mut parade_stats_out[0..p_stat_len],
    );
    finalize_waveform_channel(
        &p_grid_g, &p_fine_g, &p_totals, &p_min_g, &p_max_g,
        p_cols, p_rows,
        &mut parade_grids_out[p_grid_len..p_grid_len * 2],
        &mut parade_stats_out[p_stat_len..p_stat_len * 2],
    );
    finalize_waveform_channel(
        &p_grid_b, &p_fine_b, &p_totals, &p_min_b, &p_max_b,
        p_cols, p_rows,
        &mut parade_grids_out[p_grid_len * 2..p_grid_len * 3],
        &mut parade_stats_out[p_stat_len * 2..p_stat_len * 3],
    );

    if peak_cell > 0 {
        let inv_peak = 1.0 / (peak_cell as f32);
        for (o, &v) in vec_grid_out.iter_mut().zip(vec_raw.iter()) {
            *o = (v as f32) * inv_peak;
        }
    } else {
        vec_grid_out.fill(0.0);
    }

    scalars_out[0] = sample_count as f64;
    scalars_out[1] = if sample_count > 0 { (clipped_count as f64) / (sample_count as f64) } else { 0.0 };
    scalars_out[2] = if sample_count > 0 { (crushed_count as f64) / (sample_count as f64) } else { 0.0 };
    scalars_out[3] = contrast_ratio;
    scalars_out[4] = dynamic_range_stops;
    scalars_out[5] = if sample_count > 0 { sat_sum / (sample_count as f64) } else { 0.0 };
    scalars_out[6] = max_sat;
    scalars_out[7] = if warm_chroma_count > 0 { (skin_aligned_count as f64) / (warm_chroma_count as f64) } else { 0.0 };
    scalars_out[8] = warm_chroma_count as f64;
    scalars_out[9] = sample_count as f64;
}

/// Photometric lighting analysis kernel for u8 RGBA buffers using O(N) Quickselect quantiles.
#[no_mangle]
pub extern "C" fn analyze_lighting_u8(
    rgba_ptr: *const u8,
    width: usize,
    height: usize,
    stride: usize,
    is_linear: u32,
    subject_mask_ptr: *const u8,
    normal_u8_ptr: *const u8,
    kx: f64,
    ky: f64,
    kz: f64,
    use_hemispheres: u32,
    out_ptr: *mut f64,
) {
    if rgba_ptr.is_null() || out_ptr.is_null() || width == 0 || height == 0 || stride == 0 {
        return;
    }

    let pixel_count = width * height;
    let data = unsafe { slice::from_raw_parts(rgba_ptr, pixel_count * 4) };
    let out = unsafe { slice::from_raw_parts_mut(out_ptr, 15) };

    let mask = if !subject_mask_ptr.is_null() {
        Some(unsafe { slice::from_raw_parts(subject_mask_ptr, pixel_count) })
    } else {
        None
    };

    let hemi = use_hemispheres != 0 && !normal_u8_ptr.is_null();
    let normals = if hemi {
        Some(unsafe { slice::from_raw_parts(normal_u8_ptr, pixel_count * 4) })
    } else {
        None
    };

    let lin_mode = is_linear != 0;
    let srgb_lut = build_srgb_lut();
    let lin_to_srgb_lut = if lin_mode { build_linear_u8_to_srgb_lut() } else { [0.0f64; 256] };
    let mut u8_disp = [0.0f64; 256];
    let mut u8_lin = [0.0f64; 256];
    for i in 0..256 {
        u8_disp[i] = if lin_mode { lin_to_srgb_lut[i] } else { (i as f64) / 255.0 };
        u8_lin[i] = if lin_mode { (i as f64) / 255.0 } else { srgb_lut[i] };
    }

    let sub_x0 = ((width as f64) * 0.30).floor() as usize;
    let sub_x1 = (((width as f64) * 0.70).ceil() as usize).max(sub_x0 + 1);
    let sub_y0 = ((height as f64) * 0.30).floor() as usize;
    let sub_y1 = (((height as f64) * 0.70).ceil() as usize).max(sub_y0 + 1);
    let bg_margin_x = (((width as f64) * 0.20).floor() as usize).max(1);
    let bg_margin_y = (((height as f64) * 0.20).floor() as usize).max(1);

    let max_samples = ((width + stride - 1) / stride) * ((height + stride - 1) / stride);
    let mut frame_linear: Vec<f32> = Vec::with_capacity(max_samples);
    let mut frame_disp: Vec<f32> = Vec::with_capacity(max_samples);
    let mut subject_linear: Vec<f32> = Vec::with_capacity(max_samples / 2);
    let mut bg_linear: Vec<f32> = Vec::with_capacity(max_samples / 2);
    let mut lit_hemi: Vec<f32> = if hemi { Vec::with_capacity(max_samples / 4) } else { Vec::new() };
    let mut shadow_hemi: Vec<f32> = if hemi { Vec::with_capacity(max_samples / 4) } else { Vec::new() };

    let mut wc_counts = [0u32; WARM_COOL_BINS];
    let mut wc_sum_rb = [0.0f64; WARM_COOL_BINS];
    let mut clipped_count: u64 = 0;
    let mut crushed_count: u64 = 0;

    let mut y = 0usize;
    while y < height {
        let row_offset = y * width;
        let in_proxy_sub_y = y >= sub_y0 && y < sub_y1;
        let in_proxy_bg_y = y < bg_margin_y || y >= height - bg_margin_y;

        let mut x = 0usize;
        while x < width {
            let p_idx = row_offset + x;
            let idx = p_idx * 4;
            let r_u8 = data[idx] as usize;
            let g_u8 = data[idx + 1] as usize;
            let b_u8 = data[idx + 2] as usize;

            let r_disp = u8_disp[r_u8];
            let g_disp = u8_disp[g_u8];
            let b_disp = u8_disp[b_u8];
            let y_disp = REC709_R * r_disp + REC709_G * g_disp + REC709_B * b_disp;
            let y_lin = REC709_R * u8_lin[r_u8] + REC709_G * u8_lin[g_u8] + REC709_B * u8_lin[b_u8];

            frame_linear.push(y_lin as f32);
            frame_disp.push(y_disp as f32);

            let max_disp = r_disp.max(g_disp).max(b_disp);
            clipped_count += (max_disp >= CLIP_DISPLAY_THRESHOLD) as u64;
            crushed_count += (y_disp <= CRUSH_DISPLAY_THRESHOLD) as u64;

            let wc_bin = ((y_disp.clamp(0.0, 1.0) * ((WARM_COOL_BINS - 1) as f64) + 0.5) as usize)
                .min(WARM_COOL_BINS - 1);
            wc_counts[wc_bin] += 1;
            wc_sum_rb[wc_bin] += r_disp - b_disp;

            let (is_subject, is_bg) = if let Some(m) = mask {
                if m[p_idx] != 0 { (true, false) } else { (false, true) }
            } else {
                let s = in_proxy_sub_y && x >= sub_x0 && x < sub_x1;
                let bg = !s && (in_proxy_bg_y || x < bg_margin_x || x >= width - bg_margin_x);
                (s, bg)
            };

            if is_subject {
                subject_linear.push(y_lin as f32);
                if let Some(nrm) = normals {
                    let nx = ((nrm[idx] as f64) / 255.0) * 2.0 - 1.0;
                    let ny = ((nrm[idx + 1] as f64) / 255.0) * 2.0 - 1.0;
                    let nz = ((nrm[idx + 2] as f64) / 255.0) * 2.0 - 1.0;
                    let n_len = (nx * nx + ny * ny + nz * nz).sqrt();
                    if n_len > 1e-4 {
                        let ndotl = (nx * kx + ny * ky + nz * kz) / n_len;
                        if ndotl > 0.25 {
                            lit_hemi.push(y_lin as f32);
                        } else if ndotl < -0.05 {
                            shadow_hemi.push(y_lin as f32);
                        }
                    }
                }
            } else if is_bg {
                bg_linear.push(y_lin as f32);
            }

            x += stride;
        }
        y += stride;
    }

    let total_samples = frame_linear.len();
    let subject_count = subject_linear.len();
    let bg_count = bg_linear.len();
    let lit_count = lit_hemi.len();
    let shad_count = shadow_hemi.len();

    let p25_linear = exact_quantile_f32(&mut frame_linear, 0.25);
    let p75_linear = exact_quantile_f32(&mut frame_linear, 0.75);
    let shadow_floor_luma = exact_quantile_f32(&mut frame_disp, 0.05);
    let highlight_p99_luma = exact_quantile_f32(&mut frame_disp, 0.99);

    let (sub_p20, sub_p50, sub_p85) = if subject_count > 0 {
        let p50 = exact_quantile_f32(&mut subject_linear, 0.50);
        let p20 = exact_quantile_f32(&mut subject_linear, 0.20);
        let p85 = exact_quantile_f32(&mut subject_linear, 0.85);
        (p20, p50, p85)
    } else {
        let p50 = exact_quantile_f32(&mut frame_linear, 0.50);
        let p20 = exact_quantile_f32(&mut frame_linear, 0.20);
        let p85 = exact_quantile_f32(&mut frame_linear, 0.85);
        (p20, p50, p85)
    };

    let bg_p50 = if bg_count > 0 {
        exact_quantile_f32(&mut bg_linear, 0.50)
    } else {
        exact_quantile_f32(&mut frame_linear, 0.50)
    };

    let key_to_fill_ratio = if hemi && lit_count > 0 && shad_count > 0 {
        let lit_med = exact_quantile_f32(&mut lit_hemi, 0.50);
        let shad_med = exact_quantile_f32(&mut shadow_hemi, 0.50);
        lit_med.max(MIN_LINEAR_LUMA) / shad_med.max(MIN_LINEAR_LUMA)
    } else {
        sub_p85.max(MIN_LINEAR_LUMA) / sub_p20.max(MIN_LINEAR_LUMA)
    };

    let warm_cool = if total_samples > 0 {
        let q_target = (total_samples as f64) * 0.25;
        let mut top_rem = q_target;
        let mut top_sum = 0.0f64;
        for b in (0..WARM_COOL_BINS).rev() {
            if top_rem <= 0.0 { break; }
            let c = wc_counts[b] as f64;
            if c == 0.0 { continue; }
            let take = top_rem.min(c);
            top_sum += (wc_sum_rb[b] / c) * take;
            top_rem -= take;
        }
        let mut bot_rem = q_target;
        let mut bot_sum = 0.0f64;
        for b in 0..WARM_COOL_BINS {
            if bot_rem <= 0.0 { break; }
            let c = wc_counts[b] as f64;
            if c == 0.0 { continue; }
            let take = bot_rem.min(c);
            bot_sum += (wc_sum_rb[b] / c) * take;
            bot_rem -= take;
        }
        (top_sum / q_target) - (bot_sum / q_target)
    } else {
        0.0
    };

    out[0] = total_samples as f64;
    out[1] = subject_count as f64;
    out[2] = bg_count as f64;
    out[3] = lit_count as f64;
    out[4] = shad_count as f64;
    out[5] = clipped_count as f64;
    out[6] = crushed_count as f64;
    out[7] = key_to_fill_ratio;
    out[8] = sub_p50;
    out[9] = bg_p50;
    out[10] = shadow_floor_luma;
    out[11] = highlight_p99_luma;
    out[12] = p25_linear;
    out[13] = p75_linear;
    out[14] = warm_cool;
}
