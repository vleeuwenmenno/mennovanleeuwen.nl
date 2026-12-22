//! The one thing the page may ask of the app, and only where its web view has no notifications of
//! its own (macOS): show this notification, as short plain text. On Linux the page's own
//! `Notification` works (WebKitGTK hands it to the desktop) and no command exists at all.

#[cfg(any(target_os = "macos", feature = "e2e", test))]
/// Plain text of at most `max` characters: no control characters, one line.
pub fn plain(s: &str, max: usize) -> String {
    let s: String = s.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).filter(|c| !c.is_control()).collect();
    s.trim().chars().take(max).collect()
}

#[cfg(any(target_os = "macos", feature = "e2e", test))]
pub mod bridge {
    use super::plain;
    use crate::policy::{classify, Action};
    use tauri::{ipc::CapabilityBuilder, Manager, Runtime, Webview};

    /// Tauri's access list already limits this to the configured origin's main frame; the page's
    /// address decides again here, because for some transports Tauri knows only the origin.
    #[tauri::command]
    pub fn notify<R: Runtime>(webview: Webview<R>, title: String, body: String) -> Result<(), String> {
        let origin = crate::origin(webview.app_handle());
        let here = webview.url().map_err(|e| e.to_string())?;
        if classify(&origin, here.as_str()) != Action::Stay {
            return Err("not allowed here".into());
        }
        let title = plain(&title, 200);
        if !title.is_empty() {
            show(webview.app_handle(), &title, &plain(&body, 500));
        }
        Ok(())
    }

    /// Lets the configured server's pages call `notify`, and nothing else.
    pub fn allow<R: Runtime>(app: &impl Manager<R>, origin: &str) -> tauri::Result<()> {
        app.add_capability(CapabilityBuilder::new(format!("notify {origin}")).local(false).remote(format!("{origin}/*")).webview("main").permission("allow-notify"))
    }

    #[cfg(all(target_os = "macos", not(test)))]
    fn show<R: Runtime>(_app: &tauri::AppHandle<R>, title: &str, body: &str) {
        crate::macos::notify(title, body);
    }

    // Tests run outside an app bundle, where macOS has no notifications.
    #[cfg(any(not(target_os = "macos"), test))]
    fn show<R: Runtime>(_app: &tauri::AppHandle<R>, title: &str, body: &str) {
        println!("notify: {title:?} {body:?}");
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn text_is_plain_and_short() {
        assert_eq!(super::plain("  a\nb\u{0}\u{1b}[31mc ", 200), "a b[31mc");
        assert_eq!(super::plain(&"é".repeat(900), 500).chars().count(), 500);
    }
}
