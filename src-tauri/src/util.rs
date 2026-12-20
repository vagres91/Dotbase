use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

pub type Res<T> = Result<T, String>;

pub fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

pub fn millis(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn now_ms() -> u64 {
    millis(SystemTime::now())
}

pub fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn random_hex(len: usize) -> Res<String> {
    let mut buf = vec![0u8; len];
    getrandom::getrandom(&mut buf).map_err(err)?;
    Ok(to_hex(&buf))
}

/// Stable cache key for a file version.
pub fn cache_key(path: &str, mtime: u64) -> String {
    let digest = Sha256::digest(format!("{path}\0{mtime}").as_bytes());
    to_hex(&digest[..16])
}

/// Write to a temporary file first so a crash cannot leave half a file behind.
pub fn write_atomic(path: &Path, data: &[u8]) -> Res<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(err)?;
    }
    let tmp = path.with_extension("tmp");
    let mut file = fs::File::create(&tmp).map_err(err)?;
    file.write_all(data).map_err(err)?;
    file.sync_all().map_err(err)?;
    fs::rename(&tmp, path).map_err(err)
}

/// A process that does not flash a console window on Windows.
pub fn cmd<S: AsRef<std::ffi::OsStr>>(program: S) -> std::process::Command {
    #[allow(unused_mut)]
    let mut c = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

/// The user's home folder (USERPROFILE on Windows, HOME elsewhere).
pub fn home() -> Option<std::path::PathBuf> {
    std::env::var_os("USERPROFILE")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("HOME"))
        .map(std::path::PathBuf::from)
}
