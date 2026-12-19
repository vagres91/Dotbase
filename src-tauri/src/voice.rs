//! Voice typing with whisper.cpp's command line tool (`whisper-cli`).
//! The speech model is downloaded once, then everything works offline.

use crate::util::{err, Res};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

fn binary() -> Option<String> {
    let custom = std::env::var("DOTBASE_WHISPER").ok();
    custom
        .into_iter()
        .chain(["whisper-cli".to_string(), "whisper-cpp".to_string()])
        .find(|name| {
            crate::util::cmd(name)
                .arg("--help")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok()
        })
}

pub fn installed() -> bool {
    binary().is_some()
}

fn model_name(requested: &str) -> &'static str {
    match requested {
        "tiny" => "tiny",
        "small" => "small",
        _ => "base",
    }
}

pub fn ensure_model(dir: &Path, requested: &str, progress: impl Fn(u32)) -> Res<PathBuf> {
    let file = format!("ggml-{}.bin", model_name(requested));
    let target = dir.join(&file);
    if target.is_file() {
        return Ok(target);
    }
    fs::create_dir_all(dir).map_err(err)?;
    let url = format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{file}");
    let response = ureq::get(&url).call().map_err(err)?;
    let total: u64 = response
        .header("Content-Length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let part = target.with_extension("part");
    let mut input = response.into_reader();
    let mut out = fs::File::create(&part).map_err(err)?;
    let mut buffer = vec![0u8; 64 * 1024];
    let (mut done, mut last) = (0u64, 0u32);
    loop {
        let n = input.read(&mut buffer).map_err(err)?;
        if n == 0 {
            break;
        }
        out.write_all(&buffer[..n]).map_err(err)?;
        done += n as u64;
        if total > 0 {
            let pct = (done * 100 / total).min(100) as u32;
            if pct > last {
                last = pct;
                progress(pct);
            }
        }
    }
    if total > 0 && done != total {
        return Err("The model download was incomplete".into());
    }
    fs::rename(&part, &target).map_err(err)?;
    Ok(target)
}

/// 16 kHz, mono, 16-bit PCM.
fn wav(samples: &[f32]) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&16_000u32.to_le_bytes());
    out.extend_from_slice(&32_000u32.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        out.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    out
}

pub fn transcribe(model: &Path, samples: &[f32], lang: &str, work: &Path) -> Res<String> {
    let program = binary().ok_or("not-installed")?;
    fs::create_dir_all(work).map_err(err)?;
    let input = work.join(format!("voice-{}.wav", crate::util::random_hex(8)?));
    fs::write(&input, wav(samples)).map_err(err)?;
    let lang = match lang {
        "tr" => "tr",
        "en" => "en",
        _ => "auto",
    };
    let output = crate::util::cmd(program)
        .arg("-m")
        .arg(model)
        .arg("-f")
        .arg(&input)
        .args(["-l", lang, "-nt", "-np"])
        .output();
    let _ = fs::remove_file(&input);
    let output = output.map_err(err)?;
    if !output.status.success() {
        return Err("whisper-cli failed".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" "))
}
