//! What the DotBase Store takes from the system itself on Debian and its relatives: updates of
//! the system's packages, fonts, and KDE's own "Get new…" windows for desktop add-ons.

use crate::{
    appstore::{blocking, run_root, which},
    util::{err, Res},
};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, path::Path, process::Stdio, thread};

fn output(program: &str, args: &[&str]) -> Res<String> {
    let out = crate::util::cmd(program).args(args).env("LC_ALL", "C.UTF-8").stdin(Stdio::null()).stderr(Stdio::null()).output().map_err(err)?;
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// "Inst bash [5.2.15-2] (5.2.37-1 Debian:13/stable [amd64])" → (bash, 5.2.37-1)
fn upgrade_line(line: &str) -> Option<(&str, &str)> {
    let mut words = line.strip_prefix("Inst ")?.split_whitespace();
    let name = words.next()?;
    // Without an old version it is a new package that comes along, not an update.
    words.next().filter(|w| w.starts_with('['))?;
    Some((name, words.find_map(|w| w.strip_prefix('('))?))
}

fn valid_font(name: &str) -> bool {
    name.starts_with("fonts-") && name.len() <= 100 && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "+-.".contains(c))
}

/// "fonts-jetbrains-mono" → "Jetbrains Mono"
fn font_title(name: &str) -> String {
    let word = |w: &str| w.chars().next().map(|c| c.to_ascii_uppercase().to_string() + &w[1..]).unwrap_or_default();
    name.trim_start_matches("fonts-").split('-').map(word).collect::<Vec<_>>().join(" ")
}

/// KDE's description files for "Get new…" windows: (name, file).
fn addon_kinds(dir: &Path) -> Vec<(String, String)> {
    let mut list: Vec<(String, String)> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().into_string().ok().filter(|f| f.ends_with(".knsrc") && !f.starts_with('-'))?;
            let text = fs::read_to_string(e.path()).ok()?;
            let name = text.lines().find_map(|l| l.strip_prefix("Name="))?.trim().to_string();
            Some((name, file))
        })
        .collect();
    list.sort();
    list
}

const KNSRC: &str = "/usr/share/knsrcfiles";

fn dialog() -> Option<&'static str> {
    ["knewstuff-dialog6", "knewstuff-dialog"].into_iter().find(|d| which(d).is_some())
}

/// System packages with an update, from the package lists the computer has now.
#[tauri::command]
pub async fn system_updates() -> Res<Vec<Value>> {
    blocking(|| {
        if !cfg!(target_os = "linux") || which("apt-get").is_none() {
            return Ok(vec![]);
        }
        let text = output("apt-get", &["-s", "-o", "Debug::NoLocking=true", "--with-new-pkgs", "upgrade"])?;
        Ok(text.lines().filter_map(upgrade_line).map(|(name, version)| json!({ "name": name, "version": version })).collect())
    })
    .await
}

#[tauri::command]
pub async fn system_upgrade() -> Res<()> {
    blocking(|| run_root(&["sh", "-c", "apt-get update && apt-get -y --with-new-pkgs -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade"])).await
}

#[tauri::command]
pub async fn system_fonts() -> Res<Vec<Value>> {
    blocking(|| {
        if !cfg!(target_os = "linux") || which("apt-cache").is_none() {
            return Ok(vec![]);
        }
        let have = output("dpkg-query", &["-W", "-f=${db:Status-Status} ${Package}\n", "fonts-*"])?;
        let have: HashSet<&str> = have.lines().filter_map(|l| l.strip_prefix("installed ")).collect();
        let all = output("apt-cache", &["search", "--names-only", "^fonts-"])?;
        let mut list: Vec<Value> = all
            .lines()
            .filter_map(|l| l.split_once(" - "))
            .filter(|(name, _)| valid_font(name))
            .map(|(name, about)| json!({ "src": "deb", "id": name, "title": font_title(name), "summary": about, "installed": have.contains(name) }))
            .collect();
        list.sort_by_key(|f| f["title"].as_str().unwrap_or("").to_string());
        Ok(list)
    })
    .await
}

#[tauri::command]
pub async fn system_font_change(name: String, action: String) -> Res<()> {
    blocking(move || {
        if !valid_font(&name) {
            return Err("Invalid font package".into());
        }
        match action.as_str() {
            "install" => run_root(&["apt-get", "install", "-y", &name]),
            "remove" => run_root(&["apt-get", "remove", "-y", &name]),
            _ => Err("Unknown action".into()),
        }
    })
    .await
}

/// Kinds of KDE desktop add-ons this computer can get; empty when KDE's window for them is missing.
#[tauri::command]
pub async fn system_addons() -> Res<Vec<Value>> {
    blocking(|| {
        if dialog().is_none() {
            return Ok(vec![]);
        }
        Ok(addon_kinds(Path::new(KNSRC)).into_iter().map(|(name, file)| json!({ "title": name, "id": file })).collect())
    })
    .await
}

/// Opens KDE's own window to get add-ons of one kind.
#[tauri::command]
pub async fn system_addons_open(id: String) -> Res<()> {
    blocking(move || {
        let program = dialog().ok_or("KDE's add-on window is not installed")?;
        if !addon_kinds(Path::new(KNSRC)).iter().any(|(_, f)| *f == id) {
            return Err("Unknown kind of add-on".into());
        }
        let mut child = crate::util::cmd(program).arg(Path::new(KNSRC).join(&id)).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(err)?;
        thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrades() {
        assert_eq!(upgrade_line("Inst bash [5.2.15-2] (5.2.37-1 Debian:13/stable [amd64])"), Some(("bash", "5.2.37-1")));
        assert_eq!(upgrade_line("Inst linux-image-6.12 (6.12.1 Debian:13/stable [amd64])"), None);
        assert_eq!(upgrade_line("Conf bash (5.2.37-1 Debian:13/stable [amd64])"), None);
    }

    #[test]
    fn fonts() {
        assert_eq!(font_title("fonts-jetbrains-mono"), "Jetbrains Mono");
        assert!(valid_font("fonts-noto-cjk") && !valid_font("bash") && !valid_font("fonts-a;b"));
    }

    #[test]
    fn kde_addons() {
        let dir = std::env::temp_dir().join(format!("dotbase-knsrc-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("plasmoids.knsrc"), "[KNewStuff]\nName=Plasma Widgets\nName[tr]=x\n").unwrap();
        fs::write(dir.join("other.txt"), "Name=No\n").unwrap();
        assert_eq!(addon_kinds(&dir), [("Plasma Widgets".to_string(), "plasmoids.knsrc".to_string())]);
        fs::remove_dir_all(&dir).unwrap();
    }
}
