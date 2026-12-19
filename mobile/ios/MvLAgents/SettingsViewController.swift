import UIKit

/// The server whose Agents the app opens. Reached from the home screen icon's quick action
/// ("Server settings") and from the "can't reach the server" screen. Changing the server signs the
/// app out of the old one and deletes what the WebView kept for it first, like the Android app.
/// Reload and Clear cache are here too, for when the page itself doesn't load.
final class SettingsViewController: UITableViewController, UITextFieldDelegate {
    private let current: String
    private let onOpen: (String) -> Void
    private let field = UITextField()
    private var busy = false

    init(current: String, onOpen: @escaping (String) -> Void) {
        self.current = current
        self.onOpen = onOpen
        super.init(style: .insetGrouped)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Server settings"
        navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "Open", primaryAction: UIAction { [weak self] _ in self?.save() })
        field.text = current
        field.placeholder = "https://example.com"
        field.keyboardType = .URL
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.returnKeyType = .go
        field.clearButtonMode = .whileEditing
        field.font = .preferredFont(forTextStyle: .body)
        field.adjustsFontForContentSizeCategory = true
        field.delegate = self
    }

    // 0: the address, 1: reload and clear cache, 2: sign out.
    override func numberOfSections(in tableView: UITableView) -> Int { 3 }
    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { section == 1 ? 2 : 1 }

    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        switch section {
        case 0: return "Server address"
        case 1: return "If the page won't load"
        default: return nil
        }
    }

    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
        switch section {
        case 0: return "Agents runs on your MvL OS server and opens inside the app. Signing in with GitHub or Google opens a sign-in sheet and comes back here. The page gets no access to the phone beyond what a website has, and the microphone only for dictation, when you allow it. Default: \(AppSettings.defaultServer). Version \(AppSettings.version)."
        case 1: return "Clear cache deletes the copy of the page the app keeps (its cache and service worker) and loads it again from the server. You stay signed in, and your settings stay."
        default: return "Signs the app out of \(current) and deletes everything it kept for it (cookies, saved data, cache). A server you entered is forgotten. Safari is not affected."
        }
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell()
        if indexPath.section == 0 {
            field.translatesAutoresizingMaskIntoConstraints = false
            cell.contentView.addSubview(field)
            NSLayoutConstraint.activate([
                field.leadingAnchor.constraint(equalTo: cell.contentView.layoutMarginsGuide.leadingAnchor),
                field.trailingAnchor.constraint(equalTo: cell.contentView.layoutMarginsGuide.trailingAnchor),
                field.topAnchor.constraint(equalTo: cell.contentView.topAnchor),
                field.bottomAnchor.constraint(equalTo: cell.contentView.bottomAnchor),
                field.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            ])
            cell.selectionStyle = .none
        } else if indexPath.section == 1 {
            var content = cell.defaultContentConfiguration()
            content.text = indexPath.row == 0 ? "Reload" : "Clear cache"
            content.textProperties.color = .tintColor
            cell.contentConfiguration = content
        } else {
            var content = cell.defaultContentConfiguration()
            content.text = "Sign out and clear data"
            content.textProperties.color = .systemRed
            cell.contentConfiguration = content
        }
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        guard indexPath.section > 0, !busy else { return }
        if indexPath.section == 1 {
            if indexPath.row == 0 {
                dismiss(animated: true) { self.onOpen(self.current) }
            } else {
                clearCache()
            }
            return
        }
        let alert = UIAlertController(title: "Sign out of \(current)?", message: "The app signs out and deletes what it kept for this server. Safari is not affected.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Sign out", style: .destructive) { [weak self] _ in self?.reset(then: nil) })
        present(alert, animated: true)
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        save()
        return false
    }

    private func save() {
        guard !busy else { return }
        switch ServerURL.normalize(field.text) {
        case .failure(let failure):
            say("Not a server address", failure.message)
        case .success(let origin):
            field.text = origin
            if origin == current {
                dismiss(animated: true) { self.onOpen(origin) }
                return
            }
            let alert = UIAlertController(title: "Switch to \(origin)?", message: "The app signs out of \(current) and deletes what it kept for it before opening the new server. Safari is not affected.", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
            alert.addAction(UIAlertAction(title: "Switch", style: .default) { [weak self] _ in self?.reset(then: origin) })
            present(alert, animated: true)
        }
    }

    /// Deletes the WebView's caches and service worker (not cookies or storage), then opens the server again.
    private func clearCache() {
        let alert = UIAlertController(title: "Clear the cache?", message: "The app deletes the copy of the page it keeps and loads it again from \(current). You stay signed in.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Clear cache", style: .default) { [weak self] _ in
            guard let self else { return }
            self.busy = true
            Task { @MainActor in
                await AppSettings.clearCache()
                self.busy = false
                self.dismiss(animated: true) { self.onOpen(self.current) }
            }
        })
        present(alert, animated: true)
    }

    /// Signs out of the current server and deletes the WebView's data, then opens `next` (nil: the default server).
    private func reset(then next: String?) {
        busy = true
        let old = current
        Task { @MainActor in
            // Best effort on the server (it may be unreachable); the app's data goes either way.
            _ = await AppLogin.reset(origin: old)
            AppSettings.setServer(next == AppSettings.defaultServer ? nil : next)
            let server = AppSettings.server
            self.busy = false
            self.dismiss(animated: true) { self.onOpen(server) }
        }
    }

    private func say(_ title: String, _ body: String) {
        let alert = UIAlertController(title: title, message: body, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        present(alert, animated: true)
    }
}
