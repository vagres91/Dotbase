//! Voice typing with whisper.cpp's command line tool (`whisper-cli`).
//! The speech model is downloaded once, then everything works offline.

use crate::util::{err, Res};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
};

/// Folder of the speech engine DotBase builds for itself (Linux). Set once at start-up.
static ENGINE_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn set_engine_dir(dir: PathBuf) {
    let _ = ENGINE_DIR.set(dir);
}

fn engine_file() -> Option<PathBuf> {
    ENGINE_DIR
        .get()
        .map(|d| d.join(if cfg!(windows) { "whisper-cli.exe" } else { "whisper-cli" }))
}

/// Where to look for `whisper-cli`. A desktop launcher usually has a short PATH
/// (no `~/.local/bin`), so the common folders are listed explicitly.
fn candidates() -> Vec<String> {
    let text = |p: PathBuf| p.to_string_lossy().into_owned();
    let mut list: Vec<String> = Vec::new();
    if let Ok(custom) = std::env::var("DOTBASE_WHISPER") {
        list.push(custom);
    }
    if let Some(file) = engine_file() {
        list.push(text(file));
    }
    if let Some(home) = crate::util::home().map(|p| p.into_os_string()) {
        list.push(text(PathBuf::from(home).join(".local/bin/whisper-cli")));
    }
    for fixed in ["/usr/local/bin/whisper-cli", "/usr/bin/whisper-cli", "/opt/homebrew/bin/whisper-cli"] {
        list.push(fixed.to_string());
    }
    list.push("whisper-cli".to_string());
    list.push("whisper-cpp".to_string());
    list
}

fn binary() -> Option<String> {
    candidates().into_iter().find(|name| {
        let path = Path::new(name);
        if path.is_absolute() && !path.is_file() {
            return false;
        }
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

// ---------- Building the speech engine (Linux) ----------
// whisper.cpp is not in the usual Debian / Ubuntu / Kali repositories and the project
// publishes no Linux binary, so DotBase compiles the small `whisper-cli` tool itself, once.

const WHISPER_REPO: &str = "https://github.com/ggml-org/whisper.cpp.git";
const WHISPER_TAG: &str = "v1.9.6";

fn have(tool: &str) -> bool {
    crate::util::cmd(tool)
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok()
}

fn log_tail(log: &Path) -> String {
    let text = fs::read_to_string(log).unwrap_or_default();
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let from = lines.len().saturating_sub(6);
    let tail = lines[from..].join(" | ");
    if tail.chars().count() > 600 {
        tail.chars().rev().take(600).collect::<Vec<_>>().into_iter().rev().collect()
    } else {
        tail
    }
}

/// `[ 42%] Building ...` (Make) or `[42/100] Building ...` (Ninja) → 42
fn percent(line: &str) -> Option<u32> {
    let rest = line.trim_start().strip_prefix('[')?;
    let inner = rest[..rest.find(']')?].trim();
    if let Some(p) = inner.strip_suffix('%') {
        return p.trim().parse().ok();
    }
    let (done, total) = inner.split_once('/')?;
    let (done, total): (u32, u32) = (done.trim().parse().ok()?, total.trim().parse().ok()?);
    (total > 0).then(|| (done * 100 / total).min(100))
}

fn run_logged(cmd: &mut Command, log: &Path, mut on_line: impl FnMut(&str)) -> Res<()> {
    let mut sink = fs::OpenOptions::new().create(true).append(true).open(log).map_err(err)?;
    let errors = sink.try_clone().map_err(err)?;
    let mut child = cmd
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::from(errors))
        .spawn()
        .map_err(err)?;
    if let Some(out) = child.stdout.take() {
        for chunk in BufReader::new(out).split(b'\n') {
            let Ok(bytes) = chunk else { break };
            let line = String::from_utf8_lossy(&bytes).into_owned();
            let _ = writeln!(sink, "{line}");
            on_line(&line);
        }
    }
    let status = child.wait().map_err(err)?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("The build failed: {}", log_tail(log)))
    }
}

pub fn install_engine(progress: impl Fn(&str)) -> Res<()> {
    if !cfg!(target_os = "linux") {
        return Err("unsupported".into());
    }
    let mut missing = Vec::new();
    if !have("git") {
        missing.push("git");
    }
    if !have("cmake") {
        missing.push("cmake");
    }
    if !(have("g++") || have("c++")) {
        missing.push("g++");
    }
    if !missing.is_empty() {
        return Err(format!("missing-tools:{}", missing.join(",")));
    }
    let engine = ENGINE_DIR.get().ok_or("The engine folder is unknown")?;
    let target = engine_file().ok_or("The engine folder is unknown")?;
    let src = engine.join("src");
    let log = engine.join("build.log");
    fs::create_dir_all(engine).map_err(err)?;
    let _ = fs::remove_dir_all(&src);
    let _ = fs::remove_file(&log);

    progress("Downloading the speech engine…");
    run_logged(
        crate::util::cmd("git")
            .args(["clone", "--depth", "1", "--branch", WHISPER_TAG, WHISPER_REPO])
            .arg(&src),
        &log,
        |_| {},
    )?;

    progress("Preparing the build…");
    run_logged(
        crate::util::cmd("cmake").current_dir(&src).args([
            "-B",
            "build",
            "-DCMAKE_BUILD_TYPE=Release",
            "-DBUILD_SHARED_LIBS=OFF",
            "-DWHISPER_BUILD_TESTS=OFF",
            "-DWHISPER_BUILD_SERVER=OFF",
        ]),
        &log,
        |_| {},
    )?;

    let jobs = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2).min(6);
    progress("Compiling… 0%");
    let mut last = 0u32;
    run_logged(
        crate::util::cmd("cmake")
            .current_dir(&src)
            .args(["--build", "build", "--config", "Release", "--target", "whisper-cli", "-j"])
            .arg(jobs.to_string()),
        &log,
        |line| {
            if let Some(p) = percent(line) {
                if p > last {
                    last = p;
                    progress(&format!("Compiling… {p}%"));
                }
            }
        },
    )?;

    let built = ["build/bin/whisper-cli", "build/bin/Release/whisper-cli"]
        .iter()
        .map(|p| src.join(p))
        .find(|p| p.is_file())
        .ok_or("The build finished but whisper-cli was not found")?;
    fs::copy(&built, &target).map_err(err)?;
    let _ = fs::remove_dir_all(&src);
    if !installed() {
        return Err("The engine was built but cannot be started".into());
    }
    Ok(())
}

// ---------- Microphone (Linux) ----------
// WebKitGTK does not hand the microphone to web pages, so on Linux the recording is done by
// `parec` (PulseAudio / PipeWire) or `arecord` (ALSA). Raw 16 kHz mono PCM is sent to the page.

const RECORDERS: [(&str, &[&str]); 2] = [
    ("parec", &["--format=s16le", "--rate=16000", "--channels=1", "--latency-msec=60"]),
    ("arecord", &["-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1"]),
];

#[derive(Default)]
pub struct Mic {
    child: Arc<Mutex<Option<Child>>>,
    generation: Arc<AtomicU64>,
}

impl Mic {
    /// `on_chunk` gets little-endian 16-bit PCM. `on_end` runs only if the recorder stops by itself.
    pub fn start(
        &self,
        on_chunk: impl Fn(&[u8]) + Send + 'static,
        on_end: impl FnOnce() + Send + 'static,
    ) -> Res<&'static str> {
        self.stop();
        let mut started = None;
        for (name, args) in RECORDERS {
            let spawned = crate::util::cmd(name)
                .args(args)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn();
            if let Ok(child) = spawned {
                started = Some((name, child));
                break;
            }
        }
        let (name, mut child) = started.ok_or("no-recorder")?;
        let mut stdout = child.stdout.take().ok_or("no-recorder")?;
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        *self.child.lock().map_err(err)? = Some(child);

        let (child_slot, counter) = (Arc::clone(&self.child), Arc::clone(&self.generation));
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            let mut carry: Vec<u8> = Vec::new();
            loop {
                match stdout.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        carry.extend_from_slice(&buf[..n]);
                        if carry.len() >= 4096 {
                            let take = carry.len() & !1;
                            on_chunk(&carry[..take]);
                            carry.drain(..take);
                        }
                    }
                }
            }
            if counter.load(Ordering::SeqCst) == generation {
                if let Ok(mut slot) = child_slot.lock() {
                    if let Some(mut c) = slot.take() {
                        let _ = c.wait();
                    }
                }
                on_end();
            }
        });
        Ok(name)
    }

    pub fn stop(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut slot) = self.child.lock() {
            if let Some(mut c) = slot.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_progress_from_make_and_ninja() {
        assert_eq!(percent("[ 42%] Building CXX object x.o"), Some(42));
        assert_eq!(percent("[100%] Built target whisper-cli"), Some(100));
        assert_eq!(percent("[42/200] Building CXX object x.o"), Some(21));
        assert_eq!(percent("-- Configuring done"), None);
        assert_eq!(percent("[0/0] odd"), None);
    }
}
