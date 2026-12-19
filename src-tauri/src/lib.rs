mod commands;
mod ffmpeg;
mod library;
mod net;
mod server;
mod store;
mod system;
mod util;
mod voice;
mod watcher;

use std::{
    path::PathBuf,
    sync::{Arc, Mutex, RwLock},
};
use tauri::{AppHandle, Manager};
use util::{err, Res};

pub struct Core {
    pub store: store::Store,
    pub tags: library::TagCache,
    pub cache: PathBuf,
    pub images: PathBuf,
    pub models: PathBuf,
    pub port: u16,
    pub token: String,
    pub roots: server::Roots,
    pub watcher: Mutex<Option<notify::RecommendedWatcher>>,
    pub thumb_lock: Mutex<()>,
    pub image_lock: Mutex<()>,
    pub video_lock: Mutex<()>,
    pub model_lock: Mutex<()>,
}

/// Points the media server and the folder watcher at the current library folder.
pub(crate) fn use_root(app: &AppHandle) -> Res<()> {
    let core = app.state::<Core>();
    let root = core.store.root()?;
    if let Err(e) = library::ensure_folders(&root) {
        // For example an unplugged disk: still start, so it can be changed in Settings.
        eprintln!("DotBase: cannot create folders in {}: {e}", root.display());
    }
    *core.roots.write().map_err(err)? = vec![root.clone(), core.cache.clone(), core.images.clone()];
    let watcher = watcher::start(app.clone(), root)
        .map_err(|e| eprintln!("DotBase: live folder watching is off: {e}"))
        .ok();
    *core.watcher.lock().map_err(err)? = watcher;
    Ok(())
}

fn build_core(app: &AppHandle) -> Result<Core, Box<dyn std::error::Error>> {
    let paths = app.path();
    let data = paths.app_data_dir()?;
    let cache = paths.app_cache_dir()?;
    let default_root = paths.document_dir().or_else(|_| paths.home_dir())?.join("DotBase");
    let token = util::random_hex(24)?;
    let roots: server::Roots = Arc::new(RwLock::new(Vec::new()));
    let port = server::start(token.clone(), Arc::clone(&roots))?;
    Ok(Core {
        store: store::Store::load(data.join("dotbase-data.json"), &default_root),
        tags: Default::default(),
        cache,
        images: data.join("images"),
        models: data.join("models"),
        port,
        token,
        roots,
        watcher: Mutex::new(None),
        thumb_lock: Mutex::new(()),
        image_lock: Mutex::new(()),
        video_lock: Mutex::new(()),
        model_lock: Mutex::new(()),
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let core = build_core(app.handle())?;
            app.manage(core);
            use_root(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::media_info,
            commands::get_state,
            commands::scan,
            commands::scan_all,
            commands::save_settings,
            commands::choose_root,
            commands::confirm_dialog,
            commands::open_folder,
            commands::show_in_folder,
            commands::open_document,
            commands::open_external,
            commands::open_planetarium,
            commands::set_progress,
            commands::add_recent,
            commands::save_playlists,
            commands::save_yt,
            commands::thumb_get,
            commands::thumb_save,
            commands::thumb_ff,
            commands::image_prepare,
            commands::video_prepare,
            commands::save_image,
            commands::save_profile,
            commands::voice_warmup,
            commands::voice_transcribe,
            commands::fetch_json
        ])
        .run(tauri::generate_context!())
        .expect("error while running DotBase");
}
