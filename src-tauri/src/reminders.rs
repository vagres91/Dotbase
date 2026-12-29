//! DB Reminders: DotBase passes calls on to the reminders app you already have, the .NET
//! "mext-reminders" web API on this computer. That app keeps the reminders (SQLite); DotBase
//! only shows them, on the computer and, through Phone access (lan.rs `/api/rem`), on the
//! iPhone signed in to the same profile.
//!
//! The app's source comes with DotBase (`reminders-api/` in the repository). With nothing set,
//! DotBase copies it to its data folder, makes a Secret, and starts it there with `dotnet run`
//! when it isn't running (the .NET 10 SDK has to be installed).
//!
//! Settings, all optional: `remindersUrl` (default http://127.0.0.1:5086), `remindersKey` (the
//! app's Secret, sent as X-Api-Key) and `remindersDir` (your own copy's folder).

use crate::util::{cmd, random_hex, Res};
use crate::Core;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

pub const DEFAULT_URL: &str = "http://127.0.0.1:5086";

/// When DotBase last started the app, so it is not started again on every call.
static STARTED: Mutex<Option<Instant>> = Mutex::new(None);

/// Only the reminders app's own API, nothing else on the computer.
fn path_ok(method: &str, path: &str) -> bool {
    let (route, query) = path.split_once('?').unwrap_or((path, ""));
    let query_ok = query.is_empty() || (query.starts_with("date=") && query[5..].chars().all(|c| c.is_ascii_digit() || c == '-'));
    let parts: Vec<&str> = route.trim_start_matches('/').split('/').collect();
    let num = |s: &str| !s.is_empty() && s.len() < 10 && s.chars().all(|c| c.is_ascii_digit());
    let route_ok = match (method, parts.as_slice()) {
        ("GET", ["api", "reminders"] | ["api", "today"] | ["api", "week"]) => true,
        ("POST", ["api", "reminders"]) => true,
        ("POST", ["api", "reminders", id, "done"]) => num(id),
        ("DELETE", ["api", "reminders", id]) => num(id),
        _ => false,
    };
    route_ok && query_ok
}

/// The reminders app as it comes with DotBase (the original .NET starter).
const BUNDLED: &[(&str, &str)] = &[
    ("MextReminders.csproj", include_str!("../../reminders-api/MextReminders.csproj")),
    ("Models.cs", include_str!("../../reminders-api/Models.cs")),
    ("Program.cs", include_str!("../../reminders-api/Program.cs")),
    ("ReminderService.cs", include_str!("../../reminders-api/ReminderService.cs")),
    ("ReminderTools.cs", include_str!("../../reminders-api/ReminderTools.cs")),
    ("Seed.cs", include_str!("../../reminders-api/Seed.cs")),
    ("appsettings.json", include_str!("../../reminders-api/appsettings.json")),
    ("Properties/launchSettings.json", include_str!("../../reminders-api/Properties/launchSettings.json")),
];

/// Copies the bundled app to `<app data>/reminders-api` (its reminders.db stays there).
fn install_bundled(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?.join("reminders-api");
    for (name, text) in BUNDLED {
        let file = dir.join(name);
        if fs::read_to_string(&file).ok().as_deref() != Some(*text) {
            fs::create_dir_all(file.parent()?).ok()?;
            fs::write(&file, text).ok()?;
        }
    }
    Some(dir)
}

fn settings(app: &AppHandle) -> (String, String, String) {
    let st = app.state::<Core>().store.public_state().unwrap_or(Value::Null);
    let s = &st["settings"];
    let text = |k: &str| s[k].as_str().unwrap_or("").trim().to_string();
    let mut url = text("remindersUrl");
    if url.is_empty() {
        url = DEFAULT_URL.to_string();
    }
    (url.trim_end_matches('/').to_string(), s["remindersKey"].as_str().unwrap_or("").to_string(), text("remindersDir"))
}

fn send(url: &str, key: &str, method: &str, path: &str, body: &Option<Value>) -> Result<Value, ureq::Error> {
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(2)).timeout_read(Duration::from_secs(10)).build();
    let req = agent.request(method, &format!("{url}{path}")).set("X-Api-Key", key);
    let resp = match body {
        Some(b) if !b.is_null() => req.set("Content-Type", "application/json").send_string(&b.to_string())?,
        _ => req.call()?,
    };
    let text = resp.into_string().unwrap_or_default();
    Ok(if text.trim().is_empty() { json!({ "ok": true }) } else { serde_json::from_str(&text).unwrap_or_else(|_| json!({ "ok": true })) })
}

/// Starts the reminders app in its folder (the bundled copy when none is set), hidden, with
/// the Secret DotBase knows.
fn start(app: &AppHandle, dir: &str, url: &str, key: &str) -> bool {
    let dir = if dir.is_empty() {
        match install_bundled(app) {
            Some(d) => d,
            None => return false,
        }
    } else {
        PathBuf::from(dir)
    };
    if !Path::new(&dir).is_dir() {
        return false;
    }
    if let Ok(mut s) = STARTED.lock() {
        if s.map(|at| at.elapsed() < Duration::from_secs(90)).unwrap_or(false) {
            return true; // already starting; let it come up
        }
        *s = Some(Instant::now());
    }
    let mut c = cmd("dotnet");
    c.args(["run", "--no-launch-profile", "--", "--urls", url]).current_dir(&dir).env("Secret", key);
    c.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    c.spawn().is_ok()
}

/// One call to the reminders app, for the computer's own window and for the phone.
pub fn call(app: &AppHandle, method: &str, path: &str, body: Option<Value>) -> Res<Value> {
    let method = method.to_ascii_uppercase();
    if !path_ok(&method, path) {
        return Err("That isn't a reminders call.".into());
    }
    let (url, mut key, dir) = settings(app);
    if key.is_empty() {
        // First use: a Secret of DotBase's own for the copy it starts.
        key = random_hex(24)?;
        app.state::<Core>().store.save_settings(json!({ "remindersKey": key }))?;
    }
    let mut started = false;
    let deadline = Instant::now() + Duration::from_secs(40);
    loop {
        match send(&url, &key, &method, path, &body) {
            Ok(v) => return Ok(v),
            Err(ureq::Error::Status(401, _)) => return Err("The reminders app didn't accept the Secret. Check it in DB Reminders → Settings.".into()),
            Err(ureq::Error::Status(404, _)) => return Err("That reminder is gone.".into()),
            Err(ureq::Error::Status(code, r)) => {
                let detail = r.into_string().unwrap_or_default();
                return Err(format!("The reminders app answered {code}. {}", detail.chars().take(160).collect::<String>()));
            }
            Err(ureq::Error::Transport(_)) => {
                if !started {
                    started = true;
                    if !start(app, &dir, &url, &key) {
                        return Err(format!(
                            "The reminders app isn't running at {url}, and DotBase couldn't start it. Install the .NET 10 SDK (dotnet.microsoft.com), then try again."
                        ));
                    }
                }
                if Instant::now() > deadline {
                    return Err("The reminders app is still starting (the first start builds it, which can take a minute). Try again in a moment.".into());
                }
                std::thread::sleep(Duration::from_millis(1500));
            }
        }
    }
}

#[tauri::command]
pub async fn reminders_call(app: AppHandle, method: String, path: String, body: Option<Value>) -> Res<Value> {
    tauri::async_runtime::spawn_blocking(move || call(&app, &method, &path, body)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::path_ok;
    #[test]
    fn only_reminder_routes() {
        assert!(path_ok("GET", "/api/today"));
        assert!(path_ok("GET", "/api/week?date=2026-12-29"));
        assert!(path_ok("POST", "/api/reminders/12/done?date=2026-12-29"));
        assert!(path_ok("DELETE", "/api/reminders/3"));
        assert!(path_ok("POST", "/api/reminders"));
        assert!(!path_ok("GET", "/mcp/x"));
        assert!(!path_ok("DELETE", "/api/reminders"));
        assert!(!path_ok("GET", "/api/week?date=x&y=1"));
        assert!(!path_ok("POST", "/api/reminders/../../x/done"));
    }
}
