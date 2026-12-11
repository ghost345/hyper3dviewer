//! Explorer thumbnail provider (IThumbnailProvider + IInitializeWithStream), registered per user
//! by Hyper3DViewer (Settings > Files). Runs in Explorer's isolated thumbnail process.
#![allow(non_snake_case)]

use std::ffi::c_void;
use std::sync::Mutex;
use windows::core::{implement, IUnknown, Interface, Result, GUID, HRESULT};
use windows::Win32::Foundation::{BOOL, CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, E_FAIL, E_INVALIDARG, E_POINTER, S_FALSE};
use windows::Win32::Graphics::Gdi::{CreateDIBSection, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP};
use windows::Win32::System::Com::{CoTaskMemFree, IClassFactory, IClassFactory_Impl, IStream, STATFLAG_DEFAULT, STATSTG, STREAM_SEEK_SET};
use windows::Win32::UI::Shell::PropertiesSystem::{IInitializeWithStream, IInitializeWithStream_Impl};
use windows::Win32::UI::Shell::{IThumbnailProvider, IThumbnailProvider_Impl, WTSAT_ARGB, WTS_ALPHATYPE};

/// {F4A841CF-0803-4219-85A8-4E5F82E8E396}
pub const CLSID_H3_THUMBS: GUID = GUID::from_u128(0xf4a841cf_0803_4219_85a8_4e5f82e8e396);
const MAX_BYTES: usize = 512 << 20;

#[implement(IThumbnailProvider, IInitializeWithStream)]
struct Provider {
    data: Mutex<Option<(Vec<u8>, String)>>,
}

impl IInitializeWithStream_Impl for Provider_Impl {
    fn Initialize(&self, pstream: Option<&IStream>, _grfmode: u32) -> Result<()> {
        let s = pstream.ok_or(E_INVALIDARG)?;
        // the stream's name gives the extension
        let mut ext = String::new();
        unsafe {
            let mut st = STATSTG::default();
            if s.Stat(&mut st, STATFLAG_DEFAULT).is_ok() && !st.pwcsName.is_null() {
                let name = st.pwcsName.to_string().unwrap_or_default();
                CoTaskMemFree(Some(st.pwcsName.0 as *const c_void));
                ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
            }
            let _ = s.Seek(0, STREAM_SEEK_SET, None);
        }
        let mut buf = Vec::new();
        let mut chunk = vec![0u8; 1 << 20];
        loop {
            let mut read = 0u32;
            let hr = unsafe { s.Read(chunk.as_mut_ptr() as *mut c_void, chunk.len() as u32, Some(&mut read)) };
            if hr.is_err() { return Err(hr.into()); }
            if read == 0 { break; }
            buf.extend_from_slice(&chunk[..read as usize]);
            if buf.len() > MAX_BYTES { return Err(E_FAIL.into()); }
        }
        if ext.is_empty() || !crate::EXTS.contains(&ext.as_str()) {
            ext = crate::sniff(&buf).unwrap_or("").to_string();
        }
        *self.data.lock().unwrap() = Some((buf, ext));
        Ok(())
    }
}

impl IThumbnailProvider_Impl for Provider_Impl {
    fn GetThumbnail(&self, cx: u32, phbmp: *mut HBITMAP, pdwalpha: *mut WTS_ALPHATYPE) -> Result<()> {
        if phbmp.is_null() || pdwalpha.is_null() { return Err(E_POINTER.into()); }
        let guard = self.data.lock().unwrap();
        let (bytes, ext) = guard.as_ref().ok_or(E_FAIL)?;
        let size = cx.clamp(16, 1024);
        let img = crate::render(bytes, ext, size).ok_or(E_FAIL)?;
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: size as i32,
                biHeight: -(size as i32), // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        let hbmp = unsafe { CreateDIBSection(None, &bmi, DIB_RGB_COLORS, &mut bits, None, 0)? };
        if bits.is_null() { return Err(E_FAIL.into()); }
        let dst = unsafe { std::slice::from_raw_parts_mut(bits as *mut u8, (size * size * 4) as usize) };
        for (d, s) in dst.chunks_exact_mut(4).zip(img.pixels()) {
            d[0] = s[2]; d[1] = s[1]; d[2] = s[0]; d[3] = s[3]; // BGRA
        }
        unsafe {
            *phbmp = hbmp;
            *pdwalpha = WTSAT_ARGB;
        }
        Ok(())
    }
}

#[implement(IClassFactory)]
struct Factory;

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(&self, punkouter: Option<&IUnknown>, riid: *const GUID, ppvobject: *mut *mut c_void) -> Result<()> {
        if punkouter.is_some() { return Err(CLASS_E_NOAGGREGATION.into()); }
        let unk: IUnknown = Provider { data: Mutex::new(None) }.into();
        unsafe { unk.query(riid, ppvobject).ok() }
    }
    fn LockServer(&self, _flock: BOOL) -> Result<()> { Ok(()) }
}

#[no_mangle]
pub unsafe extern "system" fn DllGetClassObject(rclsid: *const GUID, riid: *const GUID, ppv: *mut *mut c_void) -> HRESULT {
    if rclsid.is_null() || riid.is_null() || ppv.is_null() { return E_POINTER; }
    if *rclsid != CLSID_H3_THUMBS { return CLASS_E_CLASSNOTAVAILABLE; }
    let f: IClassFactory = Factory.into();
    f.query(riid, ppv)
}

#[no_mangle]
pub extern "system" fn DllCanUnloadNow() -> HRESULT {
    S_FALSE
}
