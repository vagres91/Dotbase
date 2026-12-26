//! Snap apps in the DotBase Store. Everything goes through snapd's own REST API on its local
//! socket: searching and listing need no rights, and for install / update / remove snapd asks for
//! the password itself (polkit), so DotBase never runs as root for them.
//! Systems without snapd (or that are not Linux) only get `supported` / `ready` = false.

use crate::{
    appstore::{blocking, run_root, tail, which},
    util::{err, Res},
};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    path::Path,
    process::Stdio,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

const SOCKET: &str = "/run/snapd.socket";
/// Reading: `find` waits for the Snap Store. Changing: the password window may stay open a while.
const READ_SECS: u64 = 60;
const ASK_SECS: u64 = 600;
/// Updating snapd itself restarts it; the running change goes on after that.
const RESTART_SECS: u64 = 120;

/// An error answer of snapd: its machine-readable kind and the message.
#[derive(Debug, PartialEq)]
struct Fail {
    kind: String,
    message: String,
}

impl Fail {
    fn new(kind: &str, message: impl std::fmt::Display) -> Self {
        Self { kind: kind.into(), message: message.to_string() }
    }
}

impl From<Fail> for String {
    fn from(f: Fail) -> String {
        f.message
    }
}

// ---------------------------------------------------------------------------------------------
// The socket

#[cfg(target_os = "linux")]
fn exchange(socket: &str, request: &[u8], secs: u64) -> std::io::Result<Vec<u8>> {
    let mut s = std::os::unix::net::UnixStream::connect(socket)?;
    s.set_read_timeout(Some(Duration::from_secs(secs)))?;
    s.set_write_timeout(Some(Duration::from_secs(10)))?;
    s.write_all(request)?;
    let mut data = Vec::new();
    s.take(32 << 20).read_to_end(&mut data)?;
    Ok(data)
}

#[cfg(not(target_os = "linux"))]
fn exchange(_: &str, _: &[u8], _: u64) -> std::io::Result<Vec<u8>> {
    Err(std::io::ErrorKind::Unsupported.into())
}

/// One request, answered as (status, content type, body). HTTP/1.0, so the answer is never
/// chunked and ends when snapd closes the connection.
fn raw(socket: &str, method: &str, path: &str, body: Option<&Value>, secs: u64) -> Result<(u16, String, Vec<u8>), Fail> {
    let body = body.map(Value::to_string).unwrap_or_default();
    let request = format!(
        "{method} {path} HTTP/1.0\r\nHost: localhost\r\nX-Allow-Interaction: true\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    let data = exchange(socket, request.as_bytes(), secs).map_err(|e| Fail::new("no-snapd", format!("snapd doesn't answer: {e}")))?;
    let cut = data.windows(4).position(|w| w == b"\r\n\r\n").ok_or_else(|| Fail::new("no-snapd", "snapd closed the connection"))?;
    let head = String::from_utf8_lossy(&data[..cut]).to_string();
    let status = head.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
    let mime = head
        .lines()
        .filter_map(|l| l.split_once(':'))
        .find(|(k, _)| k.eq_ignore_ascii_case("content-type"))
        .map(|(_, v)| v.split(';').next().unwrap_or("").trim().to_ascii_lowercase())
        .unwrap_or_default();
    Ok((status, mime, data[cut + 4..].to_vec()))
}

/// The whole JSON answer (`result`, and `change` for work that goes on in the background).
fn call(socket: &str, method: &str, path: &str, body: Option<&Value>, secs: u64) -> Result<Value, Fail> {
    let (_, _, data) = raw(socket, method, path, body, secs)?;
    let v: Value = serde_json::from_slice(&data).map_err(|_| Fail::new("bad-data", "snapd sent an unexpected answer"))?;
    if v["type"] == "error" {
        let r = &v["result"];
        return Err(Fail::new(r["kind"].as_str().unwrap_or(""), r["message"].as_str().unwrap_or("snapd refused this")));
    }
    Ok(v)
}

fn get(socket: &str, path: &str) -> Result<Value, Fail> {
    call(socket, "GET", path, None, READ_SECS).map(|mut v| v["result"].take())
}

fn query(pairs: &[(&str, &str)]) -> String {
    url::form_urlencoded::Serializer::new(String::new()).extend_pairs(pairs).finish()
}

/// `name`, or `name_key` for a second copy of the same snap.
fn valid_snap(n: &str) -> bool {
    !n.is_empty() && n.len() <= 60 && !n.starts_with('-') && n.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

// ---------------------------------------------------------------------------------------------
// What the page gets

fn slim(s: &Value) -> Value {
    let shots: Vec<&Value> = s["media"].as_array().into_iter().flatten().filter(|m| m["type"] == "screenshot").map(|m| &m["url"]).take(6).collect();
    let icon = s["icon"].as_str().filter(|i| i.starts_with("https://")).or_else(|| {
        s["media"].as_array().into_iter().flatten().find(|m| m["type"] == "icon").and_then(|m| m["url"].as_str())
    });
    json!({
        "name": s["name"],
        "title": s["title"].as_str().filter(|t| !t.is_empty()).or(s["name"].as_str()),
        "summary": s["summary"], "description": s["description"],
        "publisher": s["publisher"]["display-name"], "validation": s["publisher"]["validation"],
        "version": s["version"], "revision": s["revision"], "channel": s["channel"], "license": s["license"],
        "size": s["download-size"].as_u64().or(s["installed-size"].as_u64()),
        "classic": s["confinement"] == "classic",
        "icon": icon, "shots": shots,
        "open": open_app(s),
    })
}

/// The app to start: the one named like the snap, else the first one with a window.
fn open_app(s: &Value) -> Option<String> {
    let windows: Vec<&str> = s["apps"]
        .as_array()?
        .iter()
        .filter(|a| a["desktop-file"].is_string() && !a["daemon"].is_string())
        .filter_map(|a| a["name"].as_str())
        .collect();
    windows.iter().find(|n| Some(**n) == s["name"].as_str()).or(windows.first()).map(|n| n.to_string())
}

/// Apps only: bases, snapd itself and the like stay out, and so do paid snaps (they need an account).
fn app_list(result: &Value) -> Vec<&Value> {
    result
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| s["type"] == "app" && s["status"] != "priced" && s["name"].as_str().map_or(false, valid_snap))
        .collect()
}

/// Icon of an installed snap (snapd serves it), as a data: URL.
fn local_icon(socket: &str, name: &str) -> Option<String> {
    use base64::Engine;
    let (status, mime, data) = raw(socket, "GET", &format!("/v2/icons/{name}/icon"), None, 10).ok()?;
    let mime = if mime.starts_with("image/") {
        mime
    } else if data.windows(4).take(1024).any(|w| w == b"<svg") {
        "image/svg+xml".into()
    } else {
        return None;
    };
    (status == 200 && data.len() <= 2 << 20).then(|| format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(data)))
}

fn installed(socket: &str) -> Result<Vec<Value>, Fail> {
    let result = get(socket, "/v2/snaps")?;
    Ok(app_list(&result)
        .into_iter()
        .map(|s| {
            let mut x = slim(s);
            if let Some(i) = s["name"].as_str().and_then(|n| local_icon(socket, n)) {
                x["icon"] = json!(i);
            }
            x
        })
        .collect())
}

// ---------------------------------------------------------------------------------------------
// Install, update, remove

/// Bytes loaded so far over all downloads of a change (an app often brings its base with it).
fn downloaded(change: &Value) -> Option<(u64, u64)> {
    let tasks: Vec<&Value> = change["tasks"].as_array()?.iter().filter(|t| t["kind"] == "download-snap").collect();
    if tasks.is_empty() || tasks.iter().all(|t| t["status"] == "Done") {
        return None;
    }
    // A task without real numbers yet says 0 or 1 of 1.
    let sized = tasks.iter().map(|t| &t["progress"]).filter(|p| p["total"].as_u64().unwrap_or(0) > 1);
    Some(sized.fold((0, 0), |(d, n), p| (d + p["done"].as_u64().unwrap_or(0), n + p["total"].as_u64().unwrap_or(0))))
}

/// snapd's error without its "cannot perform the following tasks:" line, so the cause comes first.
fn reason(text: &str) -> String {
    let lines: Vec<&str> = text.lines().filter(|l| !l.starts_with("cannot perform the following tasks")).map(|l| l.trim_start_matches("- ")).collect();
    tail(&lines.join("\n"), 6)
}

fn follow(socket: &str, id: &str, mut progress: impl FnMut(Value)) -> Result<(), Fail> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(Fail::new("bad-data", "snapd sent an unexpected answer"));
    }
    let mut seen = Instant::now();
    loop {
        match get(socket, &format!("/v2/changes/{id}")) {
            Ok(c) => {
                seen = Instant::now();
                if c["ready"] == true {
                    return match c["status"].as_str() {
                        Some("Done") => Ok(()),
                        _ => Err(Fail::new("", reason(c["err"].as_str().unwrap_or("It was stopped. Nothing was changed.")))),
                    };
                }
                if c["status"] == "Wait" {
                    return Err(Fail::new("reboot", "Restart the computer to finish this."));
                }
                match downloaded(&c) {
                    Some((done, total)) => progress(json!({ "phase": "download", "done": done, "total": total })),
                    None => progress(json!({ "phase": "install" })),
                }
            }
            Err(f) if f.kind == "no-snapd" && seen.elapsed() < Duration::from_secs(RESTART_SECS) => {}
            Err(f) => return Err(f),
        }
        thread::sleep(Duration::from_millis(400));
    }
}

fn change(socket: &str, name: &str, action: &str, classic: bool, progress: impl FnMut(Value)) -> Result<(), Fail> {
    if !valid_snap(name) || !matches!(action, "install" | "refresh" | "remove") {
        return Err(Fail::new("bad-name", "Invalid snap name"));
    }
    let mut body = json!({ "action": action });
    if classic && action == "install" {
        body["classic"] = json!(true);
    }
    let answer = call(socket, "POST", &format!("/v2/snaps/{name}"), Some(&body), ASK_SECS)?;
    follow(socket, answer["change"].as_str().unwrap_or(""), progress)
}

fn explain(f: Fail) -> Fail {
    let message = match f.kind.as_str() {
        "auth-cancelled" => "The password window was closed. Nothing was changed.",
        "login-required" => "Authentication failed. Nothing was changed.",
        "snap-change-conflict" => "snapd is already working on this app. Try again in a moment.",
        "snap-architecture-not-available" => "This app has no version for this computer's processor.",
        "snap-channel-not-available" | "snap-revision-not-available" => "This app has no stable version yet.",
        "snap-needs-devmode" => "This app is still in development and can't be installed from here.",
        "snap-needs-classic-system" => "This app can't run on this system.",
        "insufficient-disk-space" => "Not enough free disk space.",
        "network-timeout" | "dns-failure" => "Can't reach the Snap Store.",
        // snapd passes some network errors on as they are, with the whole address in them.
        _ if f.message.contains("\"https://api.snapcraft.io/") => "Can't reach the Snap Store.",
        _ => return f,
    };
    Fail { message: message.into(), ..f }
}

// ---------------------------------------------------------------------------------------------
// Commands for the page

/// `supported`: snaps can exist here. `ready`: snapd answers. `canSetup`: DotBase can install it.
#[tauri::command]
pub async fn snap_status() -> Res<Value> {
    blocking(|| {
        let supported = cfg!(target_os = "linux");
        let ready = supported && call(SOCKET, "GET", "/v2/system-info", None, 15).is_ok();
        Ok(json!({ "supported": supported, "ready": ready, "canSetup": supported && !ready && which("apt-get").is_some() }))
    })
    .await
}

/// Installs snapd from the system's own packages and waits until it can take its first app.
#[tauri::command]
pub async fn snap_setup() -> Res<()> {
    blocking(|| {
        if !cfg!(target_os = "linux") || which("apt-get").is_none() {
            return Err("Install the \"snapd\" package with your system's package manager.".into());
        }
        run_root(&["sh", "-c", "apt-get update; apt-get install -y snapd && { timeout 120 snap wait system seed.loaded || true; }"])?;
        let start = Instant::now();
        while call(SOCKET, "GET", "/v2/system-info", None, 15).is_err() {
            if start.elapsed() > Duration::from_secs(30) {
                return Err("snapd is installed but doesn't answer yet. Restart the computer and try again.".into());
            }
            thread::sleep(Duration::from_millis(500));
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn snap_installed() -> Res<Vec<Value>> {
    blocking(|| Ok(installed(SOCKET)?)).await
}

/// Installed apps with a newer version in the Snap Store.
#[tauri::command]
pub async fn snap_updates() -> Res<Vec<Value>> {
    blocking(|| Ok(app_list(&get(SOCKET, "/v2/find?select=refresh").map_err(explain)?).into_iter().map(slim).collect())).await
}

#[tauri::command]
pub async fn snap_categories() -> Res<Vec<String>> {
    blocking(|| {
        let r = get(SOCKET, "/v2/categories").map_err(explain)?;
        Ok(r.as_array().into_iter().flatten().filter_map(|c| c["name"].as_str().map(str::to_string)).collect())
    })
    .await
}

/// Searches the Snap Store by text, or lists one of its categories.
#[tauri::command]
pub async fn snap_find(text: String, category: String) -> Res<Vec<Value>> {
    blocking(move || {
        let text = text.trim();
        let q = if text.is_empty() { query(&[("category", &category)]) } else { query(&[("q", text)]) };
        match get(SOCKET, &format!("/v2/find?{q}")) {
            Ok(r) => Ok(app_list(&r).into_iter().map(slim).collect()),
            // Signs the Snap Store can't search for: no results.
            Err(f) if f.kind == "bad-query" => Ok(vec![]),
            Err(f) => Err(explain(f).into()),
        }
    })
    .await
}

/// Answers `{ok, kind, message}`: the page asks again with `classic` when kind is "snap-needs-classic".
#[tauri::command]
pub async fn snap_change(app: AppHandle, key: String, name: String, action: String, classic: bool) -> Res<Value> {
    blocking(move || {
        let done = change(SOCKET, &name, &action, classic, |mut p| {
            p["key"] = json!(key);
            let _ = app.emit("store-progress", p);
        });
        Ok(match done.map_err(explain) {
            Ok(()) => json!({ "ok": true }),
            Err(f) => json!({ "ok": false, "kind": f.kind, "message": f.message }),
        })
    })
    .await
}

#[tauri::command]
pub async fn snap_open(name: String) -> Res<()> {
    blocking(move || {
        if !valid_snap(&name) {
            return Err("Invalid snap name".into());
        }
        let snap = get(SOCKET, &format!("/v2/snaps/{name}"))?;
        let app = open_app(&snap).ok_or("This app has no window to open")?;
        let program = which("snap").unwrap_or_else(|| Path::new("/usr/bin/snap").into());
        let mut child = crate::util::cmd(program)
            .arg("run")
            .arg(format!("{name}.{app}"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(err)?;
        thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    })
    .await
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;

    /// A pretend snapd: gives these answers in order (None = drops the connection), then returns
    /// the requests it got.
    fn fake(name: &str, answers: Vec<Option<Value>>) -> (String, thread::JoinHandle<Vec<String>>) {
        let path = std::env::temp_dir().join(format!("dotbase-snapd-{name}-{}", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let listener = UnixListener::bind(&path).unwrap();
        let socket = path.to_string_lossy().to_string();
        let server = thread::spawn(move || {
            let mut got = vec![];
            for a in answers {
                let (mut s, _) = listener.accept().unwrap();
                let mut buf = [0u8; 4096];
                let n = s.read(&mut buf).unwrap();
                got.push(String::from_utf8_lossy(&buf[..n]).to_string());
                if let Some(a) = a {
                    write!(s, "HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n\r\n{a}").unwrap();
                }
            }
            let _ = std::fs::remove_file(&path);
            got
        });
        (socket, server)
    }

    fn step(status: &str, ready: bool, tasks: Value) -> Option<Value> {
        Some(json!({ "type": "sync", "result": { "status": status, "ready": ready, "tasks": tasks, "err": "cannot perform the following tasks:\n- Could not mount" } }))
    }

    #[test]
    fn installs_and_survives_a_snapd_restart() {
        let dl = |done, total, st| json!({ "kind": "download-snap", "status": st, "progress": { "done": done, "total": total } });
        let (socket, server) = fake(
            "install",
            vec![
                Some(json!({ "type": "async", "change": "42", "result": null })),
                step("Doing", false, json!([dl(10, 100, "Doing"), dl(5, 50, "Doing"), dl(0, 1, "Do")])),
                None,
                step("Doing", false, json!([dl(100, 100, "Done"), { "kind": "mount-snap", "status": "Doing" }])),
                step("Done", true, json!([])),
            ],
        );
        let mut seen = vec![];
        change(&socket, "vlc", "install", true, |p| seen.push(p)).unwrap();
        let got = server.join().unwrap();
        assert!(got[0].starts_with("POST /v2/snaps/vlc HTTP/1.0\r\n") && got[0].contains("X-Allow-Interaction: true"));
        assert!(got[0].contains("\"classic\":true") && got[0].contains("\"action\":\"install\""));
        assert!(got[1].starts_with("GET /v2/changes/42 "));
        assert_eq!(seen, [json!({ "phase": "download", "done": 15, "total": 150 }), json!({ "phase": "install" })]);
    }

    #[test]
    fn failures_are_told() {
        let (socket, server) = fake(
            "fail",
            vec![
                Some(json!({ "type": "error", "result": { "message": "requires classic", "kind": "snap-needs-classic" } })),
                Some(json!({ "type": "async", "change": "7" })),
                step("Error", true, json!([])),
            ],
        );
        assert_eq!(change(&socket, "code", "install", false, |_| {}).unwrap_err().kind, "snap-needs-classic");
        assert_eq!(change(&socket, "code", "remove", false, |_| {}).unwrap_err().message, "Could not mount");
        server.join().unwrap();
        assert_eq!(change("/nonexistent.socket", "code", "remove", false, |_| {}).unwrap_err().kind, "no-snapd");
        assert_eq!(change("/nonexistent.socket", "../x", "remove", false, |_| {}).unwrap_err().kind, "bad-name");
        assert_eq!(change("/nonexistent.socket", "code", "revert", false, |_| {}).unwrap_err().kind, "bad-name");
    }

    #[test]
    fn lists_only_apps() {
        let r = json!([
            { "name": "vlc", "type": "app", "status": "available", "summary": "Player", "icon": "/v2/icons/vlc/icon",
              "publisher": { "display-name": "VideoLAN", "validation": "verified" }, "confinement": "strict",
              "media": [{ "type": "icon", "url": "https://x/i.png" }, { "type": "screenshot", "url": "https://x/s.png" }],
              "apps": [{ "name": "helper", "desktop-file": "/a" }, { "name": "vlc", "desktop-file": "/b" }] },
            { "name": "core22", "type": "base" },
            { "name": "paid", "type": "app", "status": "priced" },
            { "name": "Bad/../name", "type": "app" }
        ]);
        let list = app_list(&r);
        assert_eq!(list.len(), 1);
        let s = slim(list[0]);
        assert_eq!((&s["title"], &s["icon"], &s["open"], &s["classic"]), (&json!("vlc"), &json!("https://x/i.png"), &json!("vlc"), &json!(false)));
        assert_eq!(s["shots"], json!(["https://x/s.png"]));
        assert_eq!(open_app(&json!({ "name": "srv", "apps": [{ "name": "srv", "daemon": "simple" }, { "name": "cli" }] })), None);
    }

    #[test]
    fn names_and_queries() {
        assert!(valid_snap("node") && valid_snap("vlc_two") && !valid_snap("a b") && !valid_snap("a/b") && !valid_snap("--x") && !valid_snap(""));
        assert_eq!(query(&[("q", "a&b c")]), "q=a%26b+c");
    }

    /// Needs snapd: `cargo test -- --ignored live_snapd`
    #[test]
    #[ignore]
    fn live_snapd() {
        assert!(call(SOCKET, "GET", "/v2/system-info", None, 15).unwrap()["result"]["architecture"].is_string());
        println!("installed: {}", json!(installed(SOCKET).unwrap()));
        println!("find: {:?}", get(SOCKET, "/v2/find?q=vlc").map(|r| app_list(&r).len()));
        assert_eq!(get(SOCKET, "/v2/snaps/no-such-app").unwrap_err().kind, "snap-not-found");
    }
}
