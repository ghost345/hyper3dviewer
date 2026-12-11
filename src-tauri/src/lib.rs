use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

mod assoc;

/// File passed on the command line ("Open with…" / double click on an associated file).
struct InitialFile(Mutex<Option<String>>);

fn file_arg(args: &[String]) -> Option<String> {
    args.iter()
        .skip(1)
        .find(|a| !a.starts_with('-') && Path::new(a).is_file())
        .cloned()
}

#[tauri::command]
fn initial_file(state: tauri::State<InitialFile>) -> Option<String> {
    state.0.lock().unwrap().take()
}

/// Supported files in the same folder as `path`, sorted naturally, for ←/→ browsing.
#[tauri::command]
fn list_siblings(path: String, exts: Vec<String>) -> Vec<String> {
    let p = PathBuf::from(&path);
    let Some(dir) = p.parent() else { return vec![path] };
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![path] };
    let mut files: Vec<String> = rd
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|f| {
            f.is_file()
                && f.extension()
                    .and_then(|e| e.to_str())
                    .map(|e| exts.iter().any(|x| x.eq_ignore_ascii_case(e)))
                    .unwrap_or(false)
        })
        .filter_map(|f| f.to_str().map(String::from))
        .collect();
    files.sort_by_key(|a| a.to_lowercase());
    files
}

#[tauri::command]
fn assoc_status(exts: Vec<String>) -> assoc::Status {
    assoc::status(&exts)
}

#[tauri::command]
fn assoc_apply(all: Vec<String>, default: Vec<String>, thumbs: bool) -> Result<Vec<String>, String> {
    assoc::apply(&all, &default, thumbs)
}

/// Opens Explorer with the file selected.
#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", path.replace('/', "\\")))
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let dir = PathBuf::from(&path).parent().map(|p| p.to_path_buf()).unwrap_or_default();
        std::process::Command::new("xdg-open").arg(dir).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn assoc_open_default_apps() {
    assoc::open_default_apps()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    // the uninstaller removes our file associations and thumbnail handler
    if args.iter().any(|a| a == "--unregister") {
        assoc::unregister_all();
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // A second launch (e.g. double click on another file) reuses this window.
            if let Some(f) = file_arg(&argv) {
                let _ = app.emit("open-file", f);
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(InitialFile(Mutex::new(file_arg(&args))))
        .invoke_handler(tauri::generate_handler![initial_file, list_siblings, assoc_status, assoc_apply, assoc_open_default_apps, reveal_in_explorer])
        .run(tauri::generate_context!())
        .expect("error while running Hyper3DViewer");
}
