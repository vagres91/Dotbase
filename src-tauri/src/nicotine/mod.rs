//! Songs that aren't in the library: DotBase Music searches and downloads them from Soulseek
//! through a hidden Nicotine+ (no window, its own account and folders, apart from a Nicotine+
//! the user may have). `bridge.py` runs inside it as a plugin and answers on 127.0.0.1.
//! Linux gets the engine from PyPI on first use; Windows uses the installed Nicotine+.

use crate::util::{err, to_hex, write_atomic, Res};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const VERSION: &str = "3.3.11";
const WHEEL: &str = "https://files.pythonhosted.org/packages/36/69/404fd1cc7fafbd9cd7c738b8755cb7896dff55d2adb6c8996048ac799afb/nicotine_plus-3.3.11-py3-none-any.whl";
const WHEEL_SHA256: &str = "57a5fdf5f4d3ca993bfd3e086348c95536557cfa68569c0fc03b21f5c8d4307a";
/// Written once; Nicotine+ keeps it up to date afterwards. Its own port, so that it can run
/// next to the user's Nicotine+ (2234). Nothing is shared.
const CONFIG: &str = "[server]\nauto_connect_startup = False\nportrange = (2244, 2244)\n\n[plugins]\nenable = True\nenabled = ['dotbase_bridge']\n";
const OPS: [&str; 10] =
    ["state", "login", "connect", "logout", "search", "results", "download", "retry", "remove", "clear"];

pub struct Nicotine {
    dir: PathBuf,
    starting: Mutex<()>,
    beating: AtomicBool,
}

impl Nicotine {
    pub fn new(dir: PathBuf) -> Self {
        Nicotine { dir, starting: Mutex::new(()), beating: AtomicBool::new(false) }
    }

    fn data(&self) -> PathBuf {
        self.dir.join("data")
    }

    /// One question to the running engine. Err when it isn't running.
    fn ask(&self, mut request: Value) -> Res<Value> {
        let bridge: Value = serde_json::from_slice(&fs::read(self.data().join("bridge.json")).map_err(err)?).map_err(err)?;
        let port = bridge["port"].as_u64().and_then(|p| u16::try_from(p).ok()).ok_or("No port")?;
        request["token"] = bridge["token"].clone();
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(err)?;
        stream.set_read_timeout(Some(Duration::from_secs(8))).map_err(err)?;
        stream.set_write_timeout(Some(Duration::from_secs(8))).map_err(err)?;
        stream.write_all(format!("{request}\n").as_bytes()).map_err(err)?;
        let mut line = String::new();
        BufReader::new(stream.take(16 * 1024 * 1024)).read_line(&mut line).map_err(err)?;
        serde_json::from_str(&line).map_err(err)
    }

    fn alive(&self) -> bool {
        self.ask(json!({ "op": "state" })).is_ok_and(|a| a.get("ok").is_some())
    }

    /// The command that runs Nicotine+ without a window.
    fn engine(&self) -> Res<Command> {
        if cfg!(windows) {
            let exe = ["ProgramFiles", "ProgramFiles(x86)"]
                .iter()
                .filter_map(std::env::var_os)
                .map(|d| Path::new(&d).join("Nicotine+").join("Nicotine+.exe"))
                .find(|p| p.is_file())
                .ok_or("On Windows, install Nicotine+ from nicotine-plus.org once. DotBase does the rest.")?;
            return Ok(crate::util::cmd(exe));
        }
        let home = self.dir.join(format!("engine-{VERSION}"));
        if !home.join("pynicotine").is_dir() {
            self.fetch(&home)?;
        }
        let mut c = crate::util::cmd("python3");
        c.args(["-m", "pynicotine"]).current_dir(&home).env_remove("PYTHONHOME").env("PYTHONPATH", &home);
        Ok(c)
    }

    /// Downloads the engine (3 MB) and checks that it is exactly the expected file.
    fn fetch(&self, home: &Path) -> Res<()> {
        let mut data = Vec::new();
        ureq::get(WHEEL)
            .timeout(Duration::from_secs(120))
            .call()
            .map_err(|_| "Couldn't download the Nicotine+ engine. Check the internet connection.")?
            .into_reader()
            .take(20 * 1024 * 1024)
            .read_to_end(&mut data)
            .map_err(err)?;
        self.unpack(&data, home)
    }

    fn unpack(&self, data: &[u8], home: &Path) -> Res<()> {
        if to_hex(&Sha256::digest(data)) != WHEEL_SHA256 {
            return Err("The downloaded Nicotine+ engine is damaged. Try again.".into());
        }
        let wheel = self.dir.join("engine.whl");
        write_atomic(&wheel, data)?;
        let unpacked = self.dir.join("engine.new");
        let _ = fs::remove_dir_all(&unpacked);
        let ok = crate::util::cmd("python3")
            .args(["-m", "zipfile", "-e"])
            .args([&wheel, &unpacked])
            .stdin(Stdio::null())
            .status()
            .map_err(|_| "Python 3 is needed: sudo apt install python3")?
            .success();
        let _ = fs::remove_file(&wheel);
        if !ok {
            return Err("Couldn't unpack the Nicotine+ engine".into());
        }
        // Engines of older DotBase versions.
        for old in fs::read_dir(&self.dir).map_err(err)?.flatten() {
            if old.file_name().to_string_lossy().starts_with("engine-") {
                let _ = fs::remove_dir_all(old.path());
            }
        }
        fs::rename(&unpacked, home).map_err(err)
    }

    /// Starts the engine unless this or another DotBase window already did.
    fn ensure(&self) -> Res<()> {
        let _one = self.starting.lock().map_err(err)?;
        if self.alive() {
            return Ok(());
        }
        let data = self.data();
        let plugin = data.join("plugins").join("dotbase_bridge");
        fs::create_dir_all(&plugin).map_err(err)?;
        write_atomic(&plugin.join("__init__.py"), include_bytes!("bridge.py"))?;
        write_atomic(&plugin.join("PLUGININFO"), include_bytes!("PLUGININFO"))?;
        let config = data.join("config");
        if !config.exists() {
            write_atomic(&config, CONFIG.as_bytes())?;
        }
        let mut engine = self.engine()?;
        let log = data.join("engine.log");
        let out = fs::File::create(&log).map_err(err)?;
        let mut child = engine
            .arg("--headless")
            .arg("--config")
            .arg(&config)
            .arg("--user-data")
            .arg(&data)
            .stdin(Stdio::null())
            .stdout(out.try_clone().map_err(err)?)
            .stderr(out)
            .spawn()
            .map_err(|e| format!("Couldn't start the Nicotine+ engine: {e}"))?;
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(25) {
            thread::sleep(Duration::from_millis(250));
            if self.alive() {
                thread::spawn(move || child.wait());
                return Ok(());
            }
            if child.try_wait().map_err(err)?.is_some() {
                break;
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        let text = fs::read_to_string(&log).unwrap_or_default();
        let last = text.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no answer");
        Err(format!("The Nicotine+ engine didn't start: {last}"))
    }

    fn has_account(&self) -> bool {
        fs::read_to_string(self.data().join("config"))
            .is_ok_and(|c| c.lines().any(|l| l.strip_prefix("login = ").is_some_and(|v| !v.trim().is_empty())))
    }
}

/// The engine closes itself when it hears nothing from DotBase for a while,
/// so an open DotBase says something now and then: downloads go on with the window in the tray.
fn keep_awake(app: &AppHandle) {
    if app.state::<Nicotine>().beating.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(20));
        let _ = app.state::<Nicotine>().ask(json!({ "op": "state" }));
    });
}

/// One request from the page or from the phone.
pub fn call(app: &AppHandle, mut request: Value) -> Res<Value> {
    let op = request["op"].as_str().unwrap_or_default().to_string();
    if !OPS.contains(&op.as_str()) {
        return Err("Unknown request".into());
    }
    let nic = app.state::<Nicotine>();
    // Before the first sign-in nothing is downloaded or started just to look at the page.
    if op == "state" && !nic.has_account() {
        return Ok(json!({ "state": "signed_out", "user": "", "downloads": [] }));
    }
    if op == "download" {
        let folder = app.state::<crate::Core>().store.root()?.join("Music").join("Nicotine+");
        request["folder"] = json!(folder.to_string_lossy());
    }
    nic.ensure()?;
    keep_awake(app);
    let mut answer = nic.ask(request)?;
    match answer["error"].as_str() {
        Some(e) => Err(e.to_string()),
        None => Ok(answer["ok"].take()),
    }
}

#[tauri::command]
pub async fn nicotine(app: AppHandle, request: Value) -> Res<Value> {
    tauri::async_runtime::spawn_blocking(move || call(&app, request)).await.map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Needs the internet and python3: cargo test nicotine -- --ignored
    #[test]
    #[ignore]
    fn engine_starts_hidden_and_answers() {
        let dir = std::env::temp_dir().join(format!("dbnic-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let nic = Nicotine::new(dir.clone());
        assert!(!nic.has_account());
        let home = dir.join(format!("engine-{VERSION}"));
        assert!(nic.unpack(b"something else", &home).is_err());
        // Without direct internet: NICOTINE_WHEEL=<the downloaded .whl>
        if let Some(wheel) = std::env::var_os("NICOTINE_WHEEL") {
            nic.unpack(&fs::read(wheel).unwrap(), &home).unwrap();
        }
        nic.ensure().unwrap();
        nic.ensure().unwrap(); // already running
        let a = nic.ask(json!({ "op": "state" })).unwrap();
        assert_eq!(a["ok"]["state"], "signed_out");
        assert!(nic.ask(json!({ "op": "search", "text": "test song" })).unwrap()["error"].is_string());
        assert!(nic.ask(json!({ "op": "login", "user": "a b\n", "password": "" })).unwrap()["error"].is_string());
        let _ = fs::remove_dir_all(dir);
    }
}
