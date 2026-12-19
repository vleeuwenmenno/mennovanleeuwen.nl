import UIKit
import WebKit

/// The server whose /agents the app opens: the saved one (re-validated), or the built-in default.
enum AppSettings {
    static let defaultServer = "https://mennovanleeuwen.nl"
    private static let key = "server"

    static var server: String {
        if let saved = UserDefaults.standard.string(forKey: key), case .success(let origin) = ServerURL.normalize(saved) { return origin }
        return defaultServer
    }

    static func setServer(_ origin: String?) {
        if let origin { UserDefaults.standard.set(origin, forKey: key) } else { UserDefaults.standard.removeObject(forKey: key) }
    }

    /// What "Clear cache" deletes: the caches only (HTTP, memory, the page's Cache Storage) and the
    /// service worker, never cookies or the page's storage, so the person stays signed in.
    static let cacheTypes: Set<String> = [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache, WKWebsiteDataTypeFetchCache, WKWebsiteDataTypeServiceWorkerRegistrations]

    /// Deletes what the WebView cached (see cacheTypes): for when the page seems stuck on an old or broken copy.
    @MainActor
    static func clearCache() async {
        await WKWebsiteDataStore.default().removeData(ofTypes: cacheTypes, modifiedSince: .distantPast)
    }

    static var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    /// The page's background before it has drawn (public/agents.webmanifest's dark colour, a light paper colour by day).
    static let background = UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(red: 0x0D / 255, green: 0x0F / 255, blue: 0x14 / 255, alpha: 1) : UIColor(red: 0xFF / 255, green: 0xFC / 255, blue: 0xF0 / 255, alpha: 1)
    }
}
