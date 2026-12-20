//! Thumbnails and conversion through the system ffmpeg / ffprobe.

use crate::util::{err, Res};
use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader},
    path::Path,
    process::{Command, Stdio},
};

pub fn available() -> bool {
    crate::util::cmd("ffmpeg")
        .arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn base() -> Command {
    let mut c = crate::util::cmd("ffmpeg");
    c.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y"]);
    c
}

fn succeeded(c: &mut Command, output: &Path) -> bool {
    let ok = c.status().map(|s| s.success()).unwrap_or(false);
    ok && fs::metadata(output).map(|m| m.len() > 0).unwrap_or(false)
}

/// Duration in seconds plus the first video and audio codec names.
pub fn probe(input: &Path) -> (Option<f64>, String, String) {
    let output = crate::util::cmd("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration:stream=codec_type,codec_name,pix_fmt",
            "-of",
            "json",
        ])
        .arg(input)
        .output();
    let json: Value = output
        .ok()
        .and_then(|o| serde_json::from_slice(&o.stdout).ok())
        .unwrap_or(Value::Null);
    let duration = json["format"]["duration"].as_str().and_then(|s| s.parse().ok());
    let (mut video, mut audio) = (String::new(), String::new());
    for stream in json["streams"].as_array().into_iter().flatten() {
        let name = stream["codec_name"].as_str().unwrap_or("").to_string();
        match stream["codec_type"].as_str() {
            Some("video") if video.is_empty() => {
                // Only 8-bit 4:2:0 H.264 is safe to copy without re-encoding.
                let plain = stream["pix_fmt"].as_str() == Some("yuv420p");
                video = if plain { name } else { format!("{name}-other") };
            }
            Some("audio") if audio.is_empty() => audio = name,
            _ => {}
        }
    }
    (duration, video, audio)
}

pub fn video_thumb(input: &Path, output: &Path, duration: Option<f64>) -> bool {
    let at = duration.map(|d| (d * 0.12).min(90.0)).unwrap_or(1.0);
    for seek in [at, 0.0] {
        let mut c = base();
        c.arg("-ss").arg(format!("{seek:.2}")).arg("-i").arg(input);
        c.args(["-frames:v", "1", "-vf", "scale=480:-2"]).arg(output);
        if succeeded(&mut c, output) {
            return true;
        }
    }
    false
}

/// A JPEG `width` pixels wide (never larger than the picture), for DotBase TV covers and photos.
pub fn scale_image(input: &Path, output: &Path, width: u32) -> bool {
    let mut c = base();
    c.arg("-i").arg(input);
    c.args(["-frames:v", "1", "-vf", &format!("scale='min({width},iw)':-2"), "-q:v", "4"]).arg(output);
    succeeded(&mut c, output)
}

/// A frame a minute in (or the first one, for a short video), `width` pixels wide, for DotBase TV.
pub fn video_frame(input: &Path, output: &Path, width: u32) -> bool {
    for at in ["60", "0"] {
        let mut c = base();
        c.args(["-ss", at]).arg("-i").arg(input);
        c.args(["-frames:v", "1", "-vf", &format!("scale='min({width},iw)':-2"), "-q:v", "4"]).arg(output);
        if succeeded(&mut c, output) {
            return true;
        }
    }
    false
}

pub fn convert_image(input: &Path, output: &Path) -> bool {
    let mut c = base();
    c.arg("-i").arg(input).args(["-frames:v", "1", "-q:v", "2"]).arg(output);
    if succeeded(&mut c, output) {
        return true;
    }
    // Some HEIC files need libheif (package: libheif-examples).
    let mut heif = crate::util::cmd("heif-convert");
    heif.arg(input).arg(output);
    succeeded(&mut heif, output)
}

/// Converts to a browser-friendly MP4. `progress` receives 0..=100.
pub fn convert_video(input: &Path, output: &Path, progress: impl Fn(u32)) -> Res<()> {
    let (duration, video, audio) = probe(input);
    let part = output.with_extension("part.mp4");
    let mut c = base();
    c.arg("-i").arg(input).args(["-map", "0:v:0", "-map", "0:a:0?"]);
    if video == "h264" {
        c.args(["-c:v", "copy"]);
    } else {
        c.args([
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
        ]);
        c.args(["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"]);
    }
    if audio == "aac" {
        c.args(["-c:a", "copy"]);
    } else {
        c.args(["-c:a", "aac", "-b:a", "192k", "-ac", "2"]);
    }
    c.args(["-movflags", "+faststart", "-progress", "pipe:1", "-nostats"])
        .arg(&part);
    // stderr is discarded: an unread pipe could fill up and stall ffmpeg.
    let mut child = c.stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(err)?;

    if let Some(stdout) = child.stdout.take() {
        let mut last = 0;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            // Despite its name, out_time_ms is also in microseconds.
            let time = line.strip_prefix("out_time_us=").and_then(|v| v.parse::<f64>().ok());
            if let (Some(us), Some(total)) = (time, duration) {
                let pct = ((us / 1e6 / total) * 100.0).clamp(0.0, 99.0) as u32;
                if pct > last {
                    last = pct;
                    progress(pct);
                }
            }
        }
    }
    if !child.wait().map_err(err)?.success() {
        let _ = fs::remove_file(&part);
        return Err("ffmpeg could not convert this video".into());
    }
    fs::rename(&part, output).map_err(err)
}

/// Text subtitle streams inside a video file (MKV/MP4). Picture subtitles
/// (PGS, VobSub) cannot be turned into text and are left out.
pub fn subtitle_streams(input: &Path) -> Vec<Value> {
    let output = crate::util::cmd("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "s",
            "-show_entries",
            "stream=index,codec_name:stream_tags=language,title",
            "-of",
            "json",
        ])
        .arg(input)
        .output();
    let json: Value = output
        .ok()
        .and_then(|o| serde_json::from_slice(&o.stdout).ok())
        .unwrap_or(Value::Null);
    json["streams"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .filter(|(_, s)| {
            matches!(
                s["codec_name"].as_str(),
                Some("subrip" | "ass" | "ssa" | "webvtt" | "mov_text" | "text")
            )
        })
        .map(|(n, s)| {
            let lang = s["tags"]["language"].as_str().unwrap_or("").to_string();
            let title = s["tags"]["title"].as_str().unwrap_or("").to_string();
            serde_json::json!({
                "stream": n,
                "lang": if lang == "und" { String::new() } else { lang },
                "title": title,
            })
        })
        .collect()
}

/// Writes subtitle stream number `stream` (counted among subtitle streams) as WebVTT.
pub fn extract_subtitle(input: &Path, stream: usize, output: &Path) -> bool {
    if output.is_file() {
        return true;
    }
    let part = output.with_extension("part.vtt");
    let mut c = base();
    c.arg("-i").arg(input).args(["-map", &format!("0:s:{stream}"), "-f", "webvtt"]).arg(&part);
    if succeeded(&mut c, &part) {
        return fs::rename(&part, output).is_ok();
    }
    let _ = fs::remove_file(&part);
    false
}
