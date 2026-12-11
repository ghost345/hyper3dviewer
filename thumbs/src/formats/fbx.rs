//! FBX 7.x, binary and ASCII: meshes with node transforms, normals, diffuse colour and
//! embedded diffuse textures.
use super::simple::z_up;
use crate::scene::*;
use fbxcel::low::v7400::AttributeValue as A;
use fbxcel::tree::any::AnyTree;
use std::collections::HashMap;
use std::io::Cursor;

/// One attribute value, the same for binary and ASCII files.
#[derive(Clone, Debug)]
enum V { I(i64), F(f64), S(String), B(Vec<u8>), AF(Vec<f64>), AI(Vec<i64>) }

#[derive(Default, Debug)]
struct Node { name: String, attrs: Vec<V>, children: Vec<Node> }
impl Node {
    fn first(&self, name: &str) -> Option<&Node> { self.children.iter().find(|c| c.name == name) }
    fn all<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Node> + 'a { self.children.iter().filter(move |c| c.name == name) }
}

fn from_binary(n: fbxcel::tree::v7400::NodeHandle) -> Node {
    let attrs = n.attributes().iter().map(|a| match a {
        A::Bool(b) => V::I(*b as i64),
        A::I16(x) => V::I(*x as i64),
        A::I32(x) => V::I(*x as i64),
        A::I64(x) => V::I(*x),
        A::F32(x) => V::F(*x as f64),
        A::F64(x) => V::F(*x),
        A::ArrBool(v) => V::AI(v.iter().map(|&b| b as i64).collect()),
        A::ArrI32(v) => V::AI(v.iter().map(|&x| x as i64).collect()),
        A::ArrI64(v) => V::AI(v.clone()),
        A::ArrF32(v) => V::AF(v.iter().map(|&x| x as f64).collect()),
        A::ArrF64(v) => V::AF(v.clone()),
        A::String(x) => V::S(x.clone()),
        A::Binary(b) => V::B(b.clone()),
    }).collect();
    Node { name: n.name().to_string(), attrs, children: n.children().map(from_binary).collect() }
}

/// ASCII FBX: `Name: a, b, c { children }`, arrays as `*N { a: 1,2,3 }`.
fn from_ascii(text: &str) -> Option<Node> {
    let b = text.as_bytes();
    let mut i = 0usize;
    fn skip_ws(b: &[u8], i: &mut usize) {
        loop {
            while *i < b.len() && (b[*i] as char).is_whitespace() { *i += 1; }
            if *i < b.len() && b[*i] == b';' { while *i < b.len() && b[*i] != b'\n' { *i += 1; } continue; }
            break;
        }
    }
    fn value(b: &[u8], i: &mut usize) -> Option<V> {
        if b[*i] == b'"' {
            let st = *i + 1;
            let mut j = st;
            while j < b.len() && b[j] != b'"' { j += 1; }
            *i = j + 1;
            return Some(V::S(String::from_utf8_lossy(&b[st..j]).into_owned()));
        }
        let st = *i;
        while *i < b.len() && !matches!(b[*i], b',' | b'{' | b'}' | b'\n' | b'\r') { *i += 1; }
        let t = std::str::from_utf8(&b[st..*i]).ok()?.trim();
        if t.is_empty() { return None; }
        if let Ok(x) = t.parse::<i64>() { return Some(V::I(x)); }
        if let Ok(x) = t.parse::<f64>() { return Some(V::F(x)); }
        Some(V::S(t.to_string()))
    }
    fn node(b: &[u8], i: &mut usize, depth: usize) -> Option<Node> {
        // name
        let st = *i;
        while *i < b.len() && b[*i] != b':' && b[*i] != b'}' { *i += 1; }
        if *i >= b.len() || b[*i] == b'}' { return None; }
        let mut n = Node { name: String::from_utf8_lossy(&b[st..*i]).trim().to_string(), ..Default::default() };
        *i += 1;
        // attributes on the same line
        loop {
            while *i < b.len() && (b[*i] == b' ' || b[*i] == b'\t') { *i += 1; }
            if *i >= b.len() || b[*i] == b'\n' || b[*i] == b'\r' || b[*i] == b'{' || b[*i] == b'}' { break; }
            if b[*i] == b'*' {
                // array: *N { a: v,v,v }
                while *i < b.len() && b[*i] != b'{' { *i += 1; }
                *i += 1;
                while *i < b.len() && b[*i] != b':' { *i += 1; }
                *i += 1;
                let st = *i;
                while *i < b.len() && b[*i] != b'}' { *i += 1; }
                let body = std::str::from_utf8(&b[st..*i]).ok()?;
                *i += 1;
                let vals: Vec<&str> = body.split(',').map(|x| x.trim()).filter(|x| !x.is_empty()).collect();
                if vals.iter().all(|x| x.parse::<i64>().is_ok()) && n.name != "Vertices" && n.name != "Normals" && n.name != "UV" {
                    n.attrs.push(V::AI(vals.iter().filter_map(|x| x.parse().ok()).collect()));
                } else {
                    n.attrs.push(V::AF(vals.iter().filter_map(|x| x.parse().ok()).collect()));
                }
                continue;
            }
            if let Some(v) = value(b, i) { n.attrs.push(v); }
            while *i < b.len() && (b[*i] == b' ' || b[*i] == b'\t') { *i += 1; }
            if *i < b.len() && b[*i] == b',' { *i += 1; } else { break; }
            // values may continue on the next line after a comma
            while *i < b.len() && (b[*i] as char).is_whitespace() { *i += 1; }
        }
        while *i < b.len() && (b[*i] == b' ' || b[*i] == b'\t') { *i += 1; }
        if *i < b.len() && b[*i] == b'{' {
            *i += 1;
            if depth > 64 { return None; }
            loop {
                skip_ws(b, i);
                if *i >= b.len() { break; }
                if b[*i] == b'}' { *i += 1; break; }
                match node(b, i, depth + 1) { Some(c) => n.children.push(c), None => { *i += 1; } }
            }
        }
        Some(n)
    }
    let mut root = Node::default();
    loop {
        skip_ws(b, &mut i);
        if i >= b.len() { break; }
        match node(b, &mut i, 0) { Some(n) => root.children.push(n), None => i += 1 }
    }
    Some(root)
}

fn f64s(a: Option<&V>) -> Option<Vec<f64>> {
    match a? { V::AF(v) => Some(v.clone()), V::AI(v) => Some(v.iter().map(|&x| x as f64).collect()), _ => None }
}
fn i32s(a: Option<&V>) -> Option<Vec<i32>> {
    match a? { V::AI(v) => Some(v.iter().map(|&x| x as i32).collect()), V::AF(v) => Some(v.iter().map(|&x| x as i32).collect()), _ => None }
}
fn num(a: &V) -> Option<f64> {
    match a { V::F(x) => Some(*x), V::I(x) => Some(*x as f64), _ => None }
}
fn id(n: &Node) -> Option<i64> {
    match n.attrs.first()? { V::I(x) => Some(*x), _ => None }
}
fn s(a: Option<&V>) -> &str {
    match a { Some(V::S(x)) => x.as_str(), _ => "" }
}
fn child_arr<'a>(n: &'a Node, name: &str) -> Option<&'a V> {
    n.first(name).and_then(|c| c.attrs.first())
}
/// Properties70 → name → numbers
fn props(n: &Node) -> HashMap<String, Vec<f64>> {
    let mut m = HashMap::new();
    if let Some(p70) = n.first("Properties70") {
        for p in p70.all("P") {
            let a = &p.attrs;
            m.insert(s(a.first()).to_string(), a.iter().skip(4).filter_map(num).collect());
        }
    }
    m
}

fn euler_xyz(d: [f64; 3]) -> M4 {
    let (x, y, z) = (d[0].to_radians() as f32, d[1].to_radians() as f32, d[2].to_radians() as f32);
    let rx: M4 = [[1., 0., 0., 0.], [0., x.cos(), x.sin(), 0.], [0., -x.sin(), x.cos(), 0.], [0., 0., 0., 1.]];
    let ry: M4 = [[y.cos(), 0., -y.sin(), 0.], [0., 1., 0., 0.], [y.sin(), 0., y.cos(), 0.], [0., 0., 0., 1.]];
    let rz: M4 = [[z.cos(), z.sin(), 0., 0.], [-z.sin(), z.cos(), 0., 0.], [0., 0., 1., 0.], [0., 0., 0., 1.]];
    mm(&rz, &mm(&ry, &rx))
}
fn local(p: &HashMap<String, Vec<f64>>) -> M4 {
    let v3 = |k: &str, d: f64| -> [f64; 3] { p.get(k).filter(|v| v.len() >= 3).map(|v| [v[0], v[1], v[2]]).unwrap_or([d; 3]) };
    let t = v3("Lcl Translation", 0.0);
    let sc = v3("Lcl Scaling", 1.0);
    let mut tm = IDENTITY;
    tm[3] = [t[0] as f32, t[1] as f32, t[2] as f32, 1.0];
    let sm: M4 = [[sc[0] as f32, 0., 0., 0.], [0., sc[1] as f32, 0., 0.], [0., 0., sc[2] as f32, 0.], [0., 0., 0., 1.]];
    mm(&tm, &mm(&euler_xyz(v3("PreRotation", 0.0)), &mm(&euler_xyz(v3("Lcl Rotation", 0.0)), &sm)))
}

/// Per polygon-vertex values from a LayerElement (Normal, UV...): mapping + reference resolved.
fn layer(geo: &Node, elem: &str, data: &str, index: &str, width: usize, poly_vert: &[i32]) -> Option<Vec<Vec<f64>>> {
    let le = geo.first(elem)?;
    let vals = f64s(child_arr(le, data))?;
    let idx = i32s(child_arr(le, index));
    let mapping = s(child_arr(le, "MappingInformationType"));
    let reference = s(child_arr(le, "ReferenceInformationType"));
    let get = |i: usize| -> Option<Vec<f64>> {
        let j = if reference == "IndexToDirect" || reference == "Index" { *idx.as_ref()?.get(i)? as usize } else { i };
        vals.get(j * width..j * width + width).map(|x| x.to_vec())
    };
    let mut out = Vec::with_capacity(poly_vert.len());
    match mapping {
        "ByPolygonVertex" => for i in 0..poly_vert.len() { out.push(get(i)?) },
        "ByVertice" | "ByVertex" => for &v in poly_vert { out.push(get(if v < 0 { !v } else { v } as usize)?) },
        _ => return None,
    }
    Some(out)
}

pub fn load(bytes: &[u8]) -> Option<Scene> {
    let tree_root: Node = if bytes.starts_with(b"Kaydara FBX Binary") {
        let AnyTree::V7400(_, tree, _) = AnyTree::from_seekable_reader(Cursor::new(bytes)).ok()? else { return None };
        from_binary(tree.root())
    } else {
        from_ascii(&String::from_utf8_lossy(bytes))?
    };
    let root = &tree_root;
    let objects = root.first("Objects")?;
    let z_is_up = root.first("GlobalSettings").map(|g| props(g).get("UpAxis").and_then(|v| v.first().copied()) == Some(2.0)).unwrap_or(false);

    // connections: child → parents (in order), and (child, parent, property)
    let mut parents: HashMap<i64, Vec<(i64, String)>> = HashMap::new();
    let mut children: HashMap<i64, Vec<i64>> = HashMap::new();
    if let Some(c) = root.first("Connections") {
        for n in c.all("C") {
            let a = &n.attrs;
            let (Some(V::I(ch)), Some(V::I(pa))) = (a.get(1), a.get(2)) else { continue };
            parents.entry(*ch).or_default().push((*pa, s(a.get(3)).to_string()));
            children.entry(*pa).or_default().push(*ch);
        }
    }
    let mut models: HashMap<i64, &Node> = HashMap::new();
    let mut geoms: Vec<&Node> = Vec::new();
    let mut mats: HashMap<i64, &Node> = HashMap::new();
    let mut videos: HashMap<i64, &Node> = HashMap::new();
    let mut textures: HashMap<i64, &Node> = HashMap::new();
    for o in &objects.children {
        let Some(i) = id(o) else { continue };
        match o.name.as_str() {
            "Model" => { models.insert(i, o); }
            "Geometry" if s(o.attrs.get(2)) == "Mesh" => geoms.push(o),
            "Material" => { mats.insert(i, o); }
            "Video" => { videos.insert(i, o); }
            "Texture" => { textures.insert(i, o); }
            _ => {}
        }
    }
    let world = |mut m: i64| -> M4 {
        let mut chain = Vec::new();
        for _ in 0..64 {
            let Some(n) = models.get(&m) else { break };
            chain.push(local(&props(n)));
            match parents.get(&m).and_then(|p| p.iter().find(|(pa, _)| models.contains_key(pa))) {
                Some((pa, _)) => m = *pa,
                None => break,
            }
        }
        chain.iter().rev().fold(IDENTITY, |acc, l| mm(&acc, l))
    };

    let mut sc = Scene::default();
    let default_mat = sc.add_material(Material::default());
    let mut mat_ids: HashMap<i64, u32> = HashMap::new();
    let mut mat_of = |sc: &mut Scene, mid: i64| -> u32 {
        if let Some(&x) = mat_ids.get(&mid) { return x; }
        let Some(m) = mats.get(&mid) else { return default_mat };
        let p = props(m);
        let c = p.get("DiffuseColor").or_else(|| p.get("Diffuse")).filter(|v| v.len() >= 3).map(|v| [(v[0] as f32).min(0.8), (v[1] as f32).min(0.8), (v[2] as f32).min(0.8)]).unwrap_or([0.62; 3]);
        let f = p.get("DiffuseFactor").and_then(|v| v.first().copied()).unwrap_or(1.0) as f32;
        // embedded diffuse texture: Texture → Material ("DiffuseColor"), Video → Texture with Content
        let texture = children.get(&mid).into_iter().flatten()
            .filter(|t| textures.contains_key(t) && parents.get(t).map(|ps| ps.iter().any(|(pa, pr)| *pa == mid && (pr == "DiffuseColor" || pr == "Diffuse" || pr == "base_color"))).unwrap_or(false))
            .find_map(|t| children.get(t)?.iter().find_map(|v| {
                let vn = videos.get(v)?;
                let data = match vn.first("Content")?.attrs.first()? {
                    V::B(b) => b.clone(),
                    V::S(t) => { use base64::Engine; base64::engine::general_purpose::STANDARD.decode(t.trim()).ok()? }
                    _ => return None,
                };
                if data.is_empty() { return None; }
                image::load_from_memory(&data).ok().map(|i| i.to_rgba8())
            }));
        let color = if texture.is_some() { [f, f, f, 1.0] } else { [c[0] * f, c[1] * f, c[2] * f, 1.0] };
        sc.materials.push(Material { color, texture });
        let x = (sc.materials.len() - 1) as u32;
        mat_ids.insert(mid, x);
        x
    };

    for g in &geoms {
        let Some(gid) = id(g) else { continue };
        let Some(v) = f64s(child_arr(g, "Vertices")) else { continue };
        let Some(pv) = i32s(child_arr(g, "PolygonVertexIndex")) else { continue };
        let pos: Vec<V3> = v.chunks_exact(3).map(|c| [c[0] as f32, c[1] as f32, c[2] as f32]).collect();
        let normals = layer(g, "LayerElementNormal", "Normals", "NormalsIndex", 3, &pv);
        let uvs = layer(g, "LayerElementUV", "UV", "UVIndex", 2, &pv);
        let pmat: Option<(String, Vec<i32>)> = g.first("LayerElementMaterial").and_then(|le| Some((s(child_arr(le, "MappingInformationType")).to_string(), i32s(child_arr(le, "Materials"))?)));
        // every model that uses this geometry (instances)
        let owners: Vec<i64> = parents.get(&gid).map(|p| p.iter().map(|x| x.0).filter(|m| models.contains_key(m)).collect()).unwrap_or_default();
        for mid in owners {
            let m = world(mid);
            let model_mats: Vec<u32> = children.get(&mid).into_iter().flatten().filter(|c| mats.contains_key(c)).map(|&c| mat_of(&mut sc, c)).collect();
            let mut poly = 0usize;
            let mut start = 0usize;
            for i in 0..pv.len() {
                if pv[i] >= 0 { continue; }
                let corners: Vec<usize> = (start..=i).collect();
                let mi = match &pmat { Some((map, list)) if map == "ByPolygon" => *list.get(poly).unwrap_or(&0), Some((_, list)) => *list.first().unwrap_or(&0), None => 0 };
                let mat = model_mats.get(mi.max(0) as usize).copied().unwrap_or(default_mat);
                for k in 1..corners.len().saturating_sub(1) {
                    let cs = [corners[0], corners[k], corners[k + 1]];
                    let vi = cs.map(|c| { let x = pv[c]; (if x < 0 { !x } else { x }) as usize });
                    if vi.iter().any(|&x| x >= pos.len()) { continue; }
                    let fix = |p: V3| if z_is_up { z_up(p) } else { p };
                    let p = vi.map(|x| fix(xf_point(&m, pos[x])));
                    let n = normals.as_ref().map(|nn| cs.map(|c| fix(xf_dir(&m, [nn[c][0] as f32, nn[c][1] as f32, nn[c][2] as f32]))));
                    let uv = uvs.as_ref().map(|uu| cs.map(|c| [uu[c][0] as f32, 1.0 - uu[c][1] as f32]));
                    sc.tris.push(Tri { p, n, uv, mat });
                }
                poly += 1;
                start = i + 1;
            }
        }
    }
    Some(sc)
}
