//! DotBase on the iPhone talks to DotBase on the computer (same Wi-Fi), through the
//! computer's "Phone access" server (lan.rs): sign in with the computer's account,
//! list its films, lessons and photos, play them straight away or copy them to the
//! phone, and copy the IPTV channel lists.
//!
//! Playback goes through the phone's own local server (server.rs, `/pc/<id>`), which
//! adds the session and passes Range requests on, so videos can be scrubbed.

use crate::util::{err, write_atomic, Res};
use crate::Core;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Read, Write},
    net::TcpStream,
    path::{Path, PathBuf},
    sync::RwLock,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Link {
    /// http://192.168.1.20:8765
    pub base: String,
    pub token: String,
    pub name: String,
    pub account: String,
    /// Every address of the computer: home Wi-Fi first, then Tailscale (works from anywhere).
    #[serde(default)]
    pub addrs: Vec<String>,
}

static LINK: RwLock<Option<Link>> = RwLock::new(None);
/// When `base` last answered, so it is not checked before every call.
static CHECKED: RwLock<Option<std::time::Instant>> = RwLock::new(None);

fn quick() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_millis(2500)).timeout_read(Duration::from_secs(5)).build()
}

fn answers(base: &str, token: &str) -> bool {
    quick().get(&format!("{base}/api/hello")).set("X-DBS", token).call().is_ok()
}

/// The computer, at whichever of its addresses answers now: at home the Wi-Fi one,
/// away from home the Tailscale one.
fn reach() -> Res<Link> {
    let link = current()?;
    let fresh = CHECKED.read().ok().and_then(|c| *c).map(|at| at.elapsed() < Duration::from_secs(20)).unwrap_or(false);
    if fresh {
        return Ok(link);
    }
    let mut tries = vec![link.base.clone()];
    tries.extend(link.addrs.iter().map(|a| format!("http://{a}")).filter(|a| *a != link.base));
    for base in tries {
        if answers(&base, &link.token) {
            let mut l = link.clone();
            l.base = base;
            if let Ok(mut slot) = LINK.write() {
                *slot = Some(l.clone());
            }
            if let Ok(mut c) = CHECKED.write() {
                *c = Some(std::time::Instant::now());
            }
            return Ok(l);
        }
    }
    Err(if link.addrs.len() > 1 {
        "Cannot reach the computer on Wi-Fi or Tailscale. Is DotBase open there?".into()
    } else {
        "Cannot reach the computer. At home use the same Wi-Fi; away from home install Tailscale on both.".into()
    })
}

/// "wifi" or "tailscale" (100.64.0.0/10 addresses).
fn route(base: &str) -> &'static str {
    let host = base.trim_start_matches("http://").split(':').next().unwrap_or("");
    let second: u8 = host.split('.').nth(1).and_then(|x| x.parse().ok()).unwrap_or(0);
    if host.starts_with("100.") && (64..128).contains(&second) { "tailscale" } else { "wifi" }
}

fn link_file(app: &AppHandle) -> Res<PathBuf> {
    Ok(app.path().app_data_dir().map_err(err)?.join("computer.json"))
}

/// Restores the last computer at start-up.
pub fn load(app: &AppHandle) {
    let saved = link_file(app)
        .ok()
        .and_then(|f| fs::read(f).ok())
        .and_then(|b| serde_json::from_slice::<Link>(&b).ok());
    if let (Some(l), Ok(mut slot)) = (saved, LINK.write()) {
        *slot = Some(l);
    }
}

fn current() -> Res<Link> {
    LINK.read().ok().and_then(|l| l.clone()).ok_or_else(|| "Not connected to a computer".to_string())
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(6))
        .timeout_read(Duration::from_secs(60))
        .build()
}

/// "192.168.1.20", "192.168.1.20:8765" or "http://…" → "http://192.168.1.20:8765".
fn normalize_host(raw: &str) -> Res<String> {
    let h = raw.trim().trim_end_matches('/');
    let h = h.strip_prefix("http://").unwrap_or(h);
    if h.is_empty() || h.contains('/') || h.contains(' ') || h.starts_with("https") {
        return Err("Type the address shown on the computer (for example 192.168.1.20:8765)".into());
    }
    let with_port = if h.rsplit_once(':').map(|(_, p)| p.parse::<u16>().is_ok()).unwrap_or(false) { h.to_string() } else { format!("{h}:8765") };
    Ok(format!("http://{with_port}"))
}

fn get_json(link: &Link, path: &str) -> Res<Value> {
    match agent().get(&format!("{}{path}", link.base)).set("X-DBS", &link.token).call() {
        Ok(r) => serde_json::from_str(&r.into_string().map_err(err)?).map_err(err),
        Err(ureq::Error::Status(401, _)) => Err("The computer signed this phone out. Connect again.".into()),
        Err(ureq::Error::Status(404, _)) => Err("Update DotBase on the computer to use this.".into()),
        Err(ureq::Error::Status(code, _)) => Err(format!("The computer answered {code}")),
        Err(_) => {
            // The address stopped answering (left home?): check the others next time.
            if let Ok(mut c) = CHECKED.write() {
                *c = None;
            }
            Err("Cannot reach the computer. Is DotBase open there, with Phone access on?".into())
        }
    }
}

fn status_json() -> Value {
    match LINK.read().ok().and_then(|l| l.clone()) {
        Some(l) => json!({ "connected": true, "host": l.base.trim_start_matches("http://"), "name": l.name, "account": l.account,
            "route": route(&l.base), "tailscale": l.addrs.iter().any(|a| route(a) == "tailscale") }),
        None => json!({ "connected": false }),
    }
}

/// Signed in or not, and how the computer is reached right now.
#[tauri::command]
pub async fn pc_status() -> Value {
    tauri::async_runtime::spawn_blocking(|| {
        let reachable = reach().is_ok();
        let mut st = status_json();
        if st["connected"] == true {
            st["reachable"] = json!(reachable);
        }
        st
    })
    .await
    .unwrap_or_else(|_| status_json())
}

#[tauri::command]
pub async fn pc_connect(app: AppHandle, host: String, account: String, password: String) -> Res<Value> {
    let base = normalize_host(&host)?;
    tauri::async_runtime::spawn_blocking(move || {
        let reply = agent()
            .post(&format!("{base}/api/login"))
            .set("Content-Type", "application/json")
            .send_string(&json!({ "account": account.trim(), "password": password, "token": true }).to_string());
        let token = match reply {
            Ok(r) => serde_json::from_str::<Value>(&r.into_string().map_err(err)?).map_err(err)?["token"].as_str().unwrap_or("").to_string(),
            Err(ureq::Error::Status(403, _)) => return Err("Wrong account name or password".into()),
            Err(ureq::Error::Status(409, _)) => {
                return Err("Set a password on the computer first: DotBase → your profile picture.".into())
            }
            Err(ureq::Error::Status(429, _)) => return Err("Too many tries. Wait a minute.".into()),
            Err(ureq::Error::Status(code, _)) => return Err(format!("The computer answered {code}")),
            Err(_) => {
                return Err("Cannot reach the computer. Turn on Settings → Phone access in DotBase there, and use the same Wi-Fi.".into())
            }
        };
        if token.is_empty() {
            return Err("Update DotBase on the computer to connect.".into());
        }
        let mut link = Link { base, token, name: String::new(), account: account.trim().to_string(), addrs: Vec::new() };
        let hello = get_json(&link, "/api/hello")?;
        link.name = hello["name"].as_str().unwrap_or("Computer").to_string();
        // Remember every address, so the phone still finds the computer away from home (Tailscale).
        let typed = link.base.trim_start_matches("http://").to_string();
        link.addrs = std::iter::once(typed.clone())
            .chain(hello["addrs"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string))
            .fold(Vec::new(), |mut v, a| { if !v.contains(&a) { v.push(a); } v });
        if let Ok(mut c) = CHECKED.write() {
            *c = Some(std::time::Instant::now());
        }
        write_atomic(&link_file(&app)?, &serde_json::to_vec(&link).map_err(err)?)?;
        *LINK.write().map_err(err)? = Some(link);
        Ok(status_json())
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn pc_disconnect(app: AppHandle) -> Res<()> {
    *LINK.write().map_err(err)? = None;
    if let Ok(f) = link_file(&app) {
        let _ = fs::remove_file(f);
    }
    Ok(())
}

/// Films and lessons (videos) and Media (photos and videos) on the computer.
#[tauri::command]
pub async fn pc_library() -> Res<Value> {
    tauri::async_runtime::spawn_blocking(|| {
        let lib = get_json(&reach()?, "/api/lib")?;
        Ok(json!({ "videos": lib["videos"], "photos": lib["photos"] }))
    })
    .await
    .map_err(err)?
}

/// Copies the computer's IPTV channel lists. Lists with a name that is already here are skipped.
#[tauri::command]
pub async fn pc_iptv_import(app: AppHandle) -> Res<usize> {
    tauri::async_runtime::spawn_blocking(move || {
        let data = get_json(&reach()?, "/api/iptv")?;
        let iptv = app.state::<crate::iptv::Iptv>();
        let have: Vec<String> = crate::iptv::iptv_state(iptv.clone())["playlists"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| p["name"].as_str().map(str::to_lowercase))
            .collect();
        let mut added = 0;
        for l in data["lists"].as_array().into_iter().flatten() {
            let (name, m3u) = (l["name"].as_str().unwrap_or("Computer"), l["m3u"].as_str().unwrap_or(""));
            if have.contains(&name.to_lowercase()) || m3u.is_empty() {
                continue;
            }
            if crate::iptv::iptv_import(app.state::<crate::iptv::Iptv>(), name.to_string(), m3u.to_string()).is_ok() {
                added += 1;
            }
        }
        Ok(added)
    })
    .await
    .map_err(err)?
}

/// Where a copied file goes in the phone's DotBase folder.
fn target_dir(root: &Path, cat: &str, group: &str) -> PathBuf {
    let clean = |s: &str| -> String {
        let c: String = s.chars().filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':')).collect();
        let c = c.trim().trim_start_matches('.').to_string();
        if c.is_empty() { "Other".into() } else { c }
    };
    match (cat, group) {
        ("tv", "Movies") => root.join("TV/Movies"),
        ("tv", "TV Shows") => root.join("TV/TV Shows"),
        ("tv", g) => root.join("TV/Series").join(clean(g)),
        ("edu", g) => root.join("Edu").join(clean(g)),
        _ => root.join("Media"),
    }
}

/// Copies one file from the computer to the phone. Progress comes as "pc-progress" events.
#[tauri::command]
pub async fn pc_download(app: AppHandle, id: String, cat: String, group: String, file: String) -> Res<String> {
    let root = app.state::<Core>().store.root()?;
    tauri::async_runtime::spawn_blocking(move || {
        let link = reach()?;
        let name = Path::new(&file).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if name.is_empty() || name.starts_with('.') {
            return Err("Bad file name".into());
        }
        let dir = target_dir(&root, &cat, &group);
        fs::create_dir_all(&dir).map_err(err)?;
        let target = dir.join(&name);
        if target.exists() {
            return Ok(target.to_string_lossy().into_owned());
        }
        let resp = agent()
            .get(&format!("{}/m/{}", link.base, id))
            .set("X-DBS", &link.token)
            .call()
            .map_err(|_| "The computer stopped sending the file".to_string())?;
        let total: u64 = resp.header("Content-Length").and_then(|l| l.parse().ok()).unwrap_or(0);
        let part = dir.join(format!(".{name}.part"));
        let mut out = fs::File::create(&part).map_err(err)?;
        let mut reader = resp.into_reader();
        let (mut done, mut last) = (0u64, 0u64);
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) => {
                    let _ = fs::remove_file(&part);
                    return Err(format!("The copy stopped: {e}"));
                }
            };
            if let Err(e) = out.write_all(&buf[..n]) {
                let _ = fs::remove_file(&part);
                return Err(format!("Cannot write on the iPhone: {e}"));
            }
            done += n as u64;
            if done - last > 2_000_000 {
                last = done;
                let _ = app.emit("pc-progress", json!({ "id": id, "done": done, "total": total }));
            }
        }
        drop(out);
        if total > 0 && done != total {
            let _ = fs::remove_file(&part);
            return Err("The copy was cut off. Try again.".into());
        }
        fs::rename(&part, &target).map_err(err)?;
        let _ = app.emit("pc-progress", json!({ "id": id, "done": done, "total": total.max(done), "finished": true }));
        Ok(target.to_string_lossy().into_owned())
    })
    .await
    .map_err(err)?
}

/// `/pc/<id>` on the phone's local server: the computer's file, with Range passed on.
pub fn proxy(out: &mut TcpStream, id: &str, range: Option<&str>) -> io::Result<()> {
    let safe = !id.is_empty() && id.len() < 4096 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    let Ok(link) = current() else { return crate::server::simple(out, "404 Not Found") };
    if !safe {
        return crate::server::simple(out, "400 Bad Request");
    }
    let mut req = agent().get(&format!("{}/m/{id}", link.base)).set("X-DBS", &link.token);
    if let Some(r) = range {
        req = req.set("Range", r);
    }
    let resp = match req.call() {
        Ok(r) => r,
        Err(ureq::Error::Status(code, _)) => return crate::server::simple(out, &format!("{code} Upstream")),
        Err(_) => return crate::server::simple(out, "502 Bad Gateway"),
    };
    let status = resp.status();
    let mut head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n",
        if status == 206 { "Partial Content" } else { "OK" },
        resp.content_type()
    );
    for h in ["Content-Length", "Content-Range"] {
        if let Some(v) = resp.header(h) {
            head.push_str(&format!("{h}: {v}\r\n"));
        }
    }
    head.push_str("\r\n");
    out.write_all(head.as_bytes())?;
    io::copy(&mut resp.into_reader(), out)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    /// The tests below share LINK, so they run one at a time.
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// A fake computer: answers /m/<id> with a Range-aware body and checks the session header.
    fn fake_computer() -> u16 {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for s in l.incoming().flatten() {
                let mut r = BufReader::new(s.try_clone().unwrap());
                let (mut line, mut range, mut token) = (String::new(), None, String::new());
                r.read_line(&mut line).unwrap();
                loop {
                    let mut h = String::new();
                    if r.read_line(&mut h).unwrap() == 0 || h == "\r\n" { break; }
                    let lower = h.to_ascii_lowercase();
                    if let Some(v) = lower.strip_prefix("range:") { range = Some(v.trim().to_string()); }
                    if let Some(v) = lower.strip_prefix("x-dbs:") { token = v.trim().to_string(); }
                }
                let body = b"0123456789";
                let mut s = s;
                if token == "abc" && line.contains("/api/hello") {
                    let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}");
                } else if token != "abc" || !line.contains("/m/vid1") {
                    let _ = s.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
                } else if range.as_deref() == Some("bytes=2-4") {
                    let _ = s.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: 3\r\nContent-Range: bytes 2-4/10\r\n\r\n234");
                } else {
                    let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\n\r\n", body.len());
                    let _ = s.write_all(body);
                }
            }
        });
        port
    }

    #[test]
    fn falls_back_to_the_other_address() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let pc = fake_computer();
        let dead = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port(); // closed again at once
        *LINK.write().unwrap() = Some(Link {
            base: format!("http://127.0.0.1:{dead}"),
            token: "abc".into(),
            addrs: vec![format!("127.0.0.1:{dead}"), format!("127.0.0.1:{pc}")],
            ..Default::default()
        });
        *CHECKED.write().unwrap() = None;
        let l = reach().unwrap();
        assert_eq!(l.base, format!("http://127.0.0.1:{pc}"));
        assert_eq!(current().unwrap().base, format!("http://127.0.0.1:{pc}"));
        *LINK.write().unwrap() = None;
    }

    #[test]
    fn local_server_passes_range_to_the_computer() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let pc = fake_computer();
        *LINK.write().unwrap() = Some(Link { base: format!("http://127.0.0.1:{pc}"), token: "abc".into(), ..Default::default() });
        *CHECKED.write().unwrap() = Some(std::time::Instant::now());
        let roots: crate::server::Roots = Default::default();
        let port = crate::server::start("tok".into(), roots).unwrap();
        let get = |extra: &str| {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(s, "GET /tok/pc/vid1 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}\r\n").unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).unwrap();
            out
        };
        let part = get("Range: bytes=2-4\r\n");
        assert!(part.starts_with("HTTP/1.1 206"), "{part}");
        assert!(part.contains("Content-Range: bytes 2-4/10"), "{part}");
        assert!(part.ends_with("234"), "{part}");
        let full = get("");
        assert!(full.starts_with("HTTP/1.1 200"), "{full}");
        assert!(full.ends_with("0123456789"), "{full}");
        assert!(full.contains("Accept-Ranges: bytes"), "{full}");
        *LINK.write().unwrap() = None;
    }

    #[test]
    fn hosts_and_folders() {
        assert_eq!(normalize_host("192.168.1.20").unwrap(), "http://192.168.1.20:8765");
        assert_eq!(normalize_host(" http://192.168.1.20:9000/ ").unwrap(), "http://192.168.1.20:9000");
        assert!(normalize_host("").is_err());
        assert!(normalize_host("a/b").is_err());
        let r = Path::new("/r");
        assert_eq!(target_dir(r, "tv", "Movies"), Path::new("/r/TV/Movies"));
        assert_eq!(target_dir(r, "tv", "Dark"), Path::new("/r/TV/Series/Dark"));
        assert_eq!(target_dir(r, "tv", "../x"), Path::new("/r/TV/Series/x"));
        assert_eq!(target_dir(r, "edu", "SAT Math"), Path::new("/r/Edu/SAT Math"));
        assert_eq!(target_dir(r, "photos", ""), Path::new("/r/Media"));
        assert_eq!(route("http://100.101.1.2:8765"), "tailscale");
        assert_eq!(route("http://192.168.1.20:8765"), "wifi");
        assert_eq!(route("http://100.20.1.2:8765"), "wifi");
    }
}

/* ---------- Same profile, every device (profile.rs) ----------
 * The phone signed in to the computer's profile shares its Edu YouTube lists, its Link pages
 * (Secret too, still encrypted: it opens with the Secret password) and its IPTV lists with the
 * computer, both ways. Films and series are only copied when you say so (phone.js asks). */

fn ureq_err(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(401, _) => "The computer signed this phone out. Connect again.".into(),
        ureq::Error::Status(404, _) => "Update DotBase on the computer to use this.".into(),
        ureq::Error::Status(code, _) => format!("The computer answered {code}"),
        _ => {
            if let Ok(mut c) = CHECKED.write() {
                *c = None;
            }
            "Cannot reach the computer. Is DotBase open there, with Phone access on?".into()
        }
    }
}

fn post_json(link: &Link, path: &str, body: &Value) -> Res<Value> {
    let r = agent()
        .post(&format!("{}{path}", link.base))
        .set("X-DBS", &link.token)
        .set("Content-Type", "application/json")
        .send_string(&body.to_string())
        .map_err(ureq_err)?;
    serde_json::from_str(&r.into_string().map_err(err)?).map_err(err)
}

fn get_bytes(link: &Link, path: &str) -> Res<Vec<u8>> {
    let r = agent().get(&format!("{}{path}", link.base)).set("X-DBS", &link.token).call().map_err(ureq_err)?;
    let mut buf = Vec::new();
    r.into_reader().take(64 * 1024 * 1024).read_to_end(&mut buf).map_err(err)?;
    Ok(buf)
}

/// DB Reminders on the phone: the call goes to the reminders app through the computer.
#[tauri::command]
pub async fn pc_reminders(method: String, path: String, body: Option<Value>) -> Res<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let link = reach().map_err(|_| "Sign in to your computer first (the computer button at the top).".to_string())?;
        let v = post_json(&link, "/api/rem", &json!({ "method": method, "path": path, "body": body }))?;
        if v["ok"] == true {
            Ok(v["data"].clone())
        } else {
            Err(v["error"].as_str().unwrap_or("The computer could not reach the reminders app").to_string())
        }
    })
    .await
    .map_err(err)?
}

fn sync_youtube(app: &AppHandle, link: &Link) -> Res<Value> {
    let core = app.state::<Core>();
    let st = core.store.public_state()?;
    let r = post_json(link, "/api/profile/yt", &json!({ "yt": st["yt"], "gone": st["settings"]["ytGone"] }))?;
    if !r["yt"].is_array() {
        return Err("The computer sent no YouTube list".into());
    }
    core.store.update(|v| {
        v["yt"] = r["yt"].clone();
        v["settings"]["ytGone"] = r["gone"].clone();
    })?;
    Ok(json!({ "yt": r["yt"], "ytGone": r["gone"] }))
}

fn sync_link(app: &AppHandle, link: &Link) -> Res<Value> {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD;
    let ls = app.state::<crate::link::LinkState>();
    let r = post_json(link, "/api/profile/link", &serde_json::to_value(ls.sync_snapshot()).map_err(err)?)?;
    if let Some(e) = r["error"].as_str() {
        return Err(e.to_string());
    }
    let theirs: crate::link::sync::Snapshot = serde_json::from_value(r["snapshot"].clone()).map_err(err)?;
    let plan = ls.sync_merge(&theirs)?;
    let (mut got, mut sent) = (0, 0);
    for id in &plan.fetch {
        let p = get_json(link, &format!("/api/profile/page/{id}"))?;
        let html = b64.decode(p["html"].as_str().unwrap_or("")).map_err(err)?;
        if let Ok(page) = serde_json::from_value(p["page"].clone()) {
            ls.sync_add_page(page, &html)?;
            got += 1;
        }
    }
    for id in r["want"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if let Some((page, html)) = ls.sync_page(id) {
            let a = post_json(link, "/api/profile/page", &json!({ "page": page, "html": b64.encode(html) }))?;
            if a["ok"] == true {
                sent += 1;
            }
        }
    }
    // Secret: encrypted files only.
    let remote = get_json(link, "/api/profile/vault")?;
    let fetch = |id: &str| get_bytes(link, &format!("/api/profile/lock/{id}"));
    let v = ls.vault_take(&remote, &fetch)?;
    for id in &v.push_locks {
        if let Some(b) = ls.lock_bytes(id) {
            post_json(link, "/api/profile/lock", &json!({ "id": id, "data": b64.encode(b) }))?;
        }
    }
    if v.push_header.is_some() || v.push_idx.is_some() {
        let a = post_json(link, "/api/profile/vault", &json!({ "header": v.push_header, "idx": v.push_idx.as_ref().map(|b| b64.encode(b)) }))?;
        if a["ok"] != true {
            return Err(a["error"].as_str().unwrap_or("The computer did not take the Secret list").to_string());
        }
    }
    Ok(json!({ "in": got, "out": sent, "secret": v.status }))
}

fn sync_iptv(app: &AppHandle, link: &Link) -> Res<Value> {
    let iptv = app.state::<crate::iptv::Iptv>();
    let r = post_json(link, "/api/profile/iptv", &iptv.sync_info())?;
    if let Some(e) = r["error"].as_str() {
        return Err(e.to_string());
    }
    let (mut got, mut sent) = (0, 0);
    for name in iptv.sync_apply(&r["info"])? {
        let l = post_json(link, "/api/profile/iptv/get", &json!({ "name": name }))?;
        if iptv.import_named(l["name"].as_str().unwrap_or(&name), l["url"].as_str().unwrap_or(""), l["m3u"].as_str().unwrap_or(""))? {
            got += 1;
        }
    }
    for name in r["want"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if let Some((n, u, m3u)) = iptv.export_named(name) {
            let a = post_json(link, "/api/profile/iptv/list", &json!({ "name": n, "url": u, "m3u": m3u }))?;
            if a["added"] == true {
                sent += 1;
            }
        }
    }
    Ok(json!({ "in": got, "out": sent }))
}

/// One profile sync with the computer. Each part runs on its own, so one failing part (an old
/// DotBase on the computer, say) doesn't stop the others; its error comes back in `errors`.
#[tauri::command]
pub async fn pc_sync_profile(app: AppHandle) -> Res<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let link = reach()?;
        let mut out = json!({ "errors": {} });
        for (name, part) in [
            ("youtube", sync_youtube as fn(&AppHandle, &Link) -> Res<Value>),
            ("link", sync_link),
            ("iptv", sync_iptv),
        ] {
            match part(&app, &link) {
                Ok(v) => out[name] = v,
                Err(e) => out["errors"][name] = json!(e),
            }
        }
        let _ = app.emit("link-changed", ());
        Ok(out)
    })
    .await
    .map_err(err)?
}
