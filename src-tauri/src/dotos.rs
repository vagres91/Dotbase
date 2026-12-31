//! DotOS Server: the shared library at home (an Android phone running `com.dotos.server`).
//! DotBase pulls from it and pushes to it, so the computer, the iPhone and every other
//! DotBase see the same Edu YouTube lists, Link pages and IPTV lists, even when they are
//! never open at the same time.
//!
//! The server keeps JSON documents in collections; every write gets a rising `seq`, a delete
//! leaves a tombstone. This side keeps a mirror of the server's documents (`dotos.json` in the
//! app-data folder, without the big page and list bodies) and the last `seq` it saw:
//!
//! 1. Pull: `GET /api/changes?since=<seq>` into the mirror, again while `more` is true.
//! 2. Merge: the mirror is treated like one more device, with the same merge rules as the
//!    phone ↔ computer profile sync (profile.rs, link/sync.rs, iptv.rs). A tombstone counts as
//!    "removed at the time of the delete", so a newer add wins over an older delete.
//! 3. Push: what the server lacks or has older is `PUT`, what was removed here is `DELETE`d.
//!
//! Collections (ids are hex where the natural key isn't URL-safe):
//! - `yt`: Edu YouTube items, id = hex of `kind|list|video`
//! - `link`, `link_category`, `link_html`: Link pages (meta), categories, page HTML (base64).
//!   Secret is never sent here: it stays between the computer and the phone, encrypted.
//! - `iptv`, `iptv_m3u`, `iptv_stream`: IPTV lists (id = hex of the lower-case name), their
//!   M3U text, and "My streams" (id = hex of the link).
//!
//! Every DotBase window (DotBase Music, DotBase Edu…) is its own process; a small lease file
//! makes only one of them sync at a time.

use crate::util::{err, now_ms, to_hex, write_atomic, Res};
use crate::Core;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};

pub const DEFAULT_URL: &str = "http://192.168.1.62:8080";
/// How often a window syncs on its own.
const EVERY: Duration = Duration::from_secs(90);
/// Another window's lease older than this is taken over.
const LEASE_MS: u64 = 4 * 60 * 1000;
/// Bigger page or list bodies are not sent (the phone's SQLite is not a file store).
const MAX_BODY: usize = 24 * 1024 * 1024;
const BLOBS: [&str; 2] = ["link_html", "iptv_m3u"];

static RUNNING: AtomicBool = AtomicBool::new(false);
static LAST: Mutex<Option<Value>> = Mutex::new(None);

/* ---------- The mirror ---------- */

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
pub struct Doc {
    #[serde(default)]
    pub data: Value,
    #[serde(default)]
    pub updated_at: u64,
    #[serde(default)]
    pub deleted: bool,
}

#[derive(Serialize, Deserialize, Default, Debug)]
pub struct Mirror {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub seq: u64,
    /// "collection/id" → the server's document (bodies of BLOBS are left out).
    #[serde(default)]
    pub docs: BTreeMap<String, Doc>,
}

fn key(coll: &str, id: &str) -> String {
    format!("{coll}/{id}")
}

impl Mirror {
    pub fn get(&self, coll: &str, id: &str) -> Option<&Doc> {
        self.docs.get(&key(coll, id))
    }
    pub fn alive(&self, coll: &str, id: &str) -> Option<&Doc> {
        self.get(coll, id).filter(|d| !d.deleted)
    }
    /// (id, document) of one collection.
    fn each<'a>(&'a self, coll: &'a str) -> impl Iterator<Item = (&'a str, &'a Doc)> + 'a {
        let prefix = format!("{coll}/");
        self.docs.iter().filter_map(move |(k, d)| k.strip_prefix(prefix.as_str()).map(|id| (id, d)))
    }
    fn living(&self, coll: &str) -> Vec<Value> {
        self.each(coll).filter(|(_, d)| !d.deleted && d.data.is_object()).map(|(_, d)| d.data.clone()).collect()
    }
    /// Takes one change from `/api/changes` (or the answer to our own write).
    pub fn take(&mut self, c: &Value) {
        let (Some(coll), Some(id)) = (c["collection"].as_str(), c["id"].as_str()) else { return };
        let deleted = c["deleted"].as_bool().unwrap_or(false);
        let data = if deleted || BLOBS.contains(&coll) { Value::Null } else { c["data"].clone() };
        let updated_at = c["updated_at"].as_u64().unwrap_or_else(now_ms);
        self.docs.insert(key(coll, id), Doc { data, updated_at, deleted });
    }
    /// Our own write, before the next pull brings it back.
    fn wrote(&mut self, coll: &str, id: &str, data: Option<&Value>, answer: &Value) {
        let at = answer["updated_at"].as_u64().or_else(|| answer["doc"]["updated_at"].as_u64()).unwrap_or_else(now_ms);
        let data = match data {
            Some(d) if !BLOBS.contains(&coll) => d.clone(),
            _ => Value::Null,
        };
        self.docs.insert(key(coll, id), Doc { data, updated_at: at, deleted: false });
    }
    fn removed(&mut self, coll: &str, id: &str) {
        self.docs.insert(key(coll, id), Doc { data: Value::Null, updated_at: now_ms(), deleted: true });
    }
}

fn unhex(s: &str) -> Option<String> {
    if s.len() % 2 != 0 {
        return None;
    }
    let bytes: Option<Vec<u8>> = (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect();
    String::from_utf8(bytes?).ok()
}

fn hex(s: &str) -> String {
    to_hex(s.as_bytes())
}

/* ---------- The server ---------- */

pub trait Server {
    fn get(&self, path: &str) -> Res<Option<Value>>;
    fn put(&self, coll: &str, id: &str, data: &Value) -> Res<Value>;
    fn delete(&self, coll: &str, id: &str) -> Res<Value>;
}

pub struct Http {
    base: String,
    agent: ureq::Agent,
}

impl Http {
    pub fn new(url: &str) -> Res<Self> {
        let base = normalize(url)?;
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(4))
            .timeout(Duration::from_secs(120))
            .build();
        Ok(Http { base, agent })
    }
    fn read(r: ureq::Response) -> Res<Value> {
        let mut text = String::new();
        r.into_reader().take(64 * 1024 * 1024).read_to_string(&mut text).map_err(err)?;
        if text.trim().is_empty() {
            return Ok(json!({}));
        }
        serde_json::from_str(&text).map_err(err)
    }
}

fn http_err(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(code, r) => {
            let body = r.into_string().unwrap_or_default();
            format!("DotOS Server answered {code} {}", body.chars().take(160).collect::<String>())
        }
        _ => "Cannot reach DotOS Server. Is the phone on, on the same Wi-Fi?".into(),
    }
}

impl Server for Http {
    fn get(&self, path: &str) -> Res<Option<Value>> {
        match self.agent.get(&format!("{}{path}", self.base)).call() {
            Ok(r) => Http::read(r).map(Some),
            Err(ureq::Error::Status(404, _)) => Ok(None),
            Err(e) => Err(http_err(e)),
        }
    }
    fn put(&self, coll: &str, id: &str, data: &Value) -> Res<Value> {
        let r = self
            .agent
            .put(&format!("{}/api/c/{coll}/{id}", self.base))
            .set("Content-Type", "application/json")
            .send_string(&data.to_string())
            .map_err(http_err)?;
        Http::read(r)
    }
    fn delete(&self, coll: &str, id: &str) -> Res<Value> {
        match self.agent.delete(&format!("{}/api/c/{coll}/{id}", self.base)).call() {
            Ok(r) => Http::read(r),
            Err(ureq::Error::Status(404, _)) => Ok(json!({})),
            Err(e) => Err(http_err(e)),
        }
    }
}

/// "192.168.1.62" → "http://192.168.1.62:8080"; a full link is kept (Tailscale later).
pub fn normalize(url: &str) -> Res<String> {
    let u = url.trim().trim_end_matches('/');
    if u.is_empty() || u.contains(char::is_whitespace) {
        return Err("Enter the DotOS Server address".into());
    }
    let with_scheme = if u.starts_with("http://") || u.starts_with("https://") { u.to_string() } else { format!("http://{u}") };
    let host = with_scheme.split("://").nth(1).unwrap_or("");
    if host.is_empty() || host.contains('/') {
        return Err("Enter only the address, like 192.168.1.62:8080".into());
    }
    Ok(if host.contains(':') || host.starts_with('[') { with_scheme } else { format!("{with_scheme}:8080") })
}

/// Brings the mirror up to the server's latest `seq`.
pub fn pull(srv: &dyn Server, m: &mut Mirror) -> Res<usize> {
    let info = srv.get("/api")?.ok_or("This is not a DotOS Server (no /api)")?;
    let latest = info["seq"].as_u64().or_else(|| info["latest_seq"].as_u64()).unwrap_or(u64::MAX);
    if latest < m.seq {
        // The server was set up again: start over.
        *m = Mirror { url: m.url.clone(), ..Default::default() };
    }
    let mut n = 0;
    for _ in 0..2000 {
        let r = srv.get(&format!("/api/changes?since={}&limit=50", m.seq))?.ok_or("DotOS Server has no /api/changes")?;
        let list = r["changes"].as_array().or_else(|| r["items"].as_array()).cloned().unwrap_or_default();
        let before = m.seq;
        for c in &list {
            m.take(c);
            m.seq = m.seq.max(c["seq"].as_u64().unwrap_or(0));
            n += 1;
        }
        if r["more"] != true || list.is_empty() || m.seq == before {
            break;
        }
    }
    Ok(n)
}

/* ---------- Edu: YouTube lists ---------- */

pub struct Counts {
    pub got: usize,
    pub sent: usize,
}

/// Merges our YouTube items and removals with the server's; returns the merged ones and pushes
/// the difference.
pub fn yt(srv: &dyn Server, m: &mut Mirror, mine: &Value, mine_gone: &Value) -> Res<(Value, Value, Counts)> {
    let theirs = Value::Array(m.living("yt"));
    let theirs_gone: Vec<Value> = m
        .each("yt")
        .filter(|(_, d)| d.deleted)
        .filter_map(|(id, d)| Some(json!({ "key": unhex(id)?, "at": d.updated_at })))
        .collect();
    let (items, gone) = crate::profile::yt_merge(mine, mine_gone, &theirs, &Value::Array(theirs_gone));
    let mut c = Counts { got: 0, sent: 0 };
    let had: Vec<String> = mine.as_array().into_iter().flatten().map(crate::profile::yt_key).collect();
    for it in items.as_array().into_iter().flatten() {
        let k = crate::profile::yt_key(it);
        if !had.contains(&k) {
            c.got += 1;
        }
        let id = hex(&k);
        if m.alive("yt", &id).is_some_and(|d| d.data == *it) {
            continue;
        }
        let a = srv.put("yt", &id, it)?;
        m.wrote("yt", &id, Some(it), &a);
        c.sent += 1;
    }
    for g in gone.as_array().into_iter().flatten() {
        let id = hex(g["key"].as_str().unwrap_or(""));
        if m.alive("yt", &id).is_some() {
            srv.delete("yt", &id)?;
            m.removed("yt", &id);
            c.sent += 1;
        }
    }
    Ok((items, gone, c))
}

/* ---------- Link ---------- */

fn alive_s(p: &Value) -> u64 {
    p["saved_at"].as_u64().unwrap_or(0).max(p["changed_at"].as_u64().unwrap_or(0))
}

pub fn link(srv: &dyn Server, m: &mut Mirror, ls: &crate::link::LinkState) -> Res<Counts> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let removed: Vec<Value> = m
        .each("link")
        .filter(|(_, d)| d.deleted)
        .map(|(id, d)| json!({ "id": id, "at": d.updated_at / 1000, "secret": false }))
        .collect();
    let theirs = json!({ "categories": m.living("link_category"), "pages": m.living("link"), "removed": removed });
    let snap: crate::link::sync::Snapshot = serde_json::from_value(theirs).map_err(err)?;
    let plan = ls.sync_merge(&snap)?;
    let mut c = Counts { got: 0, sent: 0 };
    for id in &plan.fetch {
        let (Some(meta), Some(h)) = (m.alive("link", id).map(|d| d.data.clone()), srv.get(&format!("/api/c/link_html/{id}"))?) else { continue };
        let html = h["data"]["html"].as_str().or_else(|| h["html"].as_str()).unwrap_or("");
        let Ok(html) = b64.decode(html) else { continue };
        if let Ok(page) = serde_json::from_value(meta) {
            if ls.sync_add_page(page, &html).is_ok() {
                c.got += 1;
            }
        }
    }

    let now = serde_json::to_value(ls.sync_snapshot()).map_err(err)?;
    for cat in now["categories"].as_array().into_iter().flatten() {
        let Some(id) = cat["id"].as_str() else { continue };
        if m.alive("link_category", id).is_some_and(|d| d.data == *cat) {
            continue;
        }
        let a = srv.put("link_category", id, cat)?;
        m.wrote("link_category", id, Some(cat), &a);
    }
    for p in now["pages"].as_array().into_iter().flatten() {
        let Some(id) = p["id"].as_str() else { continue };
        let srv_page = m.alive("link", id).map(|d| d.data.clone());
        let newer_html = srv_page.as_ref().map_or(true, |s| p["saved_at"].as_u64() > s["saved_at"].as_u64()) || m.alive("link_html", id).is_none();
        let newer_meta = srv_page.as_ref().map_or(true, |s| p["changed_at"].as_u64() > s["changed_at"].as_u64());
        if !newer_html && !newer_meta {
            continue;
        }
        if newer_html {
            let Some((_, html)) = ls.sync_page(id) else { continue };
            let body = b64.encode(html);
            if body.len() > MAX_BODY {
                continue;
            }
            let a = srv.put("link_html", id, &json!({ "html": body }))?;
            m.wrote("link_html", id, None, &a);
        }
        let a = srv.put("link", id, p)?;
        m.wrote("link", id, Some(p), &a);
        c.sent += 1;
    }
    // Deleted here (or moved into Secret) after the server's copy last changed.
    for r in now["removed"].as_array().into_iter().flatten() {
        let (Some(id), at) = (r["id"].as_str(), r["at"].as_u64().unwrap_or(0)) else { continue };
        if r["secret"] == true {
            continue;
        }
        if m.alive("link", id).is_some_and(|d| at >= alive_s(&d.data)) {
            srv.delete("link", id)?;
            srv.delete("link_html", id)?;
            m.removed("link", id);
            m.removed("link_html", id);
            c.sent += 1;
        }
    }
    Ok(c)
}

/* ---------- IPTV ---------- */

pub fn iptv(srv: &dyn Server, m: &mut Mirror, tv: &crate::iptv::Iptv) -> Res<Counts> {
    let gone = |coll: &str, field: &str| -> Vec<Value> {
        m.each(coll)
            .filter(|(_, d)| d.deleted)
            .filter_map(|(id, d)| Some(json!({ field: unhex(id)?, "at": d.updated_at / 1000 })))
            .collect()
    };
    let other = json!({
        "lists": m.living("iptv"),
        "streams": m.living("iptv_stream"),
        "removed": gone("iptv", "name"),
        "streamsRemoved": gone("iptv_stream", "url"),
    });
    let mut c = Counts { got: 0, sent: 0 };
    for name in tv.sync_apply(&other)? {
        let id = hex(&name.to_lowercase());
        let url = m.alive("iptv", &id).and_then(|d| d.data["url"].as_str().map(String::from)).unwrap_or_default();
        let Some(h) = srv.get(&format!("/api/c/iptv_m3u/{id}"))? else { continue };
        let m3u = h["data"]["m3u"].as_str().or_else(|| h["m3u"].as_str()).unwrap_or("");
        if tv.import_named(&name, &url, m3u)? {
            c.got += 1;
        }
    }

    let info = tv.sync_info();
    for l in info["lists"].as_array().into_iter().flatten() {
        let Some(name) = l["name"].as_str() else { continue };
        let id = hex(&name.to_lowercase());
        if m.alive("iptv", &id).is_some() {
            continue;
        }
        let Some((n, u, text)) = tv.export_named(name) else { continue };
        if text.len() > MAX_BODY {
            continue;
        }
        let a = srv.put("iptv_m3u", &id, &json!({ "m3u": text }))?;
        m.wrote("iptv_m3u", &id, None, &a);
        let doc = json!({ "name": n, "url": u, "added": l["added"] });
        let a = srv.put("iptv", &id, &doc)?;
        m.wrote("iptv", &id, Some(&doc), &a);
        c.sent += 1;
    }
    for s in info["streams"].as_array().into_iter().flatten() {
        let Some(url) = s["url"].as_str() else { continue };
        let id = hex(url);
        if m.alive("iptv_stream", &id).is_some() {
            continue;
        }
        let a = srv.put("iptv_stream", &id, s)?;
        m.wrote("iptv_stream", &id, Some(s), &a);
        c.sent += 1;
    }
    for r in info["removed"].as_array().into_iter().flatten() {
        let (Some(name), at) = (r["name"].as_str(), r["at"].as_u64().unwrap_or(0)) else { continue };
        let id = hex(&name.to_lowercase());
        if m.alive("iptv", &id).is_some_and(|d| at >= d.data["added"].as_u64().unwrap_or(0)) {
            srv.delete("iptv", &id)?;
            srv.delete("iptv_m3u", &id)?;
            m.removed("iptv", &id);
            m.removed("iptv_m3u", &id);
            c.sent += 1;
        }
    }
    for r in info["streamsRemoved"].as_array().into_iter().flatten() {
        let Some(url) = r["url"].as_str() else { continue };
        let id = hex(url);
        if m.alive("iptv_stream", &id).is_some() {
            srv.delete("iptv_stream", &id)?;
            m.removed("iptv_stream", &id);
            c.sent += 1;
        }
    }
    Ok(c)
}

/* ---------- Running it ---------- */

fn data_dir(app: &AppHandle) -> Res<PathBuf> {
    let d = app.path().app_data_dir().map_err(err)?;
    let _ = fs::create_dir_all(&d);
    Ok(d)
}

fn load_mirror(file: &PathBuf, url: &str) -> Mirror {
    let m: Mirror = fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    if m.url == url {
        m
    } else {
        Mirror { url: url.to_string(), ..Default::default() }
    }
}

fn save_mirror(file: &PathBuf, m: &Mirror) -> Res<()> {
    write_atomic(file, &serde_json::to_vec(m).map_err(err)?)
}

/// Only one DotBase window syncs at a time: it holds `dotos.lease` and renews it each run.
fn take_lease(dir: &PathBuf) -> bool {
    let file = dir.join("dotos.lease");
    let me = std::process::id() as u64;
    let lease: Value = fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let (pid, at) = (lease["pid"].as_u64().unwrap_or(0), lease["at"].as_u64().unwrap_or(0));
    if pid != me && pid != 0 && now_ms().saturating_sub(at) < LEASE_MS {
        return false;
    }
    write_atomic(&file, json!({ "pid": me, "at": now_ms() }).to_string().as_bytes()).is_ok()
}

fn settings(app: &AppHandle) -> Res<(bool, String)> {
    let st = app.state::<Core>().store.public_state()?;
    let s = &st["settings"];
    let on = s["dotosOn"].as_bool().unwrap_or(true);
    let url = s["dotosUrl"].as_str().filter(|u| !u.trim().is_empty()).unwrap_or(DEFAULT_URL).to_string();
    Ok((on, url))
}

fn run(app: &AppHandle) -> Res<Value> {
    let (_, url) = settings(app)?;
    let url = normalize(&url)?;
    let srv = Http::new(&url)?;
    let file = data_dir(app)?.join("dotos.json");
    let mut m = load_mirror(&file, &url);
    let pulled = pull(&srv, &mut m);
    if let Err(e) = pulled {
        return Err(e);
    }
    save_mirror(&file, &m)?;

    let mut out = json!({ "ok": true, "at": now_ms(), "url": url, "errors": {} });
    // YouTube
    let core = app.state::<Core>();
    let part = (|| -> Res<Value> {
        let st = core.store.public_state()?;
        let (items, gone, c) = yt(&srv, &mut m, &st["yt"], &st["settings"]["ytGone"])?;
        if items != st["yt"] || gone != st["settings"]["ytGone"] {
            core.store.update(|v| {
                v["yt"] = items.clone();
                v["settings"]["ytGone"] = gone.clone();
            })?;
            let _ = app.emit("profile-synced", json!({ "yt": items, "ytGone": gone }));
        }
        Ok(json!({ "in": c.got, "out": c.sent }))
    })();
    let _ = save_mirror(&file, &m);
    match part {
        Ok(v) => out["youtube"] = v,
        Err(e) => out["errors"]["youtube"] = json!(e),
    }
    // Link
    match link(&srv, &mut m, &app.state::<crate::link::LinkState>()) {
        Ok(c) => {
            if c.got > 0 || c.sent > 0 {
                let _ = app.emit("link-changed", ());
            }
            out["link"] = json!({ "in": c.got, "out": c.sent });
        }
        Err(e) => out["errors"]["link"] = json!(e),
    }
    let _ = save_mirror(&file, &m);
    // IPTV
    match iptv(&srv, &mut m, &app.state::<crate::iptv::Iptv>()) {
        Ok(c) => {
            if c.got > 0 {
                let _ = app.emit("iptv-changed", ());
            }
            out["iptv"] = json!({ "in": c.got, "out": c.sent });
        }
        Err(e) => out["errors"]["iptv"] = json!(e),
    }
    save_mirror(&file, &m)?;
    if out["errors"].as_object().is_some_and(|e| !e.is_empty()) {
        out["ok"] = json!(false);
    }
    Ok(out)
}

/// One sync, unless one is already running (then `None`).
fn once(app: &AppHandle) -> Option<Value> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return None;
    }
    let r = match run(app) {
        Ok(v) => v,
        Err(e) => json!({ "ok": false, "at": now_ms(), "error": e }),
    };
    RUNNING.store(false, Ordering::SeqCst);
    if let Ok(mut l) = LAST.lock() {
        *l = Some(r.clone());
    }
    let _ = app.emit("dotos-synced", r.clone());
    Some(r)
}

/// Syncs a little after start, then every 90 seconds while DotOS sync is on.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(8));
        loop {
            if let (Ok((true, _)), Ok(dir)) = (settings(&app), data_dir(&app)) {
                if take_lease(&dir) {
                    once(&app);
                }
            }
            std::thread::sleep(EVERY);
        }
    });
}

#[tauri::command]
pub fn dotos_status(app: AppHandle) -> Res<Value> {
    let (on, url) = settings(&app)?;
    let last = LAST.lock().ok().and_then(|l| l.clone()).unwrap_or(Value::Null);
    Ok(json!({ "on": on, "url": url, "default": DEFAULT_URL, "running": RUNNING.load(Ordering::SeqCst), "last": last }))
}

/// "Sync now" in Settings: also checks a new address before it is saved.
#[tauri::command]
pub async fn dotos_sync_now(app: AppHandle) -> Res<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(dir) = data_dir(&app) {
            let _ = write_atomic(&dir.join("dotos.lease"), json!({ "pid": std::process::id(), "at": now_ms() }).to_string().as_bytes());
        }
        once(&app).ok_or_else(|| "A sync is already running".to_string())
    })
    .await
    .map_err(err)?
}

/// Is there a DotOS Server at this address? (Settings, before saving.)
#[tauri::command]
pub async fn dotos_check(url: String) -> Res<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let srv = Http::new(&url)?;
        let info = srv.get("/api")?.ok_or("This is not a DotOS Server")?;
        Ok(json!({ "url": normalize(&url)?, "info": info }))
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// The server as the handoff describes it, in memory.
    #[derive(Default)]
    pub struct Fake {
        pub seq: RefCell<u64>,
        pub docs: RefCell<BTreeMap<String, Value>>,
    }
    impl Fake {
        fn write(&self, coll: &str, id: &str, data: Value, deleted: bool) -> Value {
            *self.seq.borrow_mut() += 1;
            let seq = *self.seq.borrow();
            let d = json!({ "collection": coll, "id": id, "data": data, "updated_at": now_ms(), "seq": seq, "deleted": deleted });
            self.docs.borrow_mut().insert(key(coll, id), d.clone());
            d
        }
    }
    impl Server for Fake {
        fn get(&self, path: &str) -> Res<Option<Value>> {
            if path == "/api" {
                return Ok(Some(json!({ "version": "0.1", "seq": *self.seq.borrow() })));
            }
            if let Some(q) = path.strip_prefix("/api/changes?since=") {
                let since: u64 = q.split('&').next().unwrap().parse().unwrap();
                let mut list: Vec<Value> = self.docs.borrow().values().filter(|d| d["seq"].as_u64().unwrap() > since).cloned().collect();
                list.sort_by_key(|d| d["seq"].as_u64());
                let more = list.len() > 2;
                list.truncate(2);
                return Ok(Some(json!({ "changes": list, "more": more })));
            }
            let k = path.strip_prefix("/api/c/").unwrap();
            Ok(self.docs.borrow().get(k).filter(|d| d["deleted"] != true).cloned())
        }
        fn put(&self, coll: &str, id: &str, data: &Value) -> Res<Value> {
            Ok(self.write(coll, id, data.clone(), false))
        }
        fn delete(&self, coll: &str, id: &str) -> Res<Value> {
            Ok(self.write(coll, id, Value::Null, true))
        }
    }

    fn yt_item(id: &str, list: &str, at: u64) -> Value {
        json!({ "id": id, "kind": "playlist", "list": list, "video": null, "addedAt": at })
    }

    #[test]
    fn addresses() {
        assert_eq!(normalize("192.168.1.62").unwrap(), "http://192.168.1.62:8080");
        assert_eq!(normalize(" http://192.168.1.62:8080/ ").unwrap(), "http://192.168.1.62:8080");
        assert_eq!(normalize("https://dotos.tail1234.ts.net").unwrap(), "https://dotos.tail1234.ts.net:8080");
        assert!(normalize("").is_err());
        assert!(normalize("a/b/c").is_err());
        assert_eq!(unhex(&hex("playlist|PL1|")).unwrap(), "playlist|PL1|");
    }

    #[test]
    fn pull_pages_through_changes() {
        let srv = Fake::default();
        for i in 0..5 {
            srv.put("yt", &format!("a{i}"), &json!({ "n": i })).unwrap();
        }
        srv.delete("yt", "a1").unwrap();
        let mut m = Mirror::default();
        assert_eq!(pull(&srv, &mut m).unwrap(), 5); // one row per document: a1 is now its tombstone
        assert_eq!(m.seq, 6);
        assert!(m.get("yt", "a1").unwrap().deleted);
        assert_eq!(m.living("yt").len(), 4);
        // nothing new
        assert_eq!(pull(&srv, &mut m).unwrap(), 0);
        // the server was set up again
        let fresh = Fake::default();
        fresh.put("yt", "z", &json!({})).unwrap();
        pull(&fresh, &mut m).unwrap();
        assert_eq!(m.docs.len(), 1);
    }

    #[test]
    fn youtube_between_two_devices() {
        let srv = Fake::default();
        let (mut pc, mut phone) = (Mirror::default(), Mirror::default());

        // the computer has two lists, the phone one
        let pc_items = json!([yt_item("a", "PL1", 10), yt_item("b", "PL2", 20)]);
        pull(&srv, &mut pc).unwrap();
        let (pc_items, pc_gone, c) = yt(&srv, &mut pc, &pc_items, &json!([])).unwrap();
        assert_eq!((c.got, c.sent), (0, 2));

        pull(&srv, &mut phone).unwrap();
        let (ph_items, ph_gone, c) = yt(&srv, &mut phone, &json!([yt_item("c", "PL3", 30)]), &json!([])).unwrap();
        assert_eq!((c.got, c.sent), (2, 1));
        assert_eq!(ph_items.as_array().unwrap().len(), 3);

        // the phone removes PL1
        let gone_key = "playlist|PL1|";
        let ph_items = json!(ph_items.as_array().unwrap().iter().filter(|i| i["list"] != "PL1").cloned().collect::<Vec<_>>());
        let mut g = ph_gone.as_array().unwrap().clone();
        g.push(json!({ "key": gone_key, "at": now_ms() }));
        pull(&srv, &mut phone).unwrap();
        let (_, _, c) = yt(&srv, &mut phone, &ph_items, &json!(g)).unwrap();
        assert_eq!(c.sent, 1);

        // the computer picks up PL3 and the removal
        pull(&srv, &mut pc).unwrap();
        let (items, _, _) = yt(&srv, &mut pc, &pc_items, &pc_gone).unwrap();
        let lists: Vec<&str> = items.as_array().unwrap().iter().map(|i| i["list"].as_str().unwrap()).collect();
        assert_eq!(lists, vec!["PL3", "PL2"]);

        // nothing left to send
        pull(&srv, &mut pc).unwrap();
        let (_, _, c) = yt(&srv, &mut pc, &items, &json!([])).unwrap();
        assert_eq!(c.sent, 0);

        // added again later on the computer: it comes back
        let again = json!([yt_item("a9", "PL1", now_ms() + 1000)]);
        pull(&srv, &mut pc).unwrap();
        let (items, _, c) = yt(&srv, &mut pc, &again, &json!([])).unwrap();
        assert!(c.sent >= 1);
        assert!(items.as_array().unwrap().iter().any(|i| i["list"] == "PL1"));
    }

    fn link_state(name: &str) -> crate::link::LinkState {
        let dir = std::env::temp_dir().join(format!("dotos-link-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        crate::link::LinkState::new(dir)
    }
    fn page(id: &str, saved: u64) -> Value {
        json!({ "id": id, "title": format!("T{id}"), "url": format!("https://example.com/{id}"), "category": null, "favorite": false,
                "note": "", "saved_at": saved, "opened_at": 0, "size": 0, "favicon": null, "changed_at": 0 })
    }

    #[test]
    fn link_pages_between_two_devices() {
        let srv = Fake::default();
        let (pc, phone) = (link_state("pc"), link_state("phone"));
        let (mut mp, mut mf) = (Mirror::default(), Mirror::default());
        let now = crate::link::now();
        pc.sync_add_page(serde_json::from_value(page("aa1", now - 100)).unwrap(), b"<p>pc</p>").unwrap();
        phone.sync_add_page(serde_json::from_value(page("bb2", now - 50)).unwrap(), b"<p>phone</p>").unwrap();

        pull(&srv, &mut mp).unwrap();
        assert_eq!(link(&srv, &mut mp, &pc).unwrap().sent, 1);
        pull(&srv, &mut mf).unwrap();
        let c = link(&srv, &mut mf, &phone).unwrap();
        assert_eq!((c.got, c.sent), (1, 1));
        assert_eq!(phone.sync_page("aa1").unwrap().1, b"<p>pc</p>");
        pull(&srv, &mut mp).unwrap();
        assert_eq!(link(&srv, &mut mp, &pc).unwrap().got, 1);
        assert_eq!(pc.sync_page("bb2").unwrap().1, b"<p>phone</p>");

        // nothing more to do
        pull(&srv, &mut mp).unwrap();
        let c = link(&srv, &mut mp, &pc).unwrap();
        assert_eq!((c.got, c.sent), (0, 0));

        // the phone deletes aa1 → the server and then the computer drop it
        phone.delete_for_test("aa1");
        pull(&srv, &mut mf).unwrap();
        assert_eq!(link(&srv, &mut mf, &phone).unwrap().sent, 1);
        assert!(srv.get("/api/c/link/aa1").unwrap().is_none());
        pull(&srv, &mut mp).unwrap();
        link(&srv, &mut mp, &pc).unwrap();
        assert!(pc.sync_page("aa1").is_none());
    }

    #[test]
    fn iptv_lists_between_two_devices() {
        let mk = |n: &str| {
            let dir = std::env::temp_dir().join(format!("dotos-iptv-{n}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            crate::iptv::Iptv::new(dir)
        };
        let srv = Fake::default();
        let (pc, phone) = (mk("pc"), mk("phone"));
        let (mut mp, mut mf) = (Mirror::default(), Mirror::default());
        let m3u = "#EXTM3U\n#EXTINF:-1,Kanal 1\nhttp://example.com/1.m3u8\n";
        assert!(pc.import_named("Ev", "http://example.com/list.m3u", m3u).unwrap());

        pull(&srv, &mut mp).unwrap();
        assert_eq!(iptv(&srv, &mut mp, &pc).unwrap().sent, 1);
        pull(&srv, &mut mf).unwrap();
        assert_eq!(iptv(&srv, &mut mf, &phone).unwrap().got, 1);
        assert_eq!(phone.export_named("ev").unwrap().2, m3u);
        // nothing more either way
        pull(&srv, &mut mf).unwrap();
        let c = iptv(&srv, &mut mf, &phone).unwrap();
        assert_eq!((c.got, c.sent), (0, 0));
        pull(&srv, &mut mp).unwrap();
        let c = iptv(&srv, &mut mp, &pc).unwrap();
        assert_eq!((c.got, c.sent), (0, 0));
    }
}
