//! iPhone: no live folder watching. The UI rescans when the app comes back to the front.

use crate::util::Res;
use std::path::PathBuf;
use tauri::AppHandle;

pub struct Handle;

pub fn start(_app: AppHandle, _root: PathBuf) -> Res<Handle> {
    Ok(Handle)
}
