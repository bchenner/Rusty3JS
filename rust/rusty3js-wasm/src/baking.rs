//! Rust/WASM BVH-Accelerated 2D UV Mesh Texture Baker & Seamless PBR Texture Generator.
//!
//! Zero external crate dependencies; targets `wasm32-unknown-unknown` (`+simd128`) with a flat
//! C ABI over WASM linear memory:
//! - `bake_mesh_ao_bent_thickness`: UV triangle rasterization + flat-array BVH raytraced
//!   Ambient Occlusion, Tangent-Space Bent Normals, and Subsurface Scattering Thickness +
//!   multi-pass UV seam gutter dilation.
//! - `bake_high_to_low_normal`: High-poly -> low-poly tangent-space normal map baking via
//!   cage-offset bidirectional BVH raycasting + UV seam gutter dilation.
//! - `generate_seamless_pbr_maps`: Toroidal periodic seamless PBR 2D texture set synthesis
//!   (Albedo, Tangent-Space Normal, Roughness, Micro-AO) across 6 studio presets.

use std::slice;

const PI: f32 = core::f32::consts::PI;
const TAU: f32 = core::f32::consts::TAU;
const GOLDEN_ANGLE: f32 = 2.39996323;

#[derive(Clone, Copy)]
struct TriData {
    ax: f32,
    ay: f32,
    az: f32,
    e1x: f32,
    e1y: f32,
    e1z: f32,
    e2x: f32,
    e2y: f32,
    e2z: f32,
    nax: f32,
    nay: f32,
    naz: f32,
    nbx: f32,
    nby: f32,
    nbz: f32,
    ncx: f32,
    ncy: f32,
    ncz: f32,
    min_x: f32,
    min_y: f32,
    min_z: f32,
    max_x: f32,
    max_y: f32,
    max_z: f32,
    cx: f32,
    cy: f32,
    cz: f32,
}

#[derive(Clone, Copy)]
struct TriGeom {
    ax: f32,
    ay: f32,
    az: f32,
    e1x: f32,
    e1y: f32,
    e1z: f32,
    e2x: f32,
    e2y: f32,
    e2z: f32,
}

#[derive(Clone, Copy)]
struct TriNorms {
    nax: f32,
    nay: f32,
    naz: f32,
    nbx: f32,
    nby: f32,
    nbz: f32,
    ncx: f32,
    ncy: f32,
    ncz: f32,
}

#[derive(Clone, Copy)]
struct BvhNode {
    min_x: f32,
    min_y: f32,
    min_z: f32,
    max_x: f32,
    max_y: f32,
    max_z: f32,
    left_or_first: u32,
    count: u32, // > 0 => leaf node with `count` triangles starting at `left_or_first`; 0 => internal (`left = left_or_first`, `right = left + 1`)
}

struct FlatBvh {
    geom: Vec<TriGeom>,
    norms: Vec<TriNorms>,
    nodes: Vec<BvhNode>,
}

struct BuildBvhTemp {
    tris: Vec<TriData>,
    tri_indices: Vec<u32>,
    nodes: Vec<BvhNode>,
}

impl BuildBvhTemp {
    fn update_bounds(&mut self, node_idx: usize) {
        let first = self.nodes[node_idx].left_or_first as usize;
        let count = self.nodes[node_idx].count as usize;
        let mut min_x = f32::INFINITY;
        let mut min_y = f32::INFINITY;
        let mut min_z = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        let mut max_z = f32::NEG_INFINITY;

        for i in first..(first + count) {
            let t = &self.tris[self.tri_indices[i] as usize];
            if t.min_x < min_x {
                min_x = t.min_x;
            }
            if t.min_y < min_y {
                min_y = t.min_y;
            }
            if t.min_z < min_z {
                min_z = t.min_z;
            }
            if t.max_x > max_x {
                max_x = t.max_x;
            }
            if t.max_y > max_y {
                max_y = t.max_y;
            }
            if t.max_z > max_z {
                max_z = t.max_z;
            }
        }
        let node = &mut self.nodes[node_idx];
        node.min_x = min_x;
        node.min_y = min_y;
        node.min_z = min_z;
        node.max_x = max_x;
        node.max_y = max_y;
        node.max_z = max_z;
    }

    fn subdivide(&mut self, node_idx: usize, depth: usize) {
        let first = self.nodes[node_idx].left_or_first as usize;
        let count = self.nodes[node_idx].count as usize;
        if count <= 4 || depth >= 28 {
            return;
        }

        let node = self.nodes[node_idx];
        let ex = node.max_x - node.min_x;
        let ey = node.max_y - node.min_y;
        let ez = node.max_z - node.min_z;

        let axis = if ex >= ey && ex >= ez {
            0
        } else if ey >= ez {
            1
        } else {
            2
        };

        let split_pos = match axis {
            0 => 0.5 * (node.min_x + node.max_x),
            1 => 0.5 * (node.min_y + node.max_y),
            _ => 0.5 * (node.min_z + node.max_z),
        };

        let mut i = first;
        let mut j = first + count - 1;
        while i <= j {
            let tri = &self.tris[self.tri_indices[i] as usize];
            let c = match axis {
                0 => tri.cx,
                1 => tri.cy,
                _ => tri.cz,
            };
            if c < split_pos {
                i += 1;
            } else {
                self.tri_indices.swap(i, j);
                if j == 0 {
                    break;
                }
                j -= 1;
            }
        }

        let mut left_count = i - first;
        if left_count == 0 || left_count == count {
            left_count = count / 2;
        }

        let left_idx = self.nodes.len();
        self.nodes.push(BvhNode {
            min_x: 0.0,
            min_y: 0.0,
            min_z: 0.0,
            max_x: 0.0,
            max_y: 0.0,
            max_z: 0.0,
            left_or_first: first as u32,
            count: left_count as u32,
        });
        let right_idx = self.nodes.len();
        self.nodes.push(BvhNode {
            min_x: 0.0,
            min_y: 0.0,
            min_z: 0.0,
            max_x: 0.0,
            max_y: 0.0,
            max_z: 0.0,
            left_or_first: (first + left_count) as u32,
            count: (count - left_count) as u32,
        });

        self.nodes[node_idx].left_or_first = left_idx as u32;
        self.nodes[node_idx].count = 0;

        self.update_bounds(left_idx);
        self.update_bounds(right_idx);
        self.subdivide(left_idx, depth + 1);
        self.subdivide(right_idx, depth + 1);
    }
}

impl FlatBvh {
    fn build(positions: &[f32], normals: &[f32], indices: &[u32], store_norms: bool) -> Self {
        let tri_count = indices.len() / 3;
        let mut tris = Vec::with_capacity(tri_count);
        let mut tri_indices = Vec::with_capacity(tri_count);

        for t in 0..tri_count {
            let i0 = indices[t * 3] as usize * 3;
            let i1 = indices[t * 3 + 1] as usize * 3;
            let i2 = indices[t * 3 + 2] as usize * 3;
            if i0 + 2 >= positions.len()
                || i1 + 2 >= positions.len()
                || i2 + 2 >= positions.len()
            {
                continue;
            }
            let ax = positions[i0];
            let ay = positions[i0 + 1];
            let az = positions[i0 + 2];
            let bx = positions[i1];
            let by = positions[i1 + 1];
            let bz = positions[i1 + 2];
            let cx = positions[i2];
            let cy = positions[i2 + 1];
            let cz = positions[i2 + 2];

            let (nax, nay, naz, nbx, nby, nbz, ncx, ncy, ncz) = if store_norms {
                if i0 + 2 < normals.len() && i1 + 2 < normals.len() && i2 + 2 < normals.len() {
                    (
                        normals[i0],
                        normals[i0 + 1],
                        normals[i0 + 2],
                        normals[i1],
                        normals[i1 + 1],
                        normals[i1 + 2],
                        normals[i2],
                        normals[i2 + 1],
                        normals[i2 + 2],
                    )
                } else {
                    let e1x = bx - ax;
                    let e1y = by - ay;
                    let e1z = bz - az;
                    let e2x = cx - ax;
                    let e2y = cy - ay;
                    let e2z = cz - az;
                    let (fnx, fny, fnz) = normalize3(
                        e1y * e2z - e1z * e2y,
                        e1z * e2x - e1x * e2z,
                        e1x * e2y - e1y * e2x,
                    );
                    (fnx, fny, fnz, fnx, fny, fnz, fnx, fny, fnz)
                }
            } else {
                (0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0)
            };

            let idx = tris.len() as u32;
            tris.push(TriData {
                ax,
                ay,
                az,
                e1x: bx - ax,
                e1y: by - ay,
                e1z: bz - az,
                e2x: cx - ax,
                e2y: cy - ay,
                e2z: cz - az,
                nax,
                nay,
                naz,
                nbx,
                nby,
                nbz,
                ncx,
                ncy,
                ncz,
                min_x: ax.min(bx).min(cx),
                min_y: ay.min(by).min(cy),
                min_z: az.min(bz).min(cz),
                max_x: ax.max(bx).max(cx),
                max_y: ay.max(by).max(cy),
                max_z: az.max(bz).max(cz),
                cx: (ax + bx + cx) * (1.0 / 3.0),
                cy: (ay + by + cy) * (1.0 / 3.0),
                cz: (az + bz + cz) * (1.0 / 3.0),
            });
            tri_indices.push(idx);
        }

        let mut tmp = BuildBvhTemp {
            tris,
            tri_indices,
            nodes: Vec::new(),
        };

        if !tmp.tri_indices.is_empty() {
            let n = tmp.tri_indices.len();
            tmp.nodes.reserve(n * 2);
            tmp.nodes.push(BvhNode {
                min_x: 0.0,
                min_y: 0.0,
                min_z: 0.0,
                max_x: 0.0,
                max_y: 0.0,
                max_z: 0.0,
                left_or_first: 0,
                count: n as u32,
            });
            tmp.update_bounds(0);
            tmp.subdivide(0, 0);
        }

        // Reorder triangles directly into contiguous leaf order for zero-indirection cache-hot traversal
        let ordered_len = tmp.tri_indices.len();
        let mut geom = Vec::with_capacity(ordered_len);
        let mut norms = if store_norms {
            Vec::with_capacity(ordered_len)
        } else {
            Vec::new()
        };

        for &ti in &tmp.tri_indices {
            let tr = &tmp.tris[ti as usize];
            geom.push(TriGeom {
                ax: tr.ax,
                ay: tr.ay,
                az: tr.az,
                e1x: tr.e1x,
                e1y: tr.e1y,
                e1z: tr.e1z,
                e2x: tr.e2x,
                e2y: tr.e2y,
                e2z: tr.e2z,
            });
            if store_norms {
                norms.push(TriNorms {
                    nax: tr.nax,
                    nay: tr.nay,
                    naz: tr.naz,
                    nbx: tr.nbx,
                    nby: tr.nby,
                    nbz: tr.nbz,
                    ncx: tr.ncx,
                    ncy: tr.ncy,
                    ncz: tr.ncz,
                });
            }
        }

        FlatBvh {
            geom,
            norms,
            nodes: tmp.nodes,
        }
    }

    /// Nearest-child-first BVH distance query (`f32::INFINITY` on miss). Zero normal interpolation.
    #[inline]
    #[allow(clippy::too_many_arguments)]
    fn intersect_closest_t(
        &self,
        ox: f32,
        oy: f32,
        oz: f32,
        dx: f32,
        dy: f32,
        dz: f32,
        t_min: f32,
        t_max: f32,
    ) -> f32 {
        let nodes = self.nodes.as_slice();
        if nodes.is_empty() {
            return f32::INFINITY;
        }
        let geom = self.geom.as_slice();
        let inv_dx = if dx.abs() > 1e-12 { 1.0 / dx } else { 1e12 };
        let inv_dy = if dy.abs() > 1e-12 { 1.0 / dy } else { 1e12 };
        let inv_dz = if dz.abs() > 1e-12 { 1.0 / dz } else { 1e12 };

        let root = unsafe { nodes.get_unchecked(0) };
        if ray_aabb_dist(ox, oy, oz, inv_dx, inv_dy, inv_dz, root, t_min, t_max) == f32::INFINITY {
            return f32::INFINITY;
        }

        let mut stack_idx = [0usize; 64];
        let mut stack_t = [0.0f32; 64];
        let mut sp = 1usize;
        stack_idx[0] = 0;
        stack_t[0] = t_min;

        let mut best_t = t_max;
        let mut hit = false;

        while sp > 0 {
            sp -= 1;
            if unsafe { *stack_t.get_unchecked(sp) } > best_t {
                continue;
            }
            let n = unsafe { nodes.get_unchecked(*stack_idx.get_unchecked(sp)) };
            if n.count > 0 {
                let first = n.left_or_first as usize;
                let end = first + n.count as usize;
                for idx in first..end {
                    let tr = unsafe { geom.get_unchecked(idx) };
                    let t = ray_tri_t(ox, oy, oz, dx, dy, dz, tr, t_min, best_t);
                    if t < best_t {
                        best_t = t;
                        hit = true;
                    }
                }
            } else {
                let left = n.left_or_first as usize;
                let right = left + 1;
                let nl = unsafe { nodes.get_unchecked(left) };
                let nr = unsafe { nodes.get_unchecked(right) };
                let tl = ray_aabb_dist(ox, oy, oz, inv_dx, inv_dy, inv_dz, nl, t_min, best_t);
                let tr_d = ray_aabb_dist(ox, oy, oz, inv_dx, inv_dy, inv_dz, nr, t_min, best_t);
                if tl < tr_d {
                    if tr_d < f32::INFINITY && sp < 64 {
                        stack_idx[sp] = right;
                        stack_t[sp] = tr_d;
                        sp += 1;
                    }
                    if tl < f32::INFINITY && sp < 64 {
                        stack_idx[sp] = left;
                        stack_t[sp] = tl;
                        sp += 1;
                    }
                } else {
                    if tl < f32::INFINITY && sp < 64 {
                        stack_idx[sp] = left;
                        stack_t[sp] = tl;
                        sp += 1;
                    }
                    if tr_d < f32::INFINITY && sp < 64 {
                        stack_idx[sp] = right;
                        stack_t[sp] = tr_d;
                        sp += 1;
                    }
                }
            }
        }

        if hit {
            best_t
        } else {
            f32::INFINITY
        }
    }

    /// Returns closest hit `(t, nx, ny, nz)` along ray `(ox, oy, oz) + t * (dx, dy, dz)` in `[t_min, t_max]`.
    #[inline]
    #[allow(clippy::too_many_arguments)]
    fn intersect_closest(
        &self,
        ox: f32,
        oy: f32,
        oz: f32,
        dx: f32,
        dy: f32,
        dz: f32,
        t_min: f32,
        t_max: f32,
    ) -> Option<(f32, f32, f32, f32)> {
        let nodes = self.nodes.as_slice();
        if nodes.is_empty() {
            return None;
        }
        let geom = self.geom.as_slice();
        let inv_dx = if dx.abs() > 1e-12 { 1.0 / dx } else { 1e12 };
        let inv_dy = if dy.abs() > 1e-12 { 1.0 / dy } else { 1e12 };
        let inv_dz = if dz.abs() > 1e-12 { 1.0 / dz } else { 1e12 };

        let root = unsafe { nodes.get_unchecked(0) };
        if ray_aabb_dist(ox, oy, oz, inv_dx, inv_dy, inv_dz, root, t_min, t_max) == f32::INFINITY {
            return None;
        }

        let mut stack_idx = [0usize; 64];
        let mut stack_t = [0.0f32; 64];
        let mut sp = 1usize;
        stack_idx[0] = 0;
        stack_t[0] = t_min;

        let mut best_t = t_max;
        let mut hit = false;
        let mut best_tri = 0usize;
        let mut best_u = 0.0f32;
        let mut best_v = 0.0f32;

        while sp > 0 {
            sp -= 1;
            if unsafe { *stack_t.get_unchecked(sp) } > best_t {
                continue;
            }
            let n = unsafe { nodes.get_unchecked(*stack_idx.get_unchecked(sp)) };
            if n.count > 0 {
                let first = n.left_or_first as usize;
                let end = first + n.count as usize;
                for idx in first..end {
                    let tr = unsafe { geom.get_unchecked(idx) };
                    if let Some((t, u, v)) = ray_tri(ox, oy, oz, dx, dy, dz, tr, t_min, best_t) {
                        best_t = t;
                        best_tri = idx;
                        best_u = u;
                        best_v = v;
                        hit = true;
                    }
                }
            } else {
                let left = n.left_or_first as usize;
                let right = left + 1;
                let nl = unsafe { nodes.get_unchecked(left) };
                let nr = unsafe { nodes.get_unchecked(right) };
                let tl = ray_aabb_dist(ox, oy, oz, inv_dx, inv_dy, inv_dz, nl, t_min, best_t);
                let tr_d = ray_aabb_dist(ox, oy, oz, inv_dx, inv_dy, inv_dz, nr, t_min, best_t);
                if tl < tr_d {
                    if tr_d < f32::INFINITY && sp < 64 {
                        stack_idx[sp] = right;
                        stack_t[sp] = tr_d;
                        sp += 1;
                    }
                    if tl < f32::INFINITY && sp < 64 {
                        stack_idx[sp] = left;
                        stack_t[sp] = tl;
                        sp += 1;
                    }
                } else {
                    if tl < f32::INFINITY && sp < 64 {
                        stack_idx[sp] = left;
                        stack_t[sp] = tl;
                        sp += 1;
                    }
                    if tr_d < f32::INFINITY && sp < 64 {
                        stack_idx[sp] = right;
                        stack_t[sp] = tr_d;
                        sp += 1;
                    }
                }
            }
        }

        if !hit {
            return None;
        }

        let tr = unsafe { self.norms.get_unchecked(best_tri) };
        let w = 1.0 - best_u - best_v;
        let (nx, ny, nz) = normalize3(
            w * tr.nax + best_u * tr.nbx + best_v * tr.ncx,
            w * tr.nay + best_u * tr.nby + best_v * tr.ncy,
            w * tr.naz + best_u * tr.nbz + best_v * tr.ncz,
        );
        Some((best_t, nx, ny, nz))
    }
}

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
#[allow(clippy::too_many_arguments)]
fn ray_aabb_dist(
    ox: f32,
    oy: f32,
    oz: f32,
    inv_dx: f32,
    inv_dy: f32,
    inv_dz: f32,
    n: &BvhNode,
    t_min: f32,
    t_max: f32,
) -> f32 {
    let tx1 = (n.min_x - ox) * inv_dx;
    let tx2 = (n.max_x - ox) * inv_dx;
    let mut tmin = tx1.min(tx2).max(t_min);
    let mut tmax = tx1.max(tx2).min(t_max);
    let ty1 = (n.min_y - oy) * inv_dy;
    let ty2 = (n.max_y - oy) * inv_dy;
    tmin = tmin.max(ty1.min(ty2));
    tmax = tmax.min(ty1.max(ty2));
    let tz1 = (n.min_z - oz) * inv_dz;
    let tz2 = (n.max_z - oz) * inv_dz;
    tmin = tmin.max(tz1.min(tz2));
    tmax = tmax.min(tz1.max(tz2));
    if tmax >= tmin {
        tmin
    } else {
        f32::INFINITY
    }
}

#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn ray_tri_t(
    ox: f32,
    oy: f32,
    oz: f32,
    dx: f32,
    dy: f32,
    dz: f32,
    tr: &TriGeom,
    t_min: f32,
    t_max: f32,
) -> f32 {
    let px = dy * tr.e2z - dz * tr.e2y;
    let py = dz * tr.e2x - dx * tr.e2z;
    let pz = dx * tr.e2y - dy * tr.e2x;
    let det = tr.e1x * px + tr.e1y * py + tr.e1z * pz;
    if det.abs() < 1e-8 {
        return f32::INFINITY;
    }
    let inv_det = 1.0 / det;
    let sx = ox - tr.ax;
    let sy = oy - tr.ay;
    let sz = oz - tr.az;
    let u = inv_det * (sx * px + sy * py + sz * pz);
    if u < -1e-5 || u > 1.0 + 1e-5 {
        return f32::INFINITY;
    }
    let qx = sy * tr.e1z - sz * tr.e1y;
    let qy = sz * tr.e1x - sx * tr.e1z;
    let qz = sx * tr.e1y - sy * tr.e1x;
    let v = inv_det * (dx * qx + dy * qy + dz * qz);
    if v < -1e-5 || u + v > 1.0 + 1e-5 {
        return f32::INFINITY;
    }
    let t = inv_det * (tr.e2x * qx + tr.e2y * qy + tr.e2z * qz);
    if t >= t_min && t <= t_max {
        t
    } else {
        f32::INFINITY
    }
}

#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn ray_tri(
    ox: f32,
    oy: f32,
    oz: f32,
    dx: f32,
    dy: f32,
    dz: f32,
    tr: &TriGeom,
    t_min: f32,
    t_max: f32,
) -> Option<(f32, f32, f32)> {
    let px = dy * tr.e2z - dz * tr.e2y;
    let py = dz * tr.e2x - dx * tr.e2z;
    let pz = dx * tr.e2y - dy * tr.e2x;
    let det = tr.e1x * px + tr.e1y * py + tr.e1z * pz;
    if det.abs() < 1e-8 {
        return None;
    }
    let inv_det = 1.0 / det;
    let sx = ox - tr.ax;
    let sy = oy - tr.ay;
    let sz = oz - tr.az;
    let u = inv_det * (sx * px + sy * py + sz * pz);
    if !(-1e-5..=1.0 + 1e-5).contains(&u) {
        return None;
    }
    let qx = sy * tr.e1z - sz * tr.e1y;
    let qy = sz * tr.e1x - sx * tr.e1z;
    let qz = sx * tr.e1y - sy * tr.e1x;
    let v = inv_det * (dx * qx + dy * qy + dz * qz);
    if v < -1e-5 || u + v > 1.0 + 1e-5 {
        return None;
    }
    let t = inv_det * (tr.e2x * qx + tr.e2y * qy + tr.e2z * qz);
    if t >= t_min && t <= t_max {
        Some((t, u.clamp(0.0, 1.0), v.clamp(0.0, 1.0)))
    } else {
        None
    }
}

#[inline(always)]
fn build_orthonormal_basis(nx: f32, ny: f32, nz: f32) -> (f32, f32, f32, f32, f32, f32) {
    let (ux, uy, uz) = if ny.abs() < 0.99 {
        (0.0f32, 1.0f32, 0.0f32)
    } else {
        (1.0f32, 0.0f32, 0.0f32)
    };
    let (tx, ty, tz) = normalize3(uy * nz - uz * ny, uz * nx - ux * nz, ux * ny - uy * nx);
    let bx = ny * tz - nz * ty;
    let by = nz * tx - nx * tz;
    let bz = nx * ty - ny * tx;
    (tx, ty, tz, bx, by, bz)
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

/// Multi-pass 8-neighbor UV seam gutter dilation over RGBA `u8` buffer.
fn dilate_rgba(buf: &mut [u8], mask: &[u8], width: usize, height: usize, passes: usize) {
    if passes == 0 || width == 0 || height == 0 {
        return;
    }
    let total = width * height;
    let mut cur_mask = mask.to_vec();
    let mut next_mask = cur_mask.clone();
    let mut scratch = buf.to_vec();

    for _ in 0..passes {
        let mut changed = false;
        scratch.copy_from_slice(buf);
        next_mask.copy_from_slice(&cur_mask);

        for y in 0..height {
            let y0 = y.saturating_sub(1);
            let y1 = (y + 1).min(height - 1);
            for x in 0..width {
                let p = y * width + x;
                if cur_mask[p] != 0 {
                    continue;
                }
                let x0 = x.saturating_sub(1);
                let x1 = (x + 1).min(width - 1);

                let mut sr = 0u32;
                let mut sg = 0u32;
                let mut sb = 0u32;
                let mut sa = 0u32;
                let mut cnt = 0u32;

                for ny in y0..=y1 {
                    let row = ny * width;
                    for nx in x0..=x1 {
                        let np = row + nx;
                        if cur_mask[np] != 0 {
                            let o = np * 4;
                            sr += buf[o] as u32;
                            sg += buf[o + 1] as u32;
                            sb += buf[o + 2] as u32;
                            sa += buf[o + 3] as u32;
                            cnt += 1;
                        }
                    }
                }

                if cnt > 0 {
                    let o = p * 4;
                    scratch[o] = (sr / cnt) as u8;
                    scratch[o + 1] = (sg / cnt) as u8;
                    scratch[o + 2] = (sb / cnt) as u8;
                    scratch[o + 3] = (sa / cnt) as u8;
                    next_mask[p] = 1;
                    changed = true;
                }
            }
        }

        buf.copy_from_slice(&scratch);
        cur_mask.copy_from_slice(&next_mask);
        if !changed || total == 0 {
            break;
        }
    }
}

#[inline(always)]
fn float_to_u8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

/// Computes orthogonalized tangent `(tx, ty, tz)` and bitangent `(bx, by, bz)` for a triangle.
#[allow(clippy::too_many_arguments)]
fn compute_tri_tangent(
    e1x: f32,
    e1y: f32,
    e1z: f32,
    e2x: f32,
    e2y: f32,
    e2z: f32,
    du1: f32,
    dv1: f32,
    du2: f32,
    dv2: f32,
    nx: f32,
    ny: f32,
    nz: f32,
) -> (f32, f32, f32, f32, f32, f32) {
    let det = du1 * dv2 - du2 * dv1;
    if det.abs() < 1e-8 {
        return build_orthonormal_basis(nx, ny, nz);
    }
    let inv = 1.0 / det;
    let rtx = inv * (dv2 * e1x - dv1 * e2x);
    let rty = inv * (dv2 * e1y - dv1 * e2y);
    let rtz = inv * (dv2 * e1z - dv1 * e2z);
    let rbx = inv * (-du2 * e1x + du1 * e2x);
    let rby = inv * (-du2 * e1y + du1 * e2y);
    let rbz = inv * (-du2 * e1z + du1 * e2z);

    // Gram-Schmidt orthogonalize T against interpolated N
    let ndt = nx * rtx + ny * rty + nz * rtz;
    let (tx, ty, tz) = normalize3(rtx - nx * ndt, rty - ny * ndt, rtz - nz * ndt);
    let cx = ny * tz - nz * ty;
    let cy = nz * tx - nx * tz;
    let cz = nx * ty - ny * tx;
    let handed = if cx * rbx + cy * rby + cz * rbz < 0.0 {
        -1.0f32
    } else {
        1.0f32
    };
    (tx, ty, tz, cx * handed, cy * handed, cz * handed)
}

/// Bakes raytraced Ambient Occlusion, Tangent-Space Bent Normals, and SSS Thickness into UV RGBA maps.
///
/// Returns number of covered UV texels before dilation (0 on invalid input).
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn bake_mesh_ao_bent_thickness(
    pos_ptr: *const f32,
    norm_ptr: *const f32,
    uv_ptr: *const f32,
    vert_count: usize,
    idx_ptr: *const u32,
    idx_count: usize,
    width: usize,
    height: usize,
    samples: u32,
    max_distance: f32,
    bias: f32,
    dilation_px: u32,
    bake_thickness: u32,
    out_ao_ptr: *mut u8,
    out_bent_ptr: *mut u8,
    out_thick_ptr: *mut u8,
) -> usize {
    if pos_ptr.is_null()
        || norm_ptr.is_null()
        || uv_ptr.is_null()
        || idx_ptr.is_null()
        || out_ao_ptr.is_null()
        || vert_count == 0
        || idx_count < 3
        || width == 0
        || height == 0
    {
        return 0;
    }

    let positions = unsafe { slice::from_raw_parts(pos_ptr, vert_count * 3) };
    let normals = unsafe { slice::from_raw_parts(norm_ptr, vert_count * 3) };
    let uvs = unsafe { slice::from_raw_parts(uv_ptr, vert_count * 2) };
    let indices = unsafe { slice::from_raw_parts(idx_ptr, idx_count) };

    let total_px = width * height;
    let out_ao = unsafe { slice::from_raw_parts_mut(out_ao_ptr, total_px * 4) };
    let mut out_bent = if !out_bent_ptr.is_null() {
        Some(unsafe { slice::from_raw_parts_mut(out_bent_ptr, total_px * 4) })
    } else {
        None
    };
    let mut out_thick = if bake_thickness != 0 && !out_thick_ptr.is_null() {
        Some(unsafe { slice::from_raw_parts_mut(out_thick_ptr, total_px * 4) })
    } else {
        None
    };

    // Initialize neutral defaults
    for p in 0..total_px {
        let o = p * 4;
        out_ao[o] = 255;
        out_ao[o + 1] = 255;
        out_ao[o + 2] = 255;
        out_ao[o + 3] = 255;
        if let Some(ref mut b) = out_bent {
            b[o] = 128;
            b[o + 1] = 128;
            b[o + 2] = 255;
            b[o + 3] = 255;
        }
        if let Some(ref mut th) = out_thick {
            th[o] = 255;
            th[o + 1] = 255;
            th[o + 2] = 255;
            th[o + 3] = 255;
        }
    }

    let bvh = FlatBvh::build(positions, normals, indices, false);
    if bvh.nodes.is_empty() {
        return 0;
    }

    let samp = samples.clamp(4, 128) as usize;
    let inv_samp = 1.0 / (samp as f32);
    let max_dist = max_distance.max(1e-3);
    let inv_max_dist = 1.0 / max_dist;
    let ray_bias = bias.max(1e-5);
    let wf = width as f32;
    let hf = height as f32;

    // Precompute cosine-weighted hemisphere & inward thickness golden-spiral tables ONCE (eliminates ~2.4M cos/sin calls!)
    let mut ao_rays = [(0.0f32, 0.0f32, 0.0f32); 128];
    for s in 0..samp {
        let frac = (s as f32 + 0.5) * inv_samp;
        let r = frac.sqrt();
        let phi = (s as f32) * GOLDEN_ANGLE;
        ao_rays[s] = (r * phi.cos(), r * phi.sin(), (1.0 - frac).max(0.0).sqrt());
    }

    let t_samp = (samp / 2).max(4);
    let inv_t_samp = 1.0 / (t_samp as f32);
    let mut thick_rays = [(0.0f32, 0.0f32, 0.0f32); 64];
    for s in 0..t_samp {
        let frac = (s as f32 + 0.5) * inv_t_samp;
        let r = frac.sqrt() * 0.8;
        let phi = (s as f32) * GOLDEN_ANGLE;
        thick_rays[s] = (r * phi.cos(), r * phi.sin(), (1.0 - r * r).max(0.0).sqrt());
    }

    let mut mask = vec![0u8; total_px];
    let mut covered = 0usize;
    let tri_count = idx_count / 3;

    for t in 0..tri_count {
        let i0 = indices[t * 3] as usize;
        let i1 = indices[t * 3 + 1] as usize;
        let i2 = indices[t * 3 + 2] as usize;
        if i0 >= vert_count || i1 >= vert_count || i2 >= vert_count {
            continue;
        }

        let u0 = uvs[i0 * 2] * wf;
        let v0 = uvs[i0 * 2 + 1] * hf;
        let u1 = uvs[i1 * 2] * wf;
        let v1 = uvs[i1 * 2 + 1] * hf;
        let u2 = uvs[i2 * 2] * wf;
        let v2 = uvs[i2 * 2 + 1] * hf;

        let area = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
        if area.abs() < 1e-6 {
            continue;
        }
        let inv_area = 1.0 / area;

        let min_x = u0.min(u1).min(u2).floor().max(0.0) as usize;
        let max_x = u0.max(u1).max(u2).ceil().min(wf - 1.0).max(0.0) as usize;
        let min_y = v0.min(v1).min(v2).floor().max(0.0) as usize;
        let max_y = v0.max(v1).max(v2).ceil().min(hf - 1.0).max(0.0) as usize;

        let p0x = positions[i0 * 3];
        let p0y = positions[i0 * 3 + 1];
        let p0z = positions[i0 * 3 + 2];
        let p1x = positions[i1 * 3];
        let p1y = positions[i1 * 3 + 1];
        let p1z = positions[i1 * 3 + 2];
        let p2x = positions[i2 * 3];
        let p2y = positions[i2 * 3 + 1];
        let p2z = positions[i2 * 3 + 2];

        let n0x = normals[i0 * 3];
        let n0y = normals[i0 * 3 + 1];
        let n0z = normals[i0 * 3 + 2];
        let n1x = normals[i1 * 3];
        let n1y = normals[i1 * 3 + 1];
        let n1z = normals[i1 * 3 + 2];
        let n2x = normals[i2 * 3];
        let n2y = normals[i2 * 3 + 1];
        let n2z = normals[i2 * 3 + 2];

        let e1x = p1x - p0x;
        let e1y = p1y - p0y;
        let e1z = p1z - p0z;
        let e2x = p2x - p0x;
        let e2y = p2y - p0y;
        let e2z = p2z - p0z;
        let du1 = uvs[i1 * 2] - uvs[i0 * 2];
        let dv1 = uvs[i1 * 2 + 1] - uvs[i0 * 2 + 1];
        let du2 = uvs[i2 * 2] - uvs[i0 * 2];
        let dv2 = uvs[i2 * 2 + 1] - uvs[i0 * 2 + 1];

        for py in min_y..=max_y {
            let cy = py as f32 + 0.5;
            for px in min_x..=max_x {
                let p_idx = py * width + px;
                if mask[p_idx] != 0 {
                    continue;
                }
                let cx = px as f32 + 0.5;
                let w0 = ((u1 - cx) * (v2 - cy) - (u2 - cx) * (v1 - cy)) * inv_area;
                let w1 = ((u2 - cx) * (v0 - cy) - (u0 - cx) * (v2 - cy)) * inv_area;
                let w2 = 1.0 - w0 - w1;
                if w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4 {
                    continue;
                }

                mask[p_idx] = 1;
                covered += 1;

                let wx = w0 * p0x + w1 * p1x + w2 * p2x;
                let wy = w0 * p0y + w1 * p1y + w2 * p2y;
                let wz = w0 * p0z + w1 * p1z + w2 * p2z;
                let (nx, ny, nz) = normalize3(
                    w0 * n0x + w1 * n1x + w2 * n2x,
                    w0 * n0y + w1 * n1y + w2 * n2y,
                    w0 * n0z + w1 * n1z + w2 * n2z,
                );

                let (tx, ty, tz, bx, by, bz) = compute_tri_tangent(
                    e1x, e1y, e1z, e2x, e2y, e2z, du1, dv1, du2, dv2, nx, ny, nz,
                );

                let ox = wx + nx * ray_bias;
                let oy = wy + ny * ray_bias;
                let oz = wz + nz * ray_bias;

                let phase = hash_u32((px as u32).wrapping_mul(73856093) ^ (py as u32).wrapping_mul(19349663)) * TAU;
                let cp = phase.cos();
                let sp = phase.sin();
                // Pre-rotate tangent frame (T, B) by random texel phase once -> 2 trig ops per texel instead of 2*samp!
                let rtx = tx * cp + bx * sp;
                let rty = ty * cp + by * sp;
                let rtz = tz * cp + bz * sp;
                let rbx = -tx * sp + bx * cp;
                let rby = -ty * sp + by * cp;
                let rbz = -tz * sp + bz * cp;

                let mut occ_sum = 0.0f32;
                let mut bent_x = 0.0f32;
                let mut bent_y = 0.0f32;
                let mut bent_z = 0.0f32;

                for s in 0..samp {
                    let (ux, uy, uz) = unsafe { *ao_rays.get_unchecked(s) };
                    let dx = rtx * ux + rbx * uy + nx * uz;
                    let dy = rty * ux + rby * uy + ny * uz;
                    let dz = rtz * ux + rbz * uy + nz * uz;

                    let hit_t = bvh.intersect_closest_t(ox, oy, oz, dx, dy, dz, ray_bias * 0.25, max_dist);
                    if hit_t < f32::INFINITY {
                        let norm_d = (hit_t * inv_max_dist).clamp(0.0, 1.0);
                        occ_sum += 1.0 - norm_d * norm_d;
                    } else {
                        bent_x += ux * cp - uy * sp;
                        bent_y += ux * sp + uy * cp;
                        bent_z += uz;
                    }
                }

                let ao_val = (1.0 - occ_sum * inv_samp).clamp(0.0, 1.0);
                let ao_byte = float_to_u8(ao_val);
                let o = p_idx * 4;
                out_ao[o] = ao_byte;
                out_ao[o + 1] = ao_byte;
                out_ao[o + 2] = ao_byte;
                out_ao[o + 3] = 255;

                if let Some(ref mut b) = out_bent {
                    let b_len = (bent_x * bent_x + bent_y * bent_y + bent_z * bent_z).sqrt();
                    let (bnx, bny, bnz) = if b_len > 1e-5 {
                        (bent_x / b_len, bent_y / b_len, bent_z / b_len)
                    } else {
                        (0.0, 0.0, 1.0)
                    };
                    b[o] = float_to_u8(bnx * 0.5 + 0.5);
                    b[o + 1] = float_to_u8(bny * 0.5 + 0.5);
                    b[o + 2] = float_to_u8(bnz * 0.5 + 0.5);
                    b[o + 3] = 255;
                }

                if let Some(ref mut th) = out_thick {
                    let iox = wx - nx * ray_bias;
                    let ioy = wy - ny * ray_bias;
                    let ioz = wz - nz * ray_bias;
                    let mut dist_sum = 0.0f32;

                    for s in 0..t_samp {
                        let (ux, uy, uz) = unsafe { *thick_rays.get_unchecked(s) };
                        let dx = rtx * ux + rbx * uy - nx * uz;
                        let dy = rty * ux + rby * uy - ny * uz;
                        let dz = rtz * ux + rbz * uy - nz * uz;

                        let hit_t = bvh.intersect_closest_t(
                            iox,
                            ioy,
                            ioz,
                            dx,
                            dy,
                            dz,
                            ray_bias * 0.25,
                            max_dist,
                        );
                        if hit_t < f32::INFINITY {
                            dist_sum += (hit_t * inv_max_dist).clamp(0.0, 1.0);
                        } else {
                            dist_sum += 1.0;
                        }
                    }

                    let thick_byte = float_to_u8(dist_sum * inv_t_samp);
                    th[o] = thick_byte;
                    th[o + 1] = thick_byte;
                    th[o + 2] = thick_byte;
                    th[o + 3] = 255;
                }
            }
        }
    }

    let dilate = dilation_px.min(32) as usize;
    if dilate > 0 && covered > 0 {
        dilate_rgba(out_ao, &mask, width, height, dilate);
        if let Some(ref mut b) = out_bent {
            dilate_rgba(b, &mask, width, height, dilate);
        }
        if let Some(ref mut th) = out_thick {
            dilate_rgba(th, &mask, width, height, dilate);
        }
    }

    covered
}

/// Bakes high-poly geometry detail onto a low-poly UV-mapped mesh as a tangent-space Normal Map.
///
/// Returns number of texels that hit the high-poly mesh.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn bake_high_to_low_normal(
    low_pos_ptr: *const f32,
    low_norm_ptr: *const f32,
    low_uv_ptr: *const f32,
    low_vert_count: usize,
    low_idx_ptr: *const u32,
    low_idx_count: usize,
    hi_pos_ptr: *const f32,
    hi_norm_ptr: *const f32,
    hi_vert_count: usize,
    hi_idx_ptr: *const u32,
    hi_idx_count: usize,
    width: usize,
    height: usize,
    cage_offset: f32,
    max_ray_distance: f32,
    dilation_px: u32,
    out_normal_ptr: *mut u8,
) -> usize {
    if low_pos_ptr.is_null()
        || low_norm_ptr.is_null()
        || low_uv_ptr.is_null()
        || low_idx_ptr.is_null()
        || hi_pos_ptr.is_null()
        || hi_norm_ptr.is_null()
        || hi_idx_ptr.is_null()
        || out_normal_ptr.is_null()
        || low_vert_count == 0
        || hi_vert_count == 0
        || low_idx_count < 3
        || hi_idx_count < 3
        || width == 0
        || height == 0
    {
        return 0;
    }

    let low_pos = unsafe { slice::from_raw_parts(low_pos_ptr, low_vert_count * 3) };
    let low_norm = unsafe { slice::from_raw_parts(low_norm_ptr, low_vert_count * 3) };
    let low_uv = unsafe { slice::from_raw_parts(low_uv_ptr, low_vert_count * 2) };
    let low_idx = unsafe { slice::from_raw_parts(low_idx_ptr, low_idx_count) };

    let hi_pos = unsafe { slice::from_raw_parts(hi_pos_ptr, hi_vert_count * 3) };
    let hi_norm = unsafe { slice::from_raw_parts(hi_norm_ptr, hi_vert_count * 3) };
    let hi_idx = unsafe { slice::from_raw_parts(hi_idx_ptr, hi_idx_count) };

    let total_px = width * height;
    let out_norm = unsafe { slice::from_raw_parts_mut(out_normal_ptr, total_px * 4) };

    for p in 0..total_px {
        let o = p * 4;
        out_norm[o] = 128;
        out_norm[o + 1] = 128;
        out_norm[o + 2] = 255;
        out_norm[o + 3] = 255;
    }

    let hi_bvh = FlatBvh::build(hi_pos, hi_norm, hi_idx, true);
    if hi_bvh.nodes.is_empty() {
        return 0;
    }

    let cage = cage_offset.max(1e-4);
    let max_d = max_ray_distance.max(cage * 2.0);
    let wf = width as f32;
    let hf = height as f32;
    let mut mask = vec![0u8; total_px];
    let mut hits = 0usize;
    let tri_count = low_idx_count / 3;

    for t in 0..tri_count {
        let i0 = low_idx[t * 3] as usize;
        let i1 = low_idx[t * 3 + 1] as usize;
        let i2 = low_idx[t * 3 + 2] as usize;
        if i0 >= low_vert_count || i1 >= low_vert_count || i2 >= low_vert_count {
            continue;
        }

        let u0 = low_uv[i0 * 2] * wf;
        let v0 = low_uv[i0 * 2 + 1] * hf;
        let u1 = low_uv[i1 * 2] * wf;
        let v1 = low_uv[i1 * 2 + 1] * hf;
        let u2 = low_uv[i2 * 2] * wf;
        let v2 = low_uv[i2 * 2 + 1] * hf;

        let area = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
        if area.abs() < 1e-6 {
            continue;
        }
        let inv_area = 1.0 / area;

        let min_x = u0.min(u1).min(u2).floor().max(0.0) as usize;
        let max_x = u0.max(u1).max(u2).ceil().min(wf - 1.0).max(0.0) as usize;
        let min_y = v0.min(v1).min(v2).floor().max(0.0) as usize;
        let max_y = v0.max(v1).max(v2).ceil().min(hf - 1.0).max(0.0) as usize;

        let p0x = low_pos[i0 * 3];
        let p0y = low_pos[i0 * 3 + 1];
        let p0z = low_pos[i0 * 3 + 2];
        let p1x = low_pos[i1 * 3];
        let p1y = low_pos[i1 * 3 + 1];
        let p1z = low_pos[i1 * 3 + 2];
        let p2x = low_pos[i2 * 3];
        let p2y = low_pos[i2 * 3 + 1];
        let p2z = low_pos[i2 * 3 + 2];

        let n0x = low_norm[i0 * 3];
        let n0y = low_norm[i0 * 3 + 1];
        let n0z = low_norm[i0 * 3 + 2];
        let n1x = low_norm[i1 * 3];
        let n1y = low_norm[i1 * 3 + 1];
        let n1z = low_norm[i1 * 3 + 2];
        let n2x = low_norm[i2 * 3];
        let n2y = low_norm[i2 * 3 + 1];
        let n2z = low_norm[i2 * 3 + 2];

        let e1x = p1x - p0x;
        let e1y = p1y - p0y;
        let e1z = p1z - p0z;
        let e2x = p2x - p0x;
        let e2y = p2y - p0y;
        let e2z = p2z - p0z;
        let du1 = low_uv[i1 * 2] - low_uv[i0 * 2];
        let dv1 = low_uv[i1 * 2 + 1] - low_uv[i0 * 2 + 1];
        let du2 = low_uv[i2 * 2] - low_uv[i0 * 2];
        let dv2 = low_uv[i2 * 2 + 1] - low_uv[i0 * 2 + 1];

        for py in min_y..=max_y {
            let cy = py as f32 + 0.5;
            for px in min_x..=max_x {
                let p_idx = py * width + px;
                if mask[p_idx] != 0 {
                    continue;
                }
                let cx = px as f32 + 0.5;
                let w0 = ((u1 - cx) * (v2 - cy) - (u2 - cx) * (v1 - cy)) * inv_area;
                let w1 = ((u2 - cx) * (v0 - cy) - (u0 - cx) * (v2 - cy)) * inv_area;
                let w2 = 1.0 - w0 - w1;
                if w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4 {
                    continue;
                }

                mask[p_idx] = 1;

                let wx = w0 * p0x + w1 * p1x + w2 * p2x;
                let wy = w0 * p0y + w1 * p1y + w2 * p2y;
                let wz = w0 * p0z + w1 * p1z + w2 * p2z;
                let (nx, ny, nz) = normalize3(
                    w0 * n0x + w1 * n1x + w2 * n2x,
                    w0 * n0y + w1 * n1y + w2 * n2y,
                    w0 * n0z + w1 * n1z + w2 * n2z,
                );

                let (tx, ty, tz, bx, by, bz) = compute_tri_tangent(
                    e1x, e1y, e1z, e2x, e2y, e2z, du1, dv1, du2, dv2, nx, ny, nz,
                );

                // Cast inward from cage-extruded low-poly surface; fallback outward from inside
                let hit_res = hi_bvh
                    .intersect_closest(
                        wx + nx * cage,
                        wy + ny * cage,
                        wz + nz * cage,
                        -nx,
                        -ny,
                        -nz,
                        1e-6,
                        max_d,
                    )
                    .or_else(|| {
                        hi_bvh.intersect_closest(
                            wx - nx * (cage * 0.25),
                            wy - ny * (cage * 0.25),
                            wz - nz * (cage * 0.25),
                            nx,
                            ny,
                            nz,
                            1e-6,
                            max_d,
                        )
                    });

                if let Some((_, hnx, hny, hnz)) = hit_res {
                    hits += 1;
                    let tnx = hnx * tx + hny * ty + hnz * tz;
                    let tny = hnx * bx + hny * by + hnz * bz;
                    let tnz = (hnx * nx + hny * ny + hnz * nz).max(0.05);
                    let (fnx, fny, fnz) = normalize3(tnx, tny, tnz);
                    let o = p_idx * 4;
                    out_norm[o] = float_to_u8(fnx * 0.5 + 0.5);
                    out_norm[o + 1] = float_to_u8(fny * 0.5 + 0.5);
                    out_norm[o + 2] = float_to_u8(fnz * 0.5 + 0.5);
                    out_norm[o + 3] = 255;
                }
            }
        }
    }

    let dilate = dilation_px.min(32) as usize;
    if dilate > 0 && hits > 0 {
        dilate_rgba(out_norm, &mask, width, height, dilate);
    }

    hits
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
