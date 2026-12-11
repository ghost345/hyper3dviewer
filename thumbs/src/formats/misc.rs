//! 3MF (stored thumbnail, else mesh) and .blend (stored thumbnail).
use super::simple::z_up;
use crate::scene::*;
use image::RgbaImage;
use std::io::{Cursor, Read};

pub fn three_mf(bytes: &[u8]) -> Option<Scene> {
    let mut z = zip::ZipArchive::new(Cursor::new(bytes)).ok()?;
    let mut sc = Scene::default();
    // a thumbnail the slicer or CAD app stored
    let names: Vec<String> = z.file_names().map(String::from).collect();
    if let Some(n) = names.iter().find(|n| n.to_ascii_lowercase().starts_with("metadata/thumbnail") && n.to_ascii_lowercase().ends_with(".png")) {
        let mut buf = Vec::new();
        z.by_name(n).ok()?.read_to_end(&mut buf).ok()?;
        if let Ok(im) = image::load_from_memory(&buf) {
            sc.picture = Some(im.to_rgba8());
            return Some(sc);
        }
    }
    let model = names.iter().find(|n| n.to_ascii_lowercase().ends_with(".model"))?;
    let mut xml = String::new();
    z.by_name(model).ok()?.read_to_string(&mut xml).ok()?;
    use quick_xml::events::Event;
    let mut r = quick_xml::Reader::from_str(&xml);
    let mut objects: std::collections::HashMap<String, (Vec<V3>, Vec<[usize; 3]>)> = Default::default();
    let mut cur: Option<String> = None;
    let mut items: Vec<(String, Option<[f32; 12]>)> = Vec::new();
    let attr = |e: &quick_xml::events::BytesStart, k: &[u8]| -> Option<String> {
        e.attributes().flatten().find(|a| a.key.local_name().as_ref() == k).map(|a| String::from_utf8_lossy(&a.value).into_owned())
    };
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => match e.local_name().as_ref() {
                b"object" => { cur = attr(&e, b"id"); if let Some(c) = &cur { objects.entry(c.clone()).or_default(); } }
                b"vertex" => if let Some(o) = cur.as_ref().and_then(|c| objects.get_mut(c)) {
                    let f = |k: &[u8]| attr(&e, k).and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
                    o.0.push([f(b"x"), f(b"y"), f(b"z")]);
                },
                b"triangle" => if let Some(o) = cur.as_ref().and_then(|c| objects.get_mut(c)) {
                    let f = |k: &[u8]| attr(&e, k).and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);
                    o.1.push([f(b"v1"), f(b"v2"), f(b"v3")]);
                },
                b"item" => {
                    let t = attr(&e, b"transform").and_then(|s| {
                        let v: Vec<f32> = s.split_whitespace().filter_map(|x| x.parse().ok()).collect();
                        (v.len() == 12).then(|| { let mut a = [0f32; 12]; a.copy_from_slice(&v); a })
                    });
                    if let Some(id) = attr(&e, b"objectid") { items.push((id, t)); }
                }
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }
    sc.add_material(Material::default());
    let xf = |t: &Option<[f32; 12]>, p: V3| -> V3 {
        match t {
            None => p,
            Some(m) => [
                p[0] * m[0] + p[1] * m[3] + p[2] * m[6] + m[9],
                p[0] * m[1] + p[1] * m[4] + p[2] * m[7] + m[10],
                p[0] * m[2] + p[1] * m[5] + p[2] * m[8] + m[11],
            ],
        }
    };
    if items.is_empty() { items = objects.keys().map(|k| (k.clone(), None)).collect(); }
    for (id, t) in &items {
        let Some((v, tris)) = objects.get(id) else { continue };
        for tr in tris {
            if tr.iter().any(|&i| i >= v.len()) { continue; }
            sc.tris.push(Tri { p: tr.map(|i| z_up(xf(t, v[i]))), n: None, uv: None, mat: 0 });
        }
    }
    Some(sc)
}

/// The preview Blender stores in the file ("TEST" block). Compressed files are skipped.
pub fn blend(bytes: &[u8]) -> Option<Scene> {
    if bytes.len() < 12 || &bytes[..7] != b"BLENDER" { return None; }
    let ptr = if bytes[7] == b'-' { 8 } else if bytes[7] == b'_' { 4 } else { return None };
    let le = bytes[8] == b'v';
    let rd = |o: usize| -> Option<i32> {
        let b: [u8; 4] = bytes.get(o..o + 4)?.try_into().ok()?;
        Some(if le { i32::from_le_bytes(b) } else { i32::from_be_bytes(b) })
    };
    let mut o = 12;
    while o + 16 + ptr <= bytes.len() {
        let code = &bytes[o..o + 4];
        let size = rd(o + 4)? as usize;
        let data = o + 8 + ptr + 8;
        if code == b"ENDB" { break; }
        if code == b"TEST" {
            let (w, h) = (rd(data)? as u32, rd(data + 4)? as u32);
            let px = bytes.get(data + 8..data + 8 + (w * h * 4) as usize)?;
            let mut im = RgbaImage::from_raw(w, h, px.to_vec())?;
            image::imageops::flip_vertical_in_place(&mut im);
            let mut sc = Scene::default();
            sc.picture = Some(im);
            return Some(sc);
        }
        o = data + size;
    }
    None
}
