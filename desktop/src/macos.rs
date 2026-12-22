//! macOS: written against Apple's API and type-checked for it, never built or run yet.
//!
//! wry's navigation hook is told neither the frame nor whether the person clicked, so a delegate of
//! our own stands in front of wry's: it decides first, and passes everything else on.

use crate::policy::{classify, frame_allowed, Action};
use block2::{Block, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject, Sel};
use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_foundation::{NSError, NSString, NSURL};
use objc2_user_notifications::{UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest, UNUserNotificationCenter};
use objc2_web_kit::{WKNavigation, WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate, WKNavigationType, WKWebView};
use std::ffi::c_void;
use tauri::AppHandle;

/// Safari's, with the app's name at the end (src/os/nativeApp.ts inAgentsApp); it grants nothing.
pub fn user_agent() -> String {
    format!("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15 MvLAgentsApp/{}", env!("CARGO_PKG_VERSION"))
}

pub fn open_external(url: &str) {
    if let Err(e) = std::process::Command::new("/usr/bin/open").arg(url).status() {
        eprintln!("open: {e}");
    }
}

/// The menu bar is always there, and the Dock icon brings a hidden window back.
pub fn has_tray() -> bool {
    true
}

struct Ivars {
    app: AppHandle,
    /// wry's delegate: page loads, downloads. WKWebView holds its delegate weakly, wry keeps this one.
    next: Retained<ProtocolObject<dyn WKNavigationDelegate>>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Ivars]
    struct Gate;

    unsafe impl NSObjectProtocol for Gate {}

    unsafe impl WKNavigationDelegate for Gate {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide(&self, view: &WKWebView, action: &WKNavigationAction, handler: &Block<dyn Fn(WKNavigationActionPolicy)>) {
            if self.allows(action) {
                unsafe { self.ivars().next.webView_decidePolicyForNavigationAction_decisionHandler(view, action, handler) }
            } else {
                handler.call((WKNavigationActionPolicy::Cancel,));
            }
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn failed(&self, view: &WKWebView, _navigation: Option<&WKNavigation>, error: &NSError) {
            // Our own refusals (cancelled, or interrupted by the policy) are not failures.
            if error.code() == -999 || error.code() == 102 {
                return;
            }
            let html = crate::error_page(&crate::origin(&self.ivars().app), &error.localizedDescription().to_string());
            unsafe { view.loadHTMLString_baseURL(&NSString::from_str(&html), None::<&NSURL>) };
        }
    }

    // Everything else is wry's.
    impl Gate {
        #[unsafe(method(respondsToSelector:))]
        fn responds(&self, sel: Sel) -> Bool {
            let own: bool = unsafe { msg_send![super(self), respondsToSelector: sel] };
            Bool::new(own || self.ivars().next.respondsToSelector(sel))
        }

        #[unsafe(method(forwardingTargetForSelector:))]
        fn forward(&self, _sel: Sel) -> *mut AnyObject {
            Retained::as_ptr(&self.ivars().next) as *mut AnyObject
        }
    }
);

impl Gate {
    fn allows(&self, action: &WKNavigationAction) -> bool {
        let app = &self.ivars().app;
        let origin = crate::origin(app);
        let Some(url) = unsafe { action.request() }.URL().and_then(|u| u.absoluteString()).map(|s| s.to_string()) else {
            return false;
        };
        // No target frame: a new window, which wry's UI delegate hands to `on_new_window`.
        let Some(frame) = (unsafe { action.targetFrame() }) else { return true };
        if !unsafe { frame.isMainFrame() } {
            return frame_allowed(&origin, &url);
        }
        // The blank start and the app's own error page.
        if url == "about:blank" {
            return true;
        }
        match classify(&origin, &url) {
            Action::Stay => true,
            other => {
                crate::elsewhere(app, other, &url, unsafe { action.navigationType() } == WKNavigationType::LinkActivated);
                false
            }
        }
    }
}

/// The app's rules on the web view itself. On the main thread, before anything is loaded.
pub fn attach(view: *mut c_void, app: &AppHandle) {
    let mtm = MainThreadMarker::new().expect("on the main thread");
    let view: &WKWebView = unsafe { &*view.cast() };
    unsafe {
        view.configuration().preferences().setJavaScriptCanOpenWindowsAutomatically(false);
        let next = view.navigationDelegate().expect("wry sets a navigation delegate");
        let gate = Gate::alloc(mtm).set_ivars(Ivars { app: app.clone(), next });
        let gate: Retained<Gate> = msg_send![super(gate), init];
        view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*gate)));
        // The view only holds it weakly; there is one window, for as long as the app runs.
        std::mem::forget(gate);
    }
}

/// Shows a notification; macOS asks the person once. Needs an app bundle, which `cargo run` isn't.
pub fn notify(title: &str, body: &str) {
    let (title, body) = (title.to_string(), body.to_string());
    let center = UNUserNotificationCenter::currentNotificationCenter();
    let then = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
        if !granted.as_bool() {
            return;
        }
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&title));
        content.setBody(&NSString::from_str(&body));
        let id = NSString::from_str(&format!("{:?}", std::time::SystemTime::now()));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None);
        UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&request, None);
    });
    center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &then);
}
