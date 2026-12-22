//! Signing in through the system browser (server/appLogin.ts on the server), the same protocol as
//! the phone apps: a random verifier and state kept in memory for one sign-in, the browser at
//! /api/auth/app/start?…&app=agents, the server's one-time code back on nl.mvlos.agents:/oauth,
//! and the app itself (not its web view) redeeming code and verifier for session cookies, which it
//! checks and rebuilds. The code and verifier never reach the page.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::time::{Duration, Instant};

pub const SCHEME: &str = "nl.mvlos.agents";
const CLIENT: &str = "agents";
/// server/appLogin.ts APP_LOGIN_VERSION
const PROTOCOL_VERSION: i64 = 2;
const COOKIES: [&str; 3] = ["mvlos_sid", "mvlos_uid", "mvlos_login"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Support {
    Supported,
    OldServer,
    NotConfigured,
    ProviderOff,
    ServerError,
    Unreachable,
}

pub struct Pending {
    state: String,
    pub verifier: String,
    pub origin: String,
    created: Instant,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Code(String),
    Refused { error: String, reason: Option<String> },
    Invalid,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionCookie {
    pub name: String,
    pub value: String,
    pub max_age: Option<i64>,
    pub http_only: bool,
}

fn random(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    getrandom::fill(&mut b).expect("no secure random bytes");
    URL_SAFE_NO_PAD.encode(b)
}

/// base64url(SHA-256(verifier + "\n" + origin)): bound to the server, which checks it with its own PUBLIC_URL.
fn challenge(verifier: &str, origin: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(format!("{verifier}\n{origin}")))
}

pub fn begin(origin: &str, provider: &str) -> (Pending, String) {
    let p = Pending { state: random(16), verifier: random(32), origin: origin.into(), created: Instant::now() };
    let url = format!("{origin}/api/auth/app/start?provider={provider}&challenge={}&state={}&app={CLIENT}", challenge(&p.verifier, origin), p.state);
    (p, url)
}

impl Pending {
    pub fn live(&self) -> bool {
        self.created.elapsed() < Duration::from_secs(600)
    }

    /// Exactly nl.mvlos.agents:/oauth (no host, no fragment) with this state and one code or one known error.
    pub fn parse(&self, redirect: &str) -> Outcome {
        let Some(query) = redirect.strip_prefix("nl.mvlos.agents:/oauth?").filter(|q| !q.contains('#')) else {
            return Outcome::Invalid;
        };
        let mut params = HashMap::new();
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            // Each parameter at most once.
            if params.insert(k.into_owned(), v.into_owned()).is_some() {
                return Outcome::Invalid;
            }
        }
        if params.get("state") != Some(&self.state) {
            return Outcome::Invalid;
        }
        match (params.remove("code"), params.remove("error"), params.remove("reason")) {
            (Some(code), None, None) if code.len() == 43 && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') => Outcome::Code(code),
            (None, Some(error), reason) if ["closed", "full", "banned", "denied", "off", "error"].contains(&error.as_str()) && reason.as_ref().is_none_or(|r| r.chars().count() <= 200) => {
                Outcome::Refused { error, reason }
            }
            _ => Outcome::Invalid,
        }
    }
}

pub fn refusal(error: &str, reason: Option<&str>) -> String {
    match (error, reason) {
        ("closed", _) => "Sign-up is closed on this server right now, so no account was made. Existing accounts can still sign in.".into(),
        ("full", _) => "This server has room for a limited number of accounts and they are all taken, so no account was made.".into(),
        ("banned", Some(r)) => format!("The admin blocked this account: {r}"),
        ("banned", None) => "The admin blocked this account from signing in.".into(),
        ("denied", _) => "Access was not granted.".into(),
        ("off", _) => "This server has not set up that sign-in method.".into(),
        _ => "The sign-in did not complete. Try again.".into(),
    }
}

/// Never follows redirects, keeps no cookies, https only, with the system's certificates.
fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .max_redirects(0)
        .max_redirects_will_error(false)
        .https_only(true)
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(12)))
        .tls_config(ureq::tls::TlsConfig::builder().root_certs(ureq::tls::RootCerts::PlatformVerifier).build())
        .build()
        .into()
}

/// GET /api/auth/app: whether this server signs in MvL Agents with this provider.
pub fn support(origin: &str, provider: &str) -> Support {
    let Ok(mut res) = agent().get(format!("{origin}/api/auth/app")).header("Accept", "application/json").call() else {
        return Support::Unreachable;
    };
    let status = res.status().as_u16();
    if status >= 500 {
        return Support::ServerError;
    }
    let body = res.body_mut().with_config().limit(16 * 1024).read_to_string().ok().and_then(|s| serde_json::from_str::<Value>(&s).ok());
    match body {
        Some(body) if status == 200 => judge(&body, origin, provider),
        _ => Support::OldServer,
    }
}

fn judge(body: &Value, origin: &str, provider: &str) -> Support {
    let version = body["app"].as_i64().unwrap_or(-1);
    if version == 0 {
        return Support::NotConfigured;
    }
    if version < PROTOCOL_VERSION {
        return Support::OldServer;
    }
    if body["origin"].as_str() != Some(origin) {
        return Support::NotConfigured;
    }
    // A server that doesn't know this app's redirect would send the code to MvL OS's.
    if !body["clients"].as_array().is_some_and(|c| c.iter().any(|v| v == CLIENT)) {
        return Support::OldServer;
    }
    if body["providers"][provider] != Value::Bool(true) {
        return Support::ProviderOff;
    }
    Support::Supported
}

/// POST /api/auth/app/redeem. `cookie`: what the web view had for this server, so the server ends that old session.
pub fn redeem(origin: &str, code: &str, verifier: &str, cookie: &str) -> Option<Vec<SessionCookie>> {
    let mut req = agent().post(format!("{origin}/api/auth/app/redeem")).header("Content-Type", "application/json").header("X-MvL-App-Redeem", "1");
    if !cookie.is_empty() {
        req = req.header("Cookie", cookie);
    }
    let res = req.send(serde_json::json!({ "code": code, "verifier": verifier }).to_string()).ok()?;
    if res.status().as_u16() != 200 {
        return None;
    }
    let set: Vec<&str> = res.headers().get_all("set-cookie").iter().map(|v| v.to_str()).collect::<Result<_, _>>().ok()?;
    valid_cookies(&set)
}

/// Signs the app's session out on the server (best effort), before the app forgets it.
pub fn sign_out(origin: &str, cookie: &str) -> bool {
    let res = agent().post(format!("{origin}/api/auth/logout")).header("Cookie", cookie).header("Origin", origin).send_empty();
    res.is_ok_and(|r| r.status().as_u16() == 200)
}

/// Checks the Set-Cookie headers of a redeem: only MvL OS's own cookies, each once; every attribute
/// known and once; Secure and Path=/ required, no Domain, the session cookie HttpOnly. The app
/// installs cookies it builds from these parts, never the headers as received.
pub fn valid_cookies(set: &[&str]) -> Option<Vec<SessionCookie>> {
    let mut out: Vec<SessionCookie> = Vec::new();
    for header in set {
        let mut parts = header.split(';');
        let (name, value) = parts.next()?.split_once('=')?;
        let (name, value) = (name.trim(), value.trim());
        let value_ok = (1..=512).contains(&value.len()) && value.chars().all(|c| c.is_ascii_alphanumeric() || "%._~-".contains(c));
        if !COOKIES.contains(&name) || out.iter().any(|c| c.name == name) || !value_ok {
            return None;
        }
        let mut attrs: HashMap<String, &str> = HashMap::new();
        for part in parts {
            let (k, v) = part.split_once('=').unwrap_or((part, ""));
            let k = k.trim().to_ascii_lowercase();
            if !["path", "secure", "httponly", "max-age", "samesite", "expires"].contains(&k.as_str()) || attrs.insert(k, v.trim()).is_some() {
                return None;
            }
        }
        let http_only = attrs.contains_key("httponly");
        if attrs.get("path") != Some(&"/") || !attrs.contains_key("secure") || (name == "mvlos_sid" && !http_only) {
            return None;
        }
        let max_age = match attrs.get("max-age") {
            Some(v) if v.len() <= 9 && v.chars().all(|c| c.is_ascii_digit()) => Some(v.parse().ok()?),
            Some(_) => return None,
            None => None,
        };
        out.push(SessionCookie { name: name.into(), value: value.into(), max_age, http_only });
    }
    let has = |n: &str| out.iter().any(|c| c.name == n);
    (has("mvlos_sid") && has("mvlos_uid")).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SID: &str = "mvlos_sid=abcDEF123_-; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure";
    const UID: &str = "mvlos_uid=5; Path=/; Max-Age=2592000; SameSite=Lax; Secure";
    const LOGIN: &str = "mvlos_login=bob; Path=/; Max-Age=2592000; SameSite=Lax; Secure";

    // The same cases as CloudLoginCookiesTest.java.
    #[test]
    fn accepts_the_servers_session_cookies() {
        let all = valid_cookies(&[SID, UID, LOGIN]).unwrap();
        assert_eq!(all[0], SessionCookie { name: "mvlos_sid".into(), value: "abcDEF123_-".into(), max_age: Some(2592000), http_only: true });
        assert!(!all[1].http_only);
    }

    #[test]
    fn refuses_any_other_cookies() {
        let changed = |from: &str, to: &str| SID.replace(from, to);
        let with = |extra: &str| format!("{SID}{extra}");
        assert!(valid_cookies(&[]).is_none());
        assert!(valid_cookies(&[UID, LOGIN]).is_none());
        for sid in [
            changed("; HttpOnly", ""),
            changed("; Secure", ""),
            changed("Path=/", "Path=/api"),
            with("; Domain=example.com"),
            with("; Domain =example.com"),
            with("; DOMAIN=example.com"),
            with("; Path=/api"),
            with("; Partitioned"),
            changed("2592000", "-1"),
        ] {
            assert!(valid_cookies(&[&sid, UID]).is_none(), "{sid}");
        }
        assert!(valid_cookies(&[SID, UID, "other=1; Path=/; Secure"]).is_none());
        assert!(valid_cookies(&[SID, "mvlos_uid=5 6; Path=/; Secure"]).is_none());
        assert!(valid_cookies(&[SID, UID, UID]).is_none());
    }

    #[test]
    fn the_challenge_is_bound_to_the_server() {
        // As server/appLogin.ts appChallenge makes it.
        assert_eq!(challenge("v", "https://mvl.example"), "c9vYFx0Oq9K0kZr4QvVFNb_TI7VU3ma_IMrzTJE2wUA");
        assert_ne!(challenge("v", "https://mvl.example"), challenge("v", "https://evil.example"));
        let (p, url) = begin("https://mvl.example", "github");
        assert_eq!(p.verifier.len(), 43);
        assert!(url.starts_with("https://mvl.example/api/auth/app/start?provider=github&challenge=") && url.ends_with(&format!("&state={}&app=agents", p.state)));
        assert!(!url.contains(&p.verifier));
    }

    #[test]
    fn only_the_exact_redirect_with_our_state() {
        let (p, _) = begin("https://mvl.example", "github");
        let (s, code) = (p.state.clone(), "a".repeat(43));
        assert_eq!(p.parse(&format!("nl.mvlos.agents:/oauth?code={code}&state={s}")), Outcome::Code(code.clone()));
        assert_eq!(p.parse(&format!("nl.mvlos.agents:/oauth?error=banned&reason=too+loud&state={s}")), Outcome::Refused { error: "banned".into(), reason: Some("too loud".into()) });
        for bad in [
            format!("nl.mvlos.agents:/oauth?code={code}&state=other"),
            format!("nl.mvlos.agents:/oauth?code={code}"),
            format!("nl.mvlos.agents:/oauth?code={code}&code={code}&state={s}"),
            format!("nl.mvlos.agents:/oauth?code={code}&error=denied&state={s}"),
            format!("nl.mvlos.agents:/oauth?code=short&state={s}"),
            format!("nl.mvlos.agents:/oauth?error=nope&state={s}"),
            format!("nl.mvlos.agents:/oauth?code={code}&state={s}#x"),
            format!("nl.mvlos.agents://host/oauth?code={code}&state={s}"),
            format!("nl.mvlos.agents:/other?code={code}&state={s}"),
            format!("nl.mvlos.experiment:/oauth?code={code}&state={s}"),
        ] {
            assert_eq!(p.parse(&bad), Outcome::Invalid, "{bad}");
        }
    }

    #[test]
    fn judges_the_servers_answer() {
        let o = "https://mvl.example";
        let ok = serde_json::json!({ "app": 2, "origin": o, "clients": ["experiment", "agents"], "providers": { "github": true, "google": false } });
        assert_eq!(judge(&ok, o, "github"), Support::Supported);
        assert_eq!(judge(&ok, o, "google"), Support::ProviderOff);
        assert_eq!(judge(&ok, "https://other.example", "github"), Support::NotConfigured);
        assert_eq!(judge(&serde_json::json!({ "app": 0 }), o, "github"), Support::NotConfigured);
        assert_eq!(judge(&serde_json::json!({ "app": 1, "origin": o }), o, "github"), Support::OldServer);
        assert_eq!(judge(&serde_json::json!({ "app": 2, "origin": o, "clients": ["experiment"], "providers": { "github": true } }), o, "github"), Support::OldServer);
        assert_eq!(judge(&serde_json::json!({ "error": "x" }), o, "github"), Support::OldServer);
    }
}
