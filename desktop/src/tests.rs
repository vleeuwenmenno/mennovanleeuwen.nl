//! What the page can reach through Tauri's IPC: nothing, except (on macOS) `notify` from the
//! configured server. The messages here are what a page's `invoke` sends, with its address.

use super::*;
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY};
use tauri::webview::InvokeRequest;

const O: &str = "https://mvl.example";

fn call(window: &WebviewWindow<MockRuntime>, from: &str, cmd: &str) -> Result<(), String> {
    let request = InvokeRequest {
        cmd: cmd.into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: from.parse().unwrap(),
        body: serde_json::json!({ "title": "Done", "body": "An answer", "url": "https://evil.example", "label": "main" }).into(),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.into(),
    };
    get_ipc_response(window, request).map(|_| ()).map_err(|e| e.to_string())
}

/// A window the way `open_window` makes it, as far as Tauri's access list goes. `bridge`: as on macOS.
fn app(bridge: bool) -> WebviewWindow<MockRuntime> {
    let mut context = mock_context(noop_assets());
    // The real manifest and access list (build.rs), not the mock's empty ones.
    let mut real: tauri::Context<MockRuntime> = crate::context();
    std::mem::swap(context.runtime_authority_mut(), real.runtime_authority_mut());
    let builder = mock_builder().plugin(tauri_plugin_window_state::Builder::default().build());
    // macOS takes one key handler per process, and every test makes an app.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
    let app = builder
        .invoke_handler(tauri::generate_handler![notify::bridge::notify])
        .build(context)
        .unwrap();
    app.manage(State { dir: Default::default(), config: Mutex::new(Config { server: O.into(), ..Default::default() }), pending: Mutex::new(None), tray: Mutex::new(false), blurred: Mutex::new(None) });
    if bridge {
        notify::bridge::allow(app.handle(), O).unwrap();
    }
    WebviewWindowBuilder::new(&app, "main", WebviewUrl::External(format!("{O}/agents").parse().unwrap())).build().unwrap()
}

const COMMANDS: [&str; 24] = [
    "plugin:window|close",
    "plugin:window|create",
    "plugin:window|set_title",
    "plugin:webview|create_webview",
    "plugin:webview|create_webview_window",
    "plugin:webview|internal_toggle_devtools",
    "plugin:event|listen",
    "plugin:event|emit",
    "plugin:app|version",
    "plugin:app|app_hide",
    "plugin:path|resolve_directory",
    "plugin:resources|close",
    "plugin:menu|new",
    "plugin:tray|new",
    "plugin:image|from_path",
    "plugin:global-shortcut|register",
    "plugin:global-shortcut|unregister_all",
    "plugin:window-state|save_window_state",
    "plugin:window-state|filename",
    "plugin:single-instance|anything",
    "plugin:shell|execute",
    "plugin:fs|read_file",
    "plugin:opener|open_url",
    "no_such_command",
];

#[test]
fn no_page_reaches_any_of_tauris_commands() {
    for bridge in [false, true] {
        let w = app(bridge);
        for from in [&format!("{O}/agents"), O, "https://evil.example/agents", "tauri://localhost/"] {
            for cmd in COMMANDS {
                let e = call(&w, from, cmd).expect_err(cmd);
                assert!(e.contains("not allowed"), "{cmd} from {from}: {e}");
            }
        }
    }
}

#[test]
fn notify_is_only_there_with_the_bridge() {
    let e = call(&app(false), &format!("{O}/agents"), "notify").unwrap_err();
    assert!(e.contains("not allowed"), "{e}");
}

#[test]
fn notify_only_for_the_configured_origin() {
    let w = app(true);
    assert_eq!(call(&w, &format!("{O}/agents"), "notify"), Ok(()));
    for from in ["https://evil.example/agents", "https://mvl.example.evil.example/agents", "https://mvl.example:8443/agents", "http://mvl.example/agents", "tauri://localhost/", "data:text/html,x"] {
        let e = call(&w, from, "notify").expect_err(from);
        assert!(e.contains("not allowed"), "{from}: {e}");
    }
}

#[test]
fn notify_only_while_the_window_shows_agents() {
    let w = app(true);
    // Tauri's list lets the whole origin through; the command looks at the window's address itself.
    w.navigate(format!("{O}/play/empires").parse().unwrap()).unwrap();
    assert_eq!(w.url().unwrap().path(), "/play/empires");
    assert!(call(&w, &format!("{O}/play/empires"), "notify").unwrap_err().contains("not allowed here"));
}
