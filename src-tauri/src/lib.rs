mod appstore;
mod commands;
mod lyrics_online;
mod ffmpeg;
mod iptv;
mod lan;
mod link;
#[cfg(desktop)]
mod nowplaying;
#[cfg(mobile)]
#[path = "mobile/nowplaying.rs"]
mod nowplaying;
mod library;
mod net;
mod nicotine;
#[cfg(target_os = "linux")]
mod osmenu;
mod pc;
mod pdev;
mod server;
mod store;
mod system;
#[cfg(desktop)]
mod tray;
#[cfg(mobile)]
#[path = "mobile/tray.rs"]
mod tray;
mod util;
mod voice;
#[cfg(desktop)]
mod watcher;
#[cfg(mobile)]
#[path = "mobile/watcher.rs"]
mod watcher;

use std::{
    path::PathBuf,
    sync::{Arc, Mutex, RwLock},
};
use tauri::{AppHandle, Emitter, Manager};
use util::{err, Res};


#[tauri::command]
fn open_mp3_indir_dur(app: AppHandle) -> Res<()> {
    if let Some(window) = app.get_webview_window("mp3-indir-dur") {
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let core = app.state::<Core>();
    let music_dir = core.store.root()?.join("Music");
    std::fs::create_dir_all(&music_dir).map_err(|e| e.to_string())?;
    let url = "https://www.mp3indirdur.pro/".parse().map_err(|e: url::ParseError| e.to_string())?;
    tauri::WebviewWindowBuilder::new(
        &app,
        "mp3-indir-dur",
        tauri::WebviewUrl::External(url),
    )
    .title("MP3 İndir Dur · DotBase")
    .inner_size(1120.0, 820.0)
    .on_download(move |_webview, event| {
        if let tauri::webview::DownloadEvent::Requested { destination, .. } = event {
            let name = destination.file_name().map(|n| n.to_os_string())
                .unwrap_or_else(|| "download".into());
            *destination = music_dir.join(name);
        }
        true
    })
    .build()
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub struct Core {
    pub store: store::Store,
    pub tags: library::TagCache,
    pub cache: PathBuf,
    pub images: PathBuf,
    pub models: PathBuf,
    pub mode: &'static str,
    pub port: u16,
    pub token: String,
    pub roots: server::Roots,
    pub watcher: Mutex<Option<watcher::Handle>>,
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

/// DotBase draws its own title bar (winbar.js). gtk-nocsd, preloaded on some KDE desktops,
/// would make the desktop add its own as well, so DotBase starts itself again without it.
/// Then the separate apps get their own window class, so the dock keeps their icons apart.
#[cfg(target_os = "linux")]
fn linux_window_setup() {
    if let Some(pre) = std::env::var_os("LD_PRELOAD") {
        let pre = pre.to_string_lossy().into_owned();
        if pre.contains("nocsd") {
            let rest: Vec<&str> = pre.split([' ', ':']).filter(|p| !p.is_empty() && !p.contains("nocsd")).collect();
            if let Ok(exe) = std::env::current_exe() {
                use std::os::unix::process::CommandExt;
                let mut c = std::process::Command::new(exe);
                c.args(std::env::args_os().skip(1)).env_remove("GTK_CSD");
                if rest.is_empty() {
                    c.env_remove("LD_PRELOAD");
                } else {
                    c.env("LD_PRELOAD", rest.join(":"));
                }
                let e = c.exec(); // only returns if it failed
                eprintln!("dotbase: could not restart without gtk-nocsd: {e}");
            }
        }
    }
    let class = system::window_class(requested_mode());
    gtk::glib::set_prgname(Some(class.as_str()));
    system::fix_launcher_classes();
}

/// `dotbase --app music` (or `DOTBASE_APP=music`) opens only that part of DotBase.
/// Valid: music, tv, edu, media, star, link, store, pdev (and iptv from older launchers: TV on its IPTV tab). Anything else opens the whole of DotBase.
fn requested_mode() -> &'static str {
    let mut args = std::env::args().skip(1);
    let mut asked: Option<String> = None;
    while let Some(arg) = args.next() {
        if let Some(value) = arg.strip_prefix("--app=") {
            asked = Some(value.to_string());
        } else if arg == "--app" {
            asked = args.next();
        }
    }
    let asked = asked.or_else(|| std::env::var("DOTBASE_APP").ok()).unwrap_or_default();
    match asked.trim().to_lowercase().as_str() {
        "music" => "music",
        "tv" => "tv",
        "edu" => "edu",
        "media" | "photos" => "photos",
        "star" => "star",
        "link" => "link",
        "iptv" => "iptv",
        "store" => "store",
        "pdev" => "pdev",
        // `dotbase report.pdf` (no --app): open the file in Pdev.
        "" if !pdev::startup_files().is_empty() => "pdev",
        _ => "all",
    }
}

fn window_title(mode: &str) -> &'static str {
    match mode {
        "music" => "DotBase Music",
        "tv" => "DotBase TV",
        "edu" => "DotBase Edu",
        "photos" => "DotBase Media",
        "star" => "DotBase Star",
        "link" => "DotBase Link",
        "iptv" => "DotBase TV",
        "store" => "DotBase Store",
        "pdev" => "DotBase Pdev",
        _ => "DotBase",
    }
}

fn build_core(app: &AppHandle) -> Result<Core, Box<dyn std::error::Error>> {
    let paths = app.path();
    let data = paths.app_data_dir()?;
    let cache = paths.app_cache_dir()?;
    let default_root = paths.document_dir().or_else(|_| paths.home_dir())?.join("DotBase");
    voice::set_engine_dir(data.join("engine"));
    let token = util::random_hex(24)?;
    let roots: server::Roots = Arc::new(RwLock::new(Vec::new()));
    let port = server::start(token.clone(), Arc::clone(&roots))?;
    Ok(Core {
        store: store::Store::load(data.join("dotbase-data.json"), &default_root),
        tags: Default::default(),
        mode: requested_mode(),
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
    #[cfg(target_os = "linux")]
    linux_window_setup();
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_opener::init());
    builder
        // dotlink://localhost/<id>: saved web pages of DotBase Link, served offline.
        .register_uri_scheme_protocol("dotlink", link::serve)
        .setup(|app| {
            let core = build_core(app.handle())?;
            let title = window_title(core.mode);
            let suffix = if core.mode == "all" { String::new() } else { format!(".{}", core.mode) };
            // The embedded MP3 site downloads through the native WebView download event.
            // Keep those files in the same Music directory DotBase scans as its library.
            let music_dir = core.store.root().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?.join("Music");
            std::fs::create_dir_all(&music_dir)?;
            app.manage(core);
            if let Some(config) = app.config().app.windows.first().cloned() {
                let target_dir = music_dir.clone();
                tauri::webview::WebviewWindowBuilder::from_config(app.handle(), &config)?
                    .on_download(move |_webview, event| {
                        if let tauri::webview::DownloadEvent::Requested { destination, .. } = event {
                            let name = destination.file_name().map(|n| n.to_os_string())
                                .unwrap_or_else(|| "download".into());
                            *destination = target_dir.join(name);
                        }
                        true
                    })
                    .build()?;
            }
            app.manage(voice::Mic::default());
            app.manage(lan::Lan::default());
            app.manage(link::LinkState::new(app.path().app_data_dir()?.join("link")));
            app.manage(iptv::Iptv::new(app.path().app_data_dir()?.join("iptv")));
            app.manage(appstore::AppStore::new(&app.path().app_data_dir()?, &app.path().app_cache_dir()?));
            app.manage(nicotine::Nicotine::new(app.path().app_data_dir()?.join("nicotine")));
            app.manage(pdev::Pdev::new(app.path().app_cache_dir()?));
            #[cfg(target_os = "linux")]
            app.manage(osmenu::OsMenu::default());
            let mut hwnd = None;
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(desktop)]
                let _ = window.set_title(title);
                // IPTV plays live streams with hls.js, which needs Media Source Extensions.
                #[cfg(target_os = "linux")]
                let _ = window.with_webview(|wv| {
                    use webkit2gtk::{SettingsExt, WebViewExt};
                    if let Some(settings) = wv.inner().settings() {
                        settings.set_enable_mediasource(true);
                    }
                });
                #[cfg(mobile)]
                let _ = (&window, title);
                #[cfg(target_os = "windows")]
                {
                    hwnd = window.hwnd().ok().map(|h| h.0 as usize);
                }
            }
            #[cfg(not(target_os = "windows"))]
            let _ = &mut hwnd;
            // Media keys and the system media widget send their commands to the page.
            let keys = app.handle().clone();
            app.manage(nowplaying::NowPlaying::start(&suffix, hwnd, move |key| {
                if key == "raise" {
                    tray::show_main(&keys);
                } else {
                    let _ = keys.emit_to("main", "media-key", key);
                }
            }));
            use_root(app.handle())?;
            pc::load(app.handle());
            tray::setup(app.handle());
            commands::lan_autostart(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_mp3_indir_dur,
            commands::media_info,
            commands::app_info,
            commands::create_shortcuts,
            commands::get_state,
            commands::scan,
            commands::scan_all,
            commands::save_settings,
            commands::choose_root,
            commands::confirm_dialog,
            commands::open_folder,
            commands::show_in_folder,
            commands::open_document,
            commands::embedded_lyrics,
            commands::online_lyrics,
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
            commands::voice_install,
            commands::voice_mic_start,
            commands::voice_mic_stop,
            commands::fetch_json,
            commands::fetch_text,
            commands::backup_export,
            commands::backup_import,
            commands::now_playing,
            commands::now_playing_config,
            commands::now_playing_status,
            commands::subtitles_list,
            commands::subtitle_extract,
            commands::media_duplicates,
            commands::trash_files,
            commands::lan_info,
            commands::lan_set,
            commands::lan_pair,
            commands::phone_cmd,
            commands::tv_cmd,
            commands::mini_open,
            commands::mini_close,
            commands::show_main,
            #[cfg(target_os = "linux")]
            osmenu::os_menu,
            commands::media_import,
            pc::pc_status,
            pc::pc_connect,
            pc::pc_disconnect,
            pc::pc_library,
            pc::pc_iptv_import,
            pc::pc_download,
            link::link_library,
            link::link_save,
            link::link_refresh,
            link::link_import,
            link::link_update,
            link::link_delete,
            link::link_save_category,
            link::link_delete_category,
            link::link_open_folder,
            link::browser::link_open_private,
            link::browser::link_open_browser,
            link::browser::link_open_surf,
            link::browser::link_browser_nav,
            link::browser::link_browser_save,
            link::vault::link_vault_status,
            link::vault::link_vault_setup,
            link::vault::link_vault_unlock,
            link::vault::link_vault_lock,
            link::vault::link_vault_pages,
            link::vault::link_vault_change_password,
            link::vault::link_vault_move_in,
            link::vault::link_vault_move_out,
            iptv::iptv_state,
            iptv::iptv_save,
            iptv::iptv_add,
            iptv::iptv_import,
            iptv::iptv_refresh,
            iptv::iptv_rename,
            iptv::iptv_remove,
            iptv::iptv_remove_stream,
            iptv::iptv_list_text,
            iptv::iptv_external,
            nicotine::nicotine,
            appstore::store_settings,
            appstore::store_set_settings,
            appstore::store_registry,
            appstore::store_releases,
            appstore::store_deb_versions,
            appstore::store_download,
            appstore::store_install_deb,
            appstore::store_remove_deb,
            appstore::store_exe_versions,
            appstore::store_install_exe,
            appstore::store_remove_exe,
            appstore::store_launch_exe,
            appstore::store_setup_versions,
            appstore::store_install_setup,
            appstore::store_remove_setup,
            appstore::store_launch_setup,
            appstore::store_launch,
            appstore::store_reveal,
            appstore::store_tv_connect,
            appstore::store_tv_apps,
            appstore::store_tv_install,
            appstore::store_tv_remove,
            appstore::store_tv_launch,
            appstore::store_test_log,
            pdev::pdev_pick,
            pdev::pdev_read,
            pdev::pdev_save,
            pdev::pdev_save_copy,
            pdev::pdev_pick_dir,
            pdev::pdev_write_in,
            pdev::pdev_tools,
            pdev::pdev_convert,
            pdev::pdev_open,
            pdev::pdev_reveal,
            pdev::pdev_startup,
            pdev::pdev_default_status,
            pdev::pdev_make_default
        ])
        .build(tauri::generate_context!())
        .expect("error while building DotBase")
        .run(|app, event| {
            // iPhone / Mac: dotbase://pair?code=… (a TV's QR code scanned with the camera).
            #[cfg(any(target_os = "ios", target_os = "macos"))]
            if let tauri::RunEvent::Opened { urls } = &event {
                for url in urls {
                    commands::open_pair_url(app, url.as_str());
                }
            }
            let _ = (app, &event);
        });
}
