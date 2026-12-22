//! Checks a server address and reduces it to an https origin, like ServerUrl.java: HTTPS only
//! (`http://` is refused, not upgraded), no user name or password, a valid host (IDN to ASCII, IPv4
//! only as a plain dotted quad, bracketed IPv6) and port.

use std::net::{Ipv4Addr, Ipv6Addr};
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    Empty,
    NotHttps,
    InvalidCharacters,
    UserInfo,
    InvalidHost,
    InvalidPort,
    Invalid,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Error::Empty => "Enter your server's address, for example https://example.com.",
            Error::NotHttps => "Only https:// addresses are supported. http:// is not upgraded automatically: enter the https:// address.",
            Error::InvalidCharacters => "The address contains spaces or characters that are not allowed.",
            Error::UserInfo => "Remove the user name or password from the address. Sign in on the site instead.",
            Error::InvalidHost => "That is not a valid server name.",
            Error::InvalidPort => "The port number is not valid.",
            Error::Invalid => "That is not a valid https:// address.",
        })
    }
}

/// Invisible and direction characters that would make an address look like another one.
fn invisible(c: char) -> bool {
    matches!(c as u32, 0xAD | 0x061C | 0x180E | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x206F | 0xFEFF)
}

fn is_scheme(s: &str) -> bool {
    s.starts_with(|c: char| c.is_ascii_alphabetic()) && s.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
}

pub fn normalize(input: &str) -> Result<String, Error> {
    let s = input.trim();
    if s.is_empty() {
        return Err(Error::Empty);
    }
    if s.len() > 2048 {
        return Err(Error::Invalid);
    }
    if s.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\' || invisible(c)) {
        return Err(Error::InvalidCharacters);
    }
    let rest = if let Some((scheme, rest)) = s.split_once("://") {
        if !scheme.eq_ignore_ascii_case("https") {
            return Err(if is_scheme(scheme) { Error::NotHttps } else { Error::Invalid });
        }
        rest
    } else {
        let lower = s.to_lowercase();
        if lower.starts_with("http:") || lower.starts_with("https:") {
            return Err(Error::Invalid);
        }
        if let Some((before, after)) = s.split_once(':') {
            let port = &after[..after.find(['/', '?', '#']).unwrap_or(after.len())];
            let looks_like_port = !port.is_empty() && port.chars().all(|c| c.is_ascii_digit());
            if !before.is_empty() && !s.starts_with('[') && !looks_like_port {
                return Err(Error::NotHttps);
            }
        }
        s
    };
    let authority = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    if authority.contains('@') {
        return Err(Error::UserInfo);
    }
    let (host, port) = if authority.starts_with('[') {
        let close = authority.find(']').ok_or(Error::InvalidHost)?;
        authority[1..close].parse::<Ipv6Addr>().map_err(|_| Error::InvalidHost)?;
        let after = &authority[close + 1..];
        if !after.is_empty() && !after.starts_with(':') {
            return Err(Error::InvalidHost);
        }
        (authority[..=close].to_string(), after.strip_prefix(':'))
    } else {
        let (host, port) = match authority.rsplit_once(':') {
            Some((h, p)) => (h, Some(p)),
            None => (authority, None),
        };
        (check_name(host)?, port)
    };
    let mut origin = format!("https://{host}");
    if let Some(port) = port {
        if port.is_empty() || port.len() > 5 || !port.chars().all(|c| c.is_ascii_digit()) {
            return Err(Error::InvalidPort);
        }
        match port.parse::<u16>() {
            Ok(n) if n != 0 => origin += &format!(":{n}"),
            _ => return Err(Error::InvalidPort),
        }
    }
    // Written as the browser writes it (ASCII host, canonical IPv6, no default port).
    let origin = Url::parse(&origin).map_err(|_| Error::InvalidHost)?.origin();
    Ok(origin.ascii_serialization())
}

fn check_name(host: &str) -> Result<String, Error> {
    if host.is_empty() || host.contains(['%', ':', '[', ']']) {
        return Err(Error::InvalidHost);
    }
    // Browsers read a numeric (or hex) last label as IPv4, in shorthand forms too.
    let numeric = |l: &str| l.chars().all(|c| c.is_ascii_digit()) || l.to_lowercase().strip_prefix("0x").is_some_and(|h| h.chars().all(|c| c.is_ascii_hexdigit()));
    if host.rsplit('.').next().is_some_and(|l| !l.is_empty() && numeric(l)) {
        return host.parse::<Ipv4Addr>().map(|ip| ip.to_string()).map_err(|_| Error::InvalidHost);
    }
    let ascii = Url::parse(&format!("https://{host}/")).ok().and_then(|u| u.host_str().map(str::to_string)).ok_or(Error::InvalidHost)?;
    let label = |l: &str| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if ascii.len() > 253 || !ascii.split('.').all(label) || ascii.parse::<Ipv4Addr>().is_ok() {
        return Err(Error::InvalidHost);
    }
    Ok(ascii)
}

#[cfg(test)]
mod tests {
    use super::{normalize, Error::*};

    fn accepts(input: &str, origin: &str) {
        assert_eq!(normalize(input).as_deref(), Ok(origin), "{input}");
    }
    fn rejects(input: &str, e: super::Error) {
        assert_eq!(normalize(input), Err(e), "{input}");
    }

    // The same cases as ServerUrlTest.java.
    #[test]
    fn normalizes_to_origin() {
        for i in ["https://example.com", "https://example.com/", "https://example.com/some/path?q=1#frag", "https://example.com?x", "https://example.com#x", "  https://example.com  ", "\thttps://example.com\t\n", "HTTPS://Example.COM", "example.com", "example.com/path", "https://example.com:443"] {
            accepts(i, "https://example.com");
        }
        accepts("HtTpS://os.Example.com/", "https://os.example.com");
    }

    #[test]
    fn ports() {
        accepts("example.com:8443", "https://example.com:8443");
        accepts("example.com:8443/x", "https://example.com:8443");
        accepts("https://example.com:1", "https://example.com:1");
        accepts("https://example.com:65535", "https://example.com:65535");
        for p in ["0", "65536", "", "12a", "123456", "-1"] {
            rejects(&format!("https://example.com:{p}"), InvalidPort);
        }
    }

    #[test]
    fn other_schemes_and_user_info() {
        for i in ["http://example.com", "HTTP://example.com", "ftp://example.com", "javascript:alert(1)", "file:///etc/passwd", "intent://x#Intent;end"] {
            rejects(i, NotHttps);
        }
        for i in ["https:example.com", "http:example.com", "://example.com"] {
            rejects(i, Invalid);
        }
        for i in ["https://user@x.com", "https://user:pass@x.com", "https://x.com@evil.com", "user@x.com"] {
            rejects(i, UserInfo);
        }
    }

    #[test]
    fn whitespace_and_control_characters() {
        rejects("", Empty);
        rejects("   ", Empty);
        for i in ["https://exa mple.com", "https://example.com\n.evil", "https://exa\0mple.com", "https://exa\u{7f}mple.com", "https://exa\u{85}mple.com", "https://exa\u{a0}mple.com", "https://exa\u{200b}mple.com", "https://exa\u{202e}mple.com", "https://example.com\\@evil.com"] {
            rejects(i, InvalidCharacters);
        }
    }

    #[test]
    fn bad_hosts() {
        let long = format!("https://{}.com", "a".repeat(64));
        for i in ["https://", "https:///path", "https://:443", "https://exa_mple.com", "https://-example.com", "https://example-.com", "https://example..com", "https://example.com.", "https://.example.com", "https://exa%41mple.com", "https://exa<mple.com", "https://exa\"mple.com", "https://a:b:c", &long] {
            rejects(i, InvalidHost);
        }
    }

    #[test]
    fn international_hosts() {
        accepts("https://bücher.example", "https://xn--bcher-kva.example");
        accepts("https://BÜCHER.example/pfad", "https://xn--bcher-kva.example");
        accepts("münchen.de:8443", "https://xn--mnchen-3ya.de:8443");
        accepts("https://xn--bcher-kva.example", "https://xn--bcher-kva.example");
    }

    #[test]
    fn ip_addresses() {
        accepts("https://192.168.1.10", "https://192.168.1.10");
        accepts("https://10.0.0.1:8443", "https://10.0.0.1:8443");
        for i in ["256.1.1.1", "127.1", "0x7f.0.0.1", "010.0.0.1", "2130706433", "1.2.3.4.5", "example.0x10", "[::1", "[1:2:3]", "[1::2::3]", "[fe80::1%25eth0]", "[12345::1]", "[::1]x", "[1:2:3:4:5:6:7:8:9]", "[:1:2:3:4:5:6:7]", "::1"] {
            rejects(&format!("https://{i}"), InvalidHost);
        }
        accepts("https://[::1]", "https://[::1]");
        accepts("https://[2001:DB8::1]:8443/x", "https://[2001:db8::1]:8443");
        accepts("[2001:db8::1]", "https://[2001:db8::1]");
        accepts("https://[::ffff:192.168.0.1]", "https://[::ffff:c0a8:1]");
        accepts("https://[1:2:3:4:5:6:7:8]", "https://[1:2:3:4:5:6:7:8]");
    }
}
