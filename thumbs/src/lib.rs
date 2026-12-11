//! Hyper3DViewer thumbnails: a small renderer for Explorer previews of 3D files,
//! plus (on Windows) the COM thumbnail provider that Explorer loads.

pub mod formats;
pub mod raster;
pub mod scene;
#[cfg(windows)]
mod com;

use image::RgbaImage;

/// Extensions this crate can preview.
pub const EXTS: &[&str] = &["glb", "gltf", "fbx", "obj", "stl", "ply", "off", "3mf", "blend"];

/// Renders a preview of a file's bytes, or None when the format or content is not supported.
pub fn render(bytes: &[u8], ext: &str, size: u32) -> Option<RgbaImage> {
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    let r = std::panic::catch_unwind(|| {
        let sc = match ext.as_str() {
            "glb" | "gltf" => formats::gltf::load(bytes),
            "fbx" => formats::fbx::load(bytes),
            "obj" => formats::simple::obj(bytes),
            "stl" => formats::simple::stl(bytes),
            "ply" => formats::simple::ply(bytes),
            "off" => formats::simple::off(bytes),
            "3mf" => formats::misc::three_mf(bytes),
            "blend" => formats::misc::blend(bytes),
            _ => None,
        }?;
        if sc.is_empty() { return None; }
        raster::render(&sc, size)
    });
    r.ok().flatten()
}

/// Guess the format from content, for when Explorer gives a stream without a name.
pub fn sniff(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"glTF") { return Some("glb"); }
    if bytes.starts_with(b"Kaydara FBX Binary") || bytes.starts_with(b"; FBX") { return Some("fbx"); }
    if bytes.starts_with(b"BLENDER") { return Some("blend"); }
    if bytes.starts_with(b"ply") { return Some("ply"); }
    if bytes.starts_with(b"PK") { return Some("3mf"); }
    None
}
