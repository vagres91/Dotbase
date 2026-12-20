//! Live folder watching. Events are grouped until the folder is quiet, so a file
//! that is still being copied does not trigger many rescans.

use crate::library;
use crate::util::{err, Res};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};

pub type Handle = RecommendedWatcher;
use serde_json::json;
use std::{path::PathBuf, sync::mpsc, thread, time::Duration};
use tauri::{AppHandle, Emitter};

/// Dropping the returned watcher closes the channel and ends the thread.
pub fn start(app: AppHandle, root: PathBuf) -> Res<RecommendedWatcher> {
    let (tx, rx) = mpsc::channel::<PathBuf>();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        if let Ok(event) = result {
            // Reading files (our own scans) must not count as a change.
            if matches!(event.kind, EventKind::Access(_)) {
                return;
            }
            for path in event.paths {
                let _ = tx.send(path);
            }
        }
    })
    .map_err(err)?;
    watcher.watch(&root, RecursiveMode::Recursive).map_err(err)?;

    thread::spawn(move || {
        let mut known: Vec<_> = library::CATEGORIES
            .iter()
            .map(|c| library::snapshot(&root, c))
            .collect();
        while let Ok(first) = rx.recv() {
            let mut changed = vec![first];
            loop {
                match rx.recv_timeout(Duration::from_millis(1500)) {
                    Ok(path) => changed.push(path),
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            }
            for (i, cat) in library::CATEGORIES.iter().enumerate() {
                let Some(folder) = library::folder_name(cat) else {
                    continue;
                };
                let base = root.join(folder);
                if !changed.iter().any(|p| p.starts_with(&base)) {
                    continue;
                }
                let current = library::snapshot(&root, cat);
                if current == known[i] {
                    continue;
                }
                let added: Vec<String> = current
                    .keys()
                    .filter(|p| !known[i].contains_key(*p))
                    .filter_map(|p| p.file_name())
                    .map(|n| n.to_string_lossy().into_owned())
                    .collect();
                known[i] = current;
                let _ = app.emit("library-changed", json!({ "category": cat, "added": added }));
            }
        }
    });
    Ok(watcher)
}
