// Generated from smp/geometry_utils.smp by smp/embed.mjs. Do not edit.
#![allow(dead_code, unused_parens, unused_mut, unused_comparisons, unused_unsafe)]

fn trunc_f64(x: f64) -> f64 { x.trunc() }
fn sqrt_f64(x: f64) -> f64 { x.sqrt() }

fn inv_len(x: f64, y: f64, z: f64) -> f64 {
    let l: f64= sqrt_f64((((x * x) + (y * y)) + (z * z)));
    if (l > 0.0) {
        return (1.0 / l);
    }
    return 1.0;
}

fn mix(h: u64, v: f64) -> u64 {
    let x: u64= (h ^ v.to_bits()).wrapping_mul(7046029254386353131);
    return (x ^ (x / 4294967296));
}

fn finish(h: u64) -> u32 {
    let a: u64= (h ^ (h / 8589934592)).wrapping_mul(4354685564936845355);
    return (((a ^ (a / 8589934592))) as u32);
}

fn rehash(hashes: &[u32], n: usize, size: usize) -> Vec<u32> {
    let mut t: Vec<u32>= vec![0; (size) as usize];
    let mask: usize= (size - 1);
    {
        let __smp_end = (n);
        if __smp_end > 0 {
            assert!((__smp_end as usize) <= hashes.len(), "schrimp hoisted bounds check");
        }
        for i in (0)..__smp_end {
            let mut s: usize= ((((*/* @smp-witness id=rehash#hoist_hashes kind=HoistedLoopElision span=991..1000 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { hashes.get_unchecked((i) as usize) })) as usize) & mask);
            while (t[(s) as usize] != 0) {
                s = ((s + 1) & mask);
            }
            t[(s) as usize] = (((i) as u32) + 1);
        }
    }
    return t;
}

fn source_of(index: &[u32], i: usize) -> usize {
    if (index.len() > 0) {
        return ((index[(i) as usize]) as usize);
    }
    return i;
}

fn __smp_impl_weld_vertices_f32(data: &[f32], items: &[u32], count: usize, mult: f64, add: f64, index: &[u32], out_index: &mut [u32], out_src: &mut [u32]) -> u32 {
    let mut stride: usize= 0;
    {
        let __smp_end = (items.len());
        if __smp_end > 0 {
            assert!((__smp_end as usize) <= items.len(), "schrimp hoisted bounds check");
        }
        for a in (0)..__smp_end {
            stride += (((*/* @smp-witness id=weld_vertices_f32#hoist_items kind=HoistedLoopElision span=1695..1703 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { items.get_unchecked((a) as usize) })) as usize);
        }
    }
    if (((stride == 0) || (data.len() < (stride * count))) || (out_src.len() < count)) {
        return 0;
    }
    if ((index.len() > 0) && (index.len() != out_index.len())) {
        return 0;
    }
    if ((index.len() == 0) && (out_index.len() > count)) {
        return 0;
    }
    {
        let __smp_end = (index.len());
        if __smp_end > 0 {
            assert!((__smp_end as usize) <= index.len(), "schrimp hoisted bounds check");
        }
        for i in (0)..__smp_end {
            if ((((*/* @smp-witness id=weld_vertices_f32#hoist_index kind=HoistedLoopElision span=1942..1950 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { index.get_unchecked((i) as usize) })) as usize) >= count) {
                return 0;
            }
        }
    }
    let mut key: Vec<f64>= vec![0.0; (stride) as usize];
    let mut keys: Vec<f64>= Vec::new();
    let mut hashes: Vec<u32>= Vec::new();
    let mut remap: Vec<u32>= vec![0; (count) as usize];
    let mut size: usize= 1024;
    let mut table: Vec<u32>= vec![0; (size) as usize];
    let mut next: usize= 0;
    {
        let __smp_end = (out_index.len());
        if __smp_end > 0 {
            assert!((__smp_end as usize) <= out_index.len(), "schrimp hoisted bounds check");
        }
        for i in (0)..__smp_end {
            let v: usize= source_of(index, i);
            let mut merged: u32= remap[(v) as usize];
            if (merged == 0) {
                let mut h: u64= 1469598103934665603;
                let mut block: usize= 0;
                let mut c: usize= 0;
                {
                    let __smp_end = (items.len());
                    if __smp_end > 0 {
                        assert!((__smp_end as usize) <= items.len(), "schrimp hoisted bounds check");
                    }
                    for a in (0)..__smp_end {
                        let item: usize= (((*/* @smp-witness id=weld_vertices_f32#hoist_items kind=HoistedLoopElision span=2555..2563 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { items.get_unchecked((a) as usize) })) as usize);
                        let p: usize= (block + (v * item));
                        {
                            let __smp_end = (item);
                            if __smp_end > 0 {
                                assert!((p) >= 0 && ((p) as usize).checked_add(__smp_end as usize).is_some_and(|hi| hi <= data.len()), "schrimp hoisted bounds check");
                            }
                            for k in (0)..__smp_end {
                                let q: f64= (trunc_f64((((((*/* @smp-witness id=weld_vertices_f32#hoist_data kind=HoistedLoopElision span=2675..2686 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { data.get_unchecked(((p + k)) as usize) })) as f64) * mult) + add)) + 0.0);
                                let qq: f64= (if (q == q) { q } else { 0.5 });
                                key[(c) as usize] = qq;
                                h = mix(h, qq);
                                c += 1;
                            }
                        }
                        block += (count * item);
                    }
                }
                let h32: u32= finish(h);
                let mut s: usize= (((h32) as usize) & (size - 1));
                let mut open: bool= true;
                while open {
                    let e: u32= table[(s) as usize];
                    if (e == 0) {
                        for k in (0)..(stride) {
                            keys.push(key[(k) as usize]);
                        }
                        hashes.push(h32);
                        out_src[(next) as usize] = ((v) as u32);
                        next += 1;
                        merged = ((next) as u32);
                        table[(s) as usize] = merged;
                        open = false;
                        if ((next * 2) > size) {
                            size = (size * 4);
                            table = rehash(&hashes, next, size);
                        }
                    } else {
                        let id: usize= (((e - 1)) as usize);
                        let mut same: bool= (hashes[(id) as usize] == h32);
                        if same {
                            let ob: usize= (id * stride);
                            for k in (0)..(stride) {
                                if (keys[((ob + k)) as usize] != key[(k) as usize]) {
                                    same = false;
                                    break;
                                }
                            }
                        }
                        if same {
                            merged = e;
                            open = false;
                        } else {
                            s = ((s + 1) & (size - 1));
                        }
                    }
                }
                remap[(v) as usize] = merged;
            }
            /* @smp-witness id=weld_vertices_f32#hoist_out_index kind=HoistedLoopElision span=3822..3834 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { *out_index.get_unchecked_mut((i) as usize) = (merged - 1); }
        }
    }
    return ((next) as u32);
}

fn __smp_impl_creased_normals_f32(pos: &[f32], crease_dot: f64, hash_mult: f64, out_n: &mut [f32]) -> u32 {
    let verts: usize= (pos.len() / 3);
    let faces: usize= (verts / 3);
    if ((out_n.len() < (verts * 3)) || ((faces * 3) != verts)) {
        return 0;
    }
    let mut fnrm: Vec<f64>= vec![0.0; ((faces * 3)) as usize];
    for f in (0)..(faces) {
        let p: usize= (9 * f);
        let bx: f64= ((pos[((p + 3)) as usize]) as f64);
        let by: f64= ((pos[((p + 4)) as usize]) as f64);
        let bz: f64= ((pos[((p + 5)) as usize]) as f64);
        let v1x: f64= (((pos[((p + 6)) as usize]) as f64) - bx);
        let v1y: f64= (((pos[((p + 7)) as usize]) as f64) - by);
        let v1z: f64= (((pos[((p + 8)) as usize]) as f64) - bz);
        let v2x: f64= (((pos[(p) as usize]) as f64) - bx);
        let v2y: f64= (((pos[((p + 1)) as usize]) as f64) - by);
        let v2z: f64= (((pos[((p + 2)) as usize]) as f64) - bz);
        let nx: f64= ((v1y * v2z) - (v1z * v2y));
        let ny: f64= ((v1z * v2x) - (v1x * v2z));
        let nz: f64= ((v1x * v2y) - (v1y * v2x));
        let il: f64= inv_len(nx, ny, nz);
        fnrm[((3 * f)) as usize] = (nx * il);
        fnrm[(((3 * f) + 1)) as usize] = (ny * il);
        fnrm[(((3 * f) + 2)) as usize] = (nz * il);
    }
    let mut size: usize= 1024;
    let mut table: Vec<u32>= vec![0; (size) as usize];
    let mut ids: Vec<u32>= vec![0; (verts) as usize];
    let mut quant: Vec<f64>= Vec::new();
    let mut hashes: Vec<u32>= Vec::new();
    let mut n: usize= 0;
    for i in (0)..(verts) {
        let qx: f64= (trunc_f64((((pos[((3 * i)) as usize]) as f64) * hash_mult)) + 0.0);
        let qy: f64= (trunc_f64((((pos[(((3 * i) + 1)) as usize]) as f64) * hash_mult)) + 0.0);
        let qz: f64= (trunc_f64((((pos[(((3 * i) + 2)) as usize]) as f64) * hash_mult)) + 0.0);
        let h32: u32= finish(mix(mix(mix(1469598103934665603, qx), qy), qz));
        let mut s: usize= (((h32) as usize) & (size - 1));
        let mut open: bool= true;
        while open {
            let e: u32= table[(s) as usize];
            if (e == 0) {
                quant.push(qx);
                quant.push(qy);
                quant.push(qz);
                hashes.push(h32);
                ids[(i) as usize] = ((n) as u32);
                n += 1;
                table[(s) as usize] = ((n) as u32);
                open = false;
                if ((n * 2) > size) {
                    size = (size * 4);
                    table = rehash(&hashes, n, size);
                }
            } else {
                let q: usize= (3 * (((e - 1)) as usize));
                if (((quant[(q) as usize] == qx) && (quant[((q + 1)) as usize] == qy)) && (quant[((q + 2)) as usize] == qz)) {
                    ids[(i) as usize] = (e - 1);
                    open = false;
                } else {
                    s = ((s + 1) & (size - 1));
                }
            }
        }
    }
    let mut offs: Vec<u32>= vec![0; ((n + 1)) as usize];
    for i in (0)..(verts) {
        offs[((((ids[(i) as usize]) as usize) + 1)) as usize] += 1;
    }
    for i in (0)..(n) {
        offs[((i + 1)) as usize] += offs[(i) as usize];
    }
    let mut cur: Vec<u32>= vec![0; (n) as usize];
    for i in (0)..(n) {
        cur[(i) as usize] = offs[(i) as usize];
    }
    let mut bucket: Vec<f64>= vec![0.0; ((verts * 3)) as usize];
    for i in (0)..(verts) {
        let id: usize= ((ids[(i) as usize]) as usize);
        let b: usize= (3 * ((cur[(id) as usize]) as usize));
        let f: usize= (3 * (i / 3));
        bucket[(b) as usize] = fnrm[(f) as usize];
        bucket[((b + 1)) as usize] = fnrm[((f + 1)) as usize];
        bucket[((b + 2)) as usize] = fnrm[((f + 2)) as usize];
        cur[(id) as usize] += 1;
    }
    for i in (0)..(verts) {
        let f: usize= (3 * (i / 3));
        let nx: f64= fnrm[(f) as usize];
        let ny: f64= fnrm[((f + 1)) as usize];
        let nz: f64= fnrm[((f + 2)) as usize];
        let id: usize= ((ids[(i) as usize]) as usize);
        let mut sx: f64= 0.0;
        let mut sy: f64= 0.0;
        let mut sz: f64= 0.0;
        for k in (((offs[(id) as usize]) as usize))..(((offs[((id + 1)) as usize]) as usize)) {
            let ox: f64= bucket[((3 * k)) as usize];
            let oy: f64= bucket[(((3 * k) + 1)) as usize];
            let oz: f64= bucket[(((3 * k) + 2)) as usize];
            if ((((nx * ox) + (ny * oy)) + (nz * oz)) > crease_dot) {
                sx += ox;
                sy += oy;
                sz += oz;
            }
        }
        let il: f64= inv_len(sx, sy, sz);
        out_n[((3 * i)) as usize] = (((sx * il)) as f32);
        out_n[(((3 * i) + 1)) as usize] = (((sy * il)) as f32);
        out_n[(((3 * i) + 2)) as usize] = (((sz * il)) as f32);
    }
    return ((n) as u32);
}

#[unsafe(no_mangle)]
pub extern "C" fn weld_vertices_f32(data_ptr: *const f32, data_len: usize, items_ptr: *const u32, items_len: usize, count: usize, mult: f64, add: f64, index_ptr: *const u32, index_len: usize, out_index_ptr: *mut u32, out_index_len: usize, out_src_ptr: *mut u32, out_src_len: usize) -> u32 {
    let data = if data_len == 0 { &[] } else { assert!(!data_ptr.is_null() && (data_ptr as usize) % std::mem::align_of::<f32>() == 0 && data_len <= (isize::MAX as usize) / std::mem::size_of::<f32>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_data kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts(data_ptr, data_len) } };
    let items = if items_len == 0 { &[] } else { assert!(!items_ptr.is_null() && (items_ptr as usize) % std::mem::align_of::<u32>() == 0 && items_len <= (isize::MAX as usize) / std::mem::size_of::<u32>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_items kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts(items_ptr, items_len) } };
    let index = if index_len == 0 { &[] } else { assert!(!index_ptr.is_null() && (index_ptr as usize) % std::mem::align_of::<u32>() == 0 && index_len <= (isize::MAX as usize) / std::mem::size_of::<u32>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_index kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts(index_ptr, index_len) } };
    let out_index = if out_index_len == 0 { &mut [] } else { assert!(!out_index_ptr.is_null() && (out_index_ptr as usize) % std::mem::align_of::<u32>() == 0 && out_index_len <= (isize::MAX as usize) / std::mem::size_of::<u32>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_out_index kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts_mut(out_index_ptr, out_index_len) } };
    let out_src = if out_src_len == 0 { &mut [] } else { assert!(!out_src_ptr.is_null() && (out_src_ptr as usize) % std::mem::align_of::<u32>() == 0 && out_src_len <= (isize::MAX as usize) / std::mem::size_of::<u32>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_out_src kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts_mut(out_src_ptr, out_src_len) } };
    __smp_impl_weld_vertices_f32(data, items, count, mult, add, index, out_index, out_src)
}

#[unsafe(no_mangle)]
pub extern "C" fn creased_normals_f32(pos_ptr: *const f32, pos_len: usize, crease_dot: f64, hash_mult: f64, out_n_ptr: *mut f32, out_n_len: usize) -> u32 {
    let pos = if pos_len == 0 { &[] } else { assert!(!pos_ptr.is_null() && (pos_ptr as usize) % std::mem::align_of::<f32>() == 0 && pos_len <= (isize::MAX as usize) / std::mem::size_of::<f32>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_pos kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts(pos_ptr, pos_len) } };
    let out_n = if out_n_len == 0 { &mut [] } else { assert!(!out_n_ptr.is_null() && (out_n_ptr as usize) % std::mem::align_of::<f32>() == 0 && out_n_len <= (isize::MAX as usize) / std::mem::size_of::<f32>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_out_n kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts_mut(out_n_ptr, out_n_len) } };
    __smp_impl_creased_normals_f32(pos, crease_dot, hash_mult, out_n)
}
