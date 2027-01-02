//! Everything the UI can call. Slow work is `async` + `blocking` so the window
//! never freezes.

use crate::util::{cache_key, err, random_hex, write_atomic, Res};
use crate::{ffmpeg, library, net, store::public_profile, system, voice, Core};
use serde_json::{json, Value};
use std::{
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

/// Which system this is, and whether this window is the whole of DotBase or only one app.
#[tauri::command]
pub fn app_info(app: AppHandle) -> Value {
    let core = app.state::<Core>();
    json!({
        "os": std::env::consts::OS,
        "mode": core.mode,
        "systemShortcuts": system::system_shortcuts_installed(),
        "version": app.package_info().version.to_string(),
        "storeTest": crate::appstore::test_spec(),
    })
}

#[tauri::command]
pub async fn create_shortcuts() -> Res<String> {
    blocking(system::create_shortcuts).await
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
        // iPhone: the folder is always the app's own "DotBase" folder in the Files app.
        #[cfg(mobile)]
        return {
            let _ = current;
            Ok(None)
        };
        #[cfg(desktop)]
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

#[tauri::command]
pub async fn embedded_lyrics(app: AppHandle, path: String) -> Res<Vec<String>> {
    blocking(move || {
        let p = checked(&app.state::<Core>(), &path)?;
        Ok(library::embedded_lyrics(&p))
    })
    .await
}

#[tauri::command]
pub async fn online_lyrics(app: AppHandle, title: String, artist: String, album: String, duration: f64) -> Res<String> {
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    blocking(move || crate::lyrics_online::fetch(&cache, &title, &artist, &album, duration)).await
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
pub async fn open_external(app: AppHandle, url: String) -> Res<()> {
    // dbmusic:// opens the DB Music app on the iPhone.
    let app_link = cfg!(mobile) && url.starts_with("dbmusic://");
    if !(url.starts_with("https://") || url.starts_with("http://") || app_link) {
        return Err("Only web links can be opened".into());
    }
    open_url(app, url).await
}

#[tauri::command]
pub async fn open_planetarium(app: AppHandle) -> Res<()> {
    open_url(app, "https://stellarium-web.org".into()).await
}

#[cfg(desktop)]
async fn open_url(_app: AppHandle, url: String) -> Res<()> {
    blocking(move || system::open(std::ffi::OsStr::new(&url))).await
}

/// iPhone: iOS opens the link (Safari, or the app that owns the scheme).
#[cfg(mobile)]
async fn open_url(app: AppHandle, url: String) -> Res<()> {
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_url(url, None::<&str>).map_err(err)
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
pub async fn fetch_text(url: String) -> Res<String> {
    blocking(move || net::fetch_text(&url)).await
}

#[tauri::command]
pub async fn fetch_json(url: String) -> Res<Value> {
    blocking(move || net::fetch_json(&url)).await
}

/// Saves favorites, play counts, playlists, progress and settings into one JSON file the user picks.
#[tauri::command]
pub async fn backup_export(app: AppHandle) -> Res<Option<String>> {
    blocking(move || {
        let state = app.state::<Core>().store.public_state()?;
        let mut settings = state["settings"].clone();
        if let Some(o) = settings.as_object_mut() {
            o.remove("rootPath"); // the folder differs per device
        }
        let backup = json!({
            "app": "DotBase",
            "version": 1,
            "exportedAt": crate::util::now_ms(),
            "settings": settings,
            "playlists": state["playlists"],
            "yt": state["yt"],
            "progress": state["progress"],
            "recent": state["recent"],
        });
        let file = app
            .dialog()
            .file()
            .add_filter("DotBase backup", &["json"])
            .set_file_name("dotbase-backup.json")
            .blocking_save_file();
        let Some(file) = file else { return Ok(None) };
        let path = file.into_path().map_err(|_| "Could not use that location".to_string())?;
        let text = serde_json::to_vec_pretty(&backup).map_err(err)?;
        write_atomic(&path, &text)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

/// Restores a backup file. The DotBase folder path of this device is kept.
#[tauri::command]
pub async fn backup_import(app: AppHandle) -> Res<Option<Value>> {
    blocking(move || {
        let file = app
            .dialog()
            .file()
            .add_filter("DotBase backup", &["json"])
            .blocking_pick_file();
        let Some(file) = file else { return Ok(None) };
        let path = file.into_path().map_err(|_| "Could not read that file".to_string())?;
        if fs::metadata(&path).map_err(err)?.len() > 50_000_000 {
            return Err("That file is too large to be a DotBase backup".into());
        }
        let text = fs::read_to_string(&path).map_err(err)?;
        let backup: Value = serde_json::from_str(&text)
            .map_err(|_| "That file is not a valid DotBase backup".to_string())?;
        if backup["app"] != "DotBase" {
            return Err("That file is not a DotBase backup".into());
        }
        let core = app.state::<Core>();
        core.store.update(|v| {
            if let (Some(target), Some(from)) = (v["settings"].as_object_mut(), backup["settings"].as_object()) {
                for (k, val) in from {
                    if k != "rootPath" {
                        target.insert(k.clone(), val.clone());
                    }
                }
            }
            for key in ["playlists", "yt", "recent"] {
                if backup[key].is_array() {
                    v[key] = backup[key].clone();
                }
            }
            if let (Some(target), Some(from)) = (v["progress"].as_object_mut(), backup["progress"].as_object()) {
                for (k, val) in from {
                    target.insert(k.clone(), val.clone());
                }
            }
        })?;
        Ok(Some(core.store.public_state()?))
    })
    .await
}

/// Builds the speech engine (whisper.cpp) once. Progress arrives as `voice-progress` events.
#[tauri::command]
pub async fn voice_install(app: AppHandle) -> Res<Value> {
    blocking(move || {
        let core = app.state::<Core>();
        let _one_at_a_time = core.model_lock.lock().map_err(err)?;
        let report = |step: &str| {
            let _ = app.emit("voice-progress", json!({ "status": "building", "step": step }));
        };
        Ok(match voice::install_engine(report) {
            Ok(()) => json!({ "ok": true }),
            Err(e) => json!({ "error": e }),
        })
    })
    .await
}

/// Linux: records the microphone natively and streams it to the page as `voice-pcm` events.
#[tauri::command]
pub fn voice_mic_start(app: AppHandle) -> Res<Value> {
    use base64::Engine;
    let mic = app.state::<voice::Mic>();
    let (chunks, ended) = (app.clone(), app.clone());
    Ok(
        match mic.start(
            move |bytes| {
                let text = base64::engine::general_purpose::STANDARD.encode(bytes);
                let _ = chunks.emit("voice-pcm", text);
            },
            move || {
                let _ = ended.emit("voice-mic-ended", json!({}));
            },
        ) {
            Ok(tool) => json!({ "ok": true, "tool": tool }),
            Err(e) => json!({ "error": e }),
        },
    )
}

#[tauri::command]
pub fn voice_mic_stop(app: AppHandle) {
    app.state::<voice::Mic>().stop();
}

// ================= 2.6: now playing, subtitles, duplicates, phone access, mini player =================

use crate::{lan, nowplaying};

/// The UI reports what is playing (or `null` when it stops).
#[tauri::command]
pub fn now_playing(app: AppHandle, track: Option<nowplaying::Track>) {
    if let Some(home_hub) = app.try_state::<crate::hub::Hub>() {
        match &track {
            Some(t) => home_hub.track(&t.kind, &t.title, &t.artist, &t.album, t.duration, t.playing),
            None => home_hub.stopped(),
        }
    }
    app.state::<nowplaying::NowPlaying>().update(track);
}

/// Settings → Home hub: whether a hub is paired, its address and whether it answers.
#[tauri::command]
pub fn hub_info(app: AppHandle) -> Value {
    app.state::<crate::hub::Hub>().info()
}

/// Hubs on the home network that answer within 1.5 s.
#[tauri::command]
pub async fn hub_find() -> Res<Value> {
    blocking(|| Ok(json!(crate::hub::find(std::time::Duration::from_millis(1500))))).await
}

/// `code` is what `dothub pair` shows on the hub.
#[tauri::command]
pub async fn hub_pair(app: AppHandle, addr: String, code: String) -> Res<Value> {
    blocking(move || app.state::<crate::hub::Hub>().pair(&addr, &code, &crate::lan::host_name())).await
}

#[tauri::command]
pub fn hub_forget(app: AppHandle) -> Res<Value> {
    app.state::<crate::hub::Hub>().forget()
}

#[tauri::command]
pub fn now_playing_config(app: AppHandle, config: nowplaying::Config) -> Value {
    let np = app.state::<nowplaying::NowPlaying>();
    np.configure(config);
    nowplaying::status_json(&np)
}

#[tauri::command]
pub fn now_playing_status(app: AppHandle) -> Value {
    nowplaying::status_json(&app.state::<nowplaying::NowPlaying>())
}

/// Subtitle files next to the video, plus text subtitle tracks inside it.
#[tauri::command]
pub async fn subtitles_list(app: AppHandle, path: String) -> Res<Value> {
    blocking(move || {
        let p = checked(&app.state::<Core>(), &path)?;
        let files = library::subtitles(&p);
        let embedded = if ffmpeg::available() { ffmpeg::subtitle_streams(&p) } else { Vec::new() };
        Ok(json!({ "files": files, "embedded": embedded }))
    })
    .await
}

#[tauri::command]
pub async fn subtitle_extract(app: AppHandle, path: String, mtime: u64, stream: usize) -> Res<Option<String>> {
    blocking(move || {
        let core = app.state::<Core>();
        let input = checked(&core, &path)?;
        let _one_at_a_time = core.video_lock.lock().map_err(err)?;
        let out = core.cache.join("subs").join(format!("{}-{stream}.vtt", cache_key(&path, mtime)));
        fs::create_dir_all(out.parent().unwrap_or(&core.cache)).map_err(err)?;
        Ok(ffmpeg::extract_subtitle(&input, stream, &out).then(|| out.to_string_lossy().into_owned()))
    })
    .await
}

/// Groups of files in Media that are byte-for-byte the same.
#[tauri::command]
pub async fn media_duplicates(app: AppHandle) -> Res<Vec<Vec<String>>> {
    blocking(move || {
        use sha2::{Digest, Sha256};
        use std::collections::HashMap;
        use std::io::{Read, Seek, SeekFrom};
        let core = app.state::<Core>();
        let root = core.store.root()?;
        let items = library::scan(&root, "photos", &core.cache.join("covers"), &core.tags);
        let mut by_size: HashMap<u64, Vec<String>> = HashMap::new();
        for it in &items {
            if let (Some(p), Some(s)) = (it["path"].as_str(), it["size"].as_u64()) {
                if s > 0 {
                    by_size.entry(s).or_default().push(p.to_string());
                }
            }
        }
        // Files of the same size are compared by a hash of their content
        // (the whole file up to 64 MB, otherwise the start, middle and end).
        let digest = |path: &str, size: u64| -> Option<String> {
            let mut f = fs::File::open(path).ok()?;
            let mut h = Sha256::new();
            if size <= 64 * 1024 * 1024 {
                let mut buf = Vec::with_capacity(size as usize);
                f.read_to_end(&mut buf).ok()?;
                h.update(&buf);
            } else {
                let mut buf = vec![0u8; 1024 * 1024];
                for at in [0, size / 2, size - 1024 * 1024] {
                    f.seek(SeekFrom::Start(at)).ok()?;
                    f.read_exact(&mut buf).ok()?;
                    h.update(&buf);
                }
            }
            Some(crate::util::to_hex(&h.finalize()))
        };
        let mut groups = Vec::new();
        for (size, paths) in by_size.into_iter().filter(|(_, v)| v.len() > 1) {
            let mut by_hash: HashMap<String, Vec<String>> = HashMap::new();
            for p in paths {
                if let Some(d) = digest(&p, size) {
                    by_hash.entry(d).or_default().push(p);
                }
            }
            groups.extend(by_hash.into_values().filter(|v| v.len() > 1).map(|mut v| {
                v.sort();
                v
            }));
        }
        groups.sort_by(|a, b| a[0].cmp(&b[0]));
        Ok(groups)
    })
    .await
}

/// Moves files to the system trash (Recycle Bin). Only files in the DotBase folder.
#[tauri::command]
pub async fn trash_files(app: AppHandle, paths: Vec<String>) -> Res<usize> {
    blocking(move || {
        let core = app.state::<Core>();
        let root = core.store.root()?;
        let mut list = Vec::new();
        for p in &paths {
            let file = checked(&core, p)?;
            if !file.starts_with(&root) || !file.is_file() {
                return Err("Only files in the DotBase folder can be removed".into());
            }
            list.push(file);
        }
        #[cfg(desktop)]
        trash::delete_all(&list).map_err(err)?;
        // iPhone has no trash: the UI has already asked before removing.
        #[cfg(mobile)]
        for f in &list {
            fs::remove_file(f).map_err(err)?;
        }
        Ok(list.len())
    })
    .await
}

fn lan_settings(app: &AppHandle) -> Res<(bool, u16, String)> {
    let core = app.state::<Core>();
    let s = core.store.public_state()?["settings"].clone();
    let port = s["lanPort"].as_u64().filter(|p| (1024..=65535).contains(p)).unwrap_or(8765) as u16;
    let pin = match s["lanPin"].as_str() {
        Some(p) if p.len() == 6 => p.to_string(),
        _ => {
            let p = lan::new_pin()?;
            core.store.save_settings(json!({ "lanPin": p }))?;
            p
        }
    };
    Ok((s["lanEnabled"].as_bool().unwrap_or(false), port, pin))
}

/// The computer's player bar controls the iPhone while the iPhone is the one playing.
#[tauri::command]
pub fn phone_cmd(cmd: String) {
    lan::queue_phone_cmd(cmd);
}

/// Devices: a button pressed for a TV (play/pause/next/…, takeover, handoff).
#[tauri::command]
pub fn tv_cmd(id: String, cmd: String) {
    lan::queue_tv_cmd(id, cmd);
}

/// Only the address and the account name: the password is typed on the phone once.
fn app_link(app: &AppHandle, url: &str) -> String {
    let name = app.state::<Core>().store.account().map(|a| a.0).unwrap_or_default();
    let name: String = name
        .bytes()
        .map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect();
    format!("dbmusic://connect?h={}&a={name}", url.trim_start_matches("http://"))
}

fn lan_info_value(app: &AppHandle, error: Option<String>) -> Res<Value> {
    let (enabled, port, pin) = lan_settings(app)?;
    let running = app.state::<lan::Lan>().running();
    let url = format!("http://{}:{}", lan::local_ip(), running.unwrap_or(port));
    let account = app.state::<Core>().store.account().unwrap_or_default();
    Ok(json!({
        "enabled": enabled,
        "running": running.is_some(),
        "port": port,
        "pin": pin,
        "url": url,
        "qr": if running.is_some() { lan::qr_svg(&url) } else { String::new() },
        // Scanning this with the iPhone camera opens DB Music and connects it.
        "appQr": if running.is_some() { lan::qr_svg(&app_link(app, &url)) } else { String::new() },
        "account": account.0,
        "accountReady": !account.0.is_empty() && !account.1.is_empty(),
        // Reachable from anywhere through Tailscale (both devices signed in to the same Tailscale account).
        "tailscale": lan::tailscale_ip().map(|ip| format!("{ip}:{}", running.unwrap_or(port))),
        "error": error,
    }))
}

/// Starts phone access at launch if it was on last time.
pub(crate) fn lan_autostart(app: &AppHandle) {
    if let Ok((true, port, pin)) = lan_settings(app) {
        if let Err(e) = app.state::<lan::Lan>().start(app.clone(), port, pin) {
            eprintln!("DotBase: phone access could not start: {e}");
        }
    }
}

#[tauri::command]
pub fn lan_info(app: AppHandle) -> Res<Value> {
    lan_info_value(&app, None)
}

/// dotbase://pair?code=ABCD-EFGH (the TV's QR code, scanned with the iPhone camera): turns on Phone
/// access if needed and accepts the code, so the TV connects to this phone. The page shows the result.
pub fn open_pair_url(app: &AppHandle, url: &str) {
    let Some(rest) = url.strip_prefix("dotbase://pair") else { return };
    let code = rest.split(['?', '&']).find_map(|kv| kv.strip_prefix("code=")).unwrap_or("").to_string();
    let result = (|| -> Res<String> {
        let (_, hash) = app.state::<Core>().store.account()?;
        if hash.is_empty() {
            return Err("Set a profile name and password first (tap your profile picture)".into());
        }
        let lan = app.state::<lan::Lan>();
        if lan.running().is_none() {
            let (_, port, pin) = lan_settings(app)?;
            lan.start(app.clone(), port, pin)?;
            app.state::<Core>().store.save_settings(json!({ "lanEnabled": true }))?;
        }
        lan::pair_offer(&code)
    })();
    let _ = app.emit("tv-pair", match result {
        Ok(c) => json!({ "ok": true, "code": c }),
        Err(e) => json!({ "ok": false, "error": e }),
    });
}

/// "Connect a TV": accepts the code DB Music shows on the TV, for 3 minutes.
#[tauri::command]
pub fn lan_pair(app: AppHandle, code: String) -> Res<Value> {
    if app.state::<lan::Lan>().running().is_none() {
        return Err("Turn on Phone access first".into());
    }
    let (_, hash) = app.state::<Core>().store.account()?;
    if hash.is_empty() {
        return Err("Set a profile name and password first (click your profile picture)".into());
    }
    let code = lan::pair_offer(&code)?;
    Ok(json!({ "ok": true, "code": code }))
}

#[tauri::command]
pub async fn lan_set(app: AppHandle, enabled: bool, port: Option<u16>, new_pin: bool) -> Res<Value> {
    blocking(move || {
        let core = app.state::<Core>();
        let mut patch = json!({ "lanEnabled": enabled });
        if let Some(p) = port.filter(|p| *p >= 1024) {
            patch["lanPort"] = json!(p);
        }
        if new_pin {
            patch["lanPin"] = json!(lan::new_pin()?);
        }
        core.store.save_settings(patch)?;
        let server = app.state::<lan::Lan>();
        let mut error = None;
        if enabled {
            let (_, port, pin) = lan_settings(&app)?;
            if let Err(e) = server.start(app.clone(), port, pin) {
                core.store.save_settings(json!({ "lanEnabled": false }))?;
                error = Some(e);
            }
        } else {
            server.stop();
        }
        lan_info_value(&app, error)
    })
    .await
}

/// A small always-on-top window with the current song.
#[tauri::command]
pub fn mini_open(app: AppHandle) -> Res<()> {
    crate::tray::open_mini(&app)
}

#[tauri::command]
pub fn mini_close(app: AppHandle) {
    if let Some(w) = app.get_webview_window("mini") {
        let _ = w.close();
    }
}

#[tauri::command]
pub fn show_main(app: AppHandle) {
    crate::tray::show_main(&app);
}

/// Saves one photo or video picked on the phone (Photos / Files) into the Media folder.
/// The bytes are the request body; the file name comes in the `x-name` header.
#[tauri::command]
pub async fn media_import(app: AppHandle, request: tauri::ipc::Request<'_>) -> Res<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("No file data".into());
    };
    let raw = request
        .headers()
        .get("x-name")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .unwrap_or_default();
    let name = safe_file_name(&raw);
    let bytes = bytes.clone();
    blocking(move || {
        let dir = app.state::<Core>().store.root()?.join("Media");
        fs::create_dir_all(&dir).map_err(err)?;
        let target = free_name(&dir, &name);
        write_atomic(&target, &bytes)?;
        Ok(target.to_string_lossy().into_owned())
    })
    .await
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or("");
            if let Ok(v) = u8::from_str_radix(hex, 16) {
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

/// Only the last path part, without control characters or a leading dot.
fn safe_file_name(raw: &str) -> String {
    let last = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = last.chars().filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|')).collect();
    let clean = clean.trim().trim_start_matches('.').to_string();
    if clean.is_empty() {
        format!("photo-{}.jpg", crate::util::now_ms())
    } else {
        clean
    }
}

/// "IMG_1.jpg", then "IMG_1 (2).jpg", "IMG_1 (3).jpg"…
fn free_name(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..)
        .map(|n| dir.join(format!("{stem} ({n}){ext}")))
        .find(|p| !p.exists())
        .unwrap()
}

#[cfg(test)]
mod import_tests {
    use super::*;

    #[test]
    fn names_are_cleaned_and_kept_free() {
        assert_eq!(safe_file_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_file_name("a\\b\\IMG_1.HEIC"), "IMG_1.HEIC");
        assert_eq!(safe_file_name(".hidden"), "hidden");
        assert!(safe_file_name("..").starts_with("photo-"));
        assert_eq!(percent_decode("Tatil%20%C3%A7ok.jpg"), "Tatil çok.jpg");
        let dir = std::env::temp_dir().join(format!("dbimp-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("a.jpg"), b"x").unwrap();
        assert_eq!(free_name(&dir, "a.jpg"), dir.join("a (2).jpg"));
        assert_eq!(free_name(&dir, "b.jpg"), dir.join("b.jpg"));
        let _ = fs::remove_dir_all(&dir);
    }
}

