package nl.mvlos.experiment;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

/**
 * What the cloud desktop's WebView does with a top-level navigation. Plain Java (no Android
 * classes) so it runs in local JUnit tests.
 *
 * <p>Only the saved server's exact origin loads in the WebView. Its sign-in starts are taken over
 * by the app (the provider's pages must open in the system browser, never in the WebView), the
 * app-login start never loads there, and links elsewhere open in the browser.
 */
public final class CloudPolicy {
    public enum Action {
        /** Load it in the WebView: the server's own page. */
        STAY,
        /** Sign in with GitHub through the system browser (app login). */
        LOGIN_GITHUB,
        /** Sign in with Google through the system browser (app login). */
        LOGIN_GOOGLE,
        /** Back to the app's on-device / cloud chooser (mvlosapp://chooser). MvL OS only. */
        CHOOSER,
        /** A provider's sign-in page (for example linking a sign-in): never inside the app. */
        PROVIDER_PAGE,
        /** Another site or app (https, mailto, tel): handed to the system, after a tap. */
        EXTERNAL,
        /** Refused. */
        BLOCK
    }

    private CloudPolicy() {}

    /** WebView's PermissionRequest.RESOURCE_AUDIO_CAPTURE (a plain string, so this stays testable without Android). */
    public static final String AUDIO_CAPTURE = "android.webkit.resource.AUDIO_CAPTURE";

    /** The whole origin: the MvL OS cloud desktop. */
    public static Action classify(String origin, String url) {
        return classify(origin, url, "/");
    }

    /**
     * Like {@link #classify(String, String)}, with the app's scope on the server: `home` "/" is the
     * whole origin; "/agents" (MvL Agents) keeps only /agents and the places under it in the app,
     * and the server's other pages (the desktop, "Open in MvL OS" links) open in the browser like
     * another site. Sign-in starts are taken over the same way in both.
     */
    public static Action classify(String origin, String url, String home) {
        Action action = classifyOrigin(origin, url);
        if (action == Action.STAY && !"/".equals(home) && !inScope(url, home)) return Action.EXTERNAL;
        // Only the MvL OS app has a mode chooser.
        if (action == Action.CHOOSER && !"/".equals(home)) return Action.BLOCK;
        return action;
    }

    /**
     * Whether this same-origin address is `home` or under it. A path with dot segments, encoded
     * dots or backslashes is not: the browser would resolve it to somewhere else.
     */
    static boolean inScope(String url, String home) {
        if (home == null || !home.startsWith("/") || home.endsWith("/")) return false;
        String path;
        try {
            path = new URI(url).getRawPath();
        } catch (URISyntaxException e) {
            return false;
        }
        if (path == null) return false;
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.contains("/.") || lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c") || lower.contains("\\")) return false;
        return path.equals(home) || path.startsWith(home + "/");
    }

    /**
     * Whether the page may record from the microphone (MvL Agents' dictation): only the configured
     * server's own origin, asking for audio and nothing else (no camera). The caller also checks the
     * app is MvL Agents and has Android's microphone permission.
     */
    public static boolean allowMicrophone(String origin, String requestOrigin, String[] resources) {
        if (origin == null || requestOrigin == null || resources == null || resources.length == 0) return false;
        for (String r : resources) if (!AUDIO_CAPTURE.equals(r)) return false;
        try {
            URI o = new URI(origin);
            URI u = new URI(requestOrigin);
            if (u.getRawUserInfo() != null) return false;
            return sameOrigin(o, u);
        } catch (URISyntaxException e) {
            return false;
        }
    }

    private static Action classifyOrigin(String origin, String url) {
        if (origin == null || url == null) return Action.BLOCK;
        URI u;
        URI o;
        try {
            u = new URI(url);
            o = new URI(origin);
        } catch (URISyntaxException e) {
            return Action.BLOCK;
        }
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        if (scheme.equals("mvlosapp")) {
            return "chooser".equals(u.getHost()) || "//chooser".equals(u.getRawSchemeSpecificPart()) ? Action.CHOOSER : Action.BLOCK;
        }
        if (scheme.equals("mailto") || scheme.equals("tel")) return Action.EXTERNAL;
        if (!scheme.equals("https") || u.getHost() == null || u.getRawUserInfo() != null) return Action.BLOCK;
        String host = u.getHost().toLowerCase(Locale.ROOT);
        if (sameOrigin(o, u)) {
            String path = u.getRawPath() == null ? "" : u.getRawPath();
            if (path.equals("/api/auth/github/login")) return Action.LOGIN_GITHUB;
            if (path.equals("/api/auth/google/login")) return Action.LOGIN_GOOGLE;
            // The app-login start belongs in the system browser only.
            if (path.startsWith("/api/auth/app/start")) return Action.BLOCK;
            return Action.STAY;
        }
        if (host.equals("accounts.google.com") || host.endsWith(".accounts.google.com")) return Action.PROVIDER_PAGE;
        if ((host.equals("github.com") || host.endsWith(".github.com")) && u.getRawPath() != null
            && (u.getRawPath().startsWith("/login") || u.getRawPath().startsWith("/session"))) {
            return Action.PROVIDER_PAGE;
        }
        return Action.EXTERNAL;
    }

    static boolean sameOrigin(URI origin, URI url) {
        if (origin.getHost() == null || url.getHost() == null) return false;
        if (!"https".equalsIgnoreCase(origin.getScheme()) || !"https".equalsIgnoreCase(url.getScheme())) return false;
        return host(origin).equals(host(url)) && port(origin) == port(url);
    }

    /** The host in one form: lower case, an IPv6 literal written as browsers write it. */
    private static String host(URI u) {
        String h = u.getHost().toLowerCase(Locale.ROOT);
        if (h.startsWith("[") && h.endsWith("]")) {
            String inner = h.substring(1, h.length() - 1);
            return ServerUrl.isIpv6(inner) ? "[" + ServerUrl.canonicalIpv6(inner) + "]" : h;
        }
        return h;
    }

    private static int port(URI u) {
        return u.getPort() == -1 ? 443 : u.getPort();
    }
}
