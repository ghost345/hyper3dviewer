//! OBJ, STL, PLY, OFF: geometry only.
use crate::scene::*;

/// Z-up files (STL, PLY, OFF and 3MF from CAD and printing) stand upright in Y-up.
pub fn z_up(p: V3) -> V3 { [p[0], p[2], -p[1]] }

fn flat(sc: &mut Scene, pos: &[V3], faces: impl Iterator<Item = Vec<usize>>) {
    for f in faces {
        for k in 1..f.len().saturating_sub(1) {
            let (a, b, c) = (f[0], f[k], f[k + 1]);
            if a < pos.len() && b < pos.len() && c < pos.len() {
                sc.tris.push(Tri { p: [pos[a], pos[b], pos[c]], n: None, uv: None, mat: 0 });
            }
        }
    }
}

pub fn obj(bytes: &[u8]) -> Option<Scene> {
    let text = String::from_utf8_lossy(bytes);
    let mut pos: Vec<V3> = Vec::new();
    let mut nrm: Vec<V3> = Vec::new();
    let mut sc = Scene::default();
    sc.add_material(Material::default());
    let idx = |s: &str, len: usize| -> Option<usize> {
        let i: i64 = s.parse().ok()?;
        let r = if i < 0 { len as i64 + i } else { i - 1 };
        (r >= 0 && (r as usize) < len).then_some(r as usize)
    };
    for line in text.lines() {
        let mut it = line.split_whitespace();
        match it.next() {
            Some("v") => {
                let v: Vec<f32> = it.take(3).filter_map(|x| x.parse().ok()).collect();
                if v.len() == 3 { pos.push([v[0], v[1], v[2]]); }
            }
            Some("vn") => {
                let v: Vec<f32> = it.take(3).filter_map(|x| x.parse().ok()).collect();
                if v.len() == 3 { nrm.push([v[0], v[1], v[2]]); }
            }
            Some("f") => {
                let corners: Vec<(Option<usize>, Option<usize>)> = it
                    .map(|c| {
                        let mut p = c.split('/');
                        let v = p.next().and_then(|s| idx(s, pos.len()));
                        let n = p.nth(1).and_then(|s| idx(s, nrm.len()));
                        (v, n)
                    })
                    .collect();
                if corners.iter().any(|c| c.0.is_none()) { continue; }
                for k in 1..corners.len().saturating_sub(1) {
                    let cs = [corners[0], corners[k], corners[k + 1]];
                    let n = if cs.iter().all(|c| c.1.is_some()) { Some(cs.map(|c| nrm[c.1.unwrap()])) } else { None };
                    sc.tris.push(Tri { p: cs.map(|c| pos[c.0.unwrap()]), n, uv: None, mat: 0 });
                }
            }
            _ => {}
        }
    }
    Some(sc)
}

pub fn stl(bytes: &[u8]) -> Option<Scene> {
    let mut sc = Scene::default();
    sc.add_material(Material::default());
    let binary = bytes.len() >= 84 && {
        let n = u32::from_le_bytes(bytes[80..84].try_into().ok()?) as usize;
        84 + n * 50 == bytes.len()
    };
    if binary {
        let n = u32::from_le_bytes(bytes[80..84].try_into().ok()?) as usize;
        let f = |o: usize| f32::from_le_bytes(bytes[o..o + 4].try_into().unwrap());
        for i in 0..n {
            let o = 84 + i * 50 + 12;
            let v = |k: usize| z_up([f(o + k * 12), f(o + k * 12 + 4), f(o + k * 12 + 8)]);
            sc.tris.push(Tri { p: [v(0), v(1), v(2)], n: None, uv: None, mat: 0 });
        }
    } else {
        let text = String::from_utf8_lossy(bytes);
        let mut cur: Vec<V3> = Vec::new();
        for line in text.lines() {
            let mut it = line.split_whitespace();
            if it.next() == Some("vertex") {
                let v: Vec<f32> = it.filter_map(|x| x.parse().ok()).collect();
                if v.len() == 3 { cur.push(z_up([v[0], v[1], v[2]])); }
                if cur.len() == 3 {
                    sc.tris.push(Tri { p: [cur[0], cur[1], cur[2]], n: None, uv: None, mat: 0 });
                    cur.clear();
                }
            }
        }
    }
    Some(sc)
}

pub fn off(bytes: &[u8]) -> Option<Scene> {
    let text = String::from_utf8_lossy(bytes);
    let mut toks = text.lines().map(|l| l.split('#').next().unwrap_or("")).flat_map(|l| l.split_whitespace());
    let head = toks.next()?;
    if !head.ends_with("OFF") { return None; }
    let nv: usize = toks.next()?.parse().ok()?;
    let nf: usize = toks.next()?.parse().ok()?;
    toks.next()?;
    let mut pos = Vec::with_capacity(nv);
    for _ in 0..nv {
        let v: Vec<f32> = (0..3).filter_map(|_| toks.next()?.parse().ok()).collect();
        if v.len() < 3 { return None; }
        pos.push([v[0], v[1], v[2]]);
    }
    let mut faces = Vec::with_capacity(nf);
    for _ in 0..nf {
        let k: usize = toks.next()?.parse().ok()?;
        faces.push((0..k).filter_map(|_| toks.next()?.parse().ok()).collect::<Vec<usize>>());
    }
    let mut sc = Scene::default();
    sc.add_material(Material::default());
    flat(&mut sc, &pos, faces.into_iter());
    Some(sc)
}

pub fn ply(bytes: &[u8]) -> Option<Scene> {
    // header
    let end = bytes.windows(10).position(|w| w == b"end_header")?;
    let hdr = String::from_utf8_lossy(&bytes[..end]);
    let mut body = end + 10;
    while body < bytes.len() && (bytes[body] == b'\r' || bytes[body] == b'\n') {
        body += 1;
        if bytes[body - 1] == b'\n' { break; }
    }
    let mut format = "";
    struct El { name: String, count: usize, props: Vec<(String, String, Option<(String, String)>)> }
    let mut els: Vec<El> = Vec::new();
    for l in hdr.lines() {
        let t: Vec<&str> = l.split_whitespace().collect();
        match t.as_slice() {
            ["format", f, ..] => format = if *f == "ascii" { "a" } else if *f == "binary_little_endian" { "l" } else { "b" },
            ["element", n, c] => els.push(El { name: n.to_string(), count: c.parse().ok()?, props: vec![] }),
            ["property", "list", ct, it, n] => els.last_mut()?.props.push((n.to_string(), it.to_string(), Some((ct.to_string(), it.to_string())))),
            ["property", ty, n] => els.last_mut()?.props.push((n.to_string(), ty.to_string(), None)),
            _ => {}
        }
    }
    let size = |t: &str| match t { "char" | "uchar" | "int8" | "uint8" => 1, "short" | "ushort" | "int16" | "uint16" => 2, "double" | "float64" => 8, _ => 4 };
    let mut o = body;
    let mut words = if format == "a" { Some(String::from_utf8_lossy(&bytes[body..]).split_whitespace().map(String::from).collect::<Vec<_>>().into_iter()) } else { None };
    let mut read = |t: &str| -> Option<f64> {
        if let Some(w) = words.as_mut() { return w.next()?.parse().ok(); }
        let n = size(t);
        let b = bytes.get(o..o + n)?;
        o += n;
        let le = format == "l";
        let a8 = |b: &[u8]| -> [u8; 8] { let mut r = [0u8; 8]; r[..b.len()].copy_from_slice(b); if !le { r[..b.len()].reverse(); } r };
        let r = a8(b);
        Some(match t {
            "char" | "int8" => b[0] as i8 as f64,
            "uchar" | "uint8" => b[0] as f64,
            "short" | "int16" => i16::from_le_bytes([r[0], r[1]]) as f64,
            "ushort" | "uint16" => u16::from_le_bytes([r[0], r[1]]) as f64,
            "int" | "int32" => i32::from_le_bytes([r[0], r[1], r[2], r[3]]) as f64,
            "uint" | "uint32" => u32::from_le_bytes([r[0], r[1], r[2], r[3]]) as f64,
            "double" | "float64" => f64::from_le_bytes(r),
            _ => f32::from_le_bytes([r[0], r[1], r[2], r[3]]) as f64,
        })
    };
    let mut pos: Vec<V3> = Vec::new();
    let mut col: Vec<[f32; 3]> = Vec::new();
    let mut faces: Vec<Vec<usize>> = Vec::new();
    for e in &els {
        for _ in 0..e.count {
            let mut v = [0f32; 3];
            let mut c = [-1f32; 3];
            for (name, ty, list) in &e.props {
                if let Some((ct, it)) = list {
                    let n = read(ct)? as usize;
                    let mut f = Vec::with_capacity(n);
                    for _ in 0..n { f.push(read(it)? as usize); }
                    if e.name == "face" { faces.push(f); }
                } else {
                    let x = read(ty)? as f32;
                    match name.as_str() { "x" => v[0] = x, "y" => v[1] = x, "z" => v[2] = x, "red" => c[0] = x, "green" => c[1] = x, "blue" => c[2] = x, _ => {} }
                }
            }
            if e.name == "vertex" {
                pos.push(z_up(v));
                if c[0] >= 0.0 { col.push(c.map(|x| crate::raster::srgb_u8_to_linear(x.min(255.0) as u8))); }
            }
        }
    }
    let mut sc = Scene::default();
    sc.add_material(Material::default());
    if faces.is_empty() {
        sc.points = pos.iter().enumerate().map(|(i, p)| (*p, col.get(i).copied().unwrap_or([0.7, 0.7, 0.7]))).collect();
    } else {
        flat(&mut sc, &pos, faces.into_iter());
    }
    Some(sc)
}
