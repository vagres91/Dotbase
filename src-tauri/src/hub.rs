//! DotHub: the home hub's event log.
//!
//! An always-on phone (the Galaxy A12, running `dothub.py` in Termux) keeps a log of what
//! the DotBase apps do: this app opened or closed, this song started, paused or stopped.
//! The computer sends short events to it on the home network. Nothing is sent until the
//! hub is paired in Settings → Home hub, and nothing ever leaves the home network.
//!
//! One background thread does all the network work, so a hub that is off never slows the
//! app down: events wait in a queue (kept on disk too) and go out when the hub is back.
//!
//! Each event names the app (`dotbase`) and who was using it (the DotBase profile name);
//! the hub adds which device sent it from the pairing.
//!
//! The other way round, "Hey Dot" on the hub puts `cmd.music.*` events in the log; a second
//! thread long-polls for them and the UI plays, pauses, skips or changes the volume.

use crate::util::{err, now_ms, write_atomic, Res};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    net::UdpSocket,
    path::PathBuf,
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

pub const HTTP_PORT: u16 = 8770;
pub const UDP_PORT: u16 = 8771;
const APP: &str = "dotbase";
/// Events kept while the hub can't be reached; the oldest go first.
const QUEUE_MAX: usize = 500;
const BATCH: usize = 100;
const PING_EVERY: Duration = Duration::from_secs(60);

/// What pairing saved: the hub's address ("http://192.168.1.40:8770"), the token it gave
/// this computer and the device name the hub knows it by.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Link {
    pub addr: String,
    pub token: String,
    pub device: String,
    pub hub_name: String,
}

enum Msg {
    Event(Value),
    Relink,
    Flush(Sender<()>),
}

/// Kept in Tauri state.
pub struct Hub {
    tx: Mutex<Sender<Msg>>,
    link: Arc<Mutex<Link>>,
    status: Arc<Mutex<String>>,
    queued: Arc<Mutex<usize>>,
    file: PathBuf,
    who: Box<dyn Fn() -> String + Send + Sync>,
    playing: Mutex<Option<(String, bool)>>,
}

impl Hub {
    /// `dir`: where `hub.json` (the pairing) and `hub-queue.json` (unsent events) live.
    /// `who`: the DotBase profile name right now.
    pub fn start(dir: PathBuf, who: impl Fn() -> String + Send + Sync + 'static) -> Self {
        let file = dir.join("hub.json");
        let link: Link = std::fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let link = Arc::new(Mutex::new(link));
        let status = Arc::new(Mutex::new(String::from("off")));
        let queued = Arc::new(Mutex::new(0));
        let (tx, rx) = mpsc::channel();
        let worker = Worker {
            link: Arc::clone(&link),
            status: Arc::clone(&status),
            queued: Arc::clone(&queued),
            queue_file: dir.join("hub-queue.json"),
            queue: VecDeque::new(),
            next_try: Instant::now(),
            backoff: Duration::from_secs(5),
            last_contact: None,
        };
        let _ = thread::Builder::new()
            .name("dotbase-hub".into())
            .spawn(move || worker.run(rx));
        Hub {
            tx: Mutex::new(tx),
            link,
            status,
            queued,
            file,
            who: Box::new(who),
            playing: Mutex::new(None),
        }
    }

    pub fn paired(&self) -> bool {
        self.link.lock().map(|l| !l.token.is_empty()).unwrap_or(false)
    }

    /// Adds one event. Does nothing while no hub is paired.
    pub fn send(&self, kind: &str, data: Value) {
        if !self.paired() {
            return;
        }
        let ev = json!({ "kind": kind, "ts": now_ms(), "app": APP, "who": (self.who)(), "data": data });
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(Msg::Event(ev));
        }
    }

    /// Called with every now-playing report from the window (several a second while
    /// seeking, every few seconds otherwise). Only real changes become events.
    pub fn track(&self, kind: &str, title: &str, artist: &str, album: &str, duration: f64, playing: bool) {
        let secs = duration.round() as u64;
        let data = || json!({ "kind": kind, "title": title, "artist": artist, "album": album, "duration": secs });
        let Ok(mut last) = self.playing.lock() else { return };
        if title.trim().is_empty() {
            return;
        }
        let key = format!("{kind}\u{1}{title}\u{1}{artist}");
        let event = match last.as_ref() {
            Some((k, was)) if *k == key => match (was, playing) {
                (false, true) => Some("media.play"),
                (true, false) => Some("media.pause"),
                _ => None,
            },
            // A new song: it counts once it plays (loading one paused is not listening).
            _ => playing.then_some("media.play"),
        };
        *last = Some((key, playing));
        drop(last);
        if let Some(kind) = event {
            self.send(kind, data());
        }
    }

    /// The player is empty now.
    pub fn stopped(&self) {
        let was = self.playing.lock().ok().and_then(|mut l| l.take());
        if was.is_some() {
            self.send("media.stop", json!({}));
        }
    }

    /// Sends what is waiting, for at most `limit` (used when the app quits).
    pub fn flush(&self, limit: Duration) {
        if !self.paired() {
            return;
        }
        let (ack, done) = mpsc::channel();
        if self
            .tx
            .lock()
            .map(|tx| tx.send(Msg::Flush(ack)).is_ok())
            .unwrap_or(false)
        {
            let _ = done.recv_timeout(limit);
        }
    }

    /// "Hey Dot" on the hub writes `cmd.*` events (cmd.music.play, .pause, .next, .previous,
    /// .volume) into the log. This thread waits for new ones (long-poll) and hands those meant
    /// for this computer (`data.to` empty or its device name) to `on_cmd` as {kind, data}.
    /// Commands from before the app started, or older than a minute, are skipped.
    pub fn listen_commands(&self, on_cmd: impl Fn(Value) + Send + 'static) {
        let link = Arc::clone(&self.link);
        let _ = thread::Builder::new().name("dotbase-hub-cmd".into()).spawn(move || {
            let mut since: Option<u64> = None;
            let mut token = String::new();
            loop {
                let l = link.lock().map(|l| l.clone()).unwrap_or_default();
                if l.token.is_empty() {
                    since = None;
                    thread::sleep(Duration::from_secs(5));
                    continue;
                }
                if l.token != token {
                    token = l.token.clone();
                    since = None;
                }
                match wait_commands(&l, since) {
                    Ok((events, last)) => {
                        if since.is_some() {
                            for ev in events.into_iter().filter(|ev| command_for(ev, &l.device, now_ms())) {
                                on_cmd(json!({ "kind": ev["kind"], "data": ev["data"] }));
                            }
                        }
                        since = Some(last);
                    }
                    Err(401) => thread::sleep(Duration::from_secs(60)),
                    Err(_) => thread::sleep(Duration::from_secs(10)),
                }
            }
        });
    }

    pub fn info(&self) -> Value {
        let link = self.link.lock().map(|l| l.clone()).unwrap_or_default();
        json!({
            "paired": !link.token.is_empty(),
            "addr": link.addr.trim_start_matches("http://"),
            "device": link.device,
            "hubName": link.hub_name,
            "status": self.status.lock().map(|s| s.clone()).unwrap_or_default(),
            "queued": self.queued.lock().map(|q| *q).unwrap_or(0),
        })
    }

    /// Pairs with the hub at `addr` using the code `dothub pair` shows there.
    pub fn pair(&self, addr: &str, code: &str, device: &str) -> Res<Value> {
        let base = normalize_addr(addr)?;
        let code: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
        if code.len() != 6 {
            return Err("The hub shows a 6-digit code (run: dothub pair)".into());
        }
        let profile = (self.who)();
        if profile.trim().is_empty() {
            return Err("Set a profile name first (click your profile picture).".into());
        }
        let device = device_name(device);
        let body = json!({ "code": code, "device": device, "profile": profile, "app": APP });
        let resp = agent()
            .post(&format!("{base}/api/pair"))
            .set("Content-Type", "application/json")
            .send_string(&body.to_string());
        let answer: Value = match resp {
            Ok(r) => serde_json::from_str(&r.into_string().map_err(err)?).map_err(err)?,
            Err(ureq::Error::Status(code, r)) => {
                let msg = r
                    .into_string()
                    .ok()
                    .and_then(|t| serde_json::from_str::<Value>(&t).ok());
                let msg = msg.as_ref().and_then(|v| v["error"].as_str()).unwrap_or("").to_string();
                return Err(match code {
                    403 if msg.contains("profile") => "This hub belongs to another DotBase profile.".into(),
                    403 => "Wrong or expired code. Run dothub pair on the hub again.".into(),
                    429 => "Too many wrong codes. Wait a minute.".into(),
                    _ if !msg.is_empty() => msg,
                    _ => format!("The hub answered {code}"),
                });
            }
            Err(_) => return Err(format!("No hub answered at {}.", base.trim_start_matches("http://"))),
        };
        let token = answer["token"].as_str().unwrap_or_default();
        if token.len() < 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("The hub's answer was not understood.".into());
        }
        let link = Link {
            addr: base,
            token: token.to_string(),
            device: answer["device"].as_str().unwrap_or(&device).to_string(),
            hub_name: answer["name"].as_str().unwrap_or("DotHub").to_string(),
        };
        self.save(link)?;
        self.send(
            "app.open",
            json!({ "app": APP, "version": env!("CARGO_PKG_VERSION"), "os": std::env::consts::OS }),
        );
        Ok(self.info())
    }

    /// Stops sending and forgets the pairing. (Remove it on the hub too: dothub revoke <name>.)
    pub fn forget(&self) -> Res<Value> {
        self.save(Link::default())?;
        if let Ok(mut l) = self.playing.lock() {
            *l = None;
        }
        Ok(self.info())
    }

    fn save(&self, link: Link) -> Res<()> {
        write_atomic(&self.file, &serde_json::to_vec_pretty(&link).map_err(err)?)?;
        *self.link.lock().map_err(err)? = link;
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(Msg::Relink);
        }
        Ok(())
    }
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(2))
        .timeout(Duration::from_secs(4))
        .build()
}

/// "192.168.1.40", "192.168.1.40:8770" or "http://…" → "http://192.168.1.40:8770".
pub fn normalize_addr(raw: &str) -> Res<String> {
    let h = raw.trim().trim_end_matches('/');
    let h = h.strip_prefix("http://").unwrap_or(h);
    if h.is_empty() || h.contains(['/', ' ', '@', '?', '#']) || h.starts_with("https") {
        return Err("Type the hub's address (for example 192.168.1.40:8770)".into());
    }
    let has_port = h
        .rsplit_once(':')
        .map(|(_, p)| p.parse::<u16>().is_ok())
        .unwrap_or(false);
    Ok(if has_port {
        format!("http://{h}")
    } else {
        format!("http://{h}:{HTTP_PORT}")
    })
}

/// The hub takes letters, digits, space and - _ . (40 at most), starting with a letter or digit.
pub fn device_name(raw: &str) -> String {
    let mut name: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.') {
                c
            } else {
                '-'
            }
        })
        .skip_while(|c| !c.is_ascii_alphanumeric())
        .take(40)
        .collect();
    name = name.trim_end().to_string();
    if name.is_empty() {
        "PC".into()
    } else {
        name
    }
}

/// Asks the home network for hubs (`DOTHUB?` on UDP 8771) and lists the ones that answer
/// within `wait`: [{ addr: "192.168.1.40:8770", name: "A12" }].
pub fn find(wait: Duration) -> Vec<Value> {
    let Ok(sock) = UdpSocket::bind("0.0.0.0:0") else {
        return Vec::new();
    };
    let _ = sock.set_broadcast(true);
    let _ = sock.set_read_timeout(Some(Duration::from_millis(250)));
    let _ = sock.send_to(b"DOTHUB?", ("255.255.255.255", UDP_PORT));
    // A router that drops broadcasts may still pass the local subnet's own broadcast address.
    if let Some(bcast) = subnet_broadcast() {
        let _ = sock.send_to(b"DOTHUB?", (bcast.as_str(), UDP_PORT));
    }
    let until = Instant::now() + wait;
    let mut out: Vec<Value> = Vec::new();
    let mut buf = [0u8; 512];
    while Instant::now() < until {
        let Ok((n, from)) = sock.recv_from(&mut buf) else {
            continue;
        };
        let Ok(v) = serde_json::from_slice::<Value>(&buf[..n]) else {
            continue;
        };
        if v["app"] != "DotHub" {
            continue;
        }
        let port = v["port"]
            .as_u64()
            .filter(|p| (1..=65535).contains(p))
            .unwrap_or(HTTP_PORT as u64);
        let addr = format!("{}:{port}", from.ip());
        if !out.iter().any(|o| o["addr"] == addr.as_str()) {
            out.push(json!({ "addr": addr, "name": v["name"].as_str().unwrap_or("DotHub") }));
        }
    }
    out
}

/// 192.168.1.20 → 192.168.1.255 (assumes the usual /24 home network).
fn subnet_broadcast() -> Option<String> {
    let ip = crate::lan::local_ip();
    let (net, _) = ip.rsplit_once('.')?;
    (ip != "127.0.0.1").then(|| format!("{net}.255"))
}

struct Worker {
    link: Arc<Mutex<Link>>,
    status: Arc<Mutex<String>>,
    queued: Arc<Mutex<usize>>,
    queue_file: PathBuf,
    queue: VecDeque<Value>,
    next_try: Instant,
    backoff: Duration,
    last_contact: Option<Instant>,
}

enum Sent {
    Ok,
    Unpaired,
    Failed(String),
}

impl Worker {
    fn run(mut self, rx: Receiver<Msg>) {
        self.load_queue();
        self.set_status(if self.link().token.is_empty() { "off" } else { "waiting" });
        loop {
            match rx.recv_timeout(Duration::from_secs(2)) {
                Ok(msg) => {
                    let was_event = matches!(msg, Msg::Event(_));
                    self.handle(msg);
                    // Pick up a burst (skipping through songs) in one request.
                    if was_event {
                        while let Ok(msg) = rx.recv_timeout(Duration::from_millis(150)) {
                            self.handle(msg);
                        }
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    self.save_queue();
                    return;
                }
            }
            self.tick();
        }
    }

    fn handle(&mut self, msg: Msg) {
        match msg {
            Msg::Event(ev) => {
                self.queue.push_back(ev);
                while self.queue.len() > QUEUE_MAX {
                    self.queue.pop_front();
                }
            }
            Msg::Relink => {
                self.next_try = Instant::now();
                self.backoff = Duration::from_secs(5);
                self.last_contact = None;
                if self.link().token.is_empty() {
                    self.queue.clear();
                    self.save_queue();
                    self.set_status("off");
                } else {
                    self.set_status("waiting");
                }
            }
            Msg::Flush(ack) => {
                self.next_try = Instant::now();
                self.tick();
                self.save_queue();
                let _ = ack.send(());
            }
        }
    }

    fn link(&self) -> Link {
        self.link.lock().map(|l| l.clone()).unwrap_or_default()
    }

    fn set_status(&self, s: &str) {
        if let Ok(mut st) = self.status.lock() {
            *st = s.to_string();
        }
        if let Ok(mut q) = self.queued.lock() {
            *q = self.queue.len();
        }
    }

    fn tick(&mut self) {
        let link = self.link();
        if link.token.is_empty() || Instant::now() < self.next_try {
            return;
        }
        let had = self.queue.len();
        while !self.queue.is_empty() {
            let n = self.queue.len().min(BATCH);
            let batch: Vec<Value> = self.queue.iter().take(n).cloned().collect();
            match post(&link, "/api/events", &json!({ "events": batch })) {
                Sent::Ok => {
                    self.queue.drain(..n);
                    self.contact();
                }
                Sent::Unpaired => return self.unpaired(),
                Sent::Failed(why) => return self.failed(&why),
            }
        }
        if had > 0 {
            self.save_queue();
        }
        let due = !matches!(self.last_contact, Some(at) if at.elapsed() < PING_EVERY);
        if due {
            match post(&link, "/api/ping", &json!({})) {
                Sent::Ok => self.contact(),
                Sent::Unpaired => self.unpaired(),
                Sent::Failed(why) => self.failed(&why),
            }
        }
    }

    fn contact(&mut self) {
        self.last_contact = Some(Instant::now());
        self.backoff = Duration::from_secs(5);
        self.set_status("connected");
    }

    fn failed(&mut self, why: &str) {
        self.next_try = Instant::now() + self.backoff;
        self.backoff = (self.backoff * 2).min(Duration::from_secs(60));
        self.save_queue();
        self.set_status(&format!("unreachable: {why}"));
    }

    /// The hub no longer knows this computer (revoked, or its data was reset).
    fn unpaired(&mut self) {
        self.next_try = Instant::now() + Duration::from_secs(300);
        self.save_queue();
        self.set_status("unpaired");
    }

    fn load_queue(&mut self) {
        if let Ok(bytes) = std::fs::read(&self.queue_file) {
            if let Ok(Value::Array(items)) = serde_json::from_slice(&bytes) {
                self.queue = items.into_iter().rev().take(QUEUE_MAX).rev().collect();
            }
        }
    }

    fn save_queue(&self) {
        let items: Vec<&Value> = self.queue.iter().collect();
        if items.is_empty() {
            let _ = std::fs::remove_file(&self.queue_file);
        } else if let Ok(bytes) = serde_json::to_vec(&items) {
            let _ = write_atomic(&self.queue_file, &bytes);
        }
        if let Ok(mut q) = self.queued.lock() {
            *q = self.queue.len();
        }
    }
}

/// One long-poll for commands. With no `since` yet, only learns where the log ends.
/// Returns the events and the id to ask from next time; Err carries the HTTP status (0: no answer).
fn wait_commands(link: &Link, since: Option<u64>) -> Result<(Vec<Value>, u64), u16> {
    let url = match since {
        None => format!("{}/api/events?order=newest&limit=1", link.addr),
        Some(n) => format!("{}/api/events?kind=cmd.&since={n}&wait=25", link.addr),
    };
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(3))
        .timeout(Duration::from_secs(35))
        .build();
    let resp = agent.get(&url).set("Authorization", &format!("Bearer {}", link.token)).call();
    let body: Value = match resp {
        Ok(r) => serde_json::from_str(&r.into_string().map_err(|_| 0u16)?).map_err(|_| 0u16)?,
        Err(ureq::Error::Status(code, _)) => return Err(code),
        Err(_) => return Err(0),
    };
    let last = body["last"].as_u64().ok_or(0u16)?;
    let events = body["events"].as_array().cloned().unwrap_or_default();
    Ok((events, last))
}

/// A command this computer should carry out: a cmd.* event, addressed to anyone or to this
/// device, said within the last minute (by the hub's clock against ours, with some slack).
fn command_for(ev: &Value, device: &str, now: u64) -> bool {
    let kind = ev["kind"].as_str().unwrap_or("");
    let to = ev["data"]["to"].as_str().unwrap_or("");
    let ts = ev["ts"].as_u64().unwrap_or(0);
    kind.starts_with("cmd.") && (to.is_empty() || to.eq_ignore_ascii_case(device)) && now.abs_diff(ts) < 60_000
}

fn post(link: &Link, path: &str, body: &Value) -> Sent {
    let resp = agent()
        .post(&format!("{}{path}", link.addr))
        .set("Authorization", &format!("Bearer {}", link.token))
        .set("Content-Type", "application/json")
        .send_string(&body.to_string());
    match resp {
        Ok(_) => Sent::Ok,
        Err(ureq::Error::Status(401, _)) => Sent::Unpaired,
        // The hub refused the batch itself (it shouldn't): don't retry it forever.
        Err(ureq::Error::Status(400, _)) => Sent::Ok,
        Err(ureq::Error::Status(code, _)) => Sent::Failed(format!("HTTP {code}")),
        Err(ureq::Error::Transport(t)) => Sent::Failed(format!("{:?}", t.kind())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_fresh_commands_for_this_computer_run() {
        let now = 1_767_348_000_000u64;
        let ev = |kind: &str, to: &str, ts: u64| json!({ "kind": kind, "ts": ts, "data": { "to": to } });
        assert!(command_for(&ev("cmd.music.play", "", now - 2000), "tengri", now));
        assert!(command_for(&ev("cmd.music.next", "Tengri", now), "tengri", now));
        assert!(!command_for(&ev("cmd.music.next", "living-room-tv", now), "tengri", now));
        assert!(!command_for(&ev("media.play", "", now), "tengri", now));
        assert!(!command_for(&ev("cmd.music.play", "", now - 120_000), "tengri", now));
    }

    #[test]
    fn addresses_get_the_hub_port() {
        assert_eq!(normalize_addr("192.168.1.40").unwrap(), "http://192.168.1.40:8770");
        assert_eq!(
            normalize_addr(" http://192.168.1.40:9000/ ").unwrap(),
            "http://192.168.1.40:9000"
        );
        assert!(normalize_addr("https://x").is_err());
        assert!(normalize_addr("a/b").is_err());
        assert!(normalize_addr("").is_err());
    }

    #[test]
    fn device_names_fit_the_hub() {
        assert_eq!(device_name("tengri"), "tengri");
        assert_eq!(device_name("  -Tengri's PC! "), "Tengri-s PC-");
        assert_eq!(device_name("çğ"), "PC");
        assert_eq!(device_name(&"x".repeat(60)).len(), 40);
    }

    fn hub_in(dir: &std::path::Path) -> Hub {
        let hub = Hub::start(dir.to_path_buf(), || "Huntay".into());
        // Pretend to be paired to an address where nothing listens.
        hub.save(Link {
            addr: "http://127.0.0.1:9".into(),
            token: "ab".repeat(32),
            device: "tengri".into(),
            hub_name: "A12".into(),
        })
        .unwrap();
        hub
    }

    #[test]
    fn only_real_playback_changes_become_events() {
        let dir = std::env::temp_dir().join(format!("dotbase-hub-test-{}", now_ms()));
        let hub = hub_in(&dir);
        let (tx, rx) = mpsc::channel();
        *hub.tx.lock().unwrap() = tx;
        let kinds = |rx: &Receiver<Msg>| -> Vec<String> {
            rx.try_iter()
                .filter_map(|m| {
                    if let Msg::Event(e) = m {
                        Some(e["kind"].as_str().unwrap().to_string())
                    } else {
                        None
                    }
                })
                .collect()
        };
        hub.track("music", "DNA.", "Kendrick Lamar", "DAMN.", 185.0, false); // loaded paused
        hub.track("music", "DNA.", "Kendrick Lamar", "DAMN.", 185.0, true);
        hub.track("music", "DNA.", "Kendrick Lamar", "DAMN.", 185.0, true); // position report
        hub.track("music", "DNA.", "Kendrick Lamar", "DAMN.", 185.0, false);
        hub.track("music", "HUMBLE.", "Kendrick Lamar", "DAMN.", 177.0, true);
        hub.stopped();
        hub.stopped();
        assert_eq!(kinds(&rx), ["media.play", "media.pause", "media.play", "media.stop"]);
        hub.forget().unwrap();
        hub.track("music", "DNA.", "Kendrick Lamar", "DAMN.", 185.0, true);
        assert!(kinds(&rx).is_empty(), "nothing is sent without a hub");
        let _ = std::fs::remove_dir_all(dir);
    }
}
