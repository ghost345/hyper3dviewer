//! Windows file associations, per user (HKCU): "Open with" entries, default app, file-type icons
//! and the Explorer thumbnail provider. Driven from Settings > Files.

use serde::Serialize;

include!(concat!(env!("OUT_DIR"), "/embedded.rs"));

pub const APP: &str = "Hyper3DViewer";
const THUMB_CLSID: &str = "{F4A841CF-0803-4219-85A8-4E5F82E8E396}";
const THUMB_SHELLEX: &str = "{e357fccd-a995-4576-b01f-234630154e96}";
/// Formats the thumbnail DLL renders.
pub const THUMB_EXTS: &[&str] = &["glb", "gltf", "fbx", "obj", "stl", "ply", "off", "3mf", "blend"];

#[derive(Serialize)]
pub struct ExtStatus {
    pub ext: String,
    pub group: String,
    /// Hyper3DViewer opens it on double click
    pub ours: bool,
    /// ProgID of the app Windows uses now ("" when none)
    pub current: String,
}

#[derive(Serialize)]
pub struct Status {
    pub supported: bool,
    pub exts: Vec<ExtStatus>,
    pub thumbs: bool,
    pub thumbs_available: bool,
    pub thumb_exts: Vec<String>,
}

fn group_of(ext: &str) -> &'static str {
    FILE_ICONS.iter().find(|(_, e, _)| *e == ext).map(|(g, _, _)| *g).unwrap_or("model")
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn status(exts: &[String]) -> Status {
        Status {
            supported: false,
            exts: exts.iter().map(|e| ExtStatus { ext: e.clone(), group: group_of(e).into(), ours: false, current: String::new() }).collect(),
            thumbs: false,
            thumbs_available: false,
            thumb_exts: THUMB_EXTS.iter().map(|s| s.to_string()).collect(),
        }
    }
    pub fn apply(_all: &[String], _default: &[String], _thumbs: bool) -> Result<Vec<String>, String> { Err("Windows only".into()) }
    pub fn unregister_all() {}
    pub fn open_default_apps() {}
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::path::PathBuf;
    use winreg::enums::*;
    use winreg::RegKey;

    fn hkcu() -> RegKey { RegKey::predef(HKEY_CURRENT_USER) }
    fn classes() -> RegKey { hkcu().open_subkey_with_flags("Software\\Classes", KEY_ALL_ACCESS).unwrap_or_else(|_| hkcu().create_subkey("Software\\Classes").unwrap().0) }
    fn progid(ext: &str) -> String { format!("{APP}.{ext}") }
    fn data_dir() -> PathBuf {
        let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
        base.join(APP)
    }
    fn exe() -> String { std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default() }

    #[link(name = "shell32")]
    extern "system" {
        fn SHChangeNotify(event: i32, flags: u32, a: *const core::ffi::c_void, b: *const core::ffi::c_void);
    }
    fn notify() {
        const SHCNE_ASSOCCHANGED: i32 = 0x0800_0000;
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, 0, std::ptr::null(), std::ptr::null()) };
    }

    /// The app Windows opens a type with: the user's choice, else the class default.
    fn current(ext: &str) -> String {
        let uc = format!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.{ext}\\UserChoice");
        if let Ok(k) = hkcu().open_subkey(&uc) {
            if let Ok(v) = k.get_value::<String, _>("ProgId") { return v; }
        }
        RegKey::predef(HKEY_CLASSES_ROOT).open_subkey(format!(".{ext}")).and_then(|k| k.get_value::<String, _>("")).unwrap_or_default()
    }

    fn thumbs_on() -> bool {
        THUMB_EXTS.iter().any(|e| {
            classes().open_subkey(format!(".{e}\\ShellEx\\{THUMB_SHELLEX}")).and_then(|k| k.get_value::<String, _>("")).map(|v| v.eq_ignore_ascii_case(THUMB_CLSID)).unwrap_or(false)
        })
    }

    pub fn status(exts: &[String]) -> Status {
        Status {
            supported: true,
            exts: exts.iter().map(|e| {
                let cur = current(e);
                ExtStatus { ext: e.clone(), group: group_of(e).into(), ours: cur == progid(e), current: cur }
            }).collect(),
            thumbs: thumbs_on(),
            thumbs_available: !THUMBS_DLL.is_empty(),
            thumb_exts: THUMB_EXTS.iter().map(|s| s.to_string()).collect(),
        }
    }

    /// Writes a file only when its content changed (a loaded DLL cannot be overwritten).
    fn write_if_changed(path: &PathBuf, bytes: &[u8]) -> std::io::Result<()> {
        if std::fs::read(path).map(|b| b == bytes).unwrap_or(false) { return Ok(()); }
        if let Some(d) = path.parent() { std::fs::create_dir_all(d)?; }
        std::fs::write(path, bytes)
    }

    fn icon_path(ext: &str) -> Option<String> {
        let (g, e, bytes) = FILE_ICONS.iter().find(|(_, e, _)| *e == ext)?;
        let p = data_dir().join("file-icons").join(g).join(format!("{e}.ico"));
        write_if_changed(&p, bytes).ok()?;
        Some(p.to_string_lossy().into_owned())
    }

    fn register_progid(ext: &str) -> std::io::Result<()> {
        let c = classes();
        let (k, _) = c.create_subkey(progid(ext))?;
        k.set_value("", &format!("{} 3D file", ext.to_uppercase()))?;
        let icon = icon_path(ext).unwrap_or_else(|| format!("\"{}\",0", exe()));
        k.create_subkey("DefaultIcon")?.0.set_value("", &icon)?;
        k.create_subkey("shell\\open\\command")?.0.set_value("", &format!("\"{}\" \"%1\"", exe()))?;
        // "Open with" list and Windows' Default apps page
        c.create_subkey(format!(".{ext}\\OpenWithProgids"))?.0.set_value(progid(ext), &"")?;
        let (cap, _) = hkcu().create_subkey(format!("Software\\{APP}\\Capabilities"))?;
        cap.set_value("ApplicationName", &APP)?;
        cap.set_value("ApplicationDescription", &"Fast multi-format 3D viewer")?;
        cap.create_subkey("FileAssociations")?.0.set_value(format!(".{ext}"), &progid(ext))?;
        hkcu().create_subkey("Software\\RegisteredApplications")?.0.set_value(APP, &format!("Software\\{APP}\\Capabilities"))?;
        Ok(())
    }

    fn make_default(ext: &str) -> std::io::Result<()> {
        let c = classes();
        let (k, _) = c.create_subkey(format!(".{ext}"))?;
        let old: String = k.get_value("").unwrap_or_default();
        if old != progid(ext) {
            let (b, _) = hkcu().create_subkey(format!("Software\\{APP}\\Backup"))?;
            b.set_value(format!(".{ext}"), &old)?;
        }
        k.set_value("", &progid(ext))?;
        // an earlier choice made in Windows' "Open with" dialog wins over the class default;
        // it can be removed for most 3D types (Windows protects only a few, like .pdf and http)
        let fe = format!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.{ext}");
        if let Ok(f) = hkcu().open_subkey_with_flags(&fe, KEY_ALL_ACCESS) {
            let _ = f.delete_subkey_all("UserChoice");
        }
        Ok(())
    }

    fn drop_default(ext: &str) {
        let c = classes();
        if let Ok(k) = c.open_subkey_with_flags(format!(".{ext}"), KEY_ALL_ACCESS) {
            let cur: String = k.get_value("").unwrap_or_default();
            if cur == progid(ext) {
                let old: String = hkcu().open_subkey(format!("Software\\{APP}\\Backup")).and_then(|b| b.get_value(format!(".{ext}"))).unwrap_or_default();
                if old.is_empty() { let _ = k.delete_value(""); } else { let _ = k.set_value("", &old); }
            }
        }
        let uc = format!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.{ext}");
        if current(ext) == progid(ext) {
            if let Ok(f) = hkcu().open_subkey_with_flags(&uc, KEY_ALL_ACCESS) { let _ = f.delete_subkey_all("UserChoice"); }
        }
    }

    fn set_thumbs(on: bool) -> std::io::Result<()> {
        let c = classes();
        if on && !THUMBS_DLL.is_empty() {
            // a DLL Explorer has loaded cannot be replaced: use a name per content
            let h = THUMBS_DLL.iter().fold(0xcbf29ce484222325u64, |h, &b| (h ^ b as u64).wrapping_mul(0x100000001b3));
            let dll = data_dir().join(format!("h3thumbs-{:08x}.dll", h as u32));
            write_if_changed(&dll, THUMBS_DLL)?;
            let (k, _) = c.create_subkey(format!("CLSID\\{THUMB_CLSID}"))?;
            k.set_value("", &format!("{APP} thumbnails"))?;
            let (s, _) = k.create_subkey("InprocServer32")?;
            s.set_value("", &dll.to_string_lossy().into_owned())?;
            s.set_value("ThreadingModel", &"Apartment")?;
            for e in THUMB_EXTS {
                c.create_subkey(format!(".{e}\\ShellEx\\{THUMB_SHELLEX}"))?.0.set_value("", &THUMB_CLSID)?;
            }
        } else {
            for e in THUMB_EXTS {
                let p = format!(".{e}\\ShellEx\\{THUMB_SHELLEX}");
                let ours = c.open_subkey(&p).and_then(|k| k.get_value::<String, _>("")).map(|v| v.eq_ignore_ascii_case(THUMB_CLSID)).unwrap_or(false);
                if ours { let _ = c.delete_subkey_all(&p); }
            }
            let _ = c.delete_subkey_all(format!("CLSID\\{THUMB_CLSID}"));
        }
        Ok(())
    }

    /// Registers "Open with" and icons for all formats, makes `default` open here, others not.
    /// Returns the formats Windows still opens with another app.
    pub fn apply(all: &[String], default: &[String], thumbs: bool) -> Result<Vec<String>, String> {
        let r = (|| -> std::io::Result<()> {
            for e in all {
                register_progid(e)?;
                if default.contains(e) { make_default(e)?; } else { drop_default(e); }
            }
            set_thumbs(thumbs)
        })();
        notify();
        r.map_err(|e| e.to_string())?;
        Ok(default.iter().filter(|e| current(e) != progid(e)).cloned().collect())
    }

    /// Uninstall: remove everything this app wrote.
    pub fn unregister_all() {
        let c = classes();
        let exts: Vec<String> = FILE_ICONS.iter().map(|(_, e, _)| e.to_string()).collect();
        for e in &exts {
            drop_default(e);
            if let Ok(k) = c.open_subkey_with_flags(format!(".{e}\\OpenWithProgids"), KEY_ALL_ACCESS) { let _ = k.delete_value(progid(e)); }
            let _ = c.delete_subkey_all(progid(e));
        }
        let _ = set_thumbs(false);
        if let Ok(k) = hkcu().open_subkey_with_flags("Software\\RegisteredApplications", KEY_ALL_ACCESS) { let _ = k.delete_value(APP); }
        let _ = hkcu().delete_subkey_all(format!("Software\\{APP}"));
        notify();
    }

    pub fn open_default_apps() {
        let _ = std::process::Command::new("explorer.exe").arg(format!("ms-settings:defaultapps?registeredAppUser={APP}")).spawn();
    }
}

pub use imp::*;
