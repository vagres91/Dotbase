//! Opening files, folders and links with the desktop's own apps.

use crate::util::{err, Res};
use std::{ffi::OsStr, path::Path, process::Command, thread};

fn launch(program: &str, args: &[&OsStr]) -> Res<()> {
    let mut child = crate::util::cmd(program).args(args).spawn().map_err(err)?;
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub fn open(target: &OsStr) -> Res<()> {
    if cfg!(target_os = "windows") {
        launch("explorer", &[target])
    } else if cfg!(target_os = "macos") {
        launch("open", &[target])
    } else {
        launch("xdg-open", &[target])
    }
}

pub fn reveal(path: &Path) -> Res<()> {
    if cfg!(target_os = "windows") {
        let mut arg = std::ffi::OsString::from("/select,");
        arg.push(path);
        return launch("explorer", &[&arg]);
    }
    if cfg!(target_os = "macos") {
        return launch("open", &[OsStr::new("-R"), path.as_os_str()]);
    }
    // File managers that support this interface also select the file.
    let uri: String = path
        .to_string_lossy()
        .bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'/' | b'.' | b'-' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect();
    let selected = crate::util::cmd("dbus-send")
        .args([
            "--session",
            "--print-reply",
            "--dest=org.freedesktop.FileManager1",
            "/org/freedesktop/FileManager1",
            "org.freedesktop.FileManager1.ShowItems",
        ])
        .arg(format!("array:string:file://{uri}"))
        .arg("string:")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if selected {
        Ok(())
    } else {
        open(path.parent().unwrap_or(path).as_os_str())
    }
}
