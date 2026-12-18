import Foundation

/// What the app's WebView does with an address, like the Android app's CloudPolicy.java with the
/// scope `/agents`: only the configured server's exact origin (scheme, host, port), and on it only
/// /agents and the places under it, load in the app. The server's sign-in starts are taken over
/// (the provider's pages open in the system's sign-in sheet, never in the WebView), the app-login
/// start never loads in it, and everything else opens in the browser after a tap.
enum Policy {
    enum Action: Equatable {
        /// Load it in the WebView: one of the server's Agents pages.
        case stay
        /// Sign in with GitHub or Google through the system (app sign-in).
        case loginGitHub, loginGoogle
        /// A provider's sign-in page (for example linking a sign-in): never inside the app.
        case providerPage
        /// Another site, the server's other pages, mail or phone links: Safari or the system, after a tap.
        case external
        /// Refused.
        case block
    }

    static let home = "/agents"

    static func classify(origin: String, url: URL?) -> Action {
        guard let url, let o = URLComponents(string: origin), let u = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return .block }
        let scheme = (u.scheme ?? "").lowercased()
        if scheme == "mailto" || scheme == "tel" { return .external }
        guard scheme == "https", let rawHost = u.percentEncodedHost, !rawHost.isEmpty, u.percentEncodedUser == nil, u.percentEncodedPassword == nil else { return .block }
        let host = rawHost.lowercased()
        if sameOrigin(o, u) {
            let path = u.percentEncodedPath
            if path == "/api/auth/github/login" { return .loginGitHub }
            if path == "/api/auth/google/login" { return .loginGoogle }
            // The app-login start belongs in the system's sign-in sheet only.
            if path.hasPrefix("/api/auth/app/start") { return .block }
            return inScope(path) ? .stay : .external
        }
        if host == "accounts.google.com" || host.hasSuffix(".accounts.google.com") { return .providerPage }
        if host == "github.com" || host.hasSuffix(".github.com") {
            let path = u.percentEncodedPath
            if path.hasPrefix("/login") || path.hasPrefix("/session") { return .providerPage }
        }
        return .external
    }

    /// /agents or under it. Dot segments, encoded dots or slashes and backslashes never count: the
    /// browser would resolve them to somewhere else.
    static func inScope(_ path: String) -> Bool {
        let lower = path.lowercased()
        if lower.contains("/.") || lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c") || lower.contains("\\") { return false }
        return path == home || path.hasPrefix(home + "/")
    }

    static func sameOrigin(_ a: URLComponents, _ b: URLComponents) -> Bool {
        guard a.scheme?.lowercased() == "https", b.scheme?.lowercased() == "https",
              let ah = a.percentEncodedHost?.lowercased(), let bh = b.percentEncodedHost?.lowercased(), !ah.isEmpty else { return false }
        return canonicalHost(ah) == canonicalHost(bh) && (a.port ?? 443) == (b.port ?? 443)
    }

    /// Whether the page may record from the microphone (dictation): the configured server's own
    /// origin, from the main frame. WebKit asks per media type; the caller grants the microphone only.
    static func allowMicrophone(origin: String, requestProtocol: String, requestHost: String, requestPort: Int) -> Bool {
        guard let o = URLComponents(string: origin), requestProtocol.lowercased() == "https", !requestHost.isEmpty,
              !requestHost.contains(where: { "/?#@ \\".contains($0) }), (0...65535).contains(requestPort) else { return false }
        // WebKit gives an IPv6 host without brackets and port 0 for the default one.
        let host = requestHost.contains(":") && !requestHost.hasPrefix("[") ? "[\(requestHost)]" : requestHost
        guard let r = URLComponents(string: "https://\(host)\(requestPort != 0 ? ":\(requestPort)" : "")/") else { return false }
        return sameOrigin(o, r)
    }

    private static func canonicalHost(_ h: String) -> String {
        if h.hasPrefix("[") && h.hasSuffix("]") {
            let inner = String(h.dropFirst().dropLast())
            return ServerURL.isIPv6(inner) ? "[\(ServerURL.canonicalIPv6(inner))]" : h
        }
        return h
    }
}
