// Generated from smp/exr.smp by smp/embed.mjs. Do not edit.
#![allow(dead_code, unused_parens, unused_mut, unused_comparisons, unused_unsafe)]


fn to_half(v: f32) -> u32 {
    let bits: u32= v.to_bits();
    let sign: u32= (bits.wrapping_shr(16) & 32768);
    let a: u32= (bits & 2147483647);
    if (a > 2139095040) {
        return 32256;
    }
    if (a > 1199562752) {
        return (sign | 31743);
    }
    if (a >= 947912704) {
        return (sign | (a - 939524096).wrapping_shr(13));
    }
    return (sign | (((v.abs() * 16777216.0)) as u32));
}

fn from_half(h: u32) -> u32 {
    let sign: u32= (h & 32768).wrapping_shl(16);
    let e: u32= (h.wrapping_shr(10) & 31);
    let m: u32= (h & 1023);
    if (e == 31) {
        if (m > 0) {
            return 2143289344;
        }
        return (sign | 2139095040);
    }
    if (e == 0) {
        return (sign | (((m) as f32) / 16777216.0).to_bits());
    }
    return ((sign | (e + 112).wrapping_shl(23)) | m.wrapping_shl(13));
}

fn channel(c: usize) -> usize {
    return (3 - c);
}

fn __smp_impl_exr_block_f32(src: &[f32], width: usize, half: u32, mode: u32, out: &mut [u8], clamped: &mut [u32]) -> u32 {
    let row: usize= (width * 4);
    if ((row == 0) || ((src.len() % row) != 0)) {
        return 0;
    }
    let lines: usize= (src.len() / row);
    let step: usize= (if (half == 1) { 1 } else { 2 });
    let mut px: Vec<u16>= vec![0; ((src.len() * step)) as usize];
    let mut over: u32= 0;
    for y in (0)..(lines) {
        let from: usize= (((lines - 1) - y) * row);
        for c in (0)..(4) {
            let s: usize= (from + channel(c));
            let d: usize= ((((y * 4) + c) * width) * step);
            if (step == 1) {
                for x in (0)..(width) {
                    let v: f32= src[((s + (x * 4))) as usize];
                    if (v.abs() > 65504.0) {
                        over += 1;
                    }
                    px[((d + x)) as usize] = ((to_half(v)) as u16);
                }
            } else {
                for x in (0)..(width) {
                    let b: u32= src[((s + (x * 4))) as usize].to_bits();
                    px[((d + (x * 2))) as usize] = ((b) as u16);
                    px[(((d + (x * 2)) + 1)) as usize] = ((b.wrapping_shr(16)) as u16);
                }
            }
        }
    }
    clamped[(0) as usize] = (clamped[(0) as usize] + over);
    return pack(&px, width, lines, step, mode, out);
}

fn __smp_impl_exr_block_f16(src: &[u16], width: usize, half: u32, mode: u32, out: &mut [u8], clamped: &mut [u32]) -> u32 {
    let row: usize= (width * 4);
    if ((row == 0) || ((src.len() % row) != 0)) {
        return 0;
    }
    let lines: usize= (src.len() / row);
    let step: usize= (if (half == 1) { 1 } else { 2 });
    let mut px: Vec<u16>= vec![0; ((src.len() * step)) as usize];
    let mut over: u32= 0;
    for y in (0)..(lines) {
        let from: usize= (((lines - 1) - y) * row);
        for c in (0)..(4) {
            let s: usize= (from + channel(c));
            let d: usize= ((((y * 4) + c) * width) * step);
            if (step == 1) {
                for x in (0)..(width) {
                    let mut h: u16= src[((s + (x * 4))) as usize];
                    if ((h & 31744) == 31744) {
                        if ((h & 1023) == 0) {
                            over += 1;
                            h = ((h & 32768) | 31743);
                        } else {
                            h = 32256;
                        }
                    }
                    px[((d + x)) as usize] = h;
                }
            } else {
                for x in (0)..(width) {
                    let b: u32= from_half(((src[((s + (x * 4))) as usize]) as u32));
                    px[((d + (x * 2))) as usize] = ((b) as u16);
                    px[(((d + (x * 2)) + 1)) as usize] = ((b.wrapping_shr(16)) as u16);
                }
            }
        }
    }
    clamped[(0) as usize] = (clamped[(0) as usize] + over);
    return pack(&px, width, lines, step, mode, out);
}

fn pack(px: &[u16], width: usize, lines: usize, step: usize, mode: u32, out: &mut [u8]) -> u32 {
    let n: usize= px.len();
    if (out.len() < (n * 2)) {
        return 0;
    }
    if (mode == 2) {
        return piz(px, width, lines, step, out);
    }
    if (mode == 1) {
        let mut p: u32= 128;
        {
            let __smp_end = (n);
            if __smp_end > 0 {
                assert!((__smp_end as usize) <= out.len(), "schrimp hoisted bounds check");
                assert!((__smp_end as usize) <= px.len(), "schrimp hoisted bounds check");
            }
            for i in (0)..__smp_end {
                let b: u32= ((((*/* @smp-witness id=pack#hoist_px kind=HoistedLoopElision span=3649..3654 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { px.get_unchecked((i) as usize) })) as u32) & 255);
                /* @smp-witness id=pack#hoist_out kind=HoistedLoopElision span=3676..3682 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { *out.get_unchecked_mut((i) as usize) = ((((b + 384) - p)) as u8); }
                p = b;
            }
        }
        {
            let __smp_end = (n);
            if __smp_end > 0 {
                assert!((n) >= 0 && ((n) as usize).checked_add(__smp_end as usize).is_some_and(|hi| hi <= out.len()), "schrimp hoisted bounds check");
                assert!((__smp_end as usize) <= px.len(), "schrimp hoisted bounds check");
            }
            for i in (0)..__smp_end {
                let b: u32= (((*/* @smp-witness id=pack#hoist_px kind=HoistedLoopElision span=3764..3769 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { px.get_unchecked((i) as usize) }).wrapping_shr(8)) as u32);
                /* @smp-witness id=pack#hoist_out kind=HoistedLoopElision span=3800..3810 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { *out.get_unchecked_mut(((n + i)) as usize) = ((((b + 384) - p)) as u8); }
                p = b;
            }
        }
        return (((n * 2)) as u32);
    }
    {
        let __smp_end = (n);
        if __smp_end > 0 {
            assert!((__smp_end as usize) <= px.len(), "schrimp hoisted bounds check");
        }
        for i in (0)..__smp_end {
            out[((2 * i)) as usize] = (((*/* @smp-witness id=pack#hoist_px kind=HoistedLoopElision span=3916..3921 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { px.get_unchecked((i) as usize) })) as u8);
            out[(((2 * i) + 1)) as usize] = (((*/* @smp-witness id=pack#hoist_px kind=HoistedLoopElision span=3950..3955 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { px.get_unchecked((i) as usize) }).wrapping_shr(8)) as u8);
        }
    }
    return (((n * 2)) as u32);
}

fn piz(px: &[u16], width: usize, lines: usize, step: usize, out: &mut [u8]) -> u32 {
    let n: usize= px.len();
    let limit: usize= (n * 2);
    let bpl: usize= (width * step);
    let mut bitmap: Vec<u8>= vec![0; (8192) as usize];
    let mut seen: Vec<u16>= vec![0; (65536) as usize];
    {
        let __smp_end = (n);
        if __smp_end > 0 {
            assert!((__smp_end as usize) <= px.len(), "schrimp hoisted bounds check");
        }
        for i in (0)..__smp_end {
            seen[((((*/* @smp-witness id=piz#hoist_px kind=HoistedLoopElision span=4391..4396 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { px.get_unchecked((i) as usize) })) as usize)) as usize] = 1;
        }
    }
    seen[(0) as usize] = 0;
    let mut lo: usize= 8191;
    let mut hi: usize= 0;
    let mut lut: Vec<u16>= vec![0; (65536) as usize];
    let mut k: u32= 1;
    for i in (0)..(8192) {
        let mut b: u32= 0;
        for j in (0)..(8) {
            if (seen[(((i * 8) + j)) as usize] == 1) {
                b = (b | ((1) as u32).wrapping_shl(((j) as u32)));
                lut[(((i * 8) + j)) as usize] = ((k) as u16);
                k += 1;
            }
        }
        if (b > 0) {
            bitmap[(i) as usize] = ((b) as u8);
            if (i < lo) {
                lo = i;
            }
            hi = i;
        }
    }
    let top: u32= (k - 1);
    let mut buf: Vec<u16>= vec![0; (n) as usize];
    for y in (0)..(lines) {
        for c in (0)..(4) {
            let s: usize= (((y * 4) + c) * bpl);
            let d: usize= (((c * lines) + y) * bpl);
            {
                let __smp_end = (bpl);
                if __smp_end > 0 {
                    assert!((s) >= 0 && ((s) as usize).checked_add(__smp_end as usize).is_some_and(|hi| hi <= px.len()), "schrimp hoisted bounds check");
                }
                for i in (0)..__smp_end {
                    buf[((d + i)) as usize] = lut[((((*/* @smp-witness id=piz#hoist_px kind=HoistedLoopElision span=5095..5104 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { px.get_unchecked(((s + i)) as usize) })) as usize)) as usize];
                }
            }
        }
    }
    for c in (0)..(4) {
        for j in (0)..(step) {
            wavelet(&mut buf, (((c * bpl) * lines) + j), width, step, lines, bpl, (top < 16384));
        }
    }
    let mut at: usize= 4;
    if (lo <= hi) {
        at = (((4 + hi) - lo) + 1);
    }
    if ((at + 24) >= limit) {
        return 0;
    }
    out[(0) as usize] = ((lo) as u8);
    out[(1) as usize] = (((lo / 256)) as u8);
    out[(2) as usize] = ((hi) as u8);
    out[(3) as usize] = (((hi / 256)) as u8);
    if (lo <= hi) {
        for i in (lo)..((hi + 1)) {
            out[(((4 + i) - lo)) as usize] = bitmap[(i) as usize];
        }
    }
    let size: usize= huffman(&buf, (at + 4), limit, out);
    if ((size == 0) || (((at + 4) + size) >= limit)) {
        return 0;
    }
    put32(out, at, ((size) as u32));
    return ((((at + 4) + size)) as u32);
}

fn put32(out: &mut [u8], at: usize, v: u32) {
    out[(at) as usize] = ((v) as u8);
    out[((at + 1)) as usize] = ((v.wrapping_shr(8)) as u8);
    out[((at + 2)) as usize] = ((v.wrapping_shr(16)) as u8);
    out[((at + 3)) as usize] = ((v.wrapping_shr(24)) as u8);
}

fn low(a: u32, b: u32, small: bool) -> u32 {
    if small {
        return ((((((((a) as i16)) as i32) + ((((b) as i16)) as i32)).wrapping_shr(1)) as u32) & 65535);
    }
    let ao: u32= ((a + 32768) & 65535);
    let m: u32= (ao + b).wrapping_shr(1);
    if (ao < b) {
        return ((m + 32768) & 65535);
    }
    return m;
}

fn high(a: u32, b: u32, small: bool) -> u32 {
    if small {
        return (((a + 65536) - b) & 65535);
    }
    return (((((a + 32768) & 65535) + 65536) - b) & 65535);
}

fn wavelet(buf: &mut [u16], j: usize, nx: usize, ox: usize, ny: usize, oy: usize, small: bool) {
    let n: usize= (if (nx > ny) { ny } else { nx });
    let mut p: usize= 1;
    while ((p * 2) <= n) {
        let p2: usize= (p * 2);
        let ox1: usize= (ox * p);
        let oy1: usize= (oy * p);
        let cols: usize= (nx / p2);
        let rows: usize= (ny / p2);
        for r in (0)..(rows) {
            let py: usize= (j + ((r * oy) * p2));
            for q in (0)..(cols) {
                let a: usize= (py + ((q * ox) * p2));
                let v00: u32= ((buf[(a) as usize]) as u32);
                let v01: u32= ((buf[((a + ox1)) as usize]) as u32);
                let v10: u32= ((buf[((a + oy1)) as usize]) as u32);
                let v11: u32= ((buf[(((a + oy1) + ox1)) as usize]) as u32);
                let i00: u32= low(v00, v01, small);
                let i01: u32= high(v00, v01, small);
                let i10: u32= low(v10, v11, small);
                let i11: u32= high(v10, v11, small);
                buf[(a) as usize] = ((low(i00, i10, small)) as u16);
                buf[((a + oy1)) as usize] = ((high(i00, i10, small)) as u16);
                buf[((a + ox1)) as usize] = ((low(i01, i11, small)) as u16);
                buf[(((a + oy1) + ox1)) as usize] = ((high(i01, i11, small)) as u16);
            }
            if ((nx & p) > 0) {
                let a: usize= (py + ((cols * ox) * p2));
                let v0: u32= ((buf[(a) as usize]) as u32);
                let v1: u32= ((buf[((a + oy1)) as usize]) as u32);
                buf[(a) as usize] = ((low(v0, v1, small)) as u16);
                buf[((a + oy1)) as usize] = ((high(v0, v1, small)) as u16);
            }
        }
        if ((ny & p) > 0) {
            let py: usize= (j + ((rows * oy) * p2));
            for q in (0)..(cols) {
                let a: usize= (py + ((q * ox) * p2));
                let v0: u32= ((buf[(a) as usize]) as u32);
                let v1: u32= ((buf[((a + ox1)) as usize]) as u32);
                buf[(a) as usize] = ((low(v0, v1, small)) as u16);
                buf[((a + ox1)) as usize] = ((high(v0, v1, small)) as u16);
            }
        }
        p = p2;
    }
}

#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
struct Bits {
    pub acc: u64,
    pub n: u32,
    pub at: usize,
    pub full: bool,
}


fn put_bits(w: &mut Bits, out: &mut [u8], limit: usize, len: u32, bits: u64) {
    w.acc = (w.acc.wrapping_shl(len) | bits);
    w.n += len;
    if (w.n >= 32) {
        w.n -= 32;
        if ((w.at + 4) > limit) {
            w.full = true;
            return;
        }
        let v: u32= ((w.acc.wrapping_shr(w.n)) as u32);
        out[(w.at) as usize] = ((v.wrapping_shr(24)) as u8);
        out[((w.at + 1)) as usize] = ((v.wrapping_shr(16)) as u8);
        out[((w.at + 2)) as usize] = ((v.wrapping_shr(8)) as u8);
        out[((w.at + 3)) as usize] = ((v) as u8);
        w.at += 4;
    }
}

fn flush_bits(w: &mut Bits, out: &mut [u8], limit: usize) {
    while (w.n > 0) {
        if (w.at >= limit) {
            w.full = true;
            return;
        }
        if (w.n >= 8) {
            w.n -= 8;
            out[(w.at) as usize] = ((w.acc.wrapping_shr(w.n)) as u8);
        } else {
            out[(w.at) as usize] = ((w.acc.wrapping_shl((8 - w.n))) as u8);
            w.n = 0;
        }
        w.at += 1;
    }
}

fn sift(heap: &mut [u64], start: usize, n: usize) {
    let v: u64= heap[(start) as usize];
    let mut i: usize= start;
    while (((i * 2) + 1) < n) {
        let mut c: usize= ((i * 2) + 1);
        if (((c + 1) < n) && (heap[((c + 1)) as usize] < heap[(c) as usize])) {
            c += 1;
        }
        if (heap[(c) as usize] >= v) {
            break;
        }
        heap[(i) as usize] = heap[(c) as usize];
        i = c;
    }
    heap[(i) as usize] = v;
}

fn huffman(raw: &[u16], base: usize, limit: usize, out: &mut [u8]) -> usize {
    let mut freq: Vec<u32>= vec![0; (65537) as usize];
    {
        let __smp_end = (raw.len());
        if __smp_end > 0 {
            assert!((__smp_end as usize) <= raw.len(), "schrimp hoisted bounds check");
        }
        for i in (0)..__smp_end {
            freq[((((*/* @smp-witness id=huffman#hoist_raw kind=HoistedLoopElision span=9468..9474 vc_sha256=2873bd4462ee063205839c7937cab1e96244f350d5fb33d892dc0cbd0de00649 req_guard=true */ unsafe { raw.get_unchecked((i) as usize) })) as usize)) as usize] += 1;
        }
    }
    let mut heap: Vec<u64>= Vec::new();
    let mut syms: Vec<u32>= Vec::new();
    let mut node: Vec<u32>= vec![0; (65537) as usize];
    for i in (0)..(65537) {
        if (freq[(i) as usize] > 0) {
            node[(i) as usize] = ((syms.len()) as u32);
            syms.push(((i) as u32));
            heap.push(((((freq[(i) as usize]) as u64) * 131072) + ((i) as u64)));
        }
    }
    let first: usize= ((syms[(0) as usize]) as usize);
    let rlc: usize= (((syms[((syms.len() - 1)) as usize]) as usize) + 1);
    node[(rlc) as usize] = ((syms.len()) as u32);
    syms.push(((rlc) as u32));
    heap.push((131072 + ((rlc) as u64)));
    let leaves: usize= syms.len();
    let mut n: usize= leaves;
    let mut parent: Vec<u32>= vec![0; ((leaves * 2)) as usize];
    let mut next: usize= leaves;
    let mut h: usize= (n / 2);
    while (h > 0) {
        h -= 1;
        sift(&mut heap, h, n);
    }
    while (n > 1) {
        let a: u64= heap[(0) as usize];
        n -= 1;
        heap[(0) as usize] = heap[(n) as usize];
        sift(&mut heap, 0, n);
        let b: u64= heap[(0) as usize];
        let sa: usize= (((a & 131071)) as usize);
        let sb: usize= (((b & 131071)) as usize);
        parent[(((node[(sa) as usize]) as usize)) as usize] = ((next) as u32);
        parent[(((node[(sb) as usize]) as usize)) as usize] = ((next) as u32);
        node[(sb) as usize] = ((next) as u32);
        next += 1;
        heap[(0) as usize] = (b + (a - (a & 131071)));
        sift(&mut heap, 0, n);
    }
    let mut depth: Vec<u32>= vec![0; (next) as usize];
    let mut at: usize= (next - 1);
    while (at > 0) {
        at -= 1;
        depth[(at) as usize] = (depth[(((parent[(at) as usize]) as usize)) as usize] + 1);
    }
    let mut count: Vec<u64>= vec![0; (64) as usize];
    for i in (0)..(leaves) {
        count[(((depth[(i) as usize]) as usize)) as usize] += 1;
    }
    let mut c: u64= 0;
    let mut l: usize= 58;
    while (l > 0) {
        let nc: u64= ((c + count[(l) as usize]) / 2);
        count[(l) as usize] = c;
        c = nc;
        l -= 1;
    }
    let mut codes: Vec<u64>= vec![0; (65537) as usize];
    for i in (0)..(leaves) {
        let d: usize= ((depth[(i) as usize]) as usize);
        codes[(((syms[(i) as usize]) as usize)) as usize] = ((count[(d) as usize] * 64) + ((d) as u64));
        count[(d) as usize] += 1;
    }
    let table: usize= (base + 20);
    if (table >= limit) {
        return 0;
    }
    let mut w: Bits= Bits { acc: 0, n: 0, at: table, full: false };
    let mut s: usize= first;
    while (s <= rlc) {
        let len: u64= (codes[(s) as usize] & 63);
        let mut run: usize= 1;
        if (len == 0) {
            while ((s < rlc) && (run < 261)) {
                if (codes[((s + 1)) as usize] > 0) {
                    break;
                }
                s += 1;
                run += 1;
            }
        }
        if (run >= 6) {
            put_bits(&mut w, out, limit, 14, (((((63 * 256) + run) - 6)) as u64));
        } else {
            if (run >= 2) {
                put_bits(&mut w, out, limit, 6, (((57 + run)) as u64));
            } else {
                put_bits(&mut w, out, limit, 6, len);
            }
        }
        s += 1;
    }
    flush_bits(&mut w, out, limit);
    let data: usize= w.at;
    let run_code: u64= (codes[(rlc) as usize] / 64);
    let run_len: u32= (((codes[(rlc) as usize] & 63)) as u32);
    let mut i: usize= 0;
    while (i < raw.len()) {
        let v: u16= raw[(i) as usize];
        let mut end: usize= (i + 1);
        while ((end < raw.len()) && ((end - i) < 256)) {
            if (raw[(end) as usize] != v) {
                break;
            }
            end += 1;
        }
        let extra: u32= ((((end - i) - 1)) as u32);
        let code: u64= (codes[(((v) as usize)) as usize] / 64);
        let len: u32= (((codes[(((v) as usize)) as usize] & 63)) as u32);
        if (((len + run_len) + 8) < (len * extra)) {
            put_code(&mut w, out, limit, len, code);
            put_code(&mut w, out, limit, run_len, run_code);
            put_bits(&mut w, out, limit, 8, ((extra) as u64));
        } else {
            for _r in (0)..((extra + 1)) {
                put_code(&mut w, out, limit, len, code);
            }
        }
        if w.full {
            return 0;
        }
        i = end;
    }
    let bits: usize= (((w.at - data) * 8) + ((w.n) as usize));
    flush_bits(&mut w, out, limit);
    if w.full {
        return 0;
    }
    put32(out, base, ((first) as u32));
    put32(out, (base + 4), ((rlc) as u32));
    put32(out, (base + 8), (((data - table)) as u32));
    put32(out, (base + 12), ((bits) as u32));
    put32(out, (base + 16), 0);
    return (w.at - base);
}

fn put_code(w: &mut Bits, out: &mut [u8], limit: usize, len: u32, code: u64) {
    if (len > 32) {
        put_bits(w, out, limit, (len - 32), code.wrapping_shr(32));
        put_bits(w, out, limit, 32, (code & 4294967295));
    } else {
        put_bits(w, out, limit, len, code);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn exr_block_f32(src_ptr: *const f32, src_len: usize, width: usize, half: u32, mode: u32, out_ptr: *mut u8, out_len: usize, clamped_ptr: *mut u32, clamped_len: usize) -> u32 {
    let src = if src_len == 0 { &[] } else { assert!(!src_ptr.is_null() && (src_ptr as usize) % std::mem::align_of::<f32>() == 0 && src_len <= (isize::MAX as usize) / std::mem::size_of::<f32>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_src kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts(src_ptr, src_len) } };
    let out = if out_len == 0 { &mut [] } else { assert!(!out_ptr.is_null() && (out_ptr as usize) % std::mem::align_of::<u8>() == 0 && out_len <= (isize::MAX as usize) / std::mem::size_of::<u8>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_out kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts_mut(out_ptr, out_len) } };
    let clamped = if clamped_len == 0 { &mut [] } else { assert!(!clamped_ptr.is_null() && (clamped_ptr as usize) % std::mem::align_of::<u32>() == 0 && clamped_len <= (isize::MAX as usize) / std::mem::size_of::<u32>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_clamped kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts_mut(clamped_ptr, clamped_len) } };
    __smp_impl_exr_block_f32(src, width, half, mode, out, clamped)
}

#[unsafe(no_mangle)]
pub extern "C" fn exr_block_f16(src_ptr: *const u16, src_len: usize, width: usize, half: u32, mode: u32, out_ptr: *mut u8, out_len: usize, clamped_ptr: *mut u32, clamped_len: usize) -> u32 {
    let src = if src_len == 0 { &[] } else { assert!(!src_ptr.is_null() && (src_ptr as usize) % std::mem::align_of::<u16>() == 0 && src_len <= (isize::MAX as usize) / std::mem::size_of::<u16>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_src kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts(src_ptr, src_len) } };
    let out = if out_len == 0 { &mut [] } else { assert!(!out_ptr.is_null() && (out_ptr as usize) % std::mem::align_of::<u8>() == 0 && out_len <= (isize::MAX as usize) / std::mem::size_of::<u8>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_out kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts_mut(out_ptr, out_len) } };
    let clamped = if clamped_len == 0 { &mut [] } else { assert!(!clamped_ptr.is_null() && (clamped_ptr as usize) % std::mem::align_of::<u32>() == 0 && clamped_len <= (isize::MAX as usize) / std::mem::size_of::<u32>().max(1), "Schrimp FFI null/align/len violation"); /* @smp-witness id=ffi_clamped kind=FfiBoundarySlice span=0..0 vc_sha256=ffi req_guard=true */ unsafe { std::slice::from_raw_parts_mut(clamped_ptr, clamped_len) } };
    __smp_impl_exr_block_f16(src, width, half, mode, out, clamped)
}
