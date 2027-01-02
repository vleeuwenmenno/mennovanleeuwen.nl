package nl.mvlos.experiment;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.net.http.SslError;
import android.widget.Button;
import android.widget.TextView;
import android.widget.Toast;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsIntent;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;

/**
 * Cloud mode: the saved server's desktop inside the app, full screen, in a plain WebView of its own
 * (process ":cloud", its own data directory: MvlosApplication). Not Capacitor: the page gets no
 * native bridge, no JavaScript interface, no file access. Only the server's exact origin loads here
 * (CloudPolicy). Signing in goes through the system browser and comes back as a one-time code
 * (CloudLogin, AuthReturnActivity); GitHub's and Google's pages never load in this WebView.
 */
public class CloudActivity extends AppCompatActivity {
    static final String ACTION_RETURN = "nl.mvlos.experiment.cloud.RETURN";
    /** The server to open, from the launcher (this activity is not exported, so only the app sets it). */
    static final String EXTRA_ORIGIN = "origin";
    static final String EXTRA_STATE = "state";
    static final String EXTRA_CODE = "code";
    static final String EXTRA_ERROR = "error";
    static final String EXTRA_REASON = "reason";

    /** The live cloud desktop, so a reset can close it before deleting its data (same process). */
    private static java.lang.ref.WeakReference<CloudActivity> live = new java.lang.ref.WeakReference<>(null);

    /** Closes the cloud desktop if it is open (CloudResetActivity). */
    static void closeLive() {
        CloudActivity a = live.get();
        if (a != null && !a.isFinishing()) {
            if (a.web != null) a.web.stopLoading();
            a.finish();
        }
    }

    private WebView web;
    private View progress;
    private View errorView;
    private TextView errorBody;
    private String origin;
    /** The page's file input waiting for the camera or a picker. */
    private Pick pick;
    /** Set when a sign-in or a server switch loads: the pages before it leave the Back history. */
    private boolean freshStart;
    /**
     * One for each thing a file input can open: an app that is missing also gets Android to answer
     * "cancelled" for it, which must not count as the answer of what was opened instead.
     */
    private final java.util.Map<FileChoice.Kind, ActivityResultLauncher<Intent>> pickers = new java.util.EnumMap<>(FileChoice.Kind.class);
    private ActivityResultLauncher<String> micPermission;
    /** The page's microphone request waiting for Android's permission dialog. */
    private PermissionRequest pendingMic;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        // The launcher's choice comes with the intent: this process keeps its own copy of the
        // preferences, which may not have seen the launcher's latest write yet.
        // The server comes with the intent (from the launcher, or from AuthReturnActivity after the
        // process was gone): this process never reads the launcher's preferences, which belong to
        // the main process and may be stale here.
        origin = checkedOrigin(state != null ? state.getString(EXTRA_ORIGIN) : getIntent().getStringExtra(EXTRA_ORIGIN));
        if (origin == null) {
            LauncherActivity.showChooser(this);
            return;
        }
        live = new java.lang.ref.WeakReference<>(this);
        // No page holds one any more, also when this screen is made again: the one that asked is gone.
        CameraFiles.clear(this);
        EdgeToEdge.enable(this);
        setContentView(R.layout.activity_cloud);
        Immersive.enter(this);
        Immersive.webViewInsets(this, findViewById(R.id.cloud_root));
        web = findViewById(R.id.cloud_web);
        // A swipe in from the left edge is the page's: it opens its side drawer (EdgeSwipe).
        EdgeSwipe.reserveLeftEdge(web);
        progress = findViewById(R.id.cloud_progress);
        errorView = findViewById(R.id.cloud_error);
        errorBody = findViewById(R.id.cloud_error_body);
        Button retry = findViewById(R.id.cloud_retry);
        Button choose = findViewById(R.id.cloud_choose);
        retry.setOnClickListener(v -> {
            errorView.setVisibility(View.GONE);
            web.loadUrl(home());
        });
        choose.setOnClickListener(v -> LauncherActivity.showChooser(this));
        // A stuck or broken copy of the page (its service worker's cache): cleared, then loaded again.
        Button clear = findViewById(R.id.cloud_clear_cache);
        clear.setOnClickListener(v -> new AlertDialog.Builder(this)
            .setTitle(R.string.clear_cache_title)
            .setMessage(getString(R.string.clear_cache_message, origin))
            .setPositiveButton(R.string.clear_cache, (d, w) -> {
                errorView.setVisibility(View.GONE);
                progress.setVisibility(View.VISIBLE);
                CloudResetActivity.clearCache(this, origin, () -> {
                    if (!isFinishing()) web.loadUrl(home());
                });
            })
            .setNegativeButton(android.R.string.cancel, null)
            .show());

        for (FileChoice.Kind kind : FileChoice.Kind.values()) {
            pickers.put(kind, registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
                // None when this screen was made again meanwhile: the page that asked is gone too.
                Pick p = pick;
                if (p == null || p.kind != kind) return;
                pick = null;
                boolean ok = result.getResultCode() == RESULT_OK;
                p.callback.onReceiveValue(p.photo != null ? taken(p.photo, ok) : ok ? safePicks(picked(result.getData(), p.multiple)) : null);
            }));
        }
        // MvL Agents' dictation: Android's microphone permission, asked when the page first records.
        micPermission = registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            PermissionRequest r = pendingMic;
            pendingMic = null;
            if (r == null) return;
            if (granted && micAllowed(r)) r.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else r.deny();
        });

        WebView.setWebContentsDebuggingEnabled(BuildConfig.MVLOS_TEST);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSafeBrowsingEnabled(true);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setGeolocationEnabled(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        // Lets the site show app hints (Settings → Account; src/os/nativeApp.ts); it grants nothing.
        // MvL OS: " MvLOSApp/<version>"; MvL Agents: " MvLAgentsApp/<version>".
        s.setUserAgentString(s.getUserAgentString() + " " + BuildConfig.UA_TOKEN + "/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener((url, ua, disposition, mime, length) ->
            Toast.makeText(this, R.string.cloud_no_downloads, Toast.LENGTH_LONG).show());

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (errorView.getVisibility() != View.VISIBLE && web.canGoBack()) web.goBack();
                // MvL Agents has no chooser: Back at its first page leaves the app.
                else if (BuildConfig.AGENTS) finish();
                else LauncherActivity.showChooser(CloudActivity.this);
            }
        });

        if (state != null) web.restoreState(state);
        if (state == null || web.getUrl() == null) web.loadUrl(home());
        handleReturn(getIntent());
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        // Back from a dialog, the keyboard or the sign-in browser: full screen again.
        if (hasFocus) Immersive.enter(this);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String next = checkedOrigin(intent.getStringExtra(EXTRA_ORIGIN));
        if (next != null && !next.equals(origin)) {
            origin = next;
            newOp();
            freshStart = true;
            web.loadUrl(home());
        }
        handleReturn(intent);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putString(EXTRA_ORIGIN, origin);
        if (web != null) web.saveState(out);
    }

    /** The app's first page on the server: the desktop (MvL OS) or /agents (MvL Agents). */
    private String home() {
        return origin + BuildConfig.HOME_PATH;
    }

    /** What the WebView does with this address, within the app's scope on the server (CloudPolicy). */
    private CloudPolicy.Action classify(String url) {
        return CloudPolicy.classify(origin, url, BuildConfig.HOME_PATH);
    }

    private static String checkedOrigin(String raw) {
        if (raw == null) return null;
        ServerUrl.Result r = ServerUrl.normalize(raw);
        return r.ok() ? r.origin : null;
    }

    @Override
    protected void onDestroy() {
        // This screen's answers stop counting; the latest attempt (shared) stays, so a late failure of it is handed over.
        authOp = ++opSeq;
        if (web != null) {
            web.stopLoading();
            web.destroy();
            // Not when a newer screen is open already: its photos are in the same place.
            if (isFinishing() && live.get() == this) CameraFiles.clear(this);
        }
        super.onDestroy();
    }

    // ---- Sign-in through the system browser ----

    /**
     * The sign-in under way (browser or native): each new attempt, a cancel, a server change or the
     * end of this screen moves it on, and every step checks it still holds, so a late answer never
     * replaces a newer sign-in.
     */
    private int authOp;

    /**
     * The sign-in whose session cookies are being put in (0: none). No other sign-in starts until
     * that has settled, and only that sign-in can release it.
     */
    private int installingOp;

    private void startLogin(String provider) {
        if (installingOp != 0) return;
        final int op = newOp();
        // A new sign-in replaces any browser sign-in still waiting: its return no longer counts,
        // also while this one is still asking the server what it supports.
        CloudLogin.clear(this);
        final String server = origin;
        new Thread(() -> {
            CloudLogin.Info info = CloudLogin.support(server, provider);
            CloudLogin.Support support = info.support;
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || op != authOp || !server.equals(origin)) return;
                switch (support) {
                    case SUPPORTED:
                        if ("google".equals(provider) && info.nativeGoogleClientId != null && NativeGoogle.allowedOrigin(server)) {
                            // A server this build trusts: Google's own account chooser at once.
                            nativeGoogle(op, server, info.nativeGoogleClientId);
                        } else {
                            openBrowser(CloudLogin.begin(this, server, provider));
                        }
                        break;
                    case OLD_SERVER:
                        message(R.string.login_old_server_title, getString(R.string.login_old_server_body, origin));
                        break;
                    case PROVIDER_OFF:
                        message(R.string.login_provider_off_title, getString(R.string.login_provider_off_body));
                        break;
                    case NOT_CONFIGURED:
                        message(R.string.login_old_server_title, getString(R.string.login_not_configured, origin));
                        break;
                    case SERVER_ERROR:
                        message(R.string.login_unreachable_title, getString(R.string.login_server_error, origin));
                        break;
                    default:
                        message(R.string.login_unreachable_title, getString(R.string.login_unreachable_body, origin));
                }
            });
        }).start();
    }

    // ---- Native Google sign-in (Android's account picker) ----

    private boolean current(int op, String server) {
        return !isFinishing() && !isDestroyed() && op == authOp && server.equals(origin);
    }

    private void nativeGoogle(int op, String server, String clientId) {
        progress.setVisibility(View.VISIBLE);
        new Thread(() -> {
            String challenge = NativeGoogle.start(server);
            runOnUiThread(() -> {
                if (!current(op, server)) return;
                if (challenge == null) {
                    progress.setVisibility(View.GONE);
                    offerBrowser(op, server, getString(R.string.native_google_failed_code, "server: no challenge"));
                    return;
                }
                // The account chooser every time (no automatic choice), with every Google account on
                // the phone and "add account". The nonce binds the token to this server.
                androidx.credentials.GetCredentialRequest request = new androidx.credentials.GetCredentialRequest.Builder()
                    .addCredentialOption(new com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption.Builder(clientId)
                        .setNonce(NativeGoogle.nonce(challenge, server)).build())
                    .build();
                androidx.credentials.CredentialManager.create(this).getCredentialAsync(this, request, new android.os.CancellationSignal(),
                    androidx.core.content.ContextCompat.getMainExecutor(this),
                    new androidx.credentials.CredentialManagerCallback<androidx.credentials.GetCredentialResponse, androidx.credentials.exceptions.GetCredentialException>() {
                        @Override
                        public void onResult(androidx.credentials.GetCredentialResponse result) {
                            if (!current(op, server)) {
                                dropped(op, server, "the account was chosen after the screen closed");
                                return;
                            }
                            String idToken = googleIdToken(result.getCredential());
                            if (idToken == null) {
                                progress.setVisibility(View.GONE);
                                offerBrowser(op, server, getString(R.string.native_google_failed_code, "no Google ID token"));
                                return;
                            }
                            android.util.Log.i(TAG, "native sign-in: account chosen, redeeming");
                            redeemNative(op, server, challenge, idToken);
                        }

                        @Override
                        public void onError(androidx.credentials.exceptions.GetCredentialException e) {
                            String name = e.getClass().getSimpleName();
                            String code = NativeGoogleErrors.code(name, e.getMessage());
                            android.util.Log.w(TAG, "native sign-in failed: " + NativeGoogleErrors.logCode(name, e.getMessage()));
                            if (!current(op, server)) {
                                dropped(op, server, code);
                                return;
                            }
                            progress.setVisibility(View.GONE);
                            // Never silent: a refusal from Google after an account was chosen also arrives
                            // as a "cancellation" (status 16). Only the person closing the chooser gets the
                            // softer wording; both say it didn't sign in and offer the browser.
                            if (NativeGoogleErrors.userCancelled(name, e.getMessage())) {
                                offerBrowser(op, server, getString(R.string.native_google_cancelled));
                            } else if (e instanceof androidx.credentials.exceptions.NoCredentialException) {
                                offerBrowser(op, server, getString(R.string.native_google_no_account));
                            } else {
                                offerBrowser(op, server, getString(R.string.native_google_failed_code, code));
                            }
                        }
                    });
            });
        }).start();
    }

    /** The Google ID token from Credential Manager's answer, or null if it is anything else. */
    private static String googleIdToken(androidx.credentials.Credential credential) {
        if (!(credential instanceof androidx.credentials.CustomCredential)) return null;
        androidx.credentials.CustomCredential custom = (androidx.credentials.CustomCredential) credential;
        if (!com.google.android.libraries.identity.googleid.GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(custom.getType())) return null;
        try {
            return com.google.android.libraries.identity.googleid.GoogleIdTokenCredential.createFrom(custom.getData()).getIdToken();
        } catch (Exception e) {
            // GoogleIdTokenParsingException is a checked exception (thrown from Kotlin): anything unreadable means no token.
            return null;
        }
    }

    private void redeemNative(int op, String server, String challenge, String idToken) {
        final String oldCookie = CookieManager.getInstance().getCookie(server + "/");
        new Thread(() -> {
            NativeGoogle.Result r = NativeGoogle.redeem(server, challenge, idToken, oldCookie);
            runOnUiThread(() -> {
                if (!current(op, server)) {
                    dropped(op, server, r.cookies != null ? "signed in after the screen closed; sign in again" : "server: " + r.error);
                    return;
                }
                if (r.cookies == null) {
                    progress.setVisibility(View.GONE);
                    android.util.Log.w(TAG, "native sign-in refused by the server: " + r.error + (r.detail != null ? " (" + r.detail + ")" : ""));
                    // The server's own refusals (banned, sign-up closed or full) are final; other failures can try the browser.
                    if ("banned".equals(r.error) || "closed".equals(r.error) || "full".equals(r.error)) {
                        message(R.string.login_failed_title, errorText(r.error, r.reason));
                    } else {
                        offerBrowser(op, server, getString(R.string.native_google_failed_code, "server: " + r.error + (r.detail != null ? ", " + r.detail : "")));
                    }
                    return;
                }
                install(server, r.cookies, 0, op);
            });
        }).start();
    }

    private static final String TAG = "MvLOS";
    /** The sign-in that was current when this screen was destroyed: its late answer is not a superseded one. */
    /**
     * Operation numbers are unique across screens (a recreated screen counts on), and the latest
     * attempt or cancel anywhere is remembered: only its late answer is handed over, and only while
     * no newer attempt has started.
     */
    private static int opSeq;
    private static int latestAttempt;
    private static int noticeOp;

    /** A new sign-in attempt (or a cancel): every older answer stops counting, on every screen. */
    private int newOp() {
        authOp = ++opSeq;
        latestAttempt = authOp;
        return authOp;
    }
    private boolean resumed;
    /**
     * A sign-in outcome that arrived after its screen was gone (same process): for which server and
     * what to say. Shown by the next screen of that server, with the browser offered; forgotten when
     * a sign-in succeeds or another server is opened.
     */
    private static String noticeOrigin;
    private static String noticeText;

    /**
     * An answer for a sign-in that no longer counts. Replaced by a newer attempt: nothing to say
     * (that one reports for itself). The screen went away while it was the current one: hand the
     * failure to the next screen, so it is never just lost.
     */
    private void dropped(int op, String server, String what) {
        boolean gone = (isDestroyed() || isFinishing()) && op == latestAttempt;
        android.util.Log.w(TAG, "native sign-in answer dropped (" + (gone ? "screen gone" : "replaced") + ")");
        if (!gone) return;
        noticeOrigin = server;
        noticeOp = op;
        noticeText = getString(R.string.native_google_failed_code, what);
        CloudActivity next = live.get();
        if (next != null && next != this && next.resumed) next.showNotice();
    }

    /** Shows a handed-over failure if it is for this screen's server, with the browser offered. */
    private void showNotice() {
        if (noticeText == null || web == null || origin == null) return;
        String text = noticeText;
        // Not for this server, or a newer attempt has started since: it would only get in the way.
        boolean show = origin.equals(noticeOrigin) && noticeOp == latestAttempt && installingOp == 0;
        noticeText = null;
        noticeOrigin = null;
        if (show) offerBrowser(newOp(), origin, text);
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        showNotice();
    }

    @Override
    protected void onPause() {
        resumed = false;
        super.onPause();
    }

    /** Native sign-in didn't work: say so, and offer the browser as an explicit choice. */
    private void offerBrowser(int op, String server, String why) {
        new AlertDialog.Builder(this)
            .setTitle(R.string.login_failed_title)
            .setMessage(why)
            .setPositiveButton(R.string.native_google_browser, (d, w) -> {
                if (op == authOp && server.equals(origin)) openBrowser(CloudLogin.begin(this, server, "google"));
            })
            .setNegativeButton(android.R.string.cancel, (d, w) -> newOp())
            .show();
    }

    /** The provider's sign-in, in the system browser (a Custom Tab where available): never in this WebView. */
    private void openBrowser(String url) {
        Uri uri = Uri.parse(url);
        String browser = CustomTabsClient.getPackageName(this, null);
        try {
            if (browser != null) {
                CustomTabsIntent tab = new CustomTabsIntent.Builder().setShowTitle(true).build();
                tab.intent.setPackage(browser);
                tab.launchUrl(this, uri);
            } else {
                startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
            }
        } catch (ActivityNotFoundException e) {
            CloudLogin.clear(this);
            message(R.string.no_browser_title, getString(R.string.login_no_browser));
        }
    }

    /** Back from the browser (AuthReturnActivity checked the state): redeem the code, or say why not. */
    private void handleReturn(Intent intent) {
        if (intent == null || !ACTION_RETURN.equals(intent.getAction())) return;
        setIntent(new Intent());
        CloudLogin.Pending pending = CloudLogin.take(this);
        String state = intent.getStringExtra(EXTRA_STATE);
        if (pending == null || !CloudLogin.same(state, pending.state) || !pending.origin.equals(origin)) {
            message(R.string.login_failed_title, getString(R.string.login_expired));
            return;
        }
        String error = intent.getStringExtra(EXTRA_ERROR);
        if (error != null) {
            message(R.string.login_failed_title, errorText(error, intent.getStringExtra(EXTRA_REASON)));
            return;
        }
        String code = intent.getStringExtra(EXTRA_CODE);
        if (code == null || !code.matches("[A-Za-z0-9_-]{43}")) {
            message(R.string.login_failed_title, getString(R.string.login_expired));
            return;
        }
        // The app redeems it itself (not the WebView), then puts the checked session cookies into
        // the WebView and loads the desktop.
        final String server = origin;
        // Another sign-in is putting its cookies in right now: this return waits for nothing, it is dropped.
        if (installingOp != 0) {
            message(R.string.login_failed_title, getString(R.string.login_expired));
            return;
        }
        // The return is a sign-in of its own now: anything older no longer lands.
        final int op = newOp();
        final String verifier = pending.verifier;
        final String oldCookie = CookieManager.getInstance().getCookie(server + "/");
        progress.setVisibility(View.VISIBLE);
        new Thread(() -> {
            java.util.List<String> cookies = CloudLogin.redeem(server, code, verifier, oldCookie);
            runOnUiThread(() -> {
                // Nothing late lands: the desktop closed, moved to another server or started another sign-in meanwhile.
                if (!current(op, server)) return;
                if (cookies == null) {
                    progress.setVisibility(View.GONE);
                    message(R.string.login_failed_title, getString(R.string.login_error));
                    return;
                }
                install(server, cookies, 0, op);
            });
        }).start();
    }

    /** Puts the cookies in one by one (each confirmed), then opens the signed-in desktop. */
    private void install(String server, java.util.List<String> cookies, int i, int op) {
        if (i == 0) {
            if (installingOp != 0 || !current(op, server)) return;
            installingOp = op;
        }
        if (!current(op, server)) {
            // Cancelled or replaced while the cookies went in: the ones already written go again.
            undoInstall(server, cookies, i, op);
            return;
        }
        if (i == cookies.size()) {
            installingOp = 0;
            noticeText = null;
            noticeOrigin = null;
            CookieManager.getInstance().flush();
            errorView.setVisibility(View.GONE);
            freshStart = true;
            web.loadUrl(server + BuildConfig.HOME_PATH + "?auth=ok");
            return;
        }
        CookieManager.getInstance().setCookie(server, cookies.get(i), ok -> {
            if (ok) {
                install(server, cookies, i + 1, op);
                return;
            }
            undoInstall(server, cookies, i, op);
            if (current(op, server)) message(R.string.login_failed_title, getString(R.string.login_error));
        });
    }

    /** Expires the first `count` of these cookies (MvL OS's own names, Path=/), so a sign-in that didn't finish leaves no session behind. */
    private void undoInstall(String server, java.util.List<String> cookies, int count, int op) {
        for (int k = 0; k < count && k < cookies.size(); k++) {
            String name = cookies.get(k).substring(0, cookies.get(k).indexOf('='));
            CookieManager.getInstance().setCookie(server, name + "=; Path=/; Max-Age=0; Secure");
        }
        CookieManager.getInstance().flush();
        if (installingOp == op) installingOp = 0;
        progress.setVisibility(View.GONE);
    }

    private String errorText(String error, String reason) {
        switch (error) {
            case "closed": return getString(R.string.login_closed);
            case "full": return getString(R.string.login_full);
            case "banned": return reason != null && !reason.isEmpty() ? getString(R.string.login_banned_reason, reason.length() > 200 ? reason.substring(0, 200) : reason) : getString(R.string.login_banned);
            case "denied": return getString(R.string.login_denied);
            case "off": return getString(R.string.login_provider_off_body);
            default: return getString(R.string.login_error);
        }
    }

    private void message(int title, String body) {
        new AlertDialog.Builder(this).setTitle(title).setMessage(body).setPositiveButton(android.R.string.ok, null).show();
    }

    private void showError(String body) {
        errorBody.setText(body);
        errorView.setVisibility(View.VISIBLE);
        progress.setVisibility(View.GONE);
    }

    /** A file input waiting for its answer; `photo` is set while the camera app takes one. */
    private static final class Pick {
        final FileChoice.Kind kind;
        final ValueCallback<Uri[]> callback;
        final boolean multiple;
        final CameraFiles.Photo photo;

        Pick(FileChoice.Kind kind, ValueCallback<Uri[]> callback, boolean multiple, CameraFiles.Photo photo) {
            this.kind = kind;
            this.callback = callback;
            this.multiple = multiple;
            this.photo = photo;
        }
    }

    /** Opens it for the page's file input. False, with nothing waiting, when no app here can. */
    private boolean ask(Intent intent, Pick p) {
        pick = p;
        try {
            pickers.get(p.kind).launch(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            pick = null;
            return false;
        }
    }

    /** The phone's own camera app, for one photo. False when there is none (or no room for a photo). */
    private boolean askCamera(ValueCallback<Uri[]> callback) {
        try {
            CameraFiles.Photo photo = CameraFiles.create(this);
            if (ask(photo.intent(), new Pick(FileChoice.Kind.CAMERA, callback, false, photo))) return true;
            photo.discard(this);
        } catch (IOException e) {
            android.util.Log.w(TAG, "no file for a photo");
        }
        Toast.makeText(this, R.string.cloud_no_camera, Toast.LENGTH_LONG).show();
        return false;
    }

    /**
     * Android's photo picker, which needs no permission and hands over only what is chosen. Where a
     * phone has none (older Android), the contract asks the document picker for pictures instead.
     */
    private Intent photos(boolean multiple) {
        PickVisualMediaRequest pictures = new PickVisualMediaRequest.Builder()
            .setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly.INSTANCE).build();
        Intent intent = multiple
            ? new ActivityResultContracts.PickMultipleVisualMedia().createIntent(this, pictures)
            : new ActivityResultContracts.PickVisualMedia().createIntent(this, pictures);
        if (Intent.ACTION_OPEN_DOCUMENT.equals(intent.getAction())) intent.addCategory(Intent.CATEGORY_OPENABLE);
        return intent;
    }

    /** The system's document picker (Android's own, not any app that claims to pick files). */
    private static Intent documents(String[] mimes, boolean multiple) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        if (mimes.length > 0) intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes);
        return intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
    }

    /**
     * The photo the camera app took, or null when it was cancelled. Only ever the address this app
     * made for it: nothing the camera app answers is read.
     */
    private Uri[] taken(CameraFiles.Photo photo, boolean ok) {
        if (ok && photo.file.length() > 0) {
            photo.revoke(this);
            return new Uri[] {photo.uri};
        }
        photo.discard(this);
        if (ok) Toast.makeText(this, R.string.cloud_no_photo, Toast.LENGTH_LONG).show();
        return null;
    }

    /** Every address in a picker's answer: several come as clip data, which FileChooserParams.parseResult leaves out on some WebViews. */
    private static Uri[] picked(Intent data, boolean multiple) {
        java.util.Set<Uri> uris = new java.util.LinkedHashSet<>();
        if (data == null) return null;
        if (data.getData() != null) uris.add(data.getData());
        android.content.ClipData clip = data.getClipData();
        if (clip != null) for (int i = 0; i < clip.getItemCount(); i++) if (clip.getItemAt(i).getUri() != null) uris.add(clip.getItemAt(i).getUri());
        Uri[] all = uris.toArray(new Uri[0]);
        return multiple || all.length < 2 ? all : new Uri[] {all[0]};
    }

    /**
     * What a file picker returned, keeping only documents of other apps (FileChoice.fromAnotherApp):
     * anything else could be this app's private files (cookies, the sign-in in progress, the
     * on-device desktop's data), which the WebView would read with this app's rights.
     */
    private Uri[] safePicks(Uri[] picked) {
        if (picked == null) return null;
        java.util.List<Uri> ok = new java.util.ArrayList<>();
        for (Uri u : picked) {
            if (u == null || u.getAuthority() == null) continue;
            android.content.pm.ProviderInfo provider = getPackageManager().resolveContentProvider(u.getAuthority(), 0);
            if (FileChoice.fromAnotherApp(u.getScheme(), provider == null ? null : provider.packageName, getPackageName())) ok.add(u);
        }
        return ok.isEmpty() ? null : ok.toArray(new Uri[0]);
    }

    /** The page asks for the microphone only, from the configured server, while showing one of the app's own pages. */
    private boolean micAllowed(PermissionRequest r) {
        if (r == null || r.getOrigin() == null || web == null) return false;
        String page = web.getUrl();
        return CloudPolicy.allowMicrophone(origin, r.getOrigin().toString(), r.getResources())
            && page != null && classify(page) == CloudPolicy.Action.STAY;
    }

    private static WebResourceResponse refused() {
        return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden",
            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            // Frames may show other sites, but never GitHub's or Google's sign-in, also after a redirect.
            if (!request.isForMainFrame()) return classify(request.getUrl().toString()) == CloudPolicy.Action.PROVIDER_PAGE;
            String url = request.getUrl().toString();
            switch (classify(url)) {
                case STAY:
                    return false;
                case LOGIN_GITHUB:
                    startLogin("github");
                    return true;
                case LOGIN_GOOGLE:
                    startLogin("google");
                    return true;
                case CHOOSER:
                    if (request.hasGesture()) LauncherActivity.showChooser(CloudActivity.this);
                    return true;
                case PROVIDER_PAGE:
                    message(R.string.provider_page_title, getString(R.string.provider_page_body, origin));
                    return true;
                case EXTERNAL:
                    if (request.hasGesture()) {
                        try {
                            startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()).addCategory(Intent.CATEGORY_BROWSABLE));
                        } catch (ActivityNotFoundException ignored) {
                            // Nothing handles it: stay on the desktop.
                        }
                    }
                    return true;
                default:
                    return true;
            }
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            // shouldOverrideUrlLoading is not asked about POST navigations: anything but the
            // server's own pages is refused here too, whatever the method.
            CloudPolicy.Action action = classify(request.getUrl().toString());
            if (request.isForMainFrame() && action != CloudPolicy.Action.STAY) return refused();
            // GitHub's and Google's sign-in pages never load here, not even in a frame.
            if (action == CloudPolicy.Action.PROVIDER_PAGE) return refused();
            return null;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            // A backstop for what the checks above don't see (a POST answered with a redirect
            // elsewhere): a page of another origin never stays in this WebView.
            if (url != null && classify(url) != CloudPolicy.Action.STAY) {
                view.stopLoading();
                if (view.canGoBack()) view.goBack();
                else view.loadUrl(home());
                return;
            }
            progress.setVisibility(View.VISIBLE);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            progress.setVisibility(View.GONE);
            if (freshStart && url != null) {
                freshStart = false;
                view.clearHistory();
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame() && classify(request.getUrl().toString()) == CloudPolicy.Action.STAY) {
                showError(getString(R.string.cloud_error_body, origin));
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            showError(getString(R.string.cloud_ssl_error, origin));
        }

        @Override
        public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
            // The page's renderer died: start again rather than taking the app down.
            recreate();
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (pick != null) {
                pick.callback.onReceiveValue(null);
                if (pick.photo != null) pick.photo.discard(CloudActivity.this);
                pick = null;
            }
            boolean multiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
            FileChoice.Kind kind = FileChoice.kind(params.isCaptureEnabled(), params.getAcceptTypes());
            // Each falls back to the next: no camera app, then no photo picker.
            if (kind == FileChoice.Kind.CAMERA && askCamera(callback)) return true;
            if (kind != FileChoice.Kind.DOCUMENTS && ask(photos(multiple), new Pick(FileChoice.Kind.PHOTOS, callback, multiple, null))) return true;
            return ask(documents(FileChoice.mimes(params.getAcceptTypes()), multiple), new Pick(FileChoice.Kind.DOCUMENTS, callback, multiple, null));
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            // MvL OS: camera, microphone and the like are not offered to the page. MvL Agents: the
            // microphone only (dictation), only for the configured server's own page, and only with
            // Android's permission; camera, protected media and the rest stay denied.
            if (!BuildConfig.AGENTS || !micAllowed(request)) {
                request.deny();
                return;
            }
            if (androidx.core.content.ContextCompat.checkSelfPermission(CloudActivity.this, android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                request.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                return;
            }
            if (pendingMic != null) pendingMic.deny();
            pendingMic = request;
            micPermission.launch(android.Manifest.permission.RECORD_AUDIO);
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (pendingMic == request) pendingMic = null;
        }

        @Override
        public void onGeolocationPermissionsShowPrompt(String o, GeolocationPermissions.Callback callback) {
            callback.invoke(o, false, false);
        }
    }
}
