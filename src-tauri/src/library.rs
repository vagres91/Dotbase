//! Library scanning and audio tags.

use crate::util::{cache_key, millis, write_atomic};
use lofty::prelude::{Accessor, AudioFile, TaggedFileExt};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use walkdir::{DirEntry, WalkDir};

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

            if cat == "tv" {
                if let Some(p) = path.parent().and_then(|d| sidecar(d, &[name.as_str()])) {
                    item["poster"] = json!(p);
                }
            }
            item
        })
        .collect()
}

/// path -> (size, mtime), used by the watcher to see what changed.
pub fn snapshot(root: &Path, cat: &str) -> HashMap<PathBuf, (u64, u64)> {
    walk(root, cat).into_iter().map(|(p, _, s, m)| (p, (s, m))).collect()
}
