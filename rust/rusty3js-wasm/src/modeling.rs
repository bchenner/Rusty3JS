//! Blender-style 3D geometry modeling kernels for Rusty3JS:
//! - Loop (1987) triangle subdivision with exact trigonometric beta weights and boundary creases
//! - Taubin (1995) non-shrinking lambda|mu Laplacian mesh fairing
//! - Deterministic 3D quintic value-noise fBm normal displacement
//! - Area-weighted smooth vertex normal computation
//!
//! Zero external crate dependencies; targets `wasm32-unknown-unknown` with a flat C ABI.

use std::f64::consts::PI;
use std::slice;

const TWO_PI: f64 = PI * 2.0;
const EMPTY_KEY: u64 = u64::MAX;

#[inline(always)]
fn edge_key(a: u32, b: u32) -> u64 {
    if a < b {
        ((a as u64) << 32) | (b as u64)
    } else {
        ((b as u64) << 32) | (a as u64)
    }
}

#[inline(always)]
fn hash_u64(mut k: u64) -> usize {
    k ^= k >> 33;
    k = k.wrapping_mul(0xff51_afd7_ed55_8ccd);
    k ^= k >> 33;
    k = k.wrapping_mul(0xc4ce_b9fe_1a85_ec53);
    k ^= k >> 33;
    k as usize
}

/// Deterministic open-addressed `u64 -> u32` table with zero OS entropy / SipHash overhead.
struct EdgeTable {
    keys: Vec<u64>,
    vals: Vec<u32>,
    mask: usize,
}

impl EdgeTable {
    fn with_expected(expected_entries: usize) -> Self {
        let mut cap = 16usize;
        let target = expected_entries.saturating_mul(2).max(16);
        while cap < target {
            cap = cap.saturating_mul(2);
        }
        Self {
            keys: vec![EMPTY_KEY; cap],
            vals: vec![0u32; cap],
            mask: cap - 1,
        }
    }

    #[inline(always)]
    fn get_or_insert_with<F: FnOnce() -> u32>(&mut self, key: u64, create: F) -> (u32, bool) {
        let mut slot = hash_u64(key) & self.mask;
        loop {
            let k = self.keys[slot];
            if k == key {
                return (self.vals[slot], false);
            }
            if k == EMPTY_KEY {
                let v = create();
                self.keys[slot] = key;
                self.vals[slot] = v;
                return (v, true);
            }
            slot = (slot + 1) & self.mask;
        }
    }
}

struct LoopEdge {
    u: u32,
    v: u32,
    opp0: u32,
    opp1: u32,
    count: u32,
}

#[inline(always)]
fn loop_beta(n: u32) -> f64 {
    match n {
        0 | 1 => 0.0,
        2 => 0.125,
        3 => 0.1875, // exact 3/16 (Loop & Warren)
        6 => 0.0625, // exact 1/16 (regular valence)
        _ => {
            let nf = n as f64;
            let c = (TWO_PI / nf).cos();
            let t = 0.375 + 0.25 * c;
            (0.625 - t * t) / nf
        }
    }
}

fn loop_subdivide_once(pos_in: &[f32], idx_in: &[u32]) -> (Vec<f32>, Vec<u32>) {
    let v_count = pos_in.len() / 3;
    let f_count = idx_in.len() / 3;

    if v_count == 0 || f_count == 0 {
        return (pos_in.to_vec(), idx_in[..f_count * 3].to_vec());
    }

    let mut edges: Vec<LoopEdge> = Vec::with_capacity(f_count * 2);
    let mut table = EdgeTable::with_expected(f_count * 2 + 8);
    let mut tri_edge_ids: Vec<u32> = Vec::with_capacity(f_count * 3);

    // 1. Collect unique undirected edges in deterministic first-seen triangle order
    for t in 0..f_count {
        let base = t * 3;
        let a = idx_in[base];
        let b = idx_in[base + 1];
        let c = idx_in[base + 2];

        let pairs = [(a, b, c), (b, c, a), (c, a, b)];
        for &(u, v, opp) in &pairs {
            let key = edge_key(u, v);
            let (eid, inserted) = table.get_or_insert_with(key, || {
                let id = edges.len() as u32;
                let (eu, ev) = if u < v { (u, v) } else { (v, u) };
                edges.push(LoopEdge {
                    u: eu,
                    v: ev,
                    opp0: opp,
                    opp1: opp,
                    count: 1,
                });
                id
            });
            if !inserted {
                let e = &mut edges[eid as usize];
                if e.count == 1 {
                    e.opp1 = opp;
                }
                e.count = e.count.saturating_add(1);
            }
            tri_edge_ids.push(eid);
        }
    }

    let e_count = edges.len();
    let out_v_count = v_count + e_count;
    let mut pos_out: Vec<f32> = vec![0.0f32; out_v_count * 3];

    // 2. Accumulate unique 1-ring interior and boundary neighbors for each original vertex
    let mut adj_sum = vec![0.0f64; v_count * 3];
    let mut valence = vec![0u32; v_count];
    let mut bnd_sum = vec![0.0f64; v_count * 3];
    let mut bnd_count = vec![0u32; v_count];

    for (eid, e) in edges.iter().enumerate() {
        let ui = e.u as usize;
        let vi = e.v as usize;
        if ui >= v_count || vi >= v_count {
            continue;
        }
        let u3 = ui * 3;
        let v3 = vi * 3;
        let ux = pos_in[u3] as f64;
        let uy = pos_in[u3 + 1] as f64;
        let uz = pos_in[u3 + 2] as f64;
        let vx = pos_in[v3] as f64;
        let vy = pos_in[v3 + 1] as f64;
        let vz = pos_in[v3 + 2] as f64;

        adj_sum[u3] += vx;
        adj_sum[u3 + 1] += vy;
        adj_sum[u3 + 2] += vz;
        valence[ui] += 1;

        adj_sum[v3] += ux;
        adj_sum[v3 + 1] += uy;
        adj_sum[v3 + 2] += uz;
        valence[vi] += 1;

        let mid_out = (v_count + eid) * 3;
        if e.count == 2
            && (e.opp0 as usize) < v_count
            && (e.opp1 as usize) < v_count
        {
            // Interior Loop odd vertex: 3/8 * (u + v) + 1/8 * (opp0 + opp1)
            let o0 = (e.opp0 as usize) * 3;
            let o1 = (e.opp1 as usize) * 3;
            pos_out[mid_out] =
                (0.375 * (ux + vx) + 0.125 * ((pos_in[o0] as f64) + (pos_in[o1] as f64))) as f32;
            pos_out[mid_out + 1] = (0.375 * (uy + vy)
                + 0.125 * ((pos_in[o0 + 1] as f64) + (pos_in[o1 + 1] as f64)))
                as f32;
            pos_out[mid_out + 2] = (0.375 * (uz + vz)
                + 0.125 * ((pos_in[o0 + 2] as f64) + (pos_in[o1 + 2] as f64)))
                as f32;
        } else {
            // Boundary / crease odd vertex: exact midpoint 1/2 * (u + v)
            pos_out[mid_out] = (0.5 * (ux + vx)) as f32;
            pos_out[mid_out + 1] = (0.5 * (uy + vy)) as f32;
            pos_out[mid_out + 2] = (0.5 * (uz + vz)) as f32;

            if e.count == 1 {
                bnd_sum[u3] += vx;
                bnd_sum[u3 + 1] += vy;
                bnd_sum[u3 + 2] += vz;
                bnd_count[ui] += 1;

                bnd_sum[v3] += ux;
                bnd_sum[v3 + 1] += uy;
                bnd_sum[v3 + 2] += uz;
                bnd_count[vi] += 1;
            }
        }
    }

    // 3. Smooth original (even) vertices using Loop beta / boundary crease rule
    for i in 0..v_count {
        let o = i * 3;
        let px = pos_in[o] as f64;
        let py = pos_in[o + 1] as f64;
        let pz = pos_in[o + 2] as f64;

        let bc = bnd_count[i];
        if bc > 0 {
            if bc == 2 {
                // Smooth boundary crease rule: 3/4 * P + 1/8 * (B0 + B1)
                pos_out[o] = (0.75 * px + 0.125 * bnd_sum[o]) as f32;
                pos_out[o + 1] = (0.75 * py + 0.125 * bnd_sum[o + 1]) as f32;
                pos_out[o + 2] = (0.75 * pz + 0.125 * bnd_sum[o + 2]) as f32;
            } else {
                // Corner / non-manifold boundary pin
                pos_out[o] = px as f32;
                pos_out[o + 1] = py as f32;
                pos_out[o + 2] = pz as f32;
            }
        } else {
            let n = valence[i];
            if n == 0 {
                pos_out[o] = px as f32;
                pos_out[o + 1] = py as f32;
                pos_out[o + 2] = pz as f32;
            } else {
                let beta = loop_beta(n);
                let self_w = 1.0 - (n as f64) * beta;
                pos_out[o] = (self_w * px + beta * adj_sum[o]) as f32;
                pos_out[o + 1] = (self_w * py + beta * adj_sum[o + 1]) as f32;
                pos_out[o + 2] = (self_w * pz + beta * adj_sum[o + 2]) as f32;
            }
        }
    }

    // 4. Emit 4 winding-preserving sub-triangles per input triangle
    let mut idx_out: Vec<u32> = Vec::with_capacity(f_count * 12);
    let v_base = v_count as u32;
    for t in 0..f_count {
        let base = t * 3;
        let a = idx_in[base];
        let b = idx_in[base + 1];
        let c = idx_in[base + 2];

        let mab = v_base + tri_edge_ids[base];
        let mbc = v_base + tri_edge_ids[base + 1];
        let mca = v_base + tri_edge_ids[base + 2];

        idx_out.push(a);
        idx_out.push(mab);
        idx_out.push(mca);

        idx_out.push(mab);
        idx_out.push(b);
        idx_out.push(mbc);

        idx_out.push(mca);
        idx_out.push(mbc);
        idx_out.push(c);

        idx_out.push(mab);
        idx_out.push(mbc);
        idx_out.push(mca);
    }

    (pos_out, idx_out)
}

/// Computes safe upper-bound output vertex count and exact output index count for
/// `levels` iterations of Loop triangle subdivision.
///
/// Writes `[max_v_count, out_i_count]` into `out_counts_ptr` (2 `u32` entries).
/// Returns `1` on success, `0` on null pointer or overflow.
#[no_mangle]
pub extern "C" fn subdivide_loop_counts(
    v_count: usize,
    i_count: usize,
    levels: u32,
    out_counts_ptr: *mut u32,
) -> u32 {
    if out_counts_ptr.is_null() {
        return 0;
    }
    let out_counts = unsafe { slice::from_raw_parts_mut(out_counts_ptr, 2) };
    let f_count = i_count / 3;
    if v_count == 0 || f_count == 0 {
        out_counts[0] = 0;
        out_counts[1] = 0;
        return 1;
    }

    let mut v: u64 = v_count as u64;
    let mut f: u64 = f_count as u64;
    let mut e_max: u64 = match f.checked_mul(3) {
        Some(x) => x,
        None => return 0,
    };

    for _ in 0..levels {
        v = match v.checked_add(e_max) {
            Some(x) => x,
            None => return 0,
        };
        let next_e = match e_max.checked_mul(2).and_then(|x| x.checked_add(f.saturating_mul(3))) {
            Some(x) => x,
            None => return 0,
        };
        let next_f = match f.checked_mul(4) {
            Some(x) => x,
            None => return 0,
        };
        if v > u32::MAX as u64 || next_f.checked_mul(3).map_or(true, |ic| ic > u32::MAX as u64) {
            return 0;
        }
        e_max = next_e;
        f = next_f;
    }

    let out_i = match f.checked_mul(3) {
        Some(x) if x <= u32::MAX as u64 => x,
        _ => return 0,
    };
    if v > u32::MAX as u64 {
        return 0;
    }

    out_counts[0] = v as u32;
    out_counts[1] = out_i as u32;
    1
}

/// Runs `levels` iterations of exact Loop (1987) triangle subdivision with Warren/Loop
/// beta weights and boundary-preserving crease rules.
///
/// Caller must pre-allocate `pos_out` (`>= max_v_count * 3` `f32`) and `idx_out`
/// (`>= out_i_count` `u32`) using `subdivide_loop_counts`. Writes exact actual
/// `[out_v_count, out_i_count]` into `out_counts_ptr` (2 `u32`).
///
/// Returns `1` on success, `0` on invalid input.
#[no_mangle]
pub extern "C" fn subdivide_loop_mesh(
    pos_in: *const f32,
    v_count: usize,
    idx_in: *const u32,
    i_count: usize,
    levels: u32,
    pos_out: *mut f32,
    idx_out: *mut u32,
    out_counts_ptr: *mut u32,
) -> u32 {
    if pos_in.is_null()
        || idx_in.is_null()
        || pos_out.is_null()
        || idx_out.is_null()
        || out_counts_ptr.is_null()
    {
        return 0;
    }

    let f_count = i_count / 3;
    let out_counts = unsafe { slice::from_raw_parts_mut(out_counts_ptr, 2) };
    if v_count == 0 || f_count == 0 {
        out_counts[0] = 0;
        out_counts[1] = 0;
        return 1;
    }

    // Validate output capacities via upper-bound calculation before writing
    let mut bounds = [0u32; 2];
    if subdivide_loop_counts(v_count, f_count * 3, levels, bounds.as_mut_ptr()) == 0 {
        return 0;
    }

    let in_pos_slice = unsafe { slice::from_raw_parts(pos_in, v_count * 3) };
    let in_idx_slice = unsafe { slice::from_raw_parts(idx_in, f_count * 3) };

    // Validate all input indices are strictly in bounds
    for &idx in in_idx_slice {
        if (idx as usize) >= v_count {
            return 0;
        }
    }

    let mut cur_pos = in_pos_slice.to_vec();
    let mut cur_idx = in_idx_slice.to_vec();

    for _ in 0..levels {
        let (next_pos, next_idx) = loop_subdivide_once(&cur_pos, &cur_idx);
        cur_pos = next_pos;
        cur_idx = next_idx;
    }

    let final_v = cur_pos.len() / 3;
    let final_i = cur_idx.len();
    if final_v > bounds[0] as usize || final_i > bounds[1] as usize {
        return 0;
    }

    let dst_pos = unsafe { slice::from_raw_parts_mut(pos_out, final_v * 3) };
    let dst_idx = unsafe { slice::from_raw_parts_mut(idx_out, final_i) };
    dst_pos.copy_from_slice(&cur_pos);
    dst_idx.copy_from_slice(&cur_idx);

    out_counts[0] = final_v as u32;
    out_counts[1] = final_i as u32;
    1
}

/// Exact Taubin (1995) non-shrinking lambda|mu Laplacian mesh fairing in-place.
///
/// Alternates a positive shrinking pass (`lambda`, e.g. `0.5`) and a negative inflating
/// pass (`mu`, e.g. `-0.53`) for `iterations` cycles, keeping open boundary vertices fixed.
#[no_mangle]
pub extern "C" fn smooth_taubin_mesh(
    pos_inout: *mut f32,
    v_count: usize,
    idx_in: *const u32,
    i_count: usize,
    iterations: u32,
    lambda: f64,
    mu: f64,
) {
    if pos_inout.is_null() || idx_in.is_null() || v_count == 0 || iterations == 0 {
        return;
    }
    let f_count = i_count / 3;
    if f_count == 0 || !lambda.is_finite() || !mu.is_finite() {
        return;
    }

    let pos_slice = unsafe { slice::from_raw_parts_mut(pos_inout, v_count * 3) };
    let idx_slice = unsafe { slice::from_raw_parts(idx_in, f_count * 3) };

    // 1. Deduplicate edges and count incident triangles to detect open boundaries
    let mut edge_u: Vec<u32> = Vec::with_capacity(f_count * 2);
    let mut edge_v: Vec<u32> = Vec::with_capacity(f_count * 2);
    let mut edge_cnt: Vec<u32> = Vec::with_capacity(f_count * 2);
    let mut table = EdgeTable::with_expected(f_count * 2 + 8);

    for t in 0..f_count {
        let base = t * 3;
        let a = idx_slice[base];
        let b = idx_slice[base + 1];
        let c = idx_slice[base + 2];
        if (a as usize) >= v_count || (b as usize) >= v_count || (c as usize) >= v_count {
            continue;
        }
        let pairs = [(a, b), (b, c), (c, a)];
        for &(u, v) in &pairs {
            if u == v {
                continue;
            }
            let key = edge_key(u, v);
            let (eid, inserted) = table.get_or_insert_with(key, || {
                let id = edge_u.len() as u32;
                let (eu, ev) = if u < v { (u, v) } else { (v, u) };
                edge_u.push(eu);
                edge_v.push(ev);
                edge_cnt.push(1);
                id
            });
            if !inserted {
                edge_cnt[eid as usize] = edge_cnt[eid as usize].saturating_add(1);
            }
        }
    }

    // 2. Build compact CSR 1-ring adjacency and boundary mask
    let mut degree = vec![0usize; v_count];
    let mut is_boundary = vec![false; v_count];
    for e in 0..edge_u.len() {
        let u = edge_u[e] as usize;
        let v = edge_v[e] as usize;
        degree[u] += 1;
        degree[v] += 1;
        if edge_cnt[e] == 1 {
            is_boundary[u] = true;
            is_boundary[v] = true;
        }
    }

    let mut offsets = vec![0usize; v_count + 1];
    for i in 0..v_count {
        offsets[i + 1] = offsets[i] + degree[i];
    }
    let total_adj = offsets[v_count];
    let mut neighbors = vec![0u32; total_adj];
    let mut cursor = offsets[..v_count].to_vec();

    for e in 0..edge_u.len() {
        let u = edge_u[e] as usize;
        let v = edge_v[e] as usize;
        neighbors[cursor[u]] = v as u32;
        cursor[u] += 1;
        neighbors[cursor[v]] = u as u32;
        cursor[v] += 1;
    }

    // 3. Ping-pong f64 buffers for high-precision Taubin (lambda | mu) fairing
    let mut buf_a = vec![0.0f64; v_count * 3];
    let mut buf_b = vec![0.0f64; v_count * 3];
    for i in 0..(v_count * 3) {
        buf_a[i] = pos_slice[i] as f64;
    }

    let apply_pass = |src: &[f64], dst: &mut [f64], factor: f64| {
        for i in 0..v_count {
            let o = i * 3;
            let start = offsets[i];
            let end = offsets[i + 1];
            let deg = end - start;
            if is_boundary[i] || deg == 0 {
                dst[o] = src[o];
                dst[o + 1] = src[o + 1];
                dst[o + 2] = src[o + 2];
                continue;
            }
            let mut sx = 0.0f64;
            let mut sy = 0.0f64;
            let mut sz = 0.0f64;
            for &nb in &neighbors[start..end] {
                let no = (nb as usize) * 3;
                sx += src[no];
                sy += src[no + 1];
                sz += src[no + 2];
            }
            let inv_deg = 1.0 / (deg as f64);
            let ax = sx * inv_deg;
            let ay = sy * inv_deg;
            let az = sz * inv_deg;
            dst[o] = src[o] + factor * (ax - src[o]);
            dst[o + 1] = src[o + 1] + factor * (ay - src[o + 1]);
            dst[o + 2] = src[o + 2] + factor * (az - src[o + 2]);
        }
    };

    for _ in 0..iterations {
        apply_pass(&buf_a, &mut buf_b, lambda);
        if mu != 0.0 {
            apply_pass(&buf_b, &mut buf_a, mu);
        } else {
            buf_a.copy_from_slice(&buf_b);
        }
    }

    for i in 0..(v_count * 3) {
        pos_slice[i] = buf_a[i] as f32;
    }
}

#[inline(always)]
fn quintic(t: f64) -> f64 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

#[inline(always)]
fn hash_lattice_3d(ix: i32, iy: i32, iz: i32, seed: u32) -> f64 {
    let mut h = (ix.wrapping_mul(374_761_393) as u32)
        .wrapping_add(iy.wrapping_mul(668_265_263) as u32)
        .wrapping_add(iz.wrapping_mul(1_597_334_677) as u32)
        .wrapping_add(seed.wrapping_mul(1_442_695_041));
    h = (h ^ (h >> 13)).wrapping_mul(1_274_126_177);
    ((h ^ (h >> 16)) as f64) / 4_294_967_295.0
}

#[inline(always)]
fn value_noise_3d(x: f64, y: f64, z: f64, seed: u32) -> f64 {
    let ix = x.floor() as i32;
    let iy = y.floor() as i32;
    let iz = z.floor() as i32;
    let fx = x - (ix as f64);
    let fy = y - (iy as f64);
    let fz = z - (iz as f64);

    let u = quintic(fx);
    let v = quintic(fy);
    let w = quintic(fz);

    let ix1 = ix.wrapping_add(1);
    let iy1 = iy.wrapping_add(1);
    let iz1 = iz.wrapping_add(1);

    let n000 = hash_lattice_3d(ix, iy, iz, seed);
    let n100 = hash_lattice_3d(ix1, iy, iz, seed);
    let n010 = hash_lattice_3d(ix, iy1, iz, seed);
    let n110 = hash_lattice_3d(ix1, iy1, iz, seed);
    let n001 = hash_lattice_3d(ix, iy, iz1, seed);
    let n101 = hash_lattice_3d(ix1, iy, iz1, seed);
    let n011 = hash_lattice_3d(ix, iy1, iz1, seed);
    let n111 = hash_lattice_3d(ix1, iy1, iz1, seed);

    let nx00 = n000 + (n100 - n000) * u;
    let nx10 = n010 + (n110 - n010) * u;
    let nx01 = n001 + (n101 - n001) * u;
    let nx11 = n011 + (n111 - n011) * u;

    let nxy0 = nx00 + (nx10 - nx00) * v;
    let nxy1 = nx01 + (nx11 - nx01) * v;

    nxy0 + (nxy1 - nxy0) * w
}

#[inline(always)]
fn fbm_3d(x: f64, y: f64, z: f64, octaves: u32, frequency: f64, base_seed: u32) -> f64 {
    let mut freq = frequency;
    let mut amp = 1.0f64;
    let mut sum = 0.0f64;
    let mut norm = 0.0f64;

    for o in 0..octaves {
        let s = base_seed.wrapping_add(o.wrapping_mul(1_013_904_223));
        sum += value_noise_3d(x * freq, y * freq, z * freq, s) * amp;
        norm += amp;
        freq *= 2.0;
        amp *= 0.5;
    }

    if norm > 0.0 {
        sum / norm
    } else {
        0.5
    }
}

/// Deterministic 3D quintic value-noise fBm displacement along vertex normals.
///
/// Modifies `pos_inout` (`v_count * 3` `f32`) in-place using `norm_in` (`v_count * 3` `f32`).
/// Noise is centered to `[-1, 1]` before scaling by `strength`.
#[no_mangle]
pub extern "C" fn displace_mesh_fbm(
    pos_inout: *mut f32,
    norm_in: *const f32,
    v_count: usize,
    strength: f64,
    frequency: f64,
    octaves: u32,
    seed: u32,
) {
    if pos_inout.is_null() || norm_in.is_null() || v_count == 0 {
        return;
    }
    if !strength.is_finite() || !frequency.is_finite() || strength == 0.0 {
        return;
    }

    let oct = octaves.clamp(1, 16);
    let pos = unsafe { slice::from_raw_parts_mut(pos_inout, v_count * 3) };
    let norm = unsafe { slice::from_raw_parts(norm_in, v_count * 3) };

    for i in 0..v_count {
        let o = i * 3;
        let px = pos[o] as f64;
        let py = pos[o + 1] as f64;
        let pz = pos[o + 2] as f64;

        let signed_h = fbm_3d(px, py, pz, oct, frequency, seed) * 2.0 - 1.0;
        let d = signed_h * strength;

        pos[o] = (px + (norm[o] as f64) * d) as f32;
        pos[o + 1] = (py + (norm[o + 1] as f64) * d) as f32;
        pos[o + 2] = (pz + (norm[o + 2] as f64) * d) as f32;
    }
}

/// Area-weighted smooth vertex normal computation over an indexed triangle mesh.
///
/// Accumulates exact triangle cross products `(p1 - p0) x (p2 - p0)` in `f64` and
/// normalizes into `norm_out` (`v_count * 3` `f32`), defaulting degenerate vertices to `(0, 1, 0)`.
#[no_mangle]
pub extern "C" fn recompute_smooth_normals(
    pos_in: *const f32,
    v_count: usize,
    idx_in: *const u32,
    i_count: usize,
    norm_out: *mut f32,
) {
    if pos_in.is_null() || idx_in.is_null() || norm_out.is_null() || v_count == 0 {
        return;
    }

    let pos = unsafe { slice::from_raw_parts(pos_in, v_count * 3) };
    let norm = unsafe { slice::from_raw_parts_mut(norm_out, v_count * 3) };
    let f_count = i_count / 3;
    let idx = unsafe { slice::from_raw_parts(idx_in, f_count * 3) };

    let mut acc = vec![0.0f64; v_count * 3];

    for t in 0..f_count {
        let base = t * 3;
        let ia = idx[base] as usize;
        let ib = idx[base + 1] as usize;
        let ic = idx[base + 2] as usize;
        if ia >= v_count || ib >= v_count || ic >= v_count {
            continue;
        }
        let a3 = ia * 3;
        let b3 = ib * 3;
        let c3 = ic * 3;

        let ax = pos[a3] as f64;
        let ay = pos[a3 + 1] as f64;
        let az = pos[a3 + 2] as f64;

        let abx = (pos[b3] as f64) - ax;
        let aby = (pos[b3 + 1] as f64) - ay;
        let abz = (pos[b3 + 2] as f64) - az;

        let acx = (pos[c3] as f64) - ax;
        let acy = (pos[c3 + 1] as f64) - ay;
        let acz = (pos[c3 + 2] as f64) - az;

        let nx = aby * acz - abz * acy;
        let ny = abz * acx - abx * acz;
        let nz = abx * acy - aby * acx;

        acc[a3] += nx;
        acc[a3 + 1] += ny;
        acc[a3 + 2] += nz;

        acc[b3] += nx;
        acc[b3 + 1] += ny;
        acc[b3 + 2] += nz;

        acc[c3] += nx;
        acc[c3 + 1] += ny;
        acc[c3 + 2] += nz;
    }

    for i in 0..v_count {
        let o = i * 3;
        let nx = acc[o];
        let ny = acc[o + 1];
        let nz = acc[o + 2];
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        if len > 1e-12 {
            let inv = 1.0 / len;
            norm[o] = (nx * inv) as f32;
            norm[o + 1] = (ny * inv) as f32;
            norm[o + 2] = (nz * inv) as f32;
        } else {
            norm[o] = 0.0;
            norm[o + 1] = 1.0;
            norm[o + 2] = 0.0;
        }
    }
}
