//! DotBase Link: save web pages as single offline HTML files, open them inside
//! DotBase, mark favorites, sort them into categories, and keep some of them in
//! a password-protected, encrypted "Secret" section.
//!
//! Data lives in `<app data>/link/`: `library.json`, `pages/<id>.html`, and the
//! encrypted vault files described in `vault.rs`.

#[cfg(desktop)]
pub mod browser;
#[cfg(mobile)]
#[path = "../mobile/link_browser.rs"]
pub mod browser;
pub mod sync;
pub mod vault;

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use monolith::cache::Cache;
use monolith::core::{
    create_monolithic_document, create_monolithic_document_from_data, MonolithOptions,
};
use monolith::session::Session;
use serde::{Deserialize, Serialize};
use tauri::http::{Response, StatusCode};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use vault::{Unlocked, SECRET};

pub const USER_AGENT: &str =
    "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
/// Saved pages are served with this policy: nothing may load from the network
/// and no script runs, so an archived page is fully offline and inert.
const PAGE_CSP: &str = "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline' data:; \
                        font-src data:; media-src data: blob:; frame-src data:";

#[derive(Serialize, Deserialize, Clone)]
pub struct Category {
    id: String,
    name: String,
    color: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Page {
    id: String,
    title: String,
    url: String,
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    favorite: bool,
    #[serde(default)]
    note: String,
    saved_at: u64,
    #[serde(default)]
    opened_at: u64,
    size: u64,
    #[serde(default)]
    favicon: Option<String>,
    /// When the title, category, favorite or note last changed (profile sync keeps the newest).
    #[serde(default)]
    changed_at: u64,
}

/// A page deleted (or moved in or out of Secret) here, so profile sync deletes it on the
/// other devices too instead of copying it back. `secret`: it was removed from Secret.
#[derive(Serialize, Deserialize, Clone)]
pub struct Removed {
    id: String,
    at: u64,
    #[serde(default)]
    secret: bool,
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Library {
    categories: Vec<Category>,
    pages: Vec<Page>,
    #[serde(default)]
    removed: Vec<Removed>,
}

pub struct LinkState {
    dir: PathBuf,
    lib: Mutex<Library>,
    /// The unlocked Secret section; `None` while locked. Lock order: `lib`, then `vault`.
    vault: Mutex<Option<Unlocked>>,
}

impl LinkState {
    pub fn new(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(dir.join("pages"));
        let lib = fs::read(dir.join("library.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_else(|| Library {
                categories: vec![
                    Category { id: "general".into(), name: "General".into(), color: "#2f93d6".into() },
                    Category { id: "later".into(), name: "Read later".into(), color: "#ff5b37".into() },
                ],
                pages: vec![],
                removed: vec![],
            });
        LinkState { dir, lib: Mutex::new(lib), vault: Mutex::new(None) }
    }
    fn pages_dir(&self) -> PathBuf {
        self.dir.join("pages")
    }
    fn page_file(&self, id: &str) -> PathBuf {
        self.pages_dir().join(format!("{id}.html"))
    }
    /// DotBase TV: the categories and pages outside Secret. Secret pages are never listed,
    /// locked or not.
    pub fn tv_library(&self) -> serde_json::Value {
        let lib = self.lib.lock().unwrap();
        let pages: Vec<&Page> = lib.pages.iter().filter(|p| p.category.as_deref() != Some(SECRET)).collect();
        let cats: Vec<&Category> = lib.categories.iter().filter(|c| c.id != SECRET).collect();
        serde_json::json!({ "categories": cats, "pages": pages })
    }

    /// DotBase TV: one saved page's HTML, only for a listed page outside Secret.
    pub fn tv_page(&self, id: &str) -> Option<Vec<u8>> {
        if !valid_id(id) {
            return None;
        }
        let listed = self.lib.lock().unwrap().pages.iter().any(|p| p.id == id && p.category.as_deref() != Some(SECRET));
        if !listed {
            return None;
        }
        fs::read(self.page_file(id)).ok()
    }

    fn persist(&self, lib: &Library) -> Result<(), String> {
        let json = serde_json::to_vec_pretty(lib).map_err(|e| e.to_string())?;
        let tmp = self.dir.join("library.json.tmp");
        fs::write(&tmp, json).map_err(|e| e.to_string())?;
        fs::rename(&tmp, self.dir.join("library.json")).map_err(|e| e.to_string())
    }
}

pub(crate) fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn new_id() -> String {
    let n = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{n:x}")
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.chars().all(|c| c.is_ascii_alphanumeric())
}

fn session() -> Session {
    let options = MonolithOptions {
        ignore_errors: true,
        no_js: true,
        silent: true,
        threads: 16,
        timeout: 60,
        unwrap_noscript: true,
        user_agent: Some(USER_AGENT.to_string()),
        ..Default::default()
    };
    Session::new(Some(Cache::new(usize::MAX, None)), None, options)
}

/// Accepts "example.com/x" as well as full http(s) addresses.
pub fn normalize_url(raw: &str) -> Result<String, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("The address is empty".into());
    }
    if s.starts_with("http://") || s.starts_with("https://") {
        Ok(s.to_string())
    } else if s.contains("://") {
        Err("Only http and https addresses can be opened".into())
    } else {
        Ok(format!("https://{s}"))
    }
}

/// Pulls the first small `data:image` favicon out of an archived page.
fn extract_favicon(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    while let Some(pos) = lower[from..].find("<link") {
        let start = from + pos;
        let end = start + lower[start..].find('>')?;
        let tag = &lower[start..end];
        if tag.contains("icon") {
            if let Some(h) = tag.find("href=") {
                let q = tag.as_bytes().get(h + 5).copied();
                if q == Some(b'"') || q == Some(b'\'') {
                    let vstart = start + h + 6;
                    if let Some(len) = lower[vstart..end].find(q.unwrap() as char) {
                        let val = &html[vstart..vstart + len];
                        if val.starts_with("data:image") && val.len() < 60_000 {
                            return Some(val.to_string());
                        }
                    }
                }
            }
        }
        from = end;
    }
    None
}

pub fn host_of(url: &str) -> String {
    url.split("://").nth(1).unwrap_or(url).split('/').next().unwrap_or(url).to_string()
}

fn write_page(state: &LinkState, id: &str, html: &[u8]) -> Result<(), String> {
    fs::create_dir_all(state.pages_dir()).map_err(|e| e.to_string())?;
    fs::write(state.page_file(id), html).map_err(|e| format!("Could not write the file: {e}"))
}

pub async fn download(url: String) -> Result<(Vec<u8>, Option<String>), String> {
    tauri::async_runtime::spawn_blocking(move || create_monolithic_document(session(), url))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Could not download the page: {e}"))
}

/// Adds a downloaded page to the library, or to the Secret section when
/// `category` is `"secret"` (which must be unlocked).
pub fn add_page<R: Runtime>(
    app: &AppHandle<R>,
    state: &LinkState,
    url: String,
    title: Option<String>,
    fallback_title: String,
    category: Option<String>,
    html: &[u8],
) -> Result<Page, String> {
    let id = new_id();
    let secret = category.as_deref() == Some(SECRET);
    let page = Page {
        id: id.clone(),
        title: title.filter(|t| !t.trim().is_empty()).unwrap_or(fallback_title),
        url,
        category,
        favorite: false,
        note: String::new(),
        saved_at: now(),
        opened_at: 0,
        size: html.len() as u64,
        favicon: extract_favicon(&String::from_utf8_lossy(html)),
        changed_at: 0,
    };
    if secret {
        let mut guard = state.vault.lock().unwrap();
        let v = guard.as_mut().ok_or("Unlock Secret first")?;
        state.write_secret_page(v, &id, html)?;
        v.pages.insert(0, page.clone());
        state.persist_vault(v)?;
    } else {
        write_page(state, &id, html)?;
        let mut lib = state.lib.lock().unwrap();
        lib.pages.insert(0, page.clone());
        state.persist(&lib)?;
    }
    // Lets the DotBase window refresh when a page is saved from a mini browser.
    let _ = app.emit("link-changed", ());
    Ok(page)
}

#[tauri::command]
pub fn link_library(state: State<LinkState>) -> Library {
    state.lib.lock().unwrap().clone()
}

#[tauri::command]
pub async fn link_save(
    app: AppHandle,
    state: State<'_, LinkState>,
    url: String,
    category: Option<String>,
) -> Result<Page, String> {
    let url = normalize_url(&url)?;
    if category.as_deref() == Some(SECRET) && state.vault.lock().unwrap().is_none() {
        return Err("Unlock Secret first".into());
    }
    let (html, title) = download(url.clone()).await?;
    let fallback = host_of(&url);
    add_page(&app, &state, url, title, fallback, category, &html)
}

/// Re-downloads a page from its original address, keeping title, category and favorite.
#[tauri::command]
pub async fn link_refresh(state: State<'_, LinkState>, id: String) -> Result<Page, String> {
    let url = {
        let lib = state.lib.lock().unwrap();
        let vault = state.vault.lock().unwrap();
        lib.pages
            .iter()
            .chain(vault.as_ref().map(|v| v.pages.iter()).into_iter().flatten())
            .find(|p| p.id == id)
            .ok_or("Page not found")?
            .url
            .clone()
    };
    if !url.starts_with("http") {
        return Err("This page was imported from a file and cannot be refreshed".into());
    }
    let (html, _) = download(url).await?;
    let favicon = extract_favicon(&String::from_utf8_lossy(&html));
    let mut lib = state.lib.lock().unwrap();
    let mut vault = state.vault.lock().unwrap();
    let in_lib = lib.pages.iter().any(|p| p.id == id);
    if in_lib {
        write_page(&state, &id, &html)?;
    } else if let Some(v) = vault.as_ref() {
        state.write_secret_page(v, &id, &html)?;
    } else {
        return Err("Secret is locked".into());
    }
    let page = match lib.pages.iter_mut().find(|p| p.id == id) {
        Some(p) => p,
        None => vault.as_mut().unwrap().pages.iter_mut().find(|p| p.id == id).ok_or("Page not found")?,
    };
    page.size = html.len() as u64;
    page.saved_at = now();
    if favicon.is_some() {
        page.favicon = favicon;
    }
    let out = page.clone();
    if in_lib {
        state.persist(&lib)?;
    } else {
        state.persist_vault(vault.as_ref().unwrap())?;
    }
    Ok(out)
}

/// Imports an HTML file saved elsewhere (for example with the SingleFile extension).
#[tauri::command]
pub async fn link_import(
    app: AppHandle,
    state: State<'_, LinkState>,
    name: String,
    content: String,
    category: Option<String>,
) -> Result<Page, String> {
    let bytes = content.into_bytes();
    let (html, title) = tauri::async_runtime::spawn_blocking(move || {
        create_monolithic_document_from_data(session(), bytes, None, None)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("Could not read the file: {e}"))?;
    let text = String::from_utf8_lossy(&html);
    // SingleFile records the source address in a comment ("url: https://…").
    let url = text
        .find("url: ")
        .and_then(|i| text[i + 5..].split_whitespace().next())
        .filter(|u| u.starts_with("http"))
        .map(str::to_string)
        .unwrap_or_else(|| format!("file: {name}"));
    let fallback = name.trim_end_matches(".html").trim_end_matches(".htm").to_string();
    add_page(&app, &state, url, title, fallback, category, &html)
}

#[derive(Deserialize)]
pub struct PagePatch {
    title: Option<String>,
    /// An empty string clears the category (not used for Secret pages).
    category: Option<String>,
    favorite: Option<bool>,
    note: Option<String>,
    opened: Option<bool>,
}

fn apply_patch(page: &mut Page, patch: PagePatch, secret: bool) {
    if patch.title.is_some() || patch.category.is_some() || patch.favorite.is_some() || patch.note.is_some() {
        page.changed_at = now();
    }
    if let Some(t) = patch.title.filter(|t| !t.trim().is_empty()) {
        page.title = t.trim().to_string();
    }
    if let Some(c) = patch.category.filter(|_| !secret) {
        page.category = if c.is_empty() || c == SECRET { None } else { Some(c) };
    }
    if let Some(f) = patch.favorite {
        page.favorite = f;
    }
    if let Some(n) = patch.note {
        page.note = n;
    }
    if patch.opened == Some(true) {
        page.opened_at = now();
    }
}

#[tauri::command]
pub fn link_update(state: State<LinkState>, id: String, patch: PagePatch) -> Result<Page, String> {
    let mut lib = state.lib.lock().unwrap();
    if let Some(page) = lib.pages.iter_mut().find(|p| p.id == id) {
        apply_patch(page, patch, false);
        let out = page.clone();
        state.persist(&lib)?;
        return Ok(out);
    }
    let mut vault = state.vault.lock().unwrap();
    let v = vault.as_mut().ok_or("Page not found")?;
    let page = v.pages.iter_mut().find(|p| p.id == id).ok_or("Page not found")?;
    apply_patch(page, patch, true);
    let out = page.clone();
    state.persist_vault(v)?;
    Ok(out)
}

#[tauri::command]
pub fn link_delete(state: State<LinkState>, id: String) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("Invalid id".into());
    }
    let mut lib = state.lib.lock().unwrap();
    if lib.pages.iter().any(|p| p.id == id) {
        lib.pages.retain(|p| p.id != id);
        let _ = fs::remove_file(state.page_file(&id));
        sync::note_removed(&mut lib, &id, false);
        return state.persist(&lib);
    }
    let mut vault = state.vault.lock().unwrap();
    let v = vault.as_mut().ok_or("Page not found")?;
    v.pages.retain(|p| p.id != id);
    let _ = fs::remove_file(state.locked_file(&id));
    state.persist_vault(v)?;
    sync::note_removed(&mut lib, &id, true);
    state.persist(&lib)
}

#[tauri::command]
pub fn link_save_category(
    state: State<LinkState>,
    id: Option<String>,
    name: String,
    color: String,
) -> Result<Category, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("The category needs a name".into());
    }
    let mut lib = state.lib.lock().unwrap();
    let existing = id.and_then(|id| lib.categories.iter().position(|c| c.id == id));
    let cat = match existing {
        Some(i) => {
            lib.categories[i].name = name;
            lib.categories[i].color = color;
            lib.categories[i].clone()
        }
        None => {
            let c = Category { id: new_id(), name, color };
            lib.categories.push(c.clone());
            c
        }
    };
    state.persist(&lib)?;
    Ok(cat)
}

/// Deletes a category; its pages stay and become uncategorized.
#[tauri::command]
pub fn link_delete_category(state: State<LinkState>, id: String) -> Result<(), String> {
    let mut lib = state.lib.lock().unwrap();
    lib.categories.retain(|c| c.id != id);
    for p in lib.pages.iter_mut().filter(|p| p.category.as_deref() == Some(id.as_str())) {
        p.category = None;
    }
    state.persist(&lib)
}

#[tauri::command]
pub fn link_open_folder(state: State<LinkState>) -> Result<(), String> {
    crate::system::open(state.pages_dir().as_os_str())
}

/// `dotlink://localhost/<id>` serves a saved page: offline and without scripts.
/// Secret pages are decrypted on the fly while Secret is unlocked, and never cached.
pub fn serve<R: Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    req: tauri::http::Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let state = ctx.app_handle().state::<LinkState>();
    let id = req.uri().path().trim_start_matches('/').to_string();
    let body = if !valid_id(&id) {
        None
    } else {
        fs::read(state.page_file(&id)).ok().or_else(|| state.read_secret_page(&id))
    };
    match body {
        Some(b) => Response::builder()
            .header("Content-Type", "text/html; charset=utf-8")
            .header("Content-Security-Policy", PAGE_CSP)
            .header("Cache-Control", "no-store")
            .body(b)
            .unwrap(),
        None => Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(b"Page not found (or Secret is locked)".to_vec())
            .unwrap(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn favicon_is_extracted() {
        let html = r#"<head><link rel="icon" href="data:image/png;base64,AAA="><title>x</title></head>"#;
        assert_eq!(extract_favicon(html).as_deref(), Some("data:image/png;base64,AAA="));
        assert_eq!(extract_favicon("<link rel=stylesheet href='a.css'>"), None);
    }

    #[test]
    fn urls_are_normalized() {
        assert_eq!(normalize_url(" example.com/a ").unwrap(), "https://example.com/a");
        assert!(normalize_url("file:///etc/passwd").is_err());
        assert!(!valid_id("../x") && valid_id("18f3a"));
    }

    #[test]
    #[ignore = "needs network"]
    fn saves_a_real_page() {
        let (html, title) = create_monolithic_document(session(), "https://example.com".into()).unwrap();
        assert_eq!(title.as_deref(), Some("Example Domain"));
        // Scripts are emptied (and blocked by the page CSP anyway).
        assert!(!String::from_utf8_lossy(&html).contains("<script>("));
    }
}
