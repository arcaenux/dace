//! Side browser panel: ChatGPT, Gemini or any site next to notes and papers.
//!
//! These sites refuse to load in an <iframe>, so the panel is a real child
//! webview placed over a slot the frontend reserves. It loads remote pages
//! only: remote origins get no access to Dace's commands (Tauri grants IPC to
//! the app's own origin, not to external URLs), and it shares the app's
//! browser profile, so sign-ins persist between sessions.
//!
//! Every command is async: creating or moving a child webview happens on the
//! main thread, and a synchronous command would block that thread.

use serde::Deserialize;
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

const LABEL: &str = "assistant";

/// Event sent to the main window when Ctrl+Shift+A is pressed inside the side
/// browser, whose key presses never reach Dace's own page.
pub const SHORTCUT_EVENT: &str = "side-browser://toggle";

/// Reserved address (`.invalid` never resolves) the side browser asks to open
/// to signal the shortcut. It goes through the pop-up handler, never loads, and
/// unlike a navigation it can't trigger a site's "Leave site?" prompt.
const SHORTCUT_HOST: &str = "dace-side-browser.invalid";

/// Runs in the side browser before the site's own scripts. Captures only
/// Ctrl/Cmd+Shift+A, by physical key so every keyboard layout works.
const SHORTCUT_SCRIPT: &str = r#"(() => {
  const open = window.open.bind(window);
  window.addEventListener("keydown", (event) => {
    const isA = event.code === "KeyA" || event.key === "a" || event.key === "A";
    if (!isA || !(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    open("https://dace-side-browser.invalid/toggle", "_blank");
  }, true);
})();"#;

fn is_shortcut_signal(url: &Url) -> bool {
    url.host_str() == Some(SHORTCUT_HOST)
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct PanelBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

fn parse_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "That doesn't look like a web address.".to_string())?;
    match url.scheme() {
        "https" | "http" => Ok(url),
        _ => Err("Only web pages (https://…) can open in the side panel.".to_string()),
    }
}

#[cfg(not(target_os = "linux"))]
fn apply_bounds(webview: &tauri::Webview, bounds: PanelBounds) -> Result<(), String> {
    webview
        .set_position(LogicalPosition::new(bounds.x.max(0.0), bounds.y.max(0.0)))
        .map_err(|e| e.to_string())?;
    webview
        .set_size(LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)))
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
fn apply_bounds(webview: &tauri::Webview, bounds: PanelBounds) -> Result<(), String> {
    linux::place(webview, bounds)
}

/// On Linux, Tauri packs child webviews into the window's vertical GTK box,
/// one below the other, and ignores their position and size: the side browser
/// pushed the app into a strip at the top. Here the side browser is moved into
/// an overlay on top of the app's own webview and placed over its slot.
#[cfg(target_os = "linux")]
mod linux {
    use super::PanelBounds;
    use gtk::prelude::*;

    pub fn place(webview: &tauri::Webview, bounds: PanelBounds) -> Result<(), String> {
        webview
            .with_webview(move |platform| {
                let side: gtk::Widget = platform.inner().upcast();
                ensure_overlay(&side);
                // GTK margins and sizes are logical pixels, like the bounds.
                side.set_halign(gtk::Align::Start);
                side.set_valign(gtk::Align::Start);
                side.set_margin_start(bounds.x.max(0.0).round() as i32);
                side.set_margin_top(bounds.y.max(0.0).round() as i32);
                side.set_size_request(
                    bounds.width.max(1.0).round() as i32,
                    bounds.height.max(1.0).round() as i32,
                );
                side.queue_resize();
            })
            .map_err(|e| e.to_string())
    }

    /// Done once, when the side browser is still a sibling in the window's box.
    fn ensure_overlay(side: &gtk::Widget) {
        let Some(parent) = side.parent() else { return };
        if parent.is::<gtk::Overlay>() {
            return;
        }
        let Ok(vbox) = parent.downcast::<gtk::Box>() else { return };
        // The app's own webview is the last other child (after any menu bar).
        let Some(main) = vbox.children().into_iter().rev().find(|child| child != side) else {
            return;
        };

        // The Rust handles keep both widgets alive while they change parent.
        vbox.remove(side);
        vbox.remove(&main);
        let overlay = gtk::Overlay::new();
        overlay.add(&main);
        overlay.add_overlay(side);
        // Clicks and scrolling over the side browser go to it, not the app.
        overlay.set_overlay_pass_through(side, false);
        vbox.pack_start(&overlay, true, true, 0);
        overlay.show();
        main.show();
    }
}

/// Show the panel at `bounds`, creating it on first use. Navigates only when
/// `url` differs from what is loaded, so reopening keeps the conversation.
#[tauri::command]
pub async fn assistant_show(app: AppHandle, url: String, bounds: PanelBounds) -> Result<(), String> {
    let target = parse_url(&url)?;
    if let Some(webview) = app.get_webview(LABEL) {
        apply_bounds(&webview, bounds)?;
        webview.show().map_err(|e| e.to_string())?;
        return Ok(());
    }

    let window = app
        .get_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    let signal_app = app.clone();
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(target))
        .initialization_script(SHORTCUT_SCRIPT)
        .on_new_window(move |url, _features| {
            if is_shortcut_signal(&url) {
                let _ = signal_app.emit_to("main", SHORTCUT_EVENT, ());
                return NewWindowResponse::Deny;
            }
            // Sign-in pop-ups (Google, Microsoft, Apple) open as their own window.
            NewWindowResponse::Allow
        });
    let webview = window
        .add_child(
            builder,
            LogicalPosition::new(bounds.x.max(0.0), bounds.y.max(0.0)),
            LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)),
        )
        .map_err(|e| format!("Could not open the side panel: {}", e))?;
    // Linux ignores the position given above; place it over the slot.
    #[cfg(target_os = "linux")]
    apply_bounds(&webview, bounds)?;
    let _ = webview.show();
    Ok(())
}

#[tauri::command]
pub async fn assistant_navigate(app: AppHandle, url: String) -> Result<(), String> {
    let target = parse_url(&url)?;
    let webview = app
        .get_webview(LABEL)
        .ok_or_else(|| "The side panel isn't open.".to_string())?;
    webview.navigate(target).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn assistant_set_bounds(app: AppHandle, bounds: PanelBounds) -> Result<(), String> {
    match app.get_webview(LABEL) {
        Some(webview) => apply_bounds(&webview, bounds),
        None => Ok(()),
    }
}

/// Hide (not destroy) so the page, its scroll position and sign-in survive.
#[tauri::command]
pub async fn assistant_hide(app: AppHandle) -> Result<(), String> {
    let Some(webview) = app.get_webview(LABEL) else { return Ok(()) };
    webview.hide().map_err(|e| e.to_string())?;
    // Keyboard focus may still sit in the hidden side browser; give it back so
    // Dace's shortcuts and typing work straight away.
    if let Some(main) = app.get_webview("main") {
        let _ = main.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub async fn assistant_reload(app: AppHandle) -> Result<(), String> {
    match app.get_webview(LABEL) {
        Some(webview) => webview.reload().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

#[tauri::command]
pub async fn assistant_current_url(app: AppHandle) -> Result<Option<String>, String> {
    Ok(app
        .get_webview(LABEL)
        .and_then(|webview| webview.url().ok())
        .map(|url| url.to_string()))
}

#[cfg(test)]
mod tests {
    use super::{is_shortcut_signal, parse_url, SHORTCUT_HOST, SHORTCUT_SCRIPT};

    #[test]
    fn shortcut_signal_is_recognised_and_matches_the_script() {
        assert!(SHORTCUT_SCRIPT.contains(&format!("https://{}/", SHORTCUT_HOST)));
        assert!(is_shortcut_signal(&parse_url("https://dace-side-browser.invalid/toggle").unwrap()));
        assert!(!is_shortcut_signal(&parse_url("https://chatgpt.com/").unwrap()));
        assert!(!is_shortcut_signal(&parse_url("https://dace-side-browser.invalid.example.com/").unwrap()));
    }

    #[test]
    fn only_web_addresses_are_allowed() {
        assert!(parse_url("https://chatgpt.com/").is_ok());
        assert!(parse_url("http://localhost:3000").is_ok());
        assert!(parse_url("file:///C:/secret.txt").is_err());
        assert!(parse_url("javascript:alert(1)").is_err());
        assert!(parse_url("not a url").is_err());
    }
}
