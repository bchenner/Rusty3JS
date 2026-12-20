//! Deterministic XPBD (Extended Position Based Dynamics, Müller & Macklin 2020)
//! physics kernels for Rusty3JS: cloth, hair/strands, soft bodies, and 3D rigid-body
//! impulse + positional collision solving.
//!
//! Pure zero-dependency `std` Rust targeting `wasm32-unknown-unknown` with a flat
//! C ABI over WASM linear memory.

use std::slice;

const CONSTRAINT_ITERATIONS: usize = 2;
const RESTITUTION_VEL_THRESHOLD: f32 = 0.25;
const POSITIONAL_SLOP: f32 = 1e-5;
const RIGID_LINEAR_DAMPING: f32 = 0.005;
const RIGID_ANGULAR_DAMPING: f32 = 0.04;

/// Applies XPBD static + kinetic Coulomb surface friction to tangential displacement
/// `pos - prev_pos` relative to surface normal `(nx, ny, nz)` and normal penetration depth.
#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn apply_surface_friction(
    px: &mut f32,
    py: &mut f32,
    pz: &mut f32,
    prev_x: f32,
    prev_y: f32,
    prev_z: f32,
    nx: f32,
    ny: f32,
    nz: f32,
    penetration: f32,
    friction: f32,
) {
    if friction <= 0.0 || penetration <= 0.0 {
        return;
    }
    let dx = *px - prev_x;
    let dy = *py - prev_y;
    let dz = *pz - prev_z;
    let dn = dx * nx + dy * ny + dz * nz;
    let tx = dx - dn * nx;
    let ty = dy - dn * ny;
    let tz = dz - dn * nz;
    let t_len = (tx * tx + ty * ty + tz * tz).sqrt();
    if t_len > 1e-8 {
        let max_f = friction * penetration;
        let scale = if t_len <= max_f { 1.0 } else { max_f / t_len };
        *px -= tx * scale;
        *py -= ty * scale;
        *pz -= tz * scale;
    }
}

/// Deterministic XPBD cloth / strand / soft-body substepping kernel (Müller & Macklin 2020).
///
/// Particle buffers (`particle_count = n`):
/// - `pos_ptr`: `f32[n * 3]` current world positions (updated in-place)
/// - `prev_pos_ptr`: `f32[n * 3]` scratch previous substep positions (updated in-place)
/// - `vel_ptr`: `f32[n * 3]` linear velocities (updated in-place)
/// - `inv_mass_ptr`: `f32[n]` inverse masses (`0.0` = pinned / kinematic particle)
///
/// Distance constraints (`dist_count = m`):
/// - `dist_idx_ptr`: `u32[m * 2]` particle index pairs `[i1, i2]`
/// - `dist_rest_ptr`: `f32[m]` rest lengths
/// - `dist_compliance_ptr`: `f32[m]` per-constraint XPBD compliance (`alpha = c / dt_sub^2`)
///
/// Bending constraints (`bend_count = b`):
/// - `bend_idx_ptr`: `u32[b * 2]` isometric / cross-edge particle index pairs
/// - `bend_rest_ptr`: `f32[b]` rest lengths
/// - `bend_compliance`: uniform XPBD bending compliance
///
/// Colliders:
/// - `sphere_ptr`: `f32[sphere_count * 4]` packed `[cx, cy, cz, r]`
/// - `capsule_ptr`: `f32[capsule_count * 7]` packed `[ax, ay, az, bx, by, bz, r]`
/// - `box_ptr`: `f32[box_count * 6]` packed `[minX, minY, minZ, maxX, maxY, maxZ]`
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn xpbd_step_cloth(
    pos_ptr: *mut f32,
    prev_pos_ptr: *mut f32,
    vel_ptr: *mut f32,
    inv_mass_ptr: *const f32,
    particle_count: usize,
    dist_idx_ptr: *const u32,
    dist_rest_ptr: *const f32,
    dist_compliance_ptr: *const f32,
    dist_count: usize,
    bend_idx_ptr: *const u32,
    bend_rest_ptr: *const f32,
    bend_count: usize,
    bend_compliance: f32,
    sphere_ptr: *const f32,
    sphere_count: usize,
    capsule_ptr: *const f32,
    capsule_count: usize,
    box_ptr: *const f32,
    box_count: usize,
    ground_y: f32,
    has_ground: u32,
    gx: f32,
    gy: f32,
    gz: f32,
    wind_x: f32,
    wind_y: f32,
    wind_z: f32,
    wind_turb: f32,
    sim_time: f32,
    drag: f32,
    friction: f32,
    dt: f32,
    substeps: u32,
) {
    if pos_ptr.is_null()
        || prev_pos_ptr.is_null()
        || vel_ptr.is_null()
        || inv_mass_ptr.is_null()
        || particle_count == 0
        || substeps == 0
        || !dt.is_finite()
        || dt <= 0.0
    {
        return;
    }

    let pos = unsafe { slice::from_raw_parts_mut(pos_ptr, particle_count * 3) };
    let prev_pos = unsafe { slice::from_raw_parts_mut(prev_pos_ptr, particle_count * 3) };
    let vel = unsafe { slice::from_raw_parts_mut(vel_ptr, particle_count * 3) };
    let inv_mass = unsafe { slice::from_raw_parts(inv_mass_ptr, particle_count) };

    let has_dist = dist_count > 0
        && !dist_idx_ptr.is_null()
        && !dist_rest_ptr.is_null()
        && !dist_compliance_ptr.is_null();
    let dist_idx = if has_dist {
        unsafe { slice::from_raw_parts(dist_idx_ptr, dist_count * 2) }
    } else {
        &[]
    };
    let dist_rest = if has_dist {
        unsafe { slice::from_raw_parts(dist_rest_ptr, dist_count) }
    } else {
        &[]
    };
    let dist_comp = if has_dist {
        unsafe { slice::from_raw_parts(dist_compliance_ptr, dist_count) }
    } else {
        &[]
    };

    let has_bend = bend_count > 0 && !bend_idx_ptr.is_null() && !bend_rest_ptr.is_null();
    let bend_idx = if has_bend {
        unsafe { slice::from_raw_parts(bend_idx_ptr, bend_count * 2) }
    } else {
        &[]
    };
    let bend_rest = if has_bend {
        unsafe { slice::from_raw_parts(bend_rest_ptr, bend_count) }
    } else {
        &[]
    };

    let spheres = if sphere_count > 0 && !sphere_ptr.is_null() {
        unsafe { slice::from_raw_parts(sphere_ptr, sphere_count * 4) }
    } else {
        &[]
    };
    let capsules = if capsule_count > 0 && !capsule_ptr.is_null() {
        unsafe { slice::from_raw_parts(capsule_ptr, capsule_count * 7) }
    } else {
        &[]
    };
    let boxes = if box_count > 0 && !box_ptr.is_null() {
        unsafe { slice::from_raw_parts(box_ptr, box_count * 6) }
    } else {
        &[]
    };

    let dt_sub = dt / (substeps as f32);
    if dt_sub <= 1e-8 {
        return;
    }
    let inv_dt_sub = 1.0 / dt_sub;
    let inv_dt_sub_sq = inv_dt_sub * inv_dt_sub;
    let drag_clamped = drag.max(0.0);
    let drag_factor = 1.0 / (1.0 + drag_clamped * dt_sub);
    let mu = friction.clamp(0.0, 2.0);
    let alpha_bend = bend_compliance.max(0.0) * inv_dt_sub_sq;
    let turb = wind_turb.max(0.0);

    let active_dist = if has_dist { dist_count } else { 0 };
    let active_bend = if has_bend { bend_count } else { 0 };
    let mut lambda_dist = vec![0.0f32; active_dist];
    let mut lambda_bend = vec![0.0f32; active_bend];

    for step in 0..substeps {
        let t_sub = sim_time + (step as f32) * dt_sub;

        // 1 & 2. External forces (gravity + deterministic spatial wind turbulence + drag) & predict positions
        for i in 0..particle_count {
            let o = i * 3;
            let px = pos[o];
            let py = pos[o + 1];
            let pz = pos[o + 2];
            prev_pos[o] = px;
            prev_pos[o + 1] = py;
            prev_pos[o + 2] = pz;

            if inv_mass[i] > 0.0 {
                let mut ax = gx + wind_x;
                let mut ay = gy + wind_y;
                let mut az = gz + wind_z;

                if turb > 0.0 {
                    let phase1 = px * 1.7 + pz * 1.3 + t_sub * 3.1;
                    let phase2 = py * 2.1 - px * 1.1 + t_sub * 2.3;
                    let phase3 = pz * 1.9 + py * 1.5 - t_sub * 2.7;
                    ax += turb * (phase1.sin() * 0.65 + phase2.cos() * 0.35);
                    ay += turb * (phase2.sin() * 0.45 + phase3.cos() * 0.25);
                    az += turb * (phase3.sin() * 0.65 + phase1.cos() * 0.35);
                }

                let vx = (vel[o] + ax * dt_sub) * drag_factor;
                let vy = (vel[o + 1] + ay * dt_sub) * drag_factor;
                let vz = (vel[o + 2] + az * dt_sub) * drag_factor;

                vel[o] = vx;
                vel[o + 1] = vy;
                vel[o + 2] = vz;

                pos[o] = px + vx * dt_sub;
                pos[o + 1] = py + vy * dt_sub;
                pos[o + 2] = pz + vz * dt_sub;
            }
        }

        // 3 & 4. Zero per-substep Lagrange multipliers and solve XPBD distance & bending constraints
        if active_dist > 0 {
            lambda_dist.fill(0.0);
        }
        if active_bend > 0 {
            lambda_bend.fill(0.0);
        }

        for _iter in 0..CONSTRAINT_ITERATIONS {
            // Distance constraints
            for c in 0..active_dist {
                let i1 = dist_idx[c * 2] as usize;
                let i2 = dist_idx[c * 2 + 1] as usize;
                if i1 >= particle_count || i2 >= particle_count {
                    continue;
                }
                let w1 = inv_mass[i1];
                let w2 = inv_mass[i2];
                let w_sum = w1 + w2;
                if w_sum <= 0.0 {
                    continue;
                }

                let o1 = i1 * 3;
                let o2 = i2 * 3;
                let dx = pos[o1] - pos[o2];
                let dy = pos[o1 + 1] - pos[o2 + 1];
                let dz = pos[o1 + 2] - pos[o2 + 2];
                let len = (dx * dx + dy * dy + dz * dz).sqrt();
                if len <= 1e-7 {
                    continue;
                }

                let c_val = len - dist_rest[c];
                let alpha = dist_comp[c].max(0.0) * inv_dt_sub_sq;
                let denom = w_sum + alpha;
                if denom <= 1e-12 {
                    continue;
                }
                let d_lambda = (-c_val - alpha * lambda_dist[c]) / denom;
                lambda_dist[c] += d_lambda;

                let inv_len = d_lambda / len;
                let corr_x = dx * inv_len;
                let corr_y = dy * inv_len;
                let corr_z = dz * inv_len;

                if w1 > 0.0 {
                    pos[o1] += corr_x * w1;
                    pos[o1 + 1] += corr_y * w1;
                    pos[o1 + 2] += corr_z * w1;
                }
                if w2 > 0.0 {
                    pos[o2] -= corr_x * w2;
                    pos[o2 + 1] -= corr_y * w2;
                    pos[o2 + 2] -= corr_z * w2;
                }
            }

            // Isometric / cross bending constraints
            for b in 0..active_bend {
                let i1 = bend_idx[b * 2] as usize;
                let i2 = bend_idx[b * 2 + 1] as usize;
                if i1 >= particle_count || i2 >= particle_count {
                    continue;
                }
                let w1 = inv_mass[i1];
                let w2 = inv_mass[i2];
                let w_sum = w1 + w2;
                if w_sum <= 0.0 {
                    continue;
                }

                let o1 = i1 * 3;
                let o2 = i2 * 3;
                let dx = pos[o1] - pos[o2];
                let dy = pos[o1 + 1] - pos[o2 + 1];
                let dz = pos[o1 + 2] - pos[o2 + 2];
                let len = (dx * dx + dy * dy + dz * dz).sqrt();
                if len <= 1e-7 {
                    continue;
                }

                let c_val = len - bend_rest[b];
                let denom = w_sum + alpha_bend;
                if denom <= 1e-12 {
                    continue;
                }
                let d_lambda = (-c_val - alpha_bend * lambda_bend[b]) / denom;
                lambda_bend[b] += d_lambda;

                let inv_len = d_lambda / len;
                let corr_x = dx * inv_len;
                let corr_y = dy * inv_len;
                let corr_z = dz * inv_len;

                if w1 > 0.0 {
                    pos[o1] += corr_x * w1;
                    pos[o1 + 1] += corr_y * w1;
                    pos[o1 + 2] += corr_z * w1;
                }
                if w2 > 0.0 {
                    pos[o2] -= corr_x * w2;
                    pos[o2 + 1] -= corr_y * w2;
                    pos[o2 + 2] -= corr_z * w2;
                }
            }
        }

        // 5. Project free particles against sphere, capsule, AABB box, and ground plane colliders
        let s_count = spheres.len() / 4;
        let c_count = capsules.len() / 7;
        let k_count = boxes.len() / 6;

        for i in 0..particle_count {
            if inv_mass[i] <= 0.0 {
                continue;
            }
            let o = i * 3;
            let mut px = pos[o];
            let mut py = pos[o + 1];
            let mut pz = pos[o + 2];
            let prev_x = prev_pos[o];
            let prev_y = prev_pos[o + 1];
            let prev_z = prev_pos[o + 2];

            // Sphere colliders: [cx, cy, cz, r]
            for s in 0..s_count {
                let so = s * 4;
                let cx = spheres[so];
                let cy = spheres[so + 1];
                let cz = spheres[so + 2];
                let r = spheres[so + 3];
                if r <= 0.0 {
                    continue;
                }
                let dx = px - cx;
                let dy = py - cy;
                let dz = pz - cz;
                let dist_sq = dx * dx + dy * dy + dz * dz;
                if dist_sq < r * r {
                    let (nx, ny, nz, pen) = if dist_sq > 1e-12 {
                        let dist = dist_sq.sqrt();
                        let inv_d = 1.0 / dist;
                        (dx * inv_d, dy * inv_d, dz * inv_d, r - dist)
                    } else {
                        (0.0, 1.0, 0.0, r)
                    };
                    px = cx + nx * r;
                    py = cy + ny * r;
                    pz = cz + nz * r;
                    apply_surface_friction(
                        &mut px, &mut py, &mut pz, prev_x, prev_y, prev_z, nx, ny, nz, pen, mu,
                    );
                }
            }

            // Capsule colliders: [ax, ay, az, bx, by, bz, r]
            for c in 0..c_count {
                let co = c * 7;
                let ax = capsules[co];
                let ay = capsules[co + 1];
                let az = capsules[co + 2];
                let bx = capsules[co + 3];
                let by = capsules[co + 4];
                let bz = capsules[co + 5];
                let r = capsules[co + 6];
                if r <= 0.0 {
                    continue;
                }
                let abx = bx - ax;
                let aby = by - ay;
                let abz = bz - az;
                let ab_len_sq = abx * abx + aby * aby + abz * abz;
                let t = if ab_len_sq > 1e-12 {
                    (((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / ab_len_sq)
                        .clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let cx = ax + abx * t;
                let cy = ay + aby * t;
                let cz = az + abz * t;
                let dx = px - cx;
                let dy = py - cy;
                let dz = pz - cz;
                let dist_sq = dx * dx + dy * dy + dz * dz;
                if dist_sq < r * r {
                    let (nx, ny, nz, pen) = if dist_sq > 1e-12 {
                        let dist = dist_sq.sqrt();
                        let inv_d = 1.0 / dist;
                        (dx * inv_d, dy * inv_d, dz * inv_d, r - dist)
                    } else {
                        (0.0, 1.0, 0.0, r)
                    };
                    px = cx + nx * r;
                    py = cy + ny * r;
                    pz = cz + nz * r;
                    apply_surface_friction(
                        &mut px, &mut py, &mut pz, prev_x, prev_y, prev_z, nx, ny, nz, pen, mu,
                    );
                }
            }

            // AABB box colliders: [minX, minY, minZ, maxX, maxY, maxZ]
            for k in 0..k_count {
                let ko = k * 6;
                let min_x = boxes[ko];
                let min_y = boxes[ko + 1];
                let min_z = boxes[ko + 2];
                let max_x = boxes[ko + 3];
                let max_y = boxes[ko + 4];
                let max_z = boxes[ko + 5];

                if px > min_x && px < max_x && py > min_y && py < max_y && pz > min_z && pz < max_z
                {
                    let d_min_x = px - min_x;
                    let d_max_x = max_x - px;
                    let d_min_y = py - min_y;
                    let d_max_y = max_y - py;
                    let d_min_z = pz - min_z;
                    let d_max_z = max_z - pz;

                    let mut pen = d_min_x;
                    let mut axis = 0u32;
                    if d_max_x < pen {
                        pen = d_max_x;
                        axis = 1;
                    }
                    if d_min_y < pen {
                        pen = d_min_y;
                        axis = 2;
                    }
                    if d_max_y < pen {
                        pen = d_max_y;
                        axis = 3;
                    }
                    if d_min_z < pen {
                        pen = d_min_z;
                        axis = 4;
                    }
                    if d_max_z < pen {
                        pen = d_max_z;
                        axis = 5;
                    }

                    let (nx, ny, nz) = match axis {
                        0 => {
                            px = min_x;
                            (-1.0, 0.0, 0.0)
                        }
                        1 => {
                            px = max_x;
                            (1.0, 0.0, 0.0)
                        }
                        2 => {
                            py = min_y;
                            (0.0, -1.0, 0.0)
                        }
                        3 => {
                            py = max_y;
                            (0.0, 1.0, 0.0)
                        }
                        4 => {
                            pz = min_z;
                            (0.0, 0.0, -1.0)
                        }
                        _ => {
                            pz = max_z;
                            (0.0, 0.0, 1.0)
                        }
                    };
                    apply_surface_friction(
                        &mut px, &mut py, &mut pz, prev_x, prev_y, prev_z, nx, ny, nz, pen, mu,
                    );
                }
            }

            // Ground plane y >= ground_y
            if has_ground != 0 && py < ground_y {
                let pen = ground_y - py;
                py = ground_y;
                apply_surface_friction(
                    &mut px, &mut py, &mut pz, prev_x, prev_y, prev_z, 0.0, 1.0, 0.0, pen, mu,
                );
            }

            pos[o] = px;
            pos[o + 1] = py;
            pos[o + 2] = pz;
        }

        // 6. Update velocities from XPBD positional difference
        for i in 0..particle_count {
            let o = i * 3;
            if inv_mass[i] > 0.0 {
                vel[o] = (pos[o] - prev_pos[o]) * inv_dt_sub;
                vel[o + 1] = (pos[o + 1] - prev_pos[o + 1]) * inv_dt_sub;
                vel[o + 2] = (pos[o + 2] - prev_pos[o + 2]) * inv_dt_sub;
            } else {
                vel[o] = 0.0;
                vel[o + 1] = 0.0;
                vel[o + 2] = 0.0;
            }
        }
    }
}

/// Builds a 3x3 rotation matrix (row-major) from unit quaternion `[x, y, z, w]`.
#[inline(always)]
fn quat_to_mat3(qx: f32, qy: f32, qz: f32, qw: f32) -> [f32; 9] {
    let x2 = qx + qx;
    let y2 = qy + qy;
    let z2 = qz + qz;
    let xx = qx * x2;
    let xy = qx * y2;
    let xz = qx * z2;
    let yy = qy * y2;
    let yz = qy * z2;
    let zz = qz * z2;
    let wx = qw * x2;
    let wy = qw * y2;
    let wz = qw * z2;
    [
        1.0 - (yy + zz),
        xy - wz,
        xz + wy,
        xy + wz,
        1.0 - (xx + zz),
        yz - wx,
        xz - wy,
        yz + wx,
        1.0 - (xx + yy),
    ]
}

/// Computes local diagonal inverse inertia `(inv_ix, inv_iy, inv_iz)` for a sphere (`0`) or box (`1`).
#[inline(always)]
fn body_local_inv_inertia(shape: u32, hx: f32, hy: f32, hz: f32, inv_m: f32) -> [f32; 3] {
    if inv_m <= 0.0 {
        return [0.0, 0.0, 0.0];
    }
    if shape == 0 {
        let r = hx.max(1e-4);
        let inv_i = (2.5 * inv_m) / (r * r);
        [inv_i, inv_i, inv_i]
    } else {
        let ex = hx.max(1e-4);
        let ey = hy.max(1e-4);
        let ez = hz.max(1e-4);
        [
            (3.0 * inv_m) / (ey * ey + ez * ez),
            (3.0 * inv_m) / (ex * ex + ez * ez),
            (3.0 * inv_m) / (ex * ex + ey * ey),
        ]
    }
}

/// Multiplies world-space inverse inertia tensor `R * diag(inv_i) * R^T` by vector `v`.
#[inline(always)]
fn mul_world_inv_inertia(
    shape: u32,
    inv_i_local: [f32; 3],
    rot: &[f32; 9],
    vx: f32,
    vy: f32,
    vz: f32,
) -> [f32; 3] {
    if inv_i_local[0] == 0.0 && inv_i_local[1] == 0.0 && inv_i_local[2] == 0.0 {
        return [0.0, 0.0, 0.0];
    }
    if shape == 0 {
        let s = inv_i_local[0];
        return [vx * s, vy * s, vz * s];
    }
    // Transform v into local space: v_local = R^T * v
    let lx = (rot[0] * vx + rot[3] * vy + rot[6] * vz) * inv_i_local[0];
    let ly = (rot[1] * vx + rot[4] * vy + rot[7] * vz) * inv_i_local[1];
    let lz = (rot[2] * vx + rot[5] * vy + rot[8] * vz) * inv_i_local[2];
    // Transform back to world space: R * v_local
    [
        rot[0] * lx + rot[1] * ly + rot[2] * lz,
        rot[3] * lx + rot[4] * ly + rot[5] * lz,
        rot[6] * lx + rot[7] * ly + rot[8] * lz,
    ]
}

#[inline(always)]
fn cross3(ax: f32, ay: f32, az: f32, bx: f32, by: f32, bz: f32) -> [f32; 3] {
    [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]
}

/// Computes world-space tight AABB half-extents for a rotated box (`|R| * h`).
#[inline(always)]
fn box_world_aabb_half_extents(rot: &[f32; 9], hx: f32, hy: f32, hz: f32) -> [f32; 3] {
    [
        rot[0].abs() * hx + rot[1].abs() * hy + rot[2].abs() * hz,
        rot[3].abs() * hx + rot[4].abs() * hy + rot[5].abs() * hz,
        rot[6].abs() * hx + rot[7].abs() * hy + rot[8].abs() * hz,
    ]
}

/// Resolves a single rigid-body contact pair `(i, j)` with contact normal `n` pointing from `i -> j`,
/// penetration depth `pen > 0`, and world contact point `cp`.
#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn resolve_rigid_pair_contact(
    i: usize,
    j: usize,
    nx: f32,
    ny: f32,
    nz: f32,
    pen: f32,
    cpx: f32,
    cpy: f32,
    cpz: f32,
    pos: &mut [f32],
    vel: &mut [f32],
    quat: &[f32],
    ang_vel: &mut [f32],
    inv_mass: &[f32],
    restitution: &[f32],
    friction: &[f32],
    shape_type: &[u32],
    half_extents: &[f32],
) {
    let im_i = inv_mass[i];
    let im_j = inv_mass[j];
    let w_sum = im_i + im_j;
    if w_sum <= 0.0 || pen <= 0.0 {
        return;
    }

    let oi = i * 3;
    let oj = j * 3;

    // 1. Positional separation (XPBD/Baumgarte slop)
    let corr_pen = (pen - POSITIONAL_SLOP).max(0.0);
    if corr_pen > 0.0 {
        let corr = corr_pen / w_sum;
        if im_i > 0.0 {
            let si = corr * im_i;
            pos[oi] -= nx * si;
            pos[oi + 1] -= ny * si;
            pos[oi + 2] -= nz * si;
        }
        if im_j > 0.0 {
            let sj = corr * im_j;
            pos[oj] += nx * sj;
            pos[oj + 1] += ny * sj;
            pos[oj + 2] += nz * sj;
        }
    }

    // 2. Contact lever arms & world inverse inertias
    let rix = cpx - pos[oi];
    let riy = cpy - pos[oi + 1];
    let riz = cpz - pos[oi + 2];
    let rjx = cpx - pos[oj];
    let rjy = cpy - pos[oj + 1];
    let rjz = cpz - pos[oj + 2];

    let qi = i * 4;
    let qj = j * 4;
    let rot_i = quat_to_mat3(quat[qi], quat[qi + 1], quat[qi + 2], quat[qi + 3]);
    let rot_j = quat_to_mat3(quat[qj], quat[qj + 1], quat[qj + 2], quat[qj + 3]);
    let inv_i_i = body_local_inv_inertia(
        shape_type[i],
        half_extents[oi],
        half_extents[oi + 1],
        half_extents[oi + 2],
        im_i,
    );
    let inv_i_j = body_local_inv_inertia(
        shape_type[j],
        half_extents[oj],
        half_extents[oj + 1],
        half_extents[oj + 2],
        im_j,
    );

    let w_x_ri = cross3(ang_vel[oi], ang_vel[oi + 1], ang_vel[oi + 2], rix, riy, riz);
    let w_x_rj = cross3(ang_vel[oj], ang_vel[oj + 1], ang_vel[oj + 2], rjx, rjy, rjz);

    let rvx = (vel[oj] + w_x_rj[0]) - (vel[oi] + w_x_ri[0]);
    let rvy = (vel[oj + 1] + w_x_rj[1]) - (vel[oi + 1] + w_x_ri[1]);
    let rvz = (vel[oj + 2] + w_x_rj[2]) - (vel[oi + 2] + w_x_ri[2]);

    let vn = rvx * nx + rvy * ny + rvz * nz;
    if vn >= 0.0 {
        return;
    }

    // Effective normal mass
    let ri_x_n = cross3(rix, riy, riz, nx, ny, nz);
    let rj_x_n = cross3(rjx, rjy, rjz, nx, ny, nz);
    let inv_ri_n = mul_world_inv_inertia(
        shape_type[i],
        inv_i_i,
        &rot_i,
        ri_x_n[0],
        ri_x_n[1],
        ri_x_n[2],
    );
    let inv_rj_n = mul_world_inv_inertia(
        shape_type[j],
        inv_i_j,
        &rot_j,
        rj_x_n[0],
        rj_x_n[1],
        rj_x_n[2],
    );
    let ang_term_i = cross3(inv_ri_n[0], inv_ri_n[1], inv_ri_n[2], rix, riy, riz);
    let ang_term_j = cross3(inv_rj_n[0], inv_rj_n[1], inv_rj_n[2], rjx, rjy, rjz);
    let k_n = w_sum
        + (ang_term_i[0] + ang_term_j[0]) * nx
        + (ang_term_i[1] + ang_term_j[1]) * ny
        + (ang_term_i[2] + ang_term_j[2]) * nz;
    if k_n <= 1e-12 {
        return;
    }

    let e_base = (0.5 * (restitution[i] + restitution[j])).clamp(0.0, 1.0);
    let e = if -vn < RESTITUTION_VEL_THRESHOLD {
        0.0
    } else {
        e_base
    };
    let j_n = -(1.0 + e) * vn / k_n;

    let jnx = j_n * nx;
    let jny = j_n * ny;
    let jnz = j_n * nz;

    if im_i > 0.0 {
        vel[oi] -= jnx * im_i;
        vel[oi + 1] -= jny * im_i;
        vel[oi + 2] -= jnz * im_i;
        let tau_i = cross3(rix, riy, riz, jnx, jny, jnz);
        let dw_i = mul_world_inv_inertia(
            shape_type[i],
            inv_i_i,
            &rot_i,
            tau_i[0],
            tau_i[1],
            tau_i[2],
        );
        ang_vel[oi] -= dw_i[0];
        ang_vel[oi + 1] -= dw_i[1];
        ang_vel[oi + 2] -= dw_i[2];
    }
    if im_j > 0.0 {
        vel[oj] += jnx * im_j;
        vel[oj + 1] += jny * im_j;
        vel[oj + 2] += jnz * im_j;
        let tau_j = cross3(rjx, rjy, rjz, jnx, jny, jnz);
        let dw_j = mul_world_inv_inertia(
            shape_type[j],
            inv_i_j,
            &rot_j,
            tau_j[0],
            tau_j[1],
            tau_j[2],
        );
        ang_vel[oj] += dw_j[0];
        ang_vel[oj + 1] += dw_j[1];
        ang_vel[oj + 2] += dw_j[2];
    }

    // 3. Coulomb tangential friction impulse
    let mu = (friction[i].max(0.0) * friction[j].max(0.0)).sqrt();
    if mu > 0.0 && j_n > 0.0 {
        let w_x_ri2 = cross3(ang_vel[oi], ang_vel[oi + 1], ang_vel[oi + 2], rix, riy, riz);
        let w_x_rj2 = cross3(ang_vel[oj], ang_vel[oj + 1], ang_vel[oj + 2], rjx, rjy, rjz);
        let rvx2 = (vel[oj] + w_x_rj2[0]) - (vel[oi] + w_x_ri2[0]);
        let rvy2 = (vel[oj + 1] + w_x_rj2[1]) - (vel[oi + 1] + w_x_ri2[1]);
        let rvz2 = (vel[oj + 2] + w_x_rj2[2]) - (vel[oi + 2] + w_x_ri2[2]);
        let vn2 = rvx2 * nx + rvy2 * ny + rvz2 * nz;
        let tx_raw = rvx2 - vn2 * nx;
        let ty_raw = rvy2 - vn2 * ny;
        let tz_raw = rvz2 - vn2 * nz;
        let t_len = (tx_raw * tx_raw + ty_raw * ty_raw + tz_raw * tz_raw).sqrt();
        if t_len > 1e-6 {
            let inv_t = 1.0 / t_len;
            let tx = tx_raw * inv_t;
            let ty = ty_raw * inv_t;
            let tz = tz_raw * inv_t;

            let ri_x_t = cross3(rix, riy, riz, tx, ty, tz);
            let rj_x_t = cross3(rjx, rjy, rjz, tx, ty, tz);
            let inv_ri_t = mul_world_inv_inertia(
                shape_type[i],
                inv_i_i,
                &rot_i,
                ri_x_t[0],
                ri_x_t[1],
                ri_x_t[2],
            );
            let inv_rj_t = mul_world_inv_inertia(
                shape_type[j],
                inv_i_j,
                &rot_j,
                rj_x_t[0],
                rj_x_t[1],
                rj_x_t[2],
            );
            let ang_ti = cross3(inv_ri_t[0], inv_ri_t[1], inv_ri_t[2], rix, riy, riz);
            let ang_tj = cross3(inv_rj_t[0], inv_rj_t[1], inv_rj_t[2], rjx, rjy, rjz);
            let k_t = w_sum
                + (ang_ti[0] + ang_tj[0]) * tx
                + (ang_ti[1] + ang_tj[1]) * ty
                + (ang_ti[2] + ang_tj[2]) * tz;

            if k_t > 1e-12 {
                let max_jt = mu * j_n;
                let j_t = (-t_len / k_t).clamp(-max_jt, max_jt);
                let jtx = j_t * tx;
                let jty = j_t * ty;
                let jtz = j_t * tz;

                if im_i > 0.0 {
                    vel[oi] -= jtx * im_i;
                    vel[oi + 1] -= jty * im_i;
                    vel[oi + 2] -= jtz * im_i;
                    let tau_i = cross3(rix, riy, riz, jtx, jty, jtz);
                    let dw_i = mul_world_inv_inertia(
                        shape_type[i],
                        inv_i_i,
                        &rot_i,
                        tau_i[0],
                        tau_i[1],
                        tau_i[2],
                    );
                    ang_vel[oi] -= dw_i[0];
                    ang_vel[oi + 1] -= dw_i[1];
                    ang_vel[oi + 2] -= dw_i[2];
                }
                if im_j > 0.0 {
                    vel[oj] += jtx * im_j;
                    vel[oj + 1] += jty * im_j;
                    vel[oj + 2] += jtz * im_j;
                    let tau_j = cross3(rjx, rjy, rjz, jtx, jty, jtz);
                    let dw_j = mul_world_inv_inertia(
                        shape_type[j],
                        inv_i_j,
                        &rot_j,
                        tau_j[0],
                        tau_j[1],
                        tau_j[2],
                    );
                    ang_vel[oj] += dw_j[0];
                    ang_vel[oj + 1] += dw_j[1];
                    ang_vel[oj + 2] += dw_j[2];
                }
            }
        }
    }
}

/// Computes sphere vs AABB-box contact returning `Some((nx_bs, ny_bs, nz_bs, pen, cpx, cpy, cpz))`
/// where `(nx_bs, ny_bs, nz_bs)` points from box -> sphere.
#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn detect_sphere_box_contact(
    sx: f32,
    sy: f32,
    sz: f32,
    radius: f32,
    bx: f32,
    by: f32,
    bz: f32,
    bhx: f32,
    bhy: f32,
    bhz: f32,
) -> Option<(f32, f32, f32, f32, f32, f32, f32)> {
    let min_x = bx - bhx;
    let max_x = bx + bhx;
    let min_y = by - bhy;
    let max_y = by + bhy;
    let min_z = bz - bhz;
    let max_z = bz + bhz;

    let cx = sx.clamp(min_x, max_x);
    let cy = sy.clamp(min_y, max_y);
    let cz = sz.clamp(min_z, max_z);

    let dx = sx - cx;
    let dy = sy - cy;
    let dz = sz - cz;
    let dist_sq = dx * dx + dy * dy + dz * dz;

    if dist_sq > 1e-12 {
        if dist_sq >= radius * radius {
            return None;
        }
        let dist = dist_sq.sqrt();
        let inv_d = 1.0 / dist;
        return Some((dx * inv_d, dy * inv_d, dz * inv_d, radius - dist, cx, cy, cz));
    }

    // Sphere center is inside box AABB: find shallowest exit face
    let d_lx = sx - min_x;
    let d_rx = max_x - sx;
    let d_ly = sy - min_y;
    let d_ry = max_y - sy;
    let d_lz = sz - min_z;
    let d_rz = max_z - sz;

    let mut min_d = d_lx;
    let mut axis = 0u32;
    if d_rx < min_d {
        min_d = d_rx;
        axis = 1;
    }
    if d_ly < min_d {
        min_d = d_ly;
        axis = 2;
    }
    if d_ry < min_d {
        min_d = d_ry;
        axis = 3;
    }
    if d_lz < min_d {
        min_d = d_lz;
        axis = 4;
    }
    if d_rz < min_d {
        min_d = d_rz;
        axis = 5;
    }

    let (nx, ny, nz, fx, fy, fz) = match axis {
        0 => (-1.0, 0.0, 0.0, min_x, sy, sz),
        1 => (1.0, 0.0, 0.0, max_x, sy, sz),
        2 => (0.0, -1.0, 0.0, sx, min_y, sz),
        3 => (0.0, 1.0, 0.0, sx, max_y, sz),
        4 => (0.0, 0.0, -1.0, sx, sy, min_z),
        _ => (0.0, 0.0, 1.0, sx, sy, max_z),
    };
    Some((nx, ny, nz, radius + min_d, fx, fy, fz))
}

/// Deterministic 3D rigid-body impulse & position solver for spheres (`shape_type = 0`) and
/// boxes (`shape_type = 1`).
///
/// Body state arrays (`body_count = n`):
/// - `pos_ptr`: `f32[n * 3]` world center positions
/// - `vel_ptr`: `f32[n * 3]` linear velocities
/// - `quat_ptr`: `f32[n * 4]` orientation quaternions `[x, y, z, w]`
/// - `ang_vel_ptr`: `f32[n * 3]` world angular velocities
/// - `inv_mass_ptr`: `f32[n]` inverse masses (`0.0` = static / kinematic)
/// - `restitution_ptr`: `f32[n]` coefficient of restitution `[0, 1]`
/// - `friction_ptr`: `f32[n]` Coulomb friction coefficient
/// - `shape_type_ptr`: `u32[n]` (`0 = sphere`, `1 = box`)
/// - `half_extents_ptr`: `f32[n * 3]` (`[r, r, r]` for sphere, `[hx, hy, hz]` for box)
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn xpbd_step_rigid_bodies(
    pos_ptr: *mut f32,
    vel_ptr: *mut f32,
    quat_ptr: *mut f32,
    ang_vel_ptr: *mut f32,
    inv_mass_ptr: *const f32,
    restitution_ptr: *const f32,
    friction_ptr: *const f32,
    shape_type_ptr: *const u32,
    half_extents_ptr: *const f32,
    body_count: usize,
    gx: f32,
    gy: f32,
    gz: f32,
    ground_y: f32,
    has_ground: u32,
    dt: f32,
    substeps: u32,
) {
    if pos_ptr.is_null()
        || vel_ptr.is_null()
        || quat_ptr.is_null()
        || ang_vel_ptr.is_null()
        || inv_mass_ptr.is_null()
        || restitution_ptr.is_null()
        || friction_ptr.is_null()
        || shape_type_ptr.is_null()
        || half_extents_ptr.is_null()
        || body_count == 0
        || substeps == 0
        || !dt.is_finite()
        || dt <= 0.0
    {
        return;
    }

    let pos = unsafe { slice::from_raw_parts_mut(pos_ptr, body_count * 3) };
    let vel = unsafe { slice::from_raw_parts_mut(vel_ptr, body_count * 3) };
    let quat = unsafe { slice::from_raw_parts_mut(quat_ptr, body_count * 4) };
    let ang_vel = unsafe { slice::from_raw_parts_mut(ang_vel_ptr, body_count * 3) };
    let inv_mass = unsafe { slice::from_raw_parts(inv_mass_ptr, body_count) };
    let restitution = unsafe { slice::from_raw_parts(restitution_ptr, body_count) };
    let friction = unsafe { slice::from_raw_parts(friction_ptr, body_count) };
    let shape_type = unsafe { slice::from_raw_parts(shape_type_ptr, body_count) };
    let half_extents = unsafe { slice::from_raw_parts(half_extents_ptr, body_count * 3) };

    let dt_sub = dt / (substeps as f32);
    if dt_sub <= 1e-8 {
        return;
    }

    let lin_damp = 1.0 / (1.0 + RIGID_LINEAR_DAMPING * dt_sub);
    let ang_damp = 1.0 / (1.0 + RIGID_ANGULAR_DAMPING * dt_sub);

    for _step in 0..substeps {
        // 1. Gravity, damping, linear & angular quaternion integration
        for i in 0..body_count {
            if inv_mass[i] <= 0.0 {
                continue;
            }
            let o = i * 3;
            let q = i * 4;

            let vx = (vel[o] + gx * dt_sub) * lin_damp;
            let vy = (vel[o + 1] + gy * dt_sub) * lin_damp;
            let vz = (vel[o + 2] + gz * dt_sub) * lin_damp;
            vel[o] = vx;
            vel[o + 1] = vy;
            vel[o + 2] = vz;

            let wx = ang_vel[o] * ang_damp;
            let wy = ang_vel[o + 1] * ang_damp;
            let wz = ang_vel[o + 2] * ang_damp;
            ang_vel[o] = wx;
            ang_vel[o + 1] = wy;
            ang_vel[o + 2] = wz;

            pos[o] += vx * dt_sub;
            pos[o + 1] += vy * dt_sub;
            pos[o + 2] += vz * dt_sub;

            let qx = quat[q];
            let qy = quat[q + 1];
            let qz = quat[q + 2];
            let qw = quat[q + 3];
            let half_dt = 0.5 * dt_sub;
            let nqx = qx + half_dt * (wx * qw + wy * qz - wz * qy);
            let nqy = qy + half_dt * (-wx * qz + wy * qw + wz * qx);
            let nqz = qz + half_dt * (wx * qy - wy * qx + wz * qw);
            let nqw = qw + half_dt * (-wx * qx - wy * qy - wz * qz);
            let q_len = (nqx * nqx + nqy * nqy + nqz * nqz + nqw * nqw).sqrt();
            if q_len > 1e-8 {
                let inv_q = 1.0 / q_len;
                quat[q] = nqx * inv_q;
                quat[q + 1] = nqy * inv_q;
                quat[q + 2] = nqz * inv_q;
                quat[q + 3] = nqw * inv_q;
            } else {
                quat[q] = 0.0;
                quat[q + 1] = 0.0;
                quat[q + 2] = 0.0;
                quat[q + 3] = 1.0;
            }
        }

        // 2. Pair collisions (sphere-sphere, sphere-AABB, AABB-AABB)
        for i in 0..body_count {
            let im_i = inv_mass[i];
            let oi = i * 3;
            let qi = i * 4;
            let shape_i = shape_type[i];
            let rot_i = if shape_i == 1 {
                quat_to_mat3(quat[qi], quat[qi + 1], quat[qi + 2], quat[qi + 3])
            } else {
                [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]
            };
            let hi = if shape_i == 1 {
                box_world_aabb_half_extents(
                    &rot_i,
                    half_extents[oi],
                    half_extents[oi + 1],
                    half_extents[oi + 2],
                )
            } else {
                [half_extents[oi], half_extents[oi], half_extents[oi]]
            };

            for j in (i + 1)..body_count {
                let im_j = inv_mass[j];
                if im_i <= 0.0 && im_j <= 0.0 {
                    continue;
                }
                let oj = j * 3;
                let qj = j * 4;
                let shape_j = shape_type[j];

                if shape_i == 0 && shape_j == 0 {
                    // Sphere vs Sphere
                    let dx = pos[oj] - pos[oi];
                    let dy = pos[oj + 1] - pos[oi + 1];
                    let dz = pos[oj + 2] - pos[oi + 2];
                    let r_i = half_extents[oi];
                    let r_j = half_extents[oj];
                    let r_sum = r_i + r_j;
                    let dist_sq = dx * dx + dy * dy + dz * dz;
                    if dist_sq < r_sum * r_sum {
                        let (nx, ny, nz, pen) = if dist_sq > 1e-12 {
                            let dist = dist_sq.sqrt();
                            let inv_d = 1.0 / dist;
                            (dx * inv_d, dy * inv_d, dz * inv_d, r_sum - dist)
                        } else {
                            (0.0, 1.0, 0.0, r_sum)
                        };
                        let c_dist = r_i - 0.5 * pen;
                        let cpx = pos[oi] + nx * c_dist;
                        let cpy = pos[oi + 1] + ny * c_dist;
                        let cpz = pos[oi + 2] + nz * c_dist;
                        resolve_rigid_pair_contact(
                            i, j, nx, ny, nz, pen, cpx, cpy, cpz, pos, vel, quat, ang_vel,
                            inv_mass, restitution, friction, shape_type, half_extents,
                        );
                    }
                } else if shape_i == 0 && shape_j == 1 {
                    // Sphere i vs Box j
                    let rot_j = quat_to_mat3(quat[qj], quat[qj + 1], quat[qj + 2], quat[qj + 3]);
                    let hj = box_world_aabb_half_extents(
                        &rot_j,
                        half_extents[oj],
                        half_extents[oj + 1],
                        half_extents[oj + 2],
                    );
                    if let Some((nx_bs, ny_bs, nz_bs, pen, cpx, cpy, cpz)) =
                        detect_sphere_box_contact(
                            pos[oi],
                            pos[oi + 1],
                            pos[oi + 2],
                            half_extents[oi],
                            pos[oj],
                            pos[oj + 1],
                            pos[oj + 2],
                            hj[0],
                            hj[1],
                            hj[2],
                        )
                    {
                        // Normal must point from i (sphere) -> j (box) = -n_bs
                        resolve_rigid_pair_contact(
                            i, j, -nx_bs, -ny_bs, -nz_bs, pen, cpx, cpy, cpz, pos, vel, quat,
                            ang_vel, inv_mass, restitution, friction, shape_type, half_extents,
                        );
                    }
                } else if shape_i == 1 && shape_j == 0 {
                    // Box i vs Sphere j
                    if let Some((nx_bs, ny_bs, nz_bs, pen, cpx, cpy, cpz)) =
                        detect_sphere_box_contact(
                            pos[oj],
                            pos[oj + 1],
                            pos[oj + 2],
                            half_extents[oj],
                            pos[oi],
                            pos[oi + 1],
                            pos[oi + 2],
                            hi[0],
                            hi[1],
                            hi[2],
                        )
                    {
                        // Normal already points from i (box) -> j (sphere)
                        resolve_rigid_pair_contact(
                            i, j, nx_bs, ny_bs, nz_bs, pen, cpx, cpy, cpz, pos, vel, quat,
                            ang_vel, inv_mass, restitution, friction, shape_type, half_extents,
                        );
                    }
                } else {
                    // Box i vs Box j (AABB-AABB)
                    let rot_j = quat_to_mat3(quat[qj], quat[qj + 1], quat[qj + 2], quat[qj + 3]);
                    let hj = box_world_aabb_half_extents(
                        &rot_j,
                        half_extents[oj],
                        half_extents[oj + 1],
                        half_extents[oj + 2],
                    );
                    let dx = pos[oj] - pos[oi];
                    let dy = pos[oj + 1] - pos[oi + 1];
                    let dz = pos[oj + 2] - pos[oi + 2];
                    let ox = (hi[0] + hj[0]) - dx.abs();
                    let oy = (hi[1] + hj[1]) - dy.abs();
                    let oz = (hi[2] + hj[2]) - dz.abs();
                    if ox > 0.0 && oy > 0.0 && oz > 0.0 {
                        let (nx, ny, nz, pen) = if ox <= oy && ox <= oz {
                            (if dx >= 0.0 { 1.0 } else { -1.0 }, 0.0, 0.0, ox)
                        } else if oy <= oz {
                            (0.0, if dy >= 0.0 { 1.0 } else { -1.0 }, 0.0, oy)
                        } else {
                            (0.0, 0.0, if dz >= 0.0 { 1.0 } else { -1.0 }, oz)
                        };
                        let cpx = 0.5
                            * ((pos[oi] - hi[0]).max(pos[oj] - hj[0])
                                + (pos[oi] + hi[0]).min(pos[oj] + hj[0]));
                        let cpy = 0.5
                            * ((pos[oi + 1] - hi[1]).max(pos[oj + 1] - hj[1])
                                + (pos[oi + 1] + hi[1]).min(pos[oj + 1] + hj[1]));
                        let cpz = 0.5
                            * ((pos[oi + 2] - hi[2]).max(pos[oj + 2] - hj[2])
                                + (pos[oi + 2] + hi[2]).min(pos[oj + 2] + hj[2]));
                        resolve_rigid_pair_contact(
                            i, j, nx, ny, nz, pen, cpx, cpy, cpz, pos, vel, quat, ang_vel,
                            inv_mass, restitution, friction, shape_type, half_extents,
                        );
                    }
                }
            }
        }

        // 3. Ground plane collisions (bounce restitution, Coulomb friction, rolling angular coupling)
        if has_ground != 0 {
            for i in 0..body_count {
                let im = inv_mass[i];
                if im <= 0.0 {
                    continue;
                }
                let o = i * 3;
                let q = i * 4;
                let mu = friction[i].max(0.0);

                if shape_type[i] == 0 {
                    // Sphere vs ground y = ground_y
                    let r = half_extents[o].max(1e-4);
                    let bottom = pos[o + 1] - r;
                    if bottom < ground_y {
                        pos[o + 1] = ground_y + r;

                        let vn = vel[o + 1];
                        let mut j_n = 0.0f32;
                        if vn < 0.0 {
                            let e = if -vn < RESTITUTION_VEL_THRESHOLD {
                                0.0
                            } else {
                                restitution[i].clamp(0.0, 1.0)
                            };
                            j_n = -(1.0 + e) * vn / im;
                            vel[o + 1] += j_n * im;
                        }

                        // Contact point r_c = (0, -r, 0): v_c = vel + ang_vel x r_c
                        let vcx = vel[o] + ang_vel[o + 2] * r;
                        let vcz = vel[o + 2] - ang_vel[o] * r;
                        let vt_len = (vcx * vcx + vcz * vcz).sqrt();
                        let j_n_eff = j_n.max((-gy).max(0.0) * dt_sub / im);

                        if mu > 0.0 && vt_len > 1e-6 && j_n_eff > 0.0 {
                            let inv_vt = 1.0 / vt_len;
                            let tx = vcx * inv_vt;
                            let tz = vcz * inv_vt;
                            let inv_i = (2.5 * im) / (r * r);
                            let k_t = im + r * r * inv_i; // 3.5 * im
                            let max_jt = mu * j_n_eff;
                            let j_t = (-vt_len / k_t).clamp(-max_jt, max_jt);
                            let jtx = j_t * tx;
                            let jtz = j_t * tz;

                            vel[o] += jtx * im;
                            vel[o + 2] += jtz * im;
                            // r_c x J_t = (0, -r, 0) x (jtx, 0, jtz) = (-r * jtz, 0, r * jtx)
                            ang_vel[o] += (-r * jtz) * inv_i;
                            ang_vel[o + 2] += (r * jtx) * inv_i;
                        }

                        // Gentle rolling resistance when contacting ground
                        if mu > 0.0 {
                            let roll_damp = 1.0 / (1.0 + 0.35 * mu * dt_sub);
                            ang_vel[o] *= roll_damp;
                            ang_vel[o + 1] *= roll_damp;
                            ang_vel[o + 2] *= roll_damp;
                        }
                    }
                } else {
                    // Rotated 3D Box vs ground y = ground_y
                    let hx = half_extents[o].max(1e-4);
                    let hy = half_extents[o + 1].max(1e-4);
                    let hz = half_extents[o + 2].max(1e-4);
                    let rot = quat_to_mat3(quat[q], quat[q + 1], quat[q + 2], quat[q + 3]);

                    let axx = rot[0] * hx;
                    let axy = rot[3] * hx;
                    let axz = rot[6] * hx;
                    let ayx = rot[1] * hy;
                    let ayy = rot[4] * hy;
                    let ayz = rot[7] * hy;
                    let azx = rot[2] * hz;
                    let azy = rot[5] * hz;
                    let azz = rot[8] * hz;

                    let px = pos[o];
                    let py = pos[o + 1];
                    let pz = pos[o + 2];

                    let mut min_y = f32::INFINITY;
                    let mut corners_x = [0.0f32; 8];
                    let mut corners_y = [0.0f32; 8];
                    let mut corners_z = [0.0f32; 8];
                    let mut idx = 0usize;
                    for sx in [-1.0f32, 1.0f32] {
                        for sy in [-1.0f32, 1.0f32] {
                            for sz in [-1.0f32, 1.0f32] {
                                let cx = px + sx * axx + sy * ayx + sz * azx;
                                let cy = py + sx * axy + sy * ayy + sz * azy;
                                let cz = pz + sx * axz + sy * ayz + sz * azz;
                                corners_x[idx] = cx;
                                corners_y[idx] = cy;
                                corners_z[idx] = cz;
                                if cy < min_y {
                                    min_y = cy;
                                }
                                idx += 1;
                            }
                        }
                    }

                    if min_y < ground_y {
                        let pen = ground_y - min_y;
                        pos[o + 1] += pen;

                        // Average deepest contact corners
                        let mut sum_x = 0.0f32;
                        let mut sum_y = 0.0f32;
                        let mut sum_z = 0.0f32;
                        let mut count = 0.0f32;
                        for k in 0..8 {
                            if corners_y[k] <= ground_y + 1e-3 {
                                sum_x += corners_x[k];
                                sum_y += corners_y[k] + pen;
                                sum_z += corners_z[k];
                                count += 1.0;
                            }
                        }
                        let inv_c = if count > 0.0 { 1.0 / count } else { 1.0 };
                        let rx = sum_x * inv_c - pos[o];
                        let ry = sum_y * inv_c - pos[o + 1];
                        let rz = sum_z * inv_c - pos[o + 2];

                        let inv_i_local = body_local_inv_inertia(1, hx, hy, hz, im);
                        let w_x_r = cross3(ang_vel[o], ang_vel[o + 1], ang_vel[o + 2], rx, ry, rz);
                        let vcx = vel[o] + w_x_r[0];
                        let vcy = vel[o + 1] + w_x_r[1];
                        let vcz = vel[o + 2] + w_x_r[2];

                        let mut j_n = 0.0f32;
                        if vcy < 0.0 {
                            let r_x_n = cross3(rx, ry, rz, 0.0, 1.0, 0.0);
                            let inv_rn = mul_world_inv_inertia(
                                1,
                                inv_i_local,
                                &rot,
                                r_x_n[0],
                                r_x_n[1],
                                r_x_n[2],
                            );
                            let ang_n = cross3(inv_rn[0], inv_rn[1], inv_rn[2], rx, ry, rz);
                            let k_n = im + ang_n[1];
                            if k_n > 1e-12 {
                                let e = if -vcy < RESTITUTION_VEL_THRESHOLD {
                                    0.0
                                } else {
                                    restitution[i].clamp(0.0, 1.0)
                                };
                                j_n = -(1.0 + e) * vcy / k_n;
                                vel[o + 1] += j_n * im;
                                let tau_n = cross3(rx, ry, rz, 0.0, j_n, 0.0);
                                let dw_n = mul_world_inv_inertia(
                                    1,
                                    inv_i_local,
                                    &rot,
                                    tau_n[0],
                                    tau_n[1],
                                    tau_n[2],
                                );
                                ang_vel[o] += dw_n[0];
                                ang_vel[o + 1] += dw_n[1];
                                ang_vel[o + 2] += dw_n[2];
                            }
                        }

                        // Tangential Coulomb friction on ground
                        let vt_len = (vcx * vcx + vcz * vcz).sqrt();
                        let j_n_eff = j_n.max((-gy).max(0.0) * dt_sub / im);
                        if mu > 0.0 && vt_len > 1e-6 && j_n_eff > 0.0 {
                            let inv_vt = 1.0 / vt_len;
                            let tx = vcx * inv_vt;
                            let tz = vcz * inv_vt;
                            let r_x_t = cross3(rx, ry, rz, tx, 0.0, tz);
                            let inv_rt = mul_world_inv_inertia(
                                1,
                                inv_i_local,
                                &rot,
                                r_x_t[0],
                                r_x_t[1],
                                r_x_t[2],
                            );
                            let ang_t = cross3(inv_rt[0], inv_rt[1], inv_rt[2], rx, ry, rz);
                            let k_t = im + ang_t[0] * tx + ang_t[2] * tz;
                            if k_t > 1e-12 {
                                let max_jt = mu * j_n_eff;
                                let j_t = (-vt_len / k_t).clamp(-max_jt, max_jt);
                                let jtx = j_t * tx;
                                let jtz = j_t * tz;
                                vel[o] += jtx * im;
                                vel[o + 2] += jtz * im;
                                let tau_t = cross3(rx, ry, rz, jtx, 0.0, jtz);
                                let dw_t = mul_world_inv_inertia(
                                    1,
                                    inv_i_local,
                                    &rot,
                                    tau_t[0],
                                    tau_t[1],
                                    tau_t[2],
                                );
                                ang_vel[o] += dw_t[0];
                                ang_vel[o + 1] += dw_t[1];
                                ang_vel[o + 2] += dw_t[2];
                            }
                        }

                        // Dampen micro-rocking when resting flat on multiple corners
                        if count >= 2.0 {
                            let stab = 1.0 / (1.0 + 4.0 * dt_sub);
                            ang_vel[o] *= stab;
                            ang_vel[o + 1] *= stab;
                            ang_vel[o + 2] *= stab;
                        }
                    }
                }
            }
        }
    }
}
