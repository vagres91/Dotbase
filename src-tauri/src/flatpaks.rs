//! Flatpak apps in the DotBase Store. What exists comes from Flathub's web API; installing,
//! updating and removing goes through the `flatpak` program, which asks for the password itself
//! (polkit). People never have to add anything: a missing `flatpak` or Flathub source is set up
//! with the first install.

use crate::{
    appstore::{agent, blocking, http_error, read_bytes, run_root, tail, which},
    util::{err, Res},
};
use base64::Engine;
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    path::PathBuf,
    process::Stdio,
    sync::mpsc,
    thread,
};
use tauri::{AppHandle, Emitter};

const API: &str = "https://flathub.org/api/v2";
const REMOTE: &str = "https://dl.flathub.org/repo/flathub.flatpakrepo";
const PER_PAGE: usize = 48;

// ---------------------------------------------------------------------------------------------
// Flathub

fn valid_id(id: &str) -> bool {
    id.len() <= 255 && id.contains('.') && !id.starts_with(['-', '.']) && id.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

fn valid_word(w: &str) -> bool {
    !w.is_empty() && w.len() <= 40 && w.chars().all(|c| c.is_ascii_alphanumeric())
}

fn answer(r: Result<ureq::Response, ureq::Error>) -> Res<Value> {
    let r = r.map_err(|e| format!("Can't reach Flathub: {}", http_error(e)))?;
    serde_json::from_slice(&read_bytes(r, 16 << 20)?).map_err(|_| "Flathub sent an unexpected answer".into())
}

fn get(path: &str) -> Res<Value> {
    answer(agent(5).get(&format!("{API}{path}")).set("Accept", "application/json").call())
}

fn search(text: &str, filter: Option<(&str, &str)>, page: usize) -> Res<Value> {
    let filters: Vec<Value> = filter.iter().map(|(k, v)| json!({ "filterType": k, "value": v })).collect();
    let body = json!({ "query": text, "filters": filters, "hits_per_page": PER_PAGE, "page": page });
    answer(agent(5).post(&format!("{API}/search")).set("Content-Type", "application/json").send_string(&body.to_string()))
}

/// A search hit as the page wants it (the same fields as snaps.rs gives).
fn slim(h: &Value) -> Option<Value> {
    let id = h["app_id"].as_str().filter(|i| valid_id(i))?;
    if h["arches"].as_array().map_or(false, |a| !a.is_empty() && !a.iter().any(|x| x == std::env::consts::ARCH)) {
        return None;
    }
    Some(json!({
        "src": "flatpak", "id": id, "title": h["name"].as_str().filter(|n| !n.is_empty()).unwrap_or(id),
        "summary": h["summary"], "publisher": h["developer_name"], "verified": h["verification_verified"] == true,
        "icon": h["icon"].as_str().filter(|i| i.starts_with("https://")),
    }))
}

/// The full description of one app: Flathub's AppStream data.
fn full(a: &Value) -> Option<Value> {
    let id = a["id"].as_str().map(|i| i.trim_end_matches(".desktop")).filter(|i| valid_id(i))?;
    let shots: Vec<&str> = a["screenshots"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let width = |z: &Value| z["width"].as_str().and_then(|w| w.parse::<u32>().ok()).unwrap_or(0);
            let sizes = s["sizes"].as_array()?;
            // The smallest one that still looks sharp, else the biggest there is.
            sizes.iter().filter(|z| width(z) >= 600).min_by_key(|z| width(z)).or(sizes.iter().max_by_key(|z| width(z)))?["src"].as_str()
        })
        .filter(|u| u.starts_with("https://"))
        .take(6)
        .collect();
    Some(json!({
        "src": "flatpak", "id": id, "title": a["name"], "summary": a["summary"], "publisher": a["developer_name"],
        "description": a["description"].as_str().map(plain), "icon": a["icon"].as_str().filter(|i| i.starts_with("https://")),
        "version": a["releases"][0]["version"], "license": a["project_license"], "shots": shots,
    }))
}

/// AppStream descriptions are small HTML (p, ul, ol, li, em, code).
fn plain(html: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    while let Some(i) = rest.find('<') {
        out.push_str(&rest[..i]);
        let Some(end) = rest[i..].find('>') else { break };
        match rest[i + 1..i + end].trim() {
            "/p" => out.push_str("\n\n"),
            "/ul" | "/ol" => out.push('\n'),
            "li" => out.push_str("• "),
            "/li" => out.push('\n'),
            _ => {}
        }
        rest = &rest[i + end + 1..];
    }
    if !rest.starts_with('<') {
        out.push_str(rest);
    }
    let text = out.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&");
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    let mut text = lines.join("\n");
    while text.contains("\n\n\n") {
        text = text.replace("\n\n\n", "\n\n");
    }
    text.trim().to_string()
}

fn picks(day: &str) -> Res<Vec<Value>> {
    if day.len() != 10 || !day.chars().all(|c| c.is_ascii_digit() || c == '-') {
        return Err("Invalid date".into());
    }
    let week = get(&format!("/app-picks/apps-of-the-week/{day}"))?;
    let handles: Vec<_> = week["apps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| a["app_id"].as_str().filter(|i| valid_id(i)).map(str::to_string))
        .take(8)
        .map(|id| thread::spawn(move || get(&format!("/appstream/{id}")).ok().and_then(|a| full(&a))))
        .collect();
    Ok(handles.into_iter().filter_map(|h| h.join().ok().flatten()).collect())
}

// ---------------------------------------------------------------------------------------------
// The flatpak program

fn flatpak() -> std::process::Command {
    let mut c = crate::util::cmd("flatpak");
    c.stdin(Stdio::null());
    c
}

/// Tab-separated columns, one app a line.
fn table(args: &[&str]) -> Res<Vec<Vec<String>>> {
    let out = flatpak().args(args).output().map_err(err)?;
    if !out.status.success() {
        return Err(reason(&String::from_utf8_lossy(&out.stderr)));
    }
    Ok(String::from_utf8_lossy(&out.stdout).lines().filter(|l| !l.trim().is_empty()).map(|l| l.split('\t').map(|c| c.trim().to_string()).collect()).collect())
}

fn icon_roots() -> Vec<PathBuf> {
    let user = crate::util::home().map(|h| h.join(".local/share/flatpak"));
    [Some(PathBuf::from("/var/lib/flatpak")), user].into_iter().flatten().map(|r| r.join("exports/share/icons/hicolor")).collect()
}

fn local_icon(id: &str) -> Option<String> {
    for root in icon_roots() {
        for (dir, ext, mime) in [("128x128", "png", "image/png"), ("scalable", "svg", "image/svg+xml"), ("256x256", "png", "image/png"), ("64x64", "png", "image/png"), ("512x512", "png", "image/png")] {
            let Ok(data) = fs::read(root.join(dir).join("apps").join(format!("{id}.{ext}"))) else { continue };
            if data.len() <= 2 << 20 {
                return Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(data)));
            }
        }
    }
    None
}

fn installed() -> Res<Vec<Value>> {
    if which("flatpak").is_none() {
        return Ok(vec![]);
    }
    Ok(table(&["list", "--columns=application,name,description,version,installation,options"])?
        .into_iter()
        .filter(|r| r.len() >= 6 && valid_id(&r[0]))
        .map(|r| {
            // Runtimes are listed too: that is how add-ons show as installed.
            let part = r[5].split(',').any(|o| o == "runtime");
            json!({
                "src": "flatpak", "id": r[0], "title": if r[1].is_empty() { &r[0] } else { &r[1] }, "summary": r[2], "version": r[3],
                "user": r[4] == "user", "part": part, "open": !part, "icon": if part { None } else { local_icon(&r[0]) },
            })
        })
        .collect())
}

/// "Installing 2/3…  45%  1.2 MB/s" → the whole job in percent.
fn percent(line: &str) -> Option<u64> {
    let words: Vec<&str> = line.split_whitespace().collect();
    let p: u64 = words.iter().rev().find_map(|w| w.strip_suffix('%'))?.parse().ok()?;
    let step = words.iter().find_map(|w| {
        let (n, of) = w.trim_end_matches(|c: char| !c.is_ascii_digit()).split_once('/')?;
        Some((n.parse::<u64>().ok()?, of.parse::<u64>().ok()?))
    });
    let (n, of) = step.filter(|(n, of)| *n >= 1 && n <= of).unwrap_or((1, 1));
    Some(((n - 1) * 100 + p.min(100)) / of)
}

fn reason(text: &str) -> String {
    if text.contains("not allowed for user") || text.contains("NotAuthorized") || text.contains("Not authorized") {
        return "The password wasn't given. Nothing was changed.".into();
    }
    let errors: Vec<&str> = text.lines().filter_map(|l| l.trim().strip_prefix("error: ")).collect();
    tail(&if errors.is_empty() { text.to_string() } else { errors.join("\n") }, 6)
}

fn run(args: &[&str], mut progress: impl FnMut(u64)) -> Res<()> {
    let mut child = flatpak()
        .args(args)
        .env("LC_ALL", "C.UTF-8")
        .env("FLATPAK_FANCY_OUTPUT", "0")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Couldn't start flatpak: {e}"))?;
    let (tx, rx) = mpsc::channel::<String>();
    let mut out = child.stdout.take().ok_or("No output")?;
    thread::spawn(move || {
        let (mut buf, mut line) = ([0u8; 4096], Vec::new());
        while let Ok(n) = out.read(&mut buf) {
            if n == 0 {
                break;
            }
            for b in &buf[..n] {
                if matches!(b, b'\n' | b'\r') {
                    let _ = tx.send(String::from_utf8_lossy(&line).into_owned());
                    line.clear();
                } else {
                    line.push(*b);
                }
            }
        }
    });
    let mut errors = child.stderr.take().ok_or("No output")?;
    let errors = thread::spawn(move || {
        let mut text = String::new();
        let _ = errors.read_to_string(&mut text);
        text
    });
    let mut last = None;
    for line in rx {
        let p = percent(&line);
        if p.is_some() && p != last {
            last = p;
            progress(p.unwrap_or(0));
        }
    }
    let ok = child.wait().map_err(err)?.success();
    let text = errors.join().unwrap_or_default();
    if ok { Ok(()) } else { Err(reason(&text)) }
}

/// Makes sure `flatpak` and its Flathub source are there for the whole computer. Asks for the
/// password only when something is missing.
fn ensure() -> Res<()> {
    if which("flatpak").is_none() {
        if which("apt-get").is_none() {
            return Err("Install the \"flatpak\" package with your system's package manager.".into());
        }
        let add = format!("apt-get update; apt-get install -y flatpak && flatpak remote-add --system --if-not-exists flathub {REMOTE}");
        return run_root(&["sh", "-c", &add]);
    }
    if table(&["remotes", "--system", "--columns=name"])?.iter().any(|r| r[0] == "flathub") {
        return Ok(());
    }
    run_root(&["flatpak", "remote-add", "--system", "--if-not-exists", "flathub", REMOTE])
}

fn change(id: &str, action: &str, user: bool, progress: impl FnMut(u64)) -> Res<()> {
    if !valid_id(id) {
        return Err("Invalid app name".into());
    }
    let place = if user { "--user" } else { "--system" };
    match action {
        "install" => {
            ensure()?;
            run(&["install", "-y", "--system", "flathub", id], progress)
        }
        "refresh" => run(&["update", "-y", place, id], progress),
        "remove" => run(&["uninstall", "-y", place, id], progress),
        _ => Err("Unknown action".into()),
    }
}

// ---------------------------------------------------------------------------------------------
// Commands for the page

/// `supported`: Flatpak apps can be had here (at worst it is set up with the first one).
#[tauri::command]
pub async fn flatpak_status() -> Res<Value> {
    blocking(|| {
        let linux = cfg!(target_os = "linux");
        let ready = linux && which("flatpak").is_some();
        Ok(json!({ "supported": linux && (ready || which("apt-get").is_some()), "ready": ready }))
    })
    .await
}

#[tauri::command]
pub async fn flatpak_setup() -> Res<()> {
    blocking(ensure).await
}

#[tauri::command]
pub async fn flatpak_installed() -> Res<Vec<Value>> {
    blocking(installed).await
}

/// Ids (with the new version, when Flathub says it) of installed apps that have an update.
#[tauri::command]
pub async fn flatpak_updates() -> Res<Vec<Value>> {
    blocking(|| {
        if which("flatpak").is_none() {
            return Ok(vec![]);
        }
        let list = table(&["remote-ls", "--updates", "--app", "--columns=application,version"])?;
        Ok(list.into_iter().filter(|r| valid_id(&r[0])).map(|r| json!({ "src": "flatpak", "id": r[0], "version": r.get(1) })).collect())
    })
    .await
}

/// `kind`: search (a text), popular, picks (a date), category, group ("category/Group"), topic, addons.
#[tauri::command]
pub async fn flatpak_find(kind: String, value: String, page: usize) -> Res<Value> {
    blocking(move || {
        let (page, v) = (page.max(1), value.trim());
        let paged = format!("page={page}&per_page={PER_PAGE}");
        let r = match kind.as_str() {
            "picks" => return Ok(json!({ "items": picks(v)?, "more": false })),
            "search" => search(v, None, page)?,
            "addons" => search(v, Some(("type", "addon")), page)?,
            "topic" if valid_word(v) => search("", Some(("sub_categories", v)), page)?,
            "popular" => get(&format!("/collection/popular?{paged}"))?,
            "category" if valid_word(v) => get(&format!("/collection/category/{v}?{paged}"))?,
            "group" => match v.split_once('/') {
                Some((c, g)) if valid_word(c) && valid_word(g) => get(&format!("/collection/category/{c}/subcategories?subcategory={g}&{paged}"))?,
                _ => return Err("Unknown list".into()),
            },
            _ => return Err("Unknown list".into()),
        };
        let items: Vec<Value> = r["hits"].as_array().into_iter().flatten().filter_map(slim).collect();
        Ok(json!({ "items": items, "more": r["totalPages"].as_u64().map_or(false, |t| (page as u64) < t) }))
    })
    .await
}

#[tauri::command]
pub async fn flatpak_detail(id: String) -> Res<Value> {
    blocking(move || {
        if !valid_id(&id) {
            return Err("Invalid app name".into());
        }
        full(&get(&format!("/appstream/{id}"))?).ok_or_else(|| "Flathub sent an unexpected answer".into())
    })
    .await
}

#[tauri::command]
pub async fn flatpak_change(app: AppHandle, key: String, id: String, action: String, user: bool) -> Res<()> {
    blocking(move || {
        change(&id, &action, user, |percent| {
            let _ = app.emit("store-progress", json!({ "key": key, "phase": "percent", "percent": percent }));
        })
    })
    .await
}

#[tauri::command]
pub async fn flatpak_open(id: String) -> Res<()> {
    blocking(move || {
        if !valid_id(&id) {
            return Err("Invalid app name".into());
        }
        let mut child = flatpak().args(["run", &id]).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(err)?;
        thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_lines() {
        assert_eq!(percent("Installing 2/2…  ████▌        50%  1.2 MB/s"), Some(75));
        assert_eq!(percent("Updating…   7%  800 bytes/s  00:10"), Some(7));
        assert_eq!(percent("Installing 1/2…"), None);
        assert_eq!(percent("Installation complete."), None);
    }

    #[test]
    fn ids() {
        assert!(valid_id("org.videolan.VLC") && valid_id("io.github.some-one.App_2"));
        assert!(!valid_id("--user") && !valid_id("vlc") && !valid_id("a.b/c") && !valid_id("a.b c") && !valid_id("-a.b"));
        assert!(change("--user", "install", false, |_| {}).is_err());
    }

    #[test]
    fn hits_and_details() {
        let hit = json!({ "app_id": "org.x.App", "name": "App", "summary": "s", "developer_name": "X", "verification_verified": true, "icon": "https://i/x.png", "arches": [std::env::consts::ARCH] });
        assert_eq!(slim(&hit).unwrap()["verified"], true);
        assert!(slim(&json!({ "app_id": "org.x.App", "name": "App", "arches": ["other"] })).is_none());
        let a = json!({ "id": "org.x.App.desktop", "name": "App", "description": "<p>One &amp; two</p><ul><li>a</li><li>b</li></ul><p>End",
            "releases": [{ "version": "2.0" }],
            "screenshots": [{ "sizes": [{ "width": "224", "src": "https://s/224" }, { "width": "752", "src": "https://s/752" }, { "width": "1504", "src": "https://s/1504" }] }] });
        let d = full(&a).unwrap();
        assert_eq!((&d["id"], &d["version"], &d["shots"]), (&json!("org.x.App"), &json!("2.0"), &json!(["https://s/752"])));
        assert_eq!(d["description"], "One & two\n\n• a\n• b\n\nEnd");
    }

    #[test]
    fn errors() {
        assert_eq!(reason("Looking…\nerror: Nothing matches x in remote flathub\n"), "Nothing matches x in remote flathub");
        assert!(reason("error: Flatpak system operation Deploy not allowed for user").starts_with("The password"));
    }

    /// Needs flatpak with a "flathub" source: DOTBASE_FLATPAK_ID=org.x.App cargo test -- --ignored live_flatpak
    #[test]
    #[ignore]
    fn live_flatpak() {
        let id = std::env::var("DOTBASE_FLATPAK_ID").unwrap();
        let has = || installed().unwrap().into_iter().find(|a| a["id"] == id.as_str());
        let mut seen = vec![];
        change(&id, "install", false, |p| seen.push(p)).unwrap();
        println!("progress {seen:?}\n{}", has().unwrap());
        change(&id, "refresh", false, |_| {}).unwrap();
        change(&id, "remove", false, |_| {}).unwrap();
        assert!(has().is_none());
    }
}
