//! Local media server on 127.0.0.1.
//!
//! WebKitGTK (Linux) hands <audio>/<video> to GStreamer, which cannot read Tauri's
//! custom `asset://` protocol. A tiny HTTP server with Range support avoids that.
//! Only std is used here. Every URL needs a random token, and only files under
//! the registered root folders are served.

use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::Duration;

pub type Roots = Arc<RwLock<Vec<PathBuf>>>;

/// Starts the server and returns the port it listens on.
pub fn start(token: String, roots: Roots) -> io::Result<u16> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    let token = Arc::new(token);
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let token = Arc::clone(&token);
            let roots = Arc::clone(&roots);
            thread::spawn(move || {
                let _ = handle(stream, port, &token, &roots);
            });
        }
    });
    Ok(port)
}

fn handle(stream: TcpStream, port: u16, token: &str, roots: &Roots) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(15)))?;
    let mut reader = BufReader::new(stream.try_clone()?).take(16 * 1024);
    let mut out = stream;

    let mut request = String::new();
    reader.read_line(&mut request)?;
    let (mut range, mut host) = (None, String::new());
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            match k.trim().to_ascii_lowercase().as_str() {
                "range" => range = Some(v.trim().to_string()),
                "host" => host = v.trim().to_string(),
                _ => {}
            }
        }
    }

    let mut parts = request.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if method != "GET" && method != "HEAD" {
        return simple(&mut out, "405 Method Not Allowed");
    }
    // Blocks DNS-rebinding pages from talking to the server.
    if host != format!("127.0.0.1:{port}") {
        return simple(&mut out, "403 Forbidden");
    }
    let prefix = format!("/{token}/");
    let Some(rest) = target.strip_prefix(prefix.as_str()) else {
        return simple(&mut out, "403 Forbidden");
    };

    if let Some(query) = rest.strip_prefix("yt?u=") {
        return youtube_page(&mut out, &percent_decode(query));
    }
    let Some(encoded) = rest.strip_prefix("f/") else {
        return simple(&mut out, "404 Not Found");
    };
    let encoded = encoded.split(['?', '#']).next().unwrap_or("");
    let path = PathBuf::from(percent_decode(encoded));
    if !allowed(&path, roots) {
        return simple(&mut out, "403 Forbidden");
    }
    serve_file(&mut out, &path, range.as_deref(), method == "HEAD")
}

pub fn allowed(path: &Path, roots: &Roots) -> bool {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    roots
        .read()
        .map(|r| r.iter().any(|root| path.starts_with(root)))
        .unwrap_or(false)
}

fn simple(out: &mut TcpStream, status: &str) -> io::Result<()> {
    write!(
        out,
        "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
}

/// Returns an inclusive byte range, or None when it cannot be satisfied.
pub fn parse_range(header: &str, len: u64) -> Option<(u64, u64)> {
    let spec = header.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    if len == 0 {
        return None;
    }
    if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        return if n == 0 {
            None
        } else {
            Some((len.saturating_sub(n), len - 1))
        };
    }
    let start: u64 = a.parse().ok()?;
    let end = if b.is_empty() {
        len - 1
    } else {
        b.parse::<u64>().ok()?.min(len - 1)
    };
    if start > end || start >= len {
        None
    } else {
        Some((start, end))
    }
}

fn serve_file(out: &mut TcpStream, path: &Path, range: Option<&str>, head: bool) -> io::Result<()> {
    let Ok(mut file) = File::open(path) else {
        return simple(out, "404 Not Found");
    };
    let meta = file.metadata()?;
    if !meta.is_file() {
        return simple(out, "404 Not Found");
    }
    let len = meta.len();
    let (status, start, count, content_range) = match range {
        Some(r) => match parse_range(r, len) {
            Some((s, e)) => (
                "206 Partial Content",
                s,
                e - s + 1,
                format!("Content-Range: bytes {s}-{e}/{len}\r\n"),
            ),
            None => {
                return write!(
                    out,
                    "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{len}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
            }
        },
        None => ("200 OK", 0, len, String::new()),
    };
    let mime = mime_for(path);
    // A user's HTML lesson must not run scripts with access to this origin.
    let sandbox = if mime.starts_with("text/html") || mime == "image/svg+xml" {
        "Content-Security-Policy: sandbox\r\n"
    } else {
        ""
    };
    write!(
        out,
        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {count}\r\n{content_range}{sandbox}Accept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n"
    )?;
    if !head {
        file.seek(SeekFrom::Start(start))?;
        io::copy(&mut file.take(count), out)?;
    }
    Ok(())
}

pub fn mime_for(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "weba" => "audio/webm",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "txt" | "md" => "text/plain; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        _ => "application/octet-stream",
    }
}

pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// YouTube rejects embeds without an HTTP referrer (error 153), which is what a
/// `tauri://` page sends. This page is served over HTTP, embeds the player and
/// relays the IFrame API messages in both directions.
fn youtube_page(out: &mut TcpStream, url: &str) -> io::Result<()> {
    let safe = url.starts_with("https://www.youtube-nocookie.com/embed/")
        && url
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ":/.?&=_-%".contains(c));
    if !safe {
        return simple(out, "400 Bad Request");
    }
    let src = url.replace('&', "&amp;");
    let body = format!(
        r#"<!doctype html><meta charset="utf-8"><meta name="referrer" content="strict-origin-when-cross-origin">
<style>html,body,iframe{{margin:0;padding:0;width:100%;height:100%;border:0;background:#000;overflow:hidden}}</style>
<iframe id="p" src="{src}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>
<script>
const p = document.getElementById('p');
addEventListener('message', (e) => {{
  if (e.source === p.contentWindow && e.origin === 'https://www.youtube-nocookie.com') parent.postMessage(e.data, '*');
  else if (e.source === parent) p.contentWindow.postMessage(e.data, 'https://www.youtube-nocookie.com');
}});
p.addEventListener('load', () => p.contentWindow.postMessage(JSON.stringify({{event:'listening',id:1,channel:'widget'}}), 'https://www.youtube-nocookie.com'));
</script>"#
    );
    write!(
        out,
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(port: u16, target: &str, extra: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(s, "GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}\r\n").unwrap();
        let mut r = Vec::new();
        s.read_to_end(&mut r).unwrap();
        String::from_utf8_lossy(&r).into_owned()
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-", 10), Some((0, 9)));
        assert_eq!(parse_range("bytes=2-4", 10), Some((2, 4)));
        assert_eq!(parse_range("bytes=-3", 10), Some((7, 9)));
        assert_eq!(parse_range("bytes=5-999", 10), Some((5, 9)));
        assert_eq!(parse_range("bytes=10-", 10), None);
        assert_eq!(parse_range("bytes=0-", 0), None);
    }

    #[test]
    fn serves_only_allowed_files() {
        let dir = std::env::temp_dir().join(format!("dbsrv-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("şarkı 1.txt");
        std::fs::write(&file, "0123456789").unwrap();
        let roots: Roots = Arc::new(RwLock::new(vec![dir.clone()]));
        let port = start("tok".into(), roots).unwrap();
        let enc: String = file.to_string_lossy().bytes().map(|b| format!("%{b:02X}")).collect();

        let full = get(port, &format!("/tok/f/{enc}"), "");
        assert!(full.starts_with("HTTP/1.1 200") && full.ends_with("0123456789"));
        let part = get(port, &format!("/tok/f/{enc}"), "Range: bytes=2-4\r\n");
        assert!(part.starts_with("HTTP/1.1 206") && part.ends_with("\r\n\r\n234"));
        assert!(get(port, &format!("/bad/f/{enc}"), "").starts_with("HTTP/1.1 403"));
        assert!(get(port, "/tok/f/%2Fetc%2Fpasswd", "").starts_with("HTTP/1.1 403"));
        let up = format!("/tok/f/{enc}%2F..%2F..%2Fetc%2Fpasswd");
        assert!(get(port, &up, "").starts_with("HTTP/1.1 403"));
        assert!(get(port, "/tok/yt?u=https%3A%2F%2Fevil.example", "").starts_with("HTTP/1.1 400"));
        let yt = get(
            port,
            "/tok/yt?u=https%3A%2F%2Fwww.youtube-nocookie.com%2Fembed%2FabcdefghijK%3Frel%3D0",
            "",
        );
        assert!(yt.starts_with("HTTP/1.1 200"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
