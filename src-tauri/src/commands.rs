//! Everything the UI can call. Slow work is `async` + `blocking` so the window
//! never freezes.

use crate::util::{cache_key, err, random_hex, write_atomic, Res};
use crate::{ffmpeg, library, net, store::public_profile, system, voice, Core};
use serde_json::{json, Value};
use std::{
    ffi::OsStr,
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(err)?
}

/// Only files inside the library or DotBase's own folders may be used.
fn checked(core: &Core, path: &str) -> Res<PathBuf> {
    let p = PathBuf::from(path);
    if crate::server::allowed(&p, &core.roots) {
        Ok(p)
    } else {
        Err("This file is outside the DotBase folder".into())
    }
}

#[tauri::command]
pub fn media_info(app: AppHandle) -> Value {
    let core = app.state::<Core>();
    json!({ "port": core.port, "token": core.token })
}

#[tauri::command]
pub fn get_state(app: AppHandle) -> Res<Value> {
    app.state::<Core>().store.public_state()
}

fn scan_one(app: &AppHandle, cat: &str) -> Res<Vec<Value>> {
    let core = app.state::<Core>();
    let root = core.store.root()?;
    Ok(library::scan(&root, cat, &core.cache.join("covers"), &core.tags))
}

#[tauri::command]
pub async fn scan(app: AppHandle, cat: String) -> Res<Vec<Value>> {
    blocking(move || scan_one(&app, &cat)).await
}

#[tauri::command]
pub async fn scan_all(app: AppHandle) -> Res<Value> {
    blocking(move || {
        let mut out = json!({});
        for cat in library::CATEGORIES {
            out[cat] = Value::Array(scan_one(&app, cat)?);
        }
        Ok(out)
    })
    .await
}

#[tauri::command]
pub async fn save_settings(app: AppHandle, settings: Value) -> Res<Value> {
    blocking(move || {
        let core = app.state::<Core>();
        let old_root = core.store.root()?;
        if let Some(new_root) = settings["rootPath"].as_str() {
            let new_root = PathBuf::from(new_root);
            if new_root != old_root {
                if !new_root.is_absolute() {
                    return Err("The DotBase folder must be a full path".into());
                }
                library::ensure_folders(&new_root).map_err(err)?;
            }
        }
        let saved = core.store.save_settings(settings)?;
        if core.store.root()? != old_root {
            crate::use_root(&app)?;
        }
        Ok(saved)
    })
    .await
}

#[tauri::command]
pub async fn choose_root(app: AppHandle) -> Res<Option<String>> {
    blocking(move || {
        let current = app.state::<Core>().store.root()?;
        Ok(app
            .dialog()
            .file()
            .set_directory(current)
            .blocking_pick_folder()
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned()))
    })
    .await
}

/// WebKit's own `confirm()` is not reliable inside Tauri.
#[tauri::command]
pub async fn confirm_dialog(app: AppHandle, message: String) -> Res<bool> {
    blocking(move || {
        Ok(app
            .dialog()
            .message(message)
            .title("DotBase")
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show())
    })
    .await
}

#[tauri::command]
pub async fn open_folder(app: AppHandle, cat: String) -> Res<()> {
    blocking(move || {
        let folder = library::folder_name(&cat).ok_or("Unknown category")?;
        let dir = app.state::<Core>().store.root()?.join(folder);
        fs::create_dir_all(&dir).map_err(err)?;
        system::open(dir.as_os_str())
    })
    .await
}

#[tauri::command]
pub async fn show_in_folder(app: AppHandle, path: String) -> Res<()> {
    blocking(move || {
        let p = checked(&app.state::<Core>(), &path)?;
        system::reveal(&p)
    })
    .await
}

/// Opens a document (PDF and so on) in the system's default viewer.
#[tauri::command]
pub async fn open_document(app: AppHandle, path: String) -> Res<()> {
    blocking(move || {
        let p = checked(&app.state::<Core>(), &path)?;
        let is_pdf = p.extension().map_or(false, |e| e.eq_ignore_ascii_case("pdf"));
        if !is_pdf {
            return Err("Only PDF documents can be opened this way".into());
        }
        system::open(p.as_os_str())
    })
    .await
}

#[tauri::command]
pub async fn open_external(url: String) -> Res<()> {
    blocking(move || {
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            return Err("Only web links can be opened".into());
        }
        system::open(OsStr::new(&url))
    })
    .await
}

#[tauri::command]
pub async fn open_planetarium() -> Res<()> {
    blocking(|| system::open(OsStr::new("https://stellarium-web.org"))).await
}

#[tauri::command]
pub fn set_progress(app: AppHandle, path: String, info: Value) -> Res<()> {
    app.state::<Core>().store.set_progress(path, info)
}

#[tauri::command]
pub fn add_recent(app: AppHandle, item: Value) -> Res<()> {
    app.state::<Core>().store.add_recent(item)
}

#[tauri::command]
pub fn save_playlists(app: AppHandle, playlists: Value) -> Res<Value> {
    app.state::<Core>().store.update(|v| {
        v["playlists"] = playlists;
        v["playlists"].clone()
    })
}

#[tauri::command]
pub fn save_yt(app: AppHandle, list: Value) -> Res<Value> {
    app.state::<Core>().store.update(|v| {
        v["yt"] = list;
        v["yt"].clone()
    })
}

#[tauri::command]
pub fn thumb_get(app: AppHandle, path: String, mtime: u64) -> Option<String> {
    let file = app
        .state::<Core>()
        .cache
        .join("thumbs")
        .join(format!("{}.jpg", cache_key(&path, mtime)));
    file.is_file().then(|| file.to_string_lossy().into_owned())
}

fn decode_data_url(data: &str) -> Res<(&'static str, Vec<u8>)> {
    use base64::Engine;
    let (head, body) = data.split_once(',').ok_or("Not an image")?;
    let ext = match head {
        "data:image/jpeg;base64" => "jpg",
        "data:image/png;base64" => "png",
        _ => return Err("Unsupported image type".into()),
    };
    let bytes = base64::engine::general_purpose::STANDARD.decode(body).map_err(err)?;
    if bytes.len() > 12 * 1024 * 1024 {
        return Err("The image is too large".into());
    }
    Ok((ext, bytes))
}

#[tauri::command]
pub fn thumb_save(app: AppHandle, path: String, mtime: u64, data: String) -> Res<String> {
    let (_, bytes) = decode_data_url(&data)?;
    let file = app
        .state::<Core>()
        .cache
        .join("thumbs")
        .join(format!("{}.jpg", cache_key(&path, mtime)));
    write_atomic(&file, &bytes)?;
    Ok(file.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn thumb_ff(app: AppHandle, path: String, mtime: u64) -> Res<Option<Value>> {
    blocking(move || {
        let core = app.state::<Core>();
        let input = checked(&core, &path)?;
        let _one_at_a_time = core.thumb_lock.lock().map_err(err)?;
        let dir = core.cache.join("thumbs");
        fs::create_dir_all(&dir).map_err(err)?;
        let output = dir.join(format!("{}.jpg", cache_key(&path, mtime)));
        let (duration, _, _) = ffmpeg::probe(&input);
        if !output.is_file() && !ffmpeg::video_thumb(&input, &output, duration) {
            return Ok(None);
        }
        Ok(Some(json!({ "file": output.to_string_lossy(), "duration": duration })))
    })
    .await
}

#[tauri::command]
pub async fn image_prepare(app: AppHandle, path: String, mtime: u64) -> Res<Option<String>> {
    blocking(move || {
        let core = app.state::<Core>();
        let input = checked(&core, &path)?;
        let _one_at_a_time = core.image_lock.lock().map_err(err)?;
        let dir = core.cache.join("images");
        fs::create_dir_all(&dir).map_err(err)?;
        let output = dir.join(format!("{}.jpg", cache_key(&path, mtime)));
        let ready = output.is_file() || ffmpeg::convert_image(&input, &output);
        Ok(ready.then(|| output.to_string_lossy().into_owned()))
    })
    .await
}

#[tauri::command]
pub async fn video_prepare(app: AppHandle, path: String, mtime: u64) -> Res<Value> {
    blocking(move || {
        if !ffmpeg::available() {
            return Ok(json!({ "ok": false, "error": "no-ffmpeg" }));
        }
        let core = app.state::<Core>();
        let input = checked(&core, &path)?;
        // One conversion at a time; a second request waits and then finds the file.
        let _one_at_a_time = core.video_lock.lock().map_err(err)?;
        let dir = core.cache.join("videos");
        fs::create_dir_all(&dir).map_err(err)?;
        let output = dir.join(format!("{}.mp4", cache_key(&path, mtime)));
        if !output.is_file() {
            let progress = |pct: u32| {
                let _ = app.emit("transcode-progress", json!({ "path": path, "pct": pct }));
            };
            if let Err(e) = ffmpeg::convert_video(&input, &output, progress) {
                return Ok(json!({ "ok": false, "error": e }));
            }
        }
        Ok(json!({ "ok": true, "file": output.to_string_lossy() }))
    })
    .await
}

/// Stores a playlist cover or avatar and returns its path.
#[tauri::command]
pub fn save_image(app: AppHandle, name: String, data: String) -> Res<String> {
    let (ext, bytes) = decode_data_url(&data)?;
    let safe: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(60)
        .collect();
    // A new file name each time keeps the WebView from showing the old picture.
    let file = app
        .state::<Core>()
        .images
        .join(format!("{safe}-{}.{ext}", random_hex(4)?));
    write_atomic(&file, &bytes)?;
    Ok(file.to_string_lossy().into_owned())
}

fn hash_password(password: &str) -> Res<String> {
    const ROUNDS: u32 = 210_000;
    let salt = random_hex(16)?;
    let mut out = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<sha2::Sha256>(password.as_bytes(), salt.as_bytes(), ROUNDS, &mut out);
    Ok(format!("pbkdf2-sha256${ROUNDS}${salt}${}", crate::util::to_hex(&out)))
}

#[tauri::command]
pub async fn save_profile(app: AppHandle, profile: Value) -> Res<Value> {
    blocking(move || {
        let hash = match profile["password"].as_str() {
            Some(p) if !p.is_empty() => Some(hash_password(p)?),
            _ => None,
        };
        app.state::<Core>().store.update(|v| {
            // A missing key means "unchanged"; an empty avatar means "removed".
            for key in ["name", "email", "avatar"] {
                if let Some(s) = profile[key].as_str() {
                    v["profile"][key] = json!(s);
                }
            }
            if let Some(h) = hash {
                v["profile"]["passwordHash"] = json!(h);
            }
            public_profile(&v["profile"])
        })
    })
    .await
}

fn model_for(app: &AppHandle) -> Res<PathBuf> {
    let core = app.state::<Core>();
    let state = core.store.public_state()?;
    let requested = state["settings"]["voiceModel"].as_str().unwrap_or("base");
    let _one_download = core.model_lock.lock().map_err(err)?;
    let report = |status: &str, pct: u32| {
        let _ = app.emit("voice-progress", json!({ "status": status, "pct": pct }));
    };
    let dir: &Path = &core.models;
    let model = voice::ensure_model(dir, requested, |pct| report("downloading", pct))?;
    report("ready", 100);
    Ok(model)
}

#[tauri::command]
pub async fn voice_warmup(app: AppHandle) -> Res<Value> {
    blocking(move || {
        if !voice::installed() {
            return Ok(json!({ "error": "not-installed" }));
        }
        Ok(match model_for(&app) {
            Ok(_) => json!({ "ok": true }),
            Err(e) => json!({ "error": e }),
        })
    })
    .await
}

#[tauri::command]
pub async fn voice_transcribe(app: AppHandle, audio: Vec<f32>, lang: String) -> Res<Value> {
    blocking(move || {
        // A little over the 24 s limit the UI uses.
        if audio.len() > 16_000 * 30 {
            return Err("The recording is too long".into());
        }
        let model = model_for(&app)?;
        let work = app.state::<Core>().cache.join("voice");
        Ok(match voice::transcribe(&model, &audio, &lang, &work) {
            Ok(text) => json!({ "text": text }),
            Err(e) => json!({ "error": e }),
        })
    })
    .await
}

#[tauri::command]
pub async fn fetch_json(url: String) -> Res<Value> {
    blocking(move || net::fetch_json(&url)).await
}
