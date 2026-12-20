//! iPhone: there is no tray and no second window, so these do nothing.

use crate::util::Res;
use tauri::AppHandle;

pub fn show_main(_app: &AppHandle) {}

pub fn open_mini(_app: &AppHandle) -> Res<()> {
    Err("The mini player is only on the computer".into())
}

pub fn setup(_app: &AppHandle) {}
