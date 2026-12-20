//! Synced lyrics from LRCLIB (lrclib.net, free, no key) when a song has none.
use crate::util::{cache_key, Res};
use serde_json::Value;
use std::{io::Read, path::Path, time::Duration};

const UA: &str = "DotBase Music (github.com/vagres91)";

fn get(url: &url::Url) -> Option<Value> {
    let resp = ureq::get(url.as_str()).set("User-Agent", UA).timeout(Duration::from_secs(10)).call().ok()?;
    let mut s = String::new();
    resp.into_reader().take(4 << 20).read_to_string(&mut s).ok()?;
    serde_json::from_str(&s).ok()
}

fn pick(o: &Value) -> Option<String> {
    for k in ["syncedLyrics", "plainLyrics"] {
        if let Some(s) = o.get(k).and_then(|v| v.as_str()) {
            if !s.trim().is_empty() { return Some(s.to_string()); }
        }
    }
    None
}

fn lookup(title: &str, artist: &str, album: &str, duration: f64) -> Option<String> {
    let mut u = url::Url::parse("https://lrclib.net/api/get").ok()?;
    {
        let mut q = u.query_pairs_mut();
        q.append_pair("track_name", title).append_pair("artist_name", artist);
        if !album.is_empty() { q.append_pair("album_name", album); }
        if duration > 0.0 { q.append_pair("duration", &(duration.round() as i64).to_string()); }
    }
    if let Some(o) = get(&u) { if let Some(s) = pick(&o) { return Some(s); } }
    let mut s = url::Url::parse("https://lrclib.net/api/search").ok()?;
    s.query_pairs_mut().append_pair("track_name", title).append_pair("artist_name", artist);
    let mut arr = get(&s)?.as_array()?.clone();
    let d = |o: &Value| (o.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0) - duration).abs();
    arr.sort_by(|a, b| d(a).partial_cmp(&d(b)).unwrap_or(std::cmp::Ordering::Equal));
    arr.iter()
        .find(|o| o.get("syncedLyrics").and_then(|v| v.as_str()).map_or(false, |s| !s.is_empty()))
        .and_then(pick)
        .or_else(|| arr.iter().find_map(pick))
}

/// Returns the lyrics text, or "" when nothing was found. Results (and misses) are cached.
pub fn fetch(cache: &Path, title: &str, artist: &str, album: &str, duration: f64) -> Res<String> {
    let (t, a) = (title.trim(), artist.trim());
    if t.is_empty() { return Ok(String::new()); }
    let dir = cache.join("lyrics");
    let _ = std::fs::create_dir_all(&dir);
    let file = dir.join(cache_key(&format!("{}|{}", a.to_lowercase(), t.to_lowercase()), 0) + ".lrc");
    if let Ok(s) = std::fs::read_to_string(&file) {
        return Ok(if s == "#none" { String::new() } else { s });
    }
    match lookup(t, a, album.trim(), duration) {
        Some(s) => { let _ = std::fs::write(&file, &s); Ok(s) }
        None => { let _ = std::fs::write(&file, "#none"); Ok(String::new()) }
    }
}
