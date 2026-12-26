//! Opening files, folders and links with the desktop's own apps.

use crate::util::{err, Res};
use std::{
    ffi::OsStr,
    fs,
    path::{Path, PathBuf},
    process::Command,
    thread,
};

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

// ---------- Launchers for the separate DotBase apps (Linux) ----------
// `dotbase --app music` opens only DotBase Music, and so on. The .deb package installs these
// launchers system-wide; this writes them for the current user (AppImage, or running from source).

const APPS: [(&str, &str, &str); 9] = [
    ("music", "DotBase Music", "Your local music library"),
    ("tv", "DotBase TV", "Your movies, series and recordings"),
    ("edu", "DotBase Edu", "Your courses and lessons"),
    ("media", "DotBase Media", "Your photos and videos"),
    ("star", "DotBase Star", "Sky, stars and the moon"),
    ("link", "DotBase Link", "Saved web pages, favorites and a private browser"),
    ("iptv", "DotBase IPTV", "Live TV channels from your M3U lists"),
    ("store", "DotBase Store", "Install and update DotBase apps on this computer and your TV"),
    ("pdev", "DotBase Pdev", "PDF, Word and Excel tools"),
];

pub fn system_shortcuts_installed() -> bool {
    Path::new("/usr/share/applications/dotbase-music.desktop").is_file()
}

const PDEV_MIME: &str = "MimeType=application/pdf;application/vnd.openxmlformats-officedocument.wordprocessingml.document;application/msword;application/vnd.oasis.opendocument.text;application/rtf;application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;application/vnd.ms-excel;application/vnd.oasis.opendocument.spreadsheet;text/csv;\n";

fn desktop_text(exe: &Path, key: &str, name: &str, comment: &str) -> String {
    let exe = exe.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"").replace('%', "%%");
    // Pdev opens documents: the file manager passes the files (%F) and lists it under "Open with".
    let (files, extra) = if key == "pdev" { (" %F", PDEV_MIME) } else { ("", "") };
    format!(
        "[Desktop Entry]\nType=Application\nName={name}\nComment={comment}\nExec=\"{exe}\" --app {key}{files}\nIcon=dotbase\nTerminal=false\nCategories=AudioVideo;\nStartupWMClass=dotbase-{key}\n{extra}"
    )
}

/// Each separate app has its own window class (dotbase-music, …), so the dock shows its
/// icon on its windows and DotBase's own logo on DotBase. Launchers written before this
/// all said `StartupWMClass=dotbase`, and the dock then gave DotBase one of their icons.
#[cfg(target_os = "linux")]
pub fn fix_launcher_classes() {
    let Some(home) = crate::util::home() else { return };
    let dir = home.join(".local/share/applications");
    for (key, _, _) in APPS {
        let path = dir.join(format!("dotbase-{key}.desktop"));
        let Ok(text) = fs::read_to_string(&path) else { continue };
        if !text.lines().any(|l| l.trim() == "StartupWMClass=dotbase") {
            continue;
        }
        let fixed: Vec<String> = text
            .lines()
            .map(|l| if l.trim() == "StartupWMClass=dotbase" { format!("StartupWMClass=dotbase-{key}") } else { l.to_string() })
            .collect();
        let _ = fs::write(&path, fixed.join("\n") + "\n");
    }
}

/// The window class for a mode: "dotbase" for the whole of DotBase, "dotbase-<app>" otherwise.
pub fn window_class(mode: &str) -> String {
    match mode {
        "all" => "dotbase".into(),
        "photos" => "dotbase-media".into(),
        m => format!("dotbase-{m}"),
    }
}

pub fn create_shortcuts() -> Res<String> {
    if !cfg!(target_os = "linux") {
        return Err("Shortcuts are only needed on Linux".into());
    }
    if system_shortcuts_installed() {
        return Err("The installed package already has these shortcuts".into());
    }
    let home = crate::util::home().map(|p| p.into_os_string()).map(PathBuf::from).ok_or("No home folder")?;
    // Inside an AppImage the running file is a temporary mount; APPIMAGE is the real file.
    let exe = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .or_else(|| std::env::current_exe().ok())
        .ok_or("Cannot find the DotBase program")?;
    let apps = home.join(".local/share/applications");
    let icons = home.join(".local/share/icons/hicolor/128x128/apps");
    fs::create_dir_all(&apps).map_err(err)?;
    fs::create_dir_all(&icons).map_err(err)?;
    fs::write(icons.join("dotbase.png"), include_bytes!("../icons/128x128.png")).map_err(err)?;
    for (key, name, comment) in APPS {
        fs::write(apps.join(format!("dotbase-{key}.desktop")), desktop_text(&exe, key, name, comment)).map_err(err)?;
    }
    Ok(apps.to_string_lossy().into_owned())
}
