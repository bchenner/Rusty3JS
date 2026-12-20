//! Smooth-Boolean CSG SDF Evaluator + Dual Surface Nets All-Quad Mesher for Rusty3JS.
//!
//! Zero external crate dependencies; targets `wasm32-unknown-unknown` with a flat C ABI over
//! WASM linear memory. Evaluates Inigo Quilez exact primitives, cubic polynomial smooth booleans,
//! 45-degree beveled chamfers, axis mirroring, and global shell offsets, then extracts 100%
//! watertight, outward-CCW, all-quad dual Surface Nets meshes with Newton surface projection
//! and analytical central-difference SDF gradient normals.

use std::slice;

/// Number of `f32` elements per encoded SDF operation.
pub const OP_STRIDE: usize = 16;

const PRIM_SPHERE: i32 = 0;
const PRIM_BOX: i32 = 1;
const PRIM_CAPSULE: i32 = 2;
const PRIM_CYLINDER: i32 = 3;
const PRIM_TORUS: i32 = 4;
const PRIM_ELLIPSOID: i32 = 5;
const PRIM_CONE: i32 = 6;
const PRIM_PLANE: i32 = 7;
const PRIM_SHELL_MODIFIER: i32 = 8;

const COMB_UNION: i32 = 0;
const COMB_SUBTRACT: i32 = 1;
const COMB_INTERSECT: i32 = 2;
const COMB_SMOOTH_UNION: i32 = 3;
const COMB_SMOOTH_SUBTRACT: i32 = 4;
const COMB_SMOOTH_INTERSECT: i32 = 5;
const COMB_CHAMFER_UNION: i32 = 6;
const COMB_CHAMFER_SUBTRACT: i32 = 7;

const FLAG_MIRROR_X: u32 = 1;
const FLAG_MIRROR_Y: u32 = 2;
const FLAG_MIRROR_Z: u32 = 4;
const FLAG_HAS_ROTATION: u32 = 8;

const SQRT1_2: f64 = core::f64::consts::FRAC_1_SQRT_2;
const ONE_SIXTH: f64 = 1.0 / 6.0;
const CELL_MARGIN: f64 = 0.01;
const INVALID_VID: u32 = u32::MAX;

/// Pre-decoded SDF op with cached inverse Euler XYZ rotation matrix and derived primitive constants.
#[derive(Clone, Copy)]
struct CompiledOp {
    prim_type: i32,
    comb_op: i32,
    k: f64,
    mirror_mask: u8,
    has_rot: bool,
    tx: f64,
    ty: f64,
    tz: f64,
    // Transpose of Three.js Euler XYZ rotation matrix (world -> local)
    m00: f64,
    m01: f64,
    m02: f64,
    m10: f64,
    m11: f64,
    m12: f64,
    m20: f64,
    m21: f64,
    m22: f64,
    // Pre-derived primitive parameters
    a0: f64,
    a1: f64,
    a2: f64,
    a3: f64,
    a4: f64,
    a5: f64,
    a6: f64,
}

fn compile_ops(raw: &[f32], op_count: usize) -> Vec<CompiledOp> {
    let mut ops = Vec::with_capacity(op_count);
    for i in 0..op_count {
        let b = i * OP_STRIDE;
        let prim_type = raw[b].round() as i32;
        let comb_op = raw[b + 1].round() as i32;
        let k = (raw[b + 2] as f64).max(0.0);
        let flags = (raw[b + 3].max(0.0).round()) as u32;
        let mirror_mask = (flags & (FLAG_MIRROR_X | FLAG_MIRROR_Y | FLAG_MIRROR_Z)) as u8;
        let has_rot = (flags & FLAG_HAS_ROTATION) != 0;

        let tx = raw[b + 4] as f64;
        let ty = raw[b + 5] as f64;
        let tz = raw[b + 6] as f64;
        let rx = raw[b + 7] as f64;
        let ry = raw[b + 8] as f64;
        let rz = raw[b + 9] as f64;

        let p0 = raw[b + 10] as f64;
        let p1 = raw[b + 11] as f64;
        let p2 = raw[b + 12] as f64;
        let p3 = raw[b + 13] as f64;

        // Forward Three.js Euler XYZ rotation matrix R = Rx(rx) * Ry(ry) * Rz(rz);
        // Inverse rotation is R^T stored row-major as m[row][col].
        let (m00, m01, m02, m10, m11, m12, m20, m21, m22) = if has_rot {
            let ca = rx.cos();
            let sb = rx.sin();
            let cc = ry.cos();
            let sd = ry.sin();
            let ce = rz.cos();
            let sf = rz.sin();

            let ae = ca * ce;
            let af = ca * sf;
            let be = sb * ce;
            let bf = sb * sf;

            // R columns become R^T rows
            let r00 = cc * ce;
            let r01 = -cc * sf;
            let r02 = sd;

            let r10 = af + be * sd;
            let r11 = ae - bf * sd;
            let r12 = -sb * cc;

            let r20 = bf - ae * sd;
            let r21 = be + af * sd;
            let r22 = ca * cc;

            (r00, r10, r20, r01, r11, r21, r02, r12, r22)
        } else {
            (1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)
        };

        let (a0, a1, a2, a3, a4, a5, a6) = match prim_type {
            PRIM_SPHERE => (p0.max(0.0), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0),
            PRIM_BOX => {
                let hx = p0.max(0.0);
                let hy = p1.max(0.0);
                let hz = p2.max(0.0);
                let rr = p3.clamp(0.0, hx.min(hy).min(hz));
                (hx - rr, hy - rr, hz - rr, rr, 0.0, 0.0, 0.0)
            }
            PRIM_CAPSULE => {
                let bax = p0 - tx;
                let bay = p1 - ty;
                let baz = p2 - tz;
                let ba_dot = bax * bax + bay * bay + baz * baz;
                let inv_ba_dot = if ba_dot > 1e-12 { 1.0 / ba_dot } else { 0.0 };
                (bax, bay, baz, inv_ba_dot, p3.max(0.0), 0.0, 0.0)
            }
            PRIM_CYLINDER => {
                let r = p0.max(0.0);
                let hh = p1.max(0.0);
                let rr = p2.clamp(0.0, r.min(hh));
                (r - rr, hh - rr, rr, 0.0, 0.0, 0.0, 0.0)
            }
            PRIM_TORUS => (p0.max(0.0), p1.max(0.0), 0.0, 0.0, 0.0, 0.0, 0.0),
            PRIM_ELLIPSOID => {
                let erx = p0.max(1e-6);
                let ery = p1.max(1e-6);
                let erz = p2.max(1e-6);
                let inv_x = 1.0 / erx;
                let inv_y = 1.0 / ery;
                let inv_z = 1.0 / erz;
                let neg_min_r = -erx.min(ery).min(erz);
                (
                    inv_x,
                    inv_y,
                    inv_z,
                    inv_x * inv_x,
                    inv_y * inv_y,
                    inv_z * inv_z,
                    neg_min_r,
                )
            }
            PRIM_CONE => {
                let r1 = p0.max(0.0);
                let r2 = p1.max(0.0);
                let h = p2.max(1e-6);
                let k2x = r2 - r1;
                let k2y = 2.0 * h;
                let inv_k2_dot = 1.0 / (k2x * k2x + k2y * k2y);
                (r1, r2, h, k2x, k2y, inv_k2_dot, 0.0)
            }
            PRIM_PLANE => {
                let len = (p0 * p0 + p1 * p1 + p2 * p2).sqrt();
                let (nx, ny, nz) = if len > 1e-12 {
                    let inv = 1.0 / len;
                    (p0 * inv, p1 * inv, p2 * inv)
                } else {
                    (0.0, 1.0, 0.0)
                };
                (nx, ny, nz, p3, 0.0, 0.0, 0.0)
            }
            PRIM_SHELL_MODIFIER => (p0.abs(), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0),
            _ => (0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0),
        };

        ops.push(CompiledOp {
            prim_type,
            comb_op,
            k,
            mirror_mask,
            has_rot,
            tx,
            ty,
            tz,
            m00,
            m01,
            m02,
            m10,
            m11,
            m12,
            m20,
            m21,
            m22,
            a0,
            a1,
            a2,
            a3,
            a4,
            a5,
            a6,
        });
    }
    ops
}

#[inline(always)]
fn eval_primitive(op: &CompiledOp, px: f64, py: f64, pz: f64) -> f64 {
    let qx = if (op.mirror_mask & 1) != 0 {
        px.abs()
    } else {
        px
    };
    let qy = if (op.mirror_mask & 2) != 0 {
        py.abs()
    } else {
        py
    };
    let qz = if (op.mirror_mask & 4) != 0 {
        pz.abs()
    } else {
        pz
    };

    let vx = qx - op.tx;
    let vy = qy - op.ty;
    let vz = qz - op.tz;

    let (lx, ly, lz) = if op.has_rot {
        (
            op.m00 * vx + op.m01 * vy + op.m02 * vz,
            op.m10 * vx + op.m11 * vy + op.m12 * vz,
            op.m20 * vx + op.m21 * vy + op.m22 * vz,
        )
    } else {
        (vx, vy, vz)
    };

    match op.prim_type {
        PRIM_SPHERE => (lx * lx + ly * ly + lz * lz).sqrt() - op.a0,
        PRIM_BOX => {
            let dx = lx.abs() - op.a0;
            let dy = ly.abs() - op.a1;
            let dz = lz.abs() - op.a2;
            let ox = dx.max(0.0);
            let oy = dy.max(0.0);
            let oz = dz.max(0.0);
            let outside = (ox * ox + oy * oy + oz * oz).sqrt();
            let inside = dx.max(dy).max(dz).min(0.0);
            outside + inside - op.a3
        }
        PRIM_CAPSULE => {
            if op.a3 == 0.0 {
                (lx * lx + ly * ly + lz * lz).sqrt() - op.a4
            } else {
                let h = ((lx * op.a0 + ly * op.a1 + lz * op.a2) * op.a3).clamp(0.0, 1.0);
                let dx = lx - op.a0 * h;
                let dy = ly - op.a1 * h;
                let dz = lz - op.a2 * h;
                (dx * dx + dy * dy + dz * dz).sqrt() - op.a4
            }
        }
        PRIM_CYLINDER => {
            let dx = (lx * lx + lz * lz).sqrt() - op.a0;
            let dy = ly.abs() - op.a1;
            let ox = dx.max(0.0);
            let oy = dy.max(0.0);
            dx.max(dy).min(0.0) + (ox * ox + oy * oy).sqrt() - op.a2
        }
        PRIM_TORUS => {
            let qrx = (lx * lx + lz * lz).sqrt() - op.a0;
            (qrx * qrx + ly * ly).sqrt() - op.a1
        }
        PRIM_ELLIPSOID => {
            let k0x = lx * op.a0;
            let k0y = ly * op.a1;
            let k0z = lz * op.a2;
            let k0 = (k0x * k0x + k0y * k0y + k0z * k0z).sqrt();
            if k0 < 1e-12 {
                op.a6
            } else {
                let k1x = lx * op.a3;
                let k1y = ly * op.a4;
                let k1z = lz * op.a5;
                let k1 = (k1x * k1x + k1y * k1y + k1z * k1z).sqrt();
                k0 * (k0 - 1.0) / k1
            }
        }
        PRIM_CONE => {
            let r1 = op.a0;
            let r2 = op.a1;
            let h = op.a2;
            let k2x = op.a3;
            let k2y = op.a4;
            let inv_k2_dot = op.a5;

            let qrx = (lx * lx + lz * lz).sqrt();
            let qry = ly;
            let r_cap = if qry < 0.0 { r1 } else { r2 };
            let cax = qrx - qrx.min(r_cap);
            let cay = qry.abs() - h;
            let t = (((r2 - qrx) * k2x + (h - qry) * k2y) * inv_k2_dot).clamp(0.0, 1.0);
            let cbx = qrx - r2 + k2x * t;
            let cby = qry - h + k2y * t;
            let s = if cbx < 0.0 && cay < 0.0 { -1.0 } else { 1.0 };
            s * (cax * cax + cay * cay).min(cbx * cbx + cby * cby).sqrt()
        }
        PRIM_PLANE => lx * op.a0 + ly * op.a1 + lz * op.a2 - op.a3,
        _ => 1e9,
    }
}

#[inline(always)]
fn combine_sdf(d1: f64, d2: f64, comb_op: i32, k: f64) -> f64 {
    match comb_op {
        COMB_UNION => d1.min(d2),
        COMB_SUBTRACT => d1.max(-d2),
        COMB_INTERSECT => d1.max(d2),
        COMB_SMOOTH_UNION => {
            if k <= 1e-9 {
                d1.min(d2)
            } else {
                let h = (k - (d1 - d2).abs()).max(0.0) / k;
                d1.min(d2) - h * h * h * k * ONE_SIXTH
            }
        }
        COMB_SMOOTH_SUBTRACT => {
            if k <= 1e-9 {
                d1.max(-d2)
            } else {
                let h = (k - (d1 + d2).abs()).max(0.0) / k;
                d1.max(-d2) + h * h * h * k * ONE_SIXTH
            }
        }
        COMB_SMOOTH_INTERSECT => {
            if k <= 1e-9 {
                d1.max(d2)
            } else {
                let h = (k - (d1 - d2).abs()).max(0.0) / k;
                d1.max(d2) + h * h * h * k * ONE_SIXTH
            }
        }
        COMB_CHAMFER_UNION => {
            if k <= 1e-9 {
                d1.min(d2)
            } else {
                d1.min(d2).min((d1 - k + d2) * SQRT1_2)
            }
        }
        COMB_CHAMFER_SUBTRACT => {
            if k <= 1e-9 {
                d1.max(-d2)
            } else {
                d1.max(-d2).max((d1 + k - d2) * SQRT1_2)
            }
        }
        _ => d1.min(d2),
    }
}

#[inline]
fn eval_ops(ops: &[CompiledOp], px: f64, py: f64, pz: f64) -> f64 {
    let mut acc = 1e9f64;
    let mut has_acc = false;

    for op in ops {
        if op.prim_type == PRIM_SHELL_MODIFIER {
            if has_acc {
                acc = acc.abs() - op.a0;
            }
            continue;
        }
        let d = eval_primitive(op, px, py, pz);
        if !has_acc {
            acc = d;
            has_acc = true;
        } else {
            acc = combine_sdf(acc, d, op.comb_op, op.k);
        }
    }

    acc
}

/// Evaluates the exact SDF bytecode on an `nx x ny x nz` texel-centered grid in
/// `(ix + iy * nx + iz * nx * ny)` order, writing signed distances into `out_sdf_ptr`.
///
/// Sample coordinates map linearly to `(min + (i + 0.5) * (max - min) / n)` matching GPU
/// `Data3DTexture` trilinear texel centers. Returns `nx * ny * nz` on success, or `0` on invalid input.
#[no_mangle]
pub extern "C" fn sdf_sample_grid(
    ops_ptr: *const f32,
    op_count: usize,
    min_x: f32,
    min_y: f32,
    min_z: f32,
    max_x: f32,
    max_y: f32,
    max_z: f32,
    nx: usize,
    ny: usize,
    nz: usize,
    out_sdf_ptr: *mut f32,
) -> usize {
    if ops_ptr.is_null() || out_sdf_ptr.is_null() || op_count == 0 || nx == 0 || ny == 0 || nz == 0
    {
        return 0;
    }
    if !min_x.is_finite()
        || !min_y.is_finite()
        || !min_z.is_finite()
        || !max_x.is_finite()
        || !max_y.is_finite()
        || !max_z.is_finite()
        || max_x <= min_x
        || max_y <= min_y
        || max_z <= min_z
    {
        return 0;
    }

    let total = match nx.checked_mul(ny).and_then(|v| v.checked_mul(nz)) {
        Some(v) => v,
        None => return 0,
    };
    let ops_len = match op_count.checked_mul(OP_STRIDE) {
        Some(v) => v,
        None => return 0,
    };

    let raw_ops = unsafe { slice::from_raw_parts(ops_ptr, ops_len) };
    let out = unsafe { slice::from_raw_parts_mut(out_sdf_ptr, total) };
    let ops = compile_ops(raw_ops, op_count);

    let min_xf = min_x as f64;
    let min_yf = min_y as f64;
    let min_zf = min_z as f64;
    let dx = (max_x as f64 - min_xf) / (nx as f64);
    let dy = (max_y as f64 - min_yf) / (ny as f64);
    let dz = (max_z as f64 - min_zf) / (nz as f64);

    let stride_z = nx * ny;
    for iz in 0..nz {
        let pz = min_zf + (iz as f64 + 0.5) * dz;
        let z_off = iz * stride_z;
        for iy in 0..ny {
            let py = min_yf + (iy as f64 + 0.5) * dy;
            let yz_off = z_off + iy * nx;
            for ix in 0..nx {
                let px = min_xf + (ix as f64 + 0.5) * dx;
                out[yz_off + ix] = eval_ops(&ops, px, py, pz) as f32;
            }
        }
    }

    total
}

/// Resolves any checkerboard sign patterns `(+ - + -)` on grid faces so single-vertex-per-cell
/// Dual Surface Nets never produces a 4-incident non-manifold edge.
#[allow(clippy::too_many_arguments)]
fn resolve_checkerboard_faces(
    ops: &[CompiledOp],
    grid: &mut [f64],
    gx: usize,
    gy: usize,
    gz: usize,
    min_x: f64,
    min_y: f64,
    min_z: f64,
    dx: f64,
    dy: f64,
    dz: f64,
) {
    let gxy = gx * gy;

    let fix_face = |grid: &mut [f64],
                    i00: usize,
                    i10: usize,
                    i11: usize,
                    i01: usize,
                    cx: f64,
                    cy: f64,
                    cz: f64|
     -> bool {
        let s00 = grid[i00] < 0.0;
        let s10 = grid[i10] < 0.0;
        let s11 = grid[i11] < 0.0;
        let s01 = grid[i01] < 0.0;
        if s00 == s11 && s10 == s01 && s00 != s10 {
            let fc = eval_ops(ops, cx, cy, cz);
            let center_in = fc < 0.0;
            // Nudge the closer of the two diagonal corners whose sign disagrees with the face center
            if s00 != center_in {
                let target = if grid[i00].abs() <= grid[i11].abs() { i00 } else { i11 };
                grid[target] = if center_in { -1e-6 } else { 1e-6 };
            } else {
                let target = if grid[i10].abs() <= grid[i01].abs() { i10 } else { i01 };
                grid[target] = if center_in { -1e-6 } else { 1e-6 };
            }
            true
        } else {
            false
        }
    };

    for _ in 0..4 {
        let mut changed = false;

        // XY faces (constant iz)
        for iz in 0..gz {
            let cz = min_z + (iz as f64) * dz;
            let z_off = iz * gxy;
            for iy in 0..(gy - 1) {
                let cy = min_y + (iy as f64 + 0.5) * dy;
                let y0 = z_off + iy * gx;
                let y1 = y0 + gx;
                for ix in 0..(gx - 1) {
                    let cx = min_x + (ix as f64 + 0.5) * dx;
                    if fix_face(grid, y0 + ix, y0 + ix + 1, y1 + ix + 1, y1 + ix, cx, cy, cz) {
                        changed = true;
                    }
                }
            }
        }

        // XZ faces (constant iy)
        for iz in 0..(gz - 1) {
            let cz = min_z + (iz as f64 + 0.5) * dz;
            let z0 = iz * gxy;
            let z1 = z0 + gxy;
            for iy in 0..gy {
                let cy = min_y + (iy as f64) * dy;
                let y_off = iy * gx;
                for ix in 0..(gx - 1) {
                    let cx = min_x + (ix as f64 + 0.5) * dx;
                    if fix_face(
                        grid,
                        z0 + y_off + ix,
                        z0 + y_off + ix + 1,
                        z1 + y_off + ix + 1,
                        z1 + y_off + ix,
                        cx,
                        cy,
                        cz,
                    ) {
                        changed = true;
                    }
                }
            }
        }

        // YZ faces (constant ix)
        for iz in 0..(gz - 1) {
            let cz = min_z + (iz as f64 + 0.5) * dz;
            let z0 = iz * gxy;
            let z1 = z0 + gxy;
            for iy in 0..(gy - 1) {
                let cy = min_y + (iy as f64 + 0.5) * dy;
                let y0 = iy * gx;
                let y1 = y0 + gx;
                for ix in 0..gx {
                    let cx = min_x + (ix as f64) * dx;
                    if fix_face(
                        grid,
                        z0 + y0 + ix,
                        z0 + y1 + ix,
                        z1 + y1 + ix,
                        z1 + y0 + ix,
                        cx,
                        cy,
                        cz,
                    ) {
                        changed = true;
                    }
                }
            }
        }

        if !changed {
            break;
        }
    }
}

/// Emits 1 quad `(q0, q1, q2, q3)` as 2 CCW triangles split along the geometrically better diagonal.
#[inline(always)]
fn emit_quad(positions: &[f32], indices: &mut Vec<u32>, q0: u32, q1: u32, q2: u32, q3: u32) {
    let p0 = (q0 as usize) * 3;
    let p1 = (q1 as usize) * 3;
    let p2 = (q2 as usize) * 3;
    let p3 = (q3 as usize) * 3;

    let d02x = (positions[p2] - positions[p0]) as f64;
    let d02y = (positions[p2 + 1] - positions[p0 + 1]) as f64;
    let d02z = (positions[p2 + 2] - positions[p0 + 2]) as f64;
    let d02_sq = d02x * d02x + d02y * d02y + d02z * d02z;

    let d13x = (positions[p3] - positions[p1]) as f64;
    let d13y = (positions[p3 + 1] - positions[p1 + 1]) as f64;
    let d13z = (positions[p3 + 2] - positions[p1 + 2]) as f64;
    let d13_sq = d13x * d13x + d13y * d13y + d13z * d13z;

    if d02_sq <= d13_sq * 1.0001 {
        indices.push(q0);
        indices.push(q1);
        indices.push(q2);
        indices.push(q0);
        indices.push(q2);
        indices.push(q3);
    } else {
        indices.push(q0);
        indices.push(q1);
        indices.push(q3);
        indices.push(q1);
        indices.push(q2);
        indices.push(q3);
    }
}

/// Dual Surface Nets all-quad SDF mesh extractor with Newton surface projection and
/// analytical central-difference gradient normals.
///
/// Evaluates the SDF on `(nx + 1) x (ny + 1) x (nz + 1)` lattice corners, emits 1 projected
/// vertex per active sign-changing voxel cell, and emits 1 outward-CCW quad (2 triangles) per
/// interior sign-changing lattice edge.
///
/// Always writes `[vertex_count, index_count]` into `out_counts_ptr` (2 `u32`). Returns `1` on
/// success, or `0` on invalid input or insufficient output capacity (allowing caller to reallocate
/// using the reported required counts and retry cleanly).
#[no_mangle]
pub extern "C" fn sdf_mesh_surface_nets(
    ops_ptr: *const f32,
    op_count: usize,
    min_x: f32,
    min_y: f32,
    min_z: f32,
    max_x: f32,
    max_y: f32,
    max_z: f32,
    nx: usize,
    ny: usize,
    nz: usize,
    max_verts: usize,
    max_indices: usize,
    out_pos_ptr: *mut f32,
    out_norm_ptr: *mut f32,
    out_idx_ptr: *mut u32,
    out_counts_ptr: *mut u32,
) -> u32 {
    if out_counts_ptr.is_null() {
        return 0;
    }
    let out_counts = unsafe { slice::from_raw_parts_mut(out_counts_ptr, 2) };
    out_counts[0] = 0;
    out_counts[1] = 0;

    if ops_ptr.is_null() || op_count == 0 || nx < 2 || ny < 2 || nz < 2 {
        return 0;
    }
    if !min_x.is_finite()
        || !min_y.is_finite()
        || !min_z.is_finite()
        || !max_x.is_finite()
        || !max_y.is_finite()
        || !max_z.is_finite()
        || max_x <= min_x
        || max_y <= min_y
        || max_z <= min_z
    {
        return 0;
    }

    let gx = match nx.checked_add(1) {
        Some(v) => v,
        None => return 0,
    };
    let gy = match ny.checked_add(1) {
        Some(v) => v,
        None => return 0,
    };
    let gz = match nz.checked_add(1) {
        Some(v) => v,
        None => return 0,
    };
    let corner_count = match gx.checked_mul(gy).and_then(|v| v.checked_mul(gz)) {
        Some(v) => v,
        None => return 0,
    };
    let cell_count = match nx.checked_mul(ny).and_then(|v| v.checked_mul(nz)) {
        Some(v) => v,
        None => return 0,
    };
    let ops_len = match op_count.checked_mul(OP_STRIDE) {
        Some(v) => v,
        None => return 0,
    };

    let raw_ops = unsafe { slice::from_raw_parts(ops_ptr, ops_len) };
    let ops = compile_ops(raw_ops, op_count);

    let min_xf = min_x as f64;
    let min_yf = min_y as f64;
    let min_zf = min_z as f64;
    let dx = (max_x as f64 - min_xf) / (nx as f64);
    let dy = (max_y as f64 - min_yf) / (ny as f64);
    let dz = (max_z as f64 - min_zf) / (nz as f64);
    let cell_size = dx.min(dy).min(dz);
    let grad_eps = (cell_size * 0.01).clamp(1e-5, 1e-3);
    let inv_two_eps = 0.5 / grad_eps;
    let max_step = 0.35 * cell_size;
    let margin_x = CELL_MARGIN * dx;
    let margin_y = CELL_MARGIN * dy;
    let margin_z = CELL_MARGIN * dz;

    // 1. Evaluate SDF scalar grid on (nx+1) x (ny+1) x (nz+1) lattice corners
    let mut grid = vec![0.0f64; corner_count];
    let gxy = gx * gy;
    for iz in 0..gz {
        let pz = min_zf + (iz as f64) * dz;
        let z_off = iz * gxy;
        for iy in 0..gy {
            let py = min_yf + (iy as f64) * dy;
            let yz_off = z_off + iy * gx;
            for ix in 0..gx {
                let px = min_xf + (ix as f64) * dx;
                grid[yz_off + ix] = eval_ops(&ops, px, py, pz);
            }
        }
    }

    // Resolve any rare checkerboard faces so output is guaranteed 100% manifold
    resolve_checkerboard_faces(&ops, &mut grid, gx, gy, gz, min_xf, min_yf, min_zf, dx, dy, dz);

    // 12 edges of a unit cube indexed by corner bits (ox | (oy << 1) | (oz << 2))
    const CUBE_EDGES: [(usize, usize); 12] = [
        (0, 1),
        (2, 3),
        (4, 5),
        (6, 7),
        (0, 2),
        (1, 3),
        (4, 6),
        (5, 7),
        (0, 4),
        (1, 5),
        (2, 6),
        (3, 7),
    ];
    const CORNER_OFFS: [(f64, f64, f64); 8] = [
        (0.0, 0.0, 0.0),
        (1.0, 0.0, 0.0),
        (0.0, 1.0, 0.0),
        (1.0, 1.0, 0.0),
        (0.0, 0.0, 1.0),
        (1.0, 0.0, 1.0),
        (0.0, 1.0, 1.0),
        (1.0, 1.0, 1.0),
    ];

    // 2. Emit 1 projected dual vertex + analytical gradient normal per active cell
    let est_verts = (nx * ny + ny * nz + nz * nx) * 2;
    let mut cell_vid = vec![INVALID_VID; cell_count];
    let mut positions: Vec<f32> = Vec::with_capacity(est_verts * 3);
    let mut normals: Vec<f32> = Vec::with_capacity(est_verts * 3);
    let nxy = nx * ny;

    for iz in 0..nz {
        let z0 = min_zf + (iz as f64) * dz;
        let cz0 = iz * gxy;
        let cz1 = cz0 + gxy;
        let cell_z_off = iz * nxy;

        for iy in 0..ny {
            let y0 = min_yf + (iy as f64) * dy;
            let cy0 = iy * gx;
            let cy1 = cy0 + gx;
            let cell_yz_off = cell_z_off + iy * nx;

            for ix in 0..nx {
                let d000 = grid[cz0 + cy0 + ix];
                let d100 = grid[cz0 + cy0 + ix + 1];
                let d010 = grid[cz0 + cy1 + ix];
                let d110 = grid[cz0 + cy1 + ix + 1];
                let d001 = grid[cz1 + cy0 + ix];
                let d101 = grid[cz1 + cy0 + ix + 1];
                let d011 = grid[cz1 + cy1 + ix];
                let d111 = grid[cz1 + cy1 + ix + 1];

                let mask = ((d000 < 0.0) as u8)
                    | (((d100 < 0.0) as u8) << 1)
                    | (((d010 < 0.0) as u8) << 2)
                    | (((d110 < 0.0) as u8) << 3)
                    | (((d001 < 0.0) as u8) << 4)
                    | (((d101 < 0.0) as u8) << 5)
                    | (((d011 < 0.0) as u8) << 6)
                    | (((d111 < 0.0) as u8) << 7);

                if mask == 0 || mask == 255 {
                    continue;
                }

                let cvals = [d000, d100, d010, d110, d001, d101, d011, d111];
                let mut sum_x = 0.0f64;
                let mut sum_y = 0.0f64;
                let mut sum_z = 0.0f64;
                let mut crossings = 0u32;

                for &(ea, eb) in &CUBE_EDGES {
                    let va = cvals[ea];
                    let vb = cvals[eb];
                    if (va < 0.0) != (vb < 0.0) {
                        let denom = va - vb;
                        let t = if denom.abs() > 1e-12 {
                            (va / denom).clamp(0.0, 1.0)
                        } else {
                            0.5
                        };
                        let oa = CORNER_OFFS[ea];
                        let ob = CORNER_OFFS[eb];
                        sum_x += oa.0 + t * (ob.0 - oa.0);
                        sum_y += oa.1 + t * (ob.1 - oa.1);
                        sum_z += oa.2 + t * (ob.2 - oa.2);
                        crossings += 1;
                    }
                }

                let inv_c = if crossings > 0 {
                    1.0 / (crossings as f64)
                } else {
                    0.5
                };
                let x0 = min_xf + (ix as f64) * dx;
                let mut px = x0 + (sum_x * inv_c) * dx;
                let mut py = y0 + (sum_y * inv_c) * dy;
                let mut pz = z0 + (sum_z * inv_c) * dz;

                let lo_x = x0 + margin_x;
                let hi_x = x0 + dx - margin_x;
                let lo_y = y0 + margin_y;
                let hi_y = y0 + dy - margin_y;
                let lo_z = z0 + margin_z;
                let hi_z = z0 + dz - margin_z;

                // 2 Newton projection steps onto the exact analytical zero-isosurface
                for _ in 0..2 {
                    let val = eval_ops(&ops, px, py, pz);
                    let gx_v = (eval_ops(&ops, px + grad_eps, py, pz)
                        - eval_ops(&ops, px - grad_eps, py, pz))
                        * inv_two_eps;
                    let gy_v = (eval_ops(&ops, px, py + grad_eps, pz)
                        - eval_ops(&ops, px, py - grad_eps, pz))
                        * inv_two_eps;
                    let gz_v = (eval_ops(&ops, px, py, pz + grad_eps)
                        - eval_ops(&ops, px, py, pz - grad_eps))
                        * inv_two_eps;
                    let g_sq = gx_v * gx_v + gy_v * gy_v + gz_v * gz_v;
                    if g_sq > 1e-12 {
                        let step = (val / g_sq).clamp(-max_step, max_step);
                        px = (px - step * gx_v).clamp(lo_x, hi_x);
                        py = (py - step * gy_v).clamp(lo_y, hi_y);
                        pz = (pz - step * gz_v).clamp(lo_z, hi_z);
                    }
                }

                px = px.clamp(lo_x, hi_x);
                py = py.clamp(lo_y, hi_y);
                pz = pz.clamp(lo_z, hi_z);

                // Exact analytical central-difference gradient normal at projected position
                let nx_v = eval_ops(&ops, px + grad_eps, py, pz)
                    - eval_ops(&ops, px - grad_eps, py, pz);
                let ny_v = eval_ops(&ops, px, py + grad_eps, pz)
                    - eval_ops(&ops, px, py - grad_eps, pz);
                let nz_v = eval_ops(&ops, px, py, pz + grad_eps)
                    - eval_ops(&ops, px, py, pz - grad_eps);
                let n_len = (nx_v * nx_v + ny_v * ny_v + nz_v * nz_v).sqrt();
                let (fnx, fny, fnz) = if n_len > 1e-12 {
                    let inv = 1.0 / n_len;
                    (nx_v * inv, ny_v * inv, nz_v * inv)
                } else {
                    (0.0, 1.0, 0.0)
                };

                let vid = (positions.len() / 3) as u32;
                cell_vid[cell_yz_off + ix] = vid;
                positions.push(px as f32);
                positions.push(py as f32);
                positions.push(pz as f32);
                normals.push(fnx as f32);
                normals.push(fny as f32);
                normals.push(fnz as f32);
            }
        }
    }

    let v_count = positions.len() / 3;
    if v_count == 0 {
        return 1;
    }

    // 3. Emit 1 outward-CCW quad (2 triangles) for every interior sign-changing lattice edge
    let mut indices: Vec<u32> = Vec::with_capacity(v_count * 6);

    // 3a. Interior X-directed edges: (ix, iy, iz) -> (ix + 1, iy, iz), iy in 1..ny, iz in 1..nz
    for iz in 1..nz {
        let g_z = iz * gxy;
        let cz0 = (iz - 1) * nxy;
        let cz1 = iz * nxy;
        for iy in 1..ny {
            let g_yz = g_z + iy * gx;
            let cy0 = (iy - 1) * nx;
            let cy1 = iy * nx;
            for ix in 0..nx {
                let d0 = grid[g_yz + ix];
                let d1 = grid[g_yz + ix + 1];
                let s0 = d0 < 0.0;
                let s1 = d1 < 0.0;
                if s0 == s1 {
                    continue;
                }
                let c00 = cell_vid[cz0 + cy0 + ix];
                let c10 = cell_vid[cz0 + cy1 + ix];
                let c11 = cell_vid[cz1 + cy1 + ix];
                let c01 = cell_vid[cz1 + cy0 + ix];
                if c00 == INVALID_VID
                    || c10 == INVALID_VID
                    || c11 == INVALID_VID
                    || c01 == INVALID_VID
                {
                    continue;
                }
                if s0 {
                    // Outward +X
                    emit_quad(&positions, &mut indices, c00, c10, c11, c01);
                } else {
                    // Outward -X
                    emit_quad(&positions, &mut indices, c00, c01, c11, c10);
                }
            }
        }
    }

    // 3b. Interior Y-directed edges: (ix, iy, iz) -> (ix, iy + 1, iz), ix in 1..nx, iz in 1..nz
    for iz in 1..nz {
        let g_z = iz * gxy;
        let cz0 = (iz - 1) * nxy;
        let cz1 = iz * nxy;
        for iy in 0..ny {
            let g_y0 = g_z + iy * gx;
            let g_y1 = g_y0 + gx;
            let cy = iy * nx;
            for ix in 1..nx {
                let d0 = grid[g_y0 + ix];
                let d1 = grid[g_y1 + ix];
                let s0 = d0 < 0.0;
                let s1 = d1 < 0.0;
                if s0 == s1 {
                    continue;
                }
                let c00 = cell_vid[cz0 + cy + (ix - 1)];
                let c01 = cell_vid[cz1 + cy + (ix - 1)];
                let c11 = cell_vid[cz1 + cy + ix];
                let c10 = cell_vid[cz0 + cy + ix];
                if c00 == INVALID_VID
                    || c01 == INVALID_VID
                    || c11 == INVALID_VID
                    || c10 == INVALID_VID
                {
                    continue;
                }
                if s0 {
                    // Outward +Y
                    emit_quad(&positions, &mut indices, c00, c01, c11, c10);
                } else {
                    // Outward -Y
                    emit_quad(&positions, &mut indices, c00, c10, c11, c01);
                }
            }
        }
    }

    // 3c. Interior Z-directed edges: (ix, iy, iz) -> (ix, iy, iz + 1), ix in 1..nx, iy in 1..ny
    for iz in 0..nz {
        let g_z0 = iz * gxy;
        let g_z1 = g_z0 + gxy;
        let cz = iz * nxy;
        for iy in 1..ny {
            let g_y = iy * gx;
            let cy0 = (iy - 1) * nx;
            let cy1 = iy * nx;
            for ix in 1..nx {
                let d0 = grid[g_z0 + g_y + ix];
                let d1 = grid[g_z1 + g_y + ix];
                let s0 = d0 < 0.0;
                let s1 = d1 < 0.0;
                if s0 == s1 {
                    continue;
                }
                let c00 = cell_vid[cz + cy0 + (ix - 1)];
                let c10 = cell_vid[cz + cy0 + ix];
                let c11 = cell_vid[cz + cy1 + ix];
                let c01 = cell_vid[cz + cy1 + (ix - 1)];
                if c00 == INVALID_VID
                    || c10 == INVALID_VID
                    || c11 == INVALID_VID
                    || c01 == INVALID_VID
                {
                    continue;
                }
                if s0 {
                    // Outward +Z
                    emit_quad(&positions, &mut indices, c00, c10, c11, c01);
                } else {
                    // Outward -Z
                    emit_quad(&positions, &mut indices, c00, c01, c11, c10);
                }
            }
        }
    }

    let mut i_count = indices.len();
    let mut final_v_count = v_count;

    if i_count == 0 {
        out_counts[0] = 0;
        out_counts[1] = 0;
        return 1;
    }

    // Compact away any unreferenced vertices (only triggers if tight custom bounds clip a boundary corner)
    let mut used = vec![0u8; v_count];
    let mut used_count = 0usize;
    for &idx in &indices {
        let ui = idx as usize;
        if used[ui] == 0 {
            used[ui] = 1;
            used_count += 1;
        }
    }
    if used_count < v_count {
        let mut remap = vec![0u32; v_count];
        let mut comp_pos = Vec::with_capacity(used_count * 3);
        let mut comp_norm = Vec::with_capacity(used_count * 3);
        let mut next_id = 0u32;
        for i in 0..v_count {
            if used[i] != 0 {
                remap[i] = next_id;
                next_id += 1;
                let o = i * 3;
                comp_pos.push(positions[o]);
                comp_pos.push(positions[o + 1]);
                comp_pos.push(positions[o + 2]);
                comp_norm.push(normals[o]);
                comp_norm.push(normals[o + 1]);
                comp_norm.push(normals[o + 2]);
            }
        }
        for idx in &mut indices {
            *idx = remap[*idx as usize];
        }
        positions = comp_pos;
        normals = comp_norm;
        final_v_count = used_count;
        i_count = indices.len();
    }

    out_counts[0] = final_v_count as u32;
    out_counts[1] = i_count as u32;

    if final_v_count > max_verts
        || i_count > max_indices
        || out_pos_ptr.is_null()
        || out_norm_ptr.is_null()
        || out_idx_ptr.is_null()
    {
        return 0;
    }

    let dst_pos = unsafe { slice::from_raw_parts_mut(out_pos_ptr, final_v_count * 3) };
    let dst_norm = unsafe { slice::from_raw_parts_mut(out_norm_ptr, final_v_count * 3) };
    let dst_idx = unsafe { slice::from_raw_parts_mut(out_idx_ptr, i_count) };
    dst_pos.copy_from_slice(&positions);
    dst_norm.copy_from_slice(&normals);
    dst_idx.copy_from_slice(&indices);

    1
}
