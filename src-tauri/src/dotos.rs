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
/// The same phone over Tailscale (tried first, so it works away from home too).
pub const DEFAULT_TAILSCALE: &str = "100.103.159.88";
/// DotOS Server's ports: the API and maps, and the Wiki library (kiwix-serve).
pub const API_PORT: u16 = 8080;
pub const WIKI_PORT: u16 = 8081;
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


/* ---------- Small synced collections ----------
 * Map pins (`places`), Wiki bookmarks (`wiki_bookmarks`) and Wiki history (`wiki_history`)
 * are kept in the app state as { id: { data, at, deleted } } and synced one document at a
 * time: the newest change wins (`at`, milliseconds, also written into the server's copy). */

pub const ITEM_COLLECTIONS: [&str; 3] = ["places", "wiki_bookmarks", "wiki_history"];
/// History keeps this many pages; older ones are removed everywhere.
const KEEP_HISTORY: usize = 500;

fn stamp(d: &Doc) -> u64 {
    if d.deleted {
        d.updated_at
    } else {
        d.data["at"].as_u64().unwrap_or(d.updated_at)
    }
}

/// `local` is { id: { data, at, deleted } }; it is brought up to date and the server too.
pub fn items(srv: &dyn Server, m: &mut Mirror, coll: &str, local: &mut serde_json::Map<String, Value>) -> Res<Counts> {
    let mut c = Counts { got: 0, sent: 0 };
    let theirs: Vec<(String, Doc)> = m.each(coll).map(|(id, d)| (id.to_string(), d.clone())).collect();
    for (id, d) in &theirs {
        let at = stamp(d);
        let mine = local.get(id).and_then(|l| l["at"].as_u64());
        if mine.map_or(true, |mine| at > mine) {
            if !d.deleted || mine.is_some() {
                local.insert(id.clone(), json!({ "data": if d.deleted { Value::Null } else { d.data.clone() }, "at": at, "deleted": d.deleted }));
                c.got += 1;
            }
        }
    }
    for (id, l) in local.iter() {
        let at = l["at"].as_u64().unwrap_or(0);
        let srv_doc = m.get(coll, id).cloned();
        if srv_doc.as_ref().is_some_and(|d| stamp(d) >= at) {
            continue;
        }
        if l["deleted"] == true {
            if srv_doc.is_some_and(|d| !d.deleted) {
                srv.delete(coll, id)?;
                m.removed(coll, id);
                c.sent += 1;
            }
        } else if l["data"].is_object() {
            let mut data = l["data"].clone();
            data["at"] = json!(at);
            let a = srv.put(coll, id, &data)?;
            m.wrote(coll, id, Some(&data), &a);
            c.sent += 1;
        }
    }
    Ok(c)
}

/// Keeps the newest `KEEP_HISTORY` history pages; the rest become removals (synced as deletes).
fn trim_history(local: &mut serde_json::Map<String, Value>) {
    let mut alive: Vec<(String, u64)> =
        local.iter().filter(|(_, l)| l["deleted"] != true).map(|(k, l)| (k.clone(), l["at"].as_u64().unwrap_or(0))).collect();
    if alive.len() <= KEEP_HISTORY {
        return;
    }
    alive.sort_by(|a, b| b.1.cmp(&a.1));
    let now = now_ms();
    for (id, _) in alive.into_iter().skip(KEEP_HISTORY) {
        local.insert(id, json!({ "data": null, "at": now, "deleted": true }));
    }
}

fn local_items(app: &AppHandle, coll: &str) -> serde_json::Map<String, Value> {
    app.state::<Core>()
        .store
        .public_state()
        .ok()
        .and_then(|st| st["dotosItems"][coll].as_object().cloned())
        .unwrap_or_default()
}

/// Saves `local`, keeping any entry that changed meanwhile (newer `at`).
fn save_items(app: &AppHandle, coll: &str, local: serde_json::Map<String, Value>) -> Res<()> {
    app.state::<Core>().store.update(|v| {
        if !v["dotosItems"].is_object() {
            v["dotosItems"] = json!({});
        }
        if !v["dotosItems"][coll].is_object() {
            v["dotosItems"][coll] = json!({});
        }
        let cur = v["dotosItems"][coll].as_object_mut().unwrap();
        for (id, l) in local {
            let newer_here = cur.get(&id).and_then(|c| c["at"].as_u64()).is_some_and(|at| at > l["at"].as_u64().unwrap_or(0));
            if !newer_here {
                cur.insert(id, l);
            }
        }
    })
}

fn sync_soon(app: &AppHandle) {
    if !matches!(settings(app), Ok((true, _))) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(800));
        once(&app);
    });
}

fn check_coll(coll: &str) -> Res<()> {
    if ITEM_COLLECTIONS.contains(&coll) {
        Ok(())
    } else {
        Err("Unknown collection".into())
    }
}

fn check_id(id: &str) -> Res<()> {
    if !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        Ok(())
    } else {
        Err("Invalid id".into())
    }
}

/// Pins, bookmarks or history, newest first: [{ id, at, ...data }].
#[tauri::command]
pub fn dotos_items(app: AppHandle, coll: String) -> Res<Vec<Value>> {
    check_coll(&coll)?;
    let mut out: Vec<Value> = local_items(&app, &coll)
        .into_iter()
        .filter(|(_, l)| l["deleted"] != true && l["data"].is_object())
        .map(|(id, l)| {
            let mut d = l["data"].clone();
            d["id"] = json!(id);
            d["at"] = l["at"].clone();
            d
        })
        .collect();
    out.sort_by(|a, b| b["at"].as_u64().cmp(&a["at"].as_u64()));
    Ok(out)
}

#[tauri::command]
pub fn dotos_put(app: AppHandle, coll: String, id: String, data: Value) -> Res<()> {
    check_coll(&coll)?;
    check_id(&id)?;
    if !data.is_object() || data.to_string().len() > 256 * 1024 {
        return Err("Invalid item".into());
    }
    let mut data = data;
    if let Some(o) = data.as_object_mut() {
        o.remove("id");
    }
    let mut local = serde_json::Map::new();
    local.insert(id, json!({ "data": data, "at": now_ms(), "deleted": false }));
    save_items(&app, &coll, local)?;
    if coll == "wiki_history" {
        let mut all = local_items(&app, &coll);
        trim_history(&mut all);
        save_items(&app, &coll, all)?;
    }
    sync_soon(&app);
    Ok(())
}

#[tauri::command]
pub fn dotos_remove(app: AppHandle, coll: String, id: String) -> Res<()> {
    check_coll(&coll)?;
    check_id(&id)?;
    let mut local = serde_json::Map::new();
    local.insert(id, json!({ "data": null, "at": now_ms(), "deleted": true }));
    save_items(&app, &coll, local)?;
    sync_soon(&app);
    Ok(())
}

/* ---------- Phone ↔ computer, without the server ----------
 * The phone's profile sync with the computer (pc.rs → lan.rs `/api/profile/items`) swaps the
 * same pins, bookmarks and history directly, so they move even when DotOS Server is off. */

/// Every synced collection as { coll: { id: { data, at, deleted } } }.
pub fn items_snapshot(app: &AppHandle) -> Value {
    let mut out = serde_json::Map::new();
    for coll in ITEM_COLLECTIONS {
        out.insert(coll.to_string(), Value::Object(local_items(app, coll)));
    }
    Value::Object(out)
}

/// Takes the other device's snapshot (newest `at` wins per id) and returns the merged one.
pub fn items_take(app: &AppHandle, theirs: &Value) -> Res<Value> {
    for coll in ITEM_COLLECTIONS {
        let Some(other) = theirs[coll].as_object() else { continue };
        let mut mine = local_items(app, coll);
        let mut changed = false;
        for (id, l) in other {
            if check_id(id).is_err() || !l.is_object() {
                continue;
            }
            let at = l["at"].as_u64().unwrap_or(0);
            if mine.get(id).and_then(|m| m["at"].as_u64()).map_or(true, |m| at > m) {
                mine.insert(id.clone(), json!({ "data": l["data"], "at": at, "deleted": l["deleted"] == true }));
                changed = true;
            }
        }
        if coll == "wiki_history" {
            trim_history(&mut mine);
        }
        if changed {
            save_items(app, coll, mine)?;
            let _ = app.emit("dotos-items", json!({ "coll": coll }));
        }
    }
    Ok(items_snapshot(app))
}

/* ---------- Running it ---------- */

fn data_dir(app: &AppHandle) -> Res<PathBuf> {
    let d = app.path().app_data_dir().map_err(err)?;
    let _ = fs::create_dir_all(&d);
    Ok(d)
}

/// The same server answers at home and over Tailscale, so the mirror is kept when the address
/// changes; a server that was set up again is noticed by its lower `seq` (see `pull`).
fn load_mirror(file: &PathBuf, url: &str) -> Mirror {
    let mut m: Mirror = fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    m.url = url.to_string();
    m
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

/// "http://host:8080" → "http://host:<port>".
pub fn with_port(base: &str, port: u16) -> String {
    let (scheme, host) = base.split_once("://").unwrap_or(("http", base));
    let host = match host.rsplit_once(':') {
        Some((h, p)) if p.chars().all(|c| c.is_ascii_digit()) && !h.is_empty() => h,
        _ => host,
    };
    format!("{scheme}://{host}:{port}")
}

/// Where to look for the phone, best first: the Tailscale address, then the home one.
pub fn candidates(app: &AppHandle, port: u16) -> Vec<String> {
    let Ok(st) = app.state::<Core>().store.public_state() else { return vec![with_port(DEFAULT_URL, port)] };
    let s = &st["settings"];
    let ts = s["dotosTailscale"].as_str().unwrap_or(DEFAULT_TAILSCALE).trim().to_string();
    let home = s["dotosUrl"].as_str().filter(|u| !u.trim().is_empty()).unwrap_or(DEFAULT_URL).to_string();
    let mut out = Vec::new();
    for a in [ts, home] {
        if let Ok(n) = normalize(&a) {
            let u = with_port(&n, port);
            if !out.contains(&u) {
                out.push(u);
            }
        }
    }
    out
}

/// The address that answered last, per port (the local server's /maps and /wiki use it).
static ACTIVE: Mutex<Vec<(u16, String, u64)>> = Mutex::new(Vec::new());

pub fn active(port: u16) -> Option<String> {
    ACTIVE.lock().ok()?.iter().find(|(p, _, _)| *p == port).map(|(_, u, _)| u.clone())
}

fn set_active(port: u16, url: &str) {
    if let Ok(mut a) = ACTIVE.lock() {
        a.retain(|(p, _, _)| *p != port);
        a.push((port, url.to_string(), now_ms()));
    }
}

/// The first address that answers `probe` (a path such as "/api"), tried in `candidates` order.
/// The last good one is reused for a minute without asking again.
pub fn reachable(app: &AppHandle, port: u16, probe: &str) -> Res<String> {
    if let Ok(a) = ACTIVE.lock() {
        if let Some((_, u, at)) = a.iter().find(|(p, _, _)| *p == port) {
            if now_ms().saturating_sub(*at) < 60_000 {
                return Ok(u.clone());
            }
        }
    }
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_millis(2500)).timeout(Duration::from_secs(6)).build();
    for base in candidates(app, port) {
        if agent.get(&format!("{base}{probe}")).call().is_ok() {
            set_active(port, &base);
            return Ok(base);
        }
    }
    Err("unreachable".into())
}

/* ---------- Everything else: music favorites, playlists, watch progress, settings ---------- */

/// Settings that belong to the person, not to one device. Folders, window and device choices
/// (rootPath, volume, closeToTray, Discord, the server address…) stay on each device.
pub const SHARED_SETTINGS: [&str; 24] = [
    "theme", "city", "lat", "lon", "tmdbKey", "tmdbLang", "subLang", "subSize", "subBg", "autoNext", "crossfade", "eq",
    "musicSort", "artistAliases", "courseStyle", "studyGoal", "studyLog", "pomo", "flash", "flashNewPerDay", "eduNotes",
    "flashNewSeen", "recapSeen", "lang",
];
pub const STATE_COLLECTIONS: [&str; 4] = ["music_fav", "music_playlist", "progress", "settings"];

/// FNV-1a: a short id that stays the same on every device and in every version.
fn fnv(s: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

/// A file inside the library folder is kept relative to it, so another computer with the same
/// library (in another folder, or on Windows) finds the same song or video.
pub fn rel_path(root: &str, p: &str) -> String {
    let p = p.replace('\\', "/");
    let r = root.replace('\\', "/");
    let r = r.trim_end_matches('/');
    if r.is_empty() {
        return p;
    }
    match p.strip_prefix(r).and_then(|s| s.strip_prefix('/')) {
        Some(s) => s.to_string(),
        None => p,
    }
}

pub fn abs_path(root: &str, k: &str) -> String {
    let outside = k.starts_with('/') || k.contains("://") || (k.len() > 2 && k.as_bytes()[1] == b':');
    if outside || root.is_empty() {
        return k.to_string();
    }
    let sep = if root.contains('\\') { "\\" } else { "/" };
    format!("{}{sep}{}", root.trim_end_matches(['/', '\\']), if sep == "\\" { k.replace('/', "\\") } else { k.to_string() })
}

/// The data of a doc without its stamp, for telling whether it changed.
fn sig(d: &Value) -> String {
    let mut d = d.clone();
    if let Some(o) = d.as_object_mut() {
        o.remove("at");
    }
    fnv(&d.to_string())
}

/// The app's state as documents: collection → id → data.
pub fn state_docs(st: &Value, root: &str) -> BTreeMap<&'static str, serde_json::Map<String, Value>> {
    let mut out: BTreeMap<&'static str, serde_json::Map<String, Value>> = BTreeMap::new();
    let favs = out.entry("music_fav").or_default();
    for p in st["settings"]["favorites"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        let k = rel_path(root, p);
        favs.insert(fnv(&k), json!({ "key": k }));
    }
    let pls = out.entry("music_playlist").or_default();
    for pl in st["playlists"].as_array().into_iter().flatten() {
        let Some(id) = pl["id"].as_str() else { continue };
        let mut d = pl.clone();
        d["tracks"] = Value::Array(pl["tracks"].as_array().into_iter().flatten().filter_map(Value::as_str).map(|t| json!(rel_path(root, t))).collect());
        pls.insert(fnv(id), d);
    }
    let prog = out.entry("progress").or_default();
    for (p, info) in st["progress"].as_object().into_iter().flatten() {
        if !info.is_object() {
            continue;
        }
        let k = rel_path(root, p);
        let mut d = info.clone();
        d["key"] = json!(k);
        prog.insert(fnv(&k), d);
    }
    let set = out.entry("settings").or_default();
    for k in SHARED_SETTINGS {
        let v = &st["settings"][k];
        if !v.is_null() {
            set.insert(k.to_string(), json!({ "v": v }));
        }
    }
    out
}

/// Local docs with stamps. `shadow` remembers each doc's signature and stamp from the last sync:
/// a changed doc gets a new stamp, a doc that is gone becomes a removal. Docs seen for the first
/// time get stamp 0 (progress keeps its own), so a new device never overwrites the server.
pub fn stamped(coll: &str, now_docs: &serde_json::Map<String, Value>, shadow: &Value, now: u64) -> serde_json::Map<String, Value> {
    let mut local = serde_json::Map::new();
    for (id, d) in now_docs {
        let s = sig(d);
        let prev = &shadow[id];
        let own = d["at"].as_u64();
        let at = if prev["s"].as_str() == Some(s.as_str()) && prev["deleted"] != true {
            prev["at"].as_u64().unwrap_or(0)
        } else if let Some(a) = own {
            a
        } else if prev.is_object() {
            now
        } else {
            0
        };
        local.insert(id.clone(), json!({ "data": d, "at": at, "deleted": false }));
    }
    for (id, prev) in shadow.as_object().into_iter().flatten() {
        if now_docs.contains_key(id) {
            continue;
        }
        // A setting that is gone is only unset here; it is never removed everywhere.
        if coll == "settings" {
            continue;
        }
        let at = if prev["deleted"] == true { prev["at"].as_u64().unwrap_or(now) } else { now };
        local.insert(id.clone(), json!({ "data": null, "at": at, "deleted": true }));
    }
    local
}

pub fn shadow_of(local: &serde_json::Map<String, Value>) -> Value {
    Value::Object(
        local
            .iter()
            .map(|(id, l)| {
                let s = if l["data"].is_object() { json!(sig(&l["data"])) } else { Value::Null };
                (id.clone(), json!({ "s": s, "at": l["at"], "deleted": l["deleted"] }))
            })
            .collect(),
    )
}

fn alive_docs(local: &serde_json::Map<String, Value>) -> Vec<(String, u64, Value)> {
    let mut v: Vec<(String, u64, Value)> = local
        .iter()
        .filter(|(_, l)| l["deleted"] != true && l["data"].is_object())
        .map(|(id, l)| (id.clone(), l["at"].as_u64().unwrap_or(0), l["data"].clone()))
        .collect();
    v.sort_by_key(|x| x.1);
    v
}

/// Writes synced docs back into the app's state (`v` is the whole store).
pub fn apply_state(v: &mut Value, coll: &str, local: &serde_json::Map<String, Value>, root: &str) {
    let alive = alive_docs(local);
    match coll {
        "music_fav" => {
            let keep: Vec<String> = alive.iter().filter_map(|(_, _, d)| d["key"].as_str().map(String::from)).collect();
            let mut list: Vec<Value> = v["settings"]["favorites"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter(|p| p.as_str().is_some_and(|p| { let k = rel_path(root, p); keep.contains(&k) || !local.contains_key(&fnv(&k)) }))
                .collect();
            for k in keep {
                let p = abs_path(root, &k);
                if !list.iter().any(|x| x.as_str().is_some_and(|x| rel_path(root, x) == k)) {
                    list.push(json!(p));
                }
            }
            v["settings"]["favorites"] = Value::Array(list);
        }
        "music_playlist" => {
            let old = v["playlists"].as_array().cloned().unwrap_or_default();
            let mut list: Vec<Value> = Vec::new();
            let to_pl = |d: &Value| {
                let mut p = d.clone();
                if let Some(o) = p.as_object_mut() {
                    o.remove("at");
                }
                p["tracks"] = Value::Array(d["tracks"].as_array().into_iter().flatten().filter_map(Value::as_str).map(|t| json!(abs_path(root, t))).collect());
                p
            };
            for o in &old {
                let id = fnv(o["id"].as_str().unwrap_or(""));
                if let Some((_, _, d)) = alive.iter().find(|(i, _, _)| *i == id) {
                    list.push(to_pl(d));
                } else if !local.contains_key(&id) {
                    list.push(o.clone()); // made here while this sync ran
                }
            }
            for (id, _, d) in &alive {
                if !old.iter().any(|o| fnv(o["id"].as_str().unwrap_or("")) == *id) {
                    list.push(to_pl(d));
                }
            }
            v["playlists"] = Value::Array(list);
        }
        "progress" => {
            let mut map = serde_json::Map::new();
            for (_, at, d) in &alive {
                let Some(k) = d["key"].as_str() else { continue };
                let mut info = d.clone();
                if let Some(o) = info.as_object_mut() {
                    o.remove("key");
                }
                info["at"] = json!(at);
                map.insert(abs_path(root, k), info);
            }
            // Progress this device keeps for files outside the synced set stays.
            for (k, info) in v["progress"].as_object().cloned().unwrap_or_default() {
                let id = fnv(&rel_path(root, &k));
                if !local.contains_key(&id) {
                    map.insert(k, info);
                }
            }
            v["progress"] = Value::Object(map);
        }
        "settings" => {
            for (id, _, d) in &alive {
                if SHARED_SETTINGS.contains(&id.as_str()) {
                    v["settings"][id.as_str()] = d["v"].clone();
                }
            }
        }
        _ => {}
    }
}

/// `items` for the state collections: a doc this device has never synced (stamp 0) takes the
/// server's copy when there is one, so a new device joins the others instead of overwriting them.
pub fn state_items(srv: &dyn Server, m: &mut Mirror, coll: &str, local: &mut serde_json::Map<String, Value>) -> Res<Counts> {
    let mut took = 0;
    for (id, l) in local.iter_mut() {
        if l["at"].as_u64() != Some(0) || l["deleted"] == true {
            continue;
        }
        if let Some(d) = m.alive(coll, id) {
            let at = stamp(d);
            let mut theirs = d.data.clone();
            if let Some(o) = theirs.as_object_mut() {
                o.remove("at");
            }
            if sig(&theirs) != sig(&l["data"]) {
                took += 1;
            }
            *l = json!({ "data": theirs, "at": at, "deleted": false });
        }
    }
    let mut c = items(srv, m, coll, local)?;
    c.got += took;
    Ok(c)
}

fn sync_state(app: &AppHandle, srv: &dyn Server, m: &mut Mirror, out: &mut Value) {
    let core = app.state::<Core>();
    let Ok(st) = core.store.public_state() else { return };
    let root = st["settings"]["rootPath"].as_str().unwrap_or("").to_string();
    let docs = state_docs(&st, &root);
    let now = now_ms();
    let mut changed = false;
    let mut shadows = serde_json::Map::new();
    let mut results: Vec<(&str, serde_json::Map<String, Value>, usize)> = Vec::new();
    for coll in STATE_COLLECTIONS {
        let empty = serde_json::Map::new();
        let mut local = stamped(coll, docs.get(coll).unwrap_or(&empty), &st["dotosShadow"][coll], now);
        match state_items(srv, m, coll, &mut local) {
            Ok(c) => {
                out[coll] = json!({ "in": c.got, "out": c.sent });
                shadows.insert(coll.to_string(), shadow_of(&local));
                changed |= c.got > 0;
                results.push((coll, local, c.got));
            }
            Err(e) => out["errors"][coll] = json!(e),
        }
    }
    let res = core.store.update(|v| {
        for (coll, local, got) in &results {
            if *got > 0 {
                apply_state(v, coll, local, &root);
            }
        }
        if !v["dotosShadow"].is_object() {
            v["dotosShadow"] = json!({});
        }
        for (k, s) in &shadows {
            v["dotosShadow"][k.as_str()] = s.clone();
        }
        json!({ "settings": v["settings"], "playlists": v["playlists"], "progress": v["progress"] })
    });
    if let (true, Ok(state)) = (changed, res) {
        let _ = app.emit("dotos-state", state);
    }
}

fn run(app: &AppHandle) -> Res<Value> {
    let url = reachable(app, API_PORT, "/api").map_err(|_| "Cannot reach DotOS Server (Tailscale or home Wi-Fi).".to_string())?;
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
    let _ = save_mirror(&file, &m);
    // Map pins, Wiki bookmarks and history
    for coll in ITEM_COLLECTIONS {
        let mut local = local_items(app, coll);
        match items(&srv, &mut m, coll, &mut local) {
            Ok(c) => {
                if c.got > 0 {
                    save_items(app, coll, local)?;
                    let _ = app.emit("dotos-items", json!({ "coll": coll }));
                }
                out[coll] = json!({ "in": c.got, "out": c.sent });
            }
            Err(e) => out["errors"][coll] = json!(e),
        }
    }
    let _ = save_mirror(&file, &m);
    // Music favorites and playlists, where each video was left, shared settings
    sync_state(app, &srv, &mut m, &mut out);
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
    Ok(json!({ "on": on, "url": url, "default": DEFAULT_URL, "tailscale": DEFAULT_TAILSCALE, "running": RUNNING.load(Ordering::SeqCst), "last": last }))
}

/// "Sync now" in Settings: also checks a new address before it is saved.
#[tauri::command]
pub async fn dotos_sync_now(app: AppHandle) -> Res<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(mut a) = ACTIVE.lock() {
            a.clear(); // the address may have just changed in Settings
        }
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

    #[test]
    fn pins_newest_change_wins() {
        let srv = Fake::default();
        let (mut ma, mut mb) = (Mirror::default(), Mirror::default());
        let mut a = serde_json::Map::new();
        a.insert("p1".into(), json!({ "data": { "name": "Uludağ", "lat": 40.1, "lon": 29.2 }, "at": 100, "deleted": false }));
        pull(&srv, &mut ma).unwrap();
        assert_eq!(items(&srv, &mut ma, "places", &mut a).unwrap().sent, 1);
        let mut b = serde_json::Map::new();
        pull(&srv, &mut mb).unwrap();
        assert_eq!(items(&srv, &mut mb, "places", &mut b).unwrap().got, 1);
        assert_eq!(b["p1"]["data"]["name"], "Uludağ");
        // b renames it later, a deletes it earlier: the rename wins
        b.insert("p1".into(), json!({ "data": { "name": "Zirve", "lat": 40.1, "lon": 29.2 }, "at": 300, "deleted": false }));
        a.insert("p1".into(), json!({ "data": null, "at": 200, "deleted": true }));
        pull(&srv, &mut mb).unwrap();
        items(&srv, &mut mb, "places", &mut b).unwrap();
        pull(&srv, &mut ma).unwrap();
        items(&srv, &mut ma, "places", &mut a).unwrap();
        assert_eq!(a["p1"]["data"]["name"], "Zirve");
        assert_eq!(a["p1"]["deleted"], false);
        // nothing more to send
        pull(&srv, &mut ma).unwrap();
        assert_eq!(items(&srv, &mut ma, "places", &mut a).unwrap().sent, 0);
    }

    /// One device's sync of the state collections, like `sync_state` but on a plain Value.
    fn state_round(srv: &Fake, m: &mut Mirror, v: &mut Value, _at: u64) {
        let now = now_ms();
        pull(srv, m).unwrap();
        let root = v["settings"]["rootPath"].as_str().unwrap().to_string();
        let docs = state_docs(v, &root);
        for coll in STATE_COLLECTIONS {
            let empty = serde_json::Map::new();
            let mut local = stamped(coll, docs.get(coll).unwrap_or(&empty), &v["dotosShadow"][coll], now);
            let c = state_items(srv, m, coll, &mut local).unwrap();
            if c.got > 0 {
                apply_state(v, coll, &local, &root);
            }
            if !v["dotosShadow"].is_object() {
                v["dotosShadow"] = json!({});
            }
            v["dotosShadow"][coll] = shadow_of(&local);
        }
    }

    #[test]
    fn paths_inside_the_library() {
        assert_eq!(rel_path("/home/u/Music", "/home/u/Music/a/b.mp3"), "a/b.mp3");
        assert_eq!(rel_path("C:\\Users\\u\\Music", "C:\\Users\\u\\Music\\a\\b.mp3"), "a/b.mp3");
        assert_eq!(rel_path("/home/u/Music", "/mnt/x.mp3"), "/mnt/x.mp3");
        assert_eq!(abs_path("/home/u/Music", "a/b.mp3"), "/home/u/Music/a/b.mp3");
        assert_eq!(abs_path("C:\\Users\\u\\Music", "a/b.mp3"), "C:\\Users\\u\\Music\\a\\b.mp3");
        assert_eq!(abs_path("/home/u/Music", "/mnt/x.mp3"), "/mnt/x.mp3");
    }

    #[test]
    fn favorites_playlists_progress_settings_between_two_computers() {
        let srv = Fake::default();
        let (mut ma, mut mb) = (Mirror::default(), Mirror::default());
        let mut a = json!({
            "settings": { "rootPath": "/home/u/DotBase", "theme": "dark", "volume": 0.3,
                "favorites": ["/home/u/DotBase/Music/joji/glimpse.mp3"] },
            "playlists": [{ "id": "pl1", "name": "Gece", "tracks": ["/home/u/DotBase/Music/joji/glimpse.mp3"] }],
            "progress": { "/home/u/DotBase/TV/film.mkv": { "t": 600.0, "d": 5400.0, "at": 1000 } }
        });
        let mut b = json!({
            "settings": { "rootPath": "C:\\Users\\u\\DotBase", "theme": "light", "volume": 0.9, "favorites": [] },
            "playlists": [], "progress": {}
        });
        state_round(&srv, &mut ma, &mut a, 2000);
        state_round(&srv, &mut mb, &mut b, 2000);
        // b got a's favorite, playlist and progress, in its own folder
        assert_eq!(b["settings"]["favorites"], json!(["C:\\Users\\u\\DotBase\\Music\\joji\\glimpse.mp3"]));
        assert_eq!(b["playlists"][0]["name"], "Gece");
        assert_eq!(b["playlists"][0]["tracks"][0], "C:\\Users\\u\\DotBase\\Music\\joji\\glimpse.mp3");
        assert_eq!(b["progress"]["C:\\Users\\u\\DotBase\\TV\\film.mkv"]["t"], 600.0);
        // the first device's theme was there first; a device's volume never moves
        assert_eq!(b["settings"]["theme"], "dark");
        assert_eq!(b["settings"]["volume"], 0.9);

        // b removes the favorite and renames the playlist; a goes on watching
        b["settings"]["favorites"] = json!([]);
        b["playlists"][0]["name"] = json!("Gece 2");
        a["progress"]["/home/u/DotBase/TV/film.mkv"] = json!({ "t": 1200.0, "d": 5400.0, "at": 3000 });
        a["settings"]["theme"] = json!("light");
        state_round(&srv, &mut mb, &mut b, 3500);
        state_round(&srv, &mut ma, &mut a, 4000);
        state_round(&srv, &mut mb, &mut b, 4500);
        assert_eq!(a["settings"]["favorites"], json!([]));
        assert_eq!(a["playlists"][0]["name"], "Gece 2");
        assert_eq!(a["playlists"][0]["tracks"][0], "/home/u/DotBase/Music/joji/glimpse.mp3");
        assert_eq!(b["progress"]["C:\\Users\\u\\DotBase\\TV\\film.mkv"]["t"], 1200.0);
        assert_eq!(b["settings"]["theme"], "light");

        // nothing more to send either way
        let before = *srv.seq.borrow();
        state_round(&srv, &mut ma, &mut a, 5000);
        state_round(&srv, &mut mb, &mut b, 5000);
        assert_eq!(*srv.seq.borrow(), before);
    }

    #[test]
    fn ports() {
        assert_eq!(with_port("http://192.168.1.62:8080", 8081), "http://192.168.1.62:8081");
        assert_eq!(with_port("http://100.103.159.88:8080", 8080), "http://100.103.159.88:8080");
    }
}
