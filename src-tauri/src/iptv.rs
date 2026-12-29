//! DotBase IPTV: M3U / M3U8 channel lists (from a link, a file or an Xtream login),
//! kept in `<app data>/iptv/`: `state.json` (lists, favorites, recently watched)
//! and `lists/<id>.m3u` (the downloaded list, so it opens without waiting).

use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::util::Res;

/// Many IPTV servers only answer media players.
const USER_AGENT: &str = "VLC/3.0.21 LibVLC/3.0.21";
const MAX_LIST: u64 = 80 * 1024 * 1024;

pub struct Iptv {
    dir: PathBuf,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Playlist {
    id: String,
    name: String,
    /// Empty for lists imported from a file.
    #[serde(default)]
    url: String,
    added_at: u64,
    updated_at: u64,
}

impl Iptv {
    pub fn new(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(dir.join("lists"));
        Iptv { dir }
    }
    fn list_file(&self, id: &str) -> Res<PathBuf> {
        if id.is_empty() || id.len() > 40 || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Err("Invalid list".into());
        }
        Ok(self.dir.join("lists").join(format!("{id}.m3u")))
    }
    fn read_state(&self) -> Value {
        fs::read(self.dir.join("state.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_else(|| serde_json::json!({ "playlists": [], "favorites": [], "recent": [] }))
    }
    fn write_state(&self, v: &Value) -> Res<()> {
        let tmp = self.dir.join("state.json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(v).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        fs::rename(&tmp, self.dir.join("state.json")).map_err(|e| e.to_string())
    }
    fn playlists(&self) -> Vec<Playlist> {
        serde_json::from_value(self.read_state()["playlists"].clone()).unwrap_or_default()
    }
    /// Every channel list as (name, M3U text), for DotBase on the iPhone.
    pub fn export_lists(&self) -> Vec<(String, String)> {
        self.playlists()
            .into_iter()
            .filter_map(|p| {
                let text = fs::read_to_string(self.list_file(&p.id).ok()?).ok()?;
                Some((p.name, text))
            })
            .collect()
    }
    fn set_playlists(&self, lists: &[Playlist]) -> Res<()> {
        let mut st = self.read_state();
        st["playlists"] = serde_json::to_value(lists).map_err(|e| e.to_string())?;
        self.write_state(&st)
    }
}

/* ---------- Profile sync ----------
 * The computer and the iPhone signed in to the same profile keep the same channel lists
 * (matched by name) and the same "My streams" (matched by link). A list or stream removed on
 * one side is removed on the other too: `removed` / `streamsRemoved` in state.json remember it. */
impl Iptv {
    fn note_removed(&self, key: &str, field: &str, value: &str) {
        let mut st = self.read_state();
        let mut list: Vec<Value> = st[key].as_array().cloned().unwrap_or_default();
        list.retain(|r| r[field].as_str() != Some(value));
        list.push(serde_json::json!({ field: value, "at": now() }));
        if list.len() > 2000 {
            list.drain(..list.len() - 2000);
        }
        st[key] = Value::Array(list);
        let _ = self.write_state(&st);
    }

    /// The names of the lists, the streams in My streams, and what was removed here.
    pub fn sync_info(&self) -> Value {
        let st = self.read_state();
        let lists: Vec<Value> = self
            .playlists()
            .into_iter()
            .filter(|p| p.id != STREAMS)
            .map(|p| serde_json::json!({ "name": p.name, "url": p.url, "added": p.added_at }))
            .collect();
        serde_json::json!({
            "lists": lists,
            "streams": self.streams(),
            "removed": st["removed"].as_array().cloned().unwrap_or_default(),
            "streamsRemoved": st["streamsRemoved"].as_array().cloned().unwrap_or_default(),
        })
    }

    /// My streams as [{ name, url }].
    fn streams(&self) -> Vec<Value> {
        let text = self.list_file(STREAMS).ok().and_then(|f| fs::read_to_string(f).ok()).unwrap_or_default();
        let lines: Vec<&str> = text.lines().collect();
        let mut out = Vec::new();
        for (i, l) in lines.iter().enumerate() {
            if let (true, Some(url)) = (l.starts_with("#EXTINF"), lines.get(i + 1).map(|u| u.trim())) {
                if !url.is_empty() && !url.starts_with('#') {
                    let name = l.rsplit_once(',').map(|(_, n)| n.trim()).unwrap_or(url);
                    out.push(serde_json::json!({ "name": name, "url": url }));
                }
            }
        }
        out
    }

    /// Takes in the other device's `sync_info()`: its removals apply here, its streams are
    /// added here. Returns the names of its lists that this side should copy.
    pub fn sync_apply(&self, other: &Value) -> Res<Vec<String>> {
        let merge = |st: &mut Value, key: &str, field: &str| {
            let mut mine: Vec<Value> = st[key].as_array().cloned().unwrap_or_default();
            for r in other[key].as_array().into_iter().flatten() {
                let (Some(v), Some(at)) = (r[field].as_str(), r["at"].as_u64()) else { continue };
                match mine.iter_mut().find(|m| m[field].as_str() == Some(v)) {
                    Some(m) => {
                        if m["at"].as_u64().unwrap_or(0) < at {
                            m["at"] = at.into();
                        }
                    }
                    None => mine.push(serde_json::json!({ field: v, "at": at })),
                }
            }
            st[key] = Value::Array(mine);
        };
        let mut st = self.read_state();
        merge(&mut st, "removed", "name");
        merge(&mut st, "streamsRemoved", "url");
        self.write_state(&st)?;
        let gone_at = |key: &str, field: &str, v: &str| -> Option<u64> {
            st[key].as_array()?.iter().filter(|r| r[field].as_str() == Some(v)).filter_map(|r| r["at"].as_u64()).max()
        };

        // Lists removed on the other side after they were added here.
        let mut lists = self.playlists();
        let before = lists.len();
        let mut dropped = Vec::new();
        lists.retain(|p| {
            let keep = p.id == STREAMS || gone_at("removed", "name", &p.name.to_lowercase()).map_or(true, |at| at < p.added_at);
            if !keep {
                dropped.push(p.id.clone());
            }
            keep
        });
        if lists.len() != before {
            self.set_playlists(&lists)?;
            for id in dropped {
                if let Ok(f) = self.list_file(&id) {
                    let _ = fs::remove_file(f);
                }
            }
        }

        // My streams: drop the removed ones, add the other side's new ones.
        let mine = self.streams();
        let removed_here: Vec<&Value> = mine.iter().filter(|s| gone_at("streamsRemoved", "url", s["url"].as_str().unwrap_or("")).is_some()).collect();
        for s in removed_here {
            let _ = self.drop_stream(s["url"].as_str().unwrap_or(""));
        }
        for s in other["streams"].as_array().into_iter().flatten() {
            let (Some(name), Some(url)) = (s["name"].as_str(), s["url"].as_str()) else { continue };
            if gone_at("streamsRemoved", "url", url).is_some() || mine.iter().any(|m| m["url"].as_str() == Some(url)) {
                continue;
            }
            if url.starts_with("http") || url.starts_with("rtmp") || url.starts_with("rtsp") {
                let _ = add_stream(self, name, url);
            }
        }

        let have: Vec<String> = self.playlists().iter().map(|p| p.name.to_lowercase()).collect();
        Ok(other["lists"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|l| Some((l["name"].as_str()?, l["added"].as_u64().unwrap_or(0))))
            .filter(|(n, added)| !have.contains(&n.to_lowercase()) && gone_at("removed", "name", &n.to_lowercase()).map_or(true, |at| at < *added))
            .map(|(n, _)| n.to_string())
            .collect())
    }

    fn drop_stream(&self, url: &str) -> Res<()> {
        let file = self.list_file(STREAMS)?;
        let text = fs::read_to_string(&file).map_err(|e| e.to_string())?;
        let lines: Vec<&str> = text.lines().collect();
        let mut out = Vec::new();
        let mut i = 0;
        while i < lines.len() {
            if lines[i].starts_with("#EXTINF") && lines.get(i + 1).map(|l| l.trim()) == Some(url) {
                i += 2;
                continue;
            }
            out.push(lines[i]);
            i += 1;
        }
        fs::write(&file, out.join("\n") + "\n").map_err(|e| e.to_string())
    }

    /// One list by name, for the other device: (name, link, M3U text).
    pub fn export_named(&self, name: &str) -> Option<(String, String, String)> {
        let p = self.playlists().into_iter().find(|p| p.id != STREAMS && p.name.eq_ignore_ascii_case(name))?;
        let text = fs::read_to_string(self.list_file(&p.id).ok()?).ok()?;
        Some((p.name, p.url, text))
    }

    /// A list copied from the other device (skipped when a list of that name is here).
    pub fn import_named(&self, name: &str, url: &str, m3u: &str) -> Res<bool> {
        let name = name.trim();
        if name.is_empty() || !looks_like_m3u(m3u) || self.playlists().iter().any(|p| p.name.eq_ignore_ascii_case(name)) {
            return Ok(false);
        }
        let p = Playlist { id: new_id(), name: name.into(), url: url.trim().into(), added_at: now(), updated_at: now() };
        fs::write(self.list_file(&p.id)?, m3u).map_err(|e| e.to_string())?;
        let mut lists = self.playlists();
        lists.push(p);
        self.set_playlists(&lists)?;
        Ok(true)
    }
}

fn now() -> u64 {
    crate::util::now_ms() as u64 / 1000
}

fn new_id() -> String {
    format!("{:x}", crate::util::now_ms())
}

/// Id of the list that collects single streams added by link.
const STREAMS: &str = "streams";

/// A single HLS stream (a master or media playlist) rather than a list of channels.
fn is_hls_stream(text: &str) -> bool {
    !text.contains("#EXTINF:-1") && !text.contains("tvg-") && (text.contains("#EXT-X-STREAM-INF") || text.contains("#EXT-X-TARGETDURATION"))
}

/// A single MPEG-DASH stream (.mpd).
fn is_dash_stream(text: &str) -> bool {
    text.trim_start_matches('\u{feff}').trim_start().starts_with("<?xml") && text.contains("<MPD") || text.trim_start().starts_with("<MPD")
}

/// A readable channel name from a stream address, e.g. ".../tvs/arb24/stream/index.m3u8" -> "arb24".
fn name_from_url(url: &str) -> String {
    let path = url.split("://").nth(1).unwrap_or(url);
    let mut parts: Vec<&str> = path.split(['?', '#']).next().unwrap_or("").split('/').collect();
    let host = parts.remove(0).to_string();
    let generic = ["index.m3u8", "playlist.m3u8", "master.m3u8", "stream.m3u8", "chunklist.m3u8", "live", "stream", "hls", "index", "playlist", "tvs", ""];
    parts
        .iter()
        .rev()
        .map(|p| p.trim_end_matches(".m3u8").trim_end_matches(".mpd"))
        .find(|p| !generic.contains(p) && !generic.contains(&format!("{p}.m3u8").as_str()))
        .map(|p| p.to_string())
        .unwrap_or(host)
}

fn looks_like_m3u(text: &str) -> bool {
    let head = text.trim_start_matches('\u{feff}').trim_start();
    head.starts_with("#EXTM3U") || text.contains("#EXTINF")
}

fn download(url: &str) -> Res<String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Only http and https links can be added".into());
    }
    let resp = ureq::get(url)
        .set("User-Agent", USER_AGENT)
        .timeout(Duration::from_secs(60))
        .call()
        // ureq errors include the URL, which can hold the user's IPTV password.
        .map_err(|e| match e {
            ureq::Error::Status(code, _) => format!("The server answered HTTP {code}"),
            ureq::Error::Transport(_) => "Could not reach the server".to_string(),
        })?;
    let mut bytes = Vec::new();
    resp.into_reader().take(MAX_LIST).read_to_end(&mut bytes).map_err(|_| "The download was cut off".to_string())?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    if !looks_like_m3u(&text) && !is_dash_stream(&text) {
        return Err("This link is not an M3U channel list".into());
    }
    Ok(text)
}

/// Lists, favorites and recently watched channels.
#[tauri::command]
pub fn iptv_state(iptv: State<Iptv>) -> Value {
    iptv.read_state()
}

/// Saves favorites, recently watched and channel names the user chose (the UI owns
/// their shape); lists are kept as they are.
#[tauri::command]
pub fn iptv_save(iptv: State<Iptv>, favorites: Value, recent: Value, names: Option<Value>) -> Res<()> {
    let mut st = iptv.read_state();
    st["favorites"] = favorites;
    st["recent"] = recent;
    if let Some(n) = names {
        st["names"] = n;
    }
    iptv.write_state(&st)
}

#[tauri::command]
pub async fn iptv_add(iptv: State<'_, Iptv>, name: String, url: String) -> Res<Playlist> {
    let url = url.trim().to_string();
    let u = url.clone();
    let text = tauri::async_runtime::spawn_blocking(move || download(&u)).await.map_err(|e| e.to_string())??;
    if is_hls_stream(&text) || is_dash_stream(&text) {
        return add_stream(&iptv, &name, &url);
    }
    let p = Playlist {
        id: new_id(),
        name: if name.trim().is_empty() { "My channels".into() } else { name.trim().into() },
        url,
        added_at: now(),
        updated_at: now(),
    };
    fs::write(iptv.list_file(&p.id)?, text).map_err(|e| e.to_string())?;
    let mut lists = iptv.playlists();
    lists.push(p.clone());
    iptv.set_playlists(&lists)?;
    Ok(p)
}

/// Adds one stream link as a channel of the "My streams" list.
fn add_stream(iptv: &Iptv, name: &str, url: &str) -> Res<Playlist> {
    let file = iptv.list_file(STREAMS)?;
    let mut text = fs::read_to_string(&file).unwrap_or_else(|_| "#EXTM3U\n".into());
    if text.lines().any(|l| l.trim() == url) {
        return Err("This stream is already in My streams".into());
    }
    let title = if name.trim().is_empty() { name_from_url(url) } else { name.trim().replace(['\n', '\r'], " ") };
    if !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(&format!("#EXTINF:-1 group-title=\"My streams\",{title}\n{url}\n"));
    fs::write(&file, text).map_err(|e| e.to_string())?;
    let mut lists = iptv.playlists();
    let p = match lists.iter_mut().find(|p| p.id == STREAMS) {
        Some(p) => {
            p.updated_at = now();
            p.clone()
        }
        None => {
            let p = Playlist { id: STREAMS.into(), name: "My streams".into(), url: String::new(), added_at: now(), updated_at: now() };
            lists.push(p.clone());
            p
        }
    };
    iptv.set_playlists(&lists)?;
    Ok(p)
}

/// Removes one channel from "My streams".
#[tauri::command]
pub fn iptv_remove_stream(iptv: State<Iptv>, url: String) -> Res<()> {
    let file = iptv.list_file(STREAMS)?;
    let text = fs::read_to_string(&file).map_err(|e| e.to_string())?;
    let lines: Vec<&str> = text.lines().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        if lines[i].starts_with("#EXTINF") && lines.get(i + 1).map(|l| l.trim()) == Some(url.as_str()) {
            i += 2;
            continue;
        }
        out.push(lines[i]);
        i += 1;
    }
    fs::write(&file, out.join("\n") + "\n").map_err(|e| e.to_string())?;
    iptv.note_removed("streamsRemoved", "url", url.trim());
    Ok(())
}

#[tauri::command]
pub fn iptv_import(iptv: State<Iptv>, name: String, content: String) -> Res<Playlist> {
    if is_hls_stream(&content) || is_dash_stream(&content) {
        return Err("This file is a single stream, not a channel list, and only works from where it was downloaded. Paste the stream's link under Link instead (prefer the .m3u8 one).".into());
    }
    if !looks_like_m3u(&content) {
        return Err("This file is not an M3U channel list".into());
    }
    let p = Playlist { id: new_id(), name: name.trim().trim_end_matches(".m3u8").trim_end_matches(".m3u").into(), url: String::new(), added_at: now(), updated_at: now() };
    fs::write(iptv.list_file(&p.id)?, content).map_err(|e| e.to_string())?;
    let mut lists = iptv.playlists();
    lists.push(p.clone());
    iptv.set_playlists(&lists)?;
    Ok(p)
}

/// Downloads a list again from its link.
#[tauri::command]
pub async fn iptv_refresh(iptv: State<'_, Iptv>, id: String) -> Res<Playlist> {
    let mut lists = iptv.playlists();
    let i = lists.iter().position(|p| p.id == id).ok_or("List not found")?;
    if lists[i].url.is_empty() {
        return Err("This list came from a file; import the file again to update it".into());
    }
    let u = lists[i].url.clone();
    let text = tauri::async_runtime::spawn_blocking(move || download(&u)).await.map_err(|e| e.to_string())??;
    fs::write(iptv.list_file(&id)?, text).map_err(|e| e.to_string())?;
    lists[i].updated_at = now();
    iptv.set_playlists(&lists)?;
    Ok(lists[i].clone())
}

#[tauri::command]
pub fn iptv_rename(iptv: State<Iptv>, id: String, name: String) -> Res<()> {
    let mut lists = iptv.playlists();
    let p = lists.iter_mut().find(|p| p.id == id).ok_or("List not found")?;
    if !name.trim().is_empty() {
        p.name = name.trim().into();
    }
    iptv.set_playlists(&lists)
}

#[tauri::command]
pub fn iptv_remove(iptv: State<Iptv>, id: String) -> Res<()> {
    let file = iptv.list_file(&id)?;
    let mut lists = iptv.playlists();
    if let Some(p) = lists.iter().find(|p| p.id == id) {
        iptv.note_removed("removed", "name", &p.name.to_lowercase());
    }
    lists.retain(|p| p.id != id);
    iptv.set_playlists(&lists)?;
    let _ = fs::remove_file(file);
    Ok(())
}

/// The raw text of a downloaded list; the UI parses it.
#[tauri::command]
pub async fn iptv_list_text(iptv: State<'_, Iptv>, id: String) -> Res<String> {
    let file = iptv.list_file(&id)?;
    tauri::async_runtime::spawn_blocking(move || fs::read(file).map(|b| String::from_utf8_lossy(&b).into_owned()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "The list file is missing; refresh the list".into())
}

/// Plays a stream in an installed media player, for streams the built-in player cannot open.
#[tauri::command]
pub fn iptv_external(url: String, title: Option<String>) -> Res<String> {
    if !url.contains("://") || url.starts_with("file:") || url.starts_with("javascript:") {
        return Err("Invalid stream address".into());
    }
    let title = title.unwrap_or_default();
    let tries: [(&str, Vec<String>); 4] = [
        ("mpv", vec![format!("--force-media-title={title}"), format!("--user-agent={USER_AGENT}"), url.clone()]),
        ("vlc", vec![format!("--meta-title={title}"), format!("--http-user-agent={USER_AGENT}"), url.clone()]),
        ("celluloid", vec![url.clone()]),
        ("totem", vec![url.clone()]),
    ];
    for (program, args) in tries {
        if crate::util::cmd(program).args(&args).spawn().is_ok() {
            return Ok(program.into());
        }
    }
    Err("No media player found. Install one: sudo apt install mpv".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_m3u() {
        assert!(looks_like_m3u("\u{feff}#EXTM3U\n#EXTINF:-1,A\nhttp://x"));
        assert!(looks_like_m3u("#EXTINF:-1 tvg-id=\"a\",A\nhttp://x"));
        assert!(!looks_like_m3u("<html>login</html>"));
    }

    #[test]
    fn single_streams_are_told_apart() {
        let hls = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=7810000\nstream.m3u8";
        assert!(looks_like_m3u(hls) || hls.starts_with("#EXTM3U"));
        assert!(is_hls_stream(hls));
        assert!(!is_hls_stream("#EXTM3U\n#EXTINF:-1 tvg-id=\"a\",A\nhttp://x/a.m3u8"));
        assert_eq!(name_from_url("https://operativmm.az/tvs/arb24/stream/index.m3u8"), "arb24");
        assert_eq!(name_from_url("https://cdn.example.com/index.m3u8"), "cdn.example.com");
        assert!(is_dash_stream("<?xml version=\"1.0\"?>\n<MPD xmlns=\"urn:mpeg:dash:schema:mpd:2011\">"));
        assert!(!is_dash_stream("#EXTM3U"));
        assert_eq!(name_from_url("https://cdn4.skygo.mn/live/disk1/C1/DASH-FTA/C1.mpd"), "C1");
    }

    #[test]
    #[ignore = "needs network"]
    fn downloads_a_public_list() {
        let t = download("https://iptv-org.github.io/iptv/countries/tr.m3u").unwrap();
        assert!(t.contains("#EXTINF"));
        let s = download("https://operativmm.az/tvs/arb24/stream/index.m3u8").unwrap();
        assert!(is_hls_stream(&s));
    }
}
