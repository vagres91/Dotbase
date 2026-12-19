//! Persistent app state: one JSON file in the app-data folder.

use crate::util::{err, now_ms, write_atomic, Res};
use serde_json::{json, Map, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

pub struct Store {
    file: PathBuf,
    data: Mutex<Value>,
}

fn default_settings(default_root: &Path) -> Value {
    json!({
        "rootPath": default_root.to_string_lossy(),
        "city": "Bursa",
        "lat": 40.1885,
        "lon": 29.061,
        "lpKey": "",
        "volume": 0.8,
        "theme": "dark",
        "voiceModel": "base",
        "courseStyle": {},
        "artistAliases": {},
        "trackEdits": {}
    })
}

fn merge(target: &mut Value, patch: Value) {
    if let (Some(t), Value::Object(p)) = (target.as_object_mut(), patch) {
        for (k, v) in p {
            t.insert(k, v);
        }
    }
}

impl Store {
    pub fn load(file: PathBuf, default_root: &Path) -> Self {
        let mut data = match fs::read_to_string(&file) {
            Ok(text) => serde_json::from_str::<Value>(&text)
                .ok()
                .filter(Value::is_object)
                .unwrap_or_else(|| {
                    // Keep the damaged file instead of silently overwriting it.
                    let _ = fs::copy(&file, file.with_extension(format!("corrupt-{}.json", now_ms())));
                    Value::Object(Map::new())
                }),
            Err(_) => Value::Object(Map::new()),
        };

        let mut settings = default_settings(default_root);
        merge(&mut settings, data["settings"].take());
        data["settings"] = settings;
        for (key, empty) in [
            ("playlists", json!([])),
            ("recent", json!([])),
            ("yt", json!([])),
            ("progress", json!({})),
            ("profile", json!({})),
        ] {
            if data[key].is_null() {
                data[key] = empty;
            }
        }
        Store {
            file,
            data: Mutex::new(data),
        }
    }

    /// Everything the UI needs. The password hash never leaves Rust.
    pub fn public_state(&self) -> Res<Value> {
        let data = self.data.lock().map_err(err)?;
        let mut v = data.clone();
        v["profile"] = public_profile(&data["profile"]);
        Ok(v)
    }

    pub fn root(&self) -> Res<PathBuf> {
        let data = self.data.lock().map_err(err)?;
        Ok(PathBuf::from(data["settings"]["rootPath"].as_str().unwrap_or_default()))
    }

    /// Changes the state and saves it while holding the lock.
    pub fn update<T>(&self, change: impl FnOnce(&mut Value) -> T) -> Res<T> {
        let mut data = self.data.lock().map_err(err)?;
        let out = change(&mut data);
        let text = serde_json::to_vec(&*data).map_err(err)?;
        write_atomic(&self.file, &text)?;
        Ok(out)
    }

    /// The UI sends only the keys it changed, so merge instead of replacing.
    pub fn save_settings(&self, patch: Value) -> Res<Value> {
        self.update(|v| {
            merge(&mut v["settings"], patch);
            v["settings"].clone()
        })
    }

    pub fn set_progress(&self, path: String, mut info: Value) -> Res<()> {
        self.update(|v| {
            if let Some(o) = info.as_object_mut() {
                o.insert("at".into(), json!(now_ms()));
            }
            if let Some(map) = v["progress"].as_object_mut() {
                map.insert(path, info);
            }
        })
    }

    pub fn add_recent(&self, mut item: Value) -> Res<()> {
        self.update(|v| {
            if let Some(o) = item.as_object_mut() {
                o.insert("at".into(), json!(now_ms()));
            }
            if let Some(list) = v["recent"].as_array_mut() {
                list.retain(|r| r["path"] != item["path"]);
                list.insert(0, item);
                list.truncate(30);
            }
        })
    }
}

pub fn public_profile(p: &Value) -> Value {
    json!({
        "name": p["name"].as_str().unwrap_or(""),
        "email": p["email"].as_str().unwrap_or(""),
        "avatar": p["avatar"].as_str().unwrap_or(""),
        "hasPassword": p["passwordHash"].is_string()
    })
}
