//! iPhone: no Discord and no desktop media widget. Keeps the same API as the
//! desktop module so the commands stay the same.

use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

#[derive(Clone, Default, Deserialize, PartialEq)]
#[serde(default)]
#[allow(dead_code)]
pub struct Track {
    pub kind: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover: String,
    pub duration: f64,
    pub position: f64,
    pub playing: bool,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
#[allow(dead_code)]
pub struct Config {
    pub discord: bool,
    pub discord_app_id: String,
    pub discord_tv: bool,
    pub discord_covers: bool,
    pub system: bool,
}

pub struct NowPlaying {
    pub last: Arc<Mutex<Option<Track>>>,
    pub discord_status: Arc<Mutex<String>>,
}

impl NowPlaying {
    pub fn start(_suffix: &str, _hwnd: Option<usize>, _on_key: impl Fn(String) + Send + Sync + 'static) -> Self {
        NowPlaying { last: Arc::new(Mutex::new(None)), discord_status: Arc::new(Mutex::new("off".into())) }
    }

    pub fn update(&self, track: Option<Track>) {
        if let Ok(mut l) = self.last.lock() {
            *l = track;
        }
    }

    pub fn configure(&self, _config: Config) {}
}

pub fn status_json(np: &NowPlaying) -> Value {
    json!({ "discord": np.discord_status.lock().map(|s| s.clone()).unwrap_or_default() })
}
