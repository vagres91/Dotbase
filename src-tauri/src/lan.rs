//! "Open on your phone": an optional second web server on the local network.
//!
//! Off by default. When it is on, a phone on the same Wi-Fi opens
//! http://<computer-ip>:<port>, types the 6-digit PIN shown in Settings, and can
//! play the music and videos in the DotBase folder or control playback on the computer.
//!
//! Security: every request except the login page needs a session cookie that is
//! only handed out for the right PIN; wrong PINs lock the address out for a minute
//! after five tries; files are only served from the library and DotBase's own folders.

use crate::{
    library,
    nowplaying::NowPlaying,
    server::{self, percent_decode},
    util::{cache_key, err, now_ms, random_hex, Res},
    Core,
};
use base64::Engine;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::{self, BufRead, BufReader, Read, Write},
    net::{IpAddr, SocketAddr, TcpListener, TcpStream, UdpSocket},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

const PAGE: &str = include_str!("remote.html");

/// Commands from the computer for the iPhone app (play/pause/next/…/handoff). The phone
/// picks them up on its next /api/sync, about once a second.
static PHONE_CMDS: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn queue_phone_cmd(cmd: String) {
    if let Ok(mut q) = PHONE_CMDS.lock() {
        // "seek:" replaces an older seek so dragging doesn't pile up.
        if cmd.starts_with("seek:") {
            q.retain(|c| !c.starts_with("seek:"));
        }
        q.push(cmd);
        let n = q.len();
        if n > 20 {
            q.drain(..n - 20);
        }
    }
}

/// Commands for each TV (by the id it made for itself). A TV picks them up on its next
/// /api/tv/sync; what a TV that is off didn't take in time is dropped, not played later.
static TV_CMDS: Mutex<Vec<(String, String, Instant)>> = Mutex::new(Vec::new());
const TV_CMD_TTL: Duration = Duration::from_secs(8);

pub fn queue_tv_cmd(id: String, cmd: String) {
    if let Ok(mut q) = TV_CMDS.lock() {
        q.retain(|(_, _, at)| at.elapsed() < TV_CMD_TTL);
        if cmd.starts_with("seek:") {
            q.retain(|(i, c, _)| *i != id || !c.starts_with("seek:"));
        }
        if q.len() < 50 {
            q.push((id, cmd, Instant::now()));
        }
    }
}

/// What each TV last reported, so the iPhone can list the TVs too (see /api/sync).
static TVS: Mutex<Vec<(String, Value, Instant)>> = Mutex::new(Vec::new());
const TV_SEEN: Duration = Duration::from_secs(8);

fn note_tv(id: &str, tv: &Value) {
    if let Ok(mut list) = TVS.lock() {
        list.retain(|(i, _, at)| i != id && at.elapsed() < TV_SEEN);
        if list.len() < 10 {
            list.push((id.to_string(), tv.clone(), Instant::now()));
        }
    }
}

/// The TVs that are on right now: id, name and what each one plays.
fn tvs_json() -> Value {
    let Ok(list) = TVS.lock() else { return json!([]) };
    let mut out: Vec<Value> = list
        .iter()
        .filter(|(_, _, at)| at.elapsed() < TV_SEEN)
        .map(|(id, t, _)| {
            json!({ "id": id, "name": t["name"].as_str().unwrap_or("TV"), "active": t["active"] == true,
                "playing": t["playing"] == true, "title": t["title"], "artist": t["artist"] })
        })
        .collect();
    // They report at different moments: keep the order steady.
    out.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    json!(out)
}

/// Commands the iPhone may send to a TV through this computer.
fn tv_cmd_ok(cmd: &str) -> bool {
    if matches!(cmd, "toggle" | "play" | "pause" | "next" | "prev") {
        return true;
    }
    let Some((id, secs)) = cmd.strip_prefix("takeover:").and_then(|r| r.split_once(':')) else { return false };
    !id.is_empty()
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        && secs.parse::<f64>().map(|t| t.is_finite() && t >= 0.0).unwrap_or(false)
}

fn take_tv_cmds(id: &str) -> Vec<String> {
    let Ok(mut q) = TV_CMDS.lock() else { return Vec::new() };
    let mut mine = Vec::new();
    q.retain(|(i, c, at)| {
        if i == id && at.elapsed() < TV_CMD_TTL {
            mine.push(c.clone());
        }
        i != id && at.elapsed() < TV_CMD_TTL
    });
    mine
}

/// TV pairing (DB Music on a Samsung TV): codes the user told DotBase to accept, in Settings or by
/// scanning the TV's QR code with the phone. A code works once, for 3 minutes.
static PAIRS: Mutex<Vec<(String, Instant)>> = Mutex::new(Vec::new());
const PAIR_ABC: &str = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

pub fn pair_offer(code: &str) -> Res<String> {
    let mut c: String = code.trim().to_uppercase().chars().filter(|c| !c.is_whitespace()).collect();
    if c.len() == 8 && !c.contains('-') {
        c.insert(4, '-');
    }
    let ok = c.len() == 9 && c.chars().enumerate().all(|(i, ch)| if i == 4 { ch == '-' } else { PAIR_ABC.contains(ch) });
    if !ok {
        return Err("The TV shows a code like ABCD-EFGH".into());
    }
    let mut p = PAIRS.lock().map_err(err)?;
    p.retain(|(_, at)| at.elapsed() < Duration::from_secs(180));
    p.push((c.clone(), Instant::now()));
    Ok(c)
}

fn pair_take(code: &str) -> bool {
    let Ok(mut p) = PAIRS.lock() else { return false };
    p.retain(|(_, at)| at.elapsed() < Duration::from_secs(180));
    match p.iter().position(|(c, _)| same(c, code)) {
        Some(i) => {
            p.remove(i);
            true
        }
        None => false,
    }
}

const PLAYABLE: &[&str] = &[".mp4", ".m4v", ".webm", ".mov", ".mp3", ".m4a", ".aac", ".flac", ".wav", ".ogg", ".opus"];

#[derive(Default)]
pub struct Lan {
    stop: Mutex<Option<Arc<AtomicBool>>>,
    port: Mutex<u16>,
}

struct Shared {
    port: u16,
    app: AppHandle,
    pin: String,
    /// token -> the account's password hash at sign-in (empty for a PIN session). When the
    /// password changes on the computer, the old account sessions stop working.
    sessions: Mutex<HashMap<String, String>>,
    failures: Mutex<HashMap<IpAddr, (u32, Instant)>>,
}

impl Lan {
    pub fn running(&self) -> Option<u16> {
        let on = self.stop.lock().ok()?.is_some();
        on.then(|| self.port.lock().map(|p| *p).unwrap_or(0))
    }

    pub fn stop(&self) {
        if let Ok(mut s) = self.stop.lock() {
            if let Some(flag) = s.take() {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn start(&self, app: AppHandle, port: u16, pin: String) -> Res<()> {
        self.stop();
        let listener = TcpListener::bind(("0.0.0.0", port)).map_err(|e| {
            if e.kind() == io::ErrorKind::AddrInUse {
                format!("Port {port} is already in use. Pick another one.")
            } else {
                err(e)
            }
        })?;
        listener.set_nonblocking(true).map_err(err)?;
        let flag = Arc::new(AtomicBool::new(false));
        let app_dir = app.path().app_data_dir().ok();
        let shared = Arc::new(Shared {
            app,
            pin,
            port,
            sessions: Mutex::new(load_sessions(&app_dir)),
            failures: Mutex::new(HashMap::new()),
        });
        let stop = Arc::clone(&flag);
        thread::Builder::new()
            .name("dotbase-lan".into())
            .spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((stream, addr)) => {
                            let shared = Arc::clone(&shared);
                            thread::spawn(move || {
                                let _ = stream.set_nonblocking(false);
                                let _ = handle(stream, addr, &shared);
                            });
                        }
                        Err(e) if e.kind() == io::ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(150)),
                        Err(_) => thread::sleep(Duration::from_millis(500)),
                    }
                }
            })
            .map_err(err)?;
        *self.stop.lock().map_err(err)? = Some(flag);
        *self.port.lock().map_err(err)? = port;
        Ok(())
    }
}

/// The address other devices on the network can reach. Connecting a UDP socket
/// sends nothing; it only makes the system pick the outgoing interface.
pub fn local_ip() -> String {
    UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| {
            s.connect("192.168.1.1:9")?;
            s.local_addr()
        })
        .map(|a| a.ip().to_string())
        .unwrap_or_else(|_| "127.0.0.1".into())
}

/// The computer's Tailscale address (100.x.y.z) when Tailscale is installed and connected.
/// Asked at most once every 30 seconds.
pub fn tailscale_ip() -> Option<String> {
    static CACHE: Mutex<Option<(Instant, Option<String>)>> = Mutex::new(None);
    if let Ok(c) = CACHE.lock() {
        if let Some((at, ip)) = c.as_ref() {
            if at.elapsed() < Duration::from_secs(30) {
                return ip.clone();
            }
        }
    }
    let ip = crate::util::cmd("tailscale")
        .args(["ip", "-4"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8_lossy(&o.stdout).lines().next().map(|l| l.trim().to_string()))
        .filter(|ip| ip.starts_with("100.") && ip.parse::<IpAddr>().is_ok());
    if let Ok(mut c) = CACHE.lock() {
        *c = Some((Instant::now(), ip.clone()));
    }
    ip
}

/// "192.168.1.20:8765" and, with Tailscale, "100.101.102.103:8765".
pub fn addresses(port: u16) -> Vec<String> {
    let mut list = vec![format!("{}:{port}", local_ip())];
    if let Some(ts) = tailscale_ip() {
        list.push(format!("{ts}:{port}"));
    }
    list
}

pub fn qr_svg(text: &str) -> String {
    use qrcode::{render::svg, QrCode};
    QrCode::new(text.as_bytes())
        .map(|code| {
            code.render::<svg::Color>()
                .min_dimensions(180, 180)
                .dark_color(svg::Color("#0b0d14"))
                .light_color(svg::Color("#ffffff"))
                .build()
        })
        .unwrap_or_default()
}

pub fn new_pin() -> Res<String> {
    let hex = random_hex(8)?;
    let n = u64::from_str_radix(&hex, 16).map_err(err)? % 1_000_000;
    Ok(format!("{n:06}"))
}

struct Request {
    method: String,
    target: String,
    range: Option<String>,
    cookie: String,
    body: Vec<u8>,
    /// Content-Length. Small JSON bodies are read into `body`; uploads are streamed from `reader`.
    length: u64,
    reader: BufReader<TcpStream>,
}

/// Largest song the phone may send (2 GB).
const MAX_UPLOAD: u64 = 2 * 1024 * 1024 * 1024;

fn read_request(stream: &TcpStream) -> io::Result<Request> {
    stream.set_read_timeout(Some(Duration::from_secs(15)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut header_bytes = 0usize;
    let mut line = String::new();
    header_bytes += (&mut reader).take(8 * 1024).read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("").to_string();
    let (mut range, mut cookie, mut length) = (None, String::new(), 0u64);
    let mut token = String::new();
    loop {
        let mut h = String::new();
        let n = (&mut reader).take(8 * 1024).read_line(&mut h)?;
        header_bytes += n;
        if header_bytes > 24 * 1024 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "headers too large"));
        }
        if n == 0 || h == "\r\n" || h == "\n" {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            match k.trim().to_ascii_lowercase().as_str() {
                "range" => range = Some(v.trim().to_string()),
                "cookie" => cookie = v.trim().to_string(),
                "content-length" => length = v.trim().parse().unwrap_or(0),
                "x-dbs" => token = v.trim().to_string(),
                _ => {}
            }
        }
    }
    // The Samsung TV app runs from a local file, so the browser engine never sends the
    // SameSite cookie. It sends the same session token in an `X-DBS` header instead, or as
    // `?s=` on song and cover addresses (an <audio> tag cannot set headers).
    if token.is_empty() {
        token = query_param(&target, "s").unwrap_or_default();
    }
    // An app that sends the token in a header means it: the header wins over any cookie.
    if !token.is_empty() && token.bytes().all(|b| b.is_ascii_hexdigit()) {
        cookie = format!("dbs={token}");
    }
    let path = target.split(['?', '#']).next().unwrap_or("");
    let mut body = Vec::new();
    if !(method == "POST" && path == "/api/upload") {
        // Profile sync sends whole saved pages and channel lists; everything else is small.
        let cap = if path.starts_with("/api/profile/") { 48 * 1024 * 1024 } else { 256 * 1024 };
        body = vec![0u8; (length as usize).min(cap)];
        reader.read_exact(&mut body)?;
    }
    Ok(Request { method, target, range, cookie, body, length, reader })
}

fn send(out: &mut TcpStream, status: &str, kind: &str, body: &[u8], extra: &str) -> io::Result<()> {
    write!(
        out,
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n{extra}Connection: close\r\n\r\n",
        body.len()
    )?;
    out.write_all(body)
}

fn send_json(out: &mut TcpStream, value: &Value) -> io::Result<()> {
    send(out, "200 OK", "application/json", value.to_string().as_bytes(), "")
}

/* Account sessions (the TV, a phone signed in with the profile password) are kept on disk, so
 * DotBase restarting does not sign the TV out. Each stays tied to the password hash it was
 * made with, so changing the password still ends them. PIN sessions stay in memory only. */
const SESSIONS_FILE: &str = "lan-sessions.json";
const SESSIONS_MAX: usize = 64;

fn load_sessions(dir: &Option<PathBuf>) -> HashMap<String, String> {
    let Some(file) = dir.as_ref().map(|d| d.join(SESSIONS_FILE)) else { return HashMap::new() };
    std::fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice::<Vec<(String, String)>>(&b).ok())
        .map(|v| v.into_iter().filter(|(t, h)| !t.is_empty() && !h.is_empty()).collect())
        .unwrap_or_default()
}

/// Newest last: when there are too many, the oldest go first.
fn save_sessions(app: &AppHandle, set: &HashMap<String, String>) {
    let Ok(dir) = app.path().app_data_dir() else { return };
    let file = dir.join(SESSIONS_FILE);
    let mut list: Vec<(String, String)> = std::fs::read(&file)
        .ok()
        .and_then(|b| serde_json::from_slice::<Vec<(String, String)>>(&b).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|(t, _)| set.get(t).map(|h| !h.is_empty()).unwrap_or(false))
        .collect();
    for (t, h) in set {
        if !h.is_empty() && !list.iter().any(|(x, _)| x == t) {
            list.push((t.clone(), h.clone()));
        }
    }
    if list.len() > SESSIONS_MAX {
        list.drain(..list.len() - SESSIONS_MAX);
    }
    let _ = write_private(&file, &serde_json::to_vec(&list).unwrap_or_default());
}

/// Like util::write_atomic, but only this user can read the file (it holds sign-in tokens).
fn write_private(path: &std::path::Path, data: &[u8]) -> Res<()> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(err)?;
    }
    let tmp = path.with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(&tmp).map_err(err)?;
    f.write_all(data).map_err(err)?;
    f.sync_all().map_err(err)?;
    std::fs::rename(&tmp, path).map_err(err)
}

/// The session token in a Cookie header. Java's cookie store (the Android phone app) sends the
/// cookie in the old RFC 2965 form, `$Version="1"; dbs="abc";$Path="/"`, so the quotes around
/// the value are dropped before it is looked up.
fn session_of(cookie: &str) -> Option<&str> {
    cookie
        .split([';', ','])
        .filter_map(|c| c.trim().split_once('='))
        .find(|(k, _)| k.trim() == "dbs")
        .map(|(_, v)| {
            let v = v.trim();
            v.strip_prefix('"').and_then(|v| v.strip_suffix('"')).unwrap_or(v)
        })
        .filter(|v| !v.is_empty())
}

/// Constant-time compare, so the PIN cannot be guessed from response timing.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// A play-count entry from a phone, trimmed to the shape the computer keeps:
/// { n: plays, s: seconds, l: last play (ms), m: { "YYYY-MM": [plays, seconds] } }.
fn clean_stat(e: &Value) -> Value {
    let n = e["n"].as_f64().unwrap_or(0.0).clamp(0.0, 1e7).round() as u64;
    let s = e["s"].as_f64().unwrap_or(0.0).clamp(0.0, 1e10).round() as u64;
    let mut m = serde_json::Map::new();
    if let Some(mm) = e["m"].as_object() {
        for (k, v) in mm {
            let ok = k.len() == 7 && k.bytes().enumerate().all(|(i, b)| if i == 4 { b == b'-' } else { b.is_ascii_digit() });
            if !ok { continue; }
            let a = v[0].as_f64().unwrap_or(0.0).clamp(0.0, 1e7).round() as u64;
            let b = v[1].as_f64().unwrap_or(0.0).clamp(0.0, 1e10).round() as u64;
            m.insert(k.clone(), json!([a, b]));
        }
    }
    let mut out = json!({ "n": n, "s": s, "m": m });
    if let Some(l) = e["l"].as_f64() {
        out["l"] = json!(l.round() as u64);
    }
    out
}

/// Adds one play-count entry into another (same shape as clean_stat).
fn add_stat(into: &mut Value, e: &Value) {
    let n = into["n"].as_f64().unwrap_or(0.0) + e["n"].as_f64().unwrap_or(0.0);
    let s = into["s"].as_f64().unwrap_or(0.0) + e["s"].as_f64().unwrap_or(0.0);
    into["n"] = json!(n.round() as u64);
    into["s"] = json!(s.round() as u64);
    if let Some(l) = e["l"].as_f64() {
        if l > into["l"].as_f64().unwrap_or(0.0) {
            into["l"] = json!(l.round() as u64);
        }
    }
    if !into["m"].is_object() {
        into["m"] = json!({});
    }
    if let Some(mm) = e["m"].as_object() {
        for (k, v) in mm {
            let cur = &mut into["m"][k.as_str()];
            let a = cur[0].as_f64().unwrap_or(0.0) + v[0].as_f64().unwrap_or(0.0);
            let b = cur[1].as_f64().unwrap_or(0.0) + v[1].as_f64().unwrap_or(0.0);
            *cur = json!([a.round() as u64, b.round() as u64]);
        }
    }
}

fn id_of(path: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(path.as_bytes())
}

fn path_of(id: &str) -> Option<PathBuf> {
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(id).ok()?;
    Some(PathBuf::from(String::from_utf8(bytes).ok()?))
}

fn handle(mut out: TcpStream, addr: SocketAddr, shared: &Shared) -> io::Result<()> {
    let mut req = read_request(&out)?;
    let path = req.target.split(['?', '#']).next().unwrap_or("").to_string();

    if req.method == "GET" && (path == "/" || path == "/index.html") {
        let csp = "Content-Security-Policy: default-src 'self'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'\r\n";
        return send(&mut out, "200 OK", "text/html; charset=utf-8", PAGE.as_bytes(), csp);
    }
    if req.method == "POST" && path == "/api/login" {
        return login(&mut out, addr, shared, &req.body);
    }
    // A TV asks for the code it shows; only a code the user accepted here gets a session.
    if req.method == "GET" && path == "/api/pair" {
        let code = query_param(&req.target, "code").unwrap_or_default();
        if code.is_empty() || !pair_take(&code) {
            return send(&mut out, "404 Not Found", "application/json", b"{\"error\":\"pair\"}", "");
        }
        let (account, hash) = shared.app.state::<Core>().store.account().unwrap_or_default();
        if hash.is_empty() {
            return send(&mut out, "409 Conflict", "application/json", b"{\"error\":\"nopassword\"}", "");
        }
        let token = random_hex(24).unwrap_or_default();
        if token.is_empty() {
            return server::simple(&mut out, "500 Internal Server Error");
        }
        if let Ok(mut s) = shared.sessions.lock() {
            s.insert(token.clone(), hash);
            save_sessions(&shared.app, &s);
        }
        let _ = shared.app.emit("tv-paired", json!({ "ip": addr.ip().to_string() }));
        return send_json(&mut out, &json!({ "ok": true, "token": token, "account": account, "name": host_name(),
            "version": env!("CARGO_PKG_VERSION"), "addrs": addresses(shared.port) }));
    }

    let session: Option<String> = session_of(&req.cookie)
        .and_then(|s| shared.sessions.lock().ok().and_then(|set| set.get(s).cloned()));
    let is_upload = req.method == "POST" && path == "/api/upload";
    let Some(session) = session else {
        if is_upload {
            drain(&mut req, DRAIN_SIGNED_OUT);
        }
        return send(&mut out, "401 Unauthorized", "application/json", b"{\"error\":\"login\"}", "");
    };
    // Connecting another device (sync, handoff, upload) needs the same account on both sides;
    // the PIN only opens the browser remote page.
    let account_only = matches!(
        path.as_str(),
        "/api/hello" | "/api/sync" | "/api/tv/sync" | "/api/tv/cmd" | "/api/upload" | "/api/play" | "/api/iptv" | "/api/pair/offer" | "/api/fav" | "/api/plays"
            | "/api/stats" | "/api/progress" | "/api/edu/flash" | "/api/link" | "/api/store" | "/api/store/tv" | "/api/nicotine"
    ) || path.starts_with("/l/") || path.starts_with("/api/profile/");
    if account_only {
        let current = shared.app.state::<Core>().store.account().map(|a| a.1).unwrap_or_default();
        if session.is_empty() || current.is_empty() || !same(&session, &current) {
            if is_upload {
                drain(&mut req, DRAIN_SIGNED_OUT);
            }
            return send(&mut out, "401 Unauthorized", "application/json", b"{\"error\":\"account\"}", "");
        }
    }

    match (req.method.as_str(), path.as_str()) {
        ("GET", "/api/lib") => send_json(&mut out, &library_json(&shared.app)),
        // DotBase on the iPhone copies the IPTV channel lists.
        ("GET", "/api/iptv") => {
            let lists: Vec<Value> = shared
                .app
                .state::<crate::iptv::Iptv>()
                .export_lists()
                .into_iter()
                .map(|(name, m3u)| json!({ "name": name, "m3u": m3u }))
                .collect();
            send_json(&mut out, &json!({ "lists": lists }))
        }
        // Used by the DB Music iPhone app to check the connection and show the computer's name.
        ("GET", "/api/hello") => send_json(
            &mut out,
            // `tvApi`: DotBase TV checks it before using /api/fav, /api/plays and /t/<id> (1), and
            // /api/progress, /api/edu/flash, /api/link, /l/<id>, /api/store, video frames (2),
            // /api/tv/sync (3).
            &json!({ "app": "DotBase", "version": env!("CARGO_PKG_VERSION"), "name": host_name(), "upload": true, "tvApi": 3,
                "account": shared.app.state::<Core>().store.account().map(|a| a.0).unwrap_or_default(),
                // Every address the phone can use: home Wi-Fi first, then Tailscale (from anywhere).
                "addrs": addresses(shared.port) }),
        ),
        ("POST", "/api/upload") => upload(&mut out, &mut req, &shared.app),
        // "Play on computer" from the iPhone: these songs (first one plays), from `position` seconds.
        ("POST", "/api/play") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let roots = &shared.app.state::<Core>().roots;
            let paths: Vec<String> = body["ids"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter_map(path_of)
                .filter(|p| server::allowed(p, roots))
                .map(|p| p.to_string_lossy().to_string())
                .take(500)
                .collect();
            if paths.is_empty() {
                return send(&mut out, "404 Not Found", "application/json", b"{\"error\":\"song\"}", "");
            }
            let position = body["position"].as_f64().unwrap_or(0.0).max(0.0);
            let _ = shared.app.emit("remote-play", json!({ "paths": paths, "position": position }));
            send_json(&mut out, &json!({ "ok": true }))
        }
        // DB Music on the iPhone scanned a TV's code: accept it for this account (3 minutes, once).
        ("POST", "/api/pair/offer") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            match pair_offer(body["code"].as_str().unwrap_or("")) {
                Ok(code) => send_json(&mut out, &json!({ "ok": true, "code": code })),
                Err(e) => send(&mut out, "400 Bad Request", "application/json", json!({ "error": "code", "message": e }).to_string().as_bytes(), ""),
            }
        }
        // DB Music on the iPhone: search and download songs through this computer. Signing in to
        // Soulseek happens on the computer only.
        ("POST", "/api/nicotine") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let answer = match body["op"].as_str() {
                Some("login" | "logout") | None => Err("Do this on the computer".to_string()),
                _ => crate::nicotine::call(&shared.app, body),
            };
            match answer {
                Ok(mut v) => {
                    // The phone knows songs by id, not by where they are on this computer.
                    for d in v.get_mut("downloads").and_then(Value::as_array_mut).into_iter().flatten() {
                        let path = d.as_object_mut().and_then(|o| o.remove("path"));
                        if let Some(p) = path.as_ref().and_then(Value::as_str).filter(|p| !p.is_empty()) {
                            d["song"] = json!(id_of(p));
                        }
                    }
                    send_json(&mut out, &json!({ "ok": v }))
                }
                Err(e) => send_json(&mut out, &json!({ "error": e })),
            }
        }
        ("GET", "/api/now") => send_json(&mut out, &json!({ "now": now_json(&shared.app) })),
        // The iPhone app, about once a second: it sends what it is playing (shown in the
        // computer's player bar) and gets back what the computer plays plus queued commands.
        ("POST", "/api/sync") => {
            let phone: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            if phone.is_object() {
                let _ = shared.app.emit("phone-state", phone);
            }
            let cmds: Vec<String> = PHONE_CMDS.lock().map(|mut q| q.drain(..).collect()).unwrap_or_default();
            send_json(&mut out, &json!({ "now": now_json(&shared.app), "cmds": cmds, "tvs": tvs_json() }))
        }
        // The iPhone presses a button for a TV, or sends it a song ("takeover:<song id>:<seconds>").
        ("POST", "/api/tv/cmd") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let (id, cmd) = (body["id"].as_str().unwrap_or(""), body["cmd"].as_str().unwrap_or(""));
            if !tv_cmd_ok(cmd) {
                return send(&mut out, "400 Bad Request", "application/json", b"{\"error\":\"cmd\"}", "");
            }
            let on = TVS.lock().map(|l| l.iter().any(|(i, _, at)| i == id && at.elapsed() < TV_SEEN)).unwrap_or(false);
            if !on {
                return send(&mut out, "404 Not Found", "application/json", b"{\"error\":\"tv\"}", "");
            }
            queue_tv_cmd(id.to_string(), cmd.to_string());
            send_json(&mut out, &json!({ "ok": true }))
        }
        // A TV, every second or two: what it plays (its row in Devices), and it gets back the
        // commands pressed there.
        ("POST", "/api/tv/sync") => {
            let tv: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let id = tv["id"].as_str().unwrap_or("").to_string();
            if id.is_empty() || id.len() > 64 {
                return send(&mut out, "400 Bad Request", "application/json", b"{\"error\":\"id\"}", "");
            }
            note_tv(&id, &tv);
            let _ = shared.app.emit("tv-state", tv);
            send_json(&mut out, &json!({ "cmds": take_tv_cmds(&id) }))
        }
        ("POST", "/api/cmd") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let cmd = body["cmd"].as_str().unwrap_or("");
            let seek_ok = cmd.strip_prefix("seek:").map(|t| t.parse::<f64>().is_ok()).unwrap_or(false);
            if seek_ok || matches!(cmd, "toggle" | "next" | "prev" | "play" | "pause") {
                let _ = shared.app.emit("media-key", cmd);
            }
            send_json(&mut out, &json!({ "ok": true }))
        }
        ("POST", "/api/logout") => {
            if let (Some(s), Ok(mut set)) = (session_of(&req.cookie), shared.sessions.lock()) {
                set.remove(s);
                save_sessions(&shared.app, &set);
            }
            send(&mut out, "200 OK", "application/json", b"{}", "Set-Cookie: dbs=; Max-Age=0; Path=/\r\n")
        }
        // DotBase TV: star or unstar a song, like the star button on the computer.
        ("POST", "/api/fav") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let core = shared.app.state::<Core>();
            let Some(file) = body["id"].as_str().and_then(path_of).filter(|p| server::allowed(p, &core.roots)) else {
                return send(&mut out, "404 Not Found", "application/json", b"{\"error\":\"song\"}", "");
            };
            let file = file.to_string_lossy().to_string();
            let on = body["on"].as_bool().unwrap_or(true);
            let saved = core.store.update(|v| {
                let favs = &mut v["settings"]["favorites"];
                if !favs.is_array() {
                    *favs = json!([]);
                }
                if let Some(list) = favs.as_array_mut() {
                    list.retain(|x| x.as_str() != Some(file.as_str()));
                    if on {
                        list.push(json!(file));
                    }
                }
                favs.clone()
            });
            match saved {
                Ok(list) => {
                    let _ = shared.app.emit("remote-settings", json!({ "favorites": list }));
                    send_json(&mut out, &json!({ "ok": true, "on": on }))
                }
                Err(_) => server::simple(&mut out, "500 Internal Server Error"),
            }
        }
        // DotBase TV: listening time and finished plays, counted into the same Top and smart lists
        // as the computer. `plays` is 0 or 1, `secs` at most an hour per report, `month` "YYYY-MM".
        ("POST", "/api/plays") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let core = shared.app.state::<Core>();
            let Some(file) = body["id"].as_str().and_then(path_of).filter(|p| server::allowed(p, &core.roots)) else {
                return send(&mut out, "404 Not Found", "application/json", b"{\"error\":\"song\"}", "");
            };
            let month = body["month"].as_str().unwrap_or("");
            let month_ok = month.len() == 7 && month.bytes().enumerate().all(|(i, b)| if i == 4 { b == b'-' } else { b.is_ascii_digit() });
            if !month_ok {
                return send(&mut out, "400 Bad Request", "application/json", b"{\"error\":\"month\"}", "");
            }
            let file = file.to_string_lossy().to_string();
            let plays = body["plays"].as_u64().unwrap_or(0).min(1);
            let secs = body["secs"].as_f64().unwrap_or(0.0).clamp(0.0, 3600.0).round() as u64;
            let saved = core.store.update(|v| {
                let e = &mut v["settings"]["playStats"][file.as_str()];
                if !e.is_object() {
                    *e = json!({ "n": 0, "s": 0, "m": {} });
                }
                e["n"] = json!(e["n"].as_u64().unwrap_or(0) + plays);
                e["s"] = json!(e["s"].as_f64().unwrap_or(0.0).round() as u64 + secs);
                if plays > 0 {
                    e["l"] = json!(now_ms());
                }
                let m = &mut e["m"][month];
                if !m.is_array() {
                    *m = json!([0, 0]);
                }
                let (n0, s0) = (m[0].as_u64().unwrap_or(0), m[1].as_f64().unwrap_or(0.0).round() as u64);
                *m = json!([n0 + plays, s0 + secs]);
                e.clone()
            });
            match saved {
                Ok(entry) => {
                    let _ = shared.app.emit("remote-settings", json!({ "playStats": { file.as_str(): entry } }));
                    send_json(&mut out, &json!({ "ok": true }))
                }
                Err(_) => server::simple(&mut out, "500 Internal Server Error"),
            }
        }
        // DB Music on a phone: trades play counts with the computer. The phone sends only what it
        // counted itself; the computer keeps that as the phone's copy (replaced every time, never
        // added up twice) and answers with everything else it knows: its own counts (with its TVs)
        // and other phones' copies. Both sides then show the two added together.
        ("POST", "/api/stats") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let device: String = body["device"].as_str().unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(64).collect();
            if device.is_empty() {
                return send(&mut out, "400 Bad Request", "application/json", b"{\"error\":\"device\"}", "");
            }
            let core = shared.app.state::<Core>();
            let mut theirs = serde_json::Map::new();
            if let Some(m) = body["stats"].as_object() {
                for (id, e) in m {
                    let Some(file) = path_of(id).filter(|p| server::allowed(p, &core.roots)) else { continue };
                    theirs.insert(file.to_string_lossy().to_string(), clean_stat(e));
                }
            }
            let name: String = body["name"].as_str().unwrap_or("Phone").chars().take(60).collect();
            let saved = core.store.update(|v| {
                v["settings"]["remoteStats"][device.as_str()] = json!({ "name": name, "at": now_ms(), "stats": Value::Object(theirs) });
                (v["settings"]["playStats"].clone(), v["settings"]["remoteStats"].clone())
            });
            let Ok((own, remote)) = saved else { return server::simple(&mut out, "500 Internal Server Error") };
            let _ = shared.app.emit("remote-settings", json!({ "remoteStats": remote }));
            // Everything except this phone's own copy, by song id.
            let mut all: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
            let mut add = |path: &str, e: &Value| {
                let cur = all.entry(path.to_string()).or_insert_with(|| json!({ "n": 0, "s": 0, "m": {} }));
                add_stat(cur, e);
            };
            if let Some(m) = own.as_object() {
                for (p, e) in m { add(p, e); }
            }
            if let Some(devs) = remote.as_object() {
                for (dev, d) in devs {
                    if dev == &device { continue; }
                    if let Some(m) = d["stats"].as_object() {
                        for (p, e) in m { add(p, e); }
                    }
                }
            }
            let out_stats: serde_json::Map<String, Value> = all.into_iter().map(|(p, e)| (id_of(&p), e)).collect();
            send_json(&mut out, &json!({ "ok": true, "stats": out_stats }))
        }
        // DotBase TV: where a video was left, so TV and computer resume from the same place.
        ("POST", "/api/progress") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let core = shared.app.state::<Core>();
            let Some(file) = body["id"].as_str().and_then(path_of).filter(|p| server::allowed(p, &core.roots)) else {
                return send(&mut out, "404 Not Found", "application/json", b"{\"error\":\"video\"}", "");
            };
            let (t, d) = (body["t"].as_f64().unwrap_or(-1.0), body["d"].as_f64().unwrap_or(0.0));
            if !(t >= 0.0 && d > 0.0 && t <= d + 5.0 && d < 360_000.0) {
                return send(&mut out, "400 Bad Request", "application/json", b"{\"error\":\"time\"}", "");
            }
            let file = file.to_string_lossy().to_string();
            match core.store.set_progress(file.clone(), json!({ "t": t, "d": d })) {
                Ok(()) => {
                    let _ = shared.app.emit("remote-progress", json!({ "path": file, "t": t, "d": d, "at": now_ms() }));
                    send_json(&mut out, &json!({ "ok": true }))
                }
                Err(_) => server::simple(&mut out, "500 Internal Server Error"),
            }
        }
        // DotBase TV: one flashcard graded on the TV. The card is found by deck and index and
        // must still have the same front, so an edit on the computer in between is not overwritten.
        ("POST", "/api/edu/flash") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let (deck, index, front) = (body["deck"].as_str().unwrap_or(""), body["index"].as_u64(), body["f"].as_str());
            let (Some(index), Some(front)) = (index, front) else {
                return send(&mut out, "400 Bad Request", "application/json", b"{\"error\":\"card\"}", "");
            };
            let card = &body["card"];
            let num = |k: &str, lo: f64, hi: f64| card[k].as_f64().filter(|x| x.is_finite()).map(|x| x.clamp(lo, hi));
            let new_seen = body["newSeen"].as_bool().unwrap_or(false);
            let day = chrono_day();
            let core = shared.app.state::<Core>();
            let saved = core.store.update(|v| {
                let decks = v["settings"]["flash"]["decks"].as_array_mut()?;
                let c = decks.iter_mut().find(|d| d["id"].as_str() == Some(deck))?["cards"].get_mut(index as usize)?;
                if c["f"].as_str() != Some(front) || !c.is_object() {
                    return None;
                }
                for (k, lo, hi) in [("ef", 1.3, 5.0), ("ivl", 0.0, 36500.0), ("due", 0.0, 1e14), ("reps", 0.0, 1e6), ("lapses", 0.0, 1e6)] {
                    if let Some(x) = num(k, lo, hi) {
                        c[k] = if matches!(k, "ef") { json!(x) } else { json!(x.round() as u64) };
                    }
                }
                c["seen"] = json!(1);
                if new_seen {
                    let ns = &mut v["settings"]["flashNewSeen"];
                    let n = ns[day.as_str()].as_u64().unwrap_or(0) + 1;
                    *ns = json!({ day.as_str(): n });
                }
                Some((v["settings"]["flash"].clone(), v["settings"]["flashNewSeen"].clone()))
            });
            match saved {
                Ok(Some((flash, seen))) => {
                    let _ = shared.app.emit("remote-settings", json!({ "flash": flash, "flashNewSeen": seen }));
                    send_json(&mut out, &json!({ "ok": true }))
                }
                Ok(None) => send(&mut out, "409 Conflict", "application/json", b"{\"error\":\"changed\"}", ""),
                Err(_) => server::simple(&mut out, "500 Internal Server Error"),
            }
        }
        // DotBase TV: the pages saved in Link, without Secret (never sent, locked or not).
        ("GET", "/api/link") => {
            let link = shared.app.state::<crate::link::LinkState>();
            send_json(&mut out, &link.tv_library())
        }
        ("GET", p) if p.starts_with("/l/") => {
            let link = shared.app.state::<crate::link::LinkState>();
            match link.tv_page(&p[3..]) {
                Some(html) => send(&mut out, "200 OK", "text/html; charset=utf-8", &html, "Cache-Control: no-store\r\n"),
                None => server::simple(&mut out, "404 Not Found"),
            }
        }
        // DotBase TV: the Store's TV apps, and a request to install, update or remove one. The
        // computer does the work (download, sdb), as if the button were pressed in its Store, and
        // only for the TV set in Store → Samsung TV.
        ("GET", "/api/store") => {
            let st = shared.app.state::<crate::appstore::AppStore>();
            let mut v = st.tv_catalog();
            v["thisTv"] = json!(st.is_store_tv(&addr.ip().to_string()));
            send_json(&mut out, &v)
        }
        ("POST", "/api/store/tv") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let st = shared.app.state::<crate::appstore::AppStore>();
            if !st.is_store_tv(&addr.ip().to_string()) {
                return send(&mut out, "403 Forbidden", "application/json", b"{\"error\":\"tv\"}", "");
            }
            let id = body["id"].as_str().unwrap_or("");
            let action = match body["action"].as_str() {
                Some("remove") => "remove",
                _ => "install",
            };
            if !st.tv_catalog_has(id) {
                return send(&mut out, "404 Not Found", "application/json", b"{\"error\":\"app\"}", "");
            }
            let _ = shared.app.emit("tv-store-request", json!({ "id": id, "action": action }));
            send_json(&mut out, &json!({ "ok": true }))
        }
        // DotBase TV: a small JPEG of a cover or photo (`?w=` pixels wide, 400 by default). The
        // 2019 TV is slow with full-size covers. Without ffmpeg the original file is sent.
        ("GET" | "HEAD", p) if p.starts_with("/t/") => {
            let Some(file) = path_of(&percent_decode(&p[3..])) else {
                return server::simple(&mut out, "404 Not Found");
            };
            let core = shared.app.state::<Core>();
            if !server::allowed(&file, &core.roots) {
                return server::simple(&mut out, "403 Forbidden");
            }
            let width = query_param(&req.target, "w").and_then(|w| w.parse::<u32>().ok()).unwrap_or(400).clamp(96, 1280);
            let small = tv_thumb(&core, &file, width);
            server::serve_file(&mut out, small.as_deref().unwrap_or(file.as_path()), req.range.as_deref(), req.method == "HEAD")
        }
        ("GET" | "HEAD", p) if p.starts_with("/m/") => {
            let Some(file) = path_of(&percent_decode(&p[3..])) else {
                return server::simple(&mut out, "404 Not Found");
            };
            let roots = &shared.app.state::<Core>().roots;
            if !server::allowed(&file, roots) {
                return server::simple(&mut out, "403 Forbidden");
            }
            server::serve_file(&mut out, &file, req.range.as_deref(), req.method == "HEAD")
        }
        // ---- Profile sync (profile.rs): the phone signed in to this profile runs it. ----
        ("POST", "/api/profile/yt") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let core = shared.app.state::<Core>();
            let merged = core.store.update(|v| {
                let (items, gone) = crate::profile::yt_merge(&v["yt"], &v["settings"]["ytGone"], &body["yt"], &body["gone"]);
                v["yt"] = items.clone();
                v["settings"]["ytGone"] = gone.clone();
                json!({ "yt": items, "gone": gone })
            });
            match merged {
                Ok(m) => {
                    let _ = shared.app.emit("profile-synced", json!({ "yt": m["yt"], "ytGone": m["gone"] }));
                    send_json(&mut out, &m)
                }
                Err(_) => server::simple(&mut out, "500 Internal Server Error"),
            }
        }
        // Map pins, Wiki bookmarks and history (dotos.rs): newest change wins, both ways.
        ("POST", "/api/profile/items") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            match crate::dotos::items_take(&shared.app, &body) {
                Ok(v) => send_json(&mut out, &v),
                Err(_) => server::simple(&mut out, "500 Internal Server Error"),
            }
        }
        ("POST", "/api/profile/link") => {
            let link = shared.app.state::<crate::link::LinkState>();
            let theirs: crate::link::sync::Snapshot = serde_json::from_slice(&req.body).unwrap_or_default();
            match link.sync_merge(&theirs) {
                Ok(plan) => {
                    let _ = shared.app.emit("link-changed", ());
                    send_json(&mut out, &json!({ "snapshot": link.sync_snapshot(), "want": plan.fetch }))
                }
                Err(e) => send_json(&mut out, &json!({ "error": e })),
            }
        }
        ("GET", p) if p.starts_with("/api/profile/page/") => {
            let link = shared.app.state::<crate::link::LinkState>();
            match link.sync_page(&p["/api/profile/page/".len()..]) {
                Some((page, html)) => send_json(&mut out, &json!({ "page": page, "html": base64::engine::general_purpose::STANDARD.encode(html) })),
                None => server::simple(&mut out, "404 Not Found"),
            }
        }
        ("POST", "/api/profile/page") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let link = shared.app.state::<crate::link::LinkState>();
            let html = base64::engine::general_purpose::STANDARD.decode(body["html"].as_str().unwrap_or("")).unwrap_or_default();
            let res = serde_json::from_value(body["page"].clone()).map_err(|e| e.to_string()).and_then(|page| link.sync_add_page(page, &html));
            if res.is_ok() {
                let _ = shared.app.emit("link-changed", ());
            }
            send_json(&mut out, &json!({ "ok": res.is_ok(), "error": res.err() }))
        }
        ("GET", "/api/profile/vault") => {
            let link = shared.app.state::<crate::link::LinkState>();
            send_json(&mut out, &link.vault_export())
        }
        ("GET", p) if p.starts_with("/api/profile/lock/") => {
            let link = shared.app.state::<crate::link::LinkState>();
            match link.lock_bytes(&p["/api/profile/lock/".len()..]) {
                Some(b) => send(&mut out, "200 OK", "application/octet-stream", &b, ""),
                None => server::simple(&mut out, "404 Not Found"),
            }
        }
        ("POST", "/api/profile/vault") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let link = shared.app.state::<crate::link::LinkState>();
            let idx = body["idx"].as_str().and_then(|i| base64::engine::general_purpose::STANDARD.decode(i).ok());
            let res = link.vault_receive(body["header"].as_str(), idx.as_deref());
            if res.is_ok() {
                let _ = shared.app.emit("link-changed", ());
            }
            send_json(&mut out, &json!({ "ok": res.is_ok(), "error": res.err() }))
        }
        ("POST", "/api/profile/lock") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let link = shared.app.state::<crate::link::LinkState>();
            let data = base64::engine::general_purpose::STANDARD.decode(body["data"].as_str().unwrap_or("")).unwrap_or_default();
            let res = link.vault_receive_lock(body["id"].as_str().unwrap_or(""), &data);
            send_json(&mut out, &json!({ "ok": res.is_ok(), "error": res.err() }))
        }
        ("POST", "/api/profile/iptv") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let iptv = shared.app.state::<crate::iptv::Iptv>();
            match iptv.sync_apply(&body) {
                Ok(want) => {
                    let _ = shared.app.emit("iptv-changed", ());
                    send_json(&mut out, &json!({ "info": iptv.sync_info(), "want": want }))
                }
                Err(e) => send_json(&mut out, &json!({ "error": e })),
            }
        }
        ("POST", "/api/profile/iptv/get") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let iptv = shared.app.state::<crate::iptv::Iptv>();
            match iptv.export_named(body["name"].as_str().unwrap_or("")) {
                Some((name, url, m3u)) => send_json(&mut out, &json!({ "name": name, "url": url, "m3u": m3u })),
                None => server::simple(&mut out, "404 Not Found"),
            }
        }
        ("POST", "/api/profile/iptv/list") => {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let iptv = shared.app.state::<crate::iptv::Iptv>();
            let res = iptv.import_named(body["name"].as_str().unwrap_or(""), body["url"].as_str().unwrap_or(""), body["m3u"].as_str().unwrap_or(""));
            if matches!(res, Ok(true)) {
                let _ = shared.app.emit("iptv-changed", ());
            }
            send_json(&mut out, &json!({ "ok": res.is_ok(), "added": matches!(res, Ok(true)), "error": res.err() }))
        }
        // DB Music's Profile page: the phone signed in to this profile shows its name and picture.
        // `avatar` changes whenever the picture does (save_image makes a new file name each time).
        ("GET", "/api/profile/me") => {
            let (name, email, avatar) = shared.app.state::<Core>().store.profile_card().unwrap_or_default();
            let id = std::path::Path::new(&avatar).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
            send_json(&mut out, &json!({ "name": name, "email": email, "avatar": id }))
        }
        ("GET", "/api/profile/avatar") => {
            let core = shared.app.state::<Core>();
            let (_, _, avatar) = core.store.profile_card().unwrap_or_default();
            let file = std::path::PathBuf::from(&avatar);
            // Only the picture DotBase saved itself, from its own images folder.
            if avatar.is_empty() || !file.starts_with(&core.images) {
                return server::simple(&mut out, "404 Not Found");
            }
            server::serve_file(&mut out, &file, None, false)
        }
        _ => server::simple(&mut out, "404 Not Found"),
    }
}

/// Last reported (song, position) and when it arrived, so the position can be moved on
/// between reports (the window only reports on play / pause / seek and every few seconds).
static LAST_POS: Mutex<Option<(String, f64, Instant)>> = Mutex::new(None);

fn now_json(app: &AppHandle) -> Value {
    let np = app.state::<NowPlaying>();
    let now = np.last.lock().ok().and_then(|t| t.clone());
    match now {
        Some(t) => {
            let key = format!("{}\u{1}{}", t.title, t.artist);
            let mut pos = t.position;
            if let Ok(mut last) = LAST_POS.lock() {
                let same = matches!(&*last, Some((k, p, _)) if *k == key && (*p - t.position).abs() < 0.001);
                if !same {
                    *last = Some((key, t.position, Instant::now()));
                } else if t.playing {
                    if let Some((_, p, at)) = &*last {
                        pos = p + at.elapsed().as_secs_f64();
                    }
                }
            }
            if t.duration > 0.0 {
                pos = pos.min(t.duration);
            }
            json!({
            "title": t.title, "artist": t.artist, "album": t.album, "kind": t.kind,
            "playing": t.playing, "position": pos, "duration": t.duration,
            "cover": if t.cover.is_empty() { Value::Null } else { json!(id_of(&t.cover)) },
            })
        }
        None => Value::Null,
    }
}

/// Cached in `<cache>/thumbs-tv/`, one file per picture, change time and width.
fn tv_thumb(core: &Core, file: &std::path::Path, width: u32) -> Option<PathBuf> {
    let mtime = std::fs::metadata(file).ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
    let dir = core.cache.join("thumbs-tv");
    let key = cache_key(&file.to_string_lossy(), mtime);
    let out = dir.join(format!("{key}-{width}.jpg"));
    if out.is_file() {
        return Some(out);
    }
    let _one_at_a_time = core.thumb_lock.lock().ok()?;
    if out.is_file() {
        return Some(out);
    }
    std::fs::create_dir_all(&dir).ok()?;
    let part = dir.join(format!("{key}-{width}.part.jpg"));
    let ext = file.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let video = matches!(ext.as_str(), "mp4" | "m4v" | "mkv" | "avi" | "mov" | "webm" | "ts" | "wmv" | "flv" | "mpg" | "mpeg");
    let made = if video { crate::ffmpeg::video_frame(file, &part, width) } else { crate::ffmpeg::scale_image(file, &part, width) };
    if !made {
        let _ = std::fs::remove_file(&part);
        return None;
    }
    std::fs::rename(&part, &out).ok()?;
    Some(out)
}

/// Today as "YYYY-MM-DD" in local time, the key DotBase Edu counts new flashcards under.
fn chrono_day() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let local = secs + local_offset_secs();
    let days = local.div_euclid(86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(unix)]
fn local_offset_secs() -> i64 {
    crate::util::cmd("date")
        .arg("+%z")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|z| {
            let z = z.trim();
            let sign = if z.starts_with('-') { -1 } else { 1 };
            let n: i64 = z.trim_start_matches(['+', '-']).parse().ok()?;
            Some(sign * ((n / 100) * 3600 + (n % 100) * 60))
        })
        .unwrap_or(0)
}

#[cfg(not(unix))]
fn local_offset_secs() -> i64 {
    0
}

pub(crate) fn host_name() -> String {
    std::env::var("HOSTNAME")
        .ok()
        .or_else(|| std::env::var("COMPUTERNAME").ok())
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Computer".into())
}

fn query_param(target: &str, key: &str) -> Option<String> {
    let q = target.split_once('?')?.1;
    q.split('&')
        .filter_map(|kv| kv.split_once('='))
        .find(|(k, _)| *k == key)
        .map(|(_, v)| percent_decode(&v.replace('+', " ")))
}

/// Keeps a file or folder name safe: no path separators, no "..", no control characters.
fn clean_name(s: &str) -> String {
    let t: String = s
        .chars()
        .map(|c| if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
        .collect();
    let t = t.trim().trim_matches('.').trim().to_string();
    t.chars().take(150).collect()
}

/// Reads and drops what is left of an upload's body, up to `max` bytes.
fn drain(req: &mut Request, max: u64) {
    let _ = req.reader.get_ref().set_read_timeout(Some(Duration::from_secs(15)));
    let left = req.length.min(max);
    let _ = io::copy(&mut (&mut req.reader).take(left), &mut io::sink());
}

/// A signed-out phone gets its 401 (and signs in again) instead of a reset connection.
const DRAIN_SIGNED_OUT: u64 = 64 * 1024 * 1024;

/// POST /api/upload?name=Song.mp3[&dir=Artist/Album] — a song sent from the phone.
/// Saved under <library>/Music/From iPhone/…; an existing file is never overwritten.
fn upload(out: &mut TcpStream, req: &mut Request, app: &AppHandle) -> io::Result<()> {
    let name = clean_name(&query_param(&req.target, "name").unwrap_or_default());
    let ext = std::path::Path::new(&name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_ascii_lowercase()))
        .unwrap_or_default();
    let allowed_ext = [".mp3", ".m4a", ".aac", ".flac", ".wav", ".ogg", ".opus", ".aif", ".aiff", ".alac", ".lrc", ".txt", ".jpg", ".png"];
    if name.is_empty() || !allowed_ext.contains(&ext.as_str()) {
        return send(out, "400 Bad Request", "application/json", b"{\"error\":\"type\"}", "");
    }
    if req.length == 0 || req.length > MAX_UPLOAD {
        return send(out, "413 Payload Too Large", "application/json", b"{\"error\":\"size\"}", "");
    }
    let core = app.state::<Core>();
    let Ok(root) = core.store.root() else { return server::simple(out, "500 Internal Server Error") };
    if root.as_os_str().is_empty() {
        return server::simple(out, "500 Internal Server Error");
    }
    let mut dir = root.join("Music").join("From iPhone");
    if let Some(sub) = query_param(&req.target, "dir") {
        for part in sub.split('/').map(clean_name).filter(|p| !p.is_empty()).take(3) {
            dir.push(part);
        }
    }
    let dest = dir.join(&name);
    if dest.exists() {
        // Already there. Take the rest of the request first: answering and closing while the
        // phone is still sending resets the connection, and the phone sees a failed upload.
        drain(req, MAX_UPLOAD);
        return send_json(out, &json!({ "ok": true, "exists": true, "id": id_of(&dest.to_string_lossy()) }));
    }
    std::fs::create_dir_all(&dir)?;
    let part = dir.join(format!(".{name}.part"));
    let _ = req.reader.get_ref().set_read_timeout(Some(Duration::from_secs(60)));
    let result = (|| -> io::Result<u64> {
        let mut f = std::fs::File::create(&part)?;
        let n = io::copy(&mut (&mut req.reader).take(req.length), &mut f)?;
        f.sync_all()?;
        Ok(n)
    })();
    match result {
        Ok(n) if n == req.length => {
            std::fs::rename(&part, &dest)?;
            // The id tells the phone which song this is, whatever its tags or merged artist say.
            send_json(out, &json!({ "ok": true, "id": id_of(&dest.to_string_lossy()) }))
        }
        _ => {
            let _ = std::fs::remove_file(&part);
            send(out, "400 Bad Request", "application/json", b"{\"error\":\"incomplete\"}", "")
        }
    }
}

fn login(out: &mut TcpStream, addr: SocketAddr, shared: &Shared, body: &[u8]) -> io::Result<()> {
    let ip = addr.ip();
    if let Ok(f) = shared.failures.lock() {
        if let Some((n, at)) = f.get(&ip) {
            if *n >= 5 && at.elapsed() < Duration::from_secs(60) {
                return send(out, "429 Too Many Requests", "application/json", b"{\"error\":\"wait\"}", "");
            }
        }
    }
    let body: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    // Either the computer's account (DB Music app) or the PIN (browser remote page).
    let mut account_hash = String::new();
    let ok = if let Some(name) = body["account"].as_str() {
        let (acc, hash) = shared.app.state::<Core>().store.account().unwrap_or_default();
        if hash.is_empty() {
            return send(out, "409 Conflict", "application/json", b"{\"error\":\"nopassword\"}", "");
        }
        let pass = body["password"].as_str().unwrap_or("");
        let good = name.trim().to_lowercase() == acc.to_lowercase() && verify_password(pass, &hash);
        if good {
            account_hash = hash;
        }
        good
    } else {
        same(body["pin"].as_str().unwrap_or("").trim(), &shared.pin)
    };
    if !ok {
        if let Ok(mut f) = shared.failures.lock() {
            let e = f.entry(ip).or_insert((0, Instant::now()));
            if e.1.elapsed() > Duration::from_secs(60) {
                *e = (0, Instant::now());
            }
            e.0 += 1;
            e.1 = Instant::now();
        }
        let what: &[u8] = if body["account"].is_string() { b"{\"error\":\"account\"}" } else { b"{\"error\":\"pin\"}" };
        return send(out, "403 Forbidden", "application/json", what, "");
    }
    if let Ok(mut f) = shared.failures.lock() {
        f.remove(&ip);
    }
    let token = random_hex(24).unwrap_or_default();
    if token.is_empty() {
        return server::simple(out, "500 Internal Server Error");
    }
    if let Ok(mut s) = shared.sessions.lock() {
        s.insert(token.clone(), account_hash);
        save_sessions(&shared.app, &s);
    }
    let cookie = format!("Set-Cookie: dbs={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000\r\n");
    // Only the TV app asks for the token in the body; the browser page keeps the HttpOnly cookie.
    let reply = if body["token"].as_bool() == Some(true) { json!({ "ok": true, "token": token }) } else { json!({ "ok": true }) };
    send(out, "200 OK", "application/json", reply.to_string().as_bytes(), &cookie)
}

/// Checks a password against the profile's `pbkdf2-sha256$rounds$salt$hex` hash.
fn verify_password(password: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split('$').collect();
    let [kind, rounds, salt, hex] = parts[..] else { return false };
    let Ok(rounds) = rounds.parse::<u32>() else { return false };
    if kind != "pbkdf2-sha256" || rounds == 0 || rounds > 5_000_000 {
        return false;
    }
    let mut out = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<sha2::Sha256>(password.as_bytes(), salt.as_bytes(), rounds, &mut out);
    same(&crate::util::to_hex(&out), hex)
}

fn library_json(app: &AppHandle) -> Value {
    let core = app.state::<Core>();
    let Ok(root) = core.store.root() else { return json!({}) };
    let covers = core.cache.join("covers");
    let settings = core.store.public_state().map(|s| s["settings"].clone()).unwrap_or(Value::Null);
    let aliases = &settings["artistAliases"];
    let favs: HashSet<&str> = settings["favorites"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let edits = &settings["trackEdits"];

    let music: Vec<Value> = library::scan(&root, "music", &covers, &core.tags)
        .into_iter()
        .map(|t| {
            let p = t["path"].as_str().unwrap_or("").to_string();
            let e = &edits[&p];
            let mut artist = e["artist"].as_str().or(t["artist"].as_str()).unwrap_or("").to_string();
            for _ in 0..10 {
                match aliases[&artist].as_str() {
                    Some(to) => artist = to.to_string(),
                    None => break,
                }
            }
            let file = std::path::Path::new(&p);
            // Sidecar lyrics (same name, .lrc) so the phone can download them too.
            let lrc = ["lrc", "LRC"].iter().map(|x| file.with_extension(x)).find(|f| f.is_file());
            let size = std::fs::metadata(file).map(|m| m.len()).unwrap_or(0);
            json!({
                "id": id_of(&p),
                "title": e["title"].as_str().or(t["title"].as_str()).unwrap_or(""),
                "artist": artist,
                "album": e["album"].as_str().or(t["album"].as_str()).unwrap_or(""),
                "duration": t["duration"],
                "cover": t["cover"].as_str().map(id_of),
                "ok": PLAYABLE.contains(&t["ext"].as_str().unwrap_or("")),
                "file": file.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                "size": size,
                "lrc": lrc.map(|f| id_of(&f.to_string_lossy())),
                "fav": favs.contains(p.as_str()),
                // DotBase TV: Top, smart lists and "Recently added" need these.
                "added": t["mtime"],
                "stats": settings["playStats"][p.as_str()],
            })
        })
        .collect();
    let mut videos = Vec::new();
    for cat in ["tv", "edu"] {
        for v in library::scan(&root, cat, &covers, &core.tags) {
            if v["type"] != "video" {
                continue;
            }
            let parts: Vec<&str> = v["parts"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            let group = match (cat, parts.first().copied()) {
                ("tv", Some("Series")) => parts.get(1).copied().unwrap_or("Series").to_string(),
                ("tv", Some(s)) => s.to_string(),
                ("tv", None) => "Movies".to_string(),
                _ => parts.first().copied().unwrap_or("Edu").to_string(),
            };
            let vp = v["path"].as_str().unwrap_or("");
            let subs: Vec<Value> = library::subtitles(std::path::Path::new(vp))
                .into_iter()
                .filter_map(|s| {
                    let sp = s["path"].as_str()?;
                    let file = std::path::Path::new(sp).file_name()?.to_string_lossy().to_string();
                    Some(json!({ "id": id_of(sp), "file": file, "lang": s["lang"], "label": s["label"] }))
                })
                .collect();
            videos.push(json!({
                // DotBase TV (tvApi 2): folders under TV/ or Edu/, poster, subtitles, date.
                "parts": v["parts"],
                "poster": v["poster"].as_str().map(id_of),
                "subs": subs,
                "mtime": v["mtime"],
                "id": id_of(vp),
                "name": v["name"],
                "cat": cat,
                "group": group,
                "ok": PLAYABLE.contains(&v["ext"].as_str().unwrap_or("")),
                "ext": v["ext"],
                "size": v["size"],
                "file": std::path::Path::new(vp).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            }));
        }
    }
    // Playlists as lists of song ids, so the phone can rebuild them.
    let state = core.store.public_state().unwrap_or(Value::Null);
    let playlists: Vec<Value> = state["playlists"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|p| {
            let tracks: Vec<String> = p["tracks"].as_array().into_iter().flatten().filter_map(Value::as_str).map(id_of).collect();
            json!({ "id": p["id"], "name": p["name"], "tracks": tracks })
        })
        .collect();
    // Photos and videos of Media, for DotBase on the iPhone.
    let photos: Vec<Value> = library::scan(&root, "photos", &covers, &core.tags)
        .into_iter()
        .map(|p| {
            let pp = p["path"].as_str().unwrap_or("");
            json!({
                "id": id_of(pp),
                "name": p["name"],
                "type": p["type"],
                "ext": p["ext"],
                "size": p["size"],
                "file": std::path::Path::new(pp).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                "mtime": p["mtime"],
            })
        })
        .collect();
    // DotBase TV (tvApi 2): film/series details, where each video was left (by id), the place
    // Star uses, and the flashcard decks.
    let progress: serde_json::Map<String, Value> = state["progress"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, p)| p["d"].as_f64().unwrap_or(0.0) > 0.0)
        .map(|(path, p)| (id_of(path), p.clone()))
        .collect();
    let place = match (settings["lat"].as_f64().or_else(|| settings["lat"].as_str().and_then(|x| x.parse().ok())),
                       settings["lon"].as_f64().or_else(|| settings["lon"].as_str().and_then(|x| x.parse().ok()))) {
        (Some(lat), Some(lon)) => json!({ "lat": lat, "lon": lon, "city": settings["city"] }),
        _ => Value::Null,
    };
    json!({
        "music": music, "videos": videos, "photos": photos, "playlists": playlists,
        "tmdb": settings["tmdb"], "progress": progress, "place": place,
        "flash": { "decks": settings["flash"]["decks"], "newPerDay": settings["flashNewPerDay"], "newSeen": settings["flashNewSeen"] },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tv_commands_go_to_their_tv_once() {
        super::queue_tv_cmd("tv-a".into(), "toggle".into());
        super::queue_tv_cmd("tv-b".into(), "next".into());
        super::queue_tv_cmd("tv-a".into(), "seek:10".into());
        super::queue_tv_cmd("tv-a".into(), "seek:42".into());
        assert_eq!(super::take_tv_cmds("tv-a"), vec!["toggle", "seek:42"]);
        assert!(super::take_tv_cmds("tv-a").is_empty());
        assert_eq!(super::take_tv_cmds("tv-b"), vec!["next"]);
    }

    #[test]
    fn iphone_sees_tvs_and_sends_to_them() {
        note_tv("tv-1", &json!({ "id": "tv-1", "name": "Samsung TV", "active": true, "playing": true, "title": "Run" }));
        note_tv("tv-1", &json!({ "id": "tv-1", "name": "Samsung TV", "active": true, "playing": false, "title": "Run" }));
        let list = tvs_json();
        let mine: Vec<&Value> = list.as_array().unwrap().iter().filter(|t| t["id"] == "tv-1").collect();
        assert_eq!(mine.len(), 1);
        assert_eq!(mine[0]["playing"], false);
        assert!(tv_cmd_ok("toggle"));
        assert!(tv_cmd_ok(&format!("takeover:{}:12.5", id_of("/home/a/Müzik/x.mp3"))));
        assert!(!tv_cmd_ok("takeover::1"));
        assert!(!tv_cmd_ok("takeover:abc:NaN"));
        assert!(!tv_cmd_ok("handoff"));
    }

    #[test]
    fn helpers() {
        assert_eq!(session_of("a=1; dbs=xyz; b=2"), Some("xyz"));
        assert_eq!(session_of("a=1"), None);
        // Android (java.net.CookieManager) sends Max-Age cookies in the RFC 2965 form.
        assert_eq!(session_of("$Version=\"1\"; dbs=\"0a1b2c\";$Path=\"/\";$Domain=\"192.168.1.30\""), Some("0a1b2c"));
        assert_eq!(session_of("dbs=\"\""), None);
        assert_eq!(query_param("/m/abc?s=f00d&x=1", "s").as_deref(), Some("f00d"));
        assert_eq!(query_param("/m/abc?x=1#s=2", "s"), None);
        assert_eq!(query_param("/m/abc", "s"), None);
        assert!(same("123456", "123456"));
        assert!(!same("123456", "123457"));
        assert!(!same("12345", "123456"));
        let p = "/home/ü/Müzik/şarkı.mp3";
        assert_eq!(path_of(&id_of(p)).unwrap(), PathBuf::from(p));
        let pin = new_pin().unwrap();
        assert!(pin.len() == 6 && pin.chars().all(|c| c.is_ascii_digit()));
        assert!(qr_svg("http://192.168.1.5:8765").contains("<svg"));
    }
}
