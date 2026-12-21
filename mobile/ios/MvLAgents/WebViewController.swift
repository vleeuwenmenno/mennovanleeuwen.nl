import AuthenticationServices
import UIKit
import WebKit

/// The server's /agents in a WKWebView, the whole app. No script message handlers, user scripts or
/// other bridge: the page gets what a website in Safari gets, plus the microphone for the
/// configured server only. Only that server's /agents loads here (Policy); everything else opens
/// in Safari after a tap.
final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, ASWebAuthenticationPresentationContextProviding {
    private var webView: AgentsWebView!
    private var bottom: NSLayoutConstraint!
    private var origin = AppSettings.server
    private let errorView = UIStackView()
    private let errorLabel = UILabel()
    private var authSession: ASWebAuthenticationSession?
    /// The sign-in under way: every new attempt or server change moves it on, so a late answer never lands.
    private var authOp = 0
    private var observations: [NSKeyValueObservation] = []
    private var statusStyle: UIStatusBarStyle = .default

    private var home: URL { URL(string: origin + Policy.home)! }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = AppSettings.background

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.dataDetectorTypes = []
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        // Lets the site recognise the app (src/os/nativeApp.ts inAgentsApp); it grants nothing.
        config.applicationNameForUserAgent = "Mobile/15E148 MvLAgentsApp/\(AppSettings.version)"

        webView = AgentsWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        // No back swipe of WebKit's: a swipe in from the left edge reaches the page, which opens its
        // sidebar drawer like a native app, or goes back a step where it has none (src/os/useEdgeSwipe.ts).
        webView.allowsBackForwardNavigationGestures = false
        // A preview would load other sites inside the app.
        webView.allowsLinkPreview = false
        webView.isOpaque = false
        webView.backgroundColor = AppSettings.background
        // The page handles the safe areas itself (viewport-fit=cover, env(safe-area-inset-*)): no inset of our own.
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        bottom = webView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bottom,
        ])
        webView.hideInputAccessory()

        // Keyboard: the web view ends right above the keyboard, so the page's layout viewport (and its
        // composer) sits there, like Android's adjustResize. WebKit's own keyboard handling (extra
        // insets and scrolling under a still full-height view) is switched off, as Capacitor does.
        for name in [UIResponder.keyboardWillShowNotification, UIResponder.keyboardWillHideNotification, UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardDidChangeFrameNotification] {
            NotificationCenter.default.removeObserver(webView!, name: name, object: nil)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardChanged(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardChanged(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)

        // The status bar follows the page: light text on a dark page, dark text on a light one.
        observations.append(webView.observe(\.themeColor, options: [.initial, .new]) { [weak self] _, _ in self?.updateStatusBar() })
        observations.append(webView.observe(\.underPageBackgroundColor, options: [.new]) { [weak self] _, _ in self?.updateStatusBar() })

        setUpErrorView()
        if #available(iOS 16.4, *) { webView.isInspectable = false }
        webView.load(URLRequest(url: home))
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { statusStyle }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        updateStatusBar()
    }

    private func updateStatusBar() {
        let color = webView.themeColor ?? webView.underPageBackgroundColor
        var style: UIStatusBarStyle = traitCollection.userInterfaceStyle == .dark ? .lightContent : .darkContent
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        if let color, color.resolvedColor(with: traitCollection).getRed(&r, green: &g, blue: &b, alpha: &a), a > 0.5 {
            style = 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5 ? .lightContent : .darkContent
        }
        if style != statusStyle {
            statusStyle = style
            setNeedsStatusBarAppearanceUpdate()
        }
    }

    @objc private func keyboardChanged(_ note: Notification) {
        guard let info = note.userInfo, let end = (info[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
        let frame = view.convert(end, from: nil)
        let overlap = note.name == UIResponder.keyboardWillHideNotification ? 0 : max(0, view.bounds.maxY - frame.minY)
        let duration = info[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25
        let curve = info[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? 7
        bottom.constant = -overlap
        UIView.animate(withDuration: duration, delay: 0, options: UIView.AnimationOptions(rawValue: curve << 16), animations: { self.view.layoutIfNeeded() }) { _ in
            // A page that fits its view (the Agents layout does) never stays scrolled by focusing an input.
            let sv = self.webView.scrollView
            if sv.contentSize.height <= sv.bounds.height + 1 && sv.contentOffset != .zero { sv.setContentOffset(.zero, animated: false) }
        }
    }

    // MARK: Server

    /// Opens another server's Agents (after the settings screen reset the old one), or reloads.
    func open(server: String) {
        origin = server
        authOp += 1
        authSession?.cancel()
        errorView.isHidden = true
        webView.load(URLRequest(url: home))
    }

    func showSettings() {
        if presentedViewController is UINavigationController { return }
        let settings = SettingsViewController(current: origin) { [weak self] server in self?.open(server: server) }
        present(UINavigationController(rootViewController: settings), animated: true)
    }

    // MARK: Navigation policy

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        let decision = Policy.classify(origin: origin, url: url)
        // Frames may show other sites, but never GitHub's or Google's sign-in.
        if let frame = action.targetFrame, !frame.isMainFrame {
            decisionHandler(decision == .providerPage ? .cancel : .allow)
            return
        }
        switch decision {
        case .stay:
            decisionHandler(.allow)
        case .loginGitHub:
            decisionHandler(.cancel)
            startLogin("github")
        case .loginGoogle:
            decisionHandler(.cancel)
            startLogin("google")
        case .providerPage:
            decisionHandler(.cancel)
            message("Use a browser for this", "GitHub's and Google's pages never open inside the app. Linking another sign-in or connecting Google Calendar needs a browser: open \(origin) in Safari, sign in there and do it there. It then applies here too.")
        case .external:
            decisionHandler(.cancel)
            // Only what the person tapped; redirects and scripts don't open other apps.
            if action.navigationType == .linkActivated, let url { UIApplication.shared.open(url) }
        case .block:
            decisionHandler(.cancel)
        }
    }

    /// target=_blank and window.open (for example "Open in MvL OS ↗"): the app's own pages here, the rest in Safari.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = action.request.url else { return nil }
        switch Policy.classify(origin: origin, url: url) {
        case .stay: webView.load(URLRequest(url: url))
        case .external: UIApplication.shared.open(url)
        case .loginGitHub: startLogin("github")
        case .loginGoogle: startLogin("google")
        default: break
        }
        return nil
    }

    /// Dictation: the microphone only, only for the configured server's own page in the main frame.
    /// iOS asks the person once (NSMicrophoneUsageDescription). Camera capture is never granted.
    @available(iOS 15.0, *)
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let allowed = type == .microphone && frame.isMainFrame
            && Policy.allowMicrophone(origin: self.origin, requestProtocol: origin.protocol, requestHost: origin.host, requestPort: origin.port)
            && Policy.classify(origin: self.origin, url: webView.url) == .stay
        decisionHandler(allowed ? .grant : .deny)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        errorView.isHidden = true
        self.webView.hideInputAccessory()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showErrorIfReal(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showErrorIfReal(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // The page's process ended (memory pressure): start it again rather than showing a blank view.
        webView.reload()
    }

    private func showErrorIfReal(_ error: Error) {
        let e = error as NSError
        // Our own cancels (policy) and interrupted loads are not failures.
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
        if e.domain == "WebKitErrorDomain" && e.code == 102 { return }
        let tls = e.domain == NSURLErrorDomain && [NSURLErrorServerCertificateUntrusted, NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateHasUnknownRoot, NSURLErrorServerCertificateNotYetValid, NSURLErrorSecureConnectionFailed].contains(e.code)
        errorLabel.text = tls
            ? "The secure connection to \(origin) failed: its certificate is not trusted. The app does not open servers without a valid HTTPS certificate."
            : "\(origin) did not answer. Check your connection and the address, then try again."
        errorView.isHidden = false
    }

    private func setUpErrorView() {
        let title = UILabel()
        title.text = "Can't reach the server"
        title.font = .preferredFont(forTextStyle: .title2)
        title.adjustsFontForContentSizeCategory = true
        errorLabel.numberOfLines = 0
        errorLabel.textAlignment = .center
        errorLabel.font = .preferredFont(forTextStyle: .body)
        errorLabel.adjustsFontForContentSizeCategory = true
        var retryConfig = UIButton.Configuration.filled()
        retryConfig.title = "Try again"
        let retry = UIButton(configuration: retryConfig, primaryAction: UIAction { [weak self] _ in
            guard let self else { return }
            self.errorView.isHidden = true
            self.webView.load(URLRequest(url: self.home))
        })
        // A stuck or broken copy of the page: the caches and service worker go (cookies and the
        // page's storage stay, so the person stays signed in), then the page loads again.
        var clearConfig = UIButton.Configuration.plain()
        clearConfig.title = "Clear cache and try again"
        let clear = UIButton(configuration: clearConfig, primaryAction: UIAction { [weak self] _ in
            guard let self else { return }
            self.errorView.isHidden = true
            Task { @MainActor in
                await AppSettings.clearCache()
                self.webView.load(URLRequest(url: self.home))
            }
        })
        var settingsConfig = UIButton.Configuration.plain()
        settingsConfig.title = "Server settings"
        let settings = UIButton(configuration: settingsConfig, primaryAction: UIAction { [weak self] _ in self?.showSettings() })
        [title, errorLabel, retry, clear, settings].forEach(errorView.addArrangedSubview)
        errorView.axis = .vertical
        errorView.alignment = .center
        errorView.spacing = 12
        errorView.isLayoutMarginsRelativeArrangement = true
        errorView.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 24, leading: 24, bottom: 24, trailing: 24)
        errorView.backgroundColor = .systemBackground
        errorView.isHidden = true
        errorView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(errorView)
        NSLayoutConstraint.activate([
            errorView.topAnchor.constraint(equalTo: view.topAnchor),
            errorView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            errorView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            errorView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
    }

    // MARK: Sign-in through the system

    private func startLogin(_ provider: String) {
        authOp += 1
        let op = authOp
        let server = origin
        authSession?.cancel()
        Task { @MainActor in
            let support = await AppLogin.support(origin: server, provider: provider)
            guard op == self.authOp, server == self.origin else { return }
            switch support {
            case .supported:
                self.openSignIn(op: op, server: server, provider: provider)
            case .oldServer:
                self.message("Sign-in needs a server update", "\(server) does not support signing in from MvL Agents yet: it needs a newer MvL OS version. You can sign in on the site in Safari.")
            case .notConfigured:
                self.message("Sign-in needs a server update", "\(server) supports app sign-in but is not set up for it: its admin has to set PUBLIC_URL to exactly this https:// address.")
            case .providerOff:
                self.message("Not available", "This server has not set up that sign-in method.")
            case .serverError:
                self.message("Can't reach the server", "\(server) answered with an error. Try again later.")
            case .unreachable:
                self.message("Can't reach the server", "\(server) did not answer. Check your connection and try again.")
            }
        }
    }

    private func openSignIn(op: Int, server: String, provider: String) {
        guard let begun = AppLogin.begin(origin: server, provider: provider) else { return }
        let pending = begun.0, url = begun.1
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: AppLogin.scheme) { [weak self] callback, error in
            DispatchQueue.main.async {
                guard let self, op == self.authOp, server == self.origin, pending.live else { return }
                self.authSession = nil
                if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin { return }
                guard let callback else {
                    self.message("Not signed in", "The sign-in did not complete. Try again.")
                    return
                }
                switch AppLogin.parse(callback, state: pending.state) {
                case .code(let code):
                    self.redeem(op: op, server: server, code: code, verifier: pending.verifier)
                case .refused(let error, let reason):
                    self.message("Not signed in", Self.refusal(error, reason))
                case .invalid:
                    self.message("Not signed in", "That sign-in expired or was not started in this app. Start it again.")
                }
            }
        }
        session.presentationContextProvider = self
        // Shares Safari's sign-ins with GitHub and Google, like a Custom Tab on Android.
        session.prefersEphemeralWebBrowserSession = false
        authSession = session
        if !session.start() {
            authSession = nil
            message("Not signed in", "The sign-in sheet could not open. Try again.")
        }
    }

    private func redeem(op: Int, server: String, code: String, verifier: String) {
        Task { @MainActor in
            let old = await AppLogin.cookieHeader(origin: server)
            let cookies = await AppLogin.redeem(origin: server, code: code, verifier: verifier, cookie: old)
            guard op == self.authOp, server == self.origin else { return }
            guard let cookies else {
                self.message("Not signed in", "The sign-in did not complete. Try again.")
                return
            }
            let store = WKWebsiteDataStore.default().httpCookieStore
            for c in cookies { await store.setCookie(c) }
            guard op == self.authOp, server == self.origin else { return }
            self.webView.load(URLRequest(url: URL(string: server + Policy.home + "?auth=ok")!))
        }
    }

    private static func refusal(_ error: String, _ reason: String?) -> String {
        switch error {
        case "closed": return "Sign-up is closed on this server right now, so no account was made. Existing accounts can still sign in."
        case "full": return "This server has room for a limited number of accounts and they are all taken, so no account was made."
        case "banned": return reason.map { "The admin blocked this account: \(String($0.prefix(200)))" } ?? "The admin blocked this account from signing in."
        case "denied": return "Access was not granted."
        case "off": return "This server has not set up that sign-in method."
        default: return "The sign-in did not complete. Try again."
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        view.window ?? ASPresentationAnchor()
    }

    private func message(_ title: String, _ body: String) {
        let alert = UIAlertController(title: title, message: body, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        (presentedViewController ?? self).present(alert, animated: true)
    }
}
