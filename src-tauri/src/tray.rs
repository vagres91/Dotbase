//! Tray icon, "close to tray" and the mini player window.

use crate::util::{err, Res};
use crate::Core;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn toggle_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) {
            let _ = w.hide();
        } else {
            show_main(app);
        }
    }
}

pub fn open_mini(app: &AppHandle) -> Res<()> {
    if let Some(w) = app.get_webview_window("mini") {
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("mini.html".into()))
        .title("DotBase mini player")
        .inner_size(400.0, 104.0)
        .min_inner_size(320.0, 104.0)
        .resizable(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .build()
        .map_err(err)?;
    let _ = app.emit_to("main", "mini-opened", ());
    Ok(())
}

pub fn close_to_tray(app: &AppHandle) -> bool {
    app.state::<Core>()
        .store
        .public_state()
        .map(|s| s["settings"]["closeToTray"].as_bool().unwrap_or(false))
        .unwrap_or(false)
}

/// Tray icon with playback controls. Errors (for example no tray support on
/// this desktop) are only logged: DotBase still works without it.
pub fn setup(app: &AppHandle) {
    if let Err(e) = build(app) {
        eprintln!("DotBase: tray icon is off: {e}");
        return;
    }
    if let Some(w) = app.get_webview_window("main") {
        let handle = app.clone();
        w.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if close_to_tray(&handle) {
                    api.prevent_close();
                    if let Some(w) = handle.get_webview_window("main") {
                        let _ = w.hide();
                    }
                } else if let Some(m) = handle.get_webview_window("mini") {
                    let _ = m.close();
                }
            }
        });
    }
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show DotBase", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Play / Pause", true, None::<&str>)?;
    let next = MenuItem::with_id(app, "next", "Next", true, None::<&str>)?;
    let prev = MenuItem::with_id(app, "prev", "Previous", true, None::<&str>)?;
    let mini = MenuItem::with_id(app, "mini", "Mini player", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit DotBase", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&show, &sep1, &toggle, &next, &prev, &mini, &sep2, &quit])?;

    let mut tray = TrayIconBuilder::with_id("dotbase")
        .tooltip("DotBase")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "mini" => {
                let _ = open_mini(app);
            }
            "quit" => crate::pdev::quit(app),
            key @ ("toggle" | "next" | "prev") => {
                let _ = app.emit_to("main", "media-key", key);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}
