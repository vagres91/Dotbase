//! iPhone: one window only, so "open privately" and the mini browser both hand the
//! address to Safari. Saving from the mini browser is not available here; the page
//! is saved from the Link screen with its address instead.

use tauri::{AppHandle, Webview};
use tauri_plugin_opener::OpenerExt;

use super::{normalize_url, LinkState, Page};

#[tauri::command]
pub fn link_open_private(app: AppHandle, url: String) -> Result<String, String> {
    let url = normalize_url(&url)?;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())?;
    Ok("system".into())
}

#[tauri::command]
pub fn link_open_browser(app: AppHandle, url: String) -> Result<(), String> {
    link_open_private(app, url).map(|_| ())
}

#[tauri::command]
pub fn link_open_surf(_url: String, _private: bool) -> Result<(), String> {
    Err("Surf is only on the computer".into())
}

#[tauri::command]
pub fn link_browser_nav(_webview: Webview, _action: String, _url: Option<String>) -> Result<(), String> {
    Err("The mini browser is only on the computer".into())
}

#[tauri::command]
pub async fn link_browser_save(
    _state: tauri::State<'_, LinkState>,
    _webview: Webview,
    _category: Option<String>,
) -> Result<Page, String> {
    Err("The mini browser is only on the computer".into())
}
