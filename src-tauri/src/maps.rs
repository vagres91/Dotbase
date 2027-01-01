//! DB Map and DB Wiki talk to DotOS Server through DotBase's own local server, so the page
//! never needs the phone to allow other origins:
//! - `/maps/<file>.pmtiles`: the downloaded copy if there is one (hikes, no network), otherwise
//!   the phone's copy, byte ranges passed through (MapLibre reads only the tiles it shows).
//! - `/wiki/<path>`: the phone's kiwix-serve library. HTML pages get a small style and script
//!   (dark mode, font size, back / forward from DotBase) and root links kept inside `/wiki/`.
//!
//! Map files are downloaded to `<app data>/maps/` (resumable: a `.part` file continues).

use crate::dotos::{self, API_PORT, WIKI_PORT};
use crate::server::{serve_file, simple};
use crate::util::{err, millis, Res};
use serde_json::{json, Value};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    net::TcpStream,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

static DIR: OnceLock<PathBuf> = OnceLock::new();
static CANCEL: AtomicBool = AtomicBool::new(false);
/// The download in progress: (file name, bytes so far, total).
static DOWNLOAD: Mutex<Option<(String, u64, u64)>> = Mutex::new(None);

pub fn init(dir: PathBuf) {
    let _ = fs::create_dir_all(&dir);
    let _ = DIR.set(dir);
}

fn dir() -> Res<&'static PathBuf> {
    DIR.get().ok_or_else(|| "Maps are not ready".to_string())
}

pub fn valid_name(name: &str) -> bool {
    name.ends_with(".pmtiles")
        && name.len() <= 80
        && !name.starts_with('.')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

fn agent(read: Duration) -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(4)).timeout_read(read).build()
}

/* ---------- Local server routes ---------- */

/// `/maps/<file>`.
pub fn serve_map(out: &mut TcpStream, rest: &str, range: Option<&str>, head: bool) -> io::Result<()> {
    let name = rest.split(['?', '#']).next().unwrap_or("");
    if !valid_name(name) {
        return simple(out, "404 Not Found");
    }
    if let Ok(d) = dir() {
        let local = d.join(name);
        if local.is_file() {
            return serve_file(out, &local, range, head);
        }
    }
    let Some(base) = dotos::active(API_PORT) else {
        return simple(out, "503 Service Unavailable");
    };
    relay(out, &format!("{base}/maps/{name}"), range, head, None)
}

/// `/wiki/<path>`; `prefix` is "/<token>/wiki/".
pub fn serve_wiki(out: &mut TcpStream, rest: &str, range: Option<&str>, head: bool, prefix: &str) -> io::Result<()> {
    let Some(base) = dotos::active(WIKI_PORT) else {
        return simple(out, "503 Service Unavailable");
    };
    if rest.contains("..") || rest.starts_with('/') {
        return simple(out, "400 Bad Request");
    }
    relay(out, &format!("{base}/{rest}"), range, head, Some(prefix))
}

/// Fetches `url` (with the page's byte range) and writes the answer back. With `wiki`, HTML is
/// changed for the reader (see `wiki_html`).
fn relay(out: &mut TcpStream, url: &str, range: Option<&str>, head: bool, wiki: Option<&str>) -> io::Result<()> {
    let ag = if wiki.is_some() {
        // Redirects go back to the page, so its address (and relative links) stay right.
        ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(4)).timeout_read(Duration::from_secs(60)).redirects(0).build()
    } else {
        agent(Duration::from_secs(60))
    };
    let mut req = if head { ag.head(url) } else { ag.get(url) };
    if let Some(r) = range {
        req = req.set("Range", r);
    }
    let resp = match req.call() {
        Ok(r) => r,
        Err(ureq::Error::Status(code, r)) => {
            if code == 416 {
                let cr = r.header("Content-Range").unwrap_or("").to_string();
                return write!(out, "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: {cr}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            }
            return simple(out, &format!("{code} Error"));
        }
        Err(_) => return simple(out, "502 Bad Gateway"),
    };
    let status = resp.status();
    if (300..400).contains(&status) {
        let loc = resp.header("Location").unwrap_or("").to_string();
        let origin = url.splitn(4, '/').take(3).collect::<Vec<_>>().join("/");
        let loc = match (wiki, loc.strip_prefix(&origin).unwrap_or(&loc)) {
            (Some(prefix), l) if l.starts_with('/') && !l.starts_with("//") => format!("{prefix}{}", &l[1..]),
            (_, l) => l.to_string(),
        };
        return write!(out, "HTTP/1.1 {status} Redirect\r\nLocation: {loc}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    }
    let reason = if status == 206 { "Partial Content" } else { "OK" };
    let ctype = resp.header("Content-Type").unwrap_or("application/octet-stream").to_string();
    let mut extra = String::new();
    for h in ["Content-Range", "ETag", "Last-Modified", "Cache-Control"] {
        if let Some(v) = resp.header(h) {
            extra.push_str(&format!("{h}: {v}\r\n"));
        }
    }
    let common = format!("Access-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: Content-Range, Content-Length, ETag\r\nAccept-Ranges: bytes\r\nConnection: close\r\n");

    if let (Some(prefix), true) = (wiki, ctype.starts_with("text/html") && !head) {
        let mut body = String::new();
        resp.into_reader().take(32 * 1024 * 1024).read_to_string(&mut body)?;
        let body = wiki_html(&body, prefix);
        write!(out, "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\n{common}\r\n", body.len())?;
        return out.write_all(body.as_bytes());
    }
    let len = resp.header("Content-Length").map(|l| format!("Content-Length: {l}\r\n")).unwrap_or_default();
    write!(out, "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\n{len}{extra}{common}\r\n")?;
    if !head {
        io::copy(&mut resp.into_reader(), out)?;
    }
    Ok(())
}

/// The reader's style and script: dark mode and font size (kept in this frame's storage, set by
/// DotBase with postMessage), back / forward, and the page's address and title sent to DotBase.
const WIKI_HEAD: &str = r#"<style id="dbw-style"></style><script>
(function(){var K='dbwiki';function get(){try{return JSON.parse(localStorage.getItem(K)||'{}')}catch(e){return{}}}
function apply(o){var st=document.getElementById('dbw-style');if(!st)return;var f=o.font||100,css='html{font-size:'+f+'%!important}body{font-size:1rem}';
if(o.dark!==false){css+='html,body{background:#101114!important;color:#e6e6ea!important;color-scheme:dark}a,a:visited{color:#8ab4ff!important}'+
'div,section,article,header,footer,nav,aside,main,table,tbody,thead,tr,th,td,p,ul,ol,li,dl,dt,dd,span,blockquote,figure,figcaption,pre,code,center,font,.infobox,.navbox,.mw-body,#content{background-color:transparent!important;color:inherit!important}'+
'*{border-color:#30323a!important}th,thead td{background:#1b1d22!important}pre,code{background:#1b1d22!important}input,select,textarea,button{background:#1b1d22!important;color:#e6e6ea!important}'+
'img[src$=".svg"],img[src*=".svg?"],.mwe-math-fallback-image-inline,.mwe-math-fallback-image-display{filter:invert(.88) hue-rotate(180deg)}';}
st.textContent=css;}apply(get());
addEventListener('message',function(e){var d=e.data&&e.data.dbwiki;if(!d)return;if(d.cmd==='back')history.back();else if(d.cmd==='forward')history.forward();else{var o=get();for(var k in d)o[k]=d[k];try{localStorage.setItem(K,JSON.stringify(o))}catch(_){}apply(o);}});
function tell(){try{var p=location.pathname,i=p.indexOf('/wiki/');parent.postMessage({dbwikiPage:{path:(i>=0?p.slice(i+5):p)+location.search,title:document.title}},'*')}catch(e){}}
addEventListener('load',tell);addEventListener('pageshow',tell);
document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a)return;try{var u=new URL(a.getAttribute('href'),location.href);if(u.origin!==location.origin||!/\.pdf$/i.test(u.pathname))return;e.preventDefault();e.stopPropagation();var p=u.pathname,i=p.indexOf('/wiki/'),h=a.querySelector('h1,h2,h3,h4,b,strong');parent.postMessage({dbwikiPdf:{path:(i>=0?p.slice(i+5):p),title:((h?h.textContent:a.textContent)||'').trim().slice(0,200)}},'*')}catch(_){}},true);})();
</script>"#;

/// Root links ("/content/…", "/skin/…") stay inside the proxy; the reader's head goes in.
pub fn wiki_html(body: &str, prefix: &str) -> String {
    let mut out = String::with_capacity(body.len() + WIKI_HEAD.len() + 256);
    let mut rest = body;
    let pats = ["href=\"/", "src=\"/", "action=\"/", "href='/", "src='/", "action='/"];
    loop {
        let next = pats.iter().filter_map(|p| rest.find(p).map(|i| (i, *p))).min_by_key(|(i, _)| *i);
        let Some((i, p)) = next else {
            out.push_str(rest);
            break;
        };
        let after = &rest[i + p.len()..];
        out.push_str(&rest[..i + p.len() - 1]);
        if after.starts_with('/') {
            out.push('/'); // "//host/…": another site, left alone
        } else {
            out.push_str(prefix);
        }
        rest = after;
    }
    let lower = out.to_ascii_lowercase();
    if let Some(i) = lower.find("</head>") {
        out.insert_str(i, WIKI_HEAD);
    } else if let Some(i) = lower.find("<body") {
        out.insert_str(i, WIKI_HEAD);
    } else {
        out.insert_str(0, WIKI_HEAD);
    }
    out
}

/* ---------- Commands: map files ---------- */

fn first_u64(v: &Value, keys: &[&str]) -> Option<u64> {
    keys.iter().find_map(|k| v[*k].as_u64().or_else(|| v[*k].as_str().and_then(|s| s.parse().ok())))
}

/// The phone's map files ({ name, size, date }), whatever shape `/maps` answers in.
fn remote_list(base: &str) -> Res<Vec<Value>> {
    let r = agent(Duration::from_secs(10)).get(&format!("{base}/maps")).call().map_err(err)?;
    let v: Value = serde_json::from_str(&r.into_string().map_err(err)?).map_err(err)?;
    let list = v.as_array().or_else(|| v["maps"].as_array()).or_else(|| v["files"].as_array()).cloned().unwrap_or_default();
    Ok(list
        .into_iter()
        .filter_map(|f| {
            let name = f["name"].as_str().or_else(|| f["file"].as_str()).or_else(|| f.as_str())?.to_string();
            let size = first_u64(&f, &["size", "bytes", "length"]).unwrap_or(0);
            let date = f["date"].clone();
            let date = if date.is_null() { f["modified"].clone() } else { date };
            let date = if date.is_null() { f["updated_at"].clone() } else { date };
            valid_name(&name).then(|| json!({ "name": name, "size": size, "date": date }))
        })
        .collect())
}

fn local_info(name: &str) -> Value {
    let Ok(d) = dir() else { return Value::Null };
    match fs::metadata(d.join(name)) {
        Ok(m) if m.is_file() => json!({ "size": m.len(), "at": m.modified().map(millis).unwrap_or(0) }),
        _ => Value::Null,
    }
}

/// What the Map's download card shows: the phone's files, the copy on this device, a download
/// in progress, and whether the phone answers (`online`).
#[tauri::command]
pub async fn map_info(app: AppHandle, name: String) -> Res<Value> {
    if !valid_name(&name) {
        return Err("Invalid map".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let base = dotos::reachable(&app, API_PORT, "/maps").ok();
        let remote = base.as_deref().map(remote_list).transpose().unwrap_or(None).unwrap_or_default();
        let dl = DOWNLOAD.lock().ok().and_then(|d| d.clone()).map(|(n, got, total)| json!({ "name": n, "got": got, "total": total }));
        let part = dir().ok().and_then(|d| fs::metadata(d.join(format!("{name}.part"))).ok()).map(|m| m.len());
        Ok(json!({ "online": base.is_some(), "base": base, "remote": remote, "local": local_info(&name), "download": dl, "part": part }))
    })
    .await
    .map_err(err)?
}

/// Downloads `name` from the phone to this device in the background ("map-progress" events,
/// then "map-done"). A stopped download continues where it stopped.
#[tauri::command]
pub fn map_download(app: AppHandle, name: String) -> Res<()> {
    if !valid_name(&name) {
        return Err("Invalid map".into());
    }
    {
        let mut d = DOWNLOAD.lock().map_err(err)?;
        if d.is_some() {
            return Err("A map is already downloading".into());
        }
        *d = Some((name.clone(), 0, 0));
    }
    CANCEL.store(false, Ordering::SeqCst);
    std::thread::spawn(move || {
        let r = download(&app, &name);
        if let Ok(mut d) = DOWNLOAD.lock() {
            *d = None;
        }
        let _ = app.emit("map-done", json!({ "name": name, "ok": r.is_ok(), "error": r.err(), "local": local_info(&name) }));
    });
    Ok(())
}

fn download(app: &AppHandle, name: &str) -> Res<()> {
    let base = dotos::reachable(app, API_PORT, "/maps").map_err(|_| "Cannot reach DotOS Server".to_string())?;
    let d = dir()?;
    let part = d.join(format!("{name}.part"));
    let have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    let mut req = agent(Duration::from_secs(60)).get(&format!("{base}/maps/{name}"));
    if have > 0 {
        req = req.set("Range", &format!("bytes={have}-"));
    }
    let resp = req.call().map_err(err)?;
    let resumed = resp.status() == 206;
    let start = if resumed { have } else { 0 };
    let total = resp
        .header("Content-Range")
        .and_then(|c| c.rsplit('/').next())
        .and_then(|t| t.parse().ok())
        .or_else(|| resp.header("Content-Length").and_then(|l| l.parse::<u64>().ok()).map(|l| l + start))
        .unwrap_or(0);
    let mut file: File = if resumed {
        OpenOptions::new().append(true).open(&part).map_err(err)?
    } else {
        File::create(&part).map_err(err)?
    };
    let mut reader = resp.into_reader();
    let mut buf = vec![0u8; 256 * 1024];
    let (mut got, mut last) = (start, Instant::now());
    loop {
        if CANCEL.load(Ordering::SeqCst) {
            return Err("Stopped".into());
        }
        let n = reader.read(&mut buf).map_err(err)?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(err)?;
        got += n as u64;
        if last.elapsed() > Duration::from_millis(400) {
            last = Instant::now();
            if let Ok(mut d) = DOWNLOAD.lock() {
                *d = Some((name.to_string(), got, total));
            }
            let _ = app.emit("map-progress", json!({ "name": name, "got": got, "total": total }));
        }
    }
    file.flush().map_err(err)?;
    drop(file);
    if total > 0 && got < total {
        return Err("The download was cut off. Press Download again to continue.".into());
    }
    fs::rename(&part, d.join(name)).map_err(err)
}

#[tauri::command]
pub fn map_cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

/// Removes the downloaded copy (and a half-finished one); the map then reads from the phone.
#[tauri::command]
pub fn map_delete(name: String) -> Res<()> {
    if !valid_name(&name) {
        return Err("Invalid map".into());
    }
    let d = dir()?;
    let _ = fs::remove_file(d.join(format!("{name}.part")));
    match fs::remove_file(d.join(&name)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(err(e)),
        _ => Ok(()),
    }
}

/* ---------- Commands: Wiki ---------- */

/// Finds the library (Tailscale first, then home). Err "unreachable" when neither answers.
#[tauri::command]
pub async fn wiki_probe(app: AppHandle) -> Res<String> {
    tauri::async_runtime::spawn_blocking(move || dotos::reachable(&app, WIKI_PORT, "/catalog/v2/root.xml").or_else(|_| dotos::reachable(&app, WIKI_PORT, "/")))
        .await
        .map_err(err)?
}

/// The catalog (XML), a search page (HTML) or title suggestions (JSON), as text.
#[tauri::command]
pub async fn wiki_get(app: AppHandle, path: String) -> Res<String> {
    let ok = ["/catalog/", "/search?", "/suggest?"].iter().any(|p| path.starts_with(p)) && !path.contains("..");
    if !ok {
        return Err("Not allowed".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let base = dotos::reachable(&app, WIKI_PORT, "/").map_err(|_| "unreachable".to_string())?;
        let r = agent(Duration::from_secs(90)).get(&format!("{base}{path}")).call().map_err(|e| match e {
            ureq::Error::Status(code, _) => format!("The library answered {code}"),
            _ => "unreachable".into(),
        })?;
        let mut text = String::new();
        r.into_reader().take(16 * 1024 * 1024).read_to_string(&mut text).map_err(err)?;
        Ok(text)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert!(valid_name("turkey.pmtiles"));
        assert!(!valid_name("../x.pmtiles"));
        assert!(!valid_name("turkey.zip"));
        assert!(!valid_name(".pmtiles"));
    }

    #[test]
    fn wiki_links_stay_inside() {
        let html = r#"<html><head><title>X</title></head><body><a href="/content/wiki/A/Foo">a</a><img src='/skin/x.png'><a href="//other.org/">o</a><a href="Bar">b</a></body></html>"#;
        let out = wiki_html(html, "/tok/wiki/");
        assert!(out.contains(r#"href="/tok/wiki/content/wiki/A/Foo""#));
        assert!(out.contains("src='/tok/wiki/skin/x.png'"));
        assert!(out.contains(r#"href="//other.org/""#));
        assert!(out.contains(r#"href="Bar""#));
        assert!(out.find("dbw-style").unwrap() < out.find("</head>").unwrap());
    }
}
