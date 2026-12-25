//! Previews in the Explorer for files that are only in the cloud.
//!
//! The Explorer makes the preview of a file from its content, and that of an
//! online-only file isn't there. For folders of a sync provider it asks the
//! provider instead (`ThumbnailProvider` of the sync root): this class gives
//! it the small picture the server has made for the web app, the file itself
//! stays online.
//!
//! It asks for synced files that are on this device too, and shows nothing for
//! them otherwise: those get the preview Windows makes everywhere else.
//!
//! The class lives in a process of its own (`ondura-drive --thumbnails`),
//! started by COM when a preview is wanted and gone a minute after the last
//! one. Nothing of Ondura is loaded into the Explorer.
//!
//! Not in the package of the Store: its registry isn't the one the Explorer
//! reads.

#![cfg_attr(not(windows), allow(dead_code))]

use std::path::Path;

/// The argument COM starts this program with.
pub const ARGUMENT: &str = "--thumbnails";

/// What the server can make a preview of (`thumbs.rs` there). Asked for
/// nothing else: a folder may hold thousands of files.
const KINDS: &[&str] = &[
    "jpg", "jpeg", "jfif", "png", "gif", "webp", "bmp", "avif", "heic", "heif", "mp4", "m4v", "webm", "mov", "3gp", "mkv", "avi", "pdf", "docx", "odt", "rtf", "xlsx", "ods", "pptx", "odp",
    "whiteboard",
];

fn has_preview(path: &Path) -> bool {
    path.extension().is_some_and(|e| KINDS.contains(&e.to_string_lossy().to_ascii_lowercase().as_str()))
}

/// Why there is no preview.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Missing {
    /// There is none for this file.
    None,
    /// Not now: no network, signed out.
    Later,
}

/// Width and height within `most`, never larger than the picture itself.
fn fitted(width: u32, height: u32, most: u32) -> (u32, u32) {
    let longer = width.max(height);
    if longer <= most || longer == 0 {
        return (width, height);
    }
    let scaled = |side: u32| ((u64::from(side) * u64::from(most) + u64::from(longer) / 2) / u64::from(longer)).max(1) as u32;
    (scaled(width), scaled(height))
}

/// When the server may be asked again. A folder full of pictures would
/// otherwise knock with a wrong password until the server locks the sign-in.
struct Rest(std::sync::Mutex<Option<std::time::Instant>>);

impl Rest {
    fn over(&self) -> bool {
        self.0.lock().unwrap().is_none_or(|until| std::time::Instant::now() >= until)
    }

    /// `status`: the server's answer, 0 for none.
    fn after(&self, status: u16) {
        let long = matches!(status, 401 | 403 | 429);
        *self.0.lock().unwrap() = Some(std::time::Instant::now() + std::time::Duration::from_secs(if long { 15 * 60 } else { 30 }));
    }
}

static REST: Rest = Rest(std::sync::Mutex::new(None));

/// The server's preview of an item, in the account Ondura Drive syncs.
fn from_server(item: i64) -> Result<Vec<u8>, Missing> {
    use crate::ondura_account::{Request, request};
    // The Explorer asks for many at once.
    static ROOM: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    tauri::async_runtime::block_on(async {
        let _room = ROOM.acquire().await.map_err(|_| Missing::Later)?;
        if !REST.over() {
            return Err(Missing::Later);
        }
        let key = crate::drive_sync::config().account.ok_or(Missing::Later)?;
        let (account, password) = request(&key).map_err(|_| Missing::Later)?;
        match (Request { account: &account, password }).preview(item).await {
            Ok(Some(picture)) => Ok(picture),
            Ok(None) => Err(Missing::None),
            Err(status) => {
                tracing::warn!(status, "no previews from the server for now");
                REST.after(status);
                Err(Missing::Later)
            }
        }
    })
}

/// Runs the process the Explorer asks; returns the exit code.
#[cfg(windows)]
pub fn run() -> i32 {
    match serve(Box::new(from_server)) {
        Ok(()) => 0,
        Err(e) => {
            tracing::warn!(error = %e, "previews for the Explorer");
            1
        }
    }
}

#[cfg(windows)]
pub use imp::*;

#[cfg(windows)]
mod imp {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{OnceLock, mpsc};
    use std::time::{Duration, Instant};

    use windows::Win32::Foundation::{CLASS_E_NOAGGREGATION, E_FAIL, E_POINTER, E_UNEXPECTED};
    use windows::Win32::Graphics::Gdi::{BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateDIBSection, DIB_RGB_COLORS, DeleteObject, HBITMAP};
    use windows::Win32::Graphics::Imaging::{CLSID_WICImagingFactory, GUID_WICPixelFormat32bppPBGRA, IWICImagingFactory, WICBitmapDitherTypeNone, WICBitmapInterpolationModeFant, WICBitmapPaletteTypeCustom, WICDecodeMetadataCacheOnDemand};
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoRegisterClassObject, CoResumeClassObjects, CoRevokeClassObject, CoSuspendClassObjects, CoTaskMemFree, CoUninitialize, IClassFactory,
        IClassFactory_Impl, REGCLS_MULTIPLEUSE, REGCLS_SUSPENDED, STGM_READ, STGM_SHARE_DENY_NONE,
    };
    use windows::Win32::UI::Shell::PropertiesSystem::{IInitializeWithFile, IInitializeWithStream};
    use windows::Win32::UI::Shell::{
        ASSOCF_INIT_DEFAULTTOSTAR, ASSOCF_NOTRUNCATE, ASSOCSTR_SHELLEXTENSION, AssocQueryStringW, IInitializeWithItem, IInitializeWithItem_Impl, IShellItem, IThumbnailProvider, IThumbnailProvider_Impl, SHCreateItemFromParsingName, SHCreateMemStream, SHCreateStreamOnFileEx, SIGDN_FILESYSPATH,
        WTS_ALPHATYPE, WTSAT_ARGB,
    };
    use windows::core::{BOOL, Error, GUID, HRESULT, HSTRING, IUnknown, Interface, PCWSTR, PWSTR, Ref, Result, implement};

    use super::{Missing, fitted, has_preview};
    use crate::drive_cloud as cloud;

    /// The class the Explorer asks.
    pub const CLASS: GUID = GUID::from_u128(0x3470da7a_40ce_463a_ac00_2c1184bf2a41);
    /// The kind of shell extension that makes previews.
    const PREVIEWS: &str = "{e357fccd-a995-4576-b01f-234630154e96}";
    /// Failures of previews (thumbcache.h): "none for this file", kept until
    /// the file changes, and "its content can't be read now".
    const WTS_E_FAILEDEXTRACTION: HRESULT = HRESULT(0x8004_B200_u32 as i32);
    const WTS_E_DATAFILEUNAVAILABLE: HRESULT = HRESULT(0x8004_B204_u32 as i32);
    /// Without anything to do the process ends after this time.
    const IDLE: Duration = Duration::from_secs(60);
    /// The longest a preview made by another program may take.
    const PATIENCE: Duration = Duration::from_secs(20);

    /// Brings the preview of an item from the server.
    pub type Fetch = dyn Fn(i64) -> std::result::Result<Vec<u8>, Missing> + Send + Sync;
    static FETCH: OnceLock<Box<Fetch>> = OnceLock::new();

    /// Objects the Explorer holds, and when the last one came or went.
    static HELD: AtomicUsize = AtomicUsize::new(0);
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);

    struct Held;

    impl Held {
        fn new() -> Self {
            HELD.fetch_add(1, Ordering::SeqCst);
            *LAST.lock().unwrap() = Some(Instant::now());
            Self
        }
    }

    impl Drop for Held {
        fn drop(&mut self) {
            *LAST.lock().unwrap() = Some(Instant::now());
            HELD.fetch_sub(1, Ordering::SeqCst);
        }
    }

    fn idle() -> bool {
        // (A server that must not be asked is remembered only in here.)
        HELD.load(Ordering::SeqCst) == 0 && super::REST.over() && LAST.lock().unwrap().is_none_or(|t| t.elapsed() >= IDLE)
    }

    #[implement(IClassFactory)]
    struct Factory;

    impl IClassFactory_Impl for Factory_Impl {
        fn CreateInstance(&self, outer: Ref<IUnknown>, iid: *const GUID, object: *mut *mut core::ffi::c_void) -> Result<()> {
            if iid.is_null() || object.is_null() {
                return Err(E_POINTER.into());
            }
            if !outer.is_null() {
                return Err(CLASS_E_NOAGGREGATION.into());
            }
            let made: IThumbnailProvider = Preview { file: Mutex::new(None), _held: Held::new() }.into();
            // SAFETY: both pointers were checked, `query` sets the object.
            unsafe { made.query(iid, object).ok() }
        }

        fn LockServer(&self, _lock: BOOL) -> Result<()> {
            Ok(())
        }
    }

    #[implement(IInitializeWithItem, IThumbnailProvider)]
    struct Preview {
        file: Mutex<Option<PathBuf>>,
        _held: Held,
    }

    impl IInitializeWithItem_Impl for Preview_Impl {
        fn Initialize(&self, item: Ref<IShellItem>, _mode: u32) -> Result<()> {
            // SAFETY: the name is freed after it was copied.
            let path = unsafe {
                let name = item.ok()?.GetDisplayName(SIGDN_FILESYSPATH)?;
                let path = std::ffi::OsString::from_wide(name.as_wide());
                CoTaskMemFree(Some(name.0 as *const _));
                path
            };
            *self.file.lock().unwrap() = Some(path.into());
            Ok(())
        }
    }

    impl IThumbnailProvider_Impl for Preview_Impl {
        fn GetThumbnail(&self, most: u32, bitmap: *mut HBITMAP, alpha: *mut WTS_ALPHATYPE) -> Result<()> {
            if bitmap.is_null() || alpha.is_null() {
                return Err(E_POINTER.into());
            }
            let path = self.file.lock().unwrap().clone().ok_or(Error::from(E_UNEXPECTED))?;
            let (made, kind) = preview(&path, most.clamp(1, 2560)).inspect_err(|e| tracing::debug!(error = %e, "no preview"))?;
            // SAFETY: checked above; the caller owns the bitmap.
            unsafe {
                *bitmap = made;
                *alpha = kind;
            }
            Ok(())
        }
    }

    fn preview(path: &Path, most: u32) -> Result<(HBITMAP, WTS_ALPHATYPE)> {
        let none = || Error::from(WTS_E_FAILEDEXTRACTION);
        let online = std::fs::symlink_metadata(path).is_ok_and(|m| cloud::state(&m).dehydrated);
        // Reading an online-only file would download it: no other program
        // gets to see it.
        if !online && let Some(made) = usual(path, most) {
            return Ok(made);
        }
        if !has_preview(path) {
            return Err(none());
        }
        // The server's picture is of the file as it is there.
        let Some((item, synced)) = cloud::item_of(path) else { return Err(none()) };
        if !online && !synced {
            return Err(none());
        }
        let fetch = FETCH.get().ok_or(Error::from(E_UNEXPECTED))?;
        match fetch(item) {
            Ok(picture) => draw(&picture, most).map_err(|_| none()),
            Err(Missing::None) => Err(none()),
            Err(Missing::Later) => Err(WTS_E_DATAFILEUNAVAILABLE.into()),
        }
    }

    /// The preview Windows makes of a file on this device: from the program
    /// that is there for its kind, in a thread of its own, because it may
    /// hang.
    fn usual(path: &Path, most: u32) -> Option<(HBITMAP, WTS_ALPHATYPE)> {
        let path = path.to_path_buf();
        let (done, made) = mpsc::channel();
        std::thread::spawn(move || {
            // SAFETY: the thread's own COM, ended when nothing of it is left.
            let result = unsafe {
                let started = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
                let result = usual_here(&path, most);
                if started {
                    CoUninitialize();
                }
                result
            };
            if let Ok((bitmap, kind)) = result
                && done.send((bitmap.0 as isize, kind)).is_err()
            {
                // SAFETY: nobody waits for it any more.
                let _ = unsafe { DeleteObject(bitmap.into()) };
            }
        });
        made.recv_timeout(PATIENCE).ok().map(|(bitmap, kind)| (HBITMAP(bitmap as *mut _), kind))
    }

    unsafe fn usual_here(path: &Path, most: u32) -> Result<(HBITMAP, WTS_ALPHATYPE)> {
        let ext = HSTRING::from(format!(".{}", path.extension().unwrap_or_default().to_string_lossy()));
        let mut name = [0u16; 64];
        let mut len = name.len() as u32;
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let file = PCWSTR(wide.as_ptr());
        unsafe {
            AssocQueryStringW(ASSOCF_INIT_DEFAULTTOSTAR | ASSOCF_NOTRUNCATE, ASSOCSTR_SHELLEXTENSION, &ext, &HSTRING::from(PREVIEWS), Some(PWSTR(name.as_mut_ptr())), &mut len).ok()?;
            let class = windows::Win32::System::Com::CLSIDFromString(PCWSTR(name.as_ptr()))?;
            let made: IThumbnailProvider = CoCreateInstance(&class, None, CLSCTX_INPROC_SERVER | CLSCTX_LOCAL_SERVER)?;
            let ready = if let Ok(p) = made.cast::<IInitializeWithStream>() {
                p.Initialize(&SHCreateStreamOnFileEx(file, (STGM_READ | STGM_SHARE_DENY_NONE).0, 0, false, None)?, STGM_READ.0)
            } else if let Ok(p) = made.cast::<IInitializeWithItem>() {
                p.Initialize(&SHCreateItemFromParsingName::<_, _, IShellItem>(file, None)?, STGM_READ.0)
            } else {
                made.cast::<IInitializeWithFile>()?.Initialize(file, STGM_READ.0)
            };
            ready?;
            let (mut bitmap, mut kind) = (HBITMAP::default(), WTS_ALPHATYPE::default());
            made.GetThumbnail(most, &mut bitmap, &mut kind)?;
            if bitmap.is_invalid() { Err(E_FAIL.into()) } else { Ok((bitmap, kind)) }
        }
    }

    /// A picture (JPEG, PNG) as a bitmap whose longer side is at most `most`.
    pub(super) fn draw(picture: &[u8], most: u32) -> Result<(HBITMAP, WTS_ALPHATYPE)> {
        // SAFETY: sizes come from the picture and are used for both the
        // bitmap and its slice; the bitmap is deleted when it stays empty.
        unsafe {
            let wic: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            let stream = SHCreateMemStream(Some(picture)).ok_or(Error::from(E_FAIL))?;
            let frame = wic.CreateDecoderFromStream(&stream, std::ptr::null(), WICDecodeMetadataCacheOnDemand)?.GetFrame(0)?;
            let (mut width, mut height) = (0, 0);
            frame.GetSize(&mut width, &mut height)?;
            let (width, height) = fitted(width, height, most);
            if width == 0 || height == 0 || width.max(height) > most {
                return Err(E_FAIL.into());
            }
            let scaled = wic.CreateBitmapScaler()?;
            scaled.Initialize(&frame, width, height, WICBitmapInterpolationModeFant)?;
            let plain = wic.CreateFormatConverter()?;
            plain.Initialize(&scaled, &GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, None, 0.0, WICBitmapPaletteTypeCustom)?;

            // Rows from top to bottom: a negative height.
            let header = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: width as i32, biHeight: -(height as i32), biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() };
            let mut bits = std::ptr::null_mut();
            let bitmap = CreateDIBSection(None, &BITMAPINFO { bmiHeader: header, ..Default::default() }, DIB_RGB_COLORS, &mut bits, None, 0)?;
            let rows = std::slice::from_raw_parts_mut(bits as *mut u8, width as usize * height as usize * 4);
            if let Err(e) = plain.CopyPixels(std::ptr::null(), width * 4, rows) {
                let _ = DeleteObject(bitmap.into());
                return Err(e);
            }
            Ok((bitmap, WTSAT_ARGB))
        }
    }

    /// Answers the Explorer until it has no more questions.
    pub fn serve(fetch: Box<Fetch>) -> Result<()> {
        let _ = FETCH.set(fetch);
        *LAST.lock().unwrap() = Some(Instant::now());
        let factory: IClassFactory = Factory.into();
        // SAFETY: plain calls; COM is there for the whole process.
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            let class = CoRegisterClassObject(&CLASS, &factory, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE | REGCLS_SUSPENDED)?;
            CoResumeClassObjects()?;
            loop {
                std::thread::sleep(Duration::from_secs(5));
                if idle() {
                    // Nobody new from here on, unless somebody just came.
                    CoSuspendClassObjects()?;
                    if idle() {
                        break;
                    }
                    CoResumeClassObjects()?;
                }
            }
            CoRevokeClassObject(class)
        }
    }
}

/// A picture (BMP) of one colour (blue, green, red).
#[cfg(test)]
pub fn picture(width: u32, height: u32, colour: [u8; 3]) -> Vec<u8> {
    let row = (width * 3).next_multiple_of(4);
    let mut out = b"BM".to_vec();
    for n in [54 + row * height, 0, 54, 40, width, height, 1 | 24 << 16, 0, row * height, 2835, 2835, 0, 0] {
        out.extend(n.to_le_bytes());
    }
    for _ in 0..height {
        let from = out.len();
        (0..width).for_each(|_| out.extend(colour));
        out.resize(from + row as usize, 0);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_and_kinds() {
        assert_eq!(fitted(512, 384, 256), (256, 192));
        assert_eq!(fitted(384, 512, 256), (192, 256));
        assert_eq!(fitted(100, 80, 256), (100, 80));
        assert_eq!(fitted(10_000, 3, 256), (256, 1));
        assert_eq!(fitted(0, 0, 256), (0, 0));
        assert!(has_preview(Path::new("Bilder/IMG_1.JPG")) && has_preview(Path::new("a.docx")));
        assert!(!has_preview(Path::new("a.zip")) && !has_preview(Path::new("jpg")));
    }

    #[test]
    fn a_server_that_refuses_is_left_alone() {
        let rest = Rest(std::sync::Mutex::new(None));
        assert!(rest.over());
        rest.after(401);
        assert!(!rest.over());
        *rest.0.lock().unwrap() = Some(std::time::Instant::now());
        assert!(rest.over());
    }
}

/// With the Explorer's own interfaces, on a real Windows.
#[cfg(all(test, windows))]
mod explorer {
    use super::*;
    use crate::drive_cloud::{self as cloud, Wanted};
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{BITMAP, DIBSECTION, DeleteObject, GetObjectW, HBITMAP};
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
    use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_THUMBNAILONLY};
    use windows::core::HSTRING;

    const RED: [u8; 3] = [0, 0, 255];
    const GREEN: [u8; 3] = [0, 255, 0];

    /// Size and the colour in the middle.
    fn look(bitmap: HBITMAP) -> (i32, i32, [u8; 3]) {
        let mut b = DIBSECTION::default();
        let size = std::mem::size_of::<DIBSECTION>() as i32;
        // SAFETY: the size says what fits; the bits are those of the bitmap.
        unsafe {
            assert!(GetObjectW(bitmap.into(), size, Some(&mut b as *mut _ as *mut _)) >= std::mem::size_of::<BITMAP>() as i32);
            let b = b.dsBm;
            let at = (b.bmHeight / 2 * b.bmWidthBytes + b.bmWidth / 2 * i32::from(b.bmBitsPixel) / 8) as usize;
            let colour = if b.bmBits.is_null() { [1, 2, 3] } else { *(b.bmBits.cast::<u8>().add(at) as *const [u8; 3]) };
            let _ = DeleteObject(bitmap.into());
            (b.bmWidth, b.bmHeight, colour)
        }
    }

    #[test]
    fn pictures_become_bitmaps() {
        let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        assert_eq!(look(draw(&picture(400, 200, RED), 100).unwrap().0), (100, 50, RED));
        assert_eq!(look(draw(&picture(40, 20, GREEN), 100).unwrap().0), (40, 20, GREEN));
        assert!(draw(b"no picture", 100).is_err());
    }

    /// The other side of the next test, started by COM.
    #[test]
    #[ignore]
    fn serves_the_explorer() {
        crate::open_for_previews().unwrap();
        serve(Box::new(|item| if item == 2 { Ok(picture(400, 300, RED)) } else { Err(Missing::None) })).unwrap();
    }

    /// Starts it. (COM adds an argument of its own, which the
    /// test program doesn't know.)
    fn command() -> String {
        format!("cmd.exe /d /c {} --ignored --exact drive_thumbs::explorer::serves_the_explorer & rem", std::env::current_exe().unwrap().display())
    }

    /// What the Explorer gets for a file.
    fn shown(path: &Path, size: i32) -> Option<(i32, i32, [u8; 3])> {
        let item: windows::core::Result<IShellItemImageFactory> = unsafe { SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None) };
        item.and_then(|i| unsafe { i.GetImage(SIZE { cx: size, cy: size }, SIIGBF_THUMBNAILONLY) }).map(look).ok()
    }

    #[test]
    #[ignore]
    fn online_only_files_have_previews() {
        let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let asked = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let mut seen = Vec::new();
        // First as Windows does it by itself.
        for offered in [false, true] {
            let root = std::env::temp_dir().join(format!("ondura-previews-{offered}-{}", std::process::id()));
            std::fs::create_dir_all(&root).unwrap();
            let key = format!("previews-{offered}-{}", std::process::id());
            let list = asked.clone();
            let fetch = move |w: &Wanted, _: &mut dyn FnMut(&[u8]) -> Result<(), String>| {
                list.lock().unwrap().push(w.path.clone());
                Err("stays online".into())
            };
            if let Err(e) = cloud::register(&root, &key, "Ondura test", std::sync::Arc::new(fetch)) {
                println!("no sync root here: {e}");
                return;
            }
            let id = cloud::sync_root_id(&key);
            if offered {
                cloud::offer_previews(&id, &command()).unwrap();
            } else {
                let entry = format!(r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager\{id}");
                let _ = std::process::Command::new("reg").args(["delete", &entry, "/v", "ThumbnailProvider", "/f"]).output();
            }
            for folder in ["Online", "Hier"] {
                cloud::create_folder(&root, folder, 10, 1_700_000_000).unwrap();
            }
            for (name, item) in [("Foto.jpg", 2), ("Plan.pdf", 3), ("Paket.zip", 4), ("Online/Foto.jpg", 2)] {
                let path = root.join(name);
                cloud::create_file(path.parent().unwrap(), path.file_name().unwrap().to_str().unwrap(), item, 10_000, 1_700_000_000).unwrap();
            }
            for name in ["Neu.bmp", "Synchron.bmp", "Hier/Foto.bmp"] {
                std::fs::write(root.join(name), picture(400, 200, GREEN)).unwrap();
            }
            std::fs::write(root.join("Text.txt"), "Text").unwrap();
            cloud::mark_in_sync(&root.join("Synchron.bmp"), 5).unwrap();
            let names = ["Foto.jpg", "Plan.pdf", "Paket.zip", "Neu.bmp", "Synchron.bmp", "Text.txt", "Online", "Hier"];
            let found: Vec<_> = names.iter().map(|name| (*name, shown(&root.join(name), 256))).collect();
            println!("offered: {offered}, {found:?}");
            for name in ["Foto.jpg", "Plan.pdf", "Paket.zip", "Online/Foto.jpg"] {
                assert!(cloud::state(&std::fs::symlink_metadata(root.join(name)).unwrap()).dehydrated, "{name}");
            }
            seen.push(found);
            cloud::unregister(&root, &key);
            let _ = std::fs::remove_dir_all(&root);
        }
        assert_eq!(asked.lock().unwrap().len(), 0, "nothing is downloaded for a preview");
        assert_eq!(seen[1][0].1, Some((256, 192, RED)), "the server's picture");
        // Windows shows nothing by itself for a synced file, even with its
        // content here; everything else looks as it does without us.
        let without: Vec<_> = seen[0].iter().filter(|(_, look)| look.is_some()).collect();
        assert!(without.len() >= 3 && without.iter().all(|f| seen[1].contains(f)), "{without:?}");
        assert!(seen[1].contains(&("Synchron.bmp", Some((256, 128, GREEN)))));
    }
}
