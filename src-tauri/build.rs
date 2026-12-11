use std::path::Path;

fn main() {
    // Embed the file-type icons and the Explorer thumbnail DLL in the exe, so the portable exe
    // can register them too (Settings > Files writes them under %LOCALAPPDATA%\Hyper3DViewer).
    let out = std::env::var("OUT_DIR").unwrap();
    let mut code = String::from("pub static FILE_ICONS: &[(&str, &str, &[u8])] = &[\n");
    for group in ["model", "cad", "points", "assimp"] {
        let dir = Path::new("file-icons").join(group);
        let mut names: Vec<_> = std::fs::read_dir(&dir).map(|r| r.filter_map(|e| e.ok()).map(|e| e.path()).collect()).unwrap_or_default();
        names.sort();
        for p in names {
            if p.extension().and_then(|e| e.to_str()) != Some("ico") { continue; }
            let ext = p.file_stem().unwrap().to_str().unwrap().to_string();
            let abs = std::fs::canonicalize(&p).unwrap();
            code += &format!("    ({:?}, {:?}, include_bytes!({:?})),\n", group, ext, abs);
        }
    }
    code += "];\n";
    // built by CI before the app (cargo build --release in thumbs/); empty when missing
    let dll = Path::new("../thumbs/target/release/h3thumbs.dll");
    let dll_out = Path::new(&out).join("h3thumbs.dll");
    if dll.exists() { std::fs::copy(dll, &dll_out).unwrap(); } else { std::fs::write(&dll_out, b"").unwrap(); }
    code += &format!("pub static THUMBS_DLL: &[u8] = include_bytes!({:?});\n", dll_out);
    std::fs::write(Path::new(&out).join("embedded.rs"), code).unwrap();
    println!("cargo:rerun-if-changed=file-icons");
    println!("cargo:rerun-if-changed=../thumbs/target/release/h3thumbs.dll");
    tauri_build::build()
}
