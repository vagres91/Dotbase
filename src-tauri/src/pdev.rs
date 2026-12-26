//! DotBase Pdev — PDF, Word and Excel tools.
//!
//! The page does the PDF work itself (pdf-lib, pdf.js) and edits Word / Excel files (JSZip, SheetJS).
//! Rust only moves files: the system file picker, reading a file the user picked, saving with the
//! system save dialog, and converting between Office formats and PDF with LibreOffice (if installed).
//! Only files the user picked (or Pdev made) can be read or changed: nothing else on the disk is reachable.

use crate::util::{err, random_hex, Res};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

pub struct Pdev {
    allowed: Mutex<HashSet<PathBuf>>,
    dirs: Mutex<HashSet<PathBuf>>,
    startup: Mutex<Vec<PathBuf>>,
    unsaved: Mutex<Vec<String>>,
    work: PathBuf,
}

/// Files given on the command line (`dotbase --app pdev a.pdf`, or a double click in the file manager).
pub fn startup_files() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        if a == "--app" {
            args.next();
            continue;
        }
        if a.starts_with('-') {
            continue;
        }
        let p = match a.strip_prefix("file://") {
            Some(rest) => PathBuf::from(percent_decode(rest)),
            None => PathBuf::from(&a),
        };
        if p.is_file() {
            out.push(p.canonicalize().unwrap_or(p));
        }
    }
    out
}

impl Pdev {
    pub fn new(cache: PathBuf) -> Self {
        let work = cache.join("pdev");
        let _ = fs::remove_dir_all(&work); // converted files from an earlier run
        let startup = startup_files();
        let allowed: HashSet<PathBuf> = startup.iter().cloned().collect();
        Self { allowed: Mutex::new(allowed), dirs: Mutex::new(HashSet::new()), startup: Mutex::new(startup), unsaved: Mutex::new(Vec::new()), work }
    }
    fn allow(&self, p: &Path) {
        if let Ok(mut a) = self.allowed.lock() {
            a.insert(p.to_path_buf());
        }
    }
    fn checked(&self, path: &str) -> Res<PathBuf> {
        let p = PathBuf::from(path);
        let ok = self.allowed.lock().map(|a| a.contains(&p)).unwrap_or(false);
        if ok && p.is_file() {
            Ok(p)
        } else {
            Err("Pick the file again".into())
        }
    }
}

const MAX_READ: u64 = 300 * 1024 * 1024;

fn filters(kind: &str) -> Vec<(&'static str, &'static [&'static str])> {
    match kind {
        "pdf" => vec![("PDF", &["pdf"][..])],
        "word" => vec![("Word", &["docx", "doc", "odt", "rtf"][..])],
        "excel" => vec![("Excel", &["xlsx", "xls", "ods", "csv"][..])],
        "image" => vec![("Images", &["png", "jpg", "jpeg"][..])],
        "office" => vec![("Word, Excel, PowerPoint", &["docx", "doc", "odt", "rtf", "xlsx", "xls", "ods", "csv", "pptx", "ppt", "odp"][..])],
        _ => vec![("PDF, Word, Excel", &["pdf", "docx", "doc", "odt", "rtf", "xlsx", "xls", "ods", "csv"][..])],
    }
}

fn file_info(p: &Path) -> Value {
    let size = fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    json!({
        "path": p.to_string_lossy(),
        "name": p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        "ext": p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default(),
        "size": size,
    })
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(err)?
}

/// The system file picker. `kind`: pdf, word, excel, image, office or any.
#[tauri::command]
pub async fn pdev_pick(app: AppHandle, kind: String, multiple: bool) -> Res<Vec<Value>> {
    blocking(move || {
        let mut dlg = app.dialog().file().set_title("Pdev");
        for (name, ext) in filters(&kind) {
            dlg = dlg.add_filter(name, ext);
        }
        let picked: Vec<PathBuf> = if multiple {
            dlg.blocking_pick_files().unwrap_or_default().into_iter().filter_map(|f| f.into_path().ok()).collect()
        } else {
            dlg.blocking_pick_file().and_then(|f| f.into_path().ok()).into_iter().collect()
        };
        let st = app.state::<Pdev>();
        Ok(picked
            .iter()
            .filter(|p| p.is_file())
            .map(|p| {
                st.allow(p);
                file_info(p)
            })
            .collect())
    })
    .await
}

/// The bytes of a file the user picked (as an ArrayBuffer in the page).
#[tauri::command]
pub async fn pdev_read(app: AppHandle, path: String) -> Res<tauri::ipc::Response> {
    blocking(move || {
        let p = app.state::<Pdev>().checked(&path)?;
        if fs::metadata(&p).map_err(err)?.len() > MAX_READ {
            return Err("This file is too large (over 300 MB)".into());
        }
        Ok(tauri::ipc::Response::new(fs::read(&p).map_err(err)?))
    })
    .await
}

fn header(req: &tauri::ipc::Request<'_>, key: &str) -> String {
    req.headers().get(key).and_then(|v| v.to_str().ok()).map(percent_decode).unwrap_or_default()
}

/// Saves bytes made in the page (a merged PDF, a CSV …) where the user picks. Returns null if cancelled.
#[tauri::command]
pub async fn pdev_save(app: AppHandle, request: tauri::ipc::Request<'_>) -> Res<Option<Value>> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("No file data".into());
    };
    let bytes = bytes.clone();
    let name = clean_name(&header(&request, "x-name"));
    blocking(move || {
        let ext = Path::new(&name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        let mut dlg = app.dialog().file().set_title("Save").set_file_name(&name);
        if !ext.is_empty() {
            dlg = dlg.add_filter(ext.to_uppercase(), &[ext.as_str()]);
        }
        let Some(file) = dlg.blocking_save_file() else { return Ok(None) };
        let path = file.into_path().map_err(|_| "Can't save there".to_string())?;
        fs::write(&path, &bytes).map_err(err)?;
        app.state::<Pdev>().allow(&path);
        Ok(Some(file_info(&path)))
    })
    .await
}

/// Saves a copy of a file Pdev made or the user picked (for example a converted PDF).
#[tauri::command]
pub async fn pdev_save_copy(app: AppHandle, path: String) -> Res<Option<Value>> {
    blocking(move || {
        let st = app.state::<Pdev>();
        let src = st.checked(&path)?;
        let name = src.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".into());
        let Some(file) = app.dialog().file().set_title("Save").set_file_name(&name).blocking_save_file() else { return Ok(None) };
        let dst = file.into_path().map_err(|_| "Can't save there".to_string())?;
        fs::copy(&src, &dst).map_err(err)?;
        st.allow(&dst);
        Ok(Some(file_info(&dst)))
    })
    .await
}

/// Replaces a file in one step, so a crash or a full disk never leaves half a document behind.
fn replace_file(path: &Path, bytes: &[u8]) -> Res<()> {
    let target = path.canonicalize().map_err(err)?; // a link keeps pointing at the real file
    let meta = fs::metadata(&target).map_err(err)?;
    if meta.permissions().readonly() {
        return Err("This file is read-only. Use Save as".into());
    }
    let dir = target.parent().ok_or("Can't save there")?;
    let tmp = dir.join(format!(".pdev-{}.tmp", random_hex(6)?));
    let done = fs::File::create(&tmp)
        .and_then(|mut f| f.write_all(bytes).and_then(|_| f.sync_all()))
        .and_then(|_| fs::set_permissions(&tmp, meta.permissions()))
        .and_then(|_| fs::rename(&tmp, &target));
    if let Err(e) = done {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Couldn't save: {e}"));
    }
    Ok(())
}

/// Saves an edited document over the file the user opened.
#[tauri::command]
pub async fn pdev_write(app: AppHandle, request: tauri::ipc::Request<'_>) -> Res<Value> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("No file data".into());
    };
    let bytes = bytes.clone();
    let path = header(&request, "x-path");
    blocking(move || {
        let p = app.state::<Pdev>().checked(&path)?;
        replace_file(&p, &bytes)?;
        Ok(file_info(&p))
    })
    .await
}

/// Puts an edited document that is not saved yet into Pdev's own folder, so LibreOffice can convert it.
#[tauri::command]
pub async fn pdev_temp(app: AppHandle, request: tauri::ipc::Request<'_>) -> Res<Value> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("No file data".into());
    };
    let bytes = bytes.clone();
    let name = clean_name(&header(&request, "x-name"));
    blocking(move || {
        let st = app.state::<Pdev>();
        let dir = st.work.join(random_hex(6)?);
        fs::create_dir_all(&dir).map_err(err)?;
        let p = dir.join(&name);
        fs::write(&p, &bytes).map_err(err)?;
        st.allow(&p);
        Ok(file_info(&p))
    })
    .await
}

/// The page tells which open documents have changes that are not saved.
#[tauri::command]
pub fn pdev_unsaved(app: AppHandle, names: Vec<String>) {
    if let Ok(mut u) = app.state::<Pdev>().unsaved.lock() {
        *u = names;
    }
}

/// Leaves DotBase, but asks first when a document has unsaved changes.
pub fn quit(app: &AppHandle) {
    let names = app.state::<Pdev>().unsaved.lock().map(|u| u.clone()).unwrap_or_default();
    if names.is_empty() {
        app.exit(0);
        return;
    }
    let handle = app.clone();
    app.dialog()
        .message(format!("{} has changes that are not saved. Close without saving?", names.join(", ")))
        .title("DotBase Pdev")
        .buttons(MessageDialogButtons::OkCancelCustom("Close without saving".into(), "Keep editing".into()))
        .show(move |close| {
            if close {
                handle.exit(0);
            }
        });
}

/// Closing the window with unsaved documents asks first.
pub fn guard_close(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let handle = app.clone();
    w.on_window_event(move |event| {
        let WindowEvent::CloseRequested { api, .. } = event else { return };
        let unsaved = handle.state::<Pdev>().unsaved.lock().map(|u| !u.is_empty()).unwrap_or(false);
        #[cfg(desktop)]
        let hides = crate::tray::close_to_tray(&handle);
        #[cfg(mobile)]
        let hides = false;
        if unsaved && !hides {
            api.prevent_close();
            quit(&handle);
        }
    });
}

/// Picks a folder for tools that make several files (Split, PDF → images).
#[tauri::command]
pub async fn pdev_pick_dir(app: AppHandle) -> Res<Option<String>> {
    // There is no folder picker on the iPhone (Pdev is not shown there).
    #[cfg(mobile)]
    {
        let _ = app;
        return Err("Not available on the phone".into());
    }
    #[cfg(desktop)]
    blocking(move || {
        let Some(dir) = app.dialog().file().set_title("Save into this folder").blocking_pick_folder().and_then(|f| f.into_path().ok()) else {
            return Ok(None);
        };
        if let Ok(mut d) = app.state::<Pdev>().dirs.lock() {
            d.insert(dir.clone());
        }
        Ok(Some(dir.to_string_lossy().to_string()))
    })
    .await
}

/// Writes one file into a folder picked with pdev_pick_dir (never over an existing file).
#[tauri::command]
pub async fn pdev_write_in(app: AppHandle, request: tauri::ipc::Request<'_>) -> Res<Value> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("No file data".into());
    };
    let bytes = bytes.clone();
    let dir = PathBuf::from(header(&request, "x-dir"));
    let name = clean_name(&header(&request, "x-name"));
    blocking(move || {
        let st = app.state::<Pdev>();
        if !st.dirs.lock().map(|d| d.contains(&dir)).unwrap_or(false) {
            return Err("Pick the folder again".into());
        }
        let mut target = dir.join(&name);
        let (stem, ext) = match name.rsplit_once('.') {
            Some((s, e)) => (s.to_string(), format!(".{e}")),
            None => (name.clone(), String::new()),
        };
        let mut n = 2;
        while target.exists() {
            target = dir.join(format!("{stem} ({n}){ext}"));
            n += 1;
        }
        fs::write(&target, &bytes).map_err(err)?;
        st.allow(&target);
        Ok(file_info(&target))
    })
    .await
}

fn soffice() -> Option<PathBuf> {
    let names = ["soffice", "libreoffice"];
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        for n in names {
            let p = dir.join(n);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    ["/usr/bin/soffice", "/usr/lib/libreoffice/program/soffice", "/opt/libreoffice/program/soffice", "/snap/bin/libreoffice"]
        .iter()
        .map(PathBuf::from)
        .find(|p| p.is_file())
}

/// The files DotBase was opened with (given once).
#[tauri::command]
pub fn pdev_startup(app: AppHandle) -> Vec<Value> {
    let st = app.state::<Pdev>();
    let files: Vec<PathBuf> = st.startup.lock().map(|mut s| std::mem::take(&mut *s)).unwrap_or_default();
    files.iter().map(|p| file_info(p)).collect()
}

const MIMES: [(&str, &str); 9] = [
    ("pdf", "application/pdf"),
    ("word", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ("word", "application/msword"),
    ("word", "application/vnd.oasis.opendocument.text"),
    ("excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ("excel", "application/vnd.ms-excel"),
    ("excel", "application/vnd.oasis.opendocument.spreadsheet"),
    ("excel", "text/csv"),
    ("word", "application/rtf"),
];
const DESKTOP: &str = "dotbase-pdev.desktop";

fn xdg_default(mime: &str) -> String {
    crate::util::cmd("xdg-mime")
        .args(["query", "default", mime])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
}

/// Which kinds of files already open with Pdev: { pdf: true, word: false, excel: false, app: "okularApplication_pdf.desktop" }.
#[tauri::command]
pub async fn pdev_default_status() -> Res<Value> {
    blocking(|| {
        let mut out = serde_json::Map::new();
        for kind in ["pdf", "word", "excel"] {
            let mime = MIMES.iter().find(|m| m.0 == kind).map(|m| m.1).unwrap_or("");
            out.insert(kind.into(), json!(xdg_default(mime) == DESKTOP));
        }
        out.insert("pdfApp".into(), json!(xdg_default("application/pdf")));
        Ok(Value::Object(out))
    })
    .await
}

/// Makes Pdev the app that opens these kinds of files for this user (no password needed).
#[tauri::command]
pub async fn pdev_make_default(kinds: Vec<String>) -> Res<Value> {
    blocking(move || {
        for (kind, mime) in MIMES.iter().filter(|m| kinds.iter().any(|k| k == m.0)) {
            let ok = crate::util::cmd("xdg-mime")
                .args(["default", DESKTOP, mime])
                .stdin(Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if !ok {
                return Err(format!("Couldn't set Pdev for {kind} files (xdg-mime failed)"));
            }
        }
        Ok(json!({ "ok": true }))
    })
    .await
}

#[tauri::command]
pub fn pdev_tools() -> Value {
    json!({ "libreoffice": soffice().map(|p| p.to_string_lossy().to_string()) })
}

/// Converts with LibreOffice: Word / Excel / PowerPoint → PDF, PDF → Word, CSV ↔ Excel …
/// `to` is LibreOffice's target, e.g. "pdf", "docx", "xlsx", "csv".
#[tauri::command]
pub async fn pdev_convert(app: AppHandle, path: String, to: String) -> Res<Value> {
    blocking(move || {
        if !matches!(to.as_str(), "pdf" | "docx" | "odt" | "xlsx" | "ods" | "csv" | "html" | "txt" | "pptx") {
            return Err("Unknown target format".into());
        }
        let st = app.state::<Pdev>();
        let src = st.checked(&path)?;
        let office = soffice().ok_or("LibreOffice is not installed (sudo apt install libreoffice)")?;
        let out = st.work.join(random_hex(6)?);
        fs::create_dir_all(&out).map_err(err)?;
        // A separate profile, so an open LibreOffice window does not block the conversion.
        let profile = format!("-env:UserInstallation=file://{}", st.work.join("lo-profile").to_string_lossy());
        let pdf_in = src.extension().map_or(false, |e| e.eq_ignore_ascii_case("pdf"));
        let mut cmd = crate::util::cmd(office);
        cmd.arg(profile).arg("--headless");
        if pdf_in {
            cmd.arg("--infilter=writer_pdf_import"); // PDF → Word goes through Writer
        }
        let target = if to == "csv" { "csv:Text - txt - csv (StarCalc):44,34,76,1".to_string() } else { to.clone() };
        let status = cmd
            .arg("--convert-to")
            .arg(&target)
            .arg("--outdir")
            .arg(&out)
            .arg(&src)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("LibreOffice did not start: {e}"))?;
        let made = fs::read_dir(&out)
            .map_err(err)?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .find(|p| p.is_file());
        match made {
            Some(p) => {
                st.allow(&p);
                Ok(file_info(&p))
            }
            None => Err(format!(
                "LibreOffice could not convert this file. {}",
                String::from_utf8_lossy(&status.stderr).lines().last().unwrap_or("")
            )),
        }
    })
    .await
}

/// Opens a file with the system's own app (PDF viewer, LibreOffice …).
#[tauri::command]
pub async fn pdev_open(app: AppHandle, path: String) -> Res<()> {
    blocking(move || {
        let p = app.state::<Pdev>().checked(&path)?;
        crate::system::open(p.as_os_str())
    })
    .await
}

#[tauri::command]
pub async fn pdev_reveal(app: AppHandle, path: String) -> Res<()> {
    blocking(move || {
        let p = app.state::<Pdev>().checked(&path)?;
        crate::system::reveal(&p)
    })
    .await
}

fn clean_name(s: &str) -> String {
    let n: String = s
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c })
        .collect();
    let n = n.trim().trim_start_matches('.').to_string();
    if n.is_empty() {
        "file".into()
    } else {
        n.chars().take(150).collect()
    }
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or(""), 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(clean_name("../a/b.pdf"), "_a_b.pdf");
        assert_eq!(clean_name(""), "file");
        assert_eq!(percent_decode("Merged%20file.pdf"), "Merged file.pdf");
        assert_eq!(percent_decode("%C3%A7.pdf"), "ç.pdf");
    }

    #[test]
    fn replaces_whole_file() {
        let dir = std::env::temp_dir().join("pdev-replace-test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let f = dir.join("a.docx");
        fs::write(&f, b"a long first version").unwrap();
        replace_file(&f, b"new").unwrap();
        assert_eq!(fs::read(&f).unwrap(), b"new");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1); // no leftovers
        assert!(replace_file(&dir.join("missing.docx"), b"x").is_err());
    }

    #[test]
    fn only_picked_files() {
        let p = Pdev::new(std::env::temp_dir().join("pdev-test"));
        assert!(p.checked("/etc/passwd").is_err());
        let f = std::env::temp_dir().join("pdev-test-file.txt");
        fs::write(&f, b"x").unwrap();
        p.allow(&f);
        assert!(p.checked(&f.to_string_lossy()).is_ok());
    }
}
