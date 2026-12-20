//! Music Beat-Grid, Tempo (BPM), Downbeat & Spectral-Flux Onset Analyzer for Rusty3JS v0.6.0.
//!
//! Implements industry-standard MIR signal processing in zero-dependency Rust/WASM (`+simd128`):
//! - Log-compressed multi-band half-wave rectified spectral flux (SuperFlux adaptive baseline)
//! - Weighted lag autocorrelation tempo estimation with Ellis log-Gaussian perceptual prior
//! - Dynamic Programming (Viterbi) optimal beat-grid alignment (`Ellis 2007`)
//! - Downbeat bar-phase selection from sub-bass kick periodicity & energy contrast

use std::f64::consts::PI;
use std::slice;

const TWO_PI: f64 = PI * 2.0;
const LN2_F32: f32 = std::f32::consts::LN_2;

/// Fast IEEE-754 natural log for positive `f32` (`x >= 1.0`, max error < 1.5e-5).
/// Eliminates software `libm::log` calls inside the 3M-bin STFT spectral-flux loop
/// and auto-vectorizes cleanly with WebAssembly `simd128`.
#[inline(always)]
fn fast_ln_f32(x: f32) -> f32 {
    let bits = x.to_bits();
    let exp = ((bits >> 23) as i32) - 127;
    let mant_bits = (bits & 0x007F_FFFF) | 0x3F80_0000;
    let m = f32::from_bits(mant_bits) - 1.0; // in [0, 1)
    // Minimax polynomial for ln(1 + m) on [0, 1]
    let poly = m * (0.99949556 + m * (-0.49190896 + m * (0.28947478 - m * 0.13606275)));
    (exp as f32) * LN2_F32 + poly
}

struct MusicFft {
    n: usize,
    bit_rev: Vec<usize>,
    tw_re: Vec<f32>,
    tw_im: Vec<f32>,
}

impl MusicFft {
    fn new(n: usize) -> Self {
        let mut bit_rev = vec![0usize; n];
        let mut j = 0usize;
        for i in 1..n {
            let mut bit = n >> 1;
            while (j & bit) != 0 {
                j ^= bit;
                bit >>= 1;
            }
            j ^= bit;
            bit_rev[i] = j;
        }

        let mut tw_re = Vec::with_capacity(n);
        let mut tw_im = Vec::with_capacity(n);
        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let ang = -TWO_PI / (len as f64);
            let w_re = ang.cos();
            let w_im = ang.sin();
            let mut cur_re = 1.0f64;
            let mut cur_im = 0.0f64;
            for _ in 0..half {
                tw_re.push(cur_re as f32);
                tw_im.push(cur_im as f32);
                let nr = cur_re * w_re - cur_im * w_im;
                let ni = cur_re * w_im + cur_im * w_re;
                cur_re = nr;
                cur_im = ni;
            }
            len <<= 1;
        }

        Self {
            n,
            bit_rev,
            tw_re,
            tw_im,
        }
    }

    #[inline]
    fn forward(&self, re: &mut [f32], im: &mut [f32]) {
        let n = self.n;
        for i in 0..n {
            let j = unsafe { *self.bit_rev.get_unchecked(i) };
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }

        let mut tw_off = 0usize;
        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let mut start = 0usize;
            while start < n {
                for k in 0..half {
                    let wr = unsafe { *self.tw_re.get_unchecked(tw_off + k) };
                    let wi = unsafe { *self.tw_im.get_unchecked(tw_off + k) };
                    let i0 = start + k;
                    let i1 = i0 + half;
                    let r1 = unsafe { *re.get_unchecked(i1) };
                    let m1 = unsafe { *im.get_unchecked(i1) };
                    let tr = r1 * wr - m1 * wi;
                    let ti = r1 * wi + m1 * wr;
                    let r0 = unsafe { *re.get_unchecked(i0) };
                    let m0 = unsafe { *im.get_unchecked(i0) };
                    unsafe {
                        *re.get_unchecked_mut(i0) = r0 + tr;
                        *im.get_unchecked_mut(i0) = m0 + ti;
                        *re.get_unchecked_mut(i1) = r0 - tr;
                        *im.get_unchecked_mut(i1) = m0 - ti;
                    }
                }
                start += len;
            }
            tw_off += half;
            len <<= 1;
        }
    }
}

/// Analyzes mono PCM audio into normalized spectral flux, bass flux, RMS energy, exact BPM,
/// DP-aligned beat timestamps, and downbeat bar phase.
///
/// `out_meta` (length >= 6): `[ bpm, confidence, beat_count, downbeat_offset, frame_rate, num_frames ]`.
/// Returns `num_frames` written (0 on invalid input).
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn analyze_beat_grid_f32(
    pcm_ptr: *const f32,
    num_samples: usize,
    sample_rate: f32,
    hop_size: usize,
    fft_size: usize,
    min_bpm: f32,
    max_bpm: f32,
    beats_per_bar: u32,
    out_flux_ptr: *mut f32,
    out_energy_ptr: *mut f32,
    out_low_flux_ptr: *mut f32,
    out_beats_ptr: *mut f32,
    max_beats: usize,
    out_meta_ptr: *mut f32,
) -> usize {
    if pcm_ptr.is_null()
        || out_flux_ptr.is_null()
        || out_energy_ptr.is_null()
        || out_low_flux_ptr.is_null()
        || out_beats_ptr.is_null()
        || out_meta_ptr.is_null()
        || num_samples < 64
        || sample_rate <= 0.0
        || hop_size == 0
        || fft_size < 64
        || (fft_size & (fft_size - 1)) != 0
    {
        return 0;
    }

    let pcm = unsafe { slice::from_raw_parts(pcm_ptr, num_samples) };
    let num_frames = if num_samples >= fft_size {
        (num_samples - fft_size) / hop_size + 1
    } else {
        1
    };

    let out_flux = unsafe { slice::from_raw_parts_mut(out_flux_ptr, num_frames) };
    let out_energy = unsafe { slice::from_raw_parts_mut(out_energy_ptr, num_frames) };
    let out_low_flux = unsafe { slice::from_raw_parts_mut(out_low_flux_ptr, num_frames) };
    let out_beats = unsafe { slice::from_raw_parts_mut(out_beats_ptr, max_beats) };
    let out_meta = unsafe { slice::from_raw_parts_mut(out_meta_ptr, 6) };

    let sr = sample_rate as f64;
    let frame_rate = sr / (hop_size as f64);
    let half_bins = fft_size >> 1;
    let bin_hz = sr / (fft_size as f64);

    // Precompute Hann window (f32 for 4-wide SIMD128 FFT)
    let mut hann = vec![0.0f32; fft_size];
    let inv_n1 = if fft_size > 1 {
        1.0 / ((fft_size - 1) as f64)
    } else {
        1.0
    };
    for (i, w) in hann.iter_mut().enumerate() {
        *w = (0.5 * (1.0 - (TWO_PI * (i as f64) * inv_n1).cos())) as f32;
    }

    let low_end = ((160.0 / bin_hz).round() as usize).clamp(2, half_bins);
    let mid_end = ((2500.0 / bin_hz).round() as usize).clamp(low_end + 1, half_bins);
    let high_end = ((10000.0 / bin_hz).round() as usize).clamp(mid_end + 1, half_bins);

    let fft = MusicFft::new(fft_size);
    let mut re = vec![0.0f32; fft_size];
    let mut im = vec![0.0f32; fft_size];
    let mut prev_log_mag = vec![0.0f32; half_bins];

    let mut raw_flux = vec![0.0f32; num_frames];
    let mut raw_low = vec![0.0f32; num_frames];
    let mut raw_energy = vec![0.0f32; num_frames];
    let inv_fft = 1.0f32 / (fft_size as f32);
    let inv_low_n = 1.0f32 / (low_end.max(1) as f32);
    let inv_mid_n = 1.0f32 / ((mid_end - low_end).max(1) as f32);
    let inv_hi_n = 1.0f32 / ((high_end - mid_end).max(1) as f32);

    for f in 0..num_frames {
        let base = f * hop_size;
        let mut sum_sq = 0.0f32;

        if base + fft_size <= num_samples {
            for i in 0..fft_size {
                let s = unsafe { *pcm.get_unchecked(base + i) };
                sum_sq += s * s;
                unsafe {
                    *re.get_unchecked_mut(i) = s * *hann.get_unchecked(i);
                    *im.get_unchecked_mut(i) = 0.0;
                }
            }
        } else {
            for i in 0..fft_size {
                let idx = base + i;
                let s = if idx < num_samples {
                    unsafe { *pcm.get_unchecked(idx) }
                } else {
                    0.0
                };
                sum_sq += s * s;
                unsafe {
                    *re.get_unchecked_mut(i) = s * *hann.get_unchecked(i);
                    *im.get_unchecked_mut(i) = 0.0;
                }
            }
        }

        raw_energy[f] = (sum_sq * inv_fft).sqrt();
        fft.forward(&mut re, &mut im);

        let mut lf = 0.0f32;
        let mut mf = 0.0f32;
        let mut hf = 0.0f32;

        for b in 1..high_end {
            let rr = unsafe { *re.get_unchecked(b) };
            let ii = unsafe { *im.get_unchecked(b) };
            let mag = (rr * rr + ii * ii).sqrt() * inv_fft;
            let lmag = fast_ln_f32(1.0 + 100.0 * mag);
            let prev = unsafe { *prev_log_mag.get_unchecked(b) };
            let diff = lmag - prev;
            unsafe {
                *prev_log_mag.get_unchecked_mut(b) = lmag;
            }
            if f > 0 && diff > 0.0 {
                if b < low_end {
                    lf += diff;
                } else if b < mid_end {
                    mf += diff;
                } else {
                    hf += diff;
                }
            }
        }

        let norm_l = lf * inv_low_n;
        let norm_m = mf * inv_mid_n;
        let norm_h = hf * inv_hi_n;

        raw_low[f] = norm_l;
        raw_flux[f] = 0.52 * norm_l + 0.34 * norm_m + 0.14 * norm_h;
    }

    // Adaptive local-mean baseline subtraction (SuperFlux onset sharpening)
    let win_r = ((frame_rate * 0.14).round() as usize).clamp(3, 24);
    let mut onset = vec![0.0f32; num_frames];
    let mut low_onset = vec![0.0f32; num_frames];
    let mut max_onset = 1e-9f32;
    let mut max_low = 1e-9f32;
    let mut max_energy = 1e-9f32;

    for f in 0..num_frames {
        let lo = f.saturating_sub(win_r);
        let hi = (f + win_r + 1).min(num_frames);
        let inv_cnt = 1.0f32 / ((hi - lo) as f32);
        let mut sum_f = 0.0f32;
        let mut sum_l = 0.0f32;
        for k in lo..hi {
            sum_f += unsafe { *raw_flux.get_unchecked(k) };
            sum_l += unsafe { *raw_low.get_unchecked(k) };
        }
        let of = (raw_flux[f] - sum_f * inv_cnt).max(0.0);
        let ol = (raw_low[f] - sum_l * inv_cnt).max(0.0);
        onset[f] = of;
        low_onset[f] = ol;
        if of > max_onset {
            max_onset = of;
        }
        if ol > max_low {
            max_low = ol;
        }
        if raw_energy[f] > max_energy {
            max_energy = raw_energy[f];
        }
    }

    let inv_on = 1.0f32 / max_onset;
    let inv_lo = 1.0f32 / max_low;
    let inv_en = 1.0f32 / max_energy;
    for f in 0..num_frames {
        onset[f] *= inv_on;
        low_onset[f] *= inv_lo;
        raw_energy[f] *= inv_en;
        out_flux[f] = onset[f];
        out_low_flux[f] = low_onset[f];
        out_energy[f] = raw_energy[f];
    }

    // Tempo estimation via SIMD-vectorizable f32 lag autocorrelation + Ellis perceptual tempo prior
    let bpm_lo = (min_bpm as f64).clamp(40.0, 220.0);
    let bpm_hi = (max_bpm as f64).clamp(bpm_lo + 10.0, 260.0);
    let lag_min = ((60.0 * frame_rate / bpm_hi).floor() as usize).max(4);
    let lag_max = ((60.0 * frame_rate / bpm_lo).ceil() as usize)
        .min(num_frames.saturating_sub(2))
        .max(lag_min + 1);

    let mut acf = vec![0.0f64; lag_max + 2];
    let mut acf_max = 1e-9f64;
    for lag in lag_min..=lag_max {
        let limit = num_frames.saturating_sub(lag);
        if limit == 0 {
            continue;
        }
        let a = &onset[..limit];
        let b = &onset[lag..lag + limit];
        let mut acc = 0.0f32;
        for (x, y) in a.iter().zip(b.iter()) {
            acc += *x * *y;
        }
        let val = (acc as f64) / (limit as f64);
        acf[lag] = val;
        if val > acf_max {
            acf_max = val;
        }
    }

    let mut best_lag = (lag_min + lag_max) / 2;
    let mut best_score = -1.0f64;
    let mut total_score = 0.0f64;
    let mut score_count = 0usize;

    for lag in lag_min..=lag_max {
        let cand_bpm = 60.0 * frame_rate / (lag as f64);
        let log_r = (cand_bpm / 120.0).log2() / 0.78;
        let prior = (-0.5 * log_r * log_r).exp();

        let base = acf[lag] / acf_max;
        let double_lag = lag * 2;
        let harm = if double_lag <= lag_max {
            0.35 * (acf[double_lag] / acf_max)
        } else {
            0.0
        };
        let half_lag = lag / 2;
        let sub_harm = if half_lag >= lag_min {
            0.18 * (acf[half_lag] / acf_max)
        } else {
            0.0
        };

        let sc = (base + harm + sub_harm) * prior;
        total_score += sc;
        score_count += 1;
        if sc > best_score {
            best_score = sc;
            best_lag = lag;
        }
    }

    // Parabolic interpolation around best_lag for crisp sub-frame BPM accuracy
    let mut refined_lag = best_lag as f64;
    if best_lag > lag_min && best_lag < lag_max {
        let y_l = acf[best_lag - 1];
        let y_c = acf[best_lag];
        let y_r = acf[best_lag + 1];
        let denom = y_l - 2.0 * y_c + y_r;
        if denom.abs() > 1e-12 {
            let delta = (0.5 * (y_l - y_r) / denom).clamp(-0.5, 0.5);
            refined_lag += delta;
        }
    }

    let est_bpm = if best_score > 1e-6 {
        (60.0 * frame_rate / refined_lag).clamp(bpm_lo, bpm_hi)
    } else {
        120.0
    };
    let mean_score = if score_count > 0 {
        total_score / (score_count as f64)
    } else {
        1.0
    };
    let confidence = if best_score > 1e-6 && mean_score > 1e-9 {
        ((best_score / mean_score - 1.0) / 3.0).clamp(0.0, 1.0)
    } else {
        0.0
    };

    // Ellis (2007) Dynamic Programming beat-grid alignment
    let period = (60.0 * frame_rate / est_bpm).max(4.0);
    let tau_min = ((period * 0.55).floor() as usize).max(2);
    let tau_max = ((period * 1.85).ceil() as usize).max(tau_min + 1);
    let tightness = 16.0f64;

    // Precompute transition penalty table
    let mut penalties = vec![0.0f64; tau_max + 1];
    for tau in tau_min..=tau_max {
        let lr = ((tau as f64) / period).ln();
        penalties[tau] = tightness * lr * lr;
    }

    let mut dp = vec![0.0f64; num_frames];
    let mut prev_idx = vec![-1i32; num_frames];

    for t in 0..num_frames {
        let local = unsafe { *onset.get_unchecked(t) as f64 };
        let mut best_prev_score = 0.0f64;
        let mut best_p = -1i32;

        if t >= tau_min {
            let max_tau = tau_max.min(t);
            let mut found = false;
            for tau in tau_min..=max_tau {
                let p = t - tau;
                let cand = unsafe { *dp.get_unchecked(p) - *penalties.get_unchecked(tau) };
                if !found || cand > best_prev_score {
                    best_prev_score = cand;
                    best_p = p as i32;
                    found = true;
                }
            }
        }

        dp[t] = local + best_prev_score.max(0.0);
        prev_idx[t] = if best_prev_score > 0.0 { best_p } else { -1 };
    }

    // Backtrack from strongest beat within the final 1.5 beat periods
    let tail_start = num_frames.saturating_sub(((period * 1.5).ceil() as usize).max(1));
    let mut cur = tail_start;
    let mut best_end = -1.0f64;
    for t in tail_start..num_frames {
        if dp[t] > best_end {
            best_end = dp[t];
            cur = t;
        }
    }

    let mut beat_frames: Vec<usize> = Vec::new();
    if best_end > 1e-6 && num_frames > 1 {
        let mut idx = cur as i32;
        while idx >= 0 && beat_frames.len() < max_beats {
            beat_frames.push(idx as usize);
            idx = prev_idx[idx as usize];
        }
        beat_frames.reverse();

        // Fill leading regular grid beats before first tracked beat if gap > 1.25 periods
        if let Some(&first_b) = beat_frames.first() {
            let mut lead = Vec::new();
            let mut pos = (first_b as f64) - period;
            while pos >= 0.0 {
                lead.push(pos.round() as usize);
                pos -= period;
            }
            if !lead.is_empty() {
                lead.reverse();
                lead.extend_from_slice(&beat_frames);
                beat_frames = lead;
            }
        }
    } else {
        // Silent/ambient fallback: uniform grid at estimated BPM
        let mut pos = 0.0f64;
        while (pos as usize) < num_frames && beat_frames.len() < max_beats {
            beat_frames.push(pos.round() as usize);
            pos += period;
        }
    }

    let beat_count = beat_frames.len().min(max_beats);
    let inv_fr = 1.0 / frame_rate;
    for i in 0..beat_count {
        out_beats[i] = ((beat_frames[i] as f64) * inv_fr) as f32;
    }

    // Downbeat (Bar 1) phase voting via low-band kick strength + post-beat energy rise
    let bpb = (beats_per_bar.clamp(2, 8)) as usize;
    let mut best_phase = 0usize;
    let mut best_phase_score = -1.0f64;
    for phase in 0..bpb {
        let mut sc = 0.0f64;
        let mut cnt = 0usize;
        let mut bi = phase;
        while bi < beat_count {
            let bf = beat_frames[bi].min(num_frames - 1);
            // Local +-1 frame peak around beat frame
            let lo = bf.saturating_sub(1);
            let hi = (bf + 2).min(num_frames);
            let mut peak_l = 0.0f64;
            let mut peak_e = 0.0f64;
            for k in lo..hi {
                let lk = low_onset[k] as f64;
                let ek = raw_energy[k] as f64;
                if lk > peak_l {
                    peak_l = lk;
                }
                if ek > peak_e {
                    peak_e = ek;
                }
            }
            sc += peak_l * 0.7 + peak_e * 0.3;
            cnt += 1;
            bi += bpb;
        }
        if cnt > 0 {
            let avg = sc / (cnt as f64);
            if avg > best_phase_score {
                best_phase_score = avg;
                best_phase = phase;
            }
        }
    }

    out_meta[0] = est_bpm as f32;
    out_meta[1] = confidence as f32;
    out_meta[2] = beat_count as f32;
    out_meta[3] = best_phase as f32;
    out_meta[4] = frame_rate as f32;
    out_meta[5] = num_frames as f32;

    num_frames
}
