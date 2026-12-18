import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default", sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    static let settingsShortcut = "nl.mvlos.agents.settings"
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        let root = WebViewController()
        window.rootViewController = root
        window.makeKeyAndVisible()
        self.window = window
        if options.shortcutItem?.type == Self.settingsShortcut {
            DispatchQueue.main.async { root.showSettings() }
        }
    }

    /// The home screen icon's quick action (Info.plist UIApplicationShortcutItems).
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
        guard shortcutItem.type == Self.settingsShortcut, let root = window?.rootViewController as? WebViewController else { return completionHandler(false) }
        root.showSettings()
        completionHandler(true)
    }
}
