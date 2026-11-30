//! The macOS menu bar. The web UI owns the shortcut registry, so it sends the
//! menus (labels and accelerators) and this builds them around the system's
//! own app, Edit and Window items. A click on one of its items goes back
//! through a channel, and the UI runs the command as its key would. Elsewhere
//! (no menu bar) the commands do nothing.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::Deserialize;
use tauri::ipc::Channel;
use tauri::menu::MenuItem;

/// Menu ids of the UI's commands carry this prefix; the system's items have their own.
const COMMAND: &str = "zwiim:";

/// One command in a menu, as the UI's registry names it.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct ItemSpec {
    pub id: String,
    pub label: String,
    /// Tauri's words: `CmdOrCtrl+Shift+E`. None for a bare key (Esc): AppKit would take it
    /// from the page before the web view saw it.
    pub accelerator: Option<String>,
}

/// One menu: its title and its items, `None` for a separator.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct SubmenuSpec {
    pub title: String,
    pub items: Vec<Option<ItemSpec>>,
}

/// The whole bar: the app menu's own commands, then the menus after Edit.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct MenuSpec {
    pub app: Vec<ItemSpec>,
    pub menus: Vec<SubmenuSpec>,
}

/// Where clicks go, and the items by command, for turning them on and off.
#[derive(Default)]
pub struct AppMenu {
    clicks: Mutex<Option<Channel<String>>>,
    items: Mutex<HashMap<String, MenuItem<tauri::Wry>>>,
}

/// The UI command a menu id names; None for the system's own items.
fn command_of(menu_id: &str) -> Option<&str> {
    menu_id.strip_prefix(COMMAND).filter(|id| !id.is_empty())
}

/// Hands a click on one of the UI's items to the UI.
pub fn on_menu_event(app: &tauri::AppHandle, event: tauri::menu::MenuEvent) {
    use tauri::Manager as _;
    let Some(command) = command_of(event.id().as_ref()) else {
        return;
    };
    let state = app.state::<AppMenu>();
    let clicks = state.clicks.lock().unwrap();
    if let Some(channel) = clicks.as_ref() {
        let _ = channel.send(command.to_string());
    }
}

/// Builds the menu bar from `spec` and sends clicks to `on_click`. Items start
/// off; `app_menu_enable` turns on what the UI can run.
#[tauri::command]
pub fn app_menu_set(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppMenu>,
    spec: MenuSpec,
    on_click: Channel<String>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let (menu, items) = build(&app, &spec).map_err(|e| e.to_string())?;
        app.set_menu(menu).map_err(|e| e.to_string())?;
        *state.items.lock().unwrap() = items;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (&app, &spec);
    *state.clicks.lock().unwrap() = Some(on_click);
    Ok(())
}

/// Turns the UI's items on or off by command id.
#[tauri::command]
pub fn app_menu_enable(
    state: tauri::State<'_, AppMenu>,
    enabled: HashMap<String, bool>,
) -> Result<(), String> {
    let items = state.items.lock().unwrap();
    for (id, on) in enabled {
        if let Some(item) = items.get(&id) {
            item.set_enabled(on).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
type Items = HashMap<String, MenuItem<tauri::Wry>>;

#[cfg(target_os = "macos")]
fn build(
    app: &tauri::AppHandle,
    spec: &MenuSpec,
) -> tauri::Result<(tauri::menu::Menu<tauri::Wry>, Items)> {
    use tauri::menu::{MenuBuilder, SubmenuBuilder};

    let mut items = Items::new();
    let mut item = |spec: &ItemSpec| -> tauri::Result<MenuItem<tauri::Wry>> {
        let built = MenuItem::with_id(
            app,
            format!("{COMMAND}{}", spec.id),
            &spec.label,
            false,
            spec.accelerator.as_deref(),
        )?;
        items.insert(spec.id.clone(), built.clone());
        Ok(built)
    };

    let name = app.package_info().name.clone();
    let mut zwiim = SubmenuBuilder::new(app, &name).about(None).separator();
    for spec in &spec.app {
        zwiim = zwiim.item(&item(spec)?);
    }
    let zwiim = zwiim
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;
    // The system's Edit menu: copy, paste and undo in every text field go through it.
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let mut bar = MenuBuilder::new(app).item(&zwiim).item(&edit);
    for menu in &spec.menus {
        let mut sub = SubmenuBuilder::new(app, &menu.title);
        for entry in &menu.items {
            sub = match entry {
                Some(spec) => sub.item(&item(spec)?),
                None => sub.separator(),
            };
        }
        match menu.title.as_str() {
            "View" => sub = sub.separator().fullscreen(),
            // No Close Window: ⌘W closes a tab here.
            "Window" => sub = sub.minimize().maximize().separator().bring_all_to_front(),
            _ => {}
        }
        let sub = sub.build()?;
        match menu.title.as_str() {
            "Window" => sub.set_as_windows_menu_for_nsapp()?,
            "Help" => sub.set_as_help_menu_for_nsapp()?,
            _ => {}
        }
        bar = bar.item(&sub);
    }
    Ok((bar.build()?, items))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hands_on_only_the_uis_own_items() {
        assert_eq!(command_of("zwiim:show-files"), Some("show-files"));
        assert_eq!(command_of("zwiim:"), None);
        assert_eq!(command_of("copy"), None);
        assert_eq!(command_of("show-files"), None);
    }

    #[test]
    fn reads_the_uis_menu_spec() {
        let spec: MenuSpec = serde_json::from_str(
            r#"{"app":[{"id":"settings","label":"Open settings","accelerator":"CmdOrCtrl+,"}],
                "menus":[{"title":"Agent","items":[{"id":"stop-agent","label":"Stop the agent","accelerator":null},null]}]}"#,
        )
        .unwrap();
        assert_eq!(spec.app[0].accelerator.as_deref(), Some("CmdOrCtrl+,"));
        assert_eq!(spec.menus[0].title, "Agent");
        assert_eq!(spec.menus[0].items[0].as_ref().unwrap().accelerator, None);
        assert_eq!(spec.menus[0].items[1], None);
    }
}
