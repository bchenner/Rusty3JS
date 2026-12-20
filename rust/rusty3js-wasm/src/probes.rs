//! Multi-bounce 3D Spherical Harmonics Irradiance Probe Baker (DDGI / EEVEE Next style).
//!
//! Zero-dependency Rust kernel targeting `wasm32-unknown-unknown` with a flat C ABI over
//! WASM linear memory. Builds a compact 32-byte-node AABB BVH over world-space triangles,
//! traces deterministic Fibonacci sphere rays with Möller-Trumbore intersection + direct
//! light shadow rays, performs 1-to-N diffuse bounce passes via probe-grid feedback, and
//! projects incoming radiance into pre-convolved L2 Spherical Harmonics (Ramamoorthi &
//! Hanrahan 2001: A0 = PI, A1 = 2*PI/3, A2 = PI/4) alongside per-probe backface validity.

use std::f32::consts::PI;
use std::slice;

const GOLDEN_ANGLE: f32 = 2.399963229728653; // PI * (3 - sqrt(5))
const INV_PI: f32 = 1.0 / PI;
const SH_STRIDE: usize = 28; // 9 RGB coefficients (27 floats) + 1 validity float
const BVH_LEAF_MAX: usize = 4;
const BVH_MAX_DEPTH: usize = 48;
const AABB_PAD: f32 = 1e-5;
const RAY_EPS: f32 = 1e-3;
const MAX_CACHED_RAYS: usize = 262_144;

#[inline(always)]
fn v3_add(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

#[inline(always)]
fn v3_sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[inline(always)]
fn v3_mul_s(a: [f32; 3], s: f32) -> [f32; 3] {
    [a[0] * s, a[1] * s, a[2] * s]
}

#[inline(always)]
fn v3_dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline(always)]
fn v3_cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline(always)]
fn v3_min(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0].min(b[0]), a[1].min(b[1]), a[2].min(b[2])]
}

#[inline(always)]
fn v3_max(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0].max(b[0]), a[1].max(b[1]), a[2].max(b[2])]
}

#[inline(always)]
fn safe_inv(d: f32) -> f32 {
    if d.abs() > 1e-12 {
        1.0 / d
    } else if d >= 0.0 {
        1e20
    } else {
        -1e20
    }
}

struct Triangle {
    v0: [f32; 3],
    e1: [f32; 3],
    e2: [f32; 3],
    normal: [f32; 3],
    albedo: [f32; 3],
    emissive: [f32; 3],
    centroid: [f32; 3],
    bmin: [f32; 3],
    bmax: [f32; 3],
}

#[derive(Clone, Copy)]
struct BvhNode {
    bmin: [f32; 3],
    left_first: u32,
    bmax: [f32; 3],
    count: u32,
}

struct Bvh {
    tris: Vec<Triangle>,
    indices: Vec<u32>,
    nodes: Vec<BvhNode>,
}

impl Bvh {
    fn build(
        pos: &[f32],
        colors: Option<&[f32]>,
        emissives: Option<&[f32]>,
        tri_count: usize,
    ) -> Self {
        let mut tris = Vec::with_capacity(tri_count);

        for i in 0..tri_count {
            let p = i * 9;
            let v0 = [pos[p], pos[p + 1], pos[p + 2]];
            let v1 = [pos[p + 3], pos[p + 4], pos[p + 5]];
            let v2 = [pos[p + 6], pos[p + 7], pos[p + 8]];

            let e1 = v3_sub(v1, v0);
            let e2 = v3_sub(v2, v0);
            let cr = v3_cross(e1, e2);
            let len_sq = v3_dot(cr, cr);
            if !len_sq.is_finite() || len_sq < 1e-14 {
                continue;
            }
            let inv_len = 1.0 / len_sq.sqrt();
            let normal = v3_mul_s(cr, inv_len);

            let c_off = i * 3;
            let albedo = if let Some(c) = colors {
                [
                    c[c_off].clamp(0.0, 0.98),
                    c[c_off + 1].clamp(0.0, 0.98),
                    c[c_off + 2].clamp(0.0, 0.98),
                ]
            } else {
                [0.8, 0.8, 0.8]
            };

            let emissive = if let Some(e) = emissives {
                [
                    e[c_off].max(0.0),
                    e[c_off + 1].max(0.0),
                    e[c_off + 2].max(0.0),
                ]
            } else {
                [0.0, 0.0, 0.0]
            };

            let centroid = [
                (v0[0] + v1[0] + v2[0]) * (1.0 / 3.0),
                (v0[1] + v1[1] + v2[1]) * (1.0 / 3.0),
                (v0[2] + v1[2] + v2[2]) * (1.0 / 3.0),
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

            tris.push(Triangle {
                v0,
                e1,
                e2,
                normal,
                albedo,
                emissive,
                centroid,
                bmin,
                bmax,
            });
        }

        let valid_count = tris.len();
        let indices: Vec<u32> = (0..valid_count as u32).collect();
        let nodes = Vec::with_capacity(valid_count.saturating_mul(2).max(1));

        let mut bvh = Bvh {
            tris,
            indices,
            nodes,
        };

        if valid_count > 0 {
            bvh.nodes.push(BvhNode {
                bmin: [0.0; 3],
                left_first: 0,
                bmax: [0.0; 3],
                count: valid_count as u32,
            });
            bvh.update_bounds(0);
            bvh.subdivide(0, 0);
        }

        bvh
    }

    fn update_bounds(&mut self, node_idx: usize) {
        let first = self.nodes[node_idx].left_first as usize;
        let count = self.nodes[node_idx].count as usize;
        let mut bmin = [f32::INFINITY; 3];
        let mut bmax = [f32::NEG_INFINITY; 3];

        for i in first..(first + count) {
            let tri = &self.tris[self.indices[i] as usize];
            bmin = v3_min(bmin, tri.bmin);
            bmax = v3_max(bmax, tri.bmax);
        }

        self.nodes[node_idx].bmin = bmin;
        self.nodes[node_idx].bmax = bmax;
    }

    fn subdivide(&mut self, node_idx: usize, depth: usize) {
        let first = self.nodes[node_idx].left_first as usize;
        let count = self.nodes[node_idx].count as usize;

        if count <= BVH_LEAF_MAX || depth >= BVH_MAX_DEPTH {
            return;
        }

        // Compute centroid bounds for split-axis selection
        let mut cmin = [f32::INFINITY; 3];
        let mut cmax = [f32::NEG_INFINITY; 3];
        for i in first..(first + count) {
            let c = self.tris[self.indices[i] as usize].centroid;
            cmin = v3_min(cmin, c);
            cmax = v3_max(cmax, c);
        }

        let ext = v3_sub(cmax, cmin);
        let mut axis = 0usize;
        if ext[1] > ext[axis] {
            axis = 1;
        }
        if ext[2] > ext[axis] {
            axis = 2;
        }

        let mut mid = first + count / 2;

        if ext[axis] > 1e-6 {
            let split_pos = 0.5 * (cmin[axis] + cmax[axis]);
            let mut i = first;
            let mut j = first + count;
            while i < j {
                let c = self.tris[self.indices[i] as usize].centroid[axis];
                if c < split_pos {
                    i += 1;
                } else {
                    j -= 1;
                    self.indices.swap(i, j);
                }
            }
            if i > first && i < first + count {
                mid = i;
            } else {
                // Skewed geometry fallback: exact median partition along longest axis
                let tris = &self.tris;
                let slice = &mut self.indices[first..(first + count)];
                let local_mid = count / 2;
                slice.select_nth_unstable_by(local_mid, |&a, &b| {
                    tris[a as usize].centroid[axis]
                        .total_cmp(&tris[b as usize].centroid[axis])
                });
                mid = first + local_mid;
            }
        } else if count <= BVH_LEAF_MAX * 2 {
            return;
        }

        let left_count = mid - first;
        let right_count = first + count - mid;
        if left_count == 0 || right_count == 0 {
            return;
        }

        let left_idx = self.nodes.len();
        let right_idx = left_idx + 1;

        self.nodes.push(BvhNode {
            bmin: [0.0; 3],
            left_first: first as u32,
            bmax: [0.0; 3],
            count: left_count as u32,
        });
        self.nodes.push(BvhNode {
            bmin: [0.0; 3],
            left_first: mid as u32,
            bmax: [0.0; 3],
            count: right_count as u32,
        });

        self.nodes[node_idx].left_first = left_idx as u32;
        self.nodes[node_idx].count = 0;

        self.update_bounds(left_idx);
        self.update_bounds(right_idx);

        self.subdivide(left_idx, depth + 1);
        self.subdivide(right_idx, depth + 1);
    }

    #[inline(always)]
    fn intersect_aabb(
        bmin: [f32; 3],
        bmax: [f32; 3],
        origin: [f32; 3],
        inv_dir: [f32; 3],
        t_min: f32,
        t_max: f32,
    ) -> f32 {
        let tx1 = (bmin[0] - origin[0]) * inv_dir[0];
        let tx2 = (bmax[0] - origin[0]) * inv_dir[0];
        let mut tmin = tx1.min(tx2).max(t_min);
        let mut tmax = tx1.max(tx2).min(t_max);

        let ty1 = (bmin[1] - origin[1]) * inv_dir[1];
        let ty2 = (bmax[1] - origin[1]) * inv_dir[1];
        tmin = tmin.max(ty1.min(ty2));
        tmax = tmax.min(ty1.max(ty2));

        let tz1 = (bmin[2] - origin[2]) * inv_dir[2];
        let tz2 = (bmax[2] - origin[2]) * inv_dir[2];
        tmin = tmin.max(tz1.min(tz2));
        tmax = tmax.min(tz1.max(tz2));

        if tmax >= tmin {
            tmin
        } else {
            f32::INFINITY
        }
    }

    #[inline(always)]
    fn intersect_tri(
        tri: &Triangle,
        origin: [f32; 3],
        dir: [f32; 3],
        t_min: f32,
        t_max: f32,
    ) -> Option<f32> {
        let h = v3_cross(dir, tri.e2);
        let det = v3_dot(tri.e1, h);
        if det.abs() < 1e-9 {
            return None;
        }
        let inv_det = 1.0 / det;
        let s = v3_sub(origin, tri.v0);
        let u = v3_dot(s, h) * inv_det;
        if u < -1e-6 || u > 1.0 + 1e-6 {
            return None;
        }
        let q = v3_cross(s, tri.e1);
        let v = v3_dot(dir, q) * inv_det;
        if v < -1e-6 || u + v > 1.0 + 1e-6 {
            return None;
        }
        let t = v3_dot(tri.e2, q) * inv_det;
        if t > t_min && t < t_max {
            Some(t)
        } else {
            None
        }
    }

    fn trace_closest(&self, origin: [f32; 3], dir: [f32; 3], t_min: f32, t_max: f32) -> Option<(usize, f32)> {
        if self.nodes.is_empty() {
            return None;
        }
        let inv_dir = [safe_inv(dir[0]), safe_inv(dir[1]), safe_inv(dir[2])];
        let mut best_t = t_max;
        let mut best_tri: usize = usize::MAX;

        if !Self::intersect_aabb(self.nodes[0].bmin, self.nodes[0].bmax, origin, inv_dir, t_min, best_t).is_finite() {
            return None;
        }

        let mut stack = [0usize; 64];
        let mut sp = 0usize;
        let mut node_idx = 0usize;

        loop {
            let node = self.nodes[node_idx];
            if node.count > 0 {
                let first = node.left_first as usize;
                let end = first + node.count as usize;
                for i in first..end {
                    let ti = self.indices[i] as usize;
                    if let Some(t) = Self::intersect_tri(&self.tris[ti], origin, dir, t_min, best_t) {
                        best_t = t;
                        best_tri = ti;
                    }
                }
                if sp == 0 {
                    break;
                }
                sp -= 1;
                node_idx = stack[sp];
            } else {
                let left_idx = node.left_first as usize;
                let right_idx = left_idx + 1;
                let dl = Self::intersect_aabb(
                    self.nodes[left_idx].bmin,
                    self.nodes[left_idx].bmax,
                    origin,
                    inv_dir,
                    t_min,
                    best_t,
                );
                let dr = Self::intersect_aabb(
                    self.nodes[right_idx].bmin,
                    self.nodes[right_idx].bmax,
                    origin,
                    inv_dir,
                    t_min,
                    best_t,
                );

                let (near_idx, near_d, far_idx, far_d) = if dl <= dr {
                    (left_idx, dl, right_idx, dr)
                } else {
                    (right_idx, dr, left_idx, dl)
                };

                if near_d.is_finite() {
                    if far_d.is_finite() && sp < 64 {
                        stack[sp] = far_idx;
                        sp += 1;
                    }
                    node_idx = near_idx;
                } else if sp > 0 {
                    sp -= 1;
                    node_idx = stack[sp];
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

    fn trace_any(&self, origin: [f32; 3], dir: [f32; 3], t_min: f32, t_max: f32) -> bool {
        if self.nodes.is_empty() {
            return false;
        }
        let inv_dir = [safe_inv(dir[0]), safe_inv(dir[1]), safe_inv(dir[2])];

        if !Self::intersect_aabb(self.nodes[0].bmin, self.nodes[0].bmax, origin, inv_dir, t_min, t_max).is_finite() {
            return false;
        }

        let mut stack = [0usize; 64];
        let mut sp = 0usize;
        let mut node_idx = 0usize;

        loop {
            let node = self.nodes[node_idx];
            if node.count > 0 {
                let first = node.left_first as usize;
                let end = first + node.count as usize;
                for i in first..end {
                    let ti = self.indices[i] as usize;
                    if Self::intersect_tri(&self.tris[ti], origin, dir, t_min, t_max).is_some() {
                        return true;
                    }
                }
                if sp == 0 {
                    break;
                }
                sp -= 1;
                node_idx = stack[sp];
            } else {
                let left_idx = node.left_first as usize;
                let right_idx = left_idx + 1;
                let dl = Self::intersect_aabb(
                    self.nodes[left_idx].bmin,
                    self.nodes[left_idx].bmax,
                    origin,
                    inv_dir,
                    t_min,
                    t_max,
                );
                let dr = Self::intersect_aabb(
                    self.nodes[right_idx].bmin,
                    self.nodes[right_idx].bmax,
                    origin,
                    inv_dir,
                    t_min,
                    t_max,
                );

                if dl.is_finite() {
                    if dr.is_finite() && sp < 64 {
                        stack[sp] = right_idx;
                        sp += 1;
                    }
                    node_idx = left_idx;
                } else if dr.is_finite() {
                    node_idx = right_idx;
                } else if sp > 0 {
                    sp -= 1;
                    node_idx = stack[sp];
                } else {
                    break;
                }
            }
        }

        false
    }
}

struct DirLight {
    dir: [f32; 3],
    color: [f32; 3],
}

struct PointLight {
    pos: [f32; 3],
    color: [f32; 3],
    decay_range: f32,
}

#[derive(Clone, Copy)]
struct CachedRayHit {
    tri_idx: i32, // -1 = sky miss, -2 = backface hit, >=0 = front-face triangle index
    hit_pos: [f32; 3],
    direct_rad: [f32; 3],
}

/// Evaluates direct Lambertian + emissive outgoing radiance at a hit surface point.
#[inline]
fn shade_direct(
    bvh: &Bvh,
    hit_pos: [f32; 3],
    normal: [f32; 3],
    albedo: [f32; 3],
    emissive: [f32; 3],
    dir_lights: &[DirLight],
    point_lights: &[PointLight],
) -> [f32; 3] {
    let shadow_origin = v3_add(hit_pos, v3_mul_s(normal, RAY_EPS));
    let mut irr = [0.0f32; 3];

    for dl in dir_lights {
        let ndl = v3_dot(normal, dl.dir);
        if ndl > 0.0 && !bvh.trace_any(shadow_origin, dl.dir, RAY_EPS, f32::INFINITY) {
            irr[0] += dl.color[0] * ndl;
            irr[1] += dl.color[1] * ndl;
            irr[2] += dl.color[2] * ndl;
        }
    }

    for pl in point_lights {
        let to_light = v3_sub(pl.pos, hit_pos);
        let dist_sq = v3_dot(to_light, to_light);
        if dist_sq < 1e-10 {
            continue;
        }
        let dist = dist_sq.sqrt();
        if pl.decay_range > 0.0 && dist >= pl.decay_range {
            continue;
        }
        let inv_dist = 1.0 / dist;
        let l_dir = v3_mul_s(to_light, inv_dist);
        let ndl = v3_dot(normal, l_dir);
        if ndl <= 0.0 {
            continue;
        }
        let max_t = dist - RAY_EPS * 2.0;
        if max_t > RAY_EPS && bvh.trace_any(shadow_origin, l_dir, RAY_EPS, max_t) {
            continue;
        }

        let mut atten = 1.0 / dist_sq.max(0.01);
        if pl.decay_range > 0.0 {
            let ratio = dist / pl.decay_range;
            let r2 = ratio * ratio;
            let w = (1.0 - r2 * r2).max(0.0);
            atten *= w * w;
        }
        let factor = atten * ndl;
        irr[0] += pl.color[0] * factor;
        irr[1] += pl.color[1] * factor;
        irr[2] += pl.color[2] * factor;
    }

    [
        emissive[0] + albedo[0] * INV_PI * irr[0],
        emissive[1] + albedo[1] * INV_PI * irr[1],
        emissive[2] + albedo[2] * INV_PI * irr[2],
    ]
}

/// Evaluates sky hemisphere gradient radiance for a missed ray direction.
#[inline(always)]
fn eval_sky(dir_y: f32, sky_top: [f32; 3], sky_bot: [f32; 3]) -> [f32; 3] {
    let t = (dir_y * 0.5 + 0.5).clamp(0.0, 1.0);
    [
        sky_bot[0] + (sky_top[0] - sky_bot[0]) * t,
        sky_bot[1] + (sky_top[1] - sky_bot[1]) * t,
        sky_bot[2] + (sky_top[2] - sky_bot[2]) * t,
    ]
}

/// Evaluates validity-weighted trilinear L2 Spherical Harmonics irradiance from a baked grid.
#[inline]
fn sample_sh_grid_l2(
    sh_grid: &[f32],
    pos: [f32; 3],
    normal: [f32; 3],
    bmin: [f32; 3],
    inv_span: [f32; 3],
    nx: usize,
    ny: usize,
    nz: usize,
) -> [f32; 3] {
    let u = (pos[0] - bmin[0]) * inv_span[0];
    let v = (pos[1] - bmin[1]) * inv_span[1];
    let w = (pos[2] - bmin[2]) * inv_span[2];

    let max_x = (nx - 1) as f32;
    let max_y = (ny - 1) as f32;
    let max_z = (nz - 1) as f32;

    let fx = (u * (nx as f32) - 0.5).clamp(0.0, max_x);
    let fy = (v * (ny as f32) - 0.5).clamp(0.0, max_y);
    let fz = (w * (nz as f32) - 0.5).clamp(0.0, max_z);

    let x0 = fx.floor() as usize;
    let y0 = fy.floor() as usize;
    let z0 = fz.floor() as usize;
    let x1 = (x0 + 1).min(nx - 1);
    let y1 = (y0 + 1).min(ny - 1);
    let z1 = (z0 + 1).min(nz - 1);

    let tx = fx - (x0 as f32);
    let ty = fy - (y0 as f32);
    let tz = fz - (z0 as f32);

    let xs = [x0, x1];
    let ys = [y0, y1];
    let zs = [z0, z1];
    let wx = [1.0 - tx, tx];
    let wy = [1.0 - ty, ty];
    let wz = [1.0 - tz, tz];

    let stride_y = nx;
    let stride_z = nx * ny;

    // Evaluate polynomial basis terms for pre-convolved irradiance SH
    let n_x = normal[0];
    let n_y = normal[1];
    let n_z = normal[2];
    let basis = [
        1.0f32,
        n_y,
        n_z,
        n_x,
        n_x * n_y,
        n_y * n_z,
        3.0 * n_z * n_z - 1.0,
        n_x * n_z,
        n_x * n_x - n_y * n_y,
    ];

    let mut irr_sum = [0.0f32; 3];
    let mut w_sum = 0.0f32;

    for kz in 0..2 {
        let z_off = zs[kz] * stride_z;
        for ky in 0..2 {
            let yz_off = z_off + ys[ky] * stride_y;
            let wyz = wy[ky] * wz[kz];
            for kx in 0..2 {
                let tri_w = wx[kx] * wyz;
                if tri_w <= 0.0 {
                    continue;
                }
                let p_off = (yz_off + xs[kx]) * SH_STRIDE;
                let validity = sh_grid[p_off + 27].max(1e-4);
                let weight = tri_w * validity;
                w_sum += weight;

                let mut pr = 0.0f32;
                let mut pg = 0.0f32;
                let mut pb = 0.0f32;
                for b in 0..9 {
                    let bv = basis[b];
                    let co = p_off + b * 3;
                    pr += sh_grid[co] * bv;
                    pg += sh_grid[co + 1] * bv;
                    pb += sh_grid[co + 2] * bv;
                }
                irr_sum[0] += pr.max(0.0) * weight;
                irr_sum[1] += pg.max(0.0) * weight;
                irr_sum[2] += pb.max(0.0) * weight;
            }
        }
    }

    if w_sum > 1e-8 {
        let inv_w = 1.0 / w_sum;
        [
            (irr_sum[0] * inv_w).max(0.0),
            (irr_sum[1] * inv_w).max(0.0),
            (irr_sum[2] * inv_w).max(0.0),
        ]
    } else {
        [0.0, 0.0, 0.0]
    }
}

/// Precomputes deterministic Fibonacci sphere unit directions and exact Ramamoorthi &
/// Hanrahan (2001) pre-convolved L2 irradiance SH quadrature weights (`A0 = PI`,
/// `A1 = 2*PI/3`, `A2 = PI/4`).
fn build_fibonacci_rays(rays_per_probe: usize) -> (Vec<[f32; 3]>, Vec<[f32; 9]>) {
    let mut dirs = Vec::with_capacity(rays_per_probe);
    let mut weights = Vec::with_capacity(rays_per_probe);
    let inv_n = 1.0 / (rays_per_probe as f32);

    let k0 = PI * inv_n;
    let k1 = 2.0 * PI * inv_n;
    let k2_off = (15.0 * PI * 0.25) * inv_n;
    let k2_z = (5.0 * PI * 0.0625) * inv_n;
    let k2_xy = (15.0 * PI * 0.0625) * inv_n;

    for i in 0..rays_per_probe {
        let y = 1.0 - (2.0 * (i as f32) + 1.0) * inv_n;
        let r = (1.0 - y * y).max(0.0).sqrt();
        let theta = GOLDEN_ANGLE * (i as f32);
        let x = theta.cos() * r;
        let z = theta.sin() * r;

        dirs.push([x, y, z]);
        weights.push([
            k0,
            k1 * y,
            k1 * z,
            k1 * x,
            k2_off * (x * y),
            k2_off * (y * z),
            k2_z * (3.0 * z * z - 1.0),
            k2_off * (x * z),
            k2_xy * (x * x - y * y),
        ]);
    }

    (dirs, weights)
}

#[inline(always)]
fn accumulate_sh(sh: &mut [f32; 27], w: &[f32; 9], rad: [f32; 3]) {
    let r = rad[0];
    let g = rad[1];
    let b = rad[2];
    for k in 0..9 {
        let wk = w[k];
        let o = k * 3;
        sh[o] += r * wk;
        sh[o + 1] += g * wk;
        sh[o + 2] += b * wk;
    }
}

/// CPU/WASM multi-bounce 3D Irradiance Probe Baker.
///
/// Writes `nx * ny * nz * 28` floats into `sh_out_ptr`: for each probe in `(ix + iy*nx + iz*nx*ny)`
/// order, 9 RGB pre-convolved L2 irradiance SH coefficients (`27` floats) followed by 1 validity
/// weight in `[0.0, 1.0]`.
///
/// Returns the number of probes baked, or `0` if inputs are invalid.
#[no_mangle]
pub extern "C" fn bake_irradiance_probes_sh(
    tri_pos_ptr: *const f32,
    tri_color_ptr: *const f32,
    tri_emissive_ptr: *const f32,
    tri_count: usize,
    dir_lights_ptr: *const f32,
    dir_count: usize,
    point_lights_ptr: *const f32,
    point_count: usize,
    sky_top_ptr: *const f32,
    sky_bot_ptr: *const f32,
    min_x: f32,
    min_y: f32,
    min_z: f32,
    max_x: f32,
    max_y: f32,
    max_z: f32,
    nx: usize,
    ny: usize,
    nz: usize,
    rays_per_probe: usize,
    bounces: u32,
    sh_out_ptr: *mut f32,
) -> usize {
    if sh_out_ptr.is_null() || nx == 0 || ny == 0 || nz == 0 || rays_per_probe == 0 {
        return 0;
    }
    if tri_count > 0 && tri_pos_ptr.is_null() {
        return 0;
    }

    let probe_count = match nx.checked_mul(ny).and_then(|v| v.checked_mul(nz)) {
        Some(c) if c > 0 => c,
        _ => return 0,
    };

    let sh_out = unsafe { slice::from_raw_parts_mut(sh_out_ptr, probe_count * SH_STRIDE) };
    sh_out.fill(0.0);

    // Build scene BVH
    let bvh = if tri_count > 0 {
        let pos = unsafe { slice::from_raw_parts(tri_pos_ptr, tri_count * 9) };
        let colors = if !tri_color_ptr.is_null() {
            Some(unsafe { slice::from_raw_parts(tri_color_ptr, tri_count * 3) })
        } else {
            None
        };
        let emissives = if !tri_emissive_ptr.is_null() {
            Some(unsafe { slice::from_raw_parts(tri_emissive_ptr, tri_count * 3) })
        } else {
            None
        };
        Bvh::build(pos, colors, emissives, tri_count)
    } else {
        Bvh {
            tris: Vec::new(),
            indices: Vec::new(),
            nodes: Vec::new(),
        }
    };

    // Unpack directional lights: [dx, dy, dz, r, g, b]
    let mut dir_lights = Vec::with_capacity(dir_count);
    if dir_count > 0 && !dir_lights_ptr.is_null() {
        let raw = unsafe { slice::from_raw_parts(dir_lights_ptr, dir_count * 6) };
        for i in 0..dir_count {
            let o = i * 6;
            let dx = raw[o];
            let dy = raw[o + 1];
            let dz = raw[o + 2];
            let len_sq = dx * dx + dy * dy + dz * dz;
            if len_sq > 1e-12 {
                let inv = 1.0 / len_sq.sqrt();
                dir_lights.push(DirLight {
                    dir: [dx * inv, dy * inv, dz * inv],
                    color: [raw[o + 3].max(0.0), raw[o + 4].max(0.0), raw[o + 5].max(0.0)],
                });
            }
        }
    }

    // Unpack point lights: [px, py, pz, r, g, b, decayRange]
    let mut point_lights = Vec::with_capacity(point_count);
    if point_count > 0 && !point_lights_ptr.is_null() {
        let raw = unsafe { slice::from_raw_parts(point_lights_ptr, point_count * 7) };
        for i in 0..point_count {
            let o = i * 7;
            point_lights.push(PointLight {
                pos: [raw[o], raw[o + 1], raw[o + 2]],
                color: [raw[o + 3].max(0.0), raw[o + 4].max(0.0), raw[o + 5].max(0.0)],
                decay_range: raw[o + 6].max(0.0),
            });
        }
    }

    let sky_top = if !sky_top_ptr.is_null() {
        let s = unsafe { slice::from_raw_parts(sky_top_ptr, 3) };
        [s[0].max(0.0), s[1].max(0.0), s[2].max(0.0)]
    } else {
        [0.0, 0.0, 0.0]
    };

    let sky_bot = if !sky_bot_ptr.is_null() {
        let s = unsafe { slice::from_raw_parts(sky_bot_ptr, 3) };
        [s[0].max(0.0), s[1].max(0.0), s[2].max(0.0)]
    } else {
        [0.0, 0.0, 0.0]
    };

    let span_x = (max_x - min_x).max(1e-4);
    let span_y = (max_y - min_y).max(1e-4);
    let span_z = (max_z - min_z).max(1e-4);
    let bmin = [min_x, min_y, min_z];
    let inv_span = [1.0 / span_x, 1.0 / span_y, 1.0 / span_z];

    let cell_x = span_x / (nx as f32);
    let cell_y = span_y / (ny as f32);
    let cell_z = span_z / (nz as f32);
    let bounce_bias = (cell_x.min(cell_y).min(cell_z) * 0.25).max(0.02);

    let (ray_dirs, sh_weights) = build_fibonacci_rays(rays_per_probe);
    let total_bounces = bounces.max(1);
    let total_rays = probe_count.saturating_mul(rays_per_probe);
    let use_cache = total_bounces > 1 && total_rays <= MAX_CACHED_RAYS;

    let mut hit_cache: Vec<CachedRayHit> = if use_cache {
        Vec::with_capacity(total_rays)
    } else {
        Vec::new()
    };

    // Pass 1: Direct illumination + sky hemisphere + backface validity classification
    let inv_rays = 1.0 / (rays_per_probe as f32);
    for iz in 0..nz {
        let pz = min_z + ((iz as f32) + 0.5) * cell_z;
        for iy in 0..ny {
            let py = min_y + ((iy as f32) + 0.5) * cell_y;
            for ix in 0..nx {
                let px = min_x + ((ix as f32) + 0.5) * cell_x;
                let probe_pos = [px, py, pz];
                let probe_idx = ix + iy * nx + iz * nx * ny;

                let mut sh_accum = [0.0f32; 27];
                let mut backface_hits: usize = 0;

                for r in 0..rays_per_probe {
                    let dir = ray_dirs[r];
                    let (rad, cached_tri, cached_pos) =
                        if let Some((ti, t)) = bvh.trace_closest(probe_pos, dir, RAY_EPS, f32::INFINITY) {
                            let tri = &bvh.tris[ti];
                            if v3_dot(dir, tri.normal) > 0.0 {
                                backface_hits += 1;
                                ([0.0, 0.0, 0.0], -2i32, [0.0; 3])
                            } else {
                                let hp = v3_add(probe_pos, v3_mul_s(dir, t));
                                let direct = shade_direct(
                                    &bvh,
                                    hp,
                                    tri.normal,
                                    tri.albedo,
                                    tri.emissive,
                                    &dir_lights,
                                    &point_lights,
                                );
                                (direct, ti as i32, hp)
                            }
                        } else {
                            (eval_sky(dir[1], sky_top, sky_bot), -1i32, [0.0; 3])
                        };

                    accumulate_sh(&mut sh_accum, &sh_weights[r], rad);

                    if use_cache {
                        hit_cache.push(CachedRayHit {
                            tri_idx: cached_tri,
                            hit_pos: cached_pos,
                            direct_rad: rad,
                        });
                    }
                }

                let backface_ratio = (backface_hits as f32) * inv_rays;
                let validity = if backface_ratio <= 0.15 {
                    1.0
                } else if backface_ratio >= 0.50 {
                    0.0
                } else {
                    1.0 - (backface_ratio - 0.15) / 0.35
                };

                let out_off = probe_idx * SH_STRIDE;
                sh_out[out_off..(out_off + 27)].copy_from_slice(&sh_accum);
                sh_out[out_off + 27] = validity;
            }
        }
    }

    // Passes 2..=total_bounces: Diffuse multi-bounce feedback via previous probe-grid SH
    if total_bounces > 1 && !bvh.tris.is_empty() {
        let mut sh_prev = vec![0.0f32; probe_count * SH_STRIDE];

        for _bounce in 1..total_bounces {
            sh_prev.copy_from_slice(sh_out);

            for iz in 0..nz {
                let pz = min_z + ((iz as f32) + 0.5) * cell_z;
                for iy in 0..ny {
                    let py = min_y + ((iy as f32) + 0.5) * cell_y;
                    for ix in 0..nx {
                        let px = min_x + ((ix as f32) + 0.5) * cell_x;
                        let probe_pos = [px, py, pz];
                        let probe_idx = ix + iy * nx + iz * nx * ny;
                        let ray_base = probe_idx * rays_per_probe;

                        let mut sh_accum = [0.0f32; 27];

                        if use_cache {
                            for r in 0..rays_per_probe {
                                let hit = hit_cache[ray_base + r];
                                let rad = if hit.tri_idx >= 0 {
                                    let tri = &bvh.tris[hit.tri_idx as usize];
                                    let sample_pos = v3_add(hit.hit_pos, v3_mul_s(tri.normal, bounce_bias));
                                    let indirect_irr = sample_sh_grid_l2(
                                        &sh_prev,
                                        sample_pos,
                                        tri.normal,
                                        bmin,
                                        inv_span,
                                        nx,
                                        ny,
                                        nz,
                                    );
                                    [
                                        hit.direct_rad[0] + tri.albedo[0] * INV_PI * indirect_irr[0],
                                        hit.direct_rad[1] + tri.albedo[1] * INV_PI * indirect_irr[1],
                                        hit.direct_rad[2] + tri.albedo[2] * INV_PI * indirect_irr[2],
                                    ]
                                } else {
                                    hit.direct_rad
                                };
                                accumulate_sh(&mut sh_accum, &sh_weights[r], rad);
                            }
                        } else {
                            for r in 0..rays_per_probe {
                                let dir = ray_dirs[r];
                                let rad = if let Some((ti, t)) =
                                    bvh.trace_closest(probe_pos, dir, RAY_EPS, f32::INFINITY)
                                {
                                    let tri = &bvh.tris[ti];
                                    if v3_dot(dir, tri.normal) > 0.0 {
                                        [0.0, 0.0, 0.0]
                                    } else {
                                        let hp = v3_add(probe_pos, v3_mul_s(dir, t));
                                        let direct = shade_direct(
                                            &bvh,
                                            hp,
                                            tri.normal,
                                            tri.albedo,
                                            tri.emissive,
                                            &dir_lights,
                                            &point_lights,
                                        );
                                        let sample_pos = v3_add(hp, v3_mul_s(tri.normal, bounce_bias));
                                        let indirect_irr = sample_sh_grid_l2(
                                            &sh_prev,
                                            sample_pos,
                                            tri.normal,
                                            bmin,
                                            inv_span,
                                            nx,
                                            ny,
                                            nz,
                                        );
                                        [
                                            direct[0] + tri.albedo[0] * INV_PI * indirect_irr[0],
                                            direct[1] + tri.albedo[1] * INV_PI * indirect_irr[1],
                                            direct[2] + tri.albedo[2] * INV_PI * indirect_irr[2],
                                        ]
                                    }
                                } else {
                                    eval_sky(dir[1], sky_top, sky_bot)
                                };
                                accumulate_sh(&mut sh_accum, &sh_weights[r], rad);
                            }
                        }

                        let out_off = probe_idx * SH_STRIDE;
                        sh_out[out_off..(out_off + 27)].copy_from_slice(&sh_accum);
                    }
                }
            }
        }
    }

    probe_count
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_quad(
        pos: &mut Vec<f32>,
        col: &mut Vec<f32>,
        emi: &mut Vec<f32>,
        v0: [f32; 3],
        v1: [f32; 3],
        v2: [f32; 3],
        v3: [f32; 3],
        albedo: [f32; 3],
        emissive: [f32; 3],
    ) {
        for &(a, b, c) in &[(v0, v1, v2), (v0, v2, v3)] {
            pos.extend_from_slice(&a);
            pos.extend_from_slice(&b);
            pos.extend_from_slice(&c);
            col.extend_from_slice(&albedo);
            emi.extend_from_slice(&emissive);
        }
    }

    #[test]
    fn test_cornell_box_color_bleeding_and_directionality() {
        let mut pos = Vec::new();
        let mut col = Vec::new();
        let mut emi = Vec::new();

        // Cornell Box: x in [-2, 2], y in [0, 4], z in [-2, 2]
        // Floor (y = 0, normal +Y)
        push_quad(
            &mut pos, &mut col, &mut emi,
            [-2.0, 0.0, 2.0], [2.0, 0.0, 2.0], [2.0, 0.0, -2.0], [-2.0, 0.0, -2.0],
            [0.8, 0.8, 0.8], [0.0, 0.0, 0.0],
        );
        // Ceiling (y = 4, normal -Y)
        push_quad(
            &mut pos, &mut col, &mut emi,
            [-2.0, 4.0, -2.0], [2.0, 4.0, -2.0], [2.0, 4.0, 2.0], [-2.0, 4.0, 2.0],
            [0.8, 0.8, 0.8], [0.0, 0.0, 0.0],
        );
        // Back wall (z = -2, normal +Z)
        push_quad(
            &mut pos, &mut col, &mut emi,
            [-2.0, 0.0, -2.0], [2.0, 0.0, -2.0], [2.0, 4.0, -2.0], [-2.0, 4.0, -2.0],
            [0.8, 0.8, 0.8], [0.0, 0.0, 0.0],
        );
        // Left wall RED (x = -2, normal +X)
        push_quad(
            &mut pos, &mut col, &mut emi,
            [-2.0, 0.0, 2.0], [-2.0, 0.0, -2.0], [-2.0, 4.0, -2.0], [-2.0, 4.0, 2.0],
            [0.88, 0.08, 0.06], [0.0, 0.0, 0.0],
        );
        // Right wall GREEN (x = +2, normal -X)
        push_quad(
            &mut pos, &mut col, &mut emi,
            [2.0, 0.0, -2.0], [2.0, 0.0, 2.0], [2.0, 4.0, 2.0], [2.0, 4.0, -2.0],
            [0.08, 0.85, 0.10], [0.0, 0.0, 0.0],
        );

        let tri_count = pos.len() / 9;
        let pt_lights = [0.0f32, 3.6, 0.0, 35.0, 33.0, 30.0, 0.0];
        let sky = [0.0f32; 3];
        let mut out = vec![0.0f32; 4 * 4 * 4 * SH_STRIDE];

        let baked = bake_irradiance_probes_sh(
            pos.as_ptr(),
            col.as_ptr(),
            emi.as_ptr(),
            tri_count,
            std::ptr::null(),
            0,
            pt_lights.as_ptr(),
            1,
            sky.as_ptr(),
            sky.as_ptr(),
            -2.0, 0.0, -2.0,
            2.0, 4.0, 2.0,
            4, 4, 4,
            64,
            2,
            out.as_mut_ptr(),
        );
        assert_eq!(baked, 64);

        let inv_span = [0.25, 0.25, 0.25];
        let bmin = [-2.0, 0.0, -2.0];

        // Near red wall, normal facing red wall (-X)
        let near_red = sample_sh_grid_l2(&out, [-1.5, 2.0, 0.0], [-1.0, 0.0, 0.0], bmin, inv_span, 4, 4, 4);
        assert!(near_red[0] > near_red[1] * 1.5, "Expected red bounce near red wall: {:?}", near_red);

        // Near green wall, normal facing green wall (+X)
        let near_green = sample_sh_grid_l2(&out, [1.5, 2.0, 0.0], [1.0, 0.0, 0.0], bmin, inv_span, 4, 4, 4);
        assert!(near_green[1] > near_green[0] * 1.5, "Expected green bounce near green wall: {:?}", near_green);

        // Directional contrast at center-left: facing red wall (-X) vs away (+X)
        let facing_red = sample_sh_grid_l2(&out, [-1.0, 2.0, 0.0], [-1.0, 0.0, 0.0], bmin, inv_span, 4, 4, 4);
        let away_red = sample_sh_grid_l2(&out, [-1.0, 2.0, 0.0], [1.0, 0.0, 0.0], bmin, inv_span, 4, 4, 4);
        assert!(facing_red[0] > away_red[0] * 1.3, "Expected directional red bounce: {:?} vs {:?}", facing_red, away_red);
    }

    #[test]
    fn test_constant_sky_exact_pi_irradiance() {
        let sky = [1.0f32, 0.5, 0.25];
        let mut out = vec![0.0f32; SH_STRIDE];
        let baked = bake_irradiance_probes_sh(
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            std::ptr::null(),
            0,
            std::ptr::null(),
            0,
            sky.as_ptr(),
            sky.as_ptr(),
            -1.0, -1.0, -1.0,
            1.0, 1.0, 1.0,
            1, 1, 1,
            64,
            1,
            out.as_mut_ptr(),
        );
        assert_eq!(baked, 1);
        assert!((out[0] - PI).abs() < 1e-4, "C0.r should equal PI: {}", out[0]);
        assert!((out[1] - 0.5 * PI).abs() < 1e-4, "C0.g should equal 0.5*PI: {}", out[1]);
        assert!((out[2] - 0.25 * PI).abs() < 1e-4, "C0.b should equal 0.25*PI: {}", out[2]);
        assert!((out[27] - 1.0).abs() < 1e-6, "Validity should be 1.0");
    }
}
