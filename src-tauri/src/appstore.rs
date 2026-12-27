//! DotBase Store — apps are listed in a registry (`registry/apps.json` in the public
//! vagres91/dotbase-store repo); their files come from the latest GitHub Release of each app's repo.
//! Linux packages (.deb) install through pkexec + apt (the system asks for the password);
//! Windows programs (.exe) are copied to the user's own Programs folder with a Start menu shortcut;
//! Windows programs with their own setup (`setup`, like DotBase's `_x64-setup.exe`) run that setup;
//! TV apps (.wgt) go to a Samsung TV over Wi-Fi with Tizen's `sdb` / `tizen` tools.
//!
//! The optional GitHub token (for private repos) stays in this computer's app data, in a file only
//! this user can read. It is sent to GitHub hosts only and never given back to the page.

use crate::util::{err, Res};
use base64::Engine;
use serde_json::{json, Map, Value};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

pub const DEFAULT_REGISTRY: &str =
    "https://raw.githubusercontent.com/vagres91/dotbase-store/main/registry/apps.json";
const UA: &str = "DotBase-Store/1.0";
const SDB_PORT: u16 = 26101;

pub struct AppStore {
    settings_file: PathBuf,
    cache_file: PathBuf,
    downloads: PathBuf,
    lock: Mutex<()>,
    gh_token: Mutex<Option<Option<String>>>,
}

impl AppStore {
    pub fn new(data: &Path, cache: &Path) -> Self {
        Self {
            settings_file: data.join("store.json"),
            cache_file: cache.join("store-registry.json"),
            downloads: cache.join("store"),
            lock: Mutex::new(()),
            gh_token: Mutex::new(None),
        }
    }

    fn settings(&self) -> Value {
        fs::read_to_string(&self.settings_file)
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({}))
    }

    fn update_settings(&self, change: impl FnOnce(&mut Map<String, Value>)) -> Res<()> {
        let _guard = self.lock.lock().map_err(err)?;
        let mut s = self.settings();
        if let Some(o) = s.as_object_mut() {
            change(o);
        }
        write_private(&self.settings_file, serde_json::to_string_pretty(&s).map_err(err)?.as_bytes())
    }

    /// Token from the Store settings, else (unless turned off) the GitHub CLI login.
    fn token(&self) -> Option<String> {
        let s = self.settings();
        if let Some(t) = s["token"].as_str().map(str::trim).filter(|t| !t.is_empty()) {
            return Some(t.to_string());
        }
        if s["useGh"].as_bool() == Some(false) {
            return None;
        }
        let mut cached = self.gh_token.lock().ok()?;
        if cached.is_none() {
            *cached = Some(gh_token());
        }
        cached.clone().flatten()
    }

    /// DotBase TV asks from this address: is it the TV set in Store → Samsung TV?
    pub fn is_store_tv(&self, ip: &str) -> bool {
        let set = self.settings()["tvIp"].as_str().unwrap_or("").trim().to_string();
        !set.is_empty() && set == ip
    }

    /// The TV apps (a `wgt` platform) of the last loaded app list.
    fn tv_apps(&self) -> Vec<Value> {
        let reg = fs::read_to_string(&self.cache_file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or(Value::Null);
        reg["apps"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|a| a["id"].is_string() && a["name"].is_string())
            .filter_map(|a| {
                let p = a["platforms"].as_object()?.values().find(|p| p["type"] == "wgt")?.clone();
                Some(json!({ "app": a, "p": p }))
            })
            .collect()
    }

    pub fn tv_catalog_has(&self, id: &str) -> bool {
        !id.is_empty() && self.tv_apps().iter().any(|x| x["app"]["id"].as_str() == Some(id))
    }

    /// DotBase TV's Store page: each TV app with the version on the TV and the latest release.
    pub fn tv_catalog(&self) -> Value {
        let list = self.tv_apps();
        if list.is_empty() {
            return json!({ "apps": [], "error": "Open the Store on the computer once, so it loads the app list." });
        }
        let token = self.token();
        let installed = self.settings()["tvApps"].clone();
        let handles: Vec<_> = list
            .into_iter()
            .map(|x| {
                let t = token.clone();
                thread::spawn(move || {
                    let (a, p) = (&x["app"], &x["p"]);
                    let rel = p["repo"].as_str().map(|r| latest_release(r, t.as_deref())).unwrap_or(Value::Null);
                    let pattern = p["asset_pattern"].as_str().unwrap_or("*.wgt");
                    let has_asset = rel["assets"].as_array().into_iter().flatten().any(|f| glob(pattern, f["name"].as_str().unwrap_or("")));
                    let latest = if rel["ok"] == true && has_asset { rel["version"].as_str().or(a["version"].as_str()).map(str::to_string) } else { None };
                    (a.clone(), latest)
                })
            })
            .collect();
        let apps: Vec<Value> = handles
            .into_iter()
            .filter_map(|h| h.join().ok())
            .map(|(a, latest)| {
                let id = a["id"].as_str().unwrap_or("");
                let inst = installed[id].as_str().map(str::to_string);
                let update = matches!((&inst, &latest), (Some(i), Some(l)) if cmp_version(l, i) == std::cmp::Ordering::Greater);
                json!({ "id": id, "name": a["name"], "desc": a["description"], "installed": inst, "latest": latest, "update": update })
            })
            .collect();
        json!({ "apps": apps })
    }

    fn tv_ip(&self) -> Res<String> {
        let ip = self.settings()["tvIp"].as_str().unwrap_or("").trim().to_string();
        if ip.is_empty() {
            return Err("Set the TV's IP address first: Store → Settings.".into());
        }
        if !valid_host(&ip) {
            return Err("The TV address is not valid.".into());
        }
        Ok(ip)
    }

    fn sdb(&self) -> Res<PathBuf> {
        find_tool(self.settings()["sdbPath"].as_str(), "tools/sdb", "sdb")
            .ok_or_else(|| "sdb not found. Tizen Studio (or Tizen CLI) must be installed: ~/tizen-studio/tools/sdb".into())
    }

    fn tizen(&self) -> Option<PathBuf> {
        find_tool(self.settings()["tizenPath"].as_str(), "tools/ide/bin/tizen", "tizen")
    }

    /// A downloaded file of the given kind, inside the Store's download folder.
    fn checked_download(&self, path: &str, ext: &str) -> Res<PathBuf> {
        let p = PathBuf::from(path).canonicalize().map_err(|_| "File not found".to_string())?;
        let root = self.downloads.canonicalize().map_err(err)?;
        let ok_ext = p.extension().and_then(|e| e.to_str()).map_or(false, |e| e.eq_ignore_ascii_case(ext));
        if p.starts_with(&root) && ok_ext && p.is_file() {
            Ok(p)
        } else {
            Err("This is not a file the Store downloaded".into())
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Small helpers

fn write_private(path: &Path, data: &[u8]) -> Res<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(err)?;
    }
    let tmp = path.with_extension("tmp");
    let _ = fs::remove_file(&tmp);
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp).map_err(err)?;
    file.write_all(data).map_err(err)?;
    file.sync_all().map_err(err)?;
    fs::rename(&tmp, path).map_err(err)
}

fn gh_token() -> Option<String> {
    let out = crate::util::cmd("gh")
        .args(["auth", "token"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let t = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (out.status.success() && !t.is_empty()).then_some(t)
}

fn home() -> PathBuf {
    crate::util::home().map(|p| p.into_os_string()).map(PathBuf::from).unwrap_or_default()
}

fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(name)).find(|p| p.is_file())
}

fn find_tool(setting: Option<&str>, rel: &str, name: &str) -> Option<PathBuf> {
    if let Some(s) = setting.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(s);
        if p.is_file() {
            return Some(p);
        }
    }
    ["tizen-studio", "tizen-studio-cli"]
        .iter()
        .map(|root| home().join(root).join(rel))
        .find(|p| p.is_file())
        .or_else(|| which(name))
}

fn valid_host(h: &str) -> bool {
    !h.is_empty() && h.len() <= 253 && h.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

fn ok_part(s: &str) -> bool {
    !s.is_empty() && s.len() <= 100 && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

pub fn valid_repo(r: &str) -> bool {
    let mut p = r.split('/');
    matches!((p.next(), p.next(), p.next()), (Some(a), Some(b), None) if ok_part(a) && ok_part(b))
}

fn valid_package(p: &str) -> bool {
    !p.is_empty() && p.len() <= 100 && p.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "+-.".contains(c))
}

fn valid_tizen_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 100 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_')
}

fn safe_file_name(n: &str) -> bool {
    !n.is_empty() && n.len() <= 200 && !n.starts_with('.') && n.chars().all(|c| c.is_ascii_alphanumeric() || "-_.+ ".contains(c))
}

fn tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

/// Runs a command with a time limit. Output is read on other threads so a program that
/// leaves a background server holding the pipes (sdb does) cannot block DotBase.
fn run_timeout(cmd: &mut Command, secs: u64) -> Res<(bool, String)> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Couldn't start the program: {e}"))?;
    let (tx, rx) = mpsc::channel::<String>();
    for mut pipe in [
        child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>),
        child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .flatten()
    {
        let tx = tx.clone();
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match pipe.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let _ = tx.send(String::from_utf8_lossy(&buf[..n]).into_owned());
                    }
                }
            }
        });
    }
    drop(tx);
    let start = Instant::now();
    let mut out = String::new();
    let status = loop {
        while let Ok(chunk) = rx.try_recv() {
            out.push_str(&chunk);
        }
        if let Some(st) = child.try_wait().map_err(err)? {
            break Some(st);
        }
        if start.elapsed() > Duration::from_secs(secs) {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        thread::sleep(Duration::from_millis(100));
    };
    // Whatever is still in the pipes (a short wait, the pipes may stay open).
    let until = Instant::now() + Duration::from_millis(800);
    while let Ok(chunk) = rx.recv_timeout(until.saturating_duration_since(Instant::now())) {
        out.push_str(&chunk);
    }
    match status {
        Some(st) => Ok((st.success(), out)),
        None => Err(format!("Timed out ({secs} s)")),
    }
}

// ---------------------------------------------------------------------------------------------
// HTTP

fn github_host(url: &str) -> bool {
    url.strip_prefix("https://")
        .and_then(|r| r.split(['/', '?', '#']).next())
        .map_or(false, |h| matches!(h, "api.github.com" | "raw.githubusercontent.com" | "github.com"))
}

fn agent(redirects: u32) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .redirects(redirects)
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(60))
        .user_agent(UA)
        .build()
}

fn http_error(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(code, _) => format!("HTTP {code}"),
        ureq::Error::Transport(t) => format!("Network error ({:?})", t.kind()),
    }
}

fn get(url: &str, token: Option<&str>, accept: &str) -> Res<ureq::Response> {
    if !url.starts_with("https://") {
        return Err("Only https addresses can be used".into());
    }
    let mut req = agent(5).get(url).set("Accept", accept);
    if let (Some(t), true) = (token, github_host(url)) {
        req = req.set("Authorization", &format!("Bearer {t}"));
    }
    req.call().map_err(http_error)
}

fn read_bytes(resp: ureq::Response, limit: u64) -> Res<Vec<u8>> {
    let mut data = Vec::new();
    resp.into_reader().take(limit).read_to_end(&mut data).map_err(err)?;
    Ok(data)
}

// ---------------------------------------------------------------------------------------------
// Registry and releases

pub fn load_registry(url: &str, token: Option<&str>) -> Res<Value> {
    let local = !url.starts_with("https://");
    let text = if local {
        fs::read_to_string(url.trim_start_matches("file://")).map_err(|e| format!("{url}: {e}"))?
    } else {
        String::from_utf8(read_bytes(get(url, token, "application/json")?, 4 << 20)?).map_err(err)?
    };
    let mut reg: Value = serde_json::from_str(&text).map_err(|e| format!("Couldn't read apps.json: {e}"))?;
    let base = url[..url.rfind('/').map_or(0, |i| i + 1)].to_string();
    let apps = reg["apps"].as_array_mut().ok_or("apps.json has no \"apps\" list")?;
    // Icons come in as data: URLs, so they show offline too and private registries work.
    let handles: Vec<_> = apps
        .iter()
        .map(|a| {
            let (icon, base, token) = (a["icon"].as_str().unwrap_or("").to_string(), base.clone(), token.map(str::to_string));
            thread::spawn(move || icon_data(&base, &icon, local, token.as_deref()))
        })
        .collect();
    for (app, h) in apps.iter_mut().zip(handles) {
        if let Ok(Some(d)) = h.join() {
            app["iconData"] = json!(d);
        }
    }
    Ok(reg)
}

fn icon_data(base: &str, icon: &str, local: bool, token: Option<&str>) -> Option<String> {
    if icon.is_empty() || icon.contains("..") {
        return None;
    }
    let lower = icon.to_ascii_lowercase();
    let mime = if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else {
        return None;
    };
    let bytes = if icon.starts_with("https://") {
        read_bytes(get(icon, token, "*/*").ok()?, 2 << 20).ok()?
    } else if local {
        fs::read(Path::new(base.trim_start_matches("file://")).join(icon)).ok()?
    } else {
        read_bytes(get(&format!("{base}{icon}"), token, "*/*").ok()?, 2 << 20).ok()?
    };
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

pub fn latest_release(repo: &str, token: Option<&str>) -> Value {
    if !valid_repo(repo) {
        return json!({ "ok": false, "reason": "bad-repo" });
    }
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let mut req = agent(5)
        .get(&url)
        .set("Accept", "application/vnd.github+json")
        .set("X-GitHub-Api-Version", "2022-11-28");
    if let Some(t) = token {
        req = req.set("Authorization", &format!("Bearer {t}"));
    }
    match req.call() {
        Ok(r) => {
            let rel: Value = match read_bytes(r, 8 << 20).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
                Some(v) => v,
                None => return json!({ "ok": false, "reason": "bad-data" }),
            };
            let tag = rel["tag_name"].as_str().unwrap_or("");
            let assets: Vec<Value> = rel["assets"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|x| json!({ "name": x["name"], "size": x["size"], "api": x["url"], "download": x["browser_download_url"] }))
                        .collect()
                })
                .unwrap_or_default();
            json!({
                "ok": true, "tag": tag, "version": tag.trim_start_matches(|c| c == 'v' || c == 'V'),
                "name": rel["name"], "published": rel["published_at"], "notes": rel["body"], "url": rel["html_url"],
                "assets": assets
            })
        }
        // 404 = no such repo, no release yet, or a private repo this token cannot see.
        Err(ureq::Error::Status(404, _)) => json!({ "ok": false, "reason": "hidden" }),
        Err(ureq::Error::Status(401, _)) => json!({ "ok": false, "reason": "auth" }),
        Err(ureq::Error::Status(403, _)) | Err(ureq::Error::Status(429, _)) => json!({ "ok": false, "reason": "limit" }),
        Err(e) => json!({ "ok": false, "reason": "network", "error": http_error(e) }),
    }
}

/// Compares "1.2.10" with "v1.2.9" the way the Store page does.
pub fn cmp_version(a: &str, b: &str) -> std::cmp::Ordering {
    let parts = |s: &str| -> Vec<u64> { s.trim_start_matches(['v', 'V']).split(['.', '-', '+', '~']).map(|x| x.parse().unwrap_or(0)).collect() };
    let (pa, pb) = (parts(a), parts(b));
    for i in 0..pa.len().max(pb.len()) {
        let (x, y) = (pa.get(i).copied().unwrap_or(0), pb.get(i).copied().unwrap_or(0));
        if x != y {
            return x.cmp(&y);
        }
    }
    std::cmp::Ordering::Equal
}

/// Simple file name pattern: `*` any text, `?` one character (case-insensitive).
pub fn glob(pattern: &str, name: &str) -> bool {
    fn m(p: &[char], n: &[char]) -> bool {
        match p.first() {
            None => n.is_empty(),
            Some('*') => (0..=n.len()).any(|i| m(&p[1..], &n[i..])),
            Some('?') => !n.is_empty() && m(&p[1..], &n[1..]),
            Some(c) => n.first().map_or(false, |x| x.to_ascii_lowercase() == c.to_ascii_lowercase()) && m(&p[1..], &n[1..]),
        }
    }
    let (p, n): (Vec<char>, Vec<char>) = (pattern.chars().collect(), name.chars().collect());
    m(&p, &n)
}

// ---------------------------------------------------------------------------------------------
// Download

fn download(app: &AppHandle, dir: &Path, token: Option<&str>, id: &str, key: &str, name: &str, api: &str, direct: &str) -> Res<PathBuf> {
    if !safe_file_name(name) || !ok_part(id) {
        return Err("Invalid file name".into());
    }
    let dir = dir.join(id);
    fs::create_dir_all(&dir).map_err(err)?;
    let dest = dir.join(name);
    let part = dir.join(format!("{name}.part"));
    let resp = if let (Some(t), true) = (token, api.starts_with("https://api.github.com/repos/")) {
        // Release assets of private repos: the API answers with a short-lived link to the file,
        // which must be opened without the GitHub token.
        let r = agent(0)
            .get(api)
            .set("Accept", "application/octet-stream")
            .set("Authorization", &format!("Bearer {t}"))
            .call()
            .map_err(http_error)?;
        if (300..400).contains(&r.status()) {
            let loc = r.header("location").ok_or("GitHub gave no download address")?.to_string();
            if !loc.starts_with("https://") {
                return Err("Invalid download address".into());
            }
            agent(5).get(&loc).call().map_err(http_error)?
        } else {
            r
        }
    } else if direct.starts_with("https://github.com/") {
        agent(5).get(direct).call().map_err(http_error)?
    } else {
        return Err("Invalid download address".into());
    };
    let total = resp.header("content-length").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    let mut reader = resp.into_reader();
    let mut file = fs::File::create(&part).map_err(err)?;
    let mut buf = vec![0u8; 128 * 1024];
    let (mut done, mut last) = (0u64, Instant::now());
    let progress = |done: u64| {
        let _ = app.emit("store-progress", json!({ "id": id, "key": key, "phase": "download", "done": done, "total": total }));
    };
    progress(0);
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("The download stopped: {e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(err)?;
        done += n as u64;
        if last.elapsed() > Duration::from_millis(120) {
            last = Instant::now();
            progress(done);
        }
    }
    file.sync_all().map_err(err)?;
    drop(file);
    if total > 0 && done != total {
        let _ = fs::remove_file(&part);
        return Err("The download is incomplete, try again".into());
    }
    fs::rename(&part, &dest).map_err(err)?;
    progress(done);
    Ok(dest)
}

// ---------------------------------------------------------------------------------------------
// Linux packages

fn run_root(args: &[&str]) -> Res<()> {
    if which("pkexec").is_none() && !Path::new("/usr/bin/pkexec").exists() {
        return Err("pkexec not found (sudo apt install pkexec)".into());
    }
    let out = crate::util::cmd("pkexec")
        .arg("env")
        .arg("DEBIAN_FRONTEND=noninteractive")
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Couldn't start pkexec: {e}"))?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    match out.status.code() {
        Some(0) => Ok(()),
        Some(126) => Err("The password window was closed. Nothing was changed.".into()),
        Some(127) if text.contains("Not authorized") || text.trim().is_empty() => Err("Authentication failed. Nothing was changed.".into()),
        _ => Err(tail(&text, 6)),
    }
}

pub fn deb_version(pkg: &str) -> Option<String> {
    let out = crate::util::cmd("dpkg-query")
        .args(["-W", "-f=${Status}\t${Version}", pkg])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let (status, version) = text.split_once('\t')?;
    (status.ends_with(" installed") && !version.is_empty()).then(|| version.to_string())
}

/// The program must be one the package itself installed (…/bin/<program>).
fn package_program(pkg: &str, program: &str) -> Option<PathBuf> {
    let out = crate::util::cmd("dpkg-query").args(["-L", pkg]).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(PathBuf::from)
        .find(|p| p.file_name().and_then(|f| f.to_str()) == Some(program) && p.parent().map_or(false, |d| d.ends_with("bin")) && p.is_file())
}

// ---------------------------------------------------------------------------------------------
// Windows programs (a single .exe, no installer)

fn valid_program(p: &str) -> bool {
    !p.is_empty() && p.len() <= 60 && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// %LOCALAPPDATA%\Programs: where Windows keeps programs of one user (no administrator needed).
fn programs_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()).map(|d| PathBuf::from(d).join("Programs"))
}

fn exe_in(programs: &Path, program: &str) -> PathBuf {
    programs.join(program).join(format!("{program}.exe"))
}

/// Where the Store put this Windows program, if it is there.
pub fn installed_exe(program: &str) -> Option<PathBuf> {
    if !valid_program(program) {
        return None;
    }
    programs_dir().map(|d| exe_in(&d, program)).filter(|p| p.is_file())
}

/// Copies the download into place. Windows can't overwrite a program that is running, but it can
/// rename it: the old file steps aside, and comes back if the new one can't take its place.
fn place_exe(programs: &Path, program: &str, file: &Path) -> Res<PathBuf> {
    let mut magic = [0u8; 2];
    fs::File::open(file).and_then(|mut f| f.read_exact(&mut magic)).map_err(err)?;
    if &magic != b"MZ" {
        return Err("The downloaded file is not a Windows program".into());
    }
    let dest = exe_in(programs, program);
    let dir = dest.parent().ok_or("Folder not found")?;
    fs::create_dir_all(dir).map_err(err)?;
    // Old files from earlier updates; one that still runs stays until next time.
    for e in fs::read_dir(dir).map_err(err)?.flatten() {
        if e.path().extension().map_or(false, |x| x == "old" || x == "new") {
            let _ = fs::remove_file(e.path());
        }
    }
    let new = dir.join(format!("{program}.new"));
    fs::copy(file, &new).map_err(err)?;
    let old = dir.join(format!("{program}-{}.old", crate::util::now_ms()));
    let had = dest.is_file();
    if had {
        fs::rename(&dest, &old).map_err(err)?;
    }
    if let Err(e) = fs::rename(&new, &dest) {
        if had {
            let _ = fs::rename(&old, &dest);
        }
        return Err(err(e));
    }
    let _ = fs::remove_file(&old);
    Ok(dest)
}

fn start_menu_link(program: &str) -> Option<PathBuf> {
    let base = std::env::var_os("APPDATA").filter(|v| !v.is_empty())?;
    Some(PathBuf::from(base).join("Microsoft").join("Windows").join("Start Menu").join("Programs").join(format!("{program}.lnk")))
}

/// Paths go in as environment variables, so nothing in them can be read as PowerShell code.
fn make_shortcut(exe: &Path, link: &Path) -> Res<()> {
    let script = "$ErrorActionPreference='Stop'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:DB_LINK); \
                  $s.TargetPath=$env:DB_EXE; $s.WorkingDirectory=(Split-Path $env:DB_EXE); $s.Save()";
    let (ok, out) = run_timeout(
        crate::util::cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("DB_LINK", link)
            .env("DB_EXE", exe),
        30,
    )?;
    if ok { Ok(()) } else { Err(tail(&out, 4)) }
}

// ---------------------------------------------------------------------------------------------
// Windows programs with their own setup (Tauri's NSIS `_x64-setup.exe`, as DotBase ships)

/// What Programs and Features knows about a program, by the name its setup gives it there
/// (Tauri's setup uses the product name). The setup installs for this user, so HKCU comes first.
struct SetupEntry {
    uninstall: String,
    icon: String,
}

fn setup_entries(programs: &[String]) -> Map<String, Value> {
    let names: Vec<&str> = programs.iter().map(String::as_str).filter(|p| valid_program(p)).collect();
    if !cfg!(windows) || names.is_empty() {
        return Map::new();
    }
    // The names go in as an environment variable, so nothing in them can be read as code.
    let script = "$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $r=@{}; \
                  foreach($n in ($env:DB_PROGRAMS -split ',')){ foreach($h in 'HKCU:','HKLM:'){ \
                  $k=Get-ItemProperty -LiteralPath \"$h\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\$n\"; \
                  if($k -and $k.DisplayVersion){ $r[$n]=@{v=[string]$k.DisplayVersion;u=[string]$k.UninstallString;i=[string]$k.DisplayIcon}; break } } }; \
                  $r | ConvertTo-Json -Compress";
    let out = run_timeout(
        crate::util::cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("DB_PROGRAMS", names.join(",")),
        30,
    );
    match out {
        // stdout and stderr come together: the answer is the one JSON line.
        Ok((true, text)) => text
            .lines()
            .find(|l| l.trim_start().starts_with('{'))
            .and_then(|l| serde_json::from_str::<Value>(l.trim()).ok())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default(),
        _ => Map::new(),
    }
}

fn setup_entry(program: &str) -> Option<SetupEntry> {
    let all = setup_entries(&[program.to_string()]);
    let e = all.get(program)?;
    let s = |k: &str| e[k].as_str().unwrap_or("").to_string();
    Some(SetupEntry { uninstall: s("u"), icon: s("i") })
}

/// `"C:\path\uninstall.exe" /S` or `C:\path\DotBase.exe,0` → the program and what follows it.
fn split_command(line: &str) -> Option<(PathBuf, String)> {
    let line = line.trim();
    let (exe, rest) = if let Some(r) = line.strip_prefix('"') {
        let end = r.find('"')?;
        (&r[..end], r[end + 1..].trim())
    } else if let Some(i) = line.to_ascii_lowercase().find(".exe") {
        (&line[..i + 4], line[i + 4..].trim())
    } else {
        return None;
    };
    let rest = rest.trim_start_matches(',').trim();
    let rest = if rest.chars().all(|c| c.is_ascii_digit() || c == '-') { "" } else { rest };
    exe.to_ascii_lowercase().ends_with(".exe").then(|| (PathBuf::from(exe), rest.to_string()))
}

/// Opens a program the way Explorer does (ShellExecute), so a setup that asks for administrator
/// rights gets its prompt. The path and arguments go in as environment variables.
fn shell_open(exe: &Path, args: &str) -> Res<()> {
    let script = "$ErrorActionPreference='Stop'; if($env:DB_ARGS){ Start-Process -FilePath $env:DB_EXE -ArgumentList $env:DB_ARGS } else { Start-Process -FilePath $env:DB_EXE }";
    let (ok, out) = run_timeout(
        crate::util::cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("DB_EXE", exe)
            .env("DB_ARGS", args),
        60,
    )?;
    if ok { Ok(()) } else { Err(tail(&out, 4)) }
}

// ---------------------------------------------------------------------------------------------
// Samsung TV (Tizen)

fn sdb_connect(sdb: &Path, ip: &str) -> Res<Value> {
    if !valid_host(ip) {
        return Err("The TV address is not valid".into());
    }
    let _ = crate::util::cmd(sdb).arg("start-server").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    let serial = format!("{ip}:{SDB_PORT}");
    let (_, out) = run_timeout(crate::util::cmd(sdb).args(["connect", ip]), 25)?;
    let (_, list) = run_timeout(crate::util::cmd(sdb).arg("devices"), 15)?;
    match list.lines().find(|l| l.split_whitespace().next() == Some(serial.as_str())) {
        Some(l) if l.split_whitespace().nth(1) == Some("device") => Ok(json!({
            "ok": true, "serial": serial, "name": l.split_whitespace().skip(2).collect::<Vec<_>>().join(" ")
        })),
        Some(l) => Err(format!("The TV answers but is not ready: {}", l.trim())),
        None => Err(format!(
            "Can't connect to the TV at {ip}. Is the TV on, is Developer Mode on, \
             and is this computer's IP set as \"Host PC IP\" on the TV? ({})",
            tail(&out, 2)
        )),
    }
}

/// Installed TV apps: app id → version (when the TV says it).
fn tv_app_list(sdb: &Path, serial: &str) -> Res<Map<String, Value>> {
    let (_, out) = run_timeout(crate::util::cmd(sdb).args(["-s", serial, "shell", "0", "vd_applist"]), 40)?;
    let mut apps = Map::new();
    let mut current: Option<String> = None;
    for line in out.lines() {
        let Some((k, v)) = line.split_once('=') else { continue };
        let (k, v) = (k.trim(), v.trim().to_string());
        if k == "app_tizen_id" {
            apps.insert(v.clone(), Value::Null);
            current = Some(v);
        } else if k == "app_version" {
            if let Some(id) = &current {
                apps.insert(id.clone(), json!(v));
            }
        }
    }
    Ok(apps)
}

fn tv_install_file(sdb: &Path, tizen: Option<&Path>, serial: &str, file: &Path, tizen_id: &str) -> Res<String> {
    let name = file.file_name().and_then(|n| n.to_str()).ok_or("Couldn't read the file name")?;
    if let Some(tizen) = tizen {
        // Same way as Tizen Studio: copies the package to the TV and installs it.
        let dir = file.parent().ok_or("Folder not found")?;
        let (_, out) = run_timeout(
            crate::util::cmd(tizen).args(["install", "-s", serial, "-n", name, "--"]).arg(dir),
            600,
        )?;
        let low = out.to_lowercase();
        if low.contains("install failed") || low.contains("failed to install") || low.contains("error:") {
            return Err(tail(&out, 6));
        }
        if low.contains("successfully installed") || low.contains("install completed") {
            return Ok(tail(&out, 3));
        }
        return Err(format!("Couldn't confirm the install:\n{}", tail(&out, 6)));
    }
    let remote = format!("/home/owner/share/tmp/sdk_tools/tmp/{name}");
    let (ok, out) = run_timeout(crate::util::cmd(sdb).args(["-s", serial, "push"]).arg(file).arg(&remote), 600)?;
    if !ok {
        return Err(format!("Couldn't copy to the TV:\n{}", tail(&out, 4)));
    }
    let pkg = tizen_id.split('.').next().unwrap_or(tizen_id);
    let (_, out) = run_timeout(crate::util::cmd(sdb).args(["-s", serial, "shell", "0", "vd_appinstall", pkg, &remote]), 600)?;
    let low = out.to_lowercase();
    if low.contains("fail") || low.contains("error") {
        Err(tail(&out, 6))
    } else {
        Ok(tail(&out, 3))
    }
}

// ---------------------------------------------------------------------------------------------
// Commands for the page

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(err)?
}

#[tauri::command]
pub fn store_settings(app: AppHandle) -> Value {
    let st = app.state::<AppStore>();
    let s = st.settings();
    let own = s["token"].as_str().map_or(false, |t| !t.trim().is_empty());
    let use_gh = s["useGh"].as_bool() != Some(false);
    json!({
        "os": std::env::consts::OS,
        "registryUrl": s["registryUrl"].as_str().unwrap_or(""),
        "defaultRegistry": DEFAULT_REGISTRY,
        "tvIp": s["tvIp"].as_str().unwrap_or(""),
        "useGh": use_gh,
        "hasToken": own,
        "ghAvailable": which("gh").is_some(),
        "sdb": st.sdb().ok().map(|p| p.to_string_lossy().to_string()),
        "tizen": st.tizen().map(|p| p.to_string_lossy().to_string()),
        "tvApps": s["tvApps"].clone(),
        "tvName": s["tvName"].clone(),
    })
}

/// Changes Store settings. `token`: a new token, or "" to delete it; absent = unchanged.
#[tauri::command]
pub fn store_set_settings(app: AppHandle, patch: Value) -> Res<Value> {
    let st = app.state::<AppStore>();
    if let Some(ip) = patch["tvIp"].as_str() {
        if !ip.trim().is_empty() && !valid_host(ip.trim()) {
            return Err("The TV address is not valid".into());
        }
    }
    if let Some(u) = patch["registryUrl"].as_str() {
        let u = u.trim();
        if !u.is_empty() && !u.starts_with("https://") && !u.starts_with('/') && !u.starts_with("file:///") {
            return Err("The list address must start with https://".into());
        }
    }
    st.update_settings(|s| {
        for key in ["tvIp", "registryUrl", "sdbPath", "tizenPath"] {
            if let Some(v) = patch[key].as_str() {
                s.insert(key.into(), json!(v.trim()));
            }
        }
        if let Some(v) = patch["useGh"].as_bool() {
            s.insert("useGh".into(), json!(v));
        }
        if let Some(t) = patch["token"].as_str() {
            s.insert("token".into(), json!(t.trim()));
        }
    })?;
    if let Ok(mut g) = st.gh_token.lock() {
        *g = None;
    }
    Ok(store_settings(app.clone()))
}

#[tauri::command]
pub async fn store_registry(app: AppHandle) -> Res<Value> {
    blocking(move || {
        let st = app.state::<AppStore>();
        let s = st.settings();
        let url = s["registryUrl"].as_str().map(str::trim).filter(|u| !u.is_empty()).unwrap_or(DEFAULT_REGISTRY).to_string();
        match load_registry(&url, st.token().as_deref()) {
            Ok(mut reg) => {
                let _ = write_private(&st.cache_file, serde_json::to_string(&reg).map_err(err)?.as_bytes());
                reg["source"] = json!(url);
                Ok(reg)
            }
            Err(e) => match fs::read_to_string(&st.cache_file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
                Some(mut reg) => {
                    reg["source"] = json!(url);
                    reg["offline"] = json!(e);
                    Ok(reg)
                }
                None => Err(format!("Couldn't load the app list: {e}")),
            },
        }
    })
    .await
}

#[tauri::command]
pub async fn store_releases(app: AppHandle, repos: Vec<String>) -> Res<Value> {
    blocking(move || {
        let token = app.state::<AppStore>().token();
        let mut unique: Vec<String> = repos.into_iter().filter(|r| valid_repo(r)).collect();
        unique.sort();
        unique.dedup();
        let handles: Vec<_> = unique
            .into_iter()
            .map(|repo| {
                let t = token.clone();
                thread::spawn(move || {
                    let v = latest_release(&repo, t.as_deref());
                    (repo, v)
                })
            })
            .collect();
        let mut out = Map::new();
        for h in handles {
            if let Ok((repo, v)) = h.join() {
                out.insert(repo, v);
            }
        }
        Ok(Value::Object(out))
    })
    .await
}

#[tauri::command]
pub async fn store_deb_versions(packages: Vec<String>) -> Res<Value> {
    blocking(move || {
        let mut out = Map::new();
        for p in packages.into_iter().filter(|p| valid_package(p)) {
            let v = deb_version(&p);
            out.insert(p, json!(v));
        }
        Ok(Value::Object(out))
    })
    .await
}

#[tauri::command]
pub async fn store_download(app: AppHandle, id: String, key: String, name: String, api: String, direct: String) -> Res<String> {
    blocking(move || {
        let st = app.state::<AppStore>();
        let token = st.token();
        let path = download(&app, &st.downloads, token.as_deref(), &id, &key, &name, &api, &direct)?;
        Ok(path.to_string_lossy().to_string())
    })
    .await
}

#[tauri::command]
pub async fn store_install_deb(app: AppHandle, id: String, key: String, path: String) -> Res<()> {
    blocking(move || {
        if !cfg!(target_os = "linux") {
            return Err("This is a Linux package (.deb). It can't be installed on this computer; the Store needs a Windows file for this app.".into());
        }
        let file = app.state::<AppStore>().checked_download(&path, "deb")?;
        let _ = app.emit("store-progress", json!({ "id": id, "key": key, "phase": "install" }));
        let file = file.to_str().ok_or("Couldn't read the file path")?.to_string();
        run_root(&["apt-get", "install", "-y", "--allow-downgrades", &file])
    })
    .await
}

/// Installed Windows programs of the Store: app id → version.
#[tauri::command]
pub fn store_exe_versions(app: AppHandle) -> Value {
    let apps = app.state::<AppStore>().settings()["winApps"].clone();
    let found: Map<String, Value> = apps
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, a)| a["program"].as_str().and_then(installed_exe).is_some())
        .map(|(id, a)| (id.clone(), a["version"].clone()))
        .collect();
    Value::Object(found)
}

#[tauri::command]
pub async fn store_install_exe(app: AppHandle, id: String, key: String, path: String, program: String, version: String) -> Res<()> {
    blocking(move || {
        if !cfg!(windows) {
            return Err("This app is for Windows".into());
        }
        if !valid_program(&program) {
            return Err("Invalid program name".into());
        }
        let st = app.state::<AppStore>();
        let file = st.checked_download(&path, "exe")?;
        let _ = app.emit("store-progress", json!({ "id": id, "key": key, "phase": "install" }));
        let exe = place_exe(&programs_dir().ok_or("Programs folder not found")?, &program, &file)?;
        st.update_settings(|s| {
            let apps = s.entry("winApps").or_insert_with(|| json!({}));
            if !apps.is_object() {
                *apps = json!({});
            }
            apps[&id] = json!({ "program": program, "version": version });
        })?;
        // The program works without its shortcut, so a failure here doesn't undo the install.
        if let Some(link) = start_menu_link(&program) {
            if let Err(e) = make_shortcut(&exe, &link) {
                eprintln!("store: Start menu shortcut: {e}");
            }
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn store_remove_exe(app: AppHandle, id: String, program: String) -> Res<()> {
    blocking(move || {
        if let Some(exe) = installed_exe(&program) {
            fs::remove_file(&exe).map_err(|e| format!("Couldn't remove {program}. Close it first if it is open. ({e})"))?;
            if let Some(dir) = exe.parent() {
                for e in fs::read_dir(dir).into_iter().flatten().flatten() {
                    if e.path().extension().map_or(false, |x| x == "old" || x == "new") {
                        let _ = fs::remove_file(e.path());
                    }
                }
                let _ = fs::remove_dir(dir); // only when empty
            }
            if let Some(link) = start_menu_link(&program) {
                let _ = fs::remove_file(link);
            }
        }
        app.state::<AppStore>().update_settings(|s| {
            if let Some(apps) = s.get_mut("winApps").and_then(Value::as_object_mut) {
                apps.remove(&id);
            }
        })
    })
    .await
}

#[tauri::command]
pub fn store_launch_exe(program: String) -> Res<()> {
    let exe = installed_exe(&program).ok_or_else(|| format!("{program} is not installed"))?;
    crate::util::cmd(exe).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(|_| ()).map_err(err)
}

/// Programs with their own setup: program name → installed version.
#[tauri::command]
pub async fn store_setup_versions(programs: Vec<String>) -> Res<Value> {
    blocking(move || {
        let found: Map<String, Value> = setup_entries(&programs)
            .into_iter()
            .filter_map(|(k, v)| v["v"].as_str().filter(|s| !s.is_empty()).map(|s| (k, json!(s))))
            .collect();
        Ok(Value::Object(found))
    })
    .await
}

/// Starts the downloaded setup in its own window. It isn't waited for: the user goes through it,
/// and a setup that updates DotBase itself asks to close DotBase first.
#[tauri::command]
pub async fn store_install_setup(app: AppHandle, id: String, key: String, path: String) -> Res<()> {
    blocking(move || {
        if !cfg!(windows) {
            return Err("This setup is for Windows".into());
        }
        let file = app.state::<AppStore>().checked_download(&path, "exe")?;
        let mut magic = [0u8; 2];
        fs::File::open(&file).and_then(|mut f| f.read_exact(&mut magic)).map_err(err)?;
        if &magic != b"MZ" {
            return Err("The downloaded file is not a Windows program".into());
        }
        let _ = app.emit("store-progress", json!({ "id": id, "key": key, "phase": "install" }));
        shell_open(&file, "")
    })
    .await
}

#[tauri::command]
pub async fn store_remove_setup(program: String) -> Res<()> {
    blocking(move || {
        if !valid_program(&program) {
            return Err("Invalid program name".into());
        }
        let e = setup_entry(&program).ok_or_else(|| format!("{program} is not installed"))?;
        let (exe, args) = split_command(&e.uninstall).ok_or("The uninstaller was not found")?;
        if !exe.is_file() {
            return Err("The uninstaller was not found".into());
        }
        shell_open(&exe, &args)
    })
    .await
}

#[tauri::command]
pub async fn store_launch_setup(program: String) -> Res<()> {
    blocking(move || {
        if !valid_program(&program) {
            return Err("Invalid program name".into());
        }
        let e = setup_entry(&program).ok_or_else(|| format!("{program} is not installed"))?;
        let exe = split_command(&e.icon)
            .map(|(p, _)| p)
            .filter(|p| p.is_file())
            .or_else(|| split_command(&e.uninstall).and_then(|(u, _)| u.parent().map(|d| d.join(format!("{program}.exe")))).filter(|p| p.is_file()))
            .ok_or_else(|| format!("Couldn't find {program}.exe"))?;
        crate::util::cmd(exe).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(|_| ()).map_err(err)
    })
    .await
}

#[tauri::command]
pub async fn store_remove_deb(pkg: String) -> Res<()> {
    blocking(move || {
        if !valid_package(&pkg) {
            return Err("Invalid package name".into());
        }
        run_root(&["apt-get", "remove", "-y", &pkg])
    })
    .await
}

#[tauri::command]
pub fn store_launch(pkg: String, cmd: Vec<String>) -> Res<()> {
    let (program, args) = cmd.split_first().ok_or("No open command")?;
    if !valid_package(&pkg) || !ok_part(program) {
        return Err("Invalid open command".into());
    }
    let path = package_program(&pkg, program).ok_or_else(|| format!("{program} was not installed by this package"))?;
    let mut child = crate::util::cmd(path)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(err)?;
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[tauri::command]
pub async fn store_reveal(app: AppHandle, path: String) -> Res<()> {
    blocking(move || {
        let st = app.state::<AppStore>();
        let file = st
            .checked_download(&path, "deb")
            .or_else(|_| st.checked_download(&path, "exe"))
            .or_else(|_| st.checked_download(&path, "wgt"))
            .or_else(|_| st.checked_download(&path, "apk"))?;
        crate::system::reveal(&file)
    })
    .await
}

#[tauri::command]
pub async fn store_tv_connect(app: AppHandle, ip: Option<String>) -> Res<Value> {
    blocking(move || {
        let st = app.state::<AppStore>();
        let ip = match ip.map(|i| i.trim().to_string()).filter(|i| !i.is_empty()) {
            Some(i) => i,
            None => st.tv_ip()?,
        };
        let res = sdb_connect(&st.sdb()?, &ip)?;
        let name = res["name"].clone();
        let _ = st.update_settings(|s| {
            s.insert("tvName".into(), name);
        });
        Ok(res)
    })
    .await
}

#[tauri::command]
pub async fn store_tv_apps(app: AppHandle) -> Res<Value> {
    blocking(move || {
        let st = app.state::<AppStore>();
        let sdb = st.sdb()?;
        let conn = sdb_connect(&sdb, &st.tv_ip()?)?;
        let apps = tv_app_list(&sdb, conn["serial"].as_str().unwrap_or(""))?;
        Ok(json!({ "tv": conn["name"], "apps": apps }))
    })
    .await
}

#[tauri::command]
pub async fn store_tv_install(app: AppHandle, id: String, key: String, path: String, tizen_id: String, version: String) -> Res<String> {
    blocking(move || {
        let st = app.state::<AppStore>();
        if !valid_tizen_id(&tizen_id) {
            return Err("Invalid TV app id".into());
        }
        let file = st.checked_download(&path, "wgt")?;
        let sdb = st.sdb()?;
        let conn = sdb_connect(&sdb, &st.tv_ip()?)?;
        let serial = conn["serial"].as_str().unwrap_or("").to_string();
        let _ = app.emit("store-progress", json!({ "id": id, "key": key, "phase": "install" }));
        let log = tv_install_file(&sdb, st.tizen().as_deref(), &serial, &file, &tizen_id)?;
        st.update_settings(|s| {
            let apps = s.entry("tvApps").or_insert_with(|| json!({}));
            if !apps.is_object() {
                *apps = json!({});
            }
            apps[&id] = json!(version);
        })?;
        Ok(log)
    })
    .await
}

#[tauri::command]
pub async fn store_tv_remove(app: AppHandle, id: String, tizen_id: String) -> Res<()> {
    blocking(move || {
        let st = app.state::<AppStore>();
        if !valid_tizen_id(&tizen_id) {
            return Err("Invalid TV app id".into());
        }
        let sdb = st.sdb()?;
        let conn = sdb_connect(&sdb, &st.tv_ip()?)?;
        let serial = conn["serial"].as_str().unwrap_or("").to_string();
        let pkg = tizen_id.split('.').next().unwrap_or(&tizen_id).to_string();
        let (_, out) = match st.tizen() {
            Some(t) => run_timeout(crate::util::cmd(t).args(["uninstall", "-s", &serial, "-p", &pkg]), 180)?,
            None => run_timeout(crate::util::cmd(&sdb).args(["-s", &serial, "shell", "0", "vd_appuninstall", &tizen_id]), 180)?,
        };
        let low = out.to_lowercase();
        if low.contains("fail") || low.contains("error") {
            return Err(tail(&out, 6));
        }
        st.update_settings(|s| {
            if let Some(apps) = s.get_mut("tvApps").and_then(Value::as_object_mut) {
                apps.remove(&id);
            }
        })
    })
    .await
}

#[tauri::command]
pub async fn store_tv_launch(app: AppHandle, tizen_id: String) -> Res<()> {
    blocking(move || {
        let st = app.state::<AppStore>();
        if !valid_tizen_id(&tizen_id) {
            return Err("Invalid TV app id".into());
        }
        let sdb = st.sdb()?;
        let conn = sdb_connect(&sdb, &st.tv_ip()?)?;
        let serial = conn["serial"].as_str().unwrap_or("").to_string();
        let (_, out) = run_timeout(crate::util::cmd(&sdb).args(["-s", &serial, "shell", "0", "was_execute", &tizen_id]), 60)?;
        if out.to_lowercase().contains("fail") {
            return Err(tail(&out, 4));
        }
        Ok(())
    })
    .await
}

/// Self-test: `DOTBASE_STORE_TEST=… dotbase --app store` runs the Store's own buttons in order
/// and writes what happened here (used to test a release before shipping it).
#[tauri::command]
pub fn store_test_log(line: String) -> Res<()> {
    let Some(file) = std::env::var_os("DOTBASE_STORE_TEST_LOG") else { return Ok(()) };
    let mut f = fs::OpenOptions::new().create(true).append(true).open(file).map_err(err)?;
    writeln!(f, "{line}").map_err(err)
}

/// A QR code (SVG) for an Android app's download link, so the phone can scan it.
#[tauri::command]
pub fn store_qr(text: String) -> Res<String> {
    if !text.starts_with("https://") || text.len() > 1000 {
        return Err("Not a download link".into());
    }
    Ok(crate::lan::qr_svg(&text))
}

pub fn test_spec() -> Option<String> {
    std::env::var("DOTBASE_STORE_TEST").ok().filter(|s| !s.trim().is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        use std::cmp::Ordering::*;
        assert_eq!(cmp_version("1.2.10", "v1.2.9"), Greater);
        assert_eq!(cmp_version("0.2.0", "0.2"), Equal);
        assert_eq!(cmp_version("0.1.9", "0.2.0"), Less);
    }

    #[test]
    fn patterns() {
        assert!(glob("DotBase_*_amd64.deb", "DotBase_3.5.0_amd64.deb"));
        assert!(glob("dotbase_*_AMD64.deb", "DotBase_3.5.0_amd64.deb"));
        assert!(!glob("DotBase_*_amd64.deb", "DotBase_3.5.0_arm64.deb"));
        assert!(glob("DBMusic*.wgt", "DBMusic-1.0.0.wgt"));
        assert!(glob("?B*", "DB"));
        assert!(!glob("*.wgt", "x.wgt.part"));
    }

    #[test]
    fn windows_programs() {
        assert!(valid_program("Surf"));
        assert!(!valid_program("..") && !valid_program("a/b") && !valid_program("a\\b") && !valid_program(""));
        assert!(glob("Surf_*_x64.exe", "Surf_0.2.1_x64.exe"));
        let tmp = std::env::temp_dir().join(format!("dotbase-exe-{}", crate::util::random_hex(6).unwrap()));
        fs::create_dir_all(&tmp).unwrap();
        let dl = tmp.join("dl.exe");
        for body in ["MZ one", "MZ two"] {
            fs::write(&dl, body).unwrap();
            let exe = place_exe(&tmp, "Surf", &dl).unwrap();
            assert_eq!(fs::read_to_string(&exe).unwrap(), body);
            assert_eq!(fs::read_dir(exe.parent().unwrap()).unwrap().count(), 1);
        }
        fs::write(&dl, "<html>").unwrap();
        assert!(place_exe(&tmp, "Surf", &dl).is_err());
        assert_eq!(fs::read_to_string(exe_in(&tmp, "Surf")).unwrap(), "MZ two");
        fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn setup_commands() {
        let (exe, args) = split_command(r#""C:\Users\Ömer\AppData\Local\DotBase\uninstall.exe""#).unwrap();
        assert_eq!(exe, PathBuf::from(r"C:\Users\Ömer\AppData\Local\DotBase\uninstall.exe"));
        assert_eq!(args, "");
        let (exe, args) = split_command(r#""C:\x y\uninstall.exe" /S"#).unwrap();
        assert_eq!((exe, args.as_str()), (PathBuf::from(r"C:\x y\uninstall.exe"), "/S"));
        let (exe, args) = split_command(r"C:\Apps\DotBase\DotBase.exe,0").unwrap();
        assert_eq!((exe, args.as_str()), (PathBuf::from(r"C:\Apps\DotBase\DotBase.exe"), ""));
        assert!(split_command("rundll32 something").is_none());
        assert!(split_command("").is_none());
    }

    #[test]
    fn names() {
        assert!(valid_repo("vagres91/dotbase-store"));
        assert!(!valid_repo("vagres91/../x"));
        assert!(!valid_repo("a/b/c"));
        assert!(valid_package("dotbase"));
        assert!(!valid_package("dotbase; rm"));
        assert!(valid_tizen_id("DBMusicTV1.DBMusic"));
        assert!(!valid_tizen_id("x;y"));
        assert!(valid_host("192.168.1.30"));
        assert!(!valid_host("1.2.3.4;id"));
        assert!(safe_file_name("DotBase_3.5.0_amd64.deb"));
        assert!(!safe_file_name("../x.deb"));
    }

    /// Needs the network: `cargo test -- --ignored live_registry`
    #[test]
    #[ignore]
    fn live_registry() {
        let reg = load_registry(DEFAULT_REGISTRY, gh_token().as_deref()).expect("registry");
        let apps = reg["apps"].as_array().unwrap();
        assert!(apps.len() >= 11, "{} apps", apps.len());
        assert!(apps.iter().all(|a| a["iconData"].as_str().map_or(false, |d| d.starts_with("data:image/"))));
        let rel = latest_release("vagres91/dotbase-store", None);
        println!("{rel}");
    }
}
