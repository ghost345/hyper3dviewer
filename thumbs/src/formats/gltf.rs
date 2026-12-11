use crate::scene::*;
use image::RgbaImage;

fn decode(bytes: &[u8]) -> Option<RgbaImage> {
    let im = image::load_from_memory(bytes).ok()?.to_rgba8();
    let (w, h) = im.dimensions();
    // sampling cost does not depend on size, but memory does: cap big maps
    if w.max(h) > 1024 {
        let k = 1024.0 / w.max(h) as f32;
        return Some(image::imageops::resize(&im, ((w as f32 * k) as u32).max(1), ((h as f32 * k) as u32).max(1), image::imageops::FilterType::Triangle));
    }
    Some(im)
}

fn data_uri(uri: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    let (_, b64) = uri.strip_prefix("data:")?.split_once(";base64,")?;
    base64::engine::general_purpose::STANDARD.decode(b64).ok()
}

pub fn load(bytes: &[u8]) -> Option<Scene> {
    // own loading: no validation of required extensions (WebP, Draco...), embedded data only
    let (json, blob): (Vec<u8>, Option<Vec<u8>>) = if bytes.starts_with(b"glTF") {
        let glb = gltf::binary::Glb::from_slice(bytes).ok()?;
        (glb.json.into_owned(), glb.bin.map(|b| b.into_owned()))
    } else {
        (bytes.to_vec(), None)
    };
    let mut v: serde_json::Value = serde_json::from_slice(&json).ok()?;
    // textures that only name an extension image (EXT_texture_webp, KHR_texture_basisu...): point
    // "source" at it so the document parses; images we cannot decode are simply left out
    if let Some(ts) = v.get_mut("textures").and_then(|t| t.as_array_mut()) {
        for t in ts {
            if t.get("source").is_none() {
                let src = t.get("extensions").and_then(|e| e.as_object()).and_then(|e| e.values().find_map(|x| x.get("source").cloned()));
                if let (Some(src), Some(o)) = (src, t.as_object_mut()) { o.insert("source".into(), src); }
            } else if let Some(src) = t.pointer("/extensions/EXT_texture_webp/source").cloned() {
                t["source"] = src;
            }
        }
    }
    let root: gltf::json::Root = serde_json::from_value(v).ok()?;
    let doc = gltf::Document::from_json_without_validation(root);
    let buffers: Vec<Option<Vec<u8>>> = doc
        .buffers()
        .map(|b| match b.source() {
            gltf::buffer::Source::Bin => blob.clone(),
            gltf::buffer::Source::Uri(u) => data_uri(u),
        })
        .collect();
    let view_bytes = |v: &gltf::buffer::View| -> Option<Vec<u8>> {
        let b = buffers.get(v.buffer().index())?.as_ref()?;
        b.get(v.offset()..v.offset() + v.length()).map(|x| x.to_vec())
    };
    let image_bytes = |img: gltf::Image| -> Option<Vec<u8>> {
        match img.source() {
            gltf::image::Source::View { view, .. } => view_bytes(&view),
            gltf::image::Source::Uri { uri, .. } => data_uri(uri),
        }
    };
    let images: Vec<gltf::Image> = doc.images().collect();
    let mut sc = Scene::default();
    let mut tex_cache: Vec<Option<Option<RgbaImage>>> = vec![None; images.len()];
    let mut mat_ids: Vec<Option<u32>> = vec![None; doc.materials().len()];
    let default_mat = sc.add_material(Material::default());
    let scene = doc.default_scene().or_else(|| doc.scenes().next())?;
    let mut stack: Vec<(gltf::Node, M4)> = scene.nodes().map(|n| (n, IDENTITY)).collect();
    while let Some((node, parent)) = stack.pop() {
        let m = mm(&parent, &node.transform().matrix());
        for c in node.children() { stack.push((c, m)); }
        let Some(mesh) = node.mesh() else { continue };
        for prim in mesh.primitives() {
            if prim.mode() != gltf::mesh::Mode::Triangles { continue; }
            let r = prim.reader(|b| buffers.get(b.index()).and_then(|d| d.as_deref()));
            let Some(pos) = r.read_positions() else { continue };
            let pos: Vec<V3> = pos.map(|p| xf_point(&m, p)).collect();
            let nrm: Option<Vec<V3>> = r.read_normals().map(|it| it.map(|n| xf_dir(&m, n)).collect());
            let gm = prim.material();
            let pbr = gm.pbr_metallic_roughness();
            let bct = pbr.base_color_texture();
            let uv_set = bct.as_ref().map(|t| t.tex_coord()).unwrap_or(0);
            let uvs: Option<Vec<[f32; 2]>> = r.read_tex_coords(uv_set).map(|t| t.into_f32().collect());
            let mat = match gm.index() {
                None => default_mat,
                Some(i) => *mat_ids[i].get_or_insert_with(|| {
                    let f = pbr.base_color_factor();
                    let texture = bct.as_ref().and_then(|t| {
                        let tx = t.texture();
                        let src = tx.source().index();
                        tex_cache.get_mut(src)?.get_or_insert_with(|| images.get(src).cloned().and_then(image_bytes).and_then(|b| decode(&b))).clone()
                    });
                    sc.materials.push(Material { color: f, texture });
                    (sc.materials.len() - 1) as u32
                }),
            };
            let idx: Vec<u32> = match r.read_indices() {
                Some(i) => i.into_u32().collect(),
                None => (0..pos.len() as u32).collect(),
            };
            for t in idx.chunks_exact(3) {
                let (a, b, c) = (t[0] as usize, t[1] as usize, t[2] as usize);
                if a >= pos.len() || b >= pos.len() || c >= pos.len() { continue; }
                sc.tris.push(Tri {
                    p: [pos[a], pos[b], pos[c]],
                    n: nrm.as_ref().filter(|n| n.len() == pos.len()).map(|n| [n[a], n[b], n[c]]),
                    uv: uvs.as_ref().filter(|u| u.len() == pos.len()).map(|u| [u[a], u[b], u[c]]),
                    mat,
                });
            }
        }
    }
    Some(sc)
}
