//! MvL Agents for the desktop (prototype): the server's /agents page in a window of its own, like
//! the phone apps in mobile/. It ships no frontend and loads the live site. README "MvL Agents for
//! the desktop" has the security model.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
#[cfg(feature = "e2e")]
mod e2e;
#[cfg(target_os = "linux")]
mod linux;
mod login;
#[cfg(target_os = "macos")]
mod macos;
mod notify;
mod policy;
mod server_url;

#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(target_os = "macos")]
use macos as platform;

use config::Config;
use login::{Outcome, Pending, Support};
use policy::{classify, download_allowed, Action, HOME};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{Cookie, DownloadEvent, NewWindowResponse, PermissionKind, PermissionResponse};
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

struct State {
    dir: PathBuf,
    config: Mutex<Config>,
    /// The sign-in under way: a new one, or another server, replaces it.
    pending: Mutex<Option<Pending>>,
    tray: Mutex<bool>,
    /// When the window last lost the focus.
    blurred: Mutex<Option<Instant>>,
}

/// The configured server's origin.
fn origin<R: Runtime>(app: &AppHandle<R>) -> String {
    app.state::<State>().config.lock().unwrap().server.clone()
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn show(app: &AppHandle) {
    if let Some(w) = window(app) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Hides the window when it is in front, else brings it there.
fn toggle(app: &AppHandle) {
    let Some(w) = window(app) else { return };
    // The key or the click in the tray that asks for this takes the focus itself for a moment.
    let just_now = app.state::<State>().blurred.lock().unwrap().is_some_and(|t| t.elapsed() < Duration::from_millis(400));
    if w.is_visible().unwrap_or(false) && (w.is_focused().unwrap_or(false) || just_now) {
        let _ = w.hide();
    } else {
        show(app);
    }
}

fn go_home(app: &AppHandle) {
    if let Some(w) = window(app) {
        let _ = w.navigate(format!("{}{HOME}", origin(app)).parse().expect("a checked origin"));
    }
}

fn message(app: &AppHandle, title: &str, body: &str) {
    let (title, body) = (title.to_string(), body.to_string());
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        let mut d = rfd::AsyncMessageDialog::new().set_title(&title).set_description(&body);
        if let Some(w) = window(&a) {
            d = d.set_parent(&w);
        }
        tauri::async_runtime::spawn(d.show());
    });
}

/// An address that doesn't load in the window. `asked`: the person clicked for it; redirects and
/// scripts open nothing.
fn elsewhere(app: &AppHandle, action: Action, url: &str, asked: bool) {
    match action {
        Action::LoginGithub => start_login(app, "github"),
        Action::LoginGoogle => start_login(app, "google"),
        Action::External if asked => platform::open_external(url),
        Action::ProviderPage if asked => message(
            app,
            "Use a browser for this",
            &format!("GitHub's and Google's pages never open inside the app. Linking another sign-in or connecting Google Calendar needs a browser: open {} there, sign in and do it there. It then applies here too.", origin(app)),
        ),
        _ => {}
    }
}

/// Shown instead of the page when it can't be loaded. No script; its only link is the page itself.
fn error_page(origin: &str, why: &str) -> String {
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('"', "&quot;");
    format!(
        "<!doctype html><meta charset=utf-8><meta http-equiv=Content-Security-Policy content=\"default-src 'none'; style-src 'unsafe-inline'\"><meta name=color-scheme content='light dark'><title>MvL Agents</title><style>body{{font:15px/1.5 system-ui;max-width:28rem;margin:20vh auto;padding:0 1.5rem;text-align:center}}</style><h2>Can't reach the server</h2><p>{0} did not answer. {1}</p><p><a href=\"{0}{HOME}\">Try again</a></p>",
        esc(origin),
        esc(why)
    )
}

// --- signing in ------------------------------------------------------------------------------------

fn start_login(app: &AppHandle, provider: &'static str) {
    let app = app.clone();
    std::thread::spawn(move || {
        let server = origin(&app);
        let why = match login::support(&server, provider) {
            Support::Supported => {
                #[cfg(target_os = "linux")]
                if let Err(e) = linux::register_scheme() {
                    return message(&app, "Can't finish signing in here", &format!("The app could not register itself for the way back from the browser: {e}"));
                }
                let (pending, url) = login::begin(&server, provider);
                *app.state::<State>().pending.lock().unwrap() = Some(pending);
                return platform::open_external(&url);
            }
            Support::OldServer => format!("{server} does not support signing in from MvL Agents yet: it needs a newer MvL OS version."),
            Support::NotConfigured => format!("{server} supports app sign-in but is not set up for it: its admin has to set PUBLIC_URL to exactly this https:// address."),
            Support::ProviderOff => "This server has not set up that sign-in method.".into(),
            Support::ServerError => format!("{server} answered with an error. Try again later."),
            Support::Unreachable => format!("{server} did not answer. Check your connection and try again."),
        };
        message(&app, "Can't sign in", &why);
    });
}

/// nl.mvlos.agents:/oauth?… from the browser. Anything that doesn't belong to the sign-in this app
/// started is ignored, and leaves that sign-in waiting.
fn finish_login(app: &AppHandle, redirect: &str) {
    show(app);
    let state = app.state::<State>();
    let (pending, outcome) = {
        let mut slot = state.pending.lock().unwrap();
        let outcome = slot.as_ref().filter(|p| p.live()).map_or(Outcome::Invalid, |p| p.parse(redirect));
        if outcome == Outcome::Invalid {
            drop(slot);
            return message(app, "Not signed in", "That sign-in expired or was not started in this app. Start it again.");
        }
        (slot.take().expect("parsed with it"), outcome)
    };
    let code = match outcome {
        Outcome::Code(code) => code,
        Outcome::Refused { error, reason } => return message(app, "Not signed in", &login::refusal(&error, reason.as_deref())),
        Outcome::Invalid => return,
    };
    let app = app.clone();
    // Off the main thread: the network, and wry's cookie calls wait for the main loop.
    std::thread::spawn(move || {
        let done = login::redeem(&pending.origin, &code, &pending.verifier, &cookie_header(&app, &pending.origin));
        let Some(w) = window(&app).filter(|_| origin(&app) == pending.origin) else { return };
        let host = url::Url::parse(&pending.origin).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
        let set = |c: login::SessionCookie| {
            let mut b = Cookie::build((c.name, c.value)).domain(host.clone()).path("/").secure(true).same_site(tauri::webview::cookie::SameSite::Lax);
            // Only ever said when true: on macOS wry writes HttpOnly=FALSE, and Apple takes the name being
            // there as a yes. The page has to read mvlos_uid, or it refuses to use the sign-in.
            if c.http_only {
                b = b.http_only(true);
            }
            if let Some(s) = c.max_age {
                b = b.max_age(tauri::webview::cookie::time::Duration::seconds(s));
            }
            w.set_cookie(b.build())
        };
        match done.map(|cookies| cookies.into_iter().try_for_each(set)) {
            Some(Ok(())) => {
                let _ = w.navigate(format!("{}{HOME}?auth=ok", pending.origin).parse().expect("a checked origin"));
            }
            _ => message(&app, "Not signed in", "The sign-in did not complete. Try again."),
        }
    });
}

/// The web view's cookies for this server, as a Cookie header. Not on the main thread.
fn cookie_header(app: &AppHandle, origin: &str) -> String {
    let cookies = window(app).zip(origin.parse().ok()).and_then(|(w, u)| w.cookies_for_url(u).ok()).unwrap_or_default();
    cookies.iter().map(|c| format!("{}={}", c.name(), c.value())).collect::<Vec<_>>().join("; ")
}

// --- the command line and the redirect ---------------------------------------------------------------

/// What another start of the program asks of the running one (or this start of itself).
fn handle_args(app: &AppHandle, args: &[String], running: bool) {
    let mut args = args.iter().skip(1);
    let mut asked = false;
    while let Some(arg) = args.next() {
        asked = true;
        match arg.as_str() {
            "--toggle" if running => toggle(app),
            "--toggle" => {}
            "--server" => match args.next().map(|s| server_url::normalize(s)) {
                Some(Ok(server)) => change_server(app, server),
                Some(Err(e)) => message(app, "Server not changed", &e.to_string()),
                None => {}
            },
            a if a.starts_with(&format!("{}:", login::SCHEME)) => finish_login(app, a),
            a => eprintln!("unknown argument: {a}"),
        }
    }
    if running && !asked {
        show(app);
    }
}

/// Signs out of a server (best effort) and deletes everything the app kept for it. Not on the main thread.
fn forget(app: &AppHandle, server: &str) -> Result<(), String> {
    let cookie = cookie_header(app, server);
    if cookie.contains("mvlos_sid=") && !login::sign_out(server, &cookie) {
        eprintln!("{server} did not confirm the sign-out");
    }
    let Some(w) = window(app) else { return Err("The window is gone.".into()) };
    w.clear_all_browsing_data().map_err(|e| format!("What the app kept for {server} could not be deleted: {e}"))
}

/// The tray's "Sign out and clear", as in the phone apps: also the way out when the page itself is stuck.
fn sign_out_and_clear(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        *app.state::<State>().pending.lock().unwrap() = None;
        match forget(&app, &origin(&app)) {
            // Started again, so nothing of the old page is left running.
            Ok(()) => app.request_restart(),
            Err(e) => message(&app, "Not signed out", &e),
        }
    });
}

/// Another server: the app signs out of the old one (best effort) and forgets everything it kept for it.
fn change_server(app: &AppHandle, server: String) {
    let old = origin(app);
    if server == old {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = forget(&app, &old) {
            return message(&app, "Server not changed", &e);
        }
        let state = app.state::<State>();
        let config = {
            let mut c = state.config.lock().unwrap();
            c.server = server.clone();
            c.clone()
        };
        *state.pending.lock().unwrap() = None;
        if let Err(e) = config::save(&state.dir, &config) {
            eprintln!("config.json: {e}");
        }
        // The page's script and the notification command name the server: they change with a restart.
        app.request_restart();
    });
}

// --- the window --------------------------------------------------------------------------------------

fn open_window(app: &AppHandle) -> tauri::Result<()> {
    let origin_now = origin(app);
    let (new_windows, downloads) = (app.clone(), app.clone());
    // Blank first: the rules and the user agent have to be in place before anything loads.
    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External("about:blank".parse().unwrap()))
        .title("MvL Agents")
        .inner_size(1180.0, 800.0)
        .min_inner_size(380.0, 480.0)
        .initialization_script(include_str!("notify.js").replace("__ORIGIN__", &serde_json::to_string(&origin_now).unwrap()))
        // target=_blank and window.open. WebKit only gets here after a click (attach).
        .on_new_window(move |url, _| {
            let app = &new_windows;
            match classify(&origin(app), url.as_str()) {
                Action::Stay => {
                    if let Some(w) = window(app) {
                        let _ = w.navigate(url);
                    }
                }
                action => elsewhere(app, action, url.as_str(), true),
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_, event| match event {
            DownloadEvent::Requested { url, destination } => {
                // Without a downloads folder set up on the desktop, wry would pick the current folder.
                if let (Err(_), Ok(home), Some(name)) = (downloads.path().download_dir(), downloads.path().home_dir(), destination.file_name()) {
                    let dir = home.join("Downloads");
                    let _ = std::fs::create_dir_all(&dir);
                    *destination = dir.join(name);
                }
                download_allowed(&origin(&downloads), url.as_str())
            }
            DownloadEvent::Finished { path, success, .. } => {
                let name = path.as_deref().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                if success {
                    message(&downloads, "Downloaded", &format!("{name} is in your downloads folder."));
                } else {
                    message(&downloads, "Download failed", &name);
                }
                true
            }
            _ => true,
        })
        // Dictation: the microphone only, while one of the server's Agents pages is shown. Artifacts
        // can't ask: their frames have allow="", so the browser refuses before it gets here.
        .on_permission_request(|webview, kind| {
            let here = webview.url().map(|u| classify(&origin(webview.app_handle()), u.as_str()) == Action::Stay).unwrap_or(false);
            match kind {
                PermissionKind::Microphone | PermissionKind::Notifications if here => PermissionResponse::Allow,
                _ => PermissionResponse::Deny,
            }
        });
    #[cfg(target_os = "macos")]
    {
        builder = builder.user_agent(&macos::user_agent());
    }
    let window = builder.build()?;
    let (a, home) = (app.clone(), format!("{origin_now}{HOME}"));
    window.with_webview(move |view| {
        #[cfg(target_os = "linux")]
        linux::attach(&view.inner(), &a);
        #[cfg(target_os = "macos")]
        macos::attach(view.inner(), &a);
        // Only now, with the rules in place.
        if let Some(w) = crate::window(&a) {
            let _ = w.navigate(home.parse().expect("a checked origin"));
        }
    })?;
    let a = app.clone();
    window.on_window_event(move |event| {
        let state = a.state::<State>();
        if let WindowEvent::Focused(false) = event {
            *state.blurred.lock().unwrap() = Some(Instant::now());
        }
        if let WindowEvent::CloseRequested { api, .. } = event {
            // Without a tray there would be no way back to a hidden window: closing quits then.
            let hide = state.config.lock().unwrap().close_to_tray && *state.tray.lock().unwrap() && platform::has_tray();
            // Also when quitting: the window has to be there still for its size to be saved.
            api.prevent_close();
            if hide {
                if let Some(w) = crate::window(&a) {
                    let _ = w.hide();
                }
            } else {
                a.exit(0);
            }
        }
    });
    Ok(())
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = Menu::with_items(app, &[&item("open", "Open")?, &item("reload", "Reload")?, &item("clear", "Sign out and clear")?, &item("quit", "Quit")?])?;
    TrayIconBuilder::with_id("main")
        .icon(tauri::include_image!("icons/32x32.png"))
        .tooltip("MvL Agents")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => show(app),
            "reload" => {
                go_home(app);
                show(app);
            }
            "clear" => sign_out_and_clear(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                toggle(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn register_shortcut(app: &AppHandle, shortcut: &str) {
    if shortcut.is_empty() {
        return;
    }
    #[cfg(target_os = "linux")]
    if gtk::gdk::Display::default().is_some_and(|d| gtk::glib::object::ObjectExt::type_(&d).name() != "GdkX11Display") {
        // Wayland has no app-global keys: bind `mvl-agents --toggle` in the desktop's own settings.
        return eprintln!("Wayland: bind `mvl-agents --toggle` to a key in your desktop's settings");
    }
    let done = app.global_shortcut().on_shortcut(shortcut, |app, _, e| {
        if e.state() == ShortcutState::Pressed {
            toggle(app);
        }
    });
    if let Err(e) = done {
        eprintln!("shortcut {shortcut}: {e}");
    }
}

/// Made in one place, for the tests too: on macOS the macro defines a symbol that may exist only once.
fn context<R: Runtime>() -> tauri::Context<R> {
    tauri::generate_context!()
}

fn main() {
    #[cfg(target_os = "linux")]
    {
        linux::graphics_workaround();
        linux::sandbox();
    }
    let app = tauri::Builder::default()
        // First: a second start hands over its arguments (the sign-in's redirect, --toggle) and ends.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| handle_args(app, &args, true)))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(tauri_plugin_window_state::StateFlags::SIZE | tauri_plugin_window_state::StateFlags::POSITION | tauri_plugin_window_state::StateFlags::MAXIMIZED)
                .build(),
        )
        .plugin(tauri_plugin_global_shortcut::Builder::new().build());
    #[cfg(any(target_os = "macos", feature = "e2e"))]
    let app = app.invoke_handler(tauri::generate_handler![notify::bridge::notify]);
    let app = app
        .setup(|app| {
            let app = app.handle();
            let dir = app.path().app_config_dir()?;
            let config = config::load(&dir);
            if !config::file(&dir).exists() {
                let _ = config::save(&dir, &config);
            }
            let shortcut = config.shortcut.clone();
            app.manage(State { dir, config: Mutex::new(config), pending: Mutex::new(None), tray: Mutex::new(false), blurred: Mutex::new(None) });
            #[cfg(any(target_os = "macos", feature = "e2e"))]
            notify::bridge::allow(app, &origin(app))?;
            open_window(app)?;
            match build_tray(app) {
                Ok(()) => *app.state::<State>().tray.lock().unwrap() = true,
                Err(e) => eprintln!("tray: {e}"),
            }
            register_shortcut(app, &shortcut);
            #[cfg(feature = "e2e")]
            e2e::start(app);
            handle_args(app, &std::env::args().collect::<Vec<_>>(), false);
            Ok(())
        })
        .build(context())
        .expect("MvL Agents could not start");
    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        match _event {
            // The redirect, and a click on the Dock icon while the window is hidden.
            tauri::RunEvent::Opened { urls } => urls.iter().for_each(|u| finish_login(_app, u.as_str())),
            tauri::RunEvent::Reopen { .. } => show(_app),
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests;
