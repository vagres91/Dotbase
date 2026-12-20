//! "Now playing" outside the DotBase window:
//!  - Discord Rich Presence ("Listening to …", "Watching …")
//!  - the system media controls (MPRIS on Linux, SMTC on Windows), which also
//!    make the keyboard media keys work while DotBase is in the background.
//!
//! One background thread owns both connections, so a slow or missing Discord
//! never blocks the UI. The UI sends a small JSON object whenever playback changes.

use discord_rich_presence::{
    activity::{Activity, ActivityType, Assets, StatusDisplayType, Timestamps},
    DiscordIpc, DiscordIpcClient,
};
use serde::Deserialize;
use serde_json::{json, Value};
use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig};
use std::{
    collections::HashMap,
    io::Read,
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// What is playing right now, as sent by the UI.
#[derive(Clone, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct Track {
    /// "music", "tv" or "edu"
    pub kind: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Local cover file (used for the system media widget).
    pub cover: String,
    /// Seconds.
    pub duration: f64,
    pub position: f64,
    pub playing: bool,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub discord: bool,
    pub discord_app_id: String,
    pub discord_tv: bool,
    pub discord_covers: bool,
    pub system: bool,
}

enum Msg {
    Track(Option<Track>),
    Config(Config),
}

/// Kept in Tauri state.
pub struct NowPlaying {
    tx: Mutex<Sender<Msg>>,
    /// Last track the UI reported; the phone remote (lan.rs) reads it.
    pub last: Arc<Mutex<Option<Track>>>,
    /// Discord connection status for the Settings window.
    pub discord_status: Arc<Mutex<String>>,
}

impl NowPlaying {
    /// `on_key` receives "toggle", "play", "pause", "next", "prev", "stop" or "seek:<seconds>".
    pub fn start(dbus_suffix: &str, hwnd: Option<usize>, on_key: impl Fn(String) + Send + Sync + 'static) -> Self {
        let (tx, rx) = mpsc::channel();
        let last = Arc::new(Mutex::new(None));
        let status = Arc::new(Mutex::new("off".to_string()));
        let worker = Worker {
            dbus_name: format!("dotbase{dbus_suffix}"),
            hwnd,
            on_key: Some(Arc::new(on_key)),
            status: Arc::clone(&status),
            ..Default::default()
        };
        thread::Builder::new()
            .name("dotbase-nowplaying".into())
            .spawn(move || worker.run(rx))
            .ok();
        NowPlaying {
            tx: Mutex::new(tx),
            last,
            discord_status: status,
        }
    }

    pub fn update(&self, track: Option<Track>) {
        if let Ok(mut l) = self.last.lock() {
            *l = track.clone();
        }
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(Msg::Track(track));
        }
    }

    pub fn configure(&self, config: Config) {
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(Msg::Config(config));
        }
    }
}

type KeyFn = Arc<dyn Fn(String) + Send + Sync>;

#[derive(Default)]
struct Worker {
    dbus_name: String,
    hwnd: Option<usize>,
    on_key: Option<KeyFn>,
    status: Arc<Mutex<String>>,
    config: Config,
    track: Option<Track>,
    /// When the current track was reported as playing (for Discord's progress bar).
    playing_since: Option<(Instant, f64)>,
    paused_at: Option<Instant>,
    discord: Option<DiscordIpcClient>,
    discord_id: String,
    discord_retry: Option<Instant>,
    discord_shown: bool,
    controls: Option<MediaControls>,
    covers: HashMap<String, Option<String>>,
}

// `on_key` is wrapped in Option only so that Worker can derive Default.
impl Worker {
    fn run(mut self, rx: Receiver<Msg>) {
        loop {
            match rx.recv_timeout(Duration::from_secs(10)) {
                Ok(Msg::Track(t)) => {
                    let changed = t.as_ref().map(|x| (&x.title, &x.artist, x.playing))
                        != self.track.as_ref().map(|x| (&x.title, &x.artist, x.playing));
                    // Where the song should be by now; a big difference means the user seeked.
                    let expected = self.playing_since.map(|(at, pos)| pos + at.elapsed().as_secs_f64());
                    let seeked = match (&t, expected) {
                        (Some(x), Some(e)) => x.playing && (x.position - e).abs() > 3.0,
                        _ => false,
                    };
                    self.playing_since = t.as_ref().filter(|x| x.playing).map(|x| (Instant::now(), x.position));
                    self.paused_at = match &t {
                        Some(x) if !x.playing => self.paused_at.or(Some(Instant::now())),
                        _ => None,
                    };
                    self.track = t;
                    self.push_system();
                    // Seeking only moves the progress bar; Discord has a rate limit (5 updates / 20 s).
                    if changed || seeked || self.discord_shown != self.wants_discord() {
                        self.push_discord();
                    }
                }
                Ok(Msg::Config(c)) => {
                    let id_changed = c.discord_app_id.trim() != self.discord_id;
                    let system_changed = c.system != self.config.system;
                    self.config = c;
                    if id_changed || !self.config.discord {
                        self.discord_close();
                    }
                    if system_changed {
                        self.controls = None;
                    }
                    self.push_system();
                    self.push_discord();
                }
                Err(RecvTimeoutError::Timeout) => {
                    // Reconnect to Discord if it was started later, and hide the
                    // status after a long pause (like Spotify does).
                    if self.discord.is_none() && self.wants_discord() {
                        self.push_discord();
                    }
                    if self.discord_shown && !self.wants_discord() {
                        self.push_discord();
                    }
                }
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        self.discord_close();
    }

    fn set_status(&self, s: &str) {
        if let Ok(mut st) = self.status.lock() {
            *st = s.to_string();
        }
    }

    // ---------- System media controls ----------

    fn ensure_controls(&mut self) -> Option<&mut MediaControls> {
        if !self.config.system {
            return None;
        }
        if self.controls.is_none() {
            #[cfg(target_os = "windows")]
            if self.hwnd.is_none() {
                return None;
            }
            let config = PlatformConfig {
                display_name: "DotBase",
                dbus_name: &self.dbus_name,
                hwnd: self.hwnd.map(|h| h as *mut std::ffi::c_void),
            };
            let mut controls = MediaControls::new(config).ok()?;
            let on_key = self.on_key.clone()?;
            let attached = controls.attach(move |event| {
                let key = match event {
                    MediaControlEvent::Play => "play".to_string(),
                    MediaControlEvent::Pause => "pause".to_string(),
                    MediaControlEvent::Toggle => "toggle".to_string(),
                    MediaControlEvent::Next => "next".to_string(),
                    MediaControlEvent::Previous => "prev".to_string(),
                    MediaControlEvent::Stop => "stop".to_string(),
                    MediaControlEvent::SetPosition(MediaPosition(d)) => format!("seek:{}", d.as_secs_f64()),
                    MediaControlEvent::Raise => "raise".to_string(),
                    _ => return,
                };
                on_key(key);
            });
            if attached.is_err() {
                return None;
            }
            self.controls = Some(controls);
        }
        self.controls.as_mut()
    }

    fn push_system(&mut self) {
        let track = self.track.clone();
        let Some(controls) = self.ensure_controls() else { return };
        let Some(t) = track else {
            let _ = controls.set_playback(MediaPlayback::Stopped);
            return;
        };
        let cover = (!t.cover.is_empty()).then(|| file_url(&t.cover));
        let _ = controls.set_metadata(MediaMetadata {
            title: Some(&t.title),
            artist: (!t.artist.is_empty()).then_some(t.artist.as_str()),
            album: (!t.album.is_empty()).then_some(t.album.as_str()),
            cover_url: cover.as_deref(),
            duration: (t.duration > 0.0).then(|| Duration::from_secs_f64(t.duration)),
        });
        let progress = Some(MediaPosition(Duration::from_secs_f64(t.position.max(0.0))));
        let _ = controls.set_playback(if t.playing {
            MediaPlayback::Playing { progress }
        } else {
            MediaPlayback::Paused { progress }
        });
    }

    // ---------- Discord ----------

    fn wants_discord(&self) -> bool {
        let Some(t) = &self.track else { return false };
        if !self.config.discord || self.config.discord_app_id.trim().is_empty() {
            return false;
        }
        if t.kind == "tv" && !self.config.discord_tv {
            return false;
        }
        // Paused for more than a minute: hide the status.
        !matches!(self.paused_at, Some(p) if p.elapsed() > Duration::from_secs(60))
    }

    fn discord_close(&mut self) {
        if let Some(mut c) = self.discord.take() {
            let _ = c.clear_activity();
            let _ = c.close();
        }
        self.discord_shown = false;
        self.set_status(if self.config.discord { "waiting" } else { "off" });
    }

    fn discord_connect(&mut self) -> bool {
        if self.discord.is_some() {
            return true;
        }
        if let Some(t) = self.discord_retry {
            if t.elapsed() < Duration::from_secs(15) {
                return false;
            }
        }
        let id = self.config.discord_app_id.trim().to_string();
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
            self.set_status("bad-id");
            return false;
        }
        let mut client = DiscordIpcClient::new(&id);
        match client.connect() {
            Ok(()) => {
                self.discord = Some(client);
                self.discord_id = id;
                self.discord_retry = None;
                self.set_status("connected");
                true
            }
            Err(_) => {
                self.discord_retry = Some(Instant::now());
                self.set_status("no-discord");
                false
            }
        }
    }

    fn push_discord(&mut self) {
        if !self.wants_discord() {
            if self.discord_shown {
                if let Some(c) = self.discord.as_mut() {
                    let _ = c.clear_activity();
                }
                self.discord_shown = false;
            }
            return;
        }
        if !self.discord_connect() {
            return;
        }
        let Some(t) = self.track.clone() else { return };
        let art = if t.kind == "music" && self.config.discord_covers {
            self.artwork(&t.artist, &t.album, &t.title)
        } else {
            None
        };
        let (kind, details, state) = match t.kind.as_str() {
            "tv" => (ActivityType::Watching, t.title.clone(), t.album.clone()),
            "edu" => (
                ActivityType::Playing,
                t.title.clone(),
                if t.album.is_empty() { "Studying".to_string() } else { format!("Studying {}", t.album) },
            ),
            _ => (
                ActivityType::Listening,
                t.title.clone(),
                if t.artist.is_empty() { "Unknown artist".to_string() } else { t.artist.clone() },
            ),
        };
        let large_text = if t.album.is_empty() { "DotBase".to_string() } else { t.album.clone() };
        let large = art.clone().unwrap_or_else(|| "dotbase".to_string());
        let mut assets = Assets::new().large_image(large.as_str()).large_text(clip(&large_text));
        // With album art, the DotBase logo becomes the small badge.
        if art.is_some() {
            assets = assets.small_image("dotbase").small_text("DotBase");
        }
        let mut activity = Activity::new()
            .activity_type(kind)
            .status_display_type(StatusDisplayType::Details)
            .details(clip(&details))
            .state(clip(&state))
            .assets(assets);
        if let (true, Some((since, pos))) = (t.playing, self.playing_since) {
            let now = unix_ms() - since.elapsed().as_millis() as i64;
            let start = now - (pos * 1000.0) as i64;
            let mut ts = Timestamps::new().start(start);
            if t.duration > 0.0 {
                ts = ts.end(start + (t.duration * 1000.0) as i64);
            }
            activity = activity.timestamps(ts);
        }
        let ok = self.discord.as_mut().map_or(false, |c| c.set_activity(activity).is_ok());
        if ok {
            self.discord_shown = true;
        } else {
            // Discord was closed: try again later.
            self.discord = None;
            self.discord_shown = false;
            self.discord_retry = Some(Instant::now());
            self.set_status("no-discord");
        }
    }

    /// Album art for Discord must be a public https image. The iTunes Search API
    /// needs no key; results (and misses) are remembered for this session.
    fn artwork(&mut self, artist: &str, album: &str, title: &str) -> Option<String> {
        if artist.is_empty() {
            return None;
        }
        let term = if album.is_empty() { format!("{artist} {title}") } else { format!("{artist} {album}") };
        if let Some(hit) = self.covers.get(&term) {
            return hit.clone();
        }
        let entity = if album.is_empty() { "song" } else { "album" };
        let url = format!(
            "https://itunes.apple.com/search?media=music&limit=1&entity={entity}&term={}",
            encode(&term)
        );
        let found = ureq::get(&url)
            .set("User-Agent", "DotBase")
            .timeout(Duration::from_secs(6))
            .call()
            .ok()
            .and_then(|r| {
                let mut text = String::new();
                r.into_reader().take(512 * 1024).read_to_string(&mut text).ok()?;
                serde_json::from_str::<Value>(&text).ok()
            })
            .and_then(|v| v["results"][0]["artworkUrl100"].as_str().map(|s| s.replace("100x100", "512x512")))
            .filter(|u| u.starts_with("https://"));
        self.covers.insert(term, found.clone());
        found
    }
}

fn unix_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Discord rejects fields shorter than 2 or longer than 128 characters.
fn clip(s: &str) -> String {
    let mut out: String = s.chars().take(120).collect();
    while out.chars().count() < 2 {
        out.push(' ');
    }
    out
}

fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => (b as char).to_string(),
            b' ' => "+".to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn file_url(path: &str) -> String {
    let p = path.replace('\\', "/");
    let encoded: String = p
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'/' | b':' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect();
    if encoded.starts_with('/') {
        format!("file://{encoded}")
    } else {
        format!("file:///{encoded}")
    }
}

/// For the Settings window.
pub fn status_json(np: &NowPlaying) -> Value {
    json!({ "discord": np.discord_status.lock().map(|s| s.clone()).unwrap_or_default() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helpers() {
        assert_eq!(clip("a"), "a ");
        assert_eq!(clip(&"x".repeat(300)).len(), 120);
        assert_eq!(encode("Joji Ballads 1"), "Joji+Ballads+1");
        assert_eq!(file_url("/home/a b/c.jpg"), "file:///home/a%20b/c.jpg");
        assert_eq!(file_url("C:\\Music\\c.jpg"), "file:///C:/Music/c.jpg");
    }
}
