//! Private browsing: the system browser's private window, and DotBase Link's own mini
//! browser (a toolbar webview over an incognito content webview, no IPC for the page).

use std::fs;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering};

use serde::Serialize;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::window::WindowBuilder;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, Url, Webview, WebviewUrl,
    WindowEvent,
};

use super::{add_page, download, host_of, normalize_url, LinkState, Page};

const BAR_HEIGHT: f64 = 52.0;
static NEXT: AtomicU32 = AtomicU32::new(1);

#[derive(Serialize, Clone)]
struct BrowserState {
    url: Option<String>,
    title: Option<String>,
    loading: Option<bool>,
}

/// The private-window flag for a browser, judged from its .desktop file name.
fn private_flag(desktop: &str) -> Option<&'static str> {
    let d = desktop.to_ascii_lowercase();
    if ["firefox", "librewolf", "waterfox", "zen", "floorp", "mullvad"].iter().any(|b| d.contains(b)) {
        Some("--private-window")
    } else if d.contains("edge") {
        Some("--inprivate")
    } else if d.contains("opera") || d == "db-surf.desktop" {
        Some("--private")
    } else if ["chrom", "brave", "vivaldi", "thorium", "helium"].iter().any(|b| d.contains(b)) {
        Some("--incognito")
    } else {
        None
    }
}

fn find_desktop_file(name: &str) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let home = crate::util::home().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    dirs.push(PathBuf::from(std::env::var("XDG_DATA_HOME").unwrap_or(format!("{home}/.local/share"))));
    let sys = std::env::var("XDG_DATA_DIRS").unwrap_or("/usr/local/share:/usr/share".into());
    dirs.extend(sys.split(':').map(PathBuf::from));
    dirs.push(PathBuf::from(format!("{home}/.local/share/flatpak/exports/share")));
    dirs.push(PathBuf::from("/var/lib/flatpak/exports/share"));
    dirs.push(PathBuf::from("/var/lib/snapd/desktop"));
    dirs.into_iter().map(|d| d.join("applications").join(name)).find(|p| p.is_file())
}

/// Builds the command line that opens `url` in the default browser's private window.
fn private_command(url: &str) -> Option<(String, Vec<String>)> {
    let out = crate::util::cmd("xdg-settings").args(["get", "default-web-browser"]).output().ok()?;
    let desktop = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let flag = private_flag(&desktop)?;
    let text = fs::read_to_string(find_desktop_file(&desktop)?).ok()?;
    // First Exec= line of the [Desktop Entry] group.
    let exec = text.lines().find_map(|l| l.strip_prefix("Exec="))?;
    let mut parts: Vec<String> = exec
        .split_whitespace()
        .filter(|t| !t.starts_with('%') && !t.starts_with("@@"))
        .map(|t| t.trim_matches('"').to_string())
        .collect();
    if parts.is_empty() {
        return None;
    }
    let program = parts.remove(0);
    parts.push(flag.to_string());
    parts.push(url.to_string());
    Some((program, parts))
}

/// Opens the address in the system browser's private window; when the browser is
/// unknown, falls back to the (always private) Link mini browser.
/// Returns "system" or "app" so the UI can say where it went.
#[tauri::command]
pub fn link_open_private(app: AppHandle, url: String) -> Result<String, String> {
    let url = normalize_url(&url)?;
    if let Some((program, args)) = private_command(&url) {
        if crate::util::cmd(&program).args(&args).spawn().is_ok() {
            return Ok("system".into());
        }
    }
    link_open_browser(app, url)?;
    Ok("app".into())
}

/// Where Surf is installed, if it is.
fn surf_program() -> Option<PathBuf> {
    // On Windows the DotBase Store keeps it in the user's Programs folder.
    if cfg!(windows) {
        if let Some(p) = crate::appstore::installed_exe("Surf") {
            return Some(p);
        }
    }
    let name = if cfg!(windows) { "db-surf.exe" } else { "db-surf" };
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .chain([PathBuf::from("/usr/bin")])
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

fn surf_args(url: String, private: bool) -> Vec<String> {
    if private { vec!["--private".into(), url] } else { vec![url] }
}

/// Opens the address in Surf. A running Surf takes it as a new tab; `private` asks for
/// a private window, so pages from Secret leave nothing in Surf's history.
#[tauri::command]
pub fn link_open_surf(url: String, private: bool) -> Result<(), String> {
    let url = normalize_url(&url)?;
    let program = surf_program().ok_or("Surf is not installed. You can get it from the DotBase Store.")?;
    let mut child = crate::util::cmd(program)
        .args(surf_args(url, private))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Surf could not be opened: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Opens the Link mini browser: toolbar on top, incognito page below.
#[tauri::command]
pub fn link_open_browser(app: AppHandle, url: String) -> Result<(), String> {
    let url = normalize_url(&url)?;
    let parsed: Url = url.parse().map_err(|_| "Invalid address".to_string())?;
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let (win_label, bar_label, view_label) =
        (format!("linkweb-{n}"), format!("linkbar-{n}"), format!("linkview-{n}"));
    let (w, h) = (1200.0, 820.0);

    let window = WindowBuilder::new(&app, &win_label)
        .title(format!("DotBase Link · {}", host_of(&url)))
        .inner_size(w, h)
        .min_inner_size(520.0, 360.0)
        .decorations(false)
        .build()
        .map_err(|e| e.to_string())?;

    let bar = WebviewBuilder::new(&bar_label, WebviewUrl::App(format!("link-browser.html?u={}", encode(&url)).into()));
    window
        .add_child(bar, LogicalPosition::new(0.0, 0.0), LogicalSize::new(w, BAR_HEIGHT))
        .map_err(|e| e.to_string())?;

    let emit_app = app.clone();
    let bar_for_load = bar_label.clone();
    let title_app = app.clone();
    let bar_for_title = bar_label.clone();
    let nav_app = app.clone();
    let view_for_nav = view_label.clone();
    let view = WebviewBuilder::new(&view_label, WebviewUrl::External(parsed))
        .incognito(true)
        .user_agent(super::USER_AGENT)
        .on_page_load(move |wv, payload| {
            let st = BrowserState {
                url: wv.url().ok().map(|u| u.to_string()),
                title: None,
                loading: Some(matches!(payload.event(), PageLoadEvent::Started)),
            };
            let _ = emit_app.emit_to(bar_for_load.as_str(), "browser-state", st);
        })
        .on_document_title_changed(move |wv, title| {
            if let Some(win) = title_app.get_window(wv.window().label()) {
                let _ = win.set_title(&format!("DotBase Link · {title}"));
            }
            let st = BrowserState { url: None, title: Some(title), loading: None };
            let _ = title_app.emit_to(bar_for_title.as_str(), "browser-state", st);
        })
        // Pop-ups and target=_blank links open in the same private view.
        .on_new_window(move |url, _| {
            if let Some(v) = nav_app.get_webview(&view_for_nav) {
                let _ = v.navigate(url);
            }
            NewWindowResponse::Deny
        });
    window
        .add_child(view, LogicalPosition::new(0.0, BAR_HEIGHT), LogicalSize::new(w, h - BAR_HEIGHT))
        .map_err(|e| e.to_string())?;

    let resize_app = app.clone();
    let win_for_resize = window.clone();
    window.on_window_event(move |ev| {
        if let WindowEvent::Resized(size) = ev {
            let scale = win_for_resize.scale_factor().unwrap_or(1.0);
            let s = size.to_logical::<f64>(scale);
            if let Some(b) = resize_app.get_webview(&bar_label) {
                let _ = b.set_size(LogicalSize::new(s.width, BAR_HEIGHT));
            }
            if let Some(v) = resize_app.get_webview(&view_label) {
                let _ = v.set_position(LogicalPosition::new(0.0, BAR_HEIGHT));
                let _ = v.set_size(LogicalSize::new(s.width, (s.height - BAR_HEIGHT).max(0.0)));
            }
        }
    });
    Ok(())
}

fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// The content webview that belongs to the calling toolbar webview.
fn content_of(app: &AppHandle, bar: &Webview) -> Result<Webview, String> {
    let label = bar.label().strip_prefix("linkbar-").ok_or("Only the browser toolbar can do this")?;
    app.get_webview(&format!("linkview-{label}")).ok_or_else(|| "The page was closed".into())
}

#[tauri::command]
pub fn link_browser_nav(
    app: AppHandle,
    webview: Webview,
    action: String,
    url: Option<String>,
) -> Result<(), String> {
    let view = content_of(&app, &webview)?;
    let r = match action.as_str() {
        "back" => view.eval("history.back()"),
        "forward" => view.eval("history.forward()"),
        "reload" => view.reload(),
        "stop" => view.eval("window.stop()"),
        "go" => {
            let raw = url.unwrap_or_default();
            let target = if raw.contains('.') && !raw.contains(' ') {
                normalize_url(&raw)?
            } else {
                format!("https://duckduckgo.com/?q={}", encode(raw.trim()))
            };
            view.navigate(target.parse().map_err(|_| "Invalid address".to_string())?)
        }
        "external" => {
            let u = view.url().map_err(|e| e.to_string())?.to_string();
            return link_open_private(app, u).map(|_| ());
        }
        _ => return Err("Unknown action".into()),
    };
    r.map_err(|e| e.to_string())
}

/// Saves the page currently shown in the mini browser into the library.
#[tauri::command]
pub async fn link_browser_save(
    app: AppHandle,
    state: State<'_, LinkState>,
    webview: Webview,
    category: Option<String>,
) -> Result<Page, String> {
    let view = content_of(&app, &webview)?;
    let url = view.url().map_err(|e| e.to_string())?.to_string();
    let url = normalize_url(&url)?;
    let (html, title) = download(url.clone()).await?;
    let fallback = host_of(&url);
    add_page(&app, &state, url, title, fallback, category, &html)
}
