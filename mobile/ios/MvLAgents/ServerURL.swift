import Foundation

/// Checks a server address the person typed and reduces it to an HTTPS origin, like the Android
/// app's ServerUrl.java: HTTPS only (`http://` is refused, not upgraded), no user name or password,
/// a valid host name (ASCII; IPv4 only as a plain dotted quad; bracketed IPv6 written as browsers
/// write it) and port. Only the origin is kept. Plain Foundation, so it can be tested anywhere.
enum ServerURL {
    enum Failure: Error, Equatable {
        case empty, notHTTPS, invalidCharacters, userInfo, invalidHost, invalidPort, invalid

        var message: String {
            switch self {
            case .empty: return "Enter your server's address, for example https://example.com."
            case .notHTTPS: return "Only https:// addresses are supported. http:// is not upgraded automatically: enter the https:// address."
            case .invalidCharacters: return "The address contains spaces or characters that are not allowed."
            case .userInfo: return "Remove the user name or password from the address. Sign in on the site instead."
            case .invalidHost: return "That is not a valid server name. Names with accents need their xn-- form."
            case .invalidPort: return "The port number is not valid."
            case .invalid: return "That is not a valid https:// address."
            }
        }
    }

    private static let maxInput = 2048

    /// `https://host[:port]`, or why not. Input without a scheme gets `https://`.
    static func normalize(_ input: String?) -> Result<String, Failure> {
        guard let input else { return .failure(.empty) }
        let s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return .failure(.empty) }
        if s.count > maxInput { return .failure(.invalid) }
        for scalar in s.unicodeScalars {
            let v = scalar.value
            if v <= 0x20 || (0x7F...0x9F).contains(v) || scalar == "\\" || v > 0x7E
                || scalar.properties.isWhitespace || scalar.properties.generalCategory == .format {
                // Non-ASCII hosts would need IDNA, which Foundation doesn't offer: the xn-- form works.
                return .failure(.invalidCharacters)
            }
        }
        var rest: Substring
        if let sep = s.range(of: "://") {
            let scheme = s[s.startIndex..<sep.lowerBound]
            if scheme.lowercased() == "https" {
                rest = s[sep.upperBound...]
            } else if scheme.lowercased() == "http" || matches(String(scheme), "^[A-Za-z][A-Za-z0-9+.-]*$") {
                return .failure(.notHTTPS)
            } else {
                return .failure(.invalid)
            }
        } else {
            let lower = s.lowercased()
            if lower.hasPrefix("http:") || lower.hasPrefix("https:") { return .failure(.invalid) }
            if let colon = s.firstIndex(of: ":"), colon != s.startIndex, !s.hasPrefix("["), !looksLikePort(s, colon) {
                return .failure(.notHTTPS)
            }
            rest = Substring(s)
        }
        if let end = rest.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) { rest = rest[rest.startIndex..<end] }
        let authority = String(rest)
        if authority.contains("@") { return .failure(.userInfo) }
        if authority.isEmpty { return .failure(.invalidHost) }
        var host: String
        var port: String?
        if authority.hasPrefix("[") {
            guard let close = authority.firstIndex(of: "]") else { return .failure(.invalidHost) }
            let literal = authority[authority.index(after: authority.startIndex)..<close].lowercased()
            guard isIPv6(literal) else { return .failure(.invalidHost) }
            host = "[" + canonicalIPv6(literal) + "]"
            let after = authority[authority.index(after: close)...]
            if !after.isEmpty {
                guard after.hasPrefix(":") else { return .failure(.invalidHost) }
                port = String(after.dropFirst())
            }
        } else {
            var rawHost = authority
            if let colon = authority.lastIndex(of: ":") {
                rawHost = String(authority[authority.startIndex..<colon])
                port = String(authority[authority.index(after: colon)...])
            }
            if rawHost.isEmpty || rawHost.contains(":") || rawHost.contains("[") || rawHost.contains("]") { return .failure(.invalidHost) }
            guard let ascii = asciiHost(rawHost) else { return .failure(.invalidHost) }
            host = ascii
        }
        var suffix = ""
        if let port {
            guard matches(port, "^[0-9]{1,5}$"), let n = Int(port), (1...65535).contains(n) else { return .failure(.invalidPort) }
            if n != 443 { suffix = ":\(n)" }
        }
        return .success("https://" + host + suffix)
    }

    private static func matches(_ s: String, _ pattern: String) -> Bool {
        s.range(of: pattern, options: .regularExpression) != nil
    }

    private static func looksLikePort(_ s: String, _ colon: String.Index) -> Bool {
        var i = s.index(after: colon)
        var digits = 0
        while i < s.endIndex, let a = s[i].asciiValue, (48...57).contains(a) {
            i = s.index(after: i)
            digits += 1
        }
        return digits > 0 && (i == s.endIndex || "/?#".contains(s[i]))
    }

    /// Lower-case ASCII host name with valid labels, or nil.
    static func asciiHost(_ raw: String) -> String? {
        let ascii = raw.lowercased()
        if ascii.isEmpty || ascii.count > 253 { return nil }
        let labels = ascii.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        for label in labels {
            if label.isEmpty || label.count > 63 || label.hasPrefix("-") || label.hasSuffix("-") { return nil }
            if !matches(label, "^[a-z0-9-]+$") { return nil }
        }
        // Browsers read a numeric (or hex) last label as IPv4, in shorthand forms too: only plain dotted quads.
        let last = labels[labels.count - 1]
        if matches(last, "^[0-9]+$") || matches(last, "^0x[0-9a-f]*$") { return isDottedQuad(labels) ? ascii : nil }
        return ascii
    }

    private static func isDottedQuad(_ parts: [String]) -> Bool {
        guard parts.count == 4 else { return false }
        for p in parts {
            guard matches(p, "^[0-9]{1,3}$"), !(p.count > 1 && p.hasPrefix("0")), let n = Int(p), n <= 255 else { return false }
        }
        return true
    }

    /// Lower-case IPv6 literal without brackets or zone id; an embedded IPv4 tail allowed.
    static func isIPv6(_ s: String) -> Bool {
        if s.isEmpty || !matches(s, "^[0-9a-f:.]+$") { return false }
        let ranges = s.occurrences(of: "::")
        if ranges.count > 1 { return false }
        let hasDouble = ranges.count == 1
        let parts = s.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        var groups = 0
        for (i, part) in parts.enumerated() {
            if part.isEmpty {
                if !hasDouble { return false }
                continue
            }
            if part.contains(".") {
                if i != parts.count - 1 || !isDottedQuad(part.split(separator: ".", omittingEmptySubsequences: false).map(String.init)) { return false }
                groups += 2
            } else {
                if part.count > 4 { return false }
                groups += 1
            }
        }
        if s.hasPrefix(":") && !s.hasPrefix("::") { return false }
        if s.hasSuffix(":") && !s.hasSuffix("::") { return false }
        return hasDouble ? groups < 8 : groups == 8
    }

    /// A valid IPv6 literal as the WHATWG URL serializer writes it.
    static func canonicalIPv6(_ literal: String) -> String {
        let s = literal.lowercased()
        var pieces = [Int](repeating: 0, count: 8)
        var head = s
        var tail = ""
        if let dc = s.range(of: "::") {
            head = String(s[s.startIndex..<dc.lowerBound])
            tail = String(s[dc.upperBound...])
        }
        let h = groups(head), t = groups(tail)
        for (i, g) in h.enumerated() { pieces[i] = g }
        for (i, g) in t.enumerated() { pieces[8 - t.count + i] = g }
        var bestStart = -1, bestLen = 1, i = 0
        while i < 8 {
            if pieces[i] != 0 { i += 1; continue }
            var j = i
            while j < 8 && pieces[j] == 0 { j += 1 }
            if j - i > bestLen { bestStart = i; bestLen = j - i }
            i = j
        }
        var out = ""
        i = 0
        while i < 8 {
            if i == bestStart {
                out += i == 0 ? "::" : ":"
                i += bestLen
                continue
            }
            out += String(pieces[i], radix: 16)
            if i < 7 { out += ":" }
            i += 1
        }
        return out
    }

    private static func groups(_ part: String) -> [Int] {
        if part.isEmpty { return [] }
        var out: [Int] = []
        for g in part.split(separator: ":", omittingEmptySubsequences: false) {
            if g.contains(".") {
                let q = g.split(separator: ".").compactMap { Int($0) }
                out.append((q[0] << 8) | q[1])
                out.append((q[2] << 8) | q[3])
            } else {
                out.append(Int(g, radix: 16) ?? 0)
            }
        }
        return out
    }
}

private extension String {
    /// Every place `needle` starts, overlapping ones too (":::" holds "::" twice).
    func occurrences(of needle: String) -> [Range<String.Index>] {
        var result: [Range<String.Index>] = []
        var start = startIndex
        while start < endIndex, let r = range(of: needle, range: start..<endIndex) {
            result.append(r)
            start = index(after: r.lowerBound)
        }
        return result
    }
}
