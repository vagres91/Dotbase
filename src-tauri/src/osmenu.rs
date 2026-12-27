//! DotBase's menus in the desktop's top bar (KDE's global menu, also used by Dotos).
//! The page builds the menus (osmenu.js); this file publishes them on D-Bus as
//! `com.canonical.dbusmenu` and tells the desktop which window they belong to.
//! Desktops without a global menu simply never ask for them.

use crate::util::{err, Res};
use gtk::prelude::*;
use serde::Deserialize;
use std::{
    cell::RefCell,
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Emitter, Manager, State};
use zbus::{
    interface,
    object_server::SignalEmitter,
    zvariant::{OwnedValue, StructureBuilder, Value},
};

const PATH: &str = "/MenuBar";
const NAME: &str = "com.canonical.dbusmenu";

/// One menu entry as osmenu.js sends it.
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Item {
    /// Sent back to the page when the entry is clicked; unique in the whole menu.
    id: String,
    label: String,
    separator: bool,
    disabled: bool,
    /// Radio or check mark: `Some(true)` is ticked.
    checked: Option<bool>,
    radio: bool,
    /// For example `["Control", "K"]`.
    shortcut: Vec<String>,
    items: Vec<Item>,
}

struct Node {
    key: String,
    props: Vec<(&'static str, OwnedValue)>,
    children: Vec<i32>,
}

/// The current menu. An entry keeps its number for as long as DotBase runs, so a click
/// on a menu that just changed can never start a different entry.
#[derive(Default)]
struct Tree {
    revision: u32,
    ids: HashMap<String, i32>,
    nodes: HashMap<i32, Node>,
}

fn value<'a>(v: impl Into<Value<'a>>) -> OwnedValue {
    // Only fails for file descriptors, which menus never hold.
    v.into().try_into().expect("menu value")
}

impl Tree {
    fn replace(&mut self, items: Vec<Item>) {
        self.revision = self.revision.wrapping_add(1);
        self.nodes.clear();
        let children = items.into_iter().map(|i| self.add(i)).collect();
        self.nodes.insert(0, Node { key: String::new(), props: vec![("children-display", value("submenu"))], children });
    }

    fn add(&mut self, item: Item) -> i32 {
        let next = self.ids.len() as i32 + 1;
        let id = *self.ids.entry(item.id.clone()).or_insert(next);
        let mut props = Vec::new();
        if item.separator {
            props.push(("type", value("separator")));
        } else {
            // A single "_" would underline the next letter.
            props.push(("label", value(item.label.replace('_', "__"))));
            props.push(("enabled", value(!item.disabled)));
        }
        if let Some(on) = item.checked {
            props.push(("toggle-type", value(if item.radio { "radio" } else { "checkmark" })));
            props.push(("toggle-state", value(i32::from(on))));
        }
        if !item.shortcut.is_empty() {
            props.push(("shortcut", value(vec![item.shortcut])));
        }
        if !item.items.is_empty() {
            props.push(("children-display", value("submenu")));
        }
        let children = item.items.into_iter().map(|i| self.add(i)).collect();
        self.nodes.insert(id, Node { key: item.id, props, children });
        id
    }

    fn props(&self, id: i32, names: &[String]) -> HashMap<String, OwnedValue> {
        let Some(node) = self.nodes.get(&id) else { return HashMap::new() };
        node.props
            .iter()
            .filter(|(k, _)| names.is_empty() || names.iter().any(|n| n == k))
            .map(|(k, v)| (k.to_string(), v.clone()))
            .collect()
    }

    /// The names in the bar itself.
    fn top_names(&self) -> Vec<(i32, Props)> {
        let label = ["label".to_string()];
        self.nodes.get(&0).map(|bar| bar.children.iter().map(|id| (*id, self.props(*id, &label))).collect()).unwrap_or_default()
    }

    /// `depth` levels of entries below `id`; -1 is everything.
    fn layout(&self, id: i32, depth: i32, names: &[String]) -> Layout {
        let children = match self.nodes.get(&id) {
            Some(node) if depth != 0 => node
                .children
                .iter()
                .map(|c| {
                    let (id, props, children) = self.layout(*c, depth - 1, names);
                    let children: Vec<Value> = children.into_iter().map(Value::from).collect();
                    let entry = StructureBuilder::new().add_field(id).add_field(props).add_field(children).build();
                    value(entry.expect("menu entry"))
                })
                .collect(),
            _ => Vec::new(),
        };
        (id, self.props(id, names), children)
    }
}

type Props = HashMap<String, OwnedValue>;
type Layout = (i32, Props, Vec<OwnedValue>);

struct DbusMenu {
    app: AppHandle,
    tree: Arc<Mutex<Tree>>,
}

impl DbusMenu {
    fn tree(&self) -> std::sync::MutexGuard<'_, Tree> {
        self.tree.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn clicked(&self, id: i32, event: &str) -> bool {
        let Some(key) = self.tree().nodes.get(&id).map(|n| n.key.clone()) else { return false };
        if event == "clicked" {
            if key == "quit" {
                self.app.exit(0);
            } else {
                let _ = self.app.emit_to("main", "menu-action", key);
            }
        }
        true
    }
}

#[interface(name = "com.canonical.dbusmenu")]
impl DbusMenu {
    fn get_layout(&self, parent_id: i32, recursion_depth: i32, property_names: Vec<String>) -> zbus::fdo::Result<(u32, Layout)> {
        let tree = self.tree();
        if !tree.nodes.contains_key(&parent_id) {
            return Err(zbus::fdo::Error::InvalidArgs("No such menu".into()));
        }
        Ok((tree.revision, tree.layout(parent_id, recursion_depth, &property_names)))
    }

    fn get_group_properties(&self, ids: Vec<i32>, property_names: Vec<String>) -> Vec<(i32, Props)> {
        let tree = self.tree();
        let ids = if ids.is_empty() { tree.nodes.keys().copied().collect() } else { ids };
        ids.into_iter().filter(|id| tree.nodes.contains_key(id)).map(|id| (id, tree.props(id, &property_names))).collect()
    }

    fn get_property(&self, id: i32, name: String) -> zbus::fdo::Result<OwnedValue> {
        self.tree().props(id, &[]).remove(&name).ok_or_else(|| zbus::fdo::Error::InvalidArgs("No such property".into()))
    }

    fn event(&self, id: i32, event_id: String, _data: Value<'_>, _timestamp: u32) {
        self.clicked(id, &event_id);
    }

    fn event_group(&self, events: Vec<(i32, String, Value<'_>, u32)>) -> Vec<i32> {
        events.into_iter().filter(|(id, event, ..)| !self.clicked(*id, event)).map(|(id, ..)| id).collect()
    }

    /// `true`: read this menu again before showing it, so its ticks are always right.
    fn about_to_show(&self, _id: i32) -> bool {
        true
    }

    fn about_to_show_group(&self, ids: Vec<i32>) -> (Vec<i32>, Vec<i32>) {
        let tree = self.tree();
        ids.into_iter().partition(|id| tree.nodes.contains_key(id))
    }

    #[zbus(property)]
    fn version(&self) -> u32 {
        3
    }

    #[zbus(property)]
    fn text_direction(&self) -> &str {
        "ltr"
    }

    #[zbus(property)]
    fn status(&self) -> &str {
        "normal"
    }

    #[zbus(property)]
    fn icon_theme_path(&self) -> Vec<String> {
        Vec::new()
    }

    #[zbus(signal)]
    async fn items_properties_updated(emitter: &SignalEmitter<'_>, updated: Vec<(i32, Props)>, removed: Vec<(i32, Vec<String>)>) -> zbus::Result<()>;

    #[zbus(signal)]
    async fn layout_updated(emitter: &SignalEmitter<'_>, revision: u32, parent: i32) -> zbus::Result<()>;

    #[zbus(signal)]
    async fn item_activation_requested(emitter: &SignalEmitter<'_>, id: i32, timestamp: u32) -> zbus::Result<()>;
}

/// Set up when the page sends its first menu.
#[derive(Default)]
pub struct OsMenu {
    tree: Arc<Mutex<Tree>>,
    bus: Mutex<Option<zbus::blocking::Connection>>,
}

/// The page's menus, sent again whenever they change.
#[tauri::command]
pub async fn os_menu(app: AppHandle, state: State<'_, OsMenu>, items: Vec<Item>) -> Res<()> {
    let (revision, names) = {
        let mut tree = state.tree.lock().map_err(err)?;
        tree.replace(items);
        (tree.revision, tree.top_names())
    };
    let mut bus = state.bus.lock().map_err(err)?;
    if let Some(bus) = bus.as_ref() {
        // KDE skips one LayoutUpdated after it reads a menu by itself, which left the bar
        // on the previous section's name. It never skips this one.
        let nothing: Vec<(i32, Vec<String>)> = Vec::new();
        bus.emit_signal(None::<&str>, PATH, NAME, "ItemsPropertiesUpdated", &(names, nothing)).map_err(err)?;
        return bus.emit_signal(None::<&str>, PATH, NAME, "LayoutUpdated", &(revision, 0)).map_err(err);
    }
    let menu = DbusMenu { app: app.clone(), tree: Arc::clone(&state.tree) };
    let connection = zbus::blocking::connection::Builder::session()
        .and_then(|b| b.serve_at(PATH, menu))
        .and_then(|b| b.build())
        .map_err(err)?;
    let service = connection.unique_name().map(|n| n.to_string()).ok_or("No D-Bus name")?;
    *bus = Some(connection);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window("main").and_then(|w| w.gtk_window().ok()) {
            follow_window(&window, service);
        }
    })
    .map_err(err)
}

/// Ties the menu to the window now and each time it is shown again: on Wayland, hiding
/// a window (close to tray) throws its surface away together with the menu address.
fn follow_window(window: &gtk::ApplicationWindow, service: String) {
    if window.is_mapped() {
        announce(window, &service);
    }
    window.connect_map(move |w| announce(w, &service));
    window.connect_unmap(|_| wayland::forget());
}

fn announce(window: &gtk::ApplicationWindow, service: &str) {
    let Some(window) = window.window() else { return };
    if window.type_().name() == "GdkWaylandWindow" {
        if let Err(e) = wayland::set_address(&window, service) {
            eprintln!("DotBase: no menus in the top bar: {e}");
        }
    } else {
        for (name, text) in [("_KDE_NET_WM_APPMENU_SERVICE_NAME", service), ("_KDE_NET_WM_APPMENU_OBJECT_PATH", PATH)] {
            gtk::gdk::property_change(
                &window,
                &gtk::gdk::Atom::intern(name),
                &gtk::gdk::Atom::intern("STRING"),
                8,
                gtk::gdk::PropMode::Replace,
                gtk::gdk::ChangeData::UChars(text.as_bytes()),
            );
        }
    }
}

/// KWin's `org_kde_kwin_appmenu` protocol, spoken over GTK's own Wayland connection.
mod wayland {
    use super::*;
    use gtk::glib::translate::ToGlibPtr;
    use wayland_client::{
        backend::{Backend, ObjectId},
        delegate_noop,
        globals::{registry_queue_init, GlobalListContents},
        protocol::{wl_registry, wl_surface::WlSurface},
        Connection, Dispatch, EventQueue, Proxy, QueueHandle,
    };
    use wayland_protocols_plasma::appmenu::client::{org_kde_kwin_appmenu::OrgKdeKwinAppmenu, org_kde_kwin_appmenu_manager::OrgKdeKwinAppmenuManager};

    struct Events;
    impl Dispatch<wl_registry::WlRegistry, GlobalListContents> for Events {
        fn event(_: &mut Self, _: &wl_registry::WlRegistry, _: wl_registry::Event, _: &GlobalListContents, _: &Connection, _: &QueueHandle<Self>) {}
    }
    delegate_noop!(Events: OrgKdeKwinAppmenuManager);
    delegate_noop!(Events: OrgKdeKwinAppmenu);

    struct Link {
        connection: Connection,
        queue: EventQueue<Events>,
        manager: OrgKdeKwinAppmenuManager,
        menu: Option<OrgKdeKwinAppmenu>,
    }

    thread_local! {
        static LINK: RefCell<Option<Link>> = const { RefCell::new(None) };
    }

    fn connect(window: &gtk::gdk::Window) -> Res<Link> {
        let display = window.display();
        // SAFETY: the caller checked that this is a Wayland window, so its display is a
        // GdkWaylandDisplay; its wl_display lives until the app ends.
        let backend = unsafe {
            let raw: *mut gtk::gdk::ffi::GdkDisplay = display.to_glib_none().0;
            Backend::from_foreign_display(gdk_wayland_sys::gdk_wayland_display_get_wl_display(raw.cast()).cast())
        };
        let connection = Connection::from_backend(backend);
        let (globals, queue) = registry_queue_init::<Events>(&connection).map_err(err)?;
        // Not there: this desktop has no global menu.
        let manager = globals.bind(&queue.handle(), 1..=1, ()).map_err(err)?;
        Ok(Link { connection, queue, manager, menu: None })
    }

    pub fn set_address(window: &gtk::gdk::Window, service: &str) -> Res<()> {
        LINK.with_borrow_mut(|slot| {
            if slot.is_none() {
                *slot = Some(connect(window)?);
            }
            let link = slot.as_mut().ok_or("No Wayland connection")?;
            // SAFETY: a mapped Wayland window has a wl_surface, and it stays valid during this call.
            let surface = unsafe {
                let raw: *mut gtk::gdk::ffi::GdkWindow = window.to_glib_none().0;
                let surface = gdk_wayland_sys::gdk_wayland_window_get_wl_surface(raw.cast());
                if surface.is_null() {
                    return Err("The window has no surface yet".into());
                }
                ObjectId::from_ptr(WlSurface::interface(), surface.cast()).map_err(err)?
            };
            let surface = WlSurface::from_id(&link.connection, surface).map_err(err)?;
            if let Some(old) = link.menu.take() {
                old.release();
            }
            let menu = link.manager.create(&surface, &link.queue.handle(), ());
            menu.set_address(service.into(), PATH.into());
            link.menu = Some(menu);
            link.connection.flush().map_err(err)
        })
    }

    pub fn forget() {
        LINK.with_borrow_mut(|slot| {
            if let Some(menu) = slot.as_mut().and_then(|l| l.menu.take()) {
                menu.release();
            }
        });
    }
}
