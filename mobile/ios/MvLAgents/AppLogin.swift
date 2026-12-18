import CryptoKit
import Foundation
import Security
import WebKit

/// Signing in through the system (server/appLogin.ts on the server), the same protocol as the
/// Android app: a random PKCE verifier and state kept in memory for one sign-in, the system's
/// sign-in sheet (ASWebAuthenticationSession, which shares Safari's cookies) at
/// /api/auth/app/start?…&app=agents, the server's one-time code back on nl.mvlos.agents:/oauth,
/// and the app itself (not its WebView) redeeming code and verifier for session cookies, which it
/// checks and puts into the WebView's cookie store. GitHub's and Google's pages never load in the
/// app's WebView, and the code and verifier never reach the page.
enum AppLogin {
    /// The app's redirect scheme and its name on the server's fixed list (server/auth.ts APP_REDIRECTS).
    static let scheme = "nl.mvlos.agents"
    static let client = "agents"
    /// The protocol version this app speaks (server/appLogin.ts APP_LOGIN_VERSION).
    static let protocolVersion = 2
    private static let cookieNames: Set<String> = ["mvlos_sid", "mvlos_uid", "mvlos_login"]

    enum Support { case supported, oldServer, notConfigured, providerOff, serverError, unreachable }

    struct Pending {
        let state: String
        let verifier: String
        let origin: String
        let provider: String
        let created = Date()
        var live: Bool { Date().timeIntervalSince(created) < 600 }
    }

    enum Outcome: Equatable {
        case code(String)
        case refused(error: String, reason: String?)
        case invalid
    }

    static func random(_ bytes: Int) -> String {
        var b = [UInt8](repeating: 0, count: bytes)
        if SecRandomCopyBytes(kSecRandomDefault, bytes, &b) != errSecSuccess {
            // Never fall back to anything weaker: no sign-in without good randomness.
            fatalError("no secure random bytes")
        }
        return base64url(Data(b))
    }

    static func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    /// base64url(SHA-256(verifier + "\n" + origin)): bound to the server, which checks it with its own PUBLIC_URL.
    static func challenge(verifier: String, origin: String) -> String {
        base64url(Data(SHA256.hash(data: Data("\(verifier)\n\(origin)".utf8))))
    }

    static func begin(origin: String, provider: String) -> (Pending, URL)? {
        let p = Pending(state: random(16), verifier: random(32), origin: origin, provider: provider)
        let url = URL(string: "\(origin)/api/auth/app/start?provider=\(provider)&challenge=\(challenge(verifier: p.verifier, origin: origin))&state=\(p.state)&app=\(client)")
        return url.map { (p, $0) }
    }

    /// Exactly nl.mvlos.agents:/oauth (no host, no fragment) with this state and one code or one known error.
    static func parse(_ url: URL, state: String) -> Outcome {
        guard url.scheme?.lowercased() == scheme, let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
              c.percentEncodedHost == nil || c.percentEncodedHost == "", c.path == "/oauth", c.fragment == nil else { return .invalid }
        let items = c.queryItems ?? []
        // Each parameter at most once.
        for k in ["state", "code", "error", "reason"] where items.filter({ $0.name == k }).count > 1 { return .invalid }
        func value(_ k: String) -> String? { items.first(where: { $0.name == k }).map { $0.value ?? "" } }
        let code = value("code"), error = value("error"), reason = value("reason")
        guard let s = value("state"), s.utf8.elementsEqual(state.utf8) else { return .invalid }
        if let code, error == nil, reason == nil, code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil { return .code(code) }
        if let error, code == nil, error.range(of: "^(closed|full|banned|denied|off|error)$", options: .regularExpression) != nil, (reason?.count ?? 0) <= 200 {
            return .refused(error: error, reason: reason)
        }
        return .invalid
    }

    /// Never follows redirects, keeps no cookies or cache of its own.
    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.timeoutIntervalForRequest = 8
        return URLSession(configuration: c, delegate: NoRedirects(), delegateQueue: nil)
    }()

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    /// GET /api/auth/app: whether this server signs in MvL Agents with this provider.
    static func support(origin: String, provider: String) async -> Support {
        guard let url = URL(string: "\(origin)/api/auth/app") else { return .unreachable }
        var req = URLRequest(url: url)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        do {
            let (data, res) = try await session.data(for: req)
            guard let http = res as? HTTPURLResponse else { return .unreachable }
            if http.statusCode >= 500 { return .serverError }
            guard http.statusCode == 200, (http.value(forHTTPHeaderField: "Content-Type") ?? "").hasPrefix("application/json"),
                  data.count <= 16 * 1024, let body = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { return .oldServer }
            let version = body["app"] as? Int ?? -1
            if version == 0 { return .notConfigured }
            if version < protocolVersion { return .oldServer }
            if body["origin"] as? String != origin { return .notConfigured }
            // A server that doesn't know this app's redirect would send the code to MvL OS's.
            guard let clients = body["clients"] as? [String], clients.contains(client) else { return .oldServer }
            guard let providers = body["providers"] as? [String: Any], providers[provider] as? Bool == true else { return .providerOff }
            return .supported
        } catch {
            return .unreachable
        }
    }

    /// POST /api/auth/app/redeem from the app itself: the session cookies, each checked, or nil.
    /// `cookie`: what the WebView had for this server, so the server ends that old session.
    static func redeem(origin: String, code: String, verifier: String, cookie: String?) async -> [HTTPCookie]? {
        guard let url = URL(string: "\(origin)/api/auth/app/redeem") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("1", forHTTPHeaderField: "X-MvL-App-Redeem")
        if let cookie, !cookie.isEmpty { req.setValue(cookie, forHTTPHeaderField: "Cookie") }
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["code": code, "verifier": verifier])
        guard let answer = try? await session.data(for: req), let http = answer.1 as? HTTPURLResponse, http.statusCode == 200 else { return nil }
        var fields: [String: String] = [:]
        for (k, v) in http.allHeaderFields { if let k = k as? String, let v = v as? String { fields[k] = v } }
        return validCookies(HTTPCookie.cookies(withResponseHeaderFields: fields, for: url), host: url.host?.lowercased() ?? "")
    }

    /// Only MvL OS's own cookies, each once, Secure, Path=/, for exactly this host (no Domain), the
    /// session one HttpOnly; nil if anything is off.
    static func validCookies(_ cookies: [HTTPCookie], host: String) -> [HTTPCookie]? {
        var seen = Set<String>()
        for c in cookies {
            guard cookieNames.contains(c.name), !seen.contains(c.name), c.isSecure, c.path == "/", c.domain.lowercased() == host, !host.isEmpty,
                  c.value.range(of: "^[A-Za-z0-9._~%+-]{1,512}$", options: .regularExpression) != nil else { return nil }
            if c.name == "mvlos_sid" && !c.isHTTPOnly { return nil }
            seen.insert(c.name)
        }
        return seen.contains("mvlos_sid") ? cookies : nil
    }

    /// The WebView's cookies for this server, as a Cookie header.
    @MainActor
    static func cookieHeader(origin: String) async -> String? {
        guard let host = URL(string: origin)?.host?.lowercased() else { return nil }
        let all = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
        let mine = all.filter { $0.domain.lowercased() == host || $0.domain.lowercased() == ".\(host)" }
        return mine.isEmpty ? nil : mine.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
    }

    /// Signs the app out of `origin` (best effort) and deletes everything the WebView kept: cookies,
    /// storage, service workers, caches. Returns whether the server confirmed the sign-out.
    @MainActor
    static func reset(origin: String) async -> Bool {
        var signedOut = false
        if let cookie = await cookieHeader(origin: origin), cookie.contains("mvlos_sid="), let url = URL(string: "\(origin)/api/auth/logout") {
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.timeoutInterval = 5
            req.setValue(cookie, forHTTPHeaderField: "Cookie")
            req.setValue(origin, forHTTPHeaderField: "Origin")
            req.httpBody = Data()
            if let answer = try? await session.data(for: req), (answer.1 as? HTTPURLResponse)?.statusCode == 200 { signedOut = true }
        }
        let store = WKWebsiteDataStore.default()
        await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        for c in await store.httpCookieStore.allCookies() { await store.httpCookieStore.deleteCookie(c) }
        return signedOut
    }
}
