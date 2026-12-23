// Generated from smp/inflate.smp by smp/embed.mjs. Do not edit.
#![allow(dead_code, unused_parens, unused_mut, unused_comparisons, unused_unsafe)]


fn entry(kind: u32, value: u32, extra: u32, len: u32) -> u32 {
    return (((value.wrapping_shl(16) | kind.wrapping_shl(8)) | extra.wrapping_shl(4)) | len);
}

fn length_entry(s: u32, len: u32) -> u32 {
    if (s < 256) {
        return entry(0, s, 0, len);
    }
    if (s == 256) {
        return entry(2, 0, 0, len);
    }
    if (s < 265) {
        return entry(1, (s - 254), 0, len);
    }
    if (s == 285) {
        return entry(1, 258, 0, len);
    }
    if (s > 285) {
        return entry(3, 0, 0, 0);
    }
    let e: u32= ((s - 261) / 4);
    return entry(1, (3 + (4 + ((s - 261) % 4)).wrapping_shl(e)), e, len);
}

fn distance_entry(s: u32, len: u32) -> u32 {
    if (s < 4) {
        return entry(1, (s + 1), 0, len);
    }
    if (s > 29) {
        return entry(3, 0, 0, 0);
    }
    let e: u32= ((s - 2) / 2);
    return entry(1, (1 + (2 + (s % 2)).wrapping_shl(e)), e, len);
}

fn build(all: &[u8], from: usize, n: usize, bits: u32, distances: bool, table: &mut [u32], slow: &mut [u32], sorted: &mut [u16]) -> bool {
    let mut count: Vec<u32>= vec![0; (16) as usize];
    let mut next: Vec<u32>= vec![0; (16) as usize];
    let mut place: Vec<u32>= vec![0; (16) as usize];
    {
        let __smp_end = (n);
        if __smp_end > 0 {
            assert!((from) >= 0 && ((from) as usize).checked_add(__smp_end as usize).is_some_and(|hi| hi <= all.len()), "schrimp hoisted bounds check");
        }
        for i in (0)..__smp_end {
            count[(((((*/* @smp-witness id=build#hoist_all kind=HoistedLoopElision span=1718..1731 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { all.get_unchecked(((from + i)) as usize) }) & 15)) as usize)) as usize] += 1;
        }
    }
    count[(0) as usize] = 0;
    let mut code: u32= 0;
    let mut used: u32= 0;
    for l in (1)..(16) {
        code = ((code + count[((l - 1)) as usize]) * 2);
        if ((code + count[(l) as usize]) > ((1) as u32).wrapping_shl(((l) as u32))) {
            return false;
        }
        next[(l) as usize] = code;
        place[(l) as usize] = used;
        slow[(l) as usize] = code;
        slow[((16 + l)) as usize] = count[(l) as usize];
        slow[((32 + l)) as usize] = used;
        used += count[(l) as usize];
    }
    let size: usize= ((1) as usize).wrapping_shl(bits);
    {
        let __smp_end = (size);
        if __smp_end > 0 {
            assert!((__smp_end as usize) <= table.len(), "schrimp hoisted bounds check");
        }
        for i in (0)..__smp_end {
            /* @smp-witness id=build#hoist_table kind=HoistedLoopElision span=2168..2176 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { *table.get_unchecked_mut((i) as usize) = 768; }
        }
    }
    {
        let __smp_end = (n);
        if __smp_end > 0 {
            assert!((from) >= 0 && ((from) as usize).checked_add(__smp_end as usize).is_some_and(|hi| hi <= all.len()), "schrimp hoisted bounds check");
        }
        for i in (0)..__smp_end {
            let l: u32= (((*/* @smp-witness id=build#hoist_all kind=HoistedLoopElision span=2221..2234 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { all.get_unchecked(((from + i)) as usize) })) as u32);
            if (l > 0) {
                let c: u32= next[(((l) as usize)) as usize];
                next[(((l) as usize)) as usize] = (c + 1);
                sorted[(((place[(((l) as usize)) as usize]) as usize)) as usize] = ((i) as u16);
                place[(((l) as usize)) as usize] += 1;
                if (l <= bits) {
                    let e: u32= (if distances { distance_entry(((i) as u32), l) } else { length_entry(((i) as u32), l) });
                    let mut at: usize= ((c.reverse_bits().wrapping_shr((32 - l))) as usize);
                    let step: usize= ((1) as usize).wrapping_shl(l);
                    while (at < size) {
                        table[(at) as usize] = e;
                        at += step;
                    }
                }
            }
        }
    }
    return true;
}

fn slow_symbol(acc: u64, bits: u32, slow: &[u32], sorted: &[u16]) -> u32 {
    let mut l: u32= (bits + 1);
    while (l < 16) {
        let c: u32= ((acc) as u32).reverse_bits().wrapping_shr((32 - l));
        let first: u32= slow[(((l) as usize)) as usize];
        if ((c >= first) && ((c - first) < slow[((((16 + l)) as usize)) as usize])) {
            return ((((sorted[(((((slow[((((32 + l)) as usize)) as usize] + c) - first)) as usize)) as usize]) as u32) * 16) + l);
        }
        l += 1;
    }
    return 0;
}

fn load64(src: &[u8], at: usize) -> u64 {
    if ((at + 8) <= src.len()) {
        return (((((((((src[(at) as usize]) as u64) | ((src[((at + 1)) as usize]) as u64).wrapping_shl(8)) | ((src[((at + 2)) as usize]) as u64).wrapping_shl(16)) | ((src[((at + 3)) as usize]) as u64).wrapping_shl(24)) | ((src[((at + 4)) as usize]) as u64).wrapping_shl(32)) | ((src[((at + 5)) as usize]) as u64).wrapping_shl(40)) | ((src[((at + 6)) as usize]) as u64).wrapping_shl(48)) | ((src[((at + 7)) as usize]) as u64).wrapping_shl(56));
    }
    let mut v: u64= 0;
    let mut k: usize= 0;
    while (k < 8) {
        if ((at + k) < src.len()) {
            v = (v | ((src[((at + k)) as usize]) as u64).wrapping_shl((8 * ((k) as u32))));
        }
        k += 1;
    }
    return v;
}

fn inflate(src: &[u8], start: usize, end: usize, out: &mut [u8]) -> bool {
    let bit_end: usize= (end * 8);
    let mut pos: usize= (start * 8);
    let mut o: usize= 0;
    let mut lit: Vec<u32>= vec![0; (2048) as usize];
    let mut dist: Vec<u32>= vec![0; (512) as usize];
    let mut lit_slow: Vec<u32>= vec![0; (48) as usize];
    let mut dist_slow: Vec<u32>= vec![0; (48) as usize];
    let mut lit_sorted: Vec<u16>= vec![0; (320) as usize];
    let mut dist_sorted: Vec<u16>= vec![0; (320) as usize];
    let order: Vec<usize>= vec![16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    let mut last: bool= false;
    while (!last) {
        let head: u64= load64(src, (pos / 8)).wrapping_shr((((pos % 8)) as u32));
        last = ((head & 1) == 1);
        let kind: u64= ((head / 2) & 3);
        pos += 3;
        if (kind == 3) {
            return false;
        }
        if (kind == 0) {
            let at: usize= ((pos + 7) / 8);
            if ((at + 4) > end) {
                return false;
            }
            let len: usize= (((src[(at) as usize]) as usize) + (((src[((at + 1)) as usize]) as usize) * 256));
            let inv: usize= (((src[((at + 2)) as usize]) as usize) + (((src[((at + 3)) as usize]) as usize) * 256));
            if ((((len + inv) != 65535) || (((at + 4) + len) > end)) || ((o + len) > out.len())) {
                return false;
            }
            {
                let __smp_end = (len);
                if __smp_end > 0 {
                    assert!((o) >= 0 && ((o) as usize).checked_add(__smp_end as usize).is_some_and(|hi| hi <= out.len()), "schrimp hoisted bounds check");
                }
                for k in (0)..__smp_end {
                    /* @smp-witness id=inflate#hoist_out kind=HoistedLoopElision span=5068..5078 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { *out.get_unchecked_mut(((o + k)) as usize) = src[(((at + 4) + k)) as usize]; }
                }
            }
            o += len;
            pos = (((at + 4) + len) * 8);
        } else {
            let mut lens: Vec<u8>= vec![8; (320) as usize];
            let mut nlit: usize= 288;
            let mut ndist: usize= 30;
            if (kind == 1) {
                for i in (144)..(256) {
                    lens[(i) as usize] = 9;
                }
                for i in (256)..(280) {
                    lens[(i) as usize] = 7;
                }
                for i in (288)..(320) {
                    lens[(i) as usize] = 5;
                }
            } else {
                let h: u64= (head / 8);
                nlit = ((((h & 31)) as usize) + 257);
                ndist = (((((h / 32) & 31)) as usize) + 1);
                let nclen: usize= (((((h / 1024) & 15)) as usize) + 4);
                if ((nlit > 286) || (ndist > 30)) {
                    return false;
                }
                pos += 14;
                let mut clens: Vec<u8>= vec![0; (19) as usize];
                for i in (0)..(nclen) {
                    clens[(order[(i) as usize]) as usize] = (((load64(src, (pos / 8)).wrapping_shr((((pos % 8)) as u32)) & 7)) as u8);
                    pos += 3;
                }
                if (!build(&clens, 0, 19, 7, true, &mut dist, &mut dist_slow, &mut dist_sorted)) {
                    return false;
                }
                let mut i: usize= 0;
                while (i < (nlit + ndist)) {
                    if (pos > bit_end) {
                        return false;
                    }
                    let acc: u64= load64(src, (pos / 8)).wrapping_shr((((pos % 8)) as u32));
                    let s: u32= code_length(acc, &dist_slow, &dist_sorted);
                    if (s == 0) {
                        return false;
                    }
                    let l: u32= (s & 15);
                    let sym: u32= (s / 16);
                    let rest: u64= acc.wrapping_shr(l);
                    pos += ((l) as usize);
                    if (sym < 16) {
                        lens[(i) as usize] = ((sym) as u8);
                        i += 1;
                    } else {
                        let mut v: u8= 0;
                        let mut n: usize= (11 + (((rest & 127)) as usize));
                        if (sym == 16) {
                            if (i == 0) {
                                return false;
                            }
                            v = lens[((i - 1)) as usize];
                            n = (3 + (((rest & 3)) as usize));
                            pos += 2;
                        } else {
                            if (sym == 17) {
                                n = (3 + (((rest & 7)) as usize));
                                pos += 3;
                            } else {
                                pos += 7;
                            }
                        }
                        if ((i + n) > (nlit + ndist)) {
                            return false;
                        }
                        for k in (0)..(n) {
                            lens[((i + k)) as usize] = v;
                        }
                        i += n;
                    }
                }
                if (lens[(256) as usize] == 0) {
                    return false;
                }
            }
            if (!build(&lens, 0, nlit, 11, false, &mut lit, &mut lit_slow, &mut lit_sorted)) {
                return false;
            }
            if (!build(&lens, nlit, ndist, 9, true, &mut dist, &mut dist_slow, &mut dist_sorted)) {
                return false;
            }
            let mut open: bool= true;
            while open {
                if (pos > bit_end) {
                    return false;
                }
                let mut acc: u64= load64(src, (pos / 8)).wrapping_shr((((pos % 8)) as u32));
                let mut e: u32= lit[((((acc & 2047)) as usize)) as usize];
                let mut n: u32= 0;
                while (((e & 768) == 0) && (n < 3)) {
                    if (o >= out.len()) {
                        return false;
                    }
                    out[(o) as usize] = ((e.wrapping_shr(16)) as u8);
                    o += 1;
                    n += 1;
                    acc = acc.wrapping_shr((e & 15));
                    pos += (((e & 15)) as usize);
                    e = lit[((((acc & 2047)) as usize)) as usize];
                }
                if (n < 3) {
                    if ((e & 768) == 768) {
                        let s: u32= slow_symbol(acc, 11, &lit_slow, &lit_sorted);
                        if (s == 0) {
                            return false;
                        }
                        e = length_entry((s / 16), (s & 15));
                    }
                    if (n > 0) {
                        acc = load64(src, (pos / 8)).wrapping_shr((((pos % 8)) as u32));
                    }
                    let kind_of: u32= (e & 768);
                    acc = acc.wrapping_shr((e & 15));
                    pos += (((e & 15)) as usize);
                    if (kind_of == 0) {
                        if (o >= out.len()) {
                            return false;
                        }
                        out[(o) as usize] = ((e.wrapping_shr(16)) as u8);
                        o += 1;
                    } else {
                        if (kind_of == 512) {
                            open = false;
                        } else {
                            if (kind_of == 768) {
                                return false;
                            }
                            let lx: u32= (e.wrapping_shr(4) & 15);
                            let len: usize= (((e.wrapping_shr(16)) as usize) + (((acc & (((1) as u64).wrapping_shl(lx) - 1))) as usize));
                            acc = acc.wrapping_shr(lx);
                            pos += ((lx) as usize);
                            let mut d: u32= dist[((((acc & 511)) as usize)) as usize];
                            if ((d & 768) == 768) {
                                let s: u32= slow_symbol(acc, 9, &dist_slow, &dist_sorted);
                                if (s == 0) {
                                    return false;
                                }
                                d = distance_entry((s / 16), (s & 15));
                                if ((d & 768) == 768) {
                                    return false;
                                }
                            }
                            acc = acc.wrapping_shr((d & 15));
                            let dx: u32= (d.wrapping_shr(4) & 15);
                            let back: usize= (((d.wrapping_shr(16)) as usize) + (((acc & (((1) as u64).wrapping_shl(dx) - 1))) as usize));
                            pos += ((((d & 15) + dx)) as usize);
                            if ((back > o) || ((o + len) > out.len())) {
                                return false;
                            }
                            copy_match(out, o, back, len);
                            o += len;
                        }
                    }
                }
            }
        }
    }
    return ((o == out.len()) && (pos <= bit_end));
}

fn code_length(acc: u64, slow: &[u32], sorted: &[u16]) -> u32 {
    return slow_symbol(acc, 0, slow, sorted);
}

fn copy_match(out: &mut [u8], o: usize, back: usize, len: usize) {
    let from: usize= (o - back);
    for k in (0)..(len) {
        out[((o + k)) as usize] = out[((from + k)) as usize];
    }
}

fn __smp_impl_inflate_raw(src: &[u8], start: usize, out: &mut [u8]) -> u32 {
    if inflate(src, start, src.len(), out) {
        return 1;
    }
    return 0;
}

fn __smp_impl_exr_unzip_block(src: &[u8], out: &mut [u8]) -> u32 {
    if (src.len() < 6) {
        return 0;
    }
    let head: u32= ((((src[(0) as usize]) as u32) * 256) + ((src[(1) as usize]) as u32));
    if ((((head & 3872) != 2048) || (head > 30975)) || ((head % 31) != 0)) {
        return 0;
    }
    let n: usize= out.len();
    let mut t: Vec<u8>= vec![0; (n) as usize];
    if (!inflate(src, 2, (src.len() - 4), &mut t)) {
        return 0;
    }
    let half: usize= ((n + 1) / 2);
    let mut p: u32= 128;
    for i in (0)..(half) {
        p = (((p + ((t[(i) as usize]) as u32)) + 128) & 255);
        out[((2 * i)) as usize] = ((p) as u8);
    }
    for i in (0)..((n / 2)) {
        p = (((p + ((t[((half + i)) as usize]) as u32)) + 128) & 255);
        out[(((2 * i) + 1)) as usize] = ((p) as u8);
    }
    return 1;
}

#[unsafe(no_mangle)]
pub extern "C" fn inflate_raw(src_ptr: *const u8, src_len: usize, start: usize, out_ptr: *mut u8, out_len: usize) -> u32 {
    let src = if src_len == 0 { &[] } else { assert!(!src_ptr.is_null() && (src_ptr as usize) % std::mem::align_of::<u8>() == 0 && src_len <= (isize::MAX as usize) / std::mem::size_of::<u8>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_src kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts(src_ptr, src_len) } };
    let out = if out_len == 0 { &mut [] } else { assert!(!out_ptr.is_null() && (out_ptr as usize) % std::mem::align_of::<u8>() == 0 && out_len <= (isize::MAX as usize) / std::mem::size_of::<u8>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_out kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts_mut(out_ptr, out_len) } };
    __smp_impl_inflate_raw(src, start, out)
}

#[unsafe(no_mangle)]
pub extern "C" fn exr_unzip_block(src_ptr: *const u8, src_len: usize, out_ptr: *mut u8, out_len: usize) -> u32 {
    let src = if src_len == 0 { &[] } else { assert!(!src_ptr.is_null() && (src_ptr as usize) % std::mem::align_of::<u8>() == 0 && src_len <= (isize::MAX as usize) / std::mem::size_of::<u8>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_src kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts(src_ptr, src_len) } };
    let out = if out_len == 0 { &mut [] } else { assert!(!out_ptr.is_null() && (out_ptr as usize) % std::mem::align_of::<u8>() == 0 && out_len <= (isize::MAX as usize) / std::mem::size_of::<u8>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_out kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts_mut(out_ptr, out_len) } };
    __smp_impl_exr_unzip_block(src, out)
}
