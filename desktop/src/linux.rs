//! What wry's own hooks can't do on WebKitGTK: its navigation hook sees frames and the page alike
//! and doesn't say whether the person clicked, and it leaves the microphone switched off.

use crate::policy::{classify, download_allowed, frame_allowed, Action};
use gtk::gio;
use gtk::glib::{self, translate::ToGlibPtr};
use gtk::prelude::*;
use std::cell::RefCell;
use std::path::Path;
use tauri::AppHandle;
use webkit2gtk::*;
use webkit2gtk::{SettingsExt, WebViewExt};

/// WebKitGTK and NVIDIA's own driver: blank windows and "Error 71 (Protocol error)" on Wayland,
/// "Failed to create GBM buffer" on X11 (https://v2.tauri.app/develop/debug/linux-graphics/,
/// https://github.com/tauri-apps/tauri/issues/9394). Without WebKit's DMABUF renderer it works,
/// slower. Only with that driver loaded, and never over a choice the person made in the environment.
/// Call before any thread starts.
pub fn graphics_workaround() {
    let chosen = ["WEBKIT_DISABLE_DMABUF_RENDERER", "WEBKIT_DMABUF_RENDERER_FORCE_SHM", "WEBKIT_DISABLE_COMPOSITING_MODE", "__NV_DISABLE_EXPLICIT_SYNC"];
    if Path::new("/proc/driver/nvidia/version").exists() && chosen.iter().all(|v| std::env::var_os(v).is_none()) {
        eprintln!("NVIDIA driver found: WEBKIT_DISABLE_DMABUF_RENDERER=1 (set it to 0 to try without)");
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

/// WebKitGTK can keep the page's process away from the person's files (with bubblewrap), but only
/// does so when asked, and wry doesn't. A web process that can't start its sandbox shows nothing at
/// all, so this tries one first. Not in an AppImage: its WebKit lives where the sandbox can't see.
/// Call before any thread starts.
pub fn sandbox() {
    if std::env::var_os("WEBKIT_FORCE_SANDBOX").is_some() {
        return;
    }
    let try_one = || std::process::Command::new("bwrap").args(["--unshare-user", "--unshare-pid", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "true"]).stderr(std::process::Stdio::null()).status();
    if std::env::var_os("APPIMAGE").is_none() && try_one().is_ok_and(|s| s.success()) {
        std::env::set_var("WEBKIT_FORCE_SANDBOX", "1");
    } else {
        eprintln!("the page's process runs without WebKit's sandbox here");
    }
}

/// Opens an address or `mailto:`/`tel:` link with the desktop's own handler. An AppImage's
/// library and data paths must not reach the browser.
pub fn open_external(url: &str) {
    let mut cmd = std::process::Command::new("xdg-open");
    // What this app sets for its own WebKit is not for the browser's.
    cmd.arg(url).env_remove("WEBKIT_FORCE_SANDBOX").env_remove("WEBKIT_DISABLE_DMABUF_RENDERER");
    if let Some(appdir) = std::env::var("APPDIR").ok().filter(|_| std::env::var_os("APPIMAGE").is_some()) {
        for (k, v) in std::env::vars() {
            if !v.contains(&appdir) {
                continue;
            }
            let kept: Vec<&str> = v.split(':').filter(|p| !p.starts_with(&appdir) && !p.is_empty()).collect();
            if kept.is_empty() {
                cmd.env_remove(k);
            } else {
                cmd.env(k, kept.join(":"));
            }
        }
    }
    match cmd.spawn() {
        // Reaped, so no zombie stays.
        Ok(mut child) => drop(std::thread::spawn(move || child.wait())),
        Err(e) => eprintln!("xdg-open: {e}"),
    }
}

/// Whether the desktop shows tray icons (a StatusNotifier host: KDE, waybar, GNOME with an extension).
pub fn has_tray() -> bool {
    let call = || -> Option<bool> {
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()?;
        let args = ("org.kde.StatusNotifierWatcher", "IsStatusNotifierHostRegistered").to_variant();
        let reply = bus
            .call_sync(Some("org.kde.StatusNotifierWatcher"), "/StatusNotifierWatcher", "org.freedesktop.DBus.Properties", "Get", Some(&args), None, gio::DBusCallFlags::NONE, 500, gio::Cancellable::NONE)
            .ok()?;
        reply.child_value(0).as_variant()?.get::<bool>()
    };
    call().unwrap_or(false)
}

/// Makes this program the handler of the sign-in's redirect (nl.mvlos.agents:/oauth), so it works
/// for a plain binary and an AppImage too. Per user, no installer needed.
pub fn register_scheme() -> std::io::Result<()> {
    let exe = std::env::var_os("APPIMAGE").map(Into::into).map_or_else(std::env::current_exe, Ok)?;
    let Some(exec) = exec_quote(&exe.to_string_lossy()) else {
        return Err(std::io::Error::other("the program's path can't be written in a .desktop file"));
    };
    let dir = glib::user_data_dir().join("applications");
    let name = "nl.mvlos.agents-signin.desktop";
    let text = format!("[Desktop Entry]\nType=Application\nName=MvL Agents\nComment=Finishes signing in to MvL Agents\nExec={exec} %u\nNoDisplay=true\nMimeType=x-scheme-handler/{};\n", crate::login::SCHEME);
    if std::fs::read_to_string(dir.join(name)).is_ok_and(|now| now == text) {
        return Ok(());
    }
    std::fs::create_dir_all(&dir)?;
    std::fs::write(dir.join(name), text)?;
    let run = |cmd: &str, args: &[&std::ffi::OsStr]| {
        if let Err(e) = std::process::Command::new(cmd).args(args).status() {
            eprintln!("{cmd}: {e}");
        }
    };
    run("update-desktop-database", &[dir.as_os_str()]);
    run("xdg-mime", &["default".as_ref(), name.as_ref(), format!("x-scheme-handler/{}", crate::login::SCHEME).as_ref()]);
    Ok(())
}

/// A path as the first word of a .desktop file's Exec line.
fn exec_quote(path: &str) -> Option<String> {
    if path.chars().any(|c| c.is_control()) {
        return None;
    }
    // xdg-open's own reader (outside KDE and GNOME) doesn't understand quotes: only where they are needed.
    if path.chars().all(|c| c.is_alphanumeric() || "/._-+@:".contains(c)) {
        return Some(path.into());
    }
    let mut out = String::from("\"");
    for c in path.chars() {
        match c {
            // Quoted once for Exec and once more for the file's own string escapes.
            '"' | '`' | '$' => out += &format!("\\\\{c}"),
            '\\' => out += "\\\\\\\\",
            '%' => out += "%%",
            c => out.push(c),
        }
    }
    Some(out + "\"")
}

/// The app's rules on the web view itself. On the main thread, before anything is loaded.
pub fn attach(view: &WebView, app: &AppHandle) {
    let settings = WebViewExt::settings(view).expect("a web view has settings");
    // Lets the site recognise the app (src/os/nativeApp.ts inAgentsApp); it grants nothing.
    let agent = settings.user_agent().unwrap_or_default();
    settings.set_user_agent(Some(&format!("{agent} MvLAgentsApp/{}", env!("CARGO_PKG_VERSION"))));
    // Off by default; without it there is no navigator.mediaDevices for dictation.
    settings.set_enable_media_stream(true);
    settings.set_javascript_can_open_windows_automatically(false);

    // The page's notifications go to the desktop without a question: this app is only this page.
    if let Some(context) = view.context() {
        let a = app.clone();
        context.connect_initialize_notification_permissions(move |c| allow_notifications(c, &a));
        allow_notifications(&context, app);
    }

    disconnect_all(view, "decide-policy");
    let a = app.clone();
    // A click on a link that leaves: which one, until WebKit says whether it was for the page or a frame.
    let clicked: RefCell<Option<String>> = RefCell::default();
    view.connect_decide_policy(move |_, decision, kind| {
        let refuse = || {
            decision.ignore();
            true
        };
        match kind {
            PolicyDecisionType::NavigationAction => {
                let Some(nav) = decision.downcast_ref::<NavigationPolicyDecision>().and_then(|d| d.navigation_action()) else {
                    return refuse();
                };
                let Some(url) = nav.request().and_then(|r| r.uri()) else {
                    return refuse();
                };
                let origin = crate::origin(&a);
                let gesture = nav.is_user_gesture();
                match classify(&origin, &url) {
                    Action::Stay => {}
                    Action::LoginGithub | Action::LoginGoogle if !gesture => return refuse(),
                    Action::External if url.starts_with("https:") => {
                        if gesture && nav.navigation_type() == NavigationType::LinkClicked {
                            clicked.replace(Some(url.to_string()));
                        }
                    }
                    Action::Block if frame_allowed(&origin, &url) => {}
                    action => {
                        crate::elsewhere(&a, action, &url, gesture);
                        return refuse();
                    }
                }
                decision.use_();
                true
            }
            // WebKitGTK only says here whether it is the page or a frame. Nothing of another
            // address is shown in the window: the answer is dropped before it is read.
            PolicyDecisionType::Response => {
                let Some(d) = decision.downcast_ref::<ResponsePolicyDecision>() else {
                    return refuse();
                };
                let Some(res) = d.response() else {
                    return refuse();
                };
                let url = res.uri().unwrap_or_default().to_string();
                let origin = crate::origin(&a);
                let attachment = res.http_headers().and_then(|h| h.one("Content-Disposition")).is_some_and(|v| v.trim_start().to_ascii_lowercase().starts_with("attachment"));
                if attachment || !d.is_mime_type_supported() {
                    if download_allowed(&origin, &url) {
                        decision.download();
                        return true;
                    }
                    return refuse();
                }
                if !d.is_main_frame_main_resource() {
                    if frame_allowed(&origin, &url) {
                        decision.use_();
                        return true;
                    }
                    return refuse();
                }
                match classify(&origin, &url) {
                    Action::Stay => {
                        decision.use_();
                        true
                    }
                    action => {
                        let asked = clicked.take();
                        crate::elsewhere(&a, action, asked.as_deref().unwrap_or(&url), asked.is_some());
                        refuse()
                    }
                }
            }
            // A new window: `create` (wry, then crate::elsewhere) decides.
            _ => false,
        }
    });

    let a = app.clone();
    view.connect_load_failed(move |view, _, failing, error| {
        // Our own refusals and downloads are not failures.
        if error.matches(PolicyError::FrameLoadInterruptedByPolicyChange) || error.matches(NetworkError::Cancelled) {
            return true;
        }
        view.load_alternate_html(&crate::error_page(&crate::origin(&a), error.message()), failing, None);
        true
    });
    let a = app.clone();
    view.connect_load_failed_with_tls_errors(move |view, failing, _, _| {
        view.load_alternate_html(&crate::error_page(&crate::origin(&a), "Its certificate is not trusted. The app does not open servers without a valid HTTPS certificate."), failing, None);
        true
    });
    // The page's process ended (memory pressure, a crash): start it again rather than showing a blank view.
    view.connect_web_process_terminated(|view, _| view.reload());
    // A click on a notification brings the window back; the page opens what it is about.
    let a = app.clone();
    view.connect_show_notification(move |_, n| {
        let a = a.clone();
        n.connect_clicked(move |_| crate::show(&a));
        // WebKit's own handler shows it on the desktop.
        false
    });
}

fn allow_notifications(context: &WebContext, app: &AppHandle) {
    context.initialize_notification_permissions(&[&SecurityOrigin::for_uri(&crate::origin(app))], &[]);
}

/// wry always answers `decide-policy` itself, and the first handler to answer wins: ours replaces it.
fn disconnect_all(view: &WebView, signal: &str) {
    use glib::gobject_ffi::*;
    let signal = std::ffi::CString::new(signal).unwrap();
    let object: *mut ffi::WebKitWebView = view.to_glib_none().0;
    unsafe {
        let id = g_signal_lookup(signal.as_ptr(), WebView::static_type().into_glib_type());
        let n = g_signal_handlers_disconnect_matched(object as *mut GObject, G_SIGNAL_MATCH_ID, id, 0, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut());
        assert!(id != 0 && n == 1, "wry's own navigation handler was not where it was expected");
    }
}

trait IntoGlibType {
    fn into_glib_type(self) -> glib::ffi::GType;
}
impl IntoGlibType for glib::Type {
    fn into_glib_type(self) -> glib::ffi::GType {
        glib::translate::IntoGlib::into_glib(self)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn exec_lines() {
        assert_eq!(super::exec_quote("/usr/bin/mvl-agents").unwrap(), "/usr/bin/mvl-agents");
        assert_eq!(super::exec_quote("/opt/My Apps/mvl-agents").unwrap(), "\"/opt/My Apps/mvl-agents\"");
        assert_eq!(super::exec_quote("/a/50%/$x").unwrap(), "\"/a/50%%/\\\\$x\"");
        assert!(super::exec_quote("/a\nExec=evil").is_none());
    }
}
