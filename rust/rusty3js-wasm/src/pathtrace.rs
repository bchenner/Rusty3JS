//! Surface Area Heuristic (12-bin SAH) binary BVH builder for the Rusty3JS WebGPU Path Tracer.
//!
//! Zero-dependency Rust kernel targeting `wasm32-unknown-unknown` with a flat C ABI over
//! WASM linear memory. Builds a flattened, cache-friendly 32-byte-node binary BVH over
//! world-space triangles using binned SAH (Wald 2007) across all three centroid axes with
//! median-split fallback for coincident centroids, producing reordered triangle indices
//! for cache-contiguous GPU leaf fetches.

use std::slice;

const SAH_BINS: usize = 12;
const BVH_MAX_DEPTH: usize = 48;
const AABB_PAD: f32 = 1e-5;
const INTERNAL_NODE_FLAG: u32 = 0x8000_0000;

#[inline(always)]
fn v3_min(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0].min(b[0]), a[1].min(b[1]), a[2].min(b[2])]
}

#[inline(always)]
fn v3_max(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0].max(b[0]), a[1].max(b[1]), a[2].max(b[2])]
}

#[inline(always)]
fn half_surface_area(bmin: [f32; 3], bmax: [f32; 3]) -> f32 {
    let dx = (bmax[0] - bmin[0]).max(0.0);
    let dy = (bmax[1] - bmin[1]).max(0.0);
    let dz = (bmax[2] - bmin[2]).max(0.0);
    dx * dy + dy * dz + dz * dx
}

#[inline(always)]
fn finite_or_zero(v: f32) -> f32 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

#[derive(Clone, Copy)]
struct TriBounds {
    bmin: [f32; 3],
    bmax: [f32; 3],
    centroid: [f32; 3],
}

#[derive(Clone, Copy)]
struct SahBin {
    bmin: [f32; 3],
    bmax: [f32; 3],
    count: u32,
}

impl SahBin {
    #[inline(always)]
    fn empty() -> Self {
        Self {
            bmin: [f32::INFINITY; 3],
            bmax: [f32::NEG_INFINITY; 3],
            count: 0,
        }
    }
}

#[derive(Clone, Copy)]
struct FlatBvhNode {
    bmin: [f32; 3],
    left_or_first: u32,
    bmax: [f32; 3],
    right_or_count: u32,
}

struct SahBvhBuilder {
    tris: Vec<TriBounds>,
    order: Vec<u32>,
    nodes: Vec<FlatBvhNode>,
    max_leaf_tris: usize,
    max_nodes: usize,
}

impl SahBvhBuilder {
    fn new(tri_verts: &[f32], tri_count: usize, max_leaf_tris: usize) -> Self {
        let mut tris = Vec::with_capacity(tri_count);

        for i in 0..tri_count {
            let p = i * 9;
            let v0 = [
                finite_or_zero(tri_verts[p]),
                finite_or_zero(tri_verts[p + 1]),
                finite_or_zero(tri_verts[p + 2]),
            ];
            let v1 = [
                finite_or_zero(tri_verts[p + 3]),
                finite_or_zero(tri_verts[p + 4]),
                finite_or_zero(tri_verts[p + 5]),
            ];
            let v2 = [
                finite_or_zero(tri_verts[p + 6]),
                finite_or_zero(tri_verts[p + 7]),
                finite_or_zero(tri_verts[p + 8]),
            ];

            let raw_min = v3_min(v0, v3_min(v1, v2));
            let raw_max = v3_max(v0, v3_max(v1, v2));

            let bmin = [
                raw_min[0] - AABB_PAD,
                raw_min[1] - AABB_PAD,
                raw_min[2] - AABB_PAD,
            ];
            let bmax = [
                raw_max[0] + AABB_PAD,
                raw_max[1] + AABB_PAD,
                raw_max[2] + AABB_PAD,
            ];
            let centroid = [
                (v0[0] + v1[0] + v2[0]) * (1.0 / 3.0),
                (v0[1] + v1[1] + v2[1]) * (1.0 / 3.0),
                (v0[2] + v1[2] + v2[2]) * (1.0 / 3.0),
            ];

            tris.push(TriBounds {
                bmin,
                bmax,
                centroid,
            });
        }

        let order: Vec<u32> = (0..tri_count as u32).collect();
        let max_nodes = tri_count.saturating_mul(2).max(1);
        let nodes = Vec::with_capacity(max_nodes);

        Self {
            tris,
            order,
            nodes,
            max_leaf_tris,
            max_nodes,
        }
    }

    fn compute_bounds(&self, first: usize, count: usize) -> ([f32; 3], [f32; 3]) {
        let mut bmin = [f32::INFINITY; 3];
        let mut bmax = [f32::NEG_INFINITY; 3];
        for i in first..(first + count) {
            let tri = &self.tris[self.order[i] as usize];
            bmin = v3_min(bmin, tri.bmin);
            bmax = v3_max(bmax, tri.bmax);
        }
        if !bmin[0].is_finite() || !bmax[0].is_finite() {
            return ([-AABB_PAD; 3], [AABB_PAD; 3]);
        }
        (bmin, bmax)
    }

    fn build(&mut self) {
        let count = self.tris.len();
        if count == 0 {
            return;
        }

        let (bmin, bmax) = self.compute_bounds(0, count);
        self.nodes.push(FlatBvhNode {
            bmin,
            left_or_first: 0,
            bmax,
            right_or_count: count as u32,
        });

        self.subdivide(0, 0);
    }

    fn subdivide(&mut self, node_idx: usize, depth: usize) {
        let first = self.nodes[node_idx].left_or_first as usize;
        let count = self.nodes[node_idx].right_or_count as usize;

        if count <= self.max_leaf_tris
            || depth >= BVH_MAX_DEPTH
            || self.nodes.len() + 2 > self.max_nodes
        {
            return;
        }

        let end = first + count;

        // Compute centroid bounds across all primitives in this node.
        let mut cmin = [f32::INFINITY; 3];
        let mut cmax = [f32::NEG_INFINITY; 3];
        for i in first..end {
            let c = self.tris[self.order[i] as usize].centroid;
            cmin = v3_min(cmin, c);
            cmax = v3_max(cmax, c);
        }

        let ext = [cmax[0] - cmin[0], cmax[1] - cmin[1], cmax[2] - cmin[2]];

        // Order axes starting with the longest centroid axis so ties prefer the widest axis.
        let mut axes = [0usize, 1, 2];
        if ext[axes[1]] > ext[axes[0]] {
            axes.swap(0, 1);
        }
        if ext[axes[2]] > ext[axes[0]] {
            axes.swap(0, 2);
        }
        if ext[axes[2]] > ext[axes[1]] {
            axes.swap(1, 2);
        }

        // Evaluate 12-bin SAH across all non-degenerate centroid axes.
        let mut best_cost = f32::INFINITY;
        let mut best_axis = axes[0];
        let mut best_bin = 0usize;
        let mut best_cmin = 0.0f32;
        let mut best_scale = 0.0f32;

        let mut left_area = [0.0f32; SAH_BINS - 1];
        let mut left_count = [0u32; SAH_BINS - 1];
        let mut right_area = [0.0f32; SAH_BINS - 1];
        let mut right_count = [0u32; SAH_BINS - 1];

        for &axis in &axes {
            let span = ext[axis];
            if !span.is_finite() || span <= 1e-6 {
                continue;
            }

            let scale = (SAH_BINS as f32) / span;
            let origin = cmin[axis];
            let mut bins = [SahBin::empty(); SAH_BINS];

            for i in first..end {
                let tri = &self.tris[self.order[i] as usize];
                let raw_bin = ((tri.centroid[axis] - origin) * scale) as i32;
                let b = raw_bin.clamp(0, (SAH_BINS - 1) as i32) as usize;
                bins[b].count += 1;
                bins[b].bmin = v3_min(bins[b].bmin, tri.bmin);
                bins[b].bmax = v3_max(bins[b].bmax, tri.bmax);
            }

            // Left-to-right prefix sweep.
            let mut lmin = [f32::INFINITY; 3];
            let mut lmax = [f32::NEG_INFINITY; 3];
            let mut lcnt = 0u32;
            for i in 0..(SAH_BINS - 1) {
                if bins[i].count > 0 {
                    lcnt += bins[i].count;
                    lmin = v3_min(lmin, bins[i].bmin);
                    lmax = v3_max(lmax, bins[i].bmax);
                }
                left_count[i] = lcnt;
                left_area[i] = if lcnt > 0 {
                    half_surface_area(lmin, lmax)
                } else {
                    0.0
                };
            }

            // Right-to-left suffix sweep.
            let mut rmin = [f32::INFINITY; 3];
            let mut rmax = [f32::NEG_INFINITY; 3];
            let mut rcnt = 0u32;
            for i in (1..SAH_BINS).rev() {
                if bins[i].count > 0 {
                    rcnt += bins[i].count;
                    rmin = v3_min(rmin, bins[i].bmin);
                    rmax = v3_max(rmax, bins[i].bmax);
                }
                right_count[i - 1] = rcnt;
                right_area[i - 1] = if rcnt > 0 {
                    half_surface_area(rmin, rmax)
                } else {
                    0.0
                };
            }

            for split in 0..(SAH_BINS - 1) {
                let lc = left_count[split];
                let rc = right_count[split];
                if lc == 0 || rc == 0 {
                    continue;
                }
                let cost = left_area[split] * (lc as f32) + right_area[split] * (rc as f32);
                if cost < best_cost {
                    best_cost = cost;
                    best_axis = axis;
                    best_bin = split;
                    best_cmin = origin;
                    best_scale = scale;
                }
            }
        }

        let mid = if best_cost.is_finite() {
            let mut i = first;
            let mut j = end;
            while i < j {
                let ti = self.order[i] as usize;
                let raw_bin = ((self.tris[ti].centroid[best_axis] - best_cmin) * best_scale) as i32;
                let b = raw_bin.clamp(0, (SAH_BINS - 1) as i32) as usize;
                if b <= best_bin {
                    i += 1;
                } else {
                    j -= 1;
                    self.order.swap(i, j);
                }
            }
            if i > first && i < end {
                i
            } else {
                first + count / 2
            }
        } else {
            // All centroids coincide: median split keeps leaf sizes bounded and panic-free.
            first + count / 2
        };

        let left_count_val = mid - first;
        let right_count_val = end - mid;
        if left_count_val == 0 || right_count_val == 0 {
            return;
        }

        let left_idx = self.nodes.len();
        let right_idx = left_idx + 1;

        let (lmin, lmax) = self.compute_bounds(first, left_count_val);
        let (rmin, rmax) = self.compute_bounds(mid, right_count_val);

        self.nodes.push(FlatBvhNode {
            bmin: lmin,
            left_or_first: first as u32,
            bmax: lmax,
            right_or_count: left_count_val as u32,
        });
        self.nodes.push(FlatBvhNode {
            bmin: rmin,
            left_or_first: mid as u32,
            bmax: rmax,
            right_or_count: right_count_val as u32,
        });

        self.nodes[node_idx].left_or_first = left_idx as u32;
        self.nodes[node_idx].right_or_count = INTERNAL_NODE_FLAG | (right_idx as u32);

        self.subdivide(left_idx, depth + 1);
        self.subdivide(right_idx, depth + 1);
    }
}

/// Builds a flattened binary Surface Area Heuristic (SAH, 12-bin) BVH over world-space triangles.
///
/// Input:
///   `tri_verts_ptr`: `*const f32` with `tri_count * 9` floats (`v0.xyz, v1.xyz, v2.xyz` per tri)
///   `tri_count`: `u32`
///   `max_leaf_tris`: `u32` (clamped 1..=8, default 4 when 0)
/// Output buffers allocated by caller (capacity `max_nodes = max(1, tri_count * 2)`):
///   `nodes_out_ptr`: `*mut f32` with `node_count * 8` floats per node:
///      `[ minX, minY, minZ, leftOrFirstTriBits, maxX, maxY, maxZ, rightOrTriCountBits ]`
///      Convention (stored as raw 32-bit unsigned integer bits in slots 3 and 7):
///      - Leaf node: `triCount > 0` (`slots[7]` = `tri_count`), `slots[3]` = `first_tri_idx`
///      - Internal node: `slots[7]` = `0x8000_0000 | right_child_idx` (MSB=1 marks internal), `slots[3]` = `left_child_idx`
///   `tri_order_out_ptr`: `*mut u32` with `tri_count` reordered triangle indices
/// Returns: `u32` actual `node_count` written (0 on invalid input).
#[no_mangle]
pub extern "C" fn build_bvh_sah(
    tri_verts_ptr: *const f32,
    tri_count: u32,
    max_leaf_tris: u32,
    nodes_out_ptr: *mut f32,
    tri_order_out_ptr: *mut u32,
) -> u32 {
    if tri_verts_ptr.is_null()
        || nodes_out_ptr.is_null()
        || tri_order_out_ptr.is_null()
        || tri_count == 0
    {
        return 0;
    }

    let n = tri_count as usize;
    let verts_len = match n.checked_mul(9) {
        Some(len) => len,
        None => return 0,
    };

    let leaf_limit = if max_leaf_tris == 0 {
        4
    } else {
        max_leaf_tris.clamp(1, 8)
    } as usize;

    let tri_verts = unsafe { slice::from_raw_parts(tri_verts_ptr, verts_len) };

    let mut builder = SahBvhBuilder::new(tri_verts, n, leaf_limit);
    builder.build();

    let node_count = builder.nodes.len();
    if node_count == 0 || node_count > builder.max_nodes {
        return 0;
    }

    // Write output nodes using u32 bit stores so integer bit patterns in slots 3 & 7
    // are preserved verbatim without floating-point subnormal flushing or canonicalization.
    let out_nodes_u32 = unsafe { slice::from_raw_parts_mut(nodes_out_ptr as *mut u32, node_count * 8) };
    for (idx, node) in builder.nodes.iter().enumerate() {
        let base = idx * 8;
        out_nodes_u32[base] = node.bmin[0].to_bits();
        out_nodes_u32[base + 1] = node.bmin[1].to_bits();
        out_nodes_u32[base + 2] = node.bmin[2].to_bits();
        out_nodes_u32[base + 3] = node.left_or_first;
        out_nodes_u32[base + 4] = node.bmax[0].to_bits();
        out_nodes_u32[base + 5] = node.bmax[1].to_bits();
        out_nodes_u32[base + 6] = node.bmax[2].to_bits();
        out_nodes_u32[base + 7] = node.right_or_count;
    }

    let out_order = unsafe { slice::from_raw_parts_mut(tri_order_out_ptr, n) };
    out_order.copy_from_slice(&builder.order);

    node_count as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn intersect_tri_mt(
        verts: &[f32],
        tri_idx: usize,
        orig: [f32; 3],
        dir: [f32; 3],
        t_min: f32,
        t_max: f32,
    ) -> Option<f32> {
        let p = tri_idx * 9;
        let v0 = [verts[p], verts[p + 1], verts[p + 2]];
        let e1 = [verts[p + 3] - v0[0], verts[p + 4] - v0[1], verts[p + 5] - v0[2]];
        let e2 = [verts[p + 6] - v0[0], verts[p + 7] - v0[1], verts[p + 8] - v0[2]];
        let h = [
            dir[1] * e2[2] - dir[2] * e2[1],
            dir[2] * e2[0] - dir[0] * e2[2],
            dir[0] * e2[1] - dir[1] * e2[0],
        ];
        let det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
        if det.abs() < 1e-9 {
            return None;
        }
        let inv_det = 1.0 / det;
        let s = [orig[0] - v0[0], orig[1] - v0[1], orig[2] - v0[2]];
        let u = (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]) * inv_det;
        if u < -1e-6 || u > 1.0 + 1e-6 {
            return None;
        }
        let q = [
            s[1] * e1[2] - s[2] * e1[1],
            s[2] * e1[0] - s[0] * e1[2],
            s[0] * e1[1] - s[1] * e1[0],
        ];
        let v = (dir[0] * q[0] + dir[1] * q[1] + dir[2] * q[2]) * inv_det;
        if v < -1e-6 || u + v > 1.0 + 1e-6 {
            return None;
        }
        let t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inv_det;
        if t > t_min && t < t_max {
            Some(t)
        } else {
            None
        }
    }

    fn intersect_aabb(
        bmin: [f32; 3],
        bmax: [f32; 3],
        orig: [f32; 3],
        inv_dir: [f32; 3],
        t_max: f32,
    ) -> f32 {
        let tx0 = (bmin[0] - orig[0]) * inv_dir[0];
        let tx1 = (bmax[0] - orig[0]) * inv_dir[0];
        let ty0 = (bmin[1] - orig[1]) * inv_dir[1];
        let ty1 = (bmax[1] - orig[1]) * inv_dir[1];
        let tz0 = (bmin[2] - orig[2]) * inv_dir[2];
        let tz1 = (bmax[2] - orig[2]) * inv_dir[2];
        let tmin = tx0.min(tx1).max(ty0.min(ty1)).max(tz0.min(tz1)).max(0.0);
        let tmax = tx0.max(tx1).min(ty0.max(ty1)).min(tz0.max(tz1)).min(t_max);
        if tmax >= tmin {
            tmin
        } else {
            f32::INFINITY
        }
    }

    fn trace_bvh(
        nodes_f32: &[f32],
        order: &[u32],
        verts: &[f32],
        orig: [f32; 3],
        dir: [f32; 3],
    ) -> Option<(usize, f32)> {
        let nodes_u32: Vec<u32> = nodes_f32.iter().map(|f| f.to_bits()).collect();
        let inv_dir = [
            if dir[0].abs() > 1e-9 { 1.0 / dir[0] } else { 1e9 },
            if dir[1].abs() > 1e-9 { 1.0 / dir[1] } else { 1e9 },
            if dir[2].abs() > 1e-9 { 1.0 / dir[2] } else { 1e9 },
        ];
        let mut best_t = 1e30f32;
        let mut best_tri = usize::MAX;
        let mut stack = [0usize; 64];
        let mut sp = 0usize;
        let mut idx = 0usize;

        let root_d = intersect_aabb(
            [nodes_f32[0], nodes_f32[1], nodes_f32[2]],
            [nodes_f32[4], nodes_f32[5], nodes_f32[6]],
            orig,
            inv_dir,
            best_t,
        );
        if !root_d.is_finite() {
            return None;
        }

        loop {
            let b = idx * 8;
            let right_or_count = nodes_u32[b + 7];
            if (right_or_count & INTERNAL_NODE_FLAG) == 0 {
                let first = nodes_u32[b + 3] as usize;
                let count = right_or_count as usize;
                for i in first..(first + count) {
                    let ti = order[i] as usize;
                    if let Some(t) = intersect_tri_mt(verts, ti, orig, dir, 1e-4, best_t) {
                        best_t = t;
                        best_tri = ti;
                    }
                }
                if sp == 0 {
                    break;
                }
                sp -= 1;
                idx = stack[sp];
            } else {
                let li = nodes_u32[b + 3] as usize;
                let ri = (right_or_count & 0x7FFF_FFFF) as usize;
                let lb = li * 8;
                let rb = ri * 8;
                let dl = intersect_aabb(
                    [nodes_f32[lb], nodes_f32[lb + 1], nodes_f32[lb + 2]],
                    [nodes_f32[lb + 4], nodes_f32[lb + 5], nodes_f32[lb + 6]],
                    orig,
                    inv_dir,
                    best_t,
                );
                let dr = intersect_aabb(
                    [nodes_f32[rb], nodes_f32[rb + 1], nodes_f32[rb + 2]],
                    [nodes_f32[rb + 4], nodes_f32[rb + 5], nodes_f32[rb + 6]],
                    orig,
                    inv_dir,
                    best_t,
                );
                let (ni, nd, fi, fd) = if dl <= dr {
                    (li, dl, ri, dr)
                } else {
                    (ri, dr, li, dl)
                };
                if nd < best_t {
                    if fd < best_t && sp < 64 {
                        stack[sp] = fi;
                        sp += 1;
                    }
                    idx = ni;
                } else if sp > 0 {
                    sp -= 1;
                    idx = stack[sp];
                } else {
                    break;
                }
            }
        }

        if best_tri != usize::MAX {
            Some((best_tri, best_t))
        } else {
            None
        }
    }

    #[test]
    fn test_invalid_inputs_return_zero() {
        let mut nodes = vec![0.0f32; 16];
        let mut order = vec![0u32; 2];
        assert_eq!(
            build_bvh_sah(std::ptr::null(), 1, 4, nodes.as_mut_ptr(), order.as_mut_ptr()),
            0
        );
        let verts = vec![0.0f32; 9];
        assert_eq!(
            build_bvh_sah(verts.as_ptr(), 0, 4, nodes.as_mut_ptr(), order.as_mut_ptr()),
            0
        );
    }

    #[test]
    fn test_degenerate_and_coincident_triangles_panic_free() {
        let mut verts = Vec::new();
        // 10 coincident zero-area triangles + NaN triangle
        for _ in 0..9 {
            verts.extend_from_slice(&[1.0, 2.0, 3.0, 1.0, 2.0, 3.0, 1.0, 2.0, 3.0]);
        }
        verts.extend_from_slice(&[f32::NAN, 0.0, 0.0, f32::INFINITY, 1.0, 0.0, 0.0, 0.0, 1.0]);

        let tri_count = 10u32;
        let mut nodes = vec![0.0f32; (tri_count as usize) * 2 * 8];
        let mut order = vec![0u32; tri_count as usize];
        let node_count = build_bvh_sah(
            verts.as_ptr(),
            tri_count,
            2,
            nodes.as_mut_ptr(),
            order.as_mut_ptr(),
        );
        assert!(node_count >= 1 && node_count <= tri_count * 2);

        let mut seen = vec![false; tri_count as usize];
        for &idx in &order {
            seen[idx as usize] = true;
        }
        assert!(seen.into_iter().all(|v| v));
    }

    #[test]
    fn test_bvh_matches_bruteforce_over_random_rays() {
        let mut verts = Vec::new();
        let mut seed = 0x1234_5678u32;
        let mut next_f = || -> f32 {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            ((seed >> 8) as f32) / 16777216.0
        };

        let tri_count = 160usize;
        for _ in 0..tri_count {
            let cx = (next_f() - 0.5) * 10.0;
            let cy = (next_f() - 0.5) * 10.0;
            let cz = (next_f() - 0.5) * 10.0;
            for _ in 0..3 {
                verts.push(cx + (next_f() - 0.5) * 1.4);
                verts.push(cy + (next_f() - 0.5) * 1.4);
                verts.push(cz + (next_f() - 0.5) * 1.4);
            }
        }

        let mut nodes = vec![0.0f32; tri_count * 2 * 8];
        let mut order = vec![0u32; tri_count];
        let node_count = build_bvh_sah(
            verts.as_ptr(),
            tri_count as u32,
            4,
            nodes.as_mut_ptr(),
            order.as_mut_ptr(),
        ) as usize;
        assert!(node_count > 1 && node_count <= tri_count * 2);

        let mut hits = 0usize;
        for _ in 0..500 {
            let orig = [
                (next_f() - 0.5) * 12.0,
                (next_f() - 0.5) * 12.0,
                (next_f() - 0.5) * 12.0,
            ];
            let mut dir = [next_f() - 0.5, next_f() - 0.5, next_f() - 0.5];
            let len = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
            if len < 1e-4 {
                continue;
            }
            dir = [dir[0] / len, dir[1] / len, dir[2] / len];

            let bvh_hit = trace_bvh(&nodes[..node_count * 8], &order, &verts, orig, dir);

            let mut bf_t = 1e30f32;
            let mut bf_tri = usize::MAX;
            for ti in 0..tri_count {
                if let Some(t) = intersect_tri_mt(&verts, ti, orig, dir, 1e-4, bf_t) {
                    bf_t = t;
                    bf_tri = ti;
                }
            }
            let bf_hit = if bf_tri != usize::MAX {
                Some((bf_tri, bf_t))
            } else {
                None
            };

            match (bvh_hit, bf_hit) {
                (Some((bt, bd)), Some((ft, fd))) => {
                    hits += 1;
                    assert!((bd - fd).abs() < 1e-4, "dist mismatch: bvh={} vs bf={}", bd, fd);
                    if (bd - fd).abs() < 1e-5 {
                        assert_eq!(bt, ft);
                    }
                }
                (None, None) => {}
                (a, b) => panic!("hit mismatch: bvh={:?} vs bf={:?}", a, b),
            }
        }
        assert!(hits > 100, "expected plenty of ray hits, got {}", hits);
    }
}
