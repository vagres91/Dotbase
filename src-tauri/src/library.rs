//! Library scanning and audio tags.

use crate::util::{cache_key, millis, write_atomic};
use lofty::{
    config::ParseOptions,
    flac::FlacFile,
    prelude::{Accessor, AudioFile, TaggedFileExt},
    tag::ItemKey,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use walkdir::{DirEntry, WalkDir};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exif_dates() {
        assert_eq!(exif_date("2024:05:01 13:20:05").as_deref(), Some("2024-05-01T13:20:05"));
        assert_eq!(exif_date("0000:00:00 00:00:00"), None);
        assert_eq!(exif_date("garbage"), None);
    }

    #[test]
    fn finds_subtitles() {
        let dir = std::env::temp_dir().join(format!("dbsubs-{}", std::process::id()));
        fs::create_dir_all(dir.join("Subs")).unwrap();
        for f in ["Film.mp4", "Film.srt", "Film.tr.srt", "Other.srt", "Subs/English.vtt"] {
            fs::write(dir.join(f), "x").unwrap();
        }
        let subs = subtitles(&dir.join("Film.mp4"));
        let labels: Vec<_> = subs.iter().map(|s| s["label"].as_str().unwrap().to_string()).collect();
        assert_eq!(labels, ["Subtitles", "tr", "english"]);
        assert_eq!(subs[1]["lang"], "tr");
        fs::remove_dir_all(dir).unwrap();
    }
}

pub const CATEGORIES: [&str; 4] = ["music", "tv", "photos", "edu"];

const AUDIO: &[&str] = &[
    "mp3", "m4a", "flac", "wav", "ogg", "oga", "aac", "opus", "weba", "wma", "aiff", "aif",
];
const VIDEO: &[&str] = &[
    "mp4", "m4v", "mkv", "webm", "mov", "ogv", "mpg", "mpeg", "mpe", "mpg2", "m2v", "mp2v", "mts", "m2ts", "ts", "tp",
    "trp", "vob", "3gp", "3g2", "3gpp", "avi", "flv", "f4v", "wmv", "asf", "ogm", "divx", "xvid", "rm", "rmvb", "mxf",
    "mod", "tod", "dv", "hevc", "h264", "265",
];
const IMAGE: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif", "tif", "tiff", "heic", "heif", "jxl", "dng", "cr2",
    "cr3", "nef", "arw", "orf", "rw2", "raf", "pef", "srw",
];
const DOCS: &[&str] = &["pdf", "txt", "md", "html", "htm"];

pub fn folder_name(cat: &str) -> Option<&'static str> {
    match cat {
        "music" => Some("Music"),
        "tv" => Some("TV"),
        "photos" => Some("Media"),
        "edu" => Some("Edu"),
        _ => None,
    }
}

pub fn ensure_folders(root: &Path) -> std::io::Result<()> {
    for sub in ["Music", "TV/Movies", "TV/Series", "TV/TV Shows", "Media", "Edu"] {
        // iPhone: Music is the separate DB Music app, so no empty Music folder in Files.
        if cfg!(any(target_os = "ios", target_os = "android")) && sub == "Music" {
            continue;
        }
        fs::create_dir_all(root.join(sub))?;
    }
    Ok(())
}

fn kind(cat: &str, ext: &str) -> Option<&'static str> {
    let audio = AUDIO.contains(&ext);
    // ".ts" is also TypeScript; programming courses should not list source files.
    let video = VIDEO.contains(&ext) && !(cat == "edu" && ext == "ts");
    match cat {
        "music" if audio => Some("audio"),
        "tv" if video => Some("video"),
        "photos" if video => Some("video"),
        "photos" if IMAGE.contains(&ext) => Some("image"),
        "edu" if video => Some("video"),
        "edu" if audio => Some("audio"),
        "edu" if DOCS.contains(&ext) => Some("doc"),
        _ => None,
    }
}

fn visible(e: &DirEntry) -> bool {
    e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.')
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

/// Media files of one category with their size and modification time.
fn walk(root: &Path, cat: &str) -> Vec<(PathBuf, &'static str, u64, u64)> {
    let Some(folder) = folder_name(cat) else {
        return Vec::new();
    };
    WalkDir::new(root.join(folder))
        .follow_links(true)
        .into_iter()
        .filter_entry(visible)
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| {
            let k = kind(cat, &extension(e.path()))?;
            let meta = e.metadata().ok()?;
            let mtime = meta.modified().map(millis).unwrap_or(0);
            Some((e.path().to_path_buf(), k, meta.len(), mtime))
        })
        .collect()
}

/// Remembers parsed audio tags so rescans stay fast.
#[derive(Default)]
pub struct TagCache(Mutex<HashMap<String, Value>>);

fn read_tags(path: &Path, covers: &Path, key: &str) -> Value {
    let mut out = json!({});
    let Ok(file) = lofty::read_from_path(path) else {
        return out;
    };
    let seconds = file.properties().duration().as_secs_f64();
    if seconds > 0.0 {
        out["duration"] = json!(seconds);
    }
    if let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) {
        if let Some(s) = tag.title() {
            out["title"] = json!(s.trim());
        }
        if let Some(s) = tag.artist() {
            out["artist"] = json!(s.trim());
        }
        if let Some(s) = tag.album() {
            out["album"] = json!(s.trim());
        }
        if let Some(n) = tag.year() {
            out["year"] = json!(n);
        }
        if let Some(n) = tag.track() {
            out["track"] = json!(n);
        }
        if let Some(picture) = tag.pictures().first() {
            let ext = match picture.mime_type().map(|m| m.as_str()) {
                Some("image/png") => "png",
                _ => "jpg",
            };
            let target = covers.join(format!("{key}.{ext}"));
            if target.exists() || write_atomic(&target, picture.data()).is_ok() {
                out["cover"] = json!(target.to_string_lossy());
            }
        }
    }
    out
}

/// Lyrics stored inside the audio file (FLAC/Ogg comments, ID3 USLT, MP4 and so on).
pub fn embedded_lyrics(path: &Path) -> Vec<String> {
    let mut found = Vec::new();
    // FLAC comments are read directly, so non-standard field names are not lost.
    if extension(path) == "flac" {
        if let Ok(mut file) = fs::File::open(path) {
            if let Ok(flac) = FlacFile::read_from(&mut file, ParseOptions::new()) {
                if let Some(comments) = flac.vorbis_comments() {
                    for (key, value) in comments.items() {
                        let key = key.to_ascii_uppercase();
                        if matches!(key.as_str(), "LYRICS" | "SYNCEDLYRICS" | "UNSYNCEDLYRICS" | "UNSYNCED LYRICS") {
                            found.push(value.to_string());
                        }
                    }
                }
            }
        }
    }
    if let Ok(file) = lofty::read_from_path(path) {
        for tag in file.tags() {
            if let Some(text) = tag.get_string(&ItemKey::Lyrics) {
                found.push(text.to_string());
            }
        }
    }
    found.retain(|text| !text.trim().is_empty());
    found
}

/// Date taken and GPS position from a photo's EXIF data.
fn read_exif(path: &Path) -> Value {
    use exif::{In, Tag, Value as EV};
    let mut out = json!({});
    let Ok(file) = fs::File::open(path) else { return out };
    // Many cameras and editors write slightly broken EXIF; keep whatever could be read.
    let result = exif::Reader::new()
        .continue_on_error(true)
        .read_from_container(&mut std::io::BufReader::new(file))
        .or_else(|e| e.distill_partial_result(|_| {}));
    let Ok(data) = result else { return out };
    for tag in [Tag::DateTimeOriginal, Tag::DateTimeDigitized, Tag::DateTime] {
        if let Some(f) = data.get_field(tag, In::PRIMARY) {
            if let EV::Ascii(ref v) = f.value {
                if let Some(text) = v.first().and_then(|b| std::str::from_utf8(b).ok()) {
                    if let Some(iso) = exif_date(text) {
                        out["taken"] = json!(iso);
                        break;
                    }
                }
            }
        }
    }
    let coord = |value: Tag, reference: Tag, negative: &str| -> Option<f64> {
        let f = data.get_field(value, In::PRIMARY)?;
        let EV::Rational(ref r) = f.value else { return None };
        if r.len() < 3 || r.iter().any(|x| x.denom == 0) {
            return None;
        }
        let mut deg = r[0].to_f64() + r[1].to_f64() / 60.0 + r[2].to_f64() / 3600.0;
        if let Some(rf) = data.get_field(reference, In::PRIMARY) {
            if rf.display_value().to_string().trim_matches('"').eq_ignore_ascii_case(negative) {
                deg = -deg;
            }
        }
        Some(deg)
    };
    if let (Some(lat), Some(lon)) = (
        coord(Tag::GPSLatitude, Tag::GPSLatitudeRef, "S"),
        coord(Tag::GPSLongitude, Tag::GPSLongitudeRef, "W"),
    ) {
        // 0,0 is what many phones write when there was no fix.
        if lat.abs() <= 90.0 && lon.abs() <= 180.0 && (lat.abs() > 0.0001 || lon.abs() > 0.0001) {
            out["lat"] = json!((lat * 1e6).round() / 1e6);
            out["lon"] = json!((lon * 1e6).round() / 1e6);
        }
    }
    out
}

/// "2024:05:01 13:20:05" -> "2024-05-01T13:20:05" (local time, as the camera wrote it).
fn exif_date(text: &str) -> Option<String> {
    let t = text.trim();
    let b = t.as_bytes();
    if b.len() < 19 || !t.is_char_boundary(19) {
        return None;
    }
    let digits = [0, 1, 2, 3, 5, 6, 8, 9, 11, 12, 14, 15, 17, 18];
    if !digits.iter().all(|&i| b[i].is_ascii_digit()) || t.starts_with("0000") {
        return None;
    }
    Some(format!("{}-{}-{}T{}", &t[0..4], &t[5..7], &t[8..10], &t[11..19]))
}

/// First image in `dir` whose file stem is one of `names`.
fn sidecar(dir: &Path, names: &[&str]) -> Option<String> {
    for name in names {
        for ext in ["jpg", "jpeg", "png", "webp"] {
            let candidate = dir.join(format!("{name}.{ext}"));
            if candidate.is_file() {
                return Some(candidate.to_string_lossy().into_owned());
            }
        }
    }
    None
}

pub fn scan(root: &Path, cat: &str, covers: &Path, tags: &TagCache) -> Vec<Value> {
    let Some(folder) = folder_name(cat) else {
        return Vec::new();
    };
    let base = root.join(folder);
    let mut found = walk(root, cat);
    found.sort_by(|a, b| b.3.cmp(&a.3).then_with(|| a.0.cmp(&b.0)));

    found
        .into_iter()
        .map(|(path, k, size, mtime)| {
            let parts: Vec<String> = path
                .strip_prefix(&base)
                .ok()
                .and_then(Path::parent)
                .map(|p| {
                    p.components()
                        .map(|c| c.as_os_str().to_string_lossy().into_owned())
                        .collect()
                })
                .unwrap_or_default();
            let full = path.to_string_lossy().into_owned();
            let name = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            let mut item = json!({
                "path": full,
                "name": name,
                "ext": format!(".{}", extension(&path)),
                "type": k,
                "size": size,
                "mtime": mtime,
                "sub": parts.first().cloned().unwrap_or_default(),
                "folder": parts.last().cloned().unwrap_or_default(),
                "parts": parts
            });

            if cat == "music" {
                let key = cache_key(&full, mtime);
                let cached = tags.0.lock().ok().and_then(|m| m.get(&key).cloned());
                let meta = cached.unwrap_or_else(|| {
                    let fresh = read_tags(&path, covers, &key);
                    if let Ok(mut m) = tags.0.lock() {
                        m.insert(key.clone(), fresh.clone());
                    }
                    fresh
                });
                if let (Some(dst), Some(src)) = (item.as_object_mut(), meta.as_object()) {
                    for (key, value) in src {
                        dst.insert(key.clone(), value.clone());
                    }
                }
                if item["title"].as_str().map_or(true, str::is_empty) {
                    item["title"] = item["name"].clone();
                }
                // Untagged files in Music/Artist/Album/ still get grouped.
                for (field, index) in [("artist", 0), ("album", 1)] {
                    if item[field].is_null() {
                        item[field] = json!(parts.get(index).cloned().unwrap_or_default());
                    }
                }
                if item["cover"].is_null() {
                    if let Some(c) = path.parent().and_then(|d| sidecar(d, &["cover", "folder", "front"])) {
                        item["cover"] = json!(c);
                    }
                }
            }

            if cat == "photos" && k == "image" {
                let key = format!("x:{}", cache_key(&full, mtime));
                let cached = tags.0.lock().ok().and_then(|m| m.get(&key).cloned());
                let meta = cached.unwrap_or_else(|| {
                    let fresh = read_exif(&path);
                    if let Ok(mut m) = tags.0.lock() {
                        m.insert(key.clone(), fresh.clone());
                    }
                    fresh
                });
                if let (Some(dst), Some(src)) = (item.as_object_mut(), meta.as_object()) {
                    for (key, value) in src {
                        dst.insert(key.clone(), value.clone());
                    }
                }
            }

            if cat == "tv" {
                if let Some(p) = path.parent().and_then(|d| sidecar(d, &[name.as_str()])) {
                    item["poster"] = json!(p);
                }
            }
            item
        })
        .collect()
}

/// Subtitle files next to a video: "Film.srt", "Film.tr.srt", "Film.en.forced.vtt",
/// and the same names inside a "Subs" / "Subtitles" folder beside it.
pub fn subtitles(video: &Path) -> Vec<Value> {
    let Some(dir) = video.parent() else { return Vec::new() };
    let stem = video.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
    let mut dirs = vec![dir.to_path_buf()];
    for sub in ["Subs", "subs", "Subtitles", "subtitles", "Altyazı", "altyazi"] {
        let d = dir.join(sub);
        if d.is_dir() {
            dirs.push(d.clone());
            let nested = d.join(video.file_stem().unwrap_or_default());
            if nested.is_dir() {
                dirs.push(nested);
            }
        }
    }
    let videos_here = fs::read_dir(dir)
        .map(|r| r.flatten().filter(|e| VIDEO.contains(&extension(&e.path()).as_str())).count())
        .unwrap_or(0);
    let own_folder = video.file_stem().map(|s| s.to_os_string());
    let mut out = Vec::new();
    for (i, d) in dirs.iter().enumerate() {
        let allow_all = i > 0 && (videos_here <= 1 || d.file_name().map(|n| n.to_os_string()) == own_folder);
        let Ok(entries) = fs::read_dir(d) else { continue };
        let mut found: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| matches!(extension(p).as_str(), "srt" | "vtt" | "ass" | "ssa"))
            .collect();
        found.sort();
        for p in found {
            let name = p.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
            // In the video's own folder only matching names count; in a Subs folder made
            // for this one video (or with a single video next to it) every file counts.
            let rest = if let Some(r) = name.strip_prefix(&stem) {
                r.trim_start_matches(['.', '_', '-', ' ']).to_string()
            } else if allow_all {
                name.clone()
            } else {
                continue;
            };
            let lang = rest.split(['.', '_', '-', ' ']).find(|w| !w.is_empty()).unwrap_or("").to_string();
            out.push(json!({
                "path": p.to_string_lossy(),
                "lang": lang,
                "label": if rest.is_empty() { "Subtitles".to_string() } else { rest },
                "format": extension(&p),
            }));
        }
    }
    out
}

/// path -> (size, mtime), used by the watcher to see what changed.
#[cfg_attr(mobile, allow(dead_code))]
pub fn snapshot(root: &Path, cat: &str) -> HashMap<PathBuf, (u64, u64)> {
    walk(root, cat).into_iter().map(|(p, _, s, m)| (p, (s, m))).collect()
}
