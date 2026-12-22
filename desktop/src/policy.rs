//! What the app's web view does with an address: the same rules as Policy.swift and
//! CloudPolicy.java with the scope `/agents`. Only the configured server's exact origin, and on it
//! only /agents and the places under it, load in the window. The server's sign-in starts are taken
//! over (the provider's pages open in the system browser), the app-login start never loads here,
//! and everything else opens in the browser after a click.

use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// Load it: one of the server's Agents pages.
    Stay,
    /// Sign in with GitHub or Google through the system browser (app sign-in).
    LoginGithub,
    LoginGoogle,
    /// A provider's sign-in page (for example linking a sign-in): never inside the app.
    ProviderPage,
    /// Another site, the server's other pages, mail or phone links: the system, after a click.
    External,
    /// Refused.
    Block,
}

pub const HOME: &str = "/agents";

pub fn classify(origin: &str, url: &str) -> Action {
    // The parser drops tabs and line breaks and trims: an address that needs that is not one we made.
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Action::Block;
    }
    let (Ok(o), Ok(u)) = (Url::parse(origin), Url::parse(url)) else {
        return Action::Block;
    };
    if matches!(u.scheme(), "mailto" | "tel") {
        return Action::External;
    }
    let Some((authority, path)) = split(url) else {
        return Action::Block;
    };
    if u.scheme() != "https" || authority.contains('@') {
        return Action::Block;
    }
    let Some(host) = u.host_str() else {
        return Action::Block;
    };
    if o.scheme() == "https" && u.origin() == o.origin() {
        if u.path() == "/api/auth/github/login" {
            return Action::LoginGithub;
        }
        if u.path() == "/api/auth/google/login" {
            return Action::LoginGoogle;
        }
        // The app-login start belongs in the system browser only.
        if u.path().starts_with("/api/auth/app/start") {
            return Action::Block;
        }
        return if in_scope(path) { Action::Stay } else { Action::External };
    }
    if host == "accounts.google.com" || host.ends_with(".accounts.google.com") {
        return Action::ProviderPage;
    }
    if (host == "github.com" || host.ends_with(".github.com"))
        && (u.path().starts_with("/login") || u.path().starts_with("/session"))
    {
        return Action::ProviderPage;
    }
    Action::External
}

/// The authority and the path of `scheme://authority/path?…`, as written.
fn split(url: &str) -> Option<(&str, &str)> {
    let rest = &url[url.find("://")? + 3..];
    let end = rest.find(['/', '\\', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(end);
    let path = &tail[..tail.find(['?', '#']).unwrap_or(tail.len())];
    Some((authority, path))
}

/// /agents or under it. Dot segments, encoded dots or slashes and backslashes never count: the
/// browser would resolve them to somewhere else.
fn in_scope(path: &str) -> bool {
    let lower = path.to_lowercase();
    if ["/.", "%2e", "%2f", "%5c", "\\"].iter().any(|bad| lower.contains(bad)) {
        return false;
    }
    path == HOME || path.strip_prefix(HOME).is_some_and(|rest| rest.starts_with('/'))
}

/// What a frame inside the page may show: other https sites (artifacts live on their own origin),
/// and documents the page makes itself. Never GitHub's or Google's sign-in, nor another scheme
/// (Tauri's own `tauri:` and `ipc:`, `file:`).
pub fn frame_allowed(origin: &str, url: &str) -> bool {
    let scheme = url.split(':').next().unwrap_or("").to_ascii_lowercase();
    if matches!(scheme.as_str(), "about" | "blob" | "data") {
        return true;
    }
    matches!(classify(origin, url), Action::Stay | Action::External) && scheme == "https"
}

/// Whether a download may be saved: from the server itself, or made by its page.
pub fn download_allowed(origin: &str, url: &str) -> bool {
    let inner = url.strip_prefix("blob:").unwrap_or(url);
    if url.starts_with("data:") {
        return true;
    }
    match (Url::parse(origin), Url::parse(inner)) {
        (Ok(o), Ok(u)) => u.scheme() == "https" && u.username().is_empty() && u.origin() == o.origin(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Action::*;

    const O: &str = "https://mvl.example";
    fn c(url: &str) -> Action {
        classify(O, url)
    }

    // The same cases as AgentsPolicyTest.java.
    #[test]
    fn agents_pages_stay() {
        for u in [
            "https://mvl.example/agents",
            "https://mvl.example/agents?auth=ok",
            "https://mvl.example/agents/",
            "https://mvl.example/agents/0d6f1c1e-1111-4a4a-9b9b-123456789abc",
            "https://mvl.example/agents/settings/plugins",
            "https://MVL.example:443/agents/tasks#x",
        ] {
            assert_eq!(c(u), Stay, "{u}");
        }
    }

    #[test]
    fn rest_of_the_server_goes_to_the_browser() {
        for u in ["/", "/?open=notes", "/agentsx", "/agents-old/", "/play/empires", "/api/files/1", "/privacy.html", ""] {
            assert_eq!(c(&format!("{O}{u}")), External, "{u}");
        }
    }

    #[test]
    fn path_tricks_do_not_count_as_agents() {
        for u in ["/agents/../", "/agents/./x", "/agents/%2e%2e/", "/agents/%2E%2E/play", "/agents%2fsettings", "/agents/%5c..%5cplay", "/agents\\..\\play", "\\agents"] {
            assert_eq!(c(&format!("{O}{u}")), External, "{u}");
        }
    }

    #[test]
    fn sign_in_is_taken_over() {
        assert_eq!(c("https://mvl.example/api/auth/github/login?back=%2Fagents"), LoginGithub);
        assert_eq!(c("https://mvl.example/api/auth/google/login?back=%2Fagents"), LoginGoogle);
        assert_eq!(c("https://mvl.example/api/auth/app/start?provider=github&app=agents"), Block);
        assert_eq!(c("https://accounts.google.com/o/oauth2/v2/auth"), ProviderPage);
        assert_eq!(c("https://github.com/login/oauth/authorize"), ProviderPage);
        assert_eq!(c("https://github.com/someone/repo"), External);
    }

    #[test]
    fn other_origins_and_schemes() {
        assert_eq!(c("https://evil.example/agents"), External);
        assert_eq!(c("https://mvl.example.evil.example/agents"), External);
        assert_eq!(c("https://mvl.example:8443/agents"), External);
        assert_eq!(c("mailto:a@b.example"), External);
        assert_eq!(c("tel:+31201234567"), External);
        for u in [
            "http://mvl.example/agents",
            "https://user@mvl.example/agents",
            "https://@mvl.example/agents",
            "https:mvl.example/agents",
            "https://mvl.example/agents\n",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "intent://x#Intent;end",
            "mvlosapp://chooser",
            "tauri://localhost/",
            "ipc://localhost/notify",
            "nl.mvlos.agents:/oauth?code=x",
            "about:blank",
            "",
        ] {
            assert_eq!(c(u), Block, "{u}");
        }
    }

    #[test]
    fn a_server_that_is_not_https_never_matches() {
        assert_eq!(classify("http://mvl.example", "https://mvl.example/agents"), External);
        assert_eq!(classify("http://mvl.example", "http://mvl.example/agents"), Block);
        assert_eq!(classify("https://[2001:db8::1]:8443", "https://[2001:0DB8::0001]:8443/agents"), Stay);
    }

    #[test]
    fn frames_show_artifacts_but_no_sign_in_and_no_app_schemes() {
        for u in ["https://artifacts.example/a/r/token/", "https://mvl.example/a/r/token/", "blob:https://mvl.example/1", "about:srcdoc", "data:text/html,x"] {
            assert!(frame_allowed(O, u), "{u}");
        }
        for u in ["https://accounts.google.com/x", "https://github.com/login", "http://artifacts.example/", "tauri://localhost/", "ipc://localhost/x", "file:///etc/passwd", "https://mvl.example/api/auth/github/login"] {
            assert!(!frame_allowed(O, u), "{u}");
        }
    }

    #[test]
    fn downloads_only_from_the_server_or_its_page() {
        assert!(download_allowed(O, "https://mvl.example/api/files/1"));
        assert!(download_allowed(O, "blob:https://mvl.example/2f1c"));
        assert!(!download_allowed(O, "blob:null/2f1c"));
        assert!(!download_allowed(O, "https://evil.example/x.exe"));
        assert!(!download_allowed(O, "http://mvl.example/x"));
        assert!(!download_allowed(O, "file:///etc/passwd"));
    }
}
