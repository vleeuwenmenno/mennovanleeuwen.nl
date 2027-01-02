# mennovanleeuwen.nl

A web desktop anyone can sign in to with GitHub, and my CV as a tiny operating system: a sticky
note, a terminal that actually works, and a dock with apps for projects, contributions, recent
activity, the CV itself and contact details.

The CV lives at **`/cv`** ([`src/os/cvMode.ts`](src/os/cvMode.ts)): there the CV, Projects,
Activity, Contact and Minecraft apps, the portfolio desktop icons, Spotlight's projects and links,
the GitHub activity notifications and the CV commands in the terminal exist, and the server sends
the CV's title and link preview. Everywhere else the site is a plain desktop with a welcome note.
Visitors at `/cv` see my persona (`menno@mvlos`); signed in, you get your own desktop with the CV
apps added. The desktop's user is the signed-in GitHub login (`alice@mvlos`, home `/home/alice`),
or `guest` ([`src/os/identity.ts`](src/os/identity.ts)).

Built with Vite, React and TypeScript. The desktop runs entirely in the browser; a small
Node server (no npm packages but `tldts`, the Public Suffix List) adds live status, GitHub sign-in and synced notes (see below).

## Develop

```sh
pnpm install
pnpm dev          # http://localhost:5173
pnpm typecheck
pnpm build        # static site in dist/
pnpm check:perf   # performance budgets and pixel snapshots (see Performance guardrails)
```

Dev servers reached through `pnpm dev:proxy` in its cookie mode (the Tailscale name) share one
origin, so their browser storage is shared too: the same account id on two scratch `DATA_DIR`s
uses the same `mvlos.u.<id>.` space (src/os/accountSpace.ts). That only matters in development.

## Android app (experiment): on this device or a cloud server

`mobile/` is an isolated Capacitor 8.6 package. It packages the real Vite frontend. The
on-device mode needs no server; signing in to a cloud server from the app needs a server with
*app sign-in* (below). This is an experiment, not a release-ready mobile client. Android 9/API 28
or newer is required (the cloud desktop's separate WebView data needs it), with a current Android
System WebView. This app is Android only. The same Android project also builds **MvL Agents**, a
separate app for the server's Agents page, which also exists for iOS: see "MvL Agents app (Android
and iOS)" below.

The app (**MvL OS**, `nl.mvlos.experiment`) opens on a native chooser
(`LauncherActivity`):

- **On this device**: the bundled desktop at `https://localhost` inside the app's WebView, as a
  guest. Relative `/api` requests have no backend there, so sign-in, sync, Mail, Agents and other
  server features don't work; notes and settings stay on the phone and are never uploaded.
  Settings → Account says so and has *Use a cloud server…*.
- **Cloud server**: an `https://` address the user types. It is checked natively
  (`ServerUrl.java`): HTTPS only (`http://` is refused, not upgraded), no user name or password, a
  valid host (IDN converted to ASCII, IPv4 only as a plain dotted quad, bracketed IPv6) and port;
  only the origin is kept. The server's desktop then runs **inside the app**, full screen, with the
  system bar and keyboard insets and Android Back like the on-device desktop (`CloudActivity`).
- The saved server has *Open* and *Disconnect*. Disconnect signs the app out of that server (best
  effort: if the server can't be reached the app says the sign-out wasn't confirmed) and deletes
  everything the app kept for it (WebView's own complete deletion, or on WebViews without it the
  cloud process ends and its profile directory is deleted), then forgets the address. Nothing
  changes unless that cleanup finished. Connecting to another server does the
  same for the previous one first. It doesn't touch the user's browser: a session there stays.
- **Full screen** everywhere (`Immersive.java`): the status and navigation bars are hidden and
  come back for a moment with a swipe from the screen edge; Back and gesture navigation keep
  working, and full screen returns after dialogs, the keyboard or the sign-in browser. The content
  draws edge to edge. Both desktops pad only for the keyboard and hand a display cutout to the
  page as `env(safe-area-inset-*)`, which MvL OS already uses (`viewport-fit=cover`), so its top
  bar stays clear of a camera notch; WebViews before version 140, which don't pass insets on,
  get the cutout as padding instead (a black strip). The on-device desktop gets this from
  Capacitor's SystemBars (`insetsHandling: "native"`), the cloud desktop from the same rule in
  `Immersive.webViewInsets`; the chooser pads for the cutout and the keyboard.
- *Open my choice automatically* skips the chooser on a fresh launch. The chooser stays reachable:
  Back at the root of either desktop, *Choose mode* in Settings → Account of the cloud desktop, and
  the launcher icon's long-press shortcut *Choose mode*.

**The cloud desktop** is a plain Android WebView, not Capacitor, in a process of its own (`:cloud`)
with its own WebView data directory (`MvlosApplication`), so its cookies, storage, cache and
service workers never mix with the on-device desktop's. The page gets no native bridge, no
JavaScript interface and no file or content access; camera, microphone and location requests are
denied; downloads aren't supported yet. Only the saved server's exact origin (scheme, host, port)
loads in it (`CloudPolicy.java`, unit-tested): other sites open in the browser after a tap,
anything else is refused, including form POSTs and redirects that would leave the origin. The
user agent ends in ` MvLOSApp/<version>` so the site can show app hints
(`src/os/nativeApp.ts inCloudApp`); it grants nothing. `mvlosapp://chooser`, followed from a tap,
opens the chooser and does nothing else.

**File inputs** open what they ask for (`FileChoice.java`, unit-tested), all of it the system's own, and
none of it needs a permission:

- `capture` with pictures (`accept="image/*"`) opens the phone's **camera app** for one full-size photo.
  The app itself has no camera permission and asks for none. It lends the camera app one empty address to
  write to (`CameraFiles.java`: a provider of its own that is not exported and serves only
  `cache/camera`), takes the grant back when the camera closes, and hands the page that address only:
  nothing else the camera app answers is read. A cancelled photo is deleted at once, the others when the
  cloud desktop opens or closes, on sign-out, and by the next photo once they are an hour old. Without a
  camera app it says so and opens the photo picker.
- Any picture and nothing else (`image/*`) opens Android's **photo picker**, one or several, which shows
  the app only what is picked. Where a phone has none (older Android), the document picker opens on
  pictures instead.
- Everything else opens the **document picker**, with the accepted MIME types.

What a picker returns is untrusted: only `content://` documents of other apps are passed on, never
`file://` paths or this app's own files. Cancelling tells the page nothing was picked. Each of the three
has its own result launcher, because Android also answers "cancelled" for an app that isn't there, which
must not count as the answer of the picker opened instead. If Android ends the app while the camera is
open (little memory), the app comes back on its page without the photo.

**Starting on a slow network.** The page registers the service worker as `/sw.js?app=1` in the
app, so the worker starts the page from its cache at once and checks for a release in the background
(see "Installable app"). When the page seems stuck on an old or broken copy, Settings → About has
*Check for update & reload* and *Clear cache & reload*; when the page doesn't load at all, the "can't
reach the server" screen has *Try again* and *Clear cache and try again*. That native clear runs in
the `:cloud` process (`CloudResetActivity.clearCache`): the WebView's HTTP cache, then
`WebStorage.deleteOrigin` for the server. Android has no way to delete only a site's service worker
and Cache Storage, so `deleteOrigin` also takes what the page kept only in the app (its
localStorage and IndexedDB: this device's settings and files kept in the app); cookies are kept by
`CookieManager` and stay, so the user stays signed in, and what is synced to the account comes
back. The confirmation says so, and points to the page's own clear, which keeps all of that.

**Signing in from the app** never shows GitHub's or Google's pages inside the app (RFC 8252: no
embedded user-agents; Google refuses it too). When the cloud desktop navigates to
`/api/auth/github/login` or `/api/auth/google/login`, the app takes over
([`server/appLogin.ts`](server/appLogin.ts)):

1. It asks `GET /api/auth/app`. A server without app sign-in (older versions answer 401 or 404)
   gets a native message: *Sign-in needs a server update*; the desktop stays usable as a guest. The
   server must have an https `PUBLIC_URL` equal to the address the app uses, or it answers
   `app: 0` and the app says the server isn't set up for it.
2. It keeps a random verifier and state (cloud process only, ten minutes) and opens the system
   browser (a Custom Tab) at `/api/auth/app/start?provider=…&challenge=…&state=…`. The challenge
   is `base64url(SHA-256(verifier + "\n" + origin))` with the server's origin, and the server
   checks it against its own `PUBLIC_URL`, never a request header: a server that relays the code
   and verifier to another server gets nothing there (protocol version 2).
3. The normal GitHub or Google round trip runs there, with bans, registration limits and admin
   rules as always, but makes no session in the browser. It ends on a page naming the account and
   the server with an *Open the app* button: the fixed private-use redirect
   `nl.mvlos.experiment:/oauth?code=…&state=…` (never taken from a request). The MvL Agents app
   adds `app=agents` to the start and gets `nl.mvlos.agents:/oauth` instead: the server picks the
   redirect by that name from a fixed list (`APP_REDIRECTS` in `server/auth.ts`), never from a URL,
   refuses any other name with a plain error, and lists the names in `GET /api/auth/app`
   (`clients`). The code works once,
   for two minutes, and is forgotten when the account is signed out everywhere, banned, deleted
   or a sign-in is removed. Refusals (closed, full, banned) go back to the app too.
4. `AuthReturnActivity` (the only exported cloud component) accepts exactly that URI with a state
   matching the sign-in this app started; anything else is ignored.
5. The app itself, not its WebView, POSTs the code and the verifier as JSON with the header
   `X-MvL-App-Redeem: 1` to `/api/auth/app/redeem` on the same server, without following redirects.
   The server takes the code out first, checks the verifier, that the account and the sign-in
   that made the code are still there and allowed in, ends any session the app's WebView had, and
   answers with fresh session cookies. The app accepts only MvL OS's own cookies, each once, with
   every attribute parsed once (Secure and `Path=/` required, no `Domain`, the session one
   HttpOnly), rebuilds them from the checked parts, puts them into the cloud WebView and opens the
   desktop. A web page can't redeem: a form can send neither JSON nor that header, and the server
   grants no CORS preflight. The code and verifier never appear in a WebView URL, in storage the
   page can read, or in the session cookie.

**Native Google sign-in (the phone's own account picker).** For servers the app was built to trust,
"Sign in with Google" opens Android's Google account chooser (Credential Manager) straight away,
with the accounts on the phone and "add account"; Google's sheet names the app ("to continue to
MvL OS") and there is no automatic choice. It needs, together:

- the server's origin in the APK's list (gradle property `mvlosNativeGoogleOrigins`, default
  `https://mennovanleeuwen.nl`). Any other server keeps the browser flow, whatever it announces;
- an **Android OAuth client** in the same Google Cloud project as the server's web client, for the
  package `nl.mvlos.experiment` and the SHA-1 of the certificate that signs the installed APK (a
  package and certificate pair can be registered in one project only, so only the owner's
  deployment can offer this);
- on the server, Google sign-in on, an https `PUBLIC_URL`, and that Android client's id in
  `GOOGLE_SIGNIN_ANDROID_CLIENT_IDS` (comma-separated). Then `GET /api/auth/app` announces
  `googleNative: { clientId }` (the web client id, which is public).

The app asks `POST /api/auth/app/google/start` for a one-time challenge (five minutes), asks Google
for an ID token for the web client with the nonce `base64url(SHA-256(challenge + "\n" + origin))`,
and POSTs `{ challenge, idToken }` to `/api/auth/app/google/redeem` (JSON, `X-MvL-App-Redeem: 1`,
from native code, no redirects; the page never sees the token). The server takes the challenge out
first, verifies the token (Google's signature, issuer, `aud` exactly the web client, `azp` one of the
listed Android clients, expiry, and the nonce computed with its own `PUBLIC_URL`), then applies the
usual Google sign-in rules (the account by `sub`, never by email; bans; registration limits; a linked
admin stays admin) and answers with session cookies like the browser hand-off. A server that relays
another server's challenge gets a token naming itself, which the other server refuses; a token
without its live challenge is worth nothing; every revocation (sign out everywhere, ban, deletion,
removing a sign-in) drops the waiting challenges. Nothing fails silently: Credential Manager
reports both the person closing the chooser and Google Play services refusing the token after an
account was chosen (status 16) as a "cancellation", so every outcome that doesn't sign in shows a
dialog with a short code (for example `Cancellation: 16: …`, or the server's failed check such as
`server: error, wrong authorized party`) and offers the browser. The server logs each refusal as
one line naming the check, never the token or the account. Disconnect also clears the
account picker's memory of the last account (not the Google consent).

Linking another sign-in, connecting Google Calendar and allowing private repositories need
GitHub's or Google's pages, so in the app they are done from the site in a browser: Settings
hides the link and repository buttons there, and Connect Google Calendar (from any app) says to use
a browser instead (`browserOnly` in `src/os/account.ts`); the app's own dialog backs this up. The redirect scheme is a private-use one: a malicious
app installed on the same phone could register it too, but can't redeem a code without the
verifier, and the browser page names the account before anything is handed over. Verified App
Links would need every self-hosted server to vouch for the app, so they aren't used. Known gap: an
iframe of another site that redirects to GitHub's or Google's sign-in isn't caught by the app
(WebView doesn't report subframe redirects), but both send `X-Frame-Options: DENY` on those pages,
so they don't render in a frame.

The bundled page gets one native plugin, `window.Capacitor.Plugins.MvlosApp`
(`src/os/nativeApp.ts`): `info()` (`{mode: "local", savedServer, version}`) and `openChooser()`.
Nothing else crosses: no URL opening, storage or tokens. Capacitor's own core plugins that the
desktop doesn't need (`CapacitorHttp`, `CapacitorCookies`, `WebView`) are replaced by empty
plugins of the same name (`DisabledCorePlugins.java`), so their native methods are refused and
their JavaScript interfaces removed; `SystemBars` stays. Capacitor's local server would also hand
the page files of the app (`/_capacitor_file_/…`) and content URIs (`/_capacitor_content_/…`); those
are refused, for the page and for service workers. The WebView never loads a remote page:
the navigation guard in `MainActivity` sends gesture-initiated `https` links to the browser and
blocks the rest, and remote documents are also refused at the request level, which covers form
POSTs (Android doesn't ask the navigation guard about those) and, on WebViews too old for
origin-restricted bridge messages, remote frames. No origin is allowlisted for the bridge, `server.url` is never set, and cleartext
traffic stays off. Do not change API URLs or cookie/CORS policy to put accounts into the on-device
mode: the account guard relies on the same-origin readable account cookie, and a bundled
authenticated client would need its own reviewed authentication and storage design.

### Build and try

Use Node 22+, JDK 21, Android SDK platform 36 and build-tools 35.0.0. Install the SDK
with Android Studio or Google's command-line tools (`sdkmanager 'platforms;android-36'
'build-tools;35.0.0'`, accepting its licenses). Set `JAVA_HOME`, `ANDROID_HOME` and
optionally `GRADLE_USER_HOME` in your shell to task-local installations; no system
configuration or sudo is needed. In a worktree, first symlink the main checkout's
`node_modules` as described in AGENTS.md. Mobile dependencies are separate:

```sh
pnpm typecheck
pnpm build
cd mobile
npm ci
npm run sync
cd android
./gradlew --no-daemon assembleExperimentDebug
adb install -r app/build/outputs/apk/experiment/debug/app-experiment-debug.apk
adb shell am start -n nl.mvlos.experiment/.LauncherActivity
```

The project has two product flavors: `experiment` (this app) and `agents` (MvL Agents, below).
`assembleDebug` builds both.

Alternatively transfer the debug APK to your phone and open it, allowing installation
from that file app when Android asks. It appears as **MvL OS** (version 1.5), separately
from the website/PWA. On this device needs no server: try local notes, Terminal and games.
Uninstalling clears its local guest data; Android backup is disabled. Debug APKs are signed with
the building machine's debug key (`~/.android/debug.keystore`): an APK built with another key
can't update an installed one, so uninstall the old one first (that clears its guest data).
`./gradlew testExperimentDebugUnitTest testAgentsDebugUnitTest` runs the server address, navigation
and cookie checks for both apps (`ServerUrlTest`, `CloudPolicyTest`, `AgentsPolicyTest`,
`CloudLoginCookiesTest`, `NativeGoogleTest`, `NativeGoogleErrorsTest`) and what file inputs open
(`FileChoiceTest`). `-PmvlosTest` builds an emulator
test variant (version `1.5-test`) that also trusts user-installed CAs in the debuggable build and
lets Chrome DevTools inspect the cloud WebView, for testing against a local HTTPS server with a
test CA; never hand that build to users. Without the flag the APK trusts system CAs only.

`npm run sync` stages `dist` without the server's `.gz`/`.br` sidecars (Android's asset
merger otherwise reports duplicate resources). Rebuild and sync after frontend edits.
Generated web assets, SDK paths, dependencies and APKs are ignored by git. The wrapper
is pinned to Gradle 8.14.3. If its initial download times out, retry on a working
connection or raise `networkTimeout` in `gradle-wrapper.properties` locally.

Capacitor SystemBars handles the on-device desktop's insets natively (see Full screen above);
`adjustResize` supports keyboard resizing. Android Back first follows WebView
history and otherwise returns to the chooser. A swipe in from the middle of the left edge is left to
the page, which opens the focused window's side drawer (see *Swiping in from the left edge* under
*Touch screens*). It does not yet close desktop windows or
OS dialogs. The debug APK was smoke-tested on an Android 16 emulator (chooser, address checks,
on-device desktop, Custom Tab, Disconnect, the plugin). Physical-device keyboard, rotation,
cutout, Back/history and accessibility testing, and Android versions before 16, remain to be done.

Official references: [Capacitor setup](https://capacitorjs.com/docs/getting-started/environment-setup),
[workflow](https://capacitorjs.com/docs/basics/workflow) and
[configuration](https://capacitorjs.com/docs/config). The normal web frontend and
its deployment are unchanged.

## MvL Agents app (Android and iOS)

**MvL Agents** is a thin native app around the server's Agents page (`https://<server>/agents`):
it ships no frontend of its own and loads the live site, so it is always the deployed version. It
exists because an installed web app on iPhone can't hide the keyboard's ^ ∨ ✓ accessory bar and
leaves awkward empty space around the keyboard and at the bottom; a native shell controls both.
The server defaults to `https://mennovanleeuwen.nl` and can be changed in the app's *Server
settings* (long-press the app icon; also on the "can't reach the server" screen), with the same
HTTPS and address checks as the MvL OS app. Changing the server, or *Sign out and clear*, signs
the app out of the old server (best effort) and deletes everything the app kept for it first.

**Reload and clear cache.** Inside the page, the Agents settings' Overview has *Check for update &
reload* and *Clear cache & reload* (as on the desktop: the service worker and its caches go, the
sign-in and the page's own storage stay). For when the page won't load: on Android, *Server
settings* has *Clear cache* (*Open Agents* reloads) and the error screen *Clear cache and try
again*, which work as in the MvL OS app (cookies stay; the page's storage in the app goes too, see
"Starting on a slow network" above). On iOS, *Server settings* has *Reload* and *Clear cache*, and
the error screen *Clear cache and try again*; iOS can delete by type, so only the disk, memory and
Cache Storage caches and the service worker registrations go
(`WKWebsiteDataStore.removeData`), never cookies or the page's storage.

**iOS and the service worker.** WKWebView in an app runs service workers only for the app's
*app-bound domains* (`WKAppBoundDomains` in Info.plist), so the iOS app doesn't get the cached
start yet: it loads the page from the network every time. Adding the key isn't free: once an app
has it, WebKit limits cookie access through `WKHTTPCookieStore` (which the app sign-in uses to put
the session into the WebView) to those domains, so signing in to a server entered in *Server
settings* would stop working. It needs another way to hand the session to the WebView first.
The site recognises the app by the user agent suffix ` MvLAgentsApp/<version>`
(`src/os/nativeApp.ts inAgentsApp`, and `<html data-native-app="agents">` on the page for
styles); like ` MvLOSApp/` it grants nothing.

- **Android** (`nl.mvlos.agents`): the `agents` flavor of the Android project in `mobile/android`,
  sharing the MvL OS app's cloud WebView (`CloudActivity`) without the chooser or the bundled
  desktop (Capacitor's staged web files and activity are left out of its APK). Edge to edge with the
  status and navigation bars kept; their insets, the cutout's and the keyboard's reach the page as
  `env(safe-area-inset-*)` and padding, so the composer sits right above the keyboard
  (adjustResize behaviour). Back goes back within /agents and then leaves the app; a swipe in from
  the middle of the left edge opens the sidebar drawer instead (see *Swiping in from the left edge*
  under *Touch screens*). Android 9 or newer.
- **iOS** (`nl.mvlos.agents`): a small native Swift app in `mobile/ios` (UIKit and WKWebView, no
  Capacitor and no dependencies; for a remote page Capacitor would only add a bridge to disable).
  The keyboard accessory bar is removed (WebKit's content view gets a run-time subclass whose
  `inputAccessoryView` is nil), the web view adds no content insets of its own
  (`contentInsetAdjustmentBehavior = .never`; the page pads with `viewport-fit=cover`), and it ends
  right above the keyboard, with WebKit's own keyboard insets and scrolling switched off. The
  status bar follows the page's colours. WebKit's back swipe is off: a swipe in from the left edge
  opens the sidebar drawer on a phone, and goes back a step where there is none (an iPad's wider
  layout); see *Swiping in from the left edge* under *Touch screens*. iOS 16 or newer.

**Security model** (both platforms):

- No JavaScript bridge, script message handler or injected script: the page gets what a website
  gets. Android keeps the cloud desktop's rules (own `:cloud` process and WebView data, no file or
  content access, photos and files only through the system's camera app and pickers, see *File inputs*
  above, downloads not supported).
- Only the configured server's exact origin (scheme, host, port) loads, and on it only `/agents`
  and the places under it (`CloudPolicy.classify(…, "/agents")`, `Policy.swift`, unit-tested).
  The rest of the same server (the desktop, "Open in MvL OS ↗" links, `/play/…`) opens in the
  browser after a tap, like another site: the app is the Agents app, the desktop isn't built for
  its keyboard and insets, Back stays simple, and the microphone grant never reaches other pages of
  the server. Paths with dot segments or encoded dots and slashes never count as `/agents`. Other
  sites, mail and phone links open in the browser or the system after a tap; redirects and scripts
  open nothing.
- Signing in uses the app sign-in above with `app=agents` and the redirect `nl.mvlos.agents:/oauth`:
  a Custom Tab on Android, `ASWebAuthenticationSession` on iOS (which shares Safari's sign-ins with
  GitHub and Google and catches the redirect itself, so iOS registers no URL scheme). The app
  redeems the code itself and puts the checked cookies into its WebView (`WKHTTPCookieStore` on
  iOS). GitHub's and Google's pages never load in the app; linking a sign-in or connecting Google
  Calendar is done in a browser (the site already says so: `inCloudApp`). The app checks the
  server lists `agents` in `GET /api/auth/app` first, so an older server is reported as needing an
  update instead of sending the code to the MvL OS app.
- **Microphone:** the Agents dictation records with `getUserMedia`. Unlike the MvL OS cloud
  desktop (which denies it), MvL Agents grants audio capture only to the configured server's own
  origin, only while one of its `/agents` pages is shown, and only after the system permission
  (Android `RECORD_AUDIO`, asked on first use; iOS `NSMicrophoneUsageDescription`, main frame
  only). Camera capture by the page, protected media and location are always denied. Attaching a photo
  goes through a file input, which hands the page only the photo taken: the camera app on Android (no
  permission), the system's camera sheet on iOS (that needs `NSCameraUsageDescription`).
- **Native Google sign-in** (Android's account picker) is off in MvL Agents: it needs an Android
  OAuth client for `nl.mvlos.agents` and the release key's SHA-1 in the server's Google Cloud
  project (`keytool -list -v -keystore mvl-agents-release.jks -alias mvl-agents`), added to
  `GOOGLE_SIGNIN_ANDROID_CLIENT_IDS` on the server, and the build property
  `-PmvlosAgentsNativeGoogleOrigins=https://mennovanleeuwen.nl`. Until then Google and GitHub sign
  in through the browser, which needs nothing extra.

**Install.**

- Android: download `MvL-Agents-<version>.apk` from the GitHub release and open it, allowing
  installs from that app when Android asks. Later releases install over it (same signing key).
- iPhone/iPad: `MvL-Agents-<version>.ipa` is unsigned. Sideload it with AltStore, SideStore or
  Sideloadly, which sign it with your Apple ID. With a free Apple ID the signature lasts 7 days:
  AltStore and SideStore refresh it in the background (Sideloadly by installing again), and a free
  ID can have 3 sideloaded apps at a time. No Apple Developer account, TestFlight or App Store is
  involved.

**Release files.** Publishing a GitHub release runs
[`.github/workflows/apps.yml`](.github/workflows/apps.yml) (also by hand, with a release's tag):
it builds the signed release APK of the `agents` flavor on Ubuntu and an unsigned IPA on macOS
(`xcodegen generate`, `xcodebuild … CODE_SIGNING_ALLOWED=NO`, `Payload/MvL Agents.app` zipped into
the `.ipa`), and attaches both to the release as `MvL-Agents-<version>.apk` and
`MvL-Agents-<version>.ipa`. The version is the tag's (`v2.16.0` → `2.16.0`), and the build number
(Android `versionCode`, iOS `CFBundleVersion`) is `major*10000 + minor*100 + patch` (21600), so it
only goes up; minor and patch must stay below 100.

The APK is signed with the release keystore from four repository secrets. Without them the job
fails rather than attaching a debug-signed APK, because an APK signed with another key can't update
the installed app. Keep the keystore and its passwords safe outside the repository: losing them
means every user has to uninstall and reinstall. Make the keystore once:

```sh
keytool -genkeypair -v -keystore mvl-agents-release.jks -alias mvl-agents \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=MvL Agents"
base64 -w0 mvl-agents-release.jks   # the value of ANDROID_KEYSTORE_BASE64
```

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | the keystore file, base64 on one line |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password |
| `ANDROID_KEY_ALIAS` | `mvl-agents` |
| `ANDROID_KEY_PASSWORD` | the key password (with a PKCS12 keystore, as keytool makes by default, the same as the keystore password) |

**Build locally.** Android, after the setup in "Build and try" above (the agents flavor doesn't need
`pnpm build`; `npm run sync` needs `dist/` or an empty `mobile/www/index.html`):

```sh
cd mobile/android
./gradlew --no-daemon assembleAgentsDebug testAgentsDebugUnitTest
adb install -r app/build/outputs/apk/agents/debug/app-agents-debug.apk
```

A release build reads the keystore from `ANDROID_KEYSTORE_FILE` (a path) and the three other
variables above, with `-PmvlosVersionName=X.Y.Z`; without the keystore it makes an unsigned APK.
`-PmvlosAgentsServer=https://…` changes the built-in default server.

iOS, on a Mac with Xcode 16 or newer:

```sh
brew install xcodegen
cd mobile/ios
xcodegen generate        # makes MvLAgents.xcodeproj (not committed) from project.yml
open MvLAgents.xcodeproj # choose your team under Signing to run it on a phone
```

What is verified: the Android flavor builds, its release signing and version, and its unit tests
(navigation scope, microphone origin, sign-in redirect), and the server's allowlist in
`pnpm check:auth-identities`; the iOS app's address and navigation logic was compiled and checked
with Swift on Linux and its project generated with XcodeGen. On an Android 15 emulator the file inputs
were tried for real: a photo from the camera app, one and several from the photo picker, a document,
cancelling each, no camera app, and the app ended while the camera was open. Not yet verified: the iOS build itself
(first run in the release workflow), and both apps on real phones (keyboard, insets, dictation,
sign-in).

## Look and themes

The design follows Omarchy: square windows with a 2px accent border on the active one, a solid
bar, one monospace face, and colours from Omarchy's own theme palettes
([`src/os/omarchyThemes.ts`](src/os/omarchyThemes.ts), generated from
`/usr/share/omarchy/themes/*/colors.toml`). Day is Flexoki Light, night is Tokyo Night, and
"auto" follows the OS. The sun/moon button in the bar toggles; right-click it (or the desktop)
for every Omarchy theme and accent overrides. `theme list` / `theme <name>` in the terminal too.

### UI scale

Settings → Appearance → *UI scale* makes all of MvL OS bigger or smaller, like the browser's zoom:
75, 80, 90, 100, 110, 125, 150, 175 or 200%. Ctrl + (or Ctrl =) and Ctrl − step through the
same levels and Ctrl 0 goes back to 100% (Cmd on a Mac); the browser itself doesn't zoom as well.
An app that zooms its own content with those keys keeps them while it has the focus: the terminal,
PDFs and Files. The scale is kept per device (`localPref`, not synced), so a phone and a 4K desktop
each keep their own, and it falls back to 100% when storage is blocked.

Games keep their own size: their window content and anything they float over the page undo the
scale (the window frame around them still scales). A game's own page (`/play/<id>`) isn't scaled
at all, so the browser's zoom applies there. The phone layout follows the real screen width, not
the scaled one, so 200% on a desktop stays a desktop and 75% on a phone stays a phone.

How it works ([`src/os/uiScale.ts`](src/os/uiScale.ts)): CSS `zoom` on the root element, so the
shell, apps, menus, dialogs, notifications and portals all scale together. With that, the browser
keeps two kinds of numbers apart:

- **Screen pixels:** pointer events (`clientX`), `getBoundingClientRect`, `window.innerWidth`, the
  visual viewport and `elementFromPoint`. They don't change with the scale.
- **Page pixels:** style lengths (`left`, `width`, transforms), `offsetWidth`, `clientWidth`,
  `scrollTop`. One page pixel is `uiScale()` screen pixels.

Code that puts something where the pointer or another element is (dragging, menus, popovers)
converts with `toUi()`, `uiPoint()` or `uiRect()`, and sizes things to the page with `viewW()` and
`viewH()` instead of `window.innerWidth`/`innerHeight`. A ratio of two screen-pixel numbers (where
on a canvas the pointer is, as a share of its rect) needs no change. In CSS, `vw`, `vh` and the safe
areas are screen units, so they are divided by `var(--ui-scale, 1)`. A game, or anything else that
must keep the browser's own scale, gets the class `ui-native`. Browsers without the standardized
`zoom` (Chrome and Edge before 128, Firefox before 126, older Safari) don't get the option;
their native browser zoom shortcuts remain available. Desktop placements record the real screen
class separately from scaled dimensions, so a desktop at 200% still restores desktop positions.

### Selecting text

Like a desktop, the chrome can't be selected: dragging across title bars, the dock, menus,
sidebars, toolbars, list rows, icons or a game, or double-clicking a label, highlights nothing, a
long press on it gets no text callout and a tap no grey flash. Text that is there to be read and
copied can: fields, the terminal, Xed and every Markdown preview, Agents' messages and tool output,
the mail being read (subject, people, the message), notes and stickies, a contact's card, a
read-only event's place and notes, PDF text, the Viewer, Preview's and Photos' info, Spotlight's
previews, answers and sums, the CV page, inline code and error messages. Ctrl+A selects the text
area you clicked in (or a field's text), never the whole page, and apps that select their own
items with it (Files, Photos, Archive) still do. Pictures and links on the chrome don't drag out
of the page; rows meant to be dragged still do.

Editable fields (inputs, text areas and rich-text editors) disable font ligatures and contextual
alternates so punctuation such as `http://host/path`, `//`, `..` and `...` remains visually
separate. This changes only font rendering: text values, selection and caret positions stay intact.

For developers it is one rule, under *Text selection* at the top of
[`src/styles.css`](src/styles.css): `body` is `user-select: none`, and fields, `code` and anything
with the `selectable` class (or `data-selectable`; `copyable` for an error or notice) opt back in.
Mark the element that holds the content, not each line. Ctrl+A and the picture drags are handled
in [`src/os/selection.ts`](src/os/selection.ts). So is a Firefox quirk: once a text field has had
the focus, a drag in selectable text inside a `user-select: none` page selects nothing, so for the
frame in which a press in selectable text starts a selection the page is selectable (an
`html[data-selecting]` rule), and the rules apply again right after.

## Workspaces and the dock

Like Omarchy, the desktop has workspaces ([`src/os/wm.tsx`](src/os/wm.tsx)): the numbers in the
top bar are workspaces 1 to 9, not windows. Exactly one is on screen; the others' windows are
hidden but keep running (a game keeps its state, a terminal its history). The bar always shows 1
to 5 and any later one with windows; the one on screen is underlined and empty ones are dimmed.
Click a number (or scroll over them) to go there, and right-click one for its windows. New windows
open on the workspace on screen. Sticky notes, the shortcuts note and widgets are part of the
desktop rather than windows, so they show on every workspace.

Super is Omarchy's key, but the system keeps it, so a web page never sees it; the site uses Alt:
**Alt+1…9** goes to a workspace, **Alt+Shift+1…9** moves the focused window there (and goes with
it, like Hyprland's `movetoworkspace`), **Ctrl+Alt+← →** steps through them. These work everywhere,
the terminal included, except that on a Mac a text field keeps Option+digit for typing characters.
**Ctrl+Space** opens Spotlight, and **Ctrl+K** (or Cmd+K) opens All apps — also from anywhere,
including the terminal. Settings → Spotlight can point Ctrl+Space at All apps instead, which gives
Ctrl+K back to Spotlight. Ctrl+Space is best-effort: some OSes and input methods keep that chord,
so the page never sees it, the same way Super never reaches a web page.

**Ctrl+Q** (Cmd+Q on a Mac) closes the focused window, also best-effort: a browser that never
delivers the key still quits. A context menu or Spotlight closes first, and an open dialog keeps
the window. **Ctrl+F** is that window's own search when the app has one, instead of the browser's
find: Files filters names in the open folder, PDF finds in the document, Agents focuses the thread
search (the memory search on that view; a folded sidebar opens, and a narrow window shows the
list), Settings focuses its search, and Terminal searches the front tab's scrollback. A program that has the terminal's keys,
such as nano, still receives Ctrl+F. Other apps keep the browser's find.

The top bar itself ([`src/os/TopBar.tsx`](src/os/TopBar.tsx), [`src/os/topbarPrefs.ts`](src/os/topbarPrefs.ts))
holds the MvL OS menu, workspaces, clock, search, activity, Minecraft status, theme and
notifications. Minecraft status is on by default away from `/cv`, and off on `/cv` (the opposite of
the earlier CV-only rule). Right-click the bar to **Unlock the top bar**, then drag a widget
to reorder it, or use *Show or hide* for each widget. On touch screens, long-press the locked
bar to unlock it, then drag the ↔ handles below its items. Tap a handle for *Move left*,
*Move right* and **Lock the top bar**; keyboard users can focus a handle and use Left/Right.
Widget taps and scrolling outside the handles still work. Escape, a cancelled touch or losing
focus cancels the drag without saving its preview. **Lock the top bar** when you are done. A
click that does not move still activates the widget. The
layout is kept in this browser, and follows your account when you are signed in.
A window's menu (right-click its title bar) has *Move to workspace*, and dragging a window onto a
number in the bar moves it there. Each window's workspace is saved with the window layout; which
workspace is on screen is kept per browser. Phones have room for one workspace, so there the
numbers don't show and every window is reachable as if there were just one.

**One workspace per tab** ([`src/os/tabWorkspaces.ts`](src/os/tabWorkspaces.ts), on unless turned
off in Settings → Windows): every open tab of MvL OS in a browser gets a workspace of its own, like
monitors in Hyprland, and its browser tab title says which (`MvL OS · 3`). A tab owns its workspace
by holding a [Web Lock](https://developer.mozilla.org/docs/Web/API/Web_Locks_API) named after it
for as long as it is open; the browser lets go of it when the tab closes or crashes, so the other
tabs always know which workspaces are taken (a BroadcastChannel and a waiting shared request on
each taken lock tell them the moment that changes). The tab's workspace is kept in sessionStorage,
so a reload gets the same one back; a duplicated tab finds it taken and looks for another. A tab
that opens takes, in order: the workspace it had before a reload; the lowest workspace a closed tab
left windows on (*Adopt left-behind workspaces*; on the new tab page, `/?newtab`, only when
*…also as the new tab page* is on, since every Ctrl+T would otherwise take one over); the lowest
empty one; any other free one. When all nine have a tab, it shares them as before. The bar marks
the other tabs' workspaces with a dot; going to one is refused with a notification (a page can't
bring another browser tab forward), and the arrow keys and the scroll wheel step past them. Moving
a window to another tab's workspace sends it to that tab (the window layout is synced between
tabs), and this tab stays where it is. A window asked for that is in another tab (from the dock,
Spotlight, or an app that has one window, like Settings) offers to be brought over instead. This
needs *Last windows*, where the tabs share one window layout, and is off on phones. Other devices
are not involved: locks are per browser.

The dock keeps the pinned apps and launchers, and every open app that isn't pinned gets an item of
its own after them, past a thin divider, like macOS ([`src/os/Shell.tsx`](src/os/Shell.tsx),
`Dock`). An installed artifact's window counts as its launcher's, not Artifacts' (`windowDockId`).
So a minimized window can always be brought back, on a phone too, where the dock comes
back with the bar at the bottom. An app's dots show how many windows it has (with a count when
there is more than one), on every workspace. Clicking an app opens it or brings its most recent
window back, switching to that window's workspace; clicking again minimizes it, or with several
windows brings the next one forward. Right-click (or long-press) an app for its windows by title,
with their workspace. Its item goes when its last window closes. Notes and widgets never get one.

**Phone dock.** Settings → Dock → *Phone dock* → *Apps shown in the dock* (1 to 8, default 4, on this
device only) is how many pinned or open apps the dock shows on a phone-sized screen before the rest
go under **More**. *All apps*, *Trash* and *More* itself are extra and do not count, so the default
is four apps plus those three. The width still decides first: fewer show on a narrow screen (or
with an open app that adds a divider), and a higher number never makes the dock wider than the
screen. The More pop-up scrolls inside itself when there are many apps. Open apps keep their place;
pinned ones move under More first. The desktop dock is unchanged.

Settings → Dock → *Show the dock* picks when the dock shows (always, auto-hide when a window covers
it, or always auto-hide). Windows snapped left, right or to a corner keep room for the dock unless
it always auto-hides; turning off *Reserve dock space for snapped windows* (on this device only,
[`src/os/dockPrefs.ts`](src/os/dockPrefs.ts)) lets them use the height under the dock too, with the
top bar and the usual gaps kept. Snapped windows re-fit when it changes. Maximized windows are not
affected: they only leave room when the dock is always shown.

## Moving windows with a key

Like Hyprland, a window can be dragged by holding a key and dragging anywhere on it
([`src/os/Window.tsx`](src/os/Window.tsx), `modPressDown`; the choice is in
[`src/os/modDrag.ts`](src/os/modDrag.ts)). **Ctrl+left-drag** moves it, snapping and all, like
dragging its title bar. **Ctrl+right-drag** resizes it from the corner nearest the pointer when you
press: that corner follows the pointer and the opposite one stays put (there is no menu for it).
Settings → Windows picks the key: Ctrl (the default), Alt, or off. A phone has no keys, so it
never does this.

Ctrl+click means something in apps (adding to a selection, opening a link in a new tab), so a press
with the key only starts watching: within 4 px of where it went down, nothing has happened and the
click reaches the app whole. Beyond that the window takes the drag: the app is told the gesture is
off with a `pointercancel` on `window` (which ends a rubber band), it sees no more moves, the
browser's own drags and text selection are held back, and the click after the release is
swallowed. Files and Photos added to a selection with a box on Ctrl+drag over empty space; Shift+drag
does that now. A file or photo dragged with the key held moves the window too (copy with Ctrl+C and
Ctrl+V instead of Ctrl+drag). An app that uses the key with the mouse itself opts out: `ownsModifierDrag` in
its `AppMeta` (`src/os/apps.tsx`, set for Games) or `data-no-mod-drag` on an element (the
terminal's screen, while a program reads the mouse). A drag that starts over an iframe (the PDF
viewer) never reaches the page, so it can't be taken.

## Drag and drop

Things can be dragged wherever they make sense ([`src/os/dnd.ts`](src/os/dnd.ts)): desktop icons
(several at once, as a pile with a count), rows in Files, apps and launchers in All apps, rows
in Archive, and photos in Photos (see Photos below). They land on desktop folders and the desktop itself, Files windows (a folder, the
folder on show, a place in the sidebar, the Trash), the dock, and the windows of apps that show
files: Preview, Player, Omamp, PDF, the Viewer, Archive and Xed show what is dropped on them, and
a sticky note takes a launcher as a link. A message being written in Mail attaches the files dropped
on it (from the computer, Files or the desktop) and takes a launcher as its link in the text, and
the Calendar imports the events of a dropped `.ics` file (shown first, into the calendar you pick) and
Contacts the cards of a dropped `.vcf`, whether they come from the computer, Files or the desktop.
Within one library (or within this browser) files move;
between Seafile's libraries and this browser they copy, and Ctrl or Alt copies, Shift moves.
What a drop would do shows on the cursor (+ copy, → move, ↗ link or pin, ⏎ open, 🗑 delete), and
where it would land is outlined. Holding a drag over a folder for a moment opens it, in Files and
on the desktop, so it can go on further in. Names already there ask first: replace (Seafile keeps
the old one in its trash), keep both (the newcomer gets a number, `notes 2.txt`), or skip
([`src/data/fileDrop.ts`](src/data/fileDrop.ts), [`src/data/transferPlan.ts`](src/data/transferPlan.ts)).
Ctrl+Z on the desktop or in Files puts back what the last drag moved. Files from the computer
upload where they are dropped, and in Chrome a file dragged out of Files to the computer is
saved there. Launchers and apps dropped into a folder become `.desktop` files in it.
The Agents composer takes files from the computer, Files and the desktop as attachments (a
launcher is typed in as its address; a folder is turned away with a note, since there is nothing in
it to read), and the Terminal pastes the paths of files and folders onto the line (below).

For an app that wants drops (attachments, say), the contract is one hook on an element:

```ts
const ref = useRef<HTMLDivElement>(null)
useDropTarget(ref, {
  accept: (drag) => (drag.os || drag.items.some((i) => i.kind === 'file') ? 'copy' : null),
  drop: async (drag) => attach(drag.os ? await drag.files() : drag.items),
})
```

`drag.items` are the MvL OS items (`file` with its path, Seafile's `seafile://…` or a filesystem
path, and a `launcher` when it is a `.desktop` file; `launcher`, `app`, `entries` of an archive,
`icon`), `drag.os` says files from the computer, whose `File`s `drag.files()` gives at the drop,
and `drag.keys` the modifier keys. `accept` answers what a drop would do (`'move'`, `'copy'`,
`'link'`, `'open'`, `'trash'`) or null; elements inside the target can carry `data-drop="…"`,
and the target is then asked about that spot first (the folder under the pointer, say). The
innermost target that takes a drag gets it, its highlight is `[data-drop-over]` in CSS, and the
same target works for the browser's own drags, MvL OS's pointer drags and a finger.

## Editing content

Everything the site says lives in [`src/data/profile.ts`](src/data/profile.ts): headlines on the
sticky note, projects, contributions, skills and experience. The terminal's filesystem
(`~/cv.md`, `~/projects/*/README.md`, ...) is generated from the same file.

Markdown renders the same everywhere it shows (Xed's preview, Notebook, Spotlight and the Agents
app's answers), through one parser of our own in [`src/data/markdown/`](src/data/markdown):
CommonMark's blocks and inlines (emphasis nests in any combination, setext and ATX headings,
nested and loose lists, quotes, fenced and indented code, reference links, escapes and hard
breaks) plus GitHub's tables, task lists, `~~strikethrough~~` and bare URLs. Fenced code is
coloured for about 20 languages (TypeScript/JavaScript, JSON, shells, Python, Go, Rust, C-like
languages, CSS, HTML/XML, YAML, TOML, INI, SQL, diff, Markdown, Dockerfile). Since the Markdown
often comes from a model, raw HTML shows as text, only http(s), mailto and relative links become
links, and pictures load from https or `data:` images only. `pnpm check:markdown` runs the
parser's tests. Footnotes are not supported.

### Emoji shortcodes

`:rofl:`, `:+1:`, `:fire:`, `:flag_jp:` and about 1,900 other Discord, Slack and GitHub names turn
into their emoji ([`src/data/emoji/`](src/data/emoji)). Markdown shows them outside code (agent
replies, notes, previews, the terminal's `agents` view), and unknown names stay as written. In the
Agents message box and the Notebook editor, typing `:` and two letters opens a list of matching
names (arrows, Tab or Enter pick, Escape closes, a tap picks it on touch), and a finished `:name:`
followed by a space or punctuation is replaced at once. Code spans, fenced blocks, URLs and times
like `12:30:45` are never touched. Settings → Language & region turns the typing part off (per
browser); showing shortcodes in text is always on. The names are generated from emojibase's
GitHub and iamcal shortcode lists (MIT; skin-tone variants left out) into `data.ts`, a separate
chunk of about 17 kB gzipped that loads the first time a text or the box needs a name, so the
main bundle only carries the small matching code. `pnpm check:emoji` runs its tests.

### Visual blocks

A fenced block with the language `visual` holds a small JSON spec that draws as a picture in every
Markdown preview (Notebook, Xed, Spotlight, the Agents app's answers, READMEs and comments), so a
model or a note can show a diagram instead of describing one ([`src/data/visual/`](src/data/visual)):

````md
```visual
{"type": "grid", "pattern": ["PP", "PP"], "key": {"P": "icon:oak_planks Oak planks"},
 "via": "Crafting grid", "result": "icon:crafting_table Crafting table"}
```
````

- **Kinds.** `flow` (nodes and arrows with labels, laid out in ranks by our own layered layout in
  `layout.ts`; `direction` down or right, node shapes box, round, diamond and circle, `group` boxes
  nodes together), `grid` (rows × cols of slots, an arrow with `via` on it, the result with counts:
  a Minecraft recipe, cooking or smelting; several in `grids` for a chain; `pattern` and `key` as
  Minecraft writes them), `tree`, `timeline`, `chart` (bar, line or pie), `cards`, `list` (below),
  `table`, `scene` (a free drawing, below) and the data kinds below: `waterfall`, `breakdown`,
  `compare`, `progress`, `stats`, `calendar`, `heatmap`, `status` and `matrix`. A list of specs in one block draws them one under
  the other. Table cells can hold a tiny sparkline: `"spark:1,4,2,6 €380"` or `{"spark": [1,4,2,6]}`.
  A timeline marks the current step with `"current": true` on an event (or `"current": 2` on the
  timeline); earlier events show as done and later ones muted. The whole schema is the `VisualSpec`
  type in [`spec.ts`](src/data/visual/spec.ts).
- **Forgiving.** Small models write it, so comments, trailing commas, single quotes, unquoted keys
  and missing commas are fine, fields have aliases (`edges`/`links`, `from`/`source`), a missing
  `type` is guessed from the fields (`days` makes a calendar only when keyed by dates, a row's
  `status` a status board only when it is a state word like `down`, not `done`), edges may be
  strings (`"a -> b: label"`) and an edge to a name that was never listed makes that node. A spec that leaves nothing to draw shows what is wrong and
  in which field (`edges[2].to`), with the block as written under it, never a blank. While an
  answer is still streaming in, an unfinished block shows *Drawing…*. `validateVisual` and
  `parseVisual` are exported for the server side too.
- **Scenes.** `{"type": "scene", "title": "…", "caption": "…", "svg": "<svg viewBox='0 0 400 250'>…</svg>"}`
  is a drawing the model writes itself as SVG, for what boxes and arrows can't show (a machine
  setup, a room, a circuit). The SVG is untrusted, so [`svg.ts`](src/data/visual/svg.ts) reads it
  with its own small XML reader and keeps only an allowlist: the elements `g`, `rect`, `circle`,
  `ellipse`, `line`, `polyline`, `polygon`, `path`, `text`, `tspan`, `defs`, `linearGradient`,
  `radialGradient`, `stop`, `marker`, `pattern`, `clipPath`, `use`, `title`, `desc`, `image` and
  `style`, and only geometry, paint, text, marker, `id`, `class`, `transform` and `style`
  attributes. Scripts, `foreignObject`, animation, links, nested `<svg>`, event handlers and a
  DOCTYPE (its entities are never expanded) go with everything in them; `href` may only point at
  `#id` in the drawing (a `use` not at itself or at another `use`), `url()` only at `#id`, and a
  `<style>` or `style` keeps only rules of allowed properties, without `@import`, escapes or
  outside URLs. A new document is then written from that tree (never the model's text), and shown
  as an `<img>` of a `data:` URL, where no script runs and nothing outside loads even if the
  sanitizer missed something. Colours `accent`, `fg`, `bright`, `muted`, `bg`, `panel`, `border`
  and the theme's hues (`red` … `magenta`), bare or as `var(--accent)`, are the current theme's,
  and the drawing is redrawn when the theme changes; other colours stay as written.
  `<image href="icon:<slug>">` (or an `icons` list with x, y and size) places an icon library
  picture, fetched and put inside the drawing as a `data:` PNG; a missing one is a dashed tile
  with its first letter. Up to 120,000 characters and 3,000 elements; a drawing with nothing safe
  left shows what was left out. It zooms like a flow, with *SVG* and *PNG* buttons that save it
  with the theme's background.
- **Lists.** `{"type": "list", "items": [{"image": "image:<id>", "title": "Calbee Jagabee うすしお味",
  "text": "…", "fields": {"Quantity": "Lots!"}, "note": "…"}]}` draws rows as a saved shopping list
  does: a big rounded picture on the left (104 px, 72 px on a phone, where the text wraps beside
  it), a bold numbered title (`"numbered": false` drops the numbers), a line of text, bold label
  rows, a note in italics and thin lines between the rows. `fields` may also be pairs, `{label,
  value}` or `"Label: value"` strings, and `quantity`, `price`, `where` on the item become rows too.
  `"checked": false` adds a checkbox; ticking it only changes what is shown (the answer itself is
  not edited, so a reload shows it as written). The old `"type": "list"` that meant cards still
  reads, as a list. A `"rating"` on a list item or card shows stars out of 5, or `"8/10"` with a
  small bar for another max.
- **Checklists.** A list with any checkbox shows a `4 of 9 done` header with a thin progress bar,
  mutes and strikes through done rows, and has a Hide/Show done button (`"hideDone": true` starts
  hidden). `"group": "Clothes"` on rows (or `"groups": [{"title": "Clothes", "items": [...]}]`) adds
  headings with their own `2/5` count. `checklist`, `todo`, `todos`, `packing` and `tasks` are list
  types with a checkbox on every row.
- **Waterfall.** `{"type": "waterfall", "unit": "€", "start": {"label": "Start", "value": 400},
  "items": [{"label": "Salary", "value": 3000}, {"label": "Bills", "value": -1600}], "end":
  {"label": "End", "value": 1800}}` shows how money (or stock, or hours) got from one balance to the
  next: a row per amount with a floating bar on one scale, the signed amount and the running balance.
  In is green, out orange, start and end the accent, and a balance below zero gets a zero line.
  `start` and `end` may be bare numbers; without a start it counts from 0, without an end it is
  worked out. An end the items don't add up to gets an *Unaccounted* row with the difference (and
  the model is told both sums). `"subtotal": true` on a row shows the balance so far. Also
  `cashflow`, `bridge` or `balance`.
- **Breakdown.** `{"type": "breakdown", "unit": "€", "total": 3000, "items": [{"label": "Rent",
  "value": 900}]}` draws the parts of one whole as a stacked bar, with a row per part (colour, name,
  amount, share) in the order given. What the parts leave of `total` is a muted *Left* (`"rest":
  "Free"` renames it); without a total it is their sum, and parts past it say how much over, with a
  line where the total sits. More parts than theme hues repeat them in lighter tints. Also `split`,
  `share`, `allocation` or `composition`.
- **Progress.** `{"type": "progress", "unit": "€", "items": [{"label": "Entertainment", "value":
  81.99, "max": 125}]}` draws a bar per row filled `value`/`max` with `€81.99 / €125 · €43.01 left`
  (or `€12 over`, with a line at the limit); green under 75%, yellow to 100%, red past it. Two or
  more rows with different limits get a total (`"total": false` drops it, `true` always shows it).
  Something to reach instead of stay under is a goal: `"good": "up"`, a row's `goal` or `target`, or
  the `goal` type; its bar is the accent colour with `€20 to go`, then green and *reached*.
  Aliases: `budget`, `meter`, `goal`, `quota`;
  `spent`/`used`/`current` for `value`, `limit`/`budget`/`goal`/`target` for `max`; a value without
  a max up to 100 reads as a percentage.
- **Stats.** `{"type": "stats", "stats": [{"label": "Spent", "value": "€192.27", "change": "+12%",
  "good": "down", "trend": [120, 150, 192], "note": "vs November"}]}` draws up to four KPI tiles
  across, in even rows (six as 3 + 3; two across on a phone): label, big value, a ▲/▼ change coloured by whether it goes the `good`
  way (screen readers hear "up"/"down"), a sparkline from `trend` and a note. Also `kpi`, `metrics`
  or a `{"Spent": "€192"}` map.
- **Compare.** `{"type": "compare", "unit": "€", "columns": ["Oct", "Nov", "Dec"], "items":
  [{"label": "Income", "values": [2900, 2900, 3100], "good": "up"}, {"label": "Bills", "values":
  [900, null, 940], "good": "down"}]}` puts the same categories side by side over 2 to 8 named
  periods. Two draw as two thin bars per row on one scale with the numbers and the change beside
  them (`€312 → €380`, `+€68, +22%`); three or more as columns of numbers with a thin bar under each
  and the last change at the end, scrolling under the fixed name when they don't fit. The change is
  green or red by `good`, for the whole visual or per row; `"total": true` makes a row a bold result
  with a rule above it. Two sides may also be `"a": "Nov", "b": "Dec"` with `a` and `b` on the rows
  (or `before`/`after`, `old`/`new`, `last`/`this`), where a missing a is *new*, a missing b *gone*.
- **Tables and cards.** A table column of numbers, currencies, signed amounts or percentages is
  aligned right, and a last row called *Total*, *Net* or *Sum* is bold with a rule above it. Cards
  fill the width in even rows, and a badge that doesn't fit beside the title goes under it.
- **Calendars.** `{"type": "calendar", "month": "2026-12", "unit": "€", "days": {"3": {"value":
  42.5, "label": "Groceries"}, "15": {"mark": "✓"}, "24": {"label": "Rent due", "color": "red"}}}`
  draws a month grid (Monday first unless `"weekStart": "sunday"`, today outlined): numbers tint
  the cell on an accent scale, marks show centred, and tapping a day shows its label under the
  grid. `days` may be keyed by date or day of the month, a list of `{date, …}` or of date strings
  (all ✓); `months` draws several grids, and `month` is inferred from the dates when left out.
- **Heatmaps.** `{"type": "heatmap", "rows": ["Groceries"], "columns": ["Mon", "Tue"], "values":
  [[12, 0]], "unit": "€"}` draws a grid of cells tinted by value with a min → max legend; `null` is
  hatched, a narrow screen scrolls the grid under fixed row labels, tapping a cell shows its value,
  and `"scale": "diverging"` centres on 0 (or `mid`) in red and green. `values` may also be an
  object of objects or `{row, column, value}` triples.
- **Status boards.** `{"type": "status", "items": [{"label": "Backups", "state": "ok", "note":
  "Last run 03:00"}, {"label": "VPN", "state": "down"}]}` draws a summary with the worst state first
  (`5 ok · 1 warning · 1 down`) and rows with a dot plus the state word (never colour alone).
  States are `ok`, `warn`, `down`, `info`, `off` and `pending`, with synonyms (`up`, `healthy`,
  `degraded`, `error`, `✓`…); `groups` (or `group` on rows) makes sections, and `items` may be a
  `{"Backups": "ok"}` map.
- **Matrices.** `{"type": "matrix", "options": ["Framework 13", "ThinkPad X1"], "criteria":
  [{"label": "Price", "weight": 2}, "Battery"], "scores": [[4, 3], [4, 5]], "best": "Framework 13"}`
  compares options (columns) on criteria (rows): 1–5 as dots, yes/no as ✓/✗, short text as written,
  a weighted total, and the pick (`best`, else the highest total) in the accent colour with a *Best
  pick* badge. A narrow container shows one card per option; `pros`/`cons` per option show under
  it, and a bare `{"pros": [...], "cons": [...]}` draws a pros/cons card.
- **Numbers and units.** Waterfall, breakdown, progress, compare, heatmap and calendar values share one format: a
  currency symbol goes first with cents unless the value is whole (`€125.50`, `€125`), `%` sticks
  on, and words go after (`12 GB`).
- **Pictures.** Any item can be `"icon:<slug>"` (the account's icon library,
  `/api/agents/icons/<slug>`), `"image:<id>"` (a real photo `find_image` kept, below), an emoji
  (`"🍞 Bread"`) or `"app:<id>"` (an MvL OS app's icon), with `"4x Stick"` for a count; cards,
  tables, grids, lists and scenes (`<image href="image:<id>">`, inlined like icons) all take them.
  A missing picture falls back to the item's icon, then its emoji, else its first letter in a
  tinted tile (in table cells, cards and rows of numbers it just disappears); grids list what each
  picture is under the slots, since a finger gets no tooltip.
- **Theme, touch and phones.** Colours come from the theme's variables (a scene may also name its own; charts use the accent
  hues in a fixed order). A big flow fits the width (down to half size, then scrolls); Ctrl+wheel and
  pinch zoom it, a mouse drags it, and − ⤢ + buttons zoom and fit. On a phone a flow that runs
  sideways runs down instead. Charts have a hover (or tap) tooltip, a legend for two or more series
  and a *Table* view. Bar charts whose category labels would not fit under the bars (a week of
  budgets, a phone screen) draw as horizontal bars with the labels on the left instead of hiding
  every other label; line charts keep their vertical layout. *Spec* and *Copy* show and copy the JSON; they show on hover on the block's top border, and always on touch, in a row under the visual, so they cover none of it. *Table* sits on the bottom border the same way (Tab reaches it too), and in that same row on touch.
- **Elsewhere.** The terminal's `agents` and shared answer links (`/s/<token>`) show a text
  version: `a → b` lines, grids as `[slots] ─ via ─▶ result`, trees with branches, charts as bars,
  a scene as its title, caption and `(drawing: its labels)`, a list as numbered lines with its
  text, `Label: value` rows and `[ ]` for a checkbox (a checklist adds its `4 of 9 done` line and
  `Clothes (2/5)` group counts), progress as block bars with what is left, stats as `• Label:
  value (▲ 12%)` lines, a waterfall as `Bills: -€1,600 → €1,800` lines, a breakdown as block bars
  with amounts and shares, a comparison as `Label: €312 → €380 (+€68, +22%)` (three or more periods
  as a table), a calendar as its marked days, a heatmap or matrix as a table (a matrix adds `Best pick: X`), and a status board as `✓
  Backups — Last run 03:00` lines.
- **Cost.** The renderer is its own chunk (about 63 KB, 19 KB gzipped), loaded the first time a visual block shows;
  it draws once, and zooming only sets two styles. `pnpm check:visual` checks good and bad specs,
  the loose JSON, the text version, the layout, the scene sanitizer against a list of XSS tricks
  (handlers, `javascript:` and encoded links, `foreignObject`, outside `use`, CSS `url()` and
  `@import`, entities, CDATA, nested `<svg>`, animation) and that every example in the Agents
  prompt is valid.
- **Feedback to the model.** When an Agents reply has a visual block that fails to parse or parses
  only with warnings, the model's next request ends with one short note from the app (at most three
  problems with their paths, plus the prompt's example for the type it was drawn as, aliases such as
  `budget` and guessed types included), so a small model learns the shape within the conversation.
  Size caps ("Only the first N are shown") are not the model's mistake and add no note on their own.
  A block that drew fine but was a poor pick gets a hint in that note, worded as "drew, but…", with
  the example of the type that says it better: a comparison without names, three or more progress
  rows in money that all have the same max, or cards with amounts in their text. The note goes in the transient note after the history, never in the
  cached system prompt, is never saved or shown, and is gone once the model has replied again; clean
  blocks add nothing ([`server/agentVisualFeedback.ts`](server/agentVisualFeedback.ts),
  `pnpm check:agents-visual-feedback`).

### Found pictures (find_image)

For a list of real things (products, dishes, places, mods), the agent calls `find_image` with a
query (and a page it already found, and 1 to 4 pictures), then shows each picture's id as
`image:<id>` in a list ([`server/findImage.ts`](server/findImage.ts), in the *Web* tool group).
Ollama's web search, the default, has no image search, so the server searches the web, reads the
top five result pages and takes each page's own picture of its subject: JSON-LD `Product` images
first, then `og:image`, `twitter:image`, `rel=image_src`, then a big `<img>` (by its `width`,
`height` or `srcset`, and its alt text matching the query). Logos, icons, sprites, tiny pictures
and SVG are passed over, and product pages (by their JSON-LD, `og:type` or address) rank higher.
With SearXNG (`categories=images`) or Brave Search as the provider, their image search goes first
and the pages are the fallback.

A shopping or wish list gets one call per item, before the list is drawn; a row without a result is shown without a picture.

The server downloads the picture, keeps it per account (`agent_found_images`, counted in the
storage quota) and serves it at `GET /api/agents/images/<id>` to that account only, with its own
type, `nosniff`, a sandboxing CSP and `private, no-cache` with an ETag (so a copy cached by the
browser is not shown to whoever uses it after signing out): the browser never asks the other
site. The same picture again (by address or by its bytes) reuses the kept one, and a page this
account read for the same query in the last half hour is not read again (the cache is per account and bounded: at most 200 pages and 16 MB, the oldest going first). Pictures unused for 90 days that no message or note
mentions (in any case, and inside JSON escapes; tool calls and results of the last 90 days count
too) are pruned (at most every six hours per account, after a new one is kept); reusing a picture
counts as using it, and so does showing it (marked at most once a day).

These are pages and pictures anyone can put in a search result, so:

- Only public addresses, checked after DNS and again at every redirect (at most three), and
  connected to exactly as checked (no DNS rebinding), through agents of our own that never use
  `HTTP(S)_PROXY` (with `NODE_USE_ENV_PROXY` the global ones would let a proxy resolve the name
  again; this holds for every pinned request in [`server/egress.ts`](server/egress.ts), ComfyUI's
  WebSocket included); never an IP address in the link, a name
  without a dot or a `.local`/`.internal` one, credentials in the address or an unusual port. This
  holds for admins too.
- No cookies or credentials are sent, only a plain User-Agent.
- A page is read as text, at most 1.5 MB in 6 seconds, with the same bounded scans as link
  previews; a picture is at most 5 MB in 8 seconds; the whole call 30 seconds, three at once per
  account.
- A picture must be PNG, JPEG, WebP or a still GIF both by its `Content-Type` and by its bytes
  (SVG, HTML posing as a picture and animations are refused), 120 to 8000 px a side and not a
  banner (over 4:1), and at most 16 million pixels (what the browser has to decode). A PNG with a
  second header, or over 2.5 million pixels, is refused; one over 768 px is scaled down, and an APNG
  is always flattened to its first frame (or refused when that fails). At most two PNGs are decoded
  per call (about 150 ms each at the limit, on the main thread); the decoder
  ([`server/pngResize.ts`](server/pngResize.ts)) takes the header only as the first chunk, checks
  the pixel budget before inflating or allocating anything and inflates no more than that size
  needs. Other formats are kept as they came, since the server has no decoder for them.
- The `page` is read only when that exact address is one the user wrote or a search returned in
  the thread; not the links of a page read (a hostile page could offer many and learn from which
  one is picked). Anything else (an address the model made
  up, which could carry something pasted in the chat) is left out, and the search still runs.

`pnpm check:agents-find-image` runs it against a stand-in web of shops
([`scripts/find-image-fake-net.ts`](scripts/find-image-fake-net.ts), preloaded only by checks):
og:image, JSON-LD and `<img>` pages, logos skipped, private, metadata and redirect-to-private
addresses refused before anything is sent, oversize, SVG and fake PNGs refused, the cache hit,
SearXNG's image search, serving and pruning.

## Data snapshots

`pnpm data` (`scripts/fetch-data.ts`) writes two files the site reads at runtime:

- `public/recents.json`: recent activity. The Activity app and `recent` merge it with the live
  GitHub events API (fetched from the browser, cached in `sessionStorage` for 10 minutes).
  Pepper's activity on git.mvl.sh only arrives this way, because Forgejo sends no CORS headers.
- `public/contributions.json`: a year of daily contributions for the graph in the Activity app
  and `heatmap`. GitHub's count comes from its contribution calendar; git.mvl.sh's is counted
  from the activity feed (commits, repos, releases, PRs, issues) because Forgejo's own heatmap
  also counts mirror syncs of GitHub repos, which would double count.

Refresh both before each deploy (`pnpm build:full` does it), or on a schedule in CI. Set
`GITHUB_TOKEN` there to avoid the anonymous API rate limit.

Live from the browser: GitHub events and stars, DNS lookups (Cloudflare DNS-over-HTTPS) and the
Minecraft server status for cloud.mvl.sh (mcstatus.io).

## Terminal

Commands live in [`src/terminal/commands.ts`](src/terminal/commands.ts). The filesystem is
read-only and in memory; only `/tmp` accepts writes (`echo hi > /tmp/x`), and those vanish on
reload. Pipes, `;`, `&&`, `$VARS`, tab completion and history all work. `ps` and `kill` operate
on the open windows. `open <name>` starts an app (`photos`, `mail`, `contacts`, `tasks`, `calendar`,
`files`, `agents`… and `open` alone lists them); a word with a slash or a dot, or the name of a file
or folder right there, is a path and opens that instead. `photos`, `mail`, `contacts` and `tasks`
are commands of their own too. `ls` takes several paths, like GNU ls: files first, then each folder
under a `name:` heading.

Files and folders dragged onto the terminal paste their paths, quoted for msh and separated by
spaces, onto the line, like real terminals do (Seafile's as `ls` shows them, through the mounts in
`/etc/fstab`). Files from the computer have no path, so the terminal asks to upload them into the
working folder (Seafile or this browser's) first, then pastes the new paths. With a full-screen
program attached (`ctx.attachStream`), the paths go to the program as a bracketed paste instead.
The quoting is in [`src/terminal/words.ts`](src/terminal/words.ts); `pnpm check:terminal-cmds`
tests it and the commands above.

Real tools live in [`src/terminal/extra.ts`](src/terminal/extra.ts) and run from the visitor's
browser: `curl`/`wget` (any site that allows cross-origin requests, e.g. `curl wttr.in/Amsterdam`,
never the visitor's own network), `whois` (RDAP), `git log`/`git show` on the real repos,
`htop`, `watch`, `cmatrix`, `df`/`free`/`nproc`/`lscpu`/`xrandr`/`ip` with the numbers the browser
shares, `jq`, `sha*sum`/`md5sum`, `figlet` and `lolcat`. With Seafile linked, `df` also lists its
mounts: the account's quota and usage (`/api/seafile/quota`), and each library's own size next to
what is left of the quota; `du` (`-a`, `-s`, `-c`, `-d`, `-h`, `-x`) adds up folders through the
mounts, Seafile's included.

### jq: a practical JSON subset

The browser's `jq` extends the small parser in [src/terminal/jq.ts](src/terminal/jq.ts);
it is **not full jq**. It supports field/index paths (`.user.name`, `.["odd.key"]`,
`.[0]`, `.[-1]`), slices, optional access (`.name?`), iteration (`.[]`), pipes,
arrays, object construction, `map`, `select`, comparisons, boolean filters, and
`//` for missing/null/false values. Missing fields yield `null`; wrong input types
raise errors unless the access uses `?`. Object reads use only own JSON properties;
`__proto__`, `constructor`, and `prototype` remain ordinary data keys.

Examples in msh (single quotes keep the shell from expanding filter variables):

```sh
cat people.json | jq '[.[] | select(.active and .score >= 2) | {name, score}]'
cat response.json | jq '.user.name'
jq -nc --arg name 'Ada "Lovelace"' --argjson tags '["math","code"]' '{name: $name, tags: $tags}'
jq -nc --arg key 'odd.key' --arg value 'safe text' '{($key): $value}'
cat encoded.json | jq 'fromjson | .name'
cat response.json | jq -r 'tojson'
```

`--arg NAME VALUE` binds a literal string; `--argjson NAME JSON` parses one JSON
value, including objects, arrays, booleans, and null. Use these with constructors
instead of concatenating JSON text. Values never become filter source. Variable
names use letters, digits, and underscores, cannot start with a digit, and cannot
be `ENV` (reserved). Bindings are local to each command; `expr as $name | body`
can temporarily shadow them. Constructors accept literal keys, shorthand
`{name}` / `{$name}`, variable keys (`{$key: value}`), or parenthesized string keys;
non-string keys are errors.
`fromjson` parses a JSON string; `tojson` serializes a value, escaping its contents.

Options: `-r` / `--raw-output` prints strings without JSON quotes; `-c` /
`--compact-output` removes JSON indentation; `-n` / `--null-input` constructs
from null; `-s` / `--slurp` collects input documents into one array; `-M` /
`--monochrome-output` disables terminal colors. Short flags combine (`-ncr`).
Supply one optional input file, or `-` for stdin; otherwise input comes from a
pipe. Multiple JSON documents are accepted; empty stdin produces no values.
Use `--` before a filter beginning with `-`. Unknown options, malformed JSON,
undefined variables, invalid constructor keys, and malformed filters report errors.
Serialized JSON escapes braces inside strings so literal terminal markup such as
`{c:red}` survives pipes and redirects; JSON parsing restores the original data.
Raw `-r` text retains the terminal's existing markup behavior.

This subset also retains common sorting, aggregation, string, entry-conversion,
and arithmetic helpers. It does not implement assignments/update operators,
`def`, `reduce`, modules, streaming mode, or all upstream jq flags and overloads.
`pnpm check:jq` covers the documented workflows, option parsing, invalid inputs,
prototype-key handling, and literal-markup round trips.

### jq-safe: bounded JSON for agent workflows

`jq-safe` is a separate, asynchronous JSON evaluator, not a mode or fallback to rich
`jq`. It reads exactly one JSON document from stdin (or null with `-n`); filenames,
multiple documents and slurping are not supported. Its flags are `-n`, `-c`, `-r`
(combinable), `--arg NAME VALUE`, and `--argjson NAME JSON`.

```sh
cat people.json | jq-safe -c '[.[] | select(.active and .score >= 2) | {name}]'
jq-safe -nc --arg name 'Ada "Lovelace"' --argjson tags '["math"]' '{name: $name, tags: $tags}'
cat encoded.json | jq-safe 'fromjson | .name'
```

The explicit subset is identity, field/string-key/integer-index access (negative
indices included), iteration, final optional access `?`, pipes, array collection,
objects (literal, shorthand, variable and parenthesized string keys), variables,
JSON literals, `map`, `select`, scalar comparisons, `and`/`or`/`not`, `length`,
`fromjson`, and `tojson`. Constructor keys/values and comparison operands must each
produce exactly one value. Boolean `and`/`or` short-circuit their right operand.
Ordering requires two strings or two numbers. No comma
streams, slices, variable binding with `as`, interpolation, arithmetic, recursion,
ranges, user-defined functions, regex, or additional builtins are accepted. No
unsupported syntax can reach rich jq. Prototype-named keys remain ordinary data.
Serialized JSON preserves literal terminal markup; raw `-r` text follows existing
terminal behavior.

Hard ceilings are 65,536 UTF-16 code units for input, combined arguments, each
retained value/stream and output; 4,096 filter characters; 512 tokens; 32 nesting
levels; 4,096 value nodes; 50,000 work steps; 4 MiB cumulative conservative
allocation charges; and two seconds elapsed per invocation. Value accounting
includes worst-case escaping and indentation, so some smaller values also hit
limits. The evaluator yields to the event loop every 64 steps and checks abort,
elapsed time, and shared budget. Native parsing/serialization operates only on
size/depth-checked data. Regex evaluation is absent. Failure returns no partial
result. `pnpm check:jq-safe` tests malicious filters, amplification, malformed/deep
JSON, inherited keys, budget exhaustion, and timer-driven cancellation during work.

For already-parsed responses, `boundedJson(value, { signal, budget, policy })`
exports the same accounting and cancellation boundary. It validates and snapshots
ordinary JSON data before `JSON.stringify`, preserves literal markup with JSON
escapes, and bounds the final output. It rejects cycles, non-finite numbers,
undefined/functions/symbols/bigints, sparse arrays, custom object prototypes and
enumerable accessors; getters and `toJSON` hooks are never called. Shared object
references are allowed and counted per occurrence. Pass parsed data, not proxies
or executable host objects. Policy contexts require the shared budget.

Downloads from `curl` and `wget` in budgeted runs are read incrementally. Both
incoming bytes and decoded UTF-16 text charge the shared budget before retention;
each response must fit the intermediate-buffer limit. File output has the same
accounting as stdout and is persisted only after the complete response passes
budget and cancellation checks. UTF-8 characters split across chunks are decoded
correctly; malformed UTF-8 uses replacement characters, matching `Response.text`.
HTTP failures with `curl --fail`, and all unsuccessful wget responses, cancel the
body without saving it. `curl -o -` writes to stdout. Interrupted or oversized
responses never leave a partial downloaded file.

All agent-admitted command families are bounded or fail closed before unsupported modes run.
The implementation inventory is:

| Command family | Boundary before expensive work |
| --- | --- |
| Text filters, byte dumpers and hashes (including cat aliases and lolcat) | One input; 65,536-character synchronous ceiling; conservative reservations before splitting, decoding, sorting, hashing and markup. `od` additionally reserves rows times formats; `xxd -r` reserves sparse zero-fill and conversion before expanding offsets. |
| Shell, variables and formatting | Sources, expanded fields, patterns, heredocs and buffers share the call budget; parser inputs, variable listings, builtin operands and printf precision/padding are charged before processing. |
| `ls` and globs | Nonrecursive listings; cached Seafile metadata, entry arrays, names and formatting are charged. Generated site file contents are not evaluated for agent `ls -l` sizes. |
| `seq`, `cowsay`, calculators | Each sequence element is reserved before retaining it; ranges must be finite and advance. Cowsay wraps at 40 columns. Text input and transformation reservations bound synchronous work. |
| Network and filesystem I/O | Curl/wget, WHOIS, Git, DNS, FX and every agent-reachable Seafile metadata/link/text/mutation response stream through shared byte/text accounting before decoding or parsing. Unused JSON fields and cached metadata/rates count too; structured data also passes jq-safe depth/node/size checks. Unused error bodies are cancelled. |
| `mvl`, `jq-safe`, fixed information commands | Account responses and JSON work use the bounded evaluator and resource grants. Capability construction is reserved; session information uses the fresh headless context (empty history/windows). Unsupported engines and filesystem modes are denied by policy. |

Allocation units deliberately overestimate intermediate strings, arrays and byte conversions;
they are not measured JavaScript heap bytes. Consequently a small input can exhaust a small
budget even if the final output would fit. Synchronous adapters have the additional 65,536-character
ceiling; deadlines remain cooperative. A completed remote mutation cannot be rolled back if its
response later exceeds the budget. Cached rates stay usable offline; blocked or malformed browser
storage does not prevent a fresh approved rate lookup.

Command preparation uses actual file operands. String operations such as
`basename /outside/file.txt`, `dirname /outside/file.txt`, and `calc 10 / 2` do not
read those strings as paths. Data-only commands skip filesystem preparation after
the cancellation check; file readers separate option values from real operands,
and real reads/writes still pass their operation-level policy checks.

Agent terminal calls in both the Agents app and the `agents` command enable
`jq-safe` and keep rich `jq` blocked. Its evaluator and response decoder charge
the same step/output budget as pipelines, nested scripts and substitutions.
Cancellation interrupts work at cooperative checkpoints. Data arguments are never
filesystem operands: `jq-safe -n --arg p /outside '$p'` performs no file lookup.
`prepare` still checks cancellation before its data-command early return. File
reads and redirects remain policy-checked shell operations (`cat file | jq-safe`).
Capabilities derive availability from policy and report the evaluator's limits.
`check:agents-terminal-exec` covers this integration, resource permissions, budget
exhaustion, and cancellation; `check:agents-executor-lifecycle` executes the UI
hook and CLI Session call lifecycle with real msh and mocked HTTP transport.

`cmatrix` ([`src/terminal/cmatrix.ts`](src/terminal/cmatrix.ts)) is the film's rain: mirrored
half-width katakana with digits and a few symbols, a glowing head, a trail that fades through a
dozen shades into the background, characters that flicker while they fade, drops at their own
speeds. The flags follow the real one: `-a` the old ASCII look, `-C <color>` (green, red, blue,
cyan, magenta, yellow, white), `-r` rainbow, `-u 0-9` speed, `-s` screensaver (any key quits),
`-h` help; while it runs, `0`–`9` change the speed, `p` or space pauses, `!@#$%^&` change the
colour, and `q` or Esc quits. It paints a canvas through `ctx.paint` (a full-window area on the
alternate screen) rather than text: a frame redraws only the cells whose character or shade
changed, copied from a sheet of glyphs drawn once, with the heads and their glow on a second
canvas, so it keeps up with 144 and 240 Hz screens. The rain runs on time, not frames, so the
speed is the same at any refresh rate.

**Permissions.** One module, [`src/terminal/modes.ts`](src/terminal/modes.ts), says what mode a path
has, and `ls -l`, `find` (`-perm`, `-executable`, `-readable`, `-writable`, `%m`, `%M`), Tab and the
shell all ask it, so they cannot disagree. Without a `chmod` the mode is a default from where the
file lives: folders 755 (555 where read-only, `/tmp` itself 1777), `/bin` programs 555, files 644
(444 for the site's files, `/etc` and read-only libraries), `.game` files the same with x, `/dev`
nodes as above. `chmod` ([`src/terminal/chmod.ts`](src/terminal/chmod.ts)) sets one: octal (`755`),
symbolic (`+x`, `u+w`, `go=r`, `a-rx`, `u=rwx,go=rx`, `g=u`, `X`, `t`), `-R` for folders, `-v`/`-c`/`-f`,
`man chmod`, Tab completes its paths (and `-R`). It works where the storage can keep a mode: `/tmp`
(on the file's node in memory, so it lasts as long as the file), files in this browser (a `mode`
field in the file's own IndexedDB record in [`src/data/browserfs.ts`](src/data/browserfs.ts)), and
Seafile libraries you can write to. Seafile's API has no modes, so those live in a table in this
browser, per account (`sfModes` in `modes.ts`, keyed by Seafile path; nothing is sent to the
server). The site's own files, `/bin`, `/etc` and read-only libraries cannot be changed
(`Operation not permitted` or `Read-only file system`). `mv` keeps a file's mode and `cp` copies it
(also across `/tmp`, the browser and Seafile), writing to a file keeps it, `rm` and creating a new file
start from the default. A mode set in Seafile through anything but the terminal's `mv` and `rm`
(Files, another device) is not followed.

A script needs its x bit to run as a command: `./test.msh` or `./script.sh` without one prints
`msh: ./test.msh: Permission denied` and exits 126, and `./te<Tab>` offers only folders, `.game` files
and files with an x bit (the picker calls them `executable`). `chmod +x test.msh` makes it run;
`source file`, `. file` and `msh file` read a script without it, like a real shell, and `.game`
files and folders need no chmod. Reading and writing are refused (`Permission denied`) only where
`chmod` set the mode: the defaults never refuse what works today (site files list as 444 yet `cat`
works, browser files are writable). The read check is in `readFileText` (`fs.ts`), which `cat`, `<`,
`source`, `nano`, the agents' `@path` and the file viewers go through; the write check is in `writeFile`,
`writeTmp` (`>`, `tee`, `find -fprint`, `curl -o`, `wget`) and `transfer` (`cp` and `mv` refuse a
destination without w, and `cp` looks at every file under a folder before copying any). Who owns a path
is one function, `ownerOf` in `modes.ts` (your handle for home, `/tmp`, `/srv/site`, Seafile and
browser files, root for the rest); its owner bits apply to what you own and the "other" bits to the
rest. Groups are not told apart, folders' r and x bits are not enforced (only w, for creating and
deleting inside), and `sudo` ignores all of it, down through `find -delete` and the folders a copy
makes. A file that replaces another (`mv`/`cp` over it) takes the new file's mode, never the old one's.
Setuid, setgid and the sticky bit are kept and shown (`rws`, `r-S`, `t`, `T`; `a=rw` clears them, as in
`chmod`), but setuid and setgid are display only: nothing here runs as someone else, so they grant
nothing. The apps are the exception on the way out: Xed, Files and the other GUI apps save through their own paths, so a mode set with `chmod` does not stop them from saving that file. Opening one through `readFileText` (Xed's tabs and the viewer do) is still refused when the mode says so. `pnpm check:terminal-cmds` tests it, with Seafile's API faked in memory.

`/dev` behaves like one ([`src/terminal/devices.ts`](src/terminal/devices.ts)): `/dev/urandom` and
`/dev/random` give random bytes, `/dev/zero` NULs, `/dev/null` nothing (and swallows writes). The
real ones never end; here a read gives 64 KiB at most, so `cat /dev/urandom` stops. The disks
(`/dev/nvme0n1*`, `/dev/seafile/*`) answer `Permission denied` to reads and writes, as for a normal
user, and `ls -l /dev` shows `crw-rw-rw-` and `brw-rw----` with the major and minor numbers `lsblk`
uses. `open /dev/seafile/<library>` opens that library in Files. Bytes travel through pipes as
text with the invalid ones kept apart (Python's `surrogateescape`, [`src/terminal/bytes.ts`](src/terminal/bytes.ts)),
so `head -c 16 /dev/urandom | xxd` shows 16 bytes and `echo é | xxd` shows `c3a9 0a`. `head`/`tail`
take `-c` (GNU forms: `-c N`, `-cN`, `--bytes=N`, `-c -N`, `tail -c +N`) and several files, and
`xxd` (`-l -s -c -g -p -u -r`), `hexdump -C` and `od -An -tx1` dump bytes
([`src/terminal/bytecmds.ts`](src/terminal/bytecmds.ts)). `pnpm check:terminal-cmds` tests all of it.

`find` and `fd` ([`src/terminal/find.ts`](src/terminal/find.ts)(src/terminal/find.ts)) follow GNU findutils 4.10 and fd 10.2
over the site's filesystem: find's whole expression language (tests, `-printf`, `-ls`, `-exec … ;`
and `{} +`, `-ok`, `-prune`, `-delete` in /tmp, operators and its warnings and errors), fd's options
(smart case, globs, `-e`, `-t`, `-S`, `--changed-within`, `-x`/`-X`, `--format`, `-l`, ignore files),
and both tools' `--help`, `--version` and `man` pages. Tab completes their options.

`go <alias>` follows a link through the visitor's own [golinks](https://git.mvl.sh/vleeuwenmenno/golinks)
account (by default on https://mvl.sh). `go set <search url>` saves the account once: the
`…/r/%s?token=…` URL golinks shows after creating a token (a redirect URL for any alias, a site plus
a token, or a bare mvl.sh token work too). It is kept in localStorage, and synced like notes when
signed in ([`src/data/golinks.ts`](src/data/golinks.ts)). `go` alone shows the account, `go unset`
forgets it. Tab after `go ` opens a picker of your aliases under the prompt, like fzf, and Tab on
any other word with more than one match opens the same picker for commands, files and folders. It
narrows as you type; Tab and ↓ (Shift+Tab and ↑, Ctrl+N/P) cycle, → puts the pick on the line,
Enter does too (and follows a go link), Esc closes it.
Spotlight takes `go <alias>` too, and lists matching aliases as you type (the most used
ones after a bare `go `) from the golinks server's `/suggest`, asked straight from the browser so
the token never passes through this site's server.

### Tabs and selecting

A Terminal window has tabs, like Ghostty's or Windows Terminal's
([`src/apps/Terminal.tsx`](src/apps/Terminal.tsx), `TerminalTabs`). Each tab is its own shell
(`TerminalSession`): its own working folder, history position, environment, scrollback and
running program, and the tabs not in front keep running (a `watch` or `vtdemo` goes on drawing,
at its own size). The strip shows from the second tab on (or always, in the settings); each tab
is titled after what a program in it called itself, else what runs, else its folder, and the
window's title follows the front tab. Keys, ahead of the shell and of full-screen programs:

- Ctrl+F searches this tab's scrollback (Enter and Shift+Enter step through the matches, Esc
  closes). A full-screen program or an attached stream still gets the key.
- Ctrl+Shift+T new tab (in the front tab's folder), Ctrl+Shift+W close it.
- Ctrl+Tab / Ctrl+Shift+Tab and Ctrl+PageDown / Ctrl+PageUp next and previous, Ctrl+Shift+1…9
  that tab (9 the last). Alt+1…9 stays with the workspaces. Browsers keep some of these for their
  own tabs (Chrome never hands a page Ctrl+Tab, Ctrl+PageUp/Down or Ctrl+Shift+T/W); there the
  strip, the menus and Ctrl+Shift+1…9 still work.
- The mouse: + or a double-click on the empty strip opens one, a middle click closes one, a drag
  moves one along the strip. The window menu and the right-click menu have *New tab* too.

`exit` closes its tab only; the last tab's closes the window. Closing a tab in which a program
runs asks first, and closing a window with more than one tab asks once ("Close 3 tabs?"), both
in the desktop's own dialog. The tabs, their folders and which one was in front are kept in the
window's props (`tabs`, `tab`), so a reload brings them back; what ran in them does not. A
request from another app (*Open in terminal*) runs in the front tab.

Selecting the scrollback (or a full-screen program's screen) leaves the selection in place until
you click elsewhere or type; a plain click puts the caret on the prompt. Ctrl+Shift+C copies it
(so does Ctrl+C with text selected, or the right-click menu), Ctrl+Shift+V pastes.

On a touch screen a tap anywhere on the screen (not on a link, button or field) puts the caret
back on the prompt, which brings the on-screen keyboard back after it was put away (iOS's Done,
Android's Back), in the shell and in full-screen programs like `agents` alike. It is handled in the
`touchend` itself, because iOS only opens the keyboard for focus from inside a touch, and only
sends mouse events for taps on things it counts as clickable. A scroll, a long press (selecting,
the menu), a pinch, and a tap while text is selected are not taps.

**Columns and rows.** A full-screen program (nano, htop, `agents`) is told the size in characters
when it starts and again whenever it changes: the window resized or maximized, the phone rotated,
the on-screen keyboard or the extra keys row opening (the window follows the visible area, see
*Touch screens*), a new text size or zoom, or the font finishing loading. The width of a character
is measured on a real one in the terminal's own element
([`cellWidth`](src/apps/Terminal.tsx)), not on a canvas, whose idea of a font family can differ
from what is drawn. Box drawing, blocks, braille, arrows and symbols like ❯ ▸ ⚠ are not in the
JetBrains Mono subsets the site serves (Google Fonts' latin and latin-ext, see "Installable app"), so a browser takes them from another font, which on iOS is a
little wider than the text: the border of the agents' boxes wrapped and the right-hand side drifted.
[`src/fonts/jetbrains-mono-symbols.woff2`](src/fonts/jetbrains-mono-symbols.woff2) (a subset of
the same typeface, SIL OFL, loaded only once a page shows one of them) supplies them in the same
0.6em cell. `pnpm check:terminal-mobile` runs a phone-sized, touch-emulated browser through all
of this.

**Suggestions above the keyboard.** On a touch screen, one line of tappable chips sits over the
extra keys while the prompt has the keyboard ([`HintBar.tsx`](src/terminal/HintBar.tsx)): what Tab
would offer for the word being typed, at most eight, scrolling sideways, gone when there is nothing
to offer. At the shell prompt they come from the same completion as Tab (`completions` in
[`commands.ts`](src/terminal/commands.ts)): commands for the first word, then folders and files.
In `agents` they are the lists under its prompt: slash commands, `#LoRA`, `$skill`, `@tool`,
`@./path`, and after a `!` the shell's own completion for the command being typed (a program hands
them over with `Ctx.setHints`, and gets the shell's through `Ctx.completeLine`). A tap puts the
suggestion on the line like Tab does, and never takes the focus, so the keyboard stays up. The
desktop is unchanged.

### Terminal settings

The Terminal has its own settings sheet ([`src/terminal/TerminalSettings.tsx`](src/terminal/TerminalSettings.tsx)),
opened from its window menu (Terminal settings…), its right-click menu, or `settings` at the prompt
(`settings system` opens the Settings app instead). The same settings, less the per-tab zoom,
are in Settings → Apps → Terminal, and the sheet's *Open in Settings…* goes there. They are kept in
this browser and synced like notes when signed in ([`src/terminal/prefs.ts`](src/terminal/prefs.ts)):
- **Text size**, separately for desktops and for phones (below the 720 px breakpoint, where
  windows fill the screen). Changes apply live. The single size saved before carries over to both.
- **Zoom** for one tab only, until it closes: Ctrl + / − / 0, Ctrl with the scroll wheel, or a
  two-finger pinch on a touch screen, with a badge showing the new size. It multiplies the text
  size. Full-screen programs (nano, htop, `agents`) redraw to the new rows and columns, which
  `stty size` prints.
- **Extra keys** on touch screens ([`src/terminal/ExtraKeys.tsx`](src/terminal/ExtraKeys.tsx)),
  like Termux's: Esc, Tab, Ctrl, Alt, Shift, arrows, Home, End and `~ | / -` above the keyboard
  while the prompt has it. Ctrl, Alt and Shift apply to the next key when tapped, lock when
  tapped twice, and apply while held; they also apply to letters typed on the keyboard (Ctrl, then
  c, is Ctrl+C). The keys go through the same handler as a real keyboard, so completion, history
  and full-screen programs get them as usual. The row can be turned off.
- **Tab bar**: from the second tab on (the default, like Ghostty), or always.
- **Startup file**: run `~/.mvshrc` when a terminal opens (on by default; see below).

### Xed: msh editing and debugging

The editor is named **Xed**. Its existing `zed` app ID, launch links, file associations,
component/module names and saved-window keys remain compatible.

**Project and Agents panels.** The left project tree and right Agents panel have draggable
resize handles. Focus a handle to use Left/Right (10 px), Shift+Left/Right (50 px), Home/End
(minimum/maximum), or Enter to reset; double-click also resets. Escape or a cancelled touch
restores the width without saving it. Widths and docked visibility stay in this browser
(`mvlos.xed.layout.v1`); blocked storage still works for the current session. The editor keeps
at least 320 px beside docked panels. Narrow windows use one panel sheet at a time, including
on phones; tap the scrim to close it.

The Agents status button opens the real Agents conversation, with its normal model, mode,
permissions, tools, approvals, queue and subagents. **Ctrl+L** opens its composer with a visible
selection attachment (the current file buffer, including unsaved edits, if nothing is selected).
The editor context menu attaches a selection, and a tab's context menu attaches its current contents, including unsaved edits.
Escape in the composer returns to the editor and closes a narrow sheet. Hide the panel without
interrupting a run; closing a window with an answering thread asks whether to stop or keep it
running. Embedded terminal close checks also apply; cancelling either check keeps the window open.
A server run kept after closing may wait for an executor when the project is reopened.

Each project has ordinary threads, also visible in Agents; the panel offers a thread switch,
New thread, and Open in Agents for that same thread. Browser-local, account-scoped bindings keep
up to 50 thread IDs and their project identities. Seafile projects use their real work folder.
Browser-kept projects use the same bounded msh executor, confined to that project and browser
store; server permission grants still decide what each call may do. Remounting or replacing a
store never silently redirects an existing conversation to another folder. Browser-only files
remain available only on this browser. Folder context and selected text are visible attachments.

After tools finish, Xed refreshes the tree and rereads clean open files. Unsaved buffers are
never replaced: an external-change banner offers Reload or Keep mine. Deleted files retain
their contents with an explicit deletion notice. In-flight reads cannot overwrite newer edits,
saves, or reopened tabs.

**Artifacts as projects.** The project picker (Ctrl+O) has an **Artifacts** group (the most
recently changed ones; typing searches every artifact by title) that starts with **New
artifact…** (typing "new" finds it, and Xed's start screen has it too): it asks for a title, makes
the artifact with the same one-page template as **New** in Artifacts
([`src/apps/newArtifact.ts`](src/apps/newArtifact.ts)) and opens it as the project with
`index.html` in a tab, ready for F5. Open tabs and unsaved changes stay, as when switching to any
project; cancelling changes nothing, and when it can't be made (a limit, no storage left, no
connection) a dialog says why and nothing opens. It is there while you are signed in and
`~/Artifacts` is mounted. **Open in Xed** is in the
Artifacts viewer's menu, an Agents artifact card's menu and Files' menu for an artifact's folder
(`/?open=zed&artifact=<id>&version=<n>` does the same). An artifact opens as the folder
`~/Artifacts/<title>` (see
[Artifacts](#artifacts)), so the project panel, tabs, Ctrl+P and project search (Ctrl+Shift+F)
work as for any folder. **Saving never overwrites a version**: Ctrl+S in an artifact saves every
unsaved file of that artifact at once, as **one** new version with the note "Edited in Xed: …"
(one version per save, not per file). The status bar shows *Artifact v<N>*. New File, New
Folder, Rename and Delete in the panel each make a new version too (a new folder stays empty in
this tab until a file goes in it); the artifact's own folder can't be renamed or deleted here (do
that in Artifacts), and the panel's cut/copy/paste and dragging don't reach artifacts (Files'
do). Opened from the viewer
while it shows an older version, the project is `<title>@v<N>` (*v<N> · older* in the status bar):
its panel is read-only, and saving makes a new version on top of that one, after which the tabs
and the project move over to `<title>`. A new version made elsewhere (an agent, the Artifacts
editor, another window) is picked up like any outside change, with the banner for unsaved
buffers; Xed also looks again when its window is focused. Pictures and other non-text files of an
artifact are not opened in tabs.

**Running an artifact.** When the active file (or, failing that, the project) is in an artifact,
the bar above the editor has **Run** (▶) in place of the msh debugger's buttons, and **F5** does
the same ([`src/apps/xedRun.ts`](src/apps/xedRun.ts)). An msh script inside an artifact still
runs as a script, and F5 still continues a paused script. Run saves the artifact's unsaved files
first, as one version, exactly as Ctrl+S does (the button reads **Save & Run**); if that save
fails the status bar says why and nothing runs. Then the artifact opens in its own window, the
frame-only window an installed artifact uses (Artifacts' `installed=<id>` mode, with `run=1`),
at the version just saved; an older version (`<title>@v<N>`) without changes runs as itself.
There is one such window per artifact: running again focuses it and reloads it at the new
version, and an installed artifact's window is that same window. The window's title is the
artifact's title and the version on show, and a slim bar has **← Xed** (back to the Xed window
that ran it, the way back on a phone, where windows fill the screen), the version, **Reload**,
**Full screen** and **Open in Artifacts**, with **Latest** beside an older version, and the
artifact's [console](#artifact-console). In full screen
it gives way to the installed artifact's [bar that hides itself](#installed-bar), with **← Xed** in it. While it is open, every save in Xed shows the new version there by itself,
and Xed's status bar shows *▶ Running v<N>* (tap to bring the window forward) with a reload
button. The frame is the viewer's: the same sandbox, render token route and `allow=""`.

Files ending in `.msh` or `.sh`, and files with an msh shebang, use the shell's actual lexer
and parser for highlighting and syntax diagnostics. Diagnostics show filename, line, column
and the offending expression. Analysis is limited to 512 KB; larger files remain editable.
Nothing is executed to lint a file.

**msh symbols and navigation.** Ctrl+Click (or Cmd+Click) a function or variable reference
to go to a reliable parsed definition. With the caret on a symbol, **Go to Definition**
(Alt+G) does the same; its button also works by touch. **Back** (Alt+Left while editing)
returns to the previous location, with at most 32 entries per window. Ordinary copy/paste,
browser shortcuts and debugger gutter actions keep their meanings.

The **Static** strip follows the caret or pointer and names parameter/local/global/function
origins and their file and line. Expand **Symbols** for signatures, source locations and
uncertainty explanations. This is source information, distinct from the debugger's paused
runtime values. **Complete** (Ctrl+Space in the textarea) offers matching visible variables
after `$`/`${`, and functions with their parameter signatures or real msh builtins at command
positions. Choose a suggestion by button (keyboard focus or touch); completion never runs it.
Command completion replaces the parsed literal word, including from inside or just after its
quotes. It preserves surrounding quotes and arguments, and normalizes mixed/escaped command
spellings to a quoted literal so they still suppress aliases. Variable completion replaces only
the referenced name; dynamic command expressions are never replaced with a literal command suggestion.
Backslash-newline continuations use the lexer's normalization: continuations alone do not
suppress aliases, while genuine quotes or escapes still do after completion.
Parameters/locals shadow global suggestions, and another function's locals are not offered.

Indexing uses the shared msh parser, including named parameters, assignments, local/export
commands and literal `source`/`.` statements. It does not execute shell, `eval`, substitutions
or arbitrary network requests. Open buffers, including unsaved sourced files, take precedence.
Closed local/browser files are read through the existing permission-checked file API. Remote
sources must already be open in this window: automatic symbol discovery does not download
Seafile files. A literal relative source is resolved from the project/launch working directory,
not from the source file's directory. Sources outside the project, dynamic paths, or relative
sources after a possible `cd` are reported as unknown rather than guessed.
This includes possible directory changes in nested, conditional or repeated sourced files;
an unavailable source also makes subsequent relative source paths unknown. The index does
not execute `cd` to discover the new directory. Literal quoted or escaped command names
have their normal shell meaning, including `"source"`, `'cd'`, `\eval` and quoted local/export
commands; dynamic command names remain uncertain.
Functions that shadow declaration/source builtins, including imported functions, also weaken
those static facts to candidates.

msh has dynamic scope, not lexical closures. A free variable in a function may come from a
caller local: the index shows known assignment candidates and says so. Conditional declarations,
multiple function definitions, dynamic sources and `eval` prevent a definitive jump; choose an
explicit candidate instead. Parameters and unconditional local declarations with unambiguous
command identity in the current function have reliable origins. This is intentionally not a
full LSP or data-flow proof:
command/arithmetic substitution internals, heredoc expansions, `read`/`getopts`-generated
bindings and external commands are not resolved. A syntax-invalid file keeps its parser
Problems but has no symbol index until it parses again. No React/TypeScript intelligence is
implied.

Each window attempts at most 16 source file reads (including unavailable files), 8 source edges
deep and 512 KB total, with at most 4096 symbol facts per file and 40 completion suggestions.
Indexing is debounced, cancelled on
file/buffer/root changes or window close, and discards stale asynchronous results. Before a
jump into a closed source, its text is checked again; a changed file is reindexed instead of
navigating to an outdated location. Account
changes clear navigation/index state and disable intelligence in that old window; reopen Xed
under the current account. No symbol index or navigation history is persisted.

**Running and debugging.** The editor bar of every open file has the debugger toolbar: Run
(or Continue while paused), Pause, Stop, Step Over, Step Into and Step Out, followed by the
session state (not running, running, paused with its reason and location, completed or failed
with the exit status, or stopped). The keys are the familiar ones:

| Key | Action |
| --- | --- |
| F5 | Run the active script, or continue when paused; in an artifact's other files, run the artifact |
| Shift+F5 | Stop |
| F6 | Pause at the next command |
| F9 | Toggle a breakpoint on the caret's line |
| F10 | Step over (when nothing runs: start and stop at the first command) |
| F11 | Step into (likewise) |
| Shift+F11 | Step out |

Xed takes these keys only while its window is focused (the window manager's focused window),
whether or not the caret is in the text; another app's text field keeps them. They are caught
before anything inside the Xed window sees them, so a program in Xed's terminal panel (nano,
say) does not take F5 from the debugger; every other key still reaches it. In a focused Xed
window F5 and Shift+F5 are always Xed's, so a page reload cannot throw away unsaved edits;
there F5 on a file that cannot run says why in the status bar (a file of an artifact runs the
artifact: see *Running an artifact* above). Outside Xed, F5 is left to the
browser. F6, F9, F10 and F11 are taken only in an msh file or while a session is selected.
A browser may keep some function keys for itself (F11 for full screen in some browsers): the
toolbar buttons do the same, and their tooltips and `aria-keyshortcuts` name the keys. Alt+1…9
are not used.

Run launches `msh 'path'` through the normal command table, file reads and permission checks,
in the project folder. It runs the saved file: when the editor has unsaved changes the button
reads **Save & Run** and saves first, and if saving fails nothing runs. While the save is on
its way (Seafile and browser-kept files take a moment) the state reads "Saving before the run"
and Stop cancels the run. The run does not start if the window closed in the meantime, another
file was brought to the front, or the text was edited during the save (it would run the older
saved copy): the status bar says so, and F5 again saves and runs the new text. A second F5
before the run has started is ignored, so one press is one run. Run stops only at
breakpoints; Step Over or Step Into while nothing runs starts the script and stops at its first
command. Only msh scripts run (`.msh`, `.sh`, or an msh shebang); there is no way to run other
files, and arguments cannot be passed yet.

**Stepping** is per command: simple commands, `(( ))`, and the heads of `for` and `case`.
Lists, pipelines, groups and `if`/`while` are made of commands that stop on their own, so one
place is never stopped at twice. The session keeps a call stack of scripts (the launched file,
`source`, `msh file`, `./script`), function calls and `$(…)` substitutions, which crosses the
interpreter's child shells. Step Into stops at the next command anywhere, Step Over at the next
command in the same frame or one it returns to, and Step Out at the first command after the
current function, sourced file or substitution returns. `$(…)` text has no file of its own, so
stepping passes over it into what it calls (a function stepped into from `$(f)` shows in its
own file). Pause stops at the next command; a long-running external command pauses when it
returns.

**Breakpoints** are set by clicking the gutter left of a line number (tapping on touch screens)
or with F9. They belong to canonical absolute paths, are shared by every Xed window in the page
and are not saved. The Breakpoints list shows them all with a checkbox to disable or enable
each, a link to the line, and a remove button. A breakpoint on a line without a command (a
comment, `done`, a blank line) is drawn hollow and flagged as never stopping. Editing a file
moves its breakpoints with their text and removes those on deleted lines; renaming or deleting
a file in the project panel takes its breakpoints along. A breakpoint fires on a line event,
as in Python's debugger: when execution reaches another line, or jumps back to an earlier
point on a line (a loop), so `a=1; b=2` stops once and a loop line stops on every iteration.
Sessions Xed starts use these breakpoints; another session only does after it is attached.

**While paused** the current line gets a highlight and a gutter arrow, separate from the
breakpoint dot, and a pause in another file opens that file's tab and scrolls to it without
moving the caret or selection of the file you are in. Each file keeps its selection when the
debugger moves to another file and back (stepping into a function in another file and out
again leaves the caller's selection where it was), and the editor keeps the keyboard focus if it
had it. The panel under the editor (resizable
from its top edge, shown and hidden with the bug button in the status bar) has **Output**,
**Variables** (positional arguments, named **Parameters**, ordinary **Locals**, inherited **Caller scope** and **Globals**),
**Watch**, **Breakpoints**, **Call stack** (click a frame to inspect its bindings and see its line) and **Problems**
(syntax diagnostics, also marked in the gutter). Hovering a variable in the editor shows its
value at the pause (the value is read from the current pause when drawn; a step or choosing
another session hides it until the pointer moves); with a keyboard or on a touch screen, putting the caret on a variable shows
it in the panel. Values are only shown while paused, from the pause's snapshot: when the
session resumes or ends they are cleared rather than shown as if current, and a hover on a
file that is not in the paused call stack says so.

Every invocation has a stable, distinct frame identity, including recursive calls of the same
function. Selecting a caller reconstructs its shadowed bindings and positional arguments;
Watches and runtime hover use that selected frame. A hover in a different file asks you to
select its frame rather than displaying the executing function's value under another name.
Dynamic caller locals are labelled as inherited scope. Parameters are visible before the
first body command. `(unset)` and `(empty)` are distinct, and omitted/cut values are labelled.
Inside `( ... )`, the current frame shows the executing subshell's copied bindings and
positionals, including parameters in a function with a subshell body. Caller frames retain
their own bindings; leaving the subshell restores the enclosing view without adding a frame
or comparing copied bindings as changes to their originals. A shared capture limit can cut
even a short value to zero characters: Variables, Watch and hover label that truncation,
never as an empty string.
The Variables view highlights changes as previous → current only for the same session,
invocation and binding. Comparisons use complete captured values only; previous display text
is limited to 120 characters. Switching sessions resets comparisons. Ending a session or
changing account clears its captured current and previous values.

**Watches** are read from the snapshot and never evaluated as shell: a name, `$name`,
`${name}`, `${#name}`, `$1`…`$9`, `${10}` and higher, `$#`, `$@` and `$?`, with plain text around them.
As in msh, `$10` means `$1` followed by `0`; use `${10}` for the tenth argument. Command and
arithmetic substitution, backticks and `${x:-…}`-style operators are refused, so a watch
cannot run anything or change a variable. At most 20 watches of 200 characters; values are
built up to 4096 characters and shown up to 1000. Snapshots are bounded (below), but keep what
the bounds left out: `${#x}` and `$#` give the script's real length and count, a cut value is
marked as cut with its real length, and an argument or variable past the bound reads as "not
captured" rather than "not set". The Variables view says the same.

**Unsaved and changed source.** A session remembers a hash of each file it parsed. When the
editor's text of a file differs from what the session is running (edited while paused, or
changed on disk), the panel says so and the paused line is drawn as stale; stop and run again
to use the new text.

**Sessions.** The session picker lists only explicitly opted-in sessions in this page. It does
not inspect ordinary terminals, agents, other browser tabs or server processes. Choosing a
session Xed did not start attaches to it: Xed shows its pauses and it starts stopping at the
editor's breakpoints, but its output stays with whoever started it, and Xed does not take over
its lifetime. Xed cancels its own sessions when its window closes. With several Xed windows,
each has its own session and panel; the keys go to the focused one.

The registry holds at most 16 sessions (evicting completed ones), each with at most 256
breakpoints. One pause shares 256 variables, 64 arguments and 65,536 characters across the
executing frame and its callers (at most 128 frames), with each value capped at 4096 characters; the
editor keeps at most 256 breakpoints. The previous pause uses the same bound; snapshot work
and retained change text also charge the shared execution budget. Output retains the last 32 KB. Debug launches also bound
interpreter capture and screen chunks to 32768 UTF-16 code units, streaming partial lines when
needed; ordinary `runLine` output remains unlimited unless its optional `captureLimit` is
supplied. The toolbar and panel use the active theme, wrap to phone widths and have 36 px touch
targets on touch screens.

Xed debug launches use the shared execution budget (60 seconds including pauses,
100,000 steps and the normal intermediate/total-output limits by default). Stop
or deadline expiry releases a paused checkpoint; continuing cannot bypass file
policy or resume mutations after exhaustion. Rich jq remains interactive-only outside bounded
debug runs; use `jq-safe` while debugging. `check:msh-debug` covers cancellation,
paused deadlines, policy and shared JSON accounting.

There is one interpreter. `parse.ts` adds token offsets and command `span` metadata;
`interp.ts` awaits optional `Base.debug.checkpoint` hooks before each command and reports
frames with `enter`. `debug.ts` owns session state, frames, step modes, the editor breakpoints
and subscriptions; `watch.ts` evaluates watches and finds the variable under a hover.
`launchDebug(line, base, label?, { start?, editorBreakpoints? })` returns `{ session, done }`
and follows normal `runLine` execution; callers must supply their existing permission context.
`start` is `'first'` (the default: stop before the first command, the launch line), `'run'`
(breakpoints only) or `{ entry: path }` (the first command of that file).
`runCapturedStreams(source, base, filename?)` returns distinct `{ stdout, stderr, status }`;
`runCaptured` retains its existing combined-output API. `set -x` trace goes to stderr.

File-backed debugger locations use absolute, normalized source paths for navigation
and breakpoints. This applies to `source`, nested `msh file`, and executable scripts,
including relative paths after `cd`. Session display labels and script `$0` retain
their existing spelling; normalizing source identity does not rewrite invocation
arguments, and error messages keep their file, line, column and expression. Inline commands,
substitutions and alias expansions keep their `-c` coordinates.

The debug panel does not supply interactive stdin or a full terminal for fullscreen commands;
use Xed's terminal panel for those. Variable snapshots can contain script secrets, just as
Terminal output can; they stay in this page and are not persisted. Watches and breakpoints are
not persisted either.

Checks: `pnpm check:msh-debug` runs real interpreter/command regressions with separated streams,
including step into/over/out across functions, sourced files and substitutions, line events,
editor breakpoints and watches. `pnpm check:xed-debug-ui` drives the actual editor through the
repository's muted Chromium harness against a caller-started scratch dev server
(`XED_TEST_PORT`, default 5276): gutter clicks and taps, the Breakpoints list, F5/F6/F9/F10/F11
with focus inside and outside the text, two Xed windows, the paused marker and source reveal,
watches and hover (also across a session switch), stale-source warnings, save before run
(closing the window, Stop, edits and a double F5 while the save is pending), the caller's
selection after stepping out of another file, F5 with nano focused in the terminal panel,
attach, stop and window close, named parameters and recursive caller-frame inspection, static
modified-click/keyboard/touch navigation, unsaved source precedence and symbol completion,
a phone-sized touch screen, and that F5 outside Xed is not
taken. The save-before-run checks use a file in /tmp, whose save is quick; they act within the
same task so the save's await is still pending, which is the same gap a slower Seafile or
browser save has. Headless Chromium has no reload
accelerator, so that last check proves the key is not cancelled rather than that the page
reloads.
`pnpm check:xed-run-ui` starts its own dev server (scratch `DATA_DIR`, a test account,
`XED_RUN_PORT`, default 5281) and runs an artifact from Xed in the same muted Chromium: Run and
Save & Run, one version per save, the run window's title, bar, sandbox and served page, a save
reloading it, F5 focusing the same window, full screen in the same frame, an older version, a refused save running nothing, and
a phone-sized touch screen (tap Run, tap back to Xed). It also makes artifacts with **New
artifact…**: without any yet, by keyboard, a twin title, cancelled, refused, with unsaved changes
open, signed out, and by touch.

### The shell, agents and skills

The shell is msh 2.0 ([`src/terminal/msh/`](src/terminal/msh)): a POSIX-ish parser and
interpreter. It supports if/for/while/until/case, functions, subshells, `$(…)`, `$((…))`, the
`${…}` forms, globbing, heredocs, redirects (`2>`, `2>&1`, `<`), `set -e/-x/-u/-o pipefail` and
builtins like `test`/`[`, `printf`, `read`, `source`, `eval` and `getopts`. `msh -c`, `msh file`
and `./script.sh` with a `#!/bin/msh` (or sh/bash) shebang run scripts (`./script.sh` needs
`chmod +x`, see Permissions above). `man msh` shows the
reference ([`src/data/mshReference.ts`](src/data/mshReference.ts)), which the agents read as the
built-in `msh` skill.

**Named function parameters.** Optional comma-separated names replace manual
`local parcel="$1"; local cost="$2"` bindings:

```sh
deliver(parcel, cost) {
    printf 'Delivering %s for %s fuel\n' "$parcel" "$cost"
}
deliver "Space Potato" 3
```

`function deliver(parcel, cost) { …; }` works too. Whitespace, newlines and comments
between parameters are allowed. Names must be unique plain shell identifiers
(`[A-Za-z_][A-Za-z0-9_]*`); `RANDOM` is computed by msh and cannot be a parameter.
There are no defaults, rest parameters, destructuring, type annotations or expression-style
calls such as `deliver("Space Potato", 3)`. Commas in ordinary command words stay literal.
Existing `name()`, `function name()` and `function name` declarations keep their argument handling.

A **nonempty** parameter list requires exactly that many arguments. Empty strings count as
arguments. A wrong count fails with status 1 and a diagnostic naming the function, parameter
names, received count and call site, before the body (including its redirects) runs. Normal
argument expansion and call-site redirection still follow shell evaluation order. `set -e`
handles this failure like any other command failure. `msh -n` checks declarations without
running them; it cannot predict a call's expanded argument count.

Bindings receive the already expanded strings, never reparse/evaluate them, and are local to
each invocation, including recursion. `$1`, `$2`, `$#` and `"$@"` remain available; `shift` and
`set --` change only those positional arguments, not the named snapshots. Named assignments
can be changed or unset like other locals. Local shadowing and restoration use the same path
as `local`, on return, error, exit, cancellation and budget exhaustion. Nested calls follow
msh's dynamic scope: they can read a caller's locals until they shadow them. Arrays and
read-only variables are not implemented by msh; declarations pretending to use them are
syntax errors. Ordinary names such as `IFS` retain their existing local-variable effects.
Missing arguments are rejected with or without `set -u`; for legacy functions, msh still
expands a missing positional argument to the empty string even under `set -u`.

`help --json` / `terminal_capabilities` advertise named-parameter syntax in `shell.syntax`.
The shell version remains 2.0; this is a language feature, not an OS release.

**Aliases and `~/.mvshrc`.** `alias ll='ls -l'` gives a command another name; `alias` lists them,
`alias ll` shows one, `unalias ll` (or `unalias -a`) removes them. An alias replaces the first word
of a simple command, also after `;`, `&&`, `||` and `|`, in `if` conditions, functions and
subshells; not when the word is quoted or escaped, and not in scripts (`msh file`, `msh -c`), as in
bash. A value that is a pipeline or a list works too (the rest of the words are appended to it).
Each name expands at most once per command, so `alias ls='ls -l'` and two aliases naming each
other end instead of looping (the second one then reports "command not found"). Aliases belong to
one terminal tab (kept per environment in [`msh/interp.ts`](src/terminal/msh/interp.ts), next to
the functions); `type`, `command -v` and `which` say "aliased to", `help` lists `alias`/`unalias`,
and Tab offers alias names for the first word.

`~/.mvshrc` is run once when a terminal opens, in the tab's own shell, so aliases, `export`ed
variables, `cd` and functions it sets stay ([`src/terminal/startup.ts`](src/terminal/startup.ts),
`runRc` in the interpreter). It runs statement by statement: comments and blank lines are skipped,
a multi-line `if`/heredoc counts as one statement, a failing line prints `~/.mvshrc, line N:` and
its error and the rest still runs. It is silent otherwise, stops after 5 s, is skipped when the
account or files do not answer within 4 s, and the first command typed waits for it. A file that
sources itself (`source`, `.` or `msh ~/.mvshrc`) is refused with "already running, skipped".
There is no file until you make one (`nano ~/.mvshrc`, `echo "alias ll='ls -l'" >> ~/.mvshrc`);
`help` and the Terminal settings mention it. Where it lives follows home: in the browser's files
or Seafile once signed in (a normal file there, so Xed, Files and the terminal all edit it); signed
out, where home is read-only, `~/.mvshrc` is still a file the terminal can create, read and remove
(`nano`, `>`, `>>`, `rm`), but its text is kept in this browser
([`src/terminal/rcfile.ts`](src/terminal/rcfile.ts), a `synced()` value, so local without an
account). On the CV page home stays read-only and has none. The agents' `terminal` tool does not
run it (it starts a fresh shell, see below). `pnpm check:msh-rc` tests all of this.

**The agents' terminal tool.** The Agents app and the `agents` command both run an agent's `terminal`
calls, with no terminal window needed: the window that follows the thread claims the call
(`POST /api/agents/threads/<id>/claim`, so two windows never run it twice), runs it
([`src/terminal/agents/exec.ts`](src/terminal/agents/exec.ts), the same function in both) and posts
the answer back. Turning the *Terminal* tool group on in the app is enough. It runs in the browser
because the Seafile mounts, the browser's files and their modes only exist there; the interpreter is
the same one the terminal uses (`startAgent` in [`msh/interp.ts`](src/terminal/msh/interp.ts)), no
host shell is involved.
- *Fresh shell per call.* Every call starts a new msh in the work folder (or `cwd`, a folder inside
  it): files it writes stay, variables, functions, aliases, `cd` and `export` do not carry over to
  the next call, and `~/.mvshrc` is not run. `read` with no input sees the end of it.
- *Arguments and answer.* `command`, `description`, `cwd` and `timeout_seconds` (default 60, at
  most 180). The answer is JSON: `exit_code`, `stdout` and `stderr` apart, `duration_ms`, `truncated`
  (characters dropped from each stream) and `terminated` (`null`, or `timeout`, `cancelled`, `steps`,
  `output` or `memory`), plus the folder it ran in. A stopped run exits 124 (time), 130 (cancelled)
  or 125 (another limit). Curl verbose output, warnings and file progress, and wget progress,
  go to stderr; response bodies stay on stdout (or their requested file). Command output respects
  `2>`, `2>&1`, pipes, per-stream truncation and the shared budget. Streaming status output from
  ordinary commands remains stdout. The interactive terminal still displays both streams.
- *Limits* ([`src/terminal/limits.ts`](src/terminal/limits.ts)), one budget shared by everything a
  call starts (pipeline stages, `$(…)`, subshells, sourced files, nested `msh`): 100,000 interpreter
  steps, the time, 60,000 characters kept per stream (more is dropped and counted), 4 MiB per
  intermediate buffer (a pipe stage, a `$(…)`, a file being redirected into), 32 MiB written in all,
  1 MiB per variable, and `printf` padding capped. Formatting and expansion charge allocations
  incrementally, before padding or concatenation. Heredoc literals, escapes, substitutions and
  positional-argument arrays use the same budget; arrays are appended without an uncharged join.
  Command/script source is capped at 64,000
  characters; field splitting is incremental and capped at 10,000 fields (IFS at 256 characters);
  agent shell patterns allow at most 256 characters and one `*`, and pattern
  substitutions operate on values of at most 4096 characters. Stop, a timeout or a spent limit ends the run at
  the next step (a sleep is cut at once) and nothing is written after it, redirect files included.
  Cancellation returns the partial result promptly; suspended preparation cannot resume a write.
  These are cooperative limits, with the constraints described below.
- *Permissions, where they happen.* The server decides whether a call runs, waits or is refused
  (`decideTerminal` in [`server/agents.ts`](server/agents.ts)) and sends a grant with it
  (`terminalGrant` in [`server/workdir.ts`](server/workdir.ts)); the terminal then enforces it on what
  the shell *resolves*, never on the text of the line
  ([`src/terminal/policy.ts`](src/terminal/policy.ts)): every command after expansion (so variables,
  globs, `eval`, `source`, nested `msh`, functions and scripts are all seen as the commands they
  become). Before preparation, dispatch or help, executable paths and aliases resolve to their
  registered command identity and are authorized again; unknown executable handlers fail closed.
  Checks also cover every redirect target, every script read, every directory a glob lists, `cd`, and, in
  [`fs.ts`](src/terminal/fs.ts), every file written, moved, removed or `chmod`ed.
  - Reads and writes stay inside both the work folder's terminal path and its authorized backing
    repository/path. Foreign nested mounts and bind mounts outside that backing path are refused;
    a work folder containing one currently fails closed for filesystem operations. A thread with no folder reads supported Seafile and `/tmp` text
    and writes nothing; `/dev/null` and the byte devices are fine.
  - A call writes only if its mode lets it: a line that only looks (a fixed allowlist, plus `msh -n
    file`) runs in every mode, Plan too, with a read-only grant; **Edits allowed** runs any other
    line that does not name `rm`/`rmdir`, a network command or `sudo`, writing in the work folder;
    **Bypass** runs everything but a line naming a steering file; **Ask first/Auto** ask, and an
    approved line may write in the folder.
  - Deleting needs an approved (or Bypass) call whose text names `rm` or `rmdir`, and the network
    needs one that names the network command: `msh x.sh` does not give `x.sh` the right to `rm` or
    `curl`, running them directly does. `AGENTS.md`, `CLAUDE.md`, `.agents/` and `.claude/` can be
    written only when the approved line names them ([`src/data/steering.ts`](src/data/steering.ts)),
    even in Bypass; a name built from a variable is refused. Steering permission requires a fresh
    explicit approval of this call; remembered command approvals never grant it. Both the visible
    path and the resolved backing path are checked, so bind aliases cannot hide steering files.
    `git` is a network command too, including when reached from scripts. `calc`, `units`
    and `bc` remain usable for offline arithmetic and unit conversions. Their rate-cache misses
    require network authority at every actual rate request; cached rates need no network. The
    server uses the same calculator parser to ask before literal currency expressions (also when
    rates might already be cached), and such approvals are not remembered by command name.
    Dynamic expressions or stdin cannot obtain network authority from merely naming `calc`: run
    the currency expression directly or use Bypass. Rate requests carry cancellation, never borrow
    an unguarded in-flight request, and do not start fallbacks or cache late results after abort.
  - A command with no entry in the policy table's `EFFECTS` does not run (apps, `sudo`, editors,
    `watch`, `mount`, `kill`, `theme`, …; `find -exec/-delete/-fprint` and `fd -x`), and the check
    script fails when a new command is neither listed nor on its list of ones an agent never runs.
    A command refusal is `msh: …` on stderr with status 126 and says which rule. Archive commands
    (`tar`, `unzip`), directory transfers/removal, and writes to browser storage are unavailable to
    agents until their complete operation/descendant checks are supported. Seafile file reads,
    writes, creation, mkdir and individual file removal remain available. `cp`, `mv` and `chmod`
    currently work only on local `/tmp` files; `mv` also needs delete authority and refuses before
    writing its destination without it. To avoid uninterruptible regex/query workloads, agents use
    literal `grep` (`-F` for metacharacters). Recursive modes, `find`, `fd`, `tree`, `du`, `figlet`,
    `pepper`, `changelog`, `releases`, `df`, `findmnt`, `lsblk` and rich `jq` are unavailable.
    Browser-backed and generated site-file content reads are unavailable; use a Seafile work folder
    or `/tmp`. Patterns are not treated as
    file operands during preparation or authorization. Grep execution, preparation and policy
    share one argument parser, including dash-prefixed patterns, letter clusters and `--`. Agent
    grep patterns are limited to 4096 characters.
- *Cancellation.* Each executor registers the call before claiming it, snapshots its thread/work
  folder, and aborts on Stop, unmount, thread changes or `clientDone`. A late claim cannot start
  execution. Preparation and mutation boundaries recheck cancellation and the budget; uploads
  recheck after link lookup and receive the abort signal. Pending read requests can still settle,
  but cannot start a later mutation. Every completed call aborts its call-owned signal, including
  success, ordinary failure and early budget exhaustion, so concurrent sibling requests cannot
  outlive it. Deadline timers and abort listeners are removed; cleanup preserves the captured
  result and termination reason. Already submitted remote mutations cannot be rolled back.
  Execution is cooperative on the browser thread, not a worker/process hard deadline: checks
  bound known expensive formatting, expansion and pattern workloads, but cannot preempt arbitrary
  synchronous JavaScript inside a command.
- *Writing and checking a script*: the agent writes `potato-flight-check.sh` with `write_file`, checks
  it with `msh -n potato-flight-check.sh` (parse only, so it never asks), runs `msh
  potato-flight-check.sh`, reads the real stderr and exit code, fixes it and runs it again. Both
  syntax-only file checks and execution report parser errors as canonical absolute
  `filename:line:column: [expression]` diagnostics. With
  *Edits allowed* that needs no one at the keyboard.

**`help --json` and `terminal_capabilities`.** What the terminal can do, as data, for programs and
agents: `help --json` in any terminal, or the `terminal_capabilities` tool (the overview in compact
form; with `command` one command's usage, options and manual). It is built from the same registry
`help`, `man` and Tab read ([`src/terminal/capabilities.ts`](src/terminal/capabilities.ts)): the
human `help` listing uses the same groups (anything no group names goes under *More*). It reports
the shell (`msh` and its version, builtins, syntax, redirects, expansions, options, what is not
supported), every command and builtin with its group, usage and **only the options its usage line
names** (`optionsComplete: false` for every usage-derived list, which can omit supported flags; nothing is borrowed
from Linux), the mounts with their writability, the integrations (Seafile, the browser's files, the
network, apps) and the session. In an agent's call it describes that call: `session.kind: "agent"`,
the `limits` it runs under, its `permissions` (this call's grant), separate `sessionRights` describing
available rights and approval requirements (a read-only capability query does not make Bypass read-only), where it may read and write (`filesystem.agent`),
and per command whether it may run (`available`, `restriction`, `bounds`); in the user's terminal `limits` and
`permissions` are `null`. Piped, or inside an agent call, the JSON is one compact line.
`pnpm check:agents-terminal-exec` tests all of this (running, limits, isolation, script milestone,
nested bypass attempts, capabilities, delayed-request cancellation and the shared executor);
`check:agents-executor-lifecycle` mounts the Agents executor hook in React StrictMode and exercises
Stop, unmount, thread changes and `clientDone` during pending claims and actual shell execution.
`check:agents-permissions` covers the server's decisions and grants, including remembered steering
command approval.

`agents` ([`src/terminal/agents/`](src/terminal/agents)) is the Agents app as a coding-agent CLI.
In a folder on Seafile, that folder becomes the thread's work folder:
- File tools ([`server/workdir.ts`](server/workdir.ts)) let the agent read, write, edit, list,
  glob, grep, move and delete inside the folder, and it follows the folder's `AGENTS.md` or
  `CLAUDE.md`.
- A `terminal` tool runs msh command lines in a fresh msh in the work folder (see *The agents' terminal tool* above); a step is named after the `description` the agent gives it, else its command (ctrl+o in the `agents` command shows both), and `terminal_capabilities` says what that terminal can do.
- Changes wait for approval, which can carry a note for the agent. Shift+Tab cycles between
  asking first, accepting edits, and plan mode (read only until a plan is approved).
- `/threads <words>` searches earlier conversations across projects, including marked archives.
  Results show the title, project, date, first excerpt and thread id as plain text fitted to the
  terminal width. `/threads open <id>` resumes one; a unique id prefix from the last results also
  works. `/threads this <words>` searches the current thread, while `/threads this` repeats the
  last query there. These are deliberate user searches, independent of the model's tool groups;
  the same ownership, Spotlight exclusion and bounded search rules apply.
- Generated PNGs get an inline preview below their unchanged private URL, size/seed and metadata
  link. The interactive terminal samples two vertical pixels per `▀` cell using foreground and
  background RGB colours, at most 48 columns and 24 rows, shrinking tall pictures to fit.
  Terminals without truecolour use coarse grayscale density blocks. `/images art off` hides
  future previews; `/images art on` restores them. This CLI preference starts on and is kept for
  the account in this browser. Print mode, pipes, `TERM=dumb`, terminals below 24 columns,
  downloads over 3 MiB and invalid or oversized PNG dimensions skip art. Fetches use only the
  signed-in account's private image route, with a five-second deadline; a failed preview leaves
  the links and settings available. Resumed threads use the same preview rules.
- Prompt modes: `!cmd` runs a command, `# text` remembers something, `@./path` attaches a file. `#name[:weight]`, `$name` and `@name` mention a LoRA, skill and tool.
- While the agent works, Enter queues a message (shown over the prompt; the server sends it when
  the turn is done). ↑ in an empty prompt edits the last queued one, Ctrl+X removes it (or the last
  one), Ctrl+Enter sends it, or the next one, now (stopping the agent). While it asks for an
  approval or a form, just typing tells it what to do instead: Enter declines every waiting change
  with that message, or answers the form with it. With *While it works* set to Steer, Enter steers
  instead (the agent reads it at its next step); `/steer <message>` and `/queue <message>` do either
  once, and `/steer` alone switches what Enter does.
- A dropped stream reconnects by itself (for a minute) and an interrupted turn says so; Ctrl+R or
  `/retry` runs the last message again, and `/rewind` picks one of your messages to go back to.
  `/branch [message id]` continues in a new thread up to that message, or the last message when omitted; the original stays unchanged.
- `/share` shares the thread as a link and `/share last` its last answer, never expiring unless
  given `1h`, `1d`, `7d` or `30d` (`/share last 7d`); `/shares` lists the thread's links and
  `/unshare <id>` (or `/unshare` and a pick) stops one. See *Shared links* under Agents below.
- `/title` shows the thread's title, who named it and the titles it had before (`/status` shows
  those too), `/title regen` asks the title model for a fresh one, and `/rename` sets your own,
  which is then kept as it is. See *Titles keep up to date* under Agents below.
- `/compact` summarises the thread so far to free up the model's context window, and `/compact
  keep the API details` says what the summary should keep; while the agent works it waits in the
  queue. A rule across the screen marks the spot, `/summary` shows the summary, and `/context`
  and `/status` say when it was compacted and at what point it does so by itself. See
  *Compaction* under Agents below.
- `/stats` prints the thread's stats for nerds (model and tool time, time to the first token and
  tokens per second, cache hits, tokens, cost, calls; how fast its voice calls were) and its last ten turns; `/stats all` every turn
  with each model call and tool call. See *Thread stats* and *Costs* under Agents below.
- `/tasks` lists background tasks; `/tasks show`, `runs`, `run`, `dry`, `pause` or `resume <task>`,
  and `/tasks log`, `approve`, `deny` or `cancel <run>` (ids by a unique prefix). See *Tasks* under
  Agents below.
- `agents -c`/`-r` resume a thread, `agents -p` answers once for pipes, and `/help` lists the
  slash commands.
- On a touch screen the same completions are tappable (see *Suggestions above the keyboard*
  under Terminal): slash commands, `#LoRA`, `$skill`, `@tool` and `@./path` as you type them, and
  after a `!` the shell's commands and paths.

`skills` ([`src/terminal/skills.ts`](src/terminal/skills.ts),
[`server/skills.ts`](server/skills.ts)) manages SKILL.md folders. They live in
`~/.agents/skills`, or a work folder's `.agents/skills` or `.claude/skills`, plus the built-in `msh`,
`skill-creator` and [`caveman-adhd`](https://github.com/vleeuwenmenno/caveman-adhd) (terse, ADHD-shaped answers on
request). `skills add owner/repo` installs from GitHub, and `/name` starts one. The
Agents app has the same work folders, permission modes, diff approvals and skills (Settings →
Agents → Skills).

**Always-on skills and rules** ([`src/data/agentSkillRules.ts`](src/data/agentSkillRules.ts),
[`server/agentSkills.ts`](server/agentSkills.ts), [`src/apps/AgentsSkillRules.tsx`](src/apps/AgentsSkillRules.tsx))
make a skill part of every conversation instead of something the agent reads when a task calls for
it, for example `caveman-adhd` for terse answers all the time. Set up in Settings → Agents → Skills:

- **Always on**, a switch on each enabled skill. The skill's whole SKILL.md goes into the system
  prompt, between `<active_skill name="…">` tags, with an instruction to follow it in every reply.
  Skills tools are always on in chat threads, so this needs no switch.
- **Applies to**: Agents threads (on by default), Spotlight quick answers and the terminal's
  `agents` command.
- **Per project**: turn a skill on or off for the threads in one project, whatever the global
  setting is. The project's sidebar menu has *Always-on skills…*.
- **Rules**: *When* [every thread · in project X · mode is Quick/Deep · permission is Ask
  first/Auto/Edits allowed/Plan/Bypass · in quick answers/the terminal] *→* turn on skill Z, or add
  an instruction text (in `<user_instruction>` tags). A stored rule can have several conditions,
  and all of them must match. Rules are checked again on every message, so a thread switched to
  Plan picks up a Plan rule from its next message on. Rules are only data: there are no scripts and
  nothing runs.

The order is: always-on skills (where they apply), then the project's additions and removals, then
matching rules. A skill switched off in the list is never injected. Everything together is capped
at 24 KB per prompt. Skills that don't fit are left out (the prompt names them), and Settings warns
when the always-on skills add up to more than that. The context breakdown shows the always-on part
as its own row.

In a thread, the active ones show as chips above the message box. Tapping a chip turns that skill
or instruction off for this thread only, and tapping it again turns it back on. This is stored with
the thread (column `skills_off`), so it survives a reload, and a new thread can be set before its
first message. Saying "stop caveman" still works through the skill's own rules.

The config is saved with the account (state key `agentskills`) through
`PUT /api/agents/skill-config`, which refuses anything invalid with a 400. Limits: 20 always-on
skills, 20 rules, 2,000 characters per instruction, and conditions only from the fixed set above.
When the config is read, invalid entries are dropped. `pnpm check:agents-skill-hooks` covers all of
this.

**How complete it is (2026-10-11).** Everything above works end to end against a scripted
stand-in for Ollama and a mock Seafile. It has not yet run against real models, so the tool
descriptions and system prompt are untuned. Known limits:

- **Context.** A summary is only as good as the model that writes it: details it leaves out are
  gone for the agent (not for you: every message stays in the thread). The threshold works from an
  estimate (about 4 characters a token), and a model whose window size Ollama does not report is
  only compacted when it refuses a request as too long. A turn that is one huge message cannot be
  compacted at all.
- **Not in the TUI yet:**
  - Claude Code's undo/rewind, custom slash commands, hooks, MCP servers, subagents,
    background tasks and usage display
  - image paste (`@./path` attaches text files only)
- **Tried in the browser:** messages, approvals, forms, plan mode, `!`, `#`, `@`, `/status`,
  `/context`, `/model`, `/resume`, `-c`, `-p`, `ls`. **Not tried:** Esc interrupting a turn,
  messages queued while it works, `/export`, `/copy`, `/open`, `/delete`, `/archive`,
  `/projects`, `/tools`, Ctrl+O and Ctrl+L.
- **Rendering.**
  - The live block is rebuilt whole on each streamed chunk (the terminal then only redraws the
    lines that changed), and a long reply only shows its tail until it is done.
  - Markdown has no syntax highlighting. The terminal's markup nests now (bold in colour), but
    the TUI's text helpers still write it flat.
  - On phones, typing works, but Shift+Enter and Shift+Tab are hard to reach.
- **Work folders.**
  - Seafile only: not the browser's own files or `/tmp`.
  - `glob`/`grep` walk at most 5,000 files and read at most 400 (up to 1 MB each), so they are
    slow on big trees.
  - Edits do not check whether the file changed since the agent read it.
  - Files over 2 MB, and binary files, cannot be read.
- **Terminal tool.**
  - It runs in a browser window that follows the thread (the Agents app or `agents`); with none
    open, its calls fail with a message, and background tasks never get it.
  - Each call gets 60 s by default (180 s at most) and returns at most 60k characters per stream.
  - Interactive programs are refused, and prompts (rm's y/N) are answered no.
  - Reads are confined to the work folder too, so it cannot look at the rest of the OS.
  - "Don't ask again" for a command lasts until the server restarts, and covers only lines made up of
    remembered commands ([`src/terminal/msh/remembered.ts`](src/terminal/msh/remembered.ts)). Quoted
    text and variables in the arguments are fine. A line asks again, whatever is remembered, when it
    holds `$(…)` or backticks (in a here-document or `${…}` too), names a command through a variable,
    quotes, a glob or a script's path, defines a function or an alias, or redirects to a file other
    than exactly `/dev/null`. Such a line is not offered the choice, and approving it remembers nothing.
  - Read-only detection is a fixed allowlist; any `$(…)` asks.
- **A turn keeps running after `agents` closes.** Its terminal tool calls then fail until
  a window follows the thread again (`agents -c`, or the Agents app).
- **Skills.**
  - Install only from public GitHub repositories, and the app has no zip upload yet.
  - `allowed-tools` in the front matter is ignored.
  - Python/Node scripts cannot run (msh scripts can).
  - Your own skills need home on Seafile.
- **msh.**
  - No arrays, `[[ ]]`, C-style `for`, process substitution, job control (`&` runs in the
    foreground), aliases or traps.
  - There is no separate stderr stream: `2>` redirects or drops error messages.
  - Exec bits don't exist; the shebang decides whether a file runs.
  - The prompt is one line (multi-line input only in scripts).

`pepper` ([`src/terminal/pepper.ts`](src/terminal/pepper.ts)) simulates the Pepper CLI against a
pretend lab cluster (3 masters, 4 minions). Its grammar, outcome names and output layout follow
the real CLI; the cluster, states and timings are invented, and applies only last for the session.

Pressing P during the boot log lets the boot finish but stops short of the desktop, logging in
on a text console on "tty1" instead (the same shell, without a window manager); `exit` starts the
desktop. `/?newtab` is for using the site as a browser home or new tab page: it skips the boot log, closes
the terminals the last tab left open, and starts with one fresh terminal in front of the rest of the
saved desk. There, links (Spotlight, launchers, `open github.com`, `go`) replace the page like an
address bar would; elsewhere they open in a new tab. Settings → Links changes both. `reboot` and `shutdown` play the systemd
shutdown log ([`src/os/Power.tsx`](src/os/Power.tsx)); a reboot starts from the opening layout again.

### Streams and the VT emulator

A Terminal window can hand itself to a byte stream: a program somewhere else (SSH, next) whose
output is read by an xterm-compatible emulator ([`src/terminal/vt/screen.ts`](src/terminal/vt/screen.ts))
and drawn by [`VtView`](src/terminal/vt/VtView.tsx), while every key goes to it. It covers what
full-screen programs use: cursor movement, save and restore; erasing in the line and the display;
inserting and deleting lines and characters; scroll regions and origin mode; the alternate
screen; line wrap with xterm's pending wrap; tab stops and DEC line drawing; 16, 256 and
truecolour foreground and background; bold, dim, italic, underline, inverse, strikethrough and
overline; OSC 0/2 titles (the window's title follows) and OSC 8 links; bracketed paste,
application cursor and keypad keys, mouse reporting (X10, normal, button and any-event tracking,
SGR), focus events, cursor visibility and shape, synchronized output; the replies to device
attribute, status, cursor position, mode and size requests; and resizing to the window's real
columns and rows (lines are cut, not reflowed). Rows only redraw when they changed.

Keys are sent as xterm sends them ([`src/terminal/vt/keys.ts`](src/terminal/vt/keys.ts)): Ctrl and
Alt combinations, F1–F12, Home/End/PageUp/PageDown/Insert/Delete with modifiers, Shift+Tab, the
keypad in application mode, and the extra keys row on touch screens. Ctrl+C with text selected
and Ctrl+Shift+C copy, and Ctrl+V and Ctrl+Shift+V paste, instead. The left and middle buttons
and the wheel are reported when the program asks; Shift keeps the mouse for selecting text, the
right button keeps the menu, and on the alternate screen without mouse tracking the wheel sends
arrow keys (less, man). Ctrl with the wheel and Ctrl + / − / 0 still zoom, and the screen redraws
to the new size. When the stream ends, what it left on the normal screen stays in the scrollback,
in colour, and msh's prompt comes back.

A command gets the stream API as `ctx.attachStream()` (only in a terminal window, not in pipes),
which returns a port ([`src/terminal/vt/session.ts`](src/terminal/vt/session.ts)):

```ts
const port = ctx.attachStream()
port.write(bytes)                      // program output: Uint8Array (UTF-8) or string
port.onData((keys) => send(keys))      // keys, pastes, mouse and the emulator's replies, as text
port.onResize(({ cols, rows }) => …)   // the window changed size; port.size is the size now
await port.detached                    // settles when either side ends it
port.detach()                          // hands the window back to msh
```

Stop command in the right-click menu, closing the window, or the command returning also detach
it. A program can pin the size it wants with `CSI 8 ; rows ; cols t`, as xterm allows.

`vtdemo` (hidden, [`src/terminal/vt/demo.ts`](src/terminal/vt/demo.ts)) tries it without SSH:
`vtdemo play nvim` (or `less`, `top`, `nano`, `tmux`) replays a recorded session at its own pace
and pauses at each checkpoint (Space goes on, q quits), `vtdemo colors` shows every colour and
look, and `vtdemo keys` echoes what each key, paste, click and focus change sends (Ctrl+D quits).

`pnpm check:terminal-vt` ([`scripts/terminal-vt.ts`](scripts/terminal-vt.ts)) replays the recordings
headlessly and compares, at every checkpoint, the screen's text, colours and looks, the cursor,
the modes and the scroll region with what tmux showed at that moment; it also runs synthetic
sequences for each feature, the key, mouse and paste encodings, and the markup below.
[`scripts/terminal-vt-record.ts`](scripts/terminal-vt-record.ts) makes the recordings (in
[`src/terminal/vt/fixtures`](src/terminal/vt/fixtures)): it runs Neovim, less, top, nano and tmux
in a tmux pane of 80×24, catches every byte with pipe-pane, and asks tmux for its screen at each
checkpoint. One known difference is kept on purpose: erasing to the end of the line while the
cursor waits to wrap clears the last column, as in xterm (tmux leaves it).

**Why our own emulator and not xterm.js.** xterm.js is a full terminal with its own renderer,
input textarea, selection, scrollback and theme, in a canvas or WebGL. Everything msh does is DOM
in the same window: the prompt with its fzf-style picker, links, `sl`, figlet, the agents TUI,
the themes, text size and per-window zoom, and the extra keys. Using xterm.js would have meant
either a second renderer that only shows up for streams, with all of that bridged into it, or
rewriting msh as a byte stream. The emulator is about 1,200 lines (1,700 with keys, the port and
the renderer) without dependencies. It draws with the same font, colours (the 16 ANSI colours
follow the theme as `--ansi-0` … `--ansi-15`), zoom and selection as the rest of the terminal,
and runs in plain node for the check script.

**Markup.** Command output uses the terminal's markup ([`src/terminal/markup.ts`](src/terminal/markup.ts)):
`{c:green}…{/}` for a colour or a look (bold, dim, italic, underline, strike, inverse),
`{fg:#rrggbb}` and `{bg:#rrggbb}` (or `{fg:1}` for an ANSI colour of the theme), `{link:https://…}`
and `{anim:sl}`. Tags nest, so `{c:bold}{fg:#ff0000}bold red{/}{/}` works; a tag that is not valid
shows as text. `curl` of a page with ANSI colours (wttr.in) keeps backgrounds, bold, italic,
underline and inverse ([`src/terminal/ansi.ts`](src/terminal/ansi.ts)).

**Not done yet.** Reflowing wrapped lines on resize; double-width and double-height lines (DECDHL);
sixel and other images; the kitty keyboard protocol; OSC 52 (clipboard) and OSC 4 (palette) are
ignored; right-to-left text and grapheme clusters beyond combining marks (emoji ZWJ sequences
take more than two cells). Not tried on a real phone yet, only in the browser's phone emulation:
Android keyboards that send Backspace without a key event may not reach the program.

## Notes, launchers and sign-in (home page mode)

On phones, Notebook opens to a full-height searchable note list. Tap a note (or **+ New**) to
open its editor in a separate view; **← Notes** returns to the list without losing edits or search.
Trash uses the same list/detail navigation. Links from stickies open the requested note directly.
Desktop windows retain the side-by-side list and editor.
`pnpm check:notebook-mobile` opens the Notebook at 390×844 with touch in headless Chromium (its own
scratch server) and walks through new note, typing, Preview, back and reopening, checking that the
page stays responsive at every step.

A note opens in **Preview** by default; a brand-new note (**+ New**) opens in **Edit**, since there
is nothing to preview yet. **Settings → Apps → Notebook** (also *Notebook settings…* in the
window's menu) sets *Open notes in*: Preview, Edit or Last used (the view you picked by hand most
recently). It follows the account ([`src/data/notebookPrefs.ts`](src/data/notebookPrefs.ts)). The
Edit/Preview switch in a note still works as before, and double-clicking a preview opens Edit.
Sticky notes on the desktop have their own editor and are not affected.

Anyone can write notes and add launchers: **Notebook** (dock) lists every note in Markdown, and
each one can sit on the desktop as a sticky (right-click the desktop → *New sticky note*). Stickies
get a random tilt and colour, both changeable from the sticky's hover bar or menu. **Settings**
(system menu, [`src/apps/Settings.tsx`](src/apps/Settings.tsx)) is laid out like macOS System
Settings: the account on top of a sidebar, then one pane each for appearance (mode, Omarchy themes,
accent), the dock, launchers, Spotlight, windows, links, notifications, go links, code hosts and
integrations; then, under an **Apps** heading, one pane per app with settings of its own, with the
app's dock icon ([`src/apps/AppSettings.tsx`](src/apps/AppSettings.tsx)); then sync, users and about.

**Finding a setting.** The box at the top of Settings searches every single setting of every pane, the
Agents ones included: its name, its description, its choices (*Very long*, *Steer*) and other words
people would type for it (*tool budget*, *font*, *dark*). Every word has to match, in any order; case and
accents don't matter, and when nothing matches a small typo is allowed. Each result has its place
(*Agents › New threads › Long jobs*) and the words that matched, marked; panes that match by name come
first, and those that are only about it last. Picking one opens the pane at that setting, unfolds what
it is in, scrolls to it, marks it for a moment and focuses its control (a row with only a button gets
the focus itself, so Enter doesn't press it). Arrows and Enter go through the results, Esc clears them, and `/`
or Ctrl+F goes to the box. The Agents settings have the same box of their own (`/` there; Ctrl+F stays the
thread or memory search), in Settings, the Agents window and the Agents page. A setting this account
doesn't have (only for admins, or for something that isn't linked) isn't in the results, and one that
isn't on screen just now lands on what it belongs to. The matching is
[`src/data/settingsSearch.ts`](src/data/settingsSearch.ts), the box and the list
[`src/apps/SettingsSearch.tsx`](src/apps/SettingsSearch.tsx), and going there
[`src/apps/revealSetting.ts`](src/apps/revealSetting.ts), which finds a setting by the title on
screen. What there is to find is written down in [`src/data/settingsIndex.ts`](src/data/settingsIndex.ts), loaded only once the
box is used: **a new or renamed setting is added there too**. `pnpm check:settings-search` opens
every pane and section as an admin, a plain account and a visitor, and fails on a setting on screen that
the index doesn't have and on an entry that is nowhere.

Every account is linked in **Integrations**, one row each with a green dot and a line about what is
linked: calendars (Google Calendar and CalDAV, for Calendar and Tasks), contacts (CardDAV), Mail,
Immich, Seafile, OnlyOffice, bank accounts, Ollama Cloud and updown.io. The Apps panes keep only what is about the
app, and where an app needs an account they start with a small notice and a button that opens that
integration (*Accounts for Calendar are linked in Integrations*, or *Link a calendar account to get
started* when there is none). The Apps panes are Agents, Calendar (which calendars show, which are hidden everywhere, the view it
opens in and where new events go), Contacts (where new contacts go), Files (view, icon size, sort order, hidden files, sidebar, preview pane), Games (Pool's helpers,
sensitivity, computer and sound; Gladiator's sound and music; Empires At War's sound, battlefield,
camera and a summary of its key bindings, with a button into the game's Settings on the Keybinds
tab and another for the sound mix), Mail (when mail counts as read, remote content, the allowed senders, quoted text, signatures and replies, with a pointer to Notifications for new-mail alerts), Omamp (shuffle, repeat, equalizer and preset, visualizer, time, its windows), PDF (sidebar,
night mode), Preview (sidebar), Terminal and Weather (Celsius or Fahrenheit). Each pane reads and writes the very store the app uses
([`src/data/appPrefs.ts`](src/data/appPrefs.ts), [`src/apps/games/prefs.ts`](src/apps/games/prefs.ts),
through [`src/os/localPref.ts`](src/os/localPref.ts) for what stays in this browser), so an open
window follows a change at once and the other way round. Every field for a secret that belongs to another
service (API tokens, app passwords, a library's password) is a
[`SecretInput`](src/os/SecretInput.tsx): a text input masked with CSS and marked for password
managers to leave alone, with a show/hide button, because browsers fill a saved password into any
`type="password"` field and ignore `autocomplete="off"` there. Those apps' window menus have *… settings…*
to jump to their pane.
Settings → Spotlight chooses what **Ctrl+Space** toggles (Spotlight, the default, or All apps). All apps gives Ctrl+K (or Cmd+K) back to Spotlight. It also picks what the empty Spotlight shows (favourites, recently visited websites,
status, apps, your repositories) and how many recent items of each, which kinds of results it searches (your
contacts among them, and your mail after `mail:`; see *How the apps work together*), whether Enter on an unmatched query searches the
web or runs it in a terminal, the preview pane, and the web search engine. Recently visited websites
are the pages opened from MvL OS itself (Spotlight, launchers, `open`, `go`, links in apps), since a page
can't read the browser's history ([`src/data/siteHistory.ts`](src/data/siteHistory.ts)); go links are
kept by alias, never with their token, and the history can be switched off or cleared there.
Ctrl+K in Spotlight (or right-clicking a result, the menu key, Shift+F10) opens an actions panel
for the highlighted result, listing everything it can do with the keys for each. *Add to
favourites* there (or Ctrl+D) keeps it at the top of the empty box
([`src/data/spotlightFavourites.ts`](src/data/spotlightFavourites.ts)); Settings → Spotlight reorders
them. The terminal's `visited` lists the same history (`visited <text>`, `visited open <#>`,
`visited forget <#>`, `visited clear`).
Launchers are a URL, a name and an optional emoji (otherwise the site's own favicon). Notes, launchers, desktop icons, the dock order, the top bar and the open windows are kept per browser
in localStorage ([`src/os/synced.ts`](src/os/synced.ts)), with one window layout for phones and one
for bigger screens.
That state never crosses accounts, even with several tabs open while one of them signs out or in
as someone else (tabs share the browser's storage and its sign-in cookie)
([`src/os/accountSpace.ts`](src/os/accountSpace.ts)):

- **Which account.** Next to the sign-in cookie the server sets a readable one, `mvlos_uid` (the
  account's id), and clears it on signing out or when the session is no longer valid. A page knows
  at once, before `/api/me` answers, which account the browser is signed in as, and each tab takes
  that as its account when it loads.
- **A space per account.** Everything that belongs to an account is kept under its own prefix in
  localStorage, `mvlos.u.<id>.…` (a visitor's under `mvlos.visitor.…`): the synced state, terminal
  and agent history, the notification history, Agents' drafts and layout, Files' settings and
  places, push, the git app's last repository and drafts, what game windows keep (Empires'
  campaign and battle), Empires' multiplayer player, and high scores and Gladiator careers (synced:
  a visitor's are this browser's, a signed-in player's follow the account). A page only reads its
  own account's space, so nothing of another account shows, even from a cache. Responses behind
  a session (agent attachments, photos' originals, mail attachments, contact photos, mail icons,
  Files thumbnails, link previews, generated pictures and their previews, Video Studio keyframes) are `private, no-store`, so the browser never replays one after
  the account switches or the cookie goes; photo thumbnails are `private, no-cache` with an ETag, so
  every reuse is checked by the server first. Copies stored by older releases (`private, max-age`
  up to 7 days) are purged once per browser: the first app page or `/api/me` answer without the
  `mvlos_cache_purge` marker cookie (HttpOnly, SameSite=Lax, Secure on HTTPS, 400 days) carries
  `Clear-Site-Data: "cache"` and sets it ([`server/http.ts`](server/http.ts), `cachePurge`; bump
  `CACHE_PURGE_EPOCH` to repeat it; it is 2 since Video Studio keyframes, once sent with a day's
  `max-age`, became `no-store`). Only `"cache"`: the other directives would sign people out or
  wipe their local data and service worker. `/api/me` repeats it because a service worker may serve
  the page itself. With cookies blocked the purge just repeats on each load, which is harmless.
  `pnpm check:sync-accounts` covers it. What belongs to the
  browser stays in plain keys: the theme, motion, sounds, the dock's look, the workspace on screen,
  window-drag keys, the photo viewer's panel, the media player's volume, the browser's own location
  for Weather, and games' settings.
- **The guard.** Before writing to its space and before every request to the site's API, a page
  checks the cookie still names its account; if not, it writes and sends nothing more and reloads
  at once, as the account the browser has now. Requests say whose page they are from
  (`X-MvL-Account`); the server refuses one from a page of another account than the session's, and
  every change, synced state and the notification stream need it (a tab from before this asks for
  a reload). Only signing out and the service worker renewing its push subscription go without.
- **Push** subscriptions belong to the session that made them: signing out removes them, and one
  whose session ran out gets nothing. A page whose account hasn't turned push on in this browser
  (a visitor, or someone else) unsubscribes one still there. Empires only gives a multiplayer seat
  back for a kept token to the same account.
- **Signing out** clears account data from its space, retaining migration receipts and any
  unfinished migration intents to prevent retained legacy widget data from being imported again.
  A session that just ran out doesn't clear it: the page starts again as a visitor and the
  account's unsynced changes come back when it signs in again.
- **Moving in.** The first time a space is used, what the release before spaces kept in plain keys
  moves into it, if the old marker says it was that account's; later writes to those keys (by a
  tab still running the old release) are never read. A visitor signing in brings their synced
  state along into a new account's space, once. (A browser where the old release had already put
  one account's state under another's marker moves it as the marker says: that mix-up predates
  spaces, and nothing new can cause it.)

`pnpm check:sync-accounts` checks this against the real server and with tabs in memory.

ChatGPT text and image operations keep the exact sign-in generation from before model discovery.
Refreshes, 401 retries, image-route fallbacks and streamed bodies cannot switch to a newly linked
account. Disconnecting or relinking cancels stalled transport. Google and ChatGPT refreshes stay
single-flight per credential, with independent subscribers: ending one request does not cancel
another authorized subscriber, while losing the last subscriber cancels the refresh and its commit.

**Private requests keep their original authority** ([`server/privateRequest.ts`](server/privateRequest.ts)).
The API is private by default after its public and authentication boundary. The original stored
session is checked before response headers, every body write and local database commit; trusted
native fetches, pinned fetches and user-selected providers inherit cancellation. Logout, expiry,
revocation, a ban or account removal aborts held transport and prevents stale data or side effects.
Cleanup can only delete an already accepted ComfyUI prompt at its captured backend; Stop or
session revocation must not leave that prompt queued, and cleanup never uses replacement credentials.
Transactions may always roll back after authority expires, so a rejected commit cannot leave the
shared database in a transaction. Queued RCON work keeps the same authority through socket
connection, authentication and each command write.

The route inventory is explicit: Inbox, Code search/repositories/organisation access, Contacts,
Tasks, calendars and PIM, Files/archives, Mail, Photos, Agents, integrations, link previews, synced
state, notifications/push and admin operations all use this default. Admin actions on another
account retain the initiating admin's session, including credential cleanup and the final removal.
Pending cache loads belong to their request or operation; completed results remain reusable, so
one session ending does not cancel another session's private read.

Exceptions are the public Minecraft/activity feeds, suggestions, exchange rates, build version
and allow-listed public Git history; public share capabilities; GitHub/Google authentication
callbacks, signed OnlyOffice callbacks and synchronous session discovery (`/api/me`); logout and
self-removal; guest Empires rejoin tokens; and sealed inline Mail images, which restore their
original session instead. Accepted Agents turns are account jobs, as described below: **Send now** hands a cancelled turn
to its replacement with fresh provider authority, so ending the old operation cannot strand it. Each turn
retains provider authority while each observer's delivery remains tied to its own session.
`pnpm check:private-authority` exercises these boundaries with held local providers and sockets.

**Open connections end with their session** ([`server/liveSessions.ts`](server/liveSessions.ts)).
What stays open after one check at the start (the notification stream, the Empires socket, and the
streamed answers of Agents: a turn, a joined turn, the Image Studio) is bound to the stored session
that opened it (`sessions.id`, the hash of the cookie), not just to the account:

- **Signing out** closes the streams and sockets of that session at once, and no other: the
  account's other devices keep theirs. Signing out everywhere (the admin's Sign out), a ban and
  deleting the account close every session's.
- **A session that runs out** is closed at its expiry by one timer per session (not polling).
  Before a connection is sent something private or acts it asks whether its session is still good:
  the expiry in memory, and the stored session (still there, account not banned). Notifications
  look it up every time; the Empires socket every time for names, lobbies and seats, and every few
  seconds for the battle's orders and heartbeats. A slow sweep (once a minute, only while something
  is open) catches a session deleted behind the server's back.
- A closed Agents stream doesn't stop the turn: it goes on like when a window is closed, and its
  answer reaches the account's live pages and devices (the hub above). Stop and signing out
  everywhere stop it. Guests have no session and are untouched. That is for work that
  *had started* while the session was good.
- **A request that is still arriving when its session ends does nothing.** A handler takes its
  user from the cookie when the request comes in, and a client can send the body slowly. Every
  JSON body (and the mail upload) is therefore checked once it has been read: the exact session
  the request came in with must still be stored, unexpired, and its account not banned
  (`stillSignedIn` in [`server/auth.ts`](server/auth.ts), run by `readJson`); otherwise the answer is
  a plain 401 and nothing is done. The Agents streams (a message, Retry, Upscale and Refine,
  Inpaint and Remove, Generate another, the Image Studio, joining a turn) then bind their response
  to the session at the commit point, which is after the body and any planning, and right before
  the first thing that is saved, called or sent. `bindResponse` returns nothing when the session
  is gone and the handler stops there, so no model or ComfyUI call, no message, reply, image or
  Studio thread, and no Retry deletion happens. The turn is marked running in that same tick, so a
  ban a moment later finds it and stops it. A Studio batch asks again before each picture. A turn
  that is not asked for by a request (a queued message, a queue held while it is edited) starts
  only for an account that still exists and is not banned.

`pnpm check:session-streams` covers it: the registry, a cut response, the real server with two
sessions of one account, another account, a guest, an admin's sign-out and a ban, and requests
held halfway through their body (a message, Retry, Inpaint, Upscale, the Studio) that are logged
out, expired, deleted behind the server's back, signed out by an admin or banned before the rest
arrives, next to a valid slow request and the documented behaviour of a turn that had started.

A browser signing in for the first time takes the account's window layout
instead of saving its own opening windows over it. Desktop widgets are not part of the window
layout: they have a set of their own that follows the account (see *Widgets*).
Notes merge by note id, between devices and between tabs of one browser alike
([`src/data/notes.ts`](src/data/notes.ts)), each part on its own: the later edit of the text wins,
whether a note is in the trash goes by the later of its last trashing and its last restore from
either side (so trashing a note never throws away an edit made meanwhile elsewhere), notes added
on either side are kept once each, and a note deleted for good stays deleted (its tombstone is
kept for 90 days). Every change counts on past the note's own counters, in the browser and in
the agents' note tools on the server alike ([`src/data/noteClock.ts`](src/data/noteClock.ts)),
so a device whose clock runs behind doesn't lose its later edit.
Tabs merge independent note and widget changes: a tab merges what another
tab saved into its own value right before it saves, and only ever reads when it hears of another
tab's save. This is not an atomic transaction: near-simultaneous tab saves can still lose one
change if both read before either writes. Agent `update_note` uses last-writer-wins text updates
and can replace typing that the browser has not pushed yet. Older notes without edit/restore
counters use their live copy's `updated` time as evidence of a restore, so a stale trash copy
cannot undo an old-version restore. Old-version edits and restores cannot be distinguished.
The first-layout exception ends when this browser receives or successfully pushes an account
layout; later remote layouts do not replace window changes that have not been saved locally.

Saving to the server stays quiet while nobody changes anything. A change is sent once, 800 ms
after it was made; setting the same value again, or undoing a change before it went out, sends
nothing. Merging another tab's copy only counts as unsaved for what that copy brought that this
tab didn't have (its "unsaved" mark is often this tab's own earlier write). A store has one save
out at a time; a change made meanwhile goes out after it, whether it worked or not, and closing
the page sends it too. If that closing save arrives second, it takes the place of the one that was
still out, under the same version number, and only while that is still the newest version: so it
never undoes a change made elsewhere, and other saves are accepted or refused as if it hadn't
come. (Every save carries a random id, kept in `state.write_id`, by which the server can tell.
Stores that merge don't need it.) `pnpm check:sync-model` runs the real client and server through
thousands of random orders of saves, closes, reloads, tabs and devices to check this. A store that
has saved more than 10 times in 20 seconds waits before each next save, twice as long each time up
to a minute, until it has been quiet for longer than that
wait, so no conflict or merge between tabs and devices can keep the server busy. A failed save
is tried again, also waiting twice as long each time, up to a minute. `pnpm check:widgets-sync` covers this in memory, and `pnpm check:sync-loop`
(`scripts/sync-loop-e2e.ts`, port 5289 unless `PORT` is set) counts the saves of idle tabs and
devices of different sizes in muted Chromium; it starts and stops its own server.

Signed in, launchers are files: freedesktop `.desktop` files in your home, as on Linux
([`src/data/launchers.ts`](src/data/launchers.ts), [`src/data/launcherFiles.ts`](src/data/launcherFiles.ts)).
Those on the desktop are in `~/Desktop`; the ones for the dock, All apps and Spotlight only are in
the hidden `~/.local/share/applications`. Home is Seafile's when it is mounted on `~`, else the
files kept in this browser. A launcher file looks like this:

```ini
[Desktop Entry]
Type=Link
Name=GitHub
URL=https://github.com/
Icon=🐙
X-MvL-Id=1a2b3c4d
```

`Icon=` is an emoji or a picture's address (without one, the site's favicon), and `X-MvL-Id=`
keeps the dock and Spotlight's favourites pointing at it when the file moves. One that opens an
MvL OS app instead has `Type=Application`, `X-MvL-App=calendar` and, optionally,
`X-MvL-Props=path=~/Work;`. The desktop and Files show a launcher as itself (its name and icon,
opened with a double-click), never as `GitHub.desktop`; *Show hidden files* in Files shows the
file's own name, and its menu has *Edit the file in Xed*. Renaming one changes its `Name=` (and
drops its translations, `Name[nl]=`, so the new name shows in every language); the file keeps its
name. The terminal shows them as the files they are: `ls ~/Desktop` lists `GitHub.desktop`, `cat`
prints it and `open GitHub.desktop` opens what it points at. The format is read without a library
([`src/data/desktopEntry.ts`](src/data/desktopEntry.ts)) and strictly: a file that is not a desktop
entry, a program to run (`Exec=` alone) or an address that is not http(s) is shown as a plain file.
Writing changes only the keys it sets, so comments, other groups and keys MvL OS does not know stay.

Settings → Launchers lists them all, to add, edit, reorder and remove, and moves a file between
the two folders with its *Desktop* switch. Spotlight, the dock and All apps read the same two
folders; a launcher dragged into another folder stays a working launcher there but leaves the
dock.

Launchers are kept in a list synced like notes: in this browser for visitors (who have no home,
so for them that is all they are), and through the server when signed in, so every device has
them. Without Seafile, home is kept in this browser alone, so there the two folders' `.desktop`
files *are* that list ([`src/data/launcherStore.ts`](src/data/launcherStore.ts), through
[`src/data/browserfs.ts`](src/data/browserfs.ts)): writing, renaming, moving or deleting one there
(from the terminal, Files, the desktop or Settings) changes the list, and the other devices show
the same files. One moved out to another folder becomes a plain file of this browser and leaves
the list; a `.desktop` file moved in joins it. With Seafile as home they are real files in Seafile,
which every device sees anyway: the list is turned into those files once (the ids done are kept in
`~/.local/share/applications/.mvlos-migrated`, so a launcher deleted since does not come back),
and nothing is taken out of it.

Signing in with GitHub (system menu → *Sign in with GitHub*) syncs all of that through the server
and turns Spotlight into a code search over GitHub and any linked Gitea/Forgejo instances
([`server/search.ts`](server/search.ts)):

| Query | Finds |
|-------|-------|
| `bolt` | your repositories (and from three letters, issues and PRs) |
| `#123` | issue or PR 123 in the repos you pushed to last |
| `repo#123`, `owner/repo#123` | that issue or PR, also outside your own repos |
| `#text`, `repo#text`, `repo#` | issues and PRs matching text (half-typed words too), or a repo's open ones |
| `repo@text`, `@text` | branches, with their last commit and pull request |

Tab completes the highlighted result (`owner/repo`, then type `#` or `@`); Ctrl+Enter copies a
clone command, link or branch name. Enter opens a repository, issue or pull request on the web;
its actions panel (Ctrl+K or right-click) has *Open in Git*, which shows it in the Git app instead.

### The Git app

**Git** ([`src/apps/git/Git.tsx`](src/apps/git/Git.tsx)) browses the same repositories, and takes
part in their conversations: everything on your GitHub account (also through your organisations) and on the
Gitea/Forgejo instances you linked. The list on the left filters by name, owner or organisation and
host, grouped by owner with your own first, and shows the language, when it was last pushed and
whether it is private. Without "Allow private" in Settings → Code hosts only public GitHub
repositories show, and the list says so. A repository has four tabs:

- **Overview**: description, stars, forks, open issues, default branch, licence, topics, the clone
  addresses to copy, and the README rendered with the site's Markdown renderer. Its relative links
  and images point into the repository on the host; the common HTML in READMEs (logos, badges,
  `<details>`) is turned into Markdown first, since the renderer never renders HTML.
- **Pull requests** (open, merged, closed or all) and **Issues** (open, closed or all), a page at a
  time with *Load more*. A pull request has *Conversation*, *Commits* and *Files changed*; an issue
  shows its conversation.
- **Commits**, per branch (a picker lists them), grouped by day. A commit shows its message, author,
  parents (click to walk back) and its changed files.

Changed files are unified diffs, one collapsible box per file with line numbers and the additions
and deletions tinted from the theme; a long line scrolls inside its box. Binary files and diffs
too large to send (over 96 KB for a file, 2 MB in all) say so with a link to the host's page, as
does anything past GitHub's limits (300 files).

A conversation ([`Timeline.tsx`](src/apps/git/Timeline.tsx)) reads like the host's own page: the
description, then in the order they happened the comments (marked when edited), reviews (approved,
changes requested or commented, with their comments on lines listed under them as `file:line`),
the commits pushed in between as one compact block per push (short hash and first line, each
opening the commit), and one-line events: closed, reopened, merged (with its commit), force-pushed,
title changed, labels, assignees, review requests, branch deleted and mentions from other issues
and pull requests (which open in the app). The first 300 entries show; past that a link goes to
the host. Below it is a box to **add a comment**: Markdown with *Write* and *Preview*, Ctrl+Enter
(⌘+Enter) sends, and the new comment appears at once. The description and the comments **you
wrote** have an *Edit* button that opens the same editor with *Save* and *Cancel*. What you type is
kept as a draft per pull request or issue for as long as the tab is open (also across a reload,
where the browser allows sessionStorage), and leaving one, or closing the window, with text that
wasn't sent asks first. Writing to GitHub needs "Allow private" in Settings → Code hosts (the
default sign-in can only read); without it the box is greyed out with a pointer there. A linked
Gitea/Forgejo token needs the `write:issue` scope, and says so when it lacks it. Anything else
(reviewing, merging, closing, labels, a new issue or pull request, checks) is a button with an
arrow-out icon that opens the host's web page.

A wide window keeps the list beside the open repository with breadcrumbs above it; a narrow window
or a phone shows one view at a time with Back (Alt+← with a keyboard). The window takes a `route`
prop (`github/owner/repo`, `…/pull/12`, `…/issue/4`, `…/commit/<sha>`, a linked instance as
`forge:<id>`; see [`route.ts`](src/apps/git/route.ts)), which is how Spotlight opens it; without
one it reopens the repository you had open last in this browser. Signed out, it asks you to sign
in. Open it from All apps, Spotlight, the dock or `open git` in the terminal.

The server side is [`server/git.ts`](server/git.ts): a fixed set of `GET /api/repos/...` routes
(repositories; a repository with its README; branches; pull requests, one with its timeline, its
commits and its files; issues and one with its timeline; commits and one with its files), and three
that write: `POST …/issues/:n/comments` (a comment, on an issue or a pull request),
`PATCH …/issues/:n` (the description) and `PATCH …/issues/comments/:id` (a comment), each taking
`{ body }` as JSON (at most 65,536 characters, GitHub's limit). Every part of the path is checked
(host id, owner, name, number, hash, branch, comment id) and each route answers only its own
methods, so it is no open proxy. Before an edit the server reads the item or comment from the host
and refuses unless its author is your login there; writes need a signed-in user, pass the same
cross-site check as the site's other changes, and GitHub ones need the write scope before GitHub is
asked. A refusal from the host comes back as what to fix (sign in again with private repositories
allowed; a token with `write:issue`). Timelines come from GitHub's and Gitea's issue timeline APIs
(Gitea before 1.20 has none: its comments and reviews are used instead), with the pull request's
commits for logins and its review comments for the reviews. It goes through the same code host sources as Spotlight
([`server/forges.ts`](server/forges.ts)), so tokens, rate limits and the address checks for linked
instances are shared. GitHub's and Gitea's answers are turned into one shape there
([`server/gitShapes.ts`](server/gitShapes.ts), types in
[`src/data/gitTypes.ts`](src/data/gitTypes.ts)); Gitea's diffs come as a `.diff`, which is split
into files on the server. Answers are kept a minute per user; Reload in the app asks the host
again, and a write forgets that repository's answers so the next read is fresh.

Your repositories include those of every organisation you are in: GitHub's own list
(owned, collaborator and organisation repositories) plus the most recently pushed hundred of
each organisation, so typing an organisation's name (`acme`) lists its repositories too. Lists are
kept a few minutes (GitHub 5, Gitea/Forgejo 15) and refreshed in the background; an issue, pull
request or branch from a repository the list lacks refreshes it at once (at most once a minute),
and signing in again starts over. Settings → Code hosts lists your GitHub organisations and
whether the site can read them. Organisations can restrict OAuth apps (GitHub's default for new
ones): until an owner approves the site, only their public repositories show. The *Grant access*
button opens GitHub's page for the site's OAuth app, where owners click *Grant* and members
*Request*; coming back to the tab checks again. GitHub hides an organisation that restricts the
app from the site altogether when your membership is private, so it only shows up on that page.
Sign-ins from before "Allow private" asked for `read:org` see only public memberships, and get a
*Sign in again* button.

Signed in, the dock is yours too ([`src/os/dockItems.ts`](src/os/dockItems.ts)): right-click a
dock icon to remove it, and right-click (or Shift+Enter) an app, launcher or repository in
Spotlight or All apps to pin it. An open app that isn't pinned offers *Keep in dock* on its own
dock item, or drag it in among the pinned ones to pin it at that spot. Settings → Dock lists what
was taken off, to add it back, and restores the default dock. Everyone can still drag dock icons
to reorder them with mouse, pen or touch. The grabbed point follows the pointer at every UI
scale, stays inside the screen, and releases without opening an app. Escape, a cancelled gesture,
window blur or a screen/scale change restores the saved order. Dropping a launcher or an app (from All apps) on the dock pins it there, a file
dropped on an app's icon opens in that app if it opens that kind of file, and anything dropped on
Trash goes in the trash.

Anyone with a GitHub account can sign up for a desktop of their own, up to `MAX_USERS` accounts
(default 100). Each account may store as much as its **Storage** limit allows (below): 2 GB by
default for regular accounts (`USER_STORAGE_MB` changes that starting value), Unlimited for admins
([`server/quota.ts`](server/quota.ts)). Storage covers synced desktop state, Agents threads with
their attachments, generated images and memories, the Video Studio's projects, keyframes and
videos, artifacts (each distinct file once, and what their pages saved), the Tasks app's lists kept on this site, shared links'
snapshots, notifications, background tasks with their runs and waiting mail, and Agents plugins
with their call log. Over it, reading and deleting keep working and a save is refused with a 413
that names the limit, so the account can free space first.
Settings → Sync → **Storage** shows the signed-in account how much of its room is used, with a bar
and, read only, what uses it: desktop and app settings, Agents conversations and the files kept in
them, generated pictures (with pictures uploaded to Image Studio), selection masks, picture references, the icon library, found pictures,
memories, video projects, keyframes and videos, artifacts, tasks, shared links, notifications,
background tasks and plugins, each with its size and how many; *Your other limits* lists the
account's count limits with what it uses of each. The figures are
the quota's own, from one read of the database (`GET /api/account/storage`, the session's own
account only, `private, no-store`; [`server/quota.ts`](server/quota.ts) `storageReport`): they add
up exactly to what Settings → Users shows and what a save is checked against, counted as the quota
counts (text by its characters, so a picture kept as base64 counts at that size; blobs by their
bytes; videos by their recorded size). Each part is one sum over an index that starts with the
account, so checking a save stays a handful of indexed reads of the account's own rows. Over the
limit the real figure shows, with nothing left. A
part that can't be read shows as unknown, and so does the total, never as zero. It names what
isn't counted: what is kept only in this browser, the Seafile library (on its own server), and
server records the quota leaves out (sign-ins, linked accounts, the thread list). Nothing is
deleted from there; that is done where the things are. `pnpm check:account-storage` covers it.

**Limits per account** ([`src/data/limits.ts`](src/data/limits.ts), [`server/limits.ts`](server/limits.ts)).
Admins set them in Settings → Users → **Limits**, each as a whole number or Unlimited, with one
default for regular accounts and one for admins:

| Limit | Regular accounts | Admins |
| --- | --- | --- |
| Storage | 2 GB (`USER_STORAGE_MB`) | Unlimited |
| Artifacts | 200 | 200 |
| Artifact versions kept (per artifact; pinned, current and shared ones always stay) | 50 | 50 |
| Agents memories | 1,000 | 1,000 |
| Tasks / task lists kept on this site | 5,000 / 50 | 5,000 / 50 |
| Active background tasks | 20 | 20 |
| Shared links | 500 | 500 |
| Agents plugins | 50 | 50 |
| Mail accounts | 5 | 5 |
| [Python runs](#python-runner) an hour | 120 (`RUNNER_RUNS_PER_HOUR`) | 1,200 (`RUNNER_RUNS_PER_HOUR`) |
| Artifact views an hour (`artifact_view`) | 240 (`BROWSER_VIEWS_PER_HOUR`) | 1,200 (`BROWSER_VIEWS_PER_HOUR`) |
| [PDF reads](#pdfs-and-pictures-in-seafile) an hour (`seafile_read` of a PDF) | 120 | 1,200 |

An account's page in Settings → Users shows each of its limits with what it uses and where the
limit comes from, and can give that account its own value (*Change…*) or put it back on the
default (*Use default*, *Use defaults for all*). That works on any account, admins and your own
included; banning, signing out and deleting still don't. An account's limit is its own value, else
its tier's default as set, else (Storage for regular accounts) the older single *Room per account*
setting, then `USER_STORAGE_MB`, else (the hourly limits, both tiers) the environment variable in the
table, else the built-in value above. An empty or invalid variable counts as unset. Every check reads
it again, so a change applies at once without a restart; lowering a limit below what an account has
deletes nothing, it only refuses adding more. The hourly limits count starts in any 60 minutes, in
memory, so a restart forgets them; a refusal says how long to wait. Per-item sizes and safety caps (a file in an
artifact, a task's size, uploads) stay fixed in the code. The server checks everything: only
admins reach `GET`/`PUT /api/admin/limits` (`{user, admin}` of `{limit: number | null}`, `"default"`
removes a setting) and `PUT`/`DELETE /api/admin/users/<id>/limits` (`{limit: number | null |
"default"}`); `GET /api/admin/users/<id>` includes the account's limits. Overrides are rows of
`user_limits`, defaults the `limits_user` and `limits_admin` app settings; an older database gets
the table on start, with every account on the defaults. `pnpm check:admin-limits` covers the
resolution, the admin-only routes, limits applying at once, the storage parts and an older database.
Over the cap, or with sign-up closed, a new account gets a "We're full" (or
"Sign-up is closed") dialog instead; existing accounts and admins can always sign in. GitHub accounts whose numeric id is in
`ADMIN_GITHUB_IDS` (comma-separated, default `46482143`) are admins (the id never changes, a login can be renamed and taken by someone else; the old `ADMIN_USERS` is retired and grants nothing): Settings → Users lists the accounts (counts and
sizes only, never their contents), sets their limits, bans, signs out and deletes them, opens or closes sign-up, and switches the [Python runner](#python-runner) on per account (admins' own included).
Keys set on the server (`OLLAMA_API_KEY`, `UPDOWN_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) are only used for admins; everyone
else saves their own in Settings → Integrations (the OpenAI and Claude keys in Settings → Agents → Providers).

Users choose the addresses of their Gitea, CalDAV, Seafile, OnlyOffice and search servers, so the
server only reaches public addresses for them, also after redirects
([`server/egress.ts`](server/egress.ts)); admins may use internal ones. For MCP servers and custom
OpenAI-compatible endpoints that holds for the address the admin entered, not for what a public
server answers with: its redirects and the sign-in addresses it names must be public. A name with
both public and private addresses counts as public there, and so does one that doesn't resolve. Each request connects to
exactly the addresses that were checked, so a host whose DNS answer changes in between (DNS
rebinding) cannot reach the server's network either; TLS still checks certificates by name. No
firewall rule is needed for this. Don't add a subnet rule on a network the site shares with other
services (a reverse proxy's): it would cut those off too.

Gitea/Forgejo instances are linked from Settings → Code hosts, in a window of their own, with a personal access token (read access to
repository, issue, user and organization). Tokens are stored encrypted (AES-256-GCM) in SQLite
(`node:sqlite`, no extra dependency) under `DATA_DIR` (default `./data`, a volume in compose).

The database also holds plaintext user data (synced state, notes, agent conversations, notifications,
tasks, account and photo metadata), so the server keeps it private on every start, for existing
installs too: `DATA_DIR` is set to `0700`, and `mvlos.db` (with its WAL files) and `secret.key` to `0600`,
whatever the umask. This matters for bind mounts and local runs, where other users on the machine could
otherwise read them. Windows has no POSIX modes and is left alone. `pnpm check:data-perms` verifies it
(fresh and pre-existing loose modes; CI runs it).

Setup:

1. Create a GitHub OAuth app (GitHub → Settings → Developer settings → OAuth Apps) with callback
   URL `https://<your site>/api/auth/github/callback`. Local dev needs its own app with
   `http://localhost:5173/api/auth/github/callback`.
2. Put `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in `.env`. Optional: `ADMIN_GITHUB_IDS`
   (comma-separated numeric GitHub ids; find yours at `https://api.github.com/users/<login>`), `MAX_USERS` (the starting cap; Settings → Users changes it), `AGENTS_MCP_STDIO` (`1` lets admins add local stdio MCP servers in Settings → Agents → Plugins), `USER_STORAGE_MB` (regular accounts' starting Storage limit in MB, default 2048, 2 GB; Settings → Users → Limits changes it), `PUBLIC_URL` (the site's
   address, e.g. `https://mennovanleeuwen.nl`; set it in production, since without it the server
   takes `Host` and `X-Forwarded-*` from each request, and logs a warning at startup), `SESSION_SECRET` (otherwise a random key is generated once into
   `DATA_DIR/secret.key`), `GITHUB_SCOPES` (what "Allow private" in Settings → Code hosts asks
   for, default `read:user repo read:org`; sign-in itself only asks for `read:user`). Which scopes a sign-in asks for can't be set from a link: Settings
   makes a same-origin POST to `/api/auth/github/scope`, which sets a one-time, sealed, HttpOnly cookie (10 minutes, tied to that
   account) used by the next `/api/auth/github/login` and cleared by it; `?repo=` on the login URL is ignored.

Without the OAuth settings, sign-in is simply off and everything else works as before.

**Sign in with Google** is a second way in, off unless `GOOGLE_SIGNIN=on`
([`server/googleSignIn.ts`](server/googleSignIn.ts), [`server/oidc.ts`](server/oidc.ts)). It is
OpenID Connect's authorization code flow with PKCE (S256), asking for `openid email profile` only;
it keeps no Google token and is separate from connecting Google Calendar (its own consent, scopes,
callback and cookie). The ID token is verified on the server: RS256 signature against Google's
published keys, issuer `https://accounts.google.com`, audience equal to the client id, expiry, and
the nonce this sign-in sent. The round trip's state, PKCE verifier and nonce are sealed into an
HttpOnly ten-minute cookie and registered once in the server's memory, so a replayed or copied
callback is refused before any token is requested. It uses `GOOGLE_SIGNIN_CLIENT_ID` and
`GOOGLE_SIGNIN_CLIENT_SECRET` if set, else the Calendar client (`GOOGLE_CLIENT_ID`/`_SECRET`). Add the
redirect URI `https://<your site>/api/auth/google/callback` (and
`http://localhost:5173/api/auth/google/callback` for development) to that client. `openid email
profile` are not sensitive scopes, so the consent screen needs no verification for sign-in alone.

Accounts are found by the provider's stable id, never by email: GitHub's numeric id, Google's
`sub` (the `identities` table, one of each per account). A Google account without an account here
signs up as a new one, within the same registration limits (closed, full) and bans as GitHub. It is
never an admin: admin rights stay tied to GitHub ids in `ADMIN_GITHUB_IDS`. A Google address that
matches a GitHub account's, or a connected calendar's, links nothing. Settings → Account → Sign-in
links the other provider to the signed-in account: a same-origin POST from that account's page
(`/api/auth/<github|google>/link`) starts the round trip, which only finishes for the same account
and the same session. A GitHub or Google account that already has an account of its own here is
refused (accounts are never merged), and the last sign-in of an account can't be removed. Removing
GitHub revokes its token; on an admin account it also ends the admin rights and signs the account
out everywhere, so no request already authorised as admin can finish afterwards. Pending sign-in
round trips are capped per client address (20, oldest of that address first), so one address
starting many can't push out anyone else's. The client address is the last `X-Forwarded-For`
entry when the request comes from a trusted proxy: the addresses in `TRUSTED_PROXIES`
(comma-separated), or any private address when that isn't set. Set it when clients on a private
network (a LAN, Tailscale) can reach the server directly, not only through the proxy. Accounts made with Google have a
login like `name_g` (GitHub logins can't contain `_`), no GitHub token, and no GitHub source in
Spotlight or the Git app until GitHub is linked.

Accounts from before Google sign-in are migrated in place on first start: `users.github_id` loses
its `NOT NULL` through SQLite's documented table rebuild (foreign keys off for the copy, in one
transaction, row count and references checked), and every GitHub id is copied into `identities`.
Account ids, sessions, admin rights and everything stored stay as they were. `pnpm
check:auth-identities` checks the migration, the token checks, replays, link conflicts, bans and limits
against stand-ins for GitHub and Google, including the Android app's sign-in through the system
browser (`/api/auth/app`, see "Android app" above): a server needs this version for the app to
sign in; older ones are told apart and stay guest-only in the app.

**Google Calendar** attaches to the signed-in account (system menu or Settings → Integrations → Calendars) for the
Calendar app, the Agenda widget and the clock: your calendars, shared ones included, with Google's
refresh token stored encrypted next to the Gitea tokens ([`server/google.ts`](server/google.ts)). Each link has a generation that moves on connect, disconnect and account removal: a refresh or consent still waiting on Google when that happens, or when the session that started the consent is signed out, stores nothing and returns no token. A calendar read (one call, or a list of events across calendars) carries the generation it started under and is checked after every answer, including the body, and again before its result is returned: if the link changed, all of it is dropped, never a partial result from the old account. The combined answers of Google and CalDAV (the calendar list and the events, `server/calendars.ts`) do the same: if a Google link was connected when the answer began and it was replaced, disconnected or deleted before the answer went out, the whole answer fails with a 409, CalDAV's part included; a CalDAV-only answer is never failed for it. Whether Google takes part is decided once, before the read's first await: a read that began without a Google link never consults one that is connected while it runs (the next read does), and one that began with a link makes every Google call under exactly that link. Reads made of several lookups (the Agents app's `events_for_note`, finding a linked event) hold one such snapshot for all their lookups and check it before their answer is written. A stored token is only replaced where its refresh token is still the one the refresh began with. It
needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` from a Google Cloud OAuth client (type *Web
application*) with the Calendar API enabled, the scopes `calendar.readonly` and `calendar.events`
(plus `openid` and `email`), and the redirect URI `https://<your site>/api/google/callback` (and
`http://localhost:5173/api/google/callback` for development). Publish the consent screen to *In
production*: in *Testing*, Google expires the access after seven days. The Calendar scopes are
"sensitive": until Google has verified the app, everyone connecting sees Google's "unverified app"
screen and at most 100 accounts can connect (verification asks for the privacy page,
`/privacy.html`). The consent in progress is tied to the account and session that started it (a sealed,
HttpOnly, ten-minute cookie, and a one-time entry in the server's memory, so a copied cookie cannot be replayed): finishing it while another account is signed in, from another session,
after a sign-out, or with an altered or expired cookie is refused before any token is requested or
stored (`pnpm check:google-oauth`). Accounts connected before
the Calendar app stay read-only until connected again (Settings → Integrations → Calendars → *Allow editing*).

Linking Seafile or CalDAV keeps the exact initiating MvL OS session through authentication and
discovery. If that session ends, no new credentials are committed and an existing good link stays
unchanged. Another session signing out does not cancel the link. Seafile commits a replacement
atomically before best-effort cleanup of the old device token, so a held cleanup cannot destroy
the credentials of a replacement that was never allowed to commit.

**CalDAV** calendars (Fastmail, Nextcloud, iCloud and others) work next to Google: Settings →
Integrations → Calendars → add an account with its server URL (Fastmail's is filled in), username and an app
password, stored encrypted ([`server/caldav.ts`](server/caldav.ts)). Read-only is enough to look;
the Calendar app needs read-write to change things (adding the same account again replaces its
password). The calendars are found from the URL, and events are fetched by date range with the
server expanding repeating events, so everything shows both sources together.

**Time zones.** What you look at is in the device's own time; what runs by itself follows the
account's time zone ([`src/data/timeZone.ts`](src/data/timeZone.ts), synced state `timezone`:
`{ zone, ask }`): the morning check-in, reminders for to-dos, and new agent tasks. The server's
[`server/accountZone.ts`](server/accountZone.ts) answers it: the account's zone, else where a device was
last used, else what the Tasks app of older versions kept, else UTC. The first signed-in desktop gives the account its
zone without asking, once the account's state has really come in.

When a device is in another zone, a notice in the corner asks
([`src/os/accountZone.ts`](src/os/accountZone.ts)): *You seem to be in Tokyo. Your account is on
Amsterdam time, 8 hours behind.* **Switch to Tokyo** changes the account, with *Also move N scheduled
agent tasks* ticked when there are any. **Keep Amsterdam** is remembered in this browser until it is back
in the account's zone, so the next trip asks again. The × is *not now*, for as long as the page is
open. It only asks on the desktop, signed in, while someone uses the page (a touch, a click, a key or
coming back to it in the last minute), so a screen left on at home stays quiet; *Do not disturb* holds
it back; and it goes away when another tab or device settles it. Zones are compared by their clocks,
not their names: Calcutta is Kolkata, Amsterdam and Brussels are the same, and zones that agree now
but not later in the year are different. A browser that hides its zone (Firefox's
`resistFingerprinting`, Tor Browser) says UTC or Reykjavik: that is never taken over nor asked about,
so in Iceland you pick the zone yourself.

Settings → Language & region → Region has the **Time zone** (with *Use …* for this device's when it
differs) and the switch **Ask when a device is in another time zone**. Changing it there offers to move
the agent tasks too. Moving (`GET` and `POST /api/agents/tasks/time-zone`, `{from, to}`) takes your
active and paused tasks with a time of day (daily, weekdays, weekly, cron) on the old zone, all or none:
09:00 stays 09:00, in the new zone. One-offs, mail tasks and tasks set to some other zone stay as they
are. The tasks move before the account does, so when that fails nothing has changed. Events and due
dates keep being written in the zone they were entered in. While a device is in another zone, the Calendar's day,
3-day and week views have a second, muted column with the account's hours; in a week the clocks
change, a day the column is not right for has its own hours in it.

```sh
pnpm check:time-zone   # comparing zones, when to ask, the second column on days the clocks change, the server's zone, moving agent tasks
```

The **Calendar** app ([`src/apps/calendar`](src/apps/calendar)) shows the switched-on calendars by
day, three days, week, month or year. Drag on an empty spot to make an event (into another day to make one that runs over days: in the week
views from the time you press to the time you let go, in the all-day row and the month as an all-day event;
backwards works too), drag an event to
move it, drag its bottom edge to change its length; click one for a read-only card beside it (when,
place, call link, calendar, guests with their answers, notes, linked notebook notes; *Edit* or `E`/`Enter`,
*Delete* or `Del`, `Esc` or a click outside to close, a ⋯ menu with the right-click menu's items; a sheet
from the bottom in a narrow window; also what opens when another app sends you to an event), and double-click
it, or press *Edit*, to change its title, time, place,
notes, calendar and guests (picked from your contacts, invited by email by Google or the CalDAV
server; *Email guests* writes to them all). For one occurrence
of a repeating event it asks whether the change is for that one or the whole series. The sidebar
has a *Birthdays* calendar under Contacts: your contacts' birthdays and anniversaries as all-day
events with the age they turn, read-only, on until switched off there; opening one opens the
contact. A `.ics` file dropped on the calendar (from the computer, Files or the desktop), or opened in it
from Files, the desktop, Spotlight, a Mail attachment or the terminal's `open file.ics`, is imported: its
events (title, time in its own zone, place, notes, how it repeats) are listed first, then made in the
calendar picked, without their guests so nobody gets an invitation from you. Events the calendar has
already, by their UID, are skipped, and the notice says how many (the UID is kept when the event is made,
`POST /api/calendar/known` asks the server which ones a calendar has). The reader
([`src/apps/calendar/ics.ts`](src/apps/calendar/ics.ts)) is forgiving: a file that never closes its event,
a UTF-8 or UTF-16 text (BOM or not, [`src/data/decodeText.ts`](src/data/decodeText.ts)), lowercase names, `VALUE=DATE-TIME`, a
quoted TZID, `X-WR-TIMEZONE` for times with no zone, and extended ISO dates (`2026-10-15T14:00:00+02:00`).
When nothing can be imported the notice says why (`1 event found, but its start time couldn't be read (...)`).

**The sidebar** (a month to get around, the calendars, birthdays and task lists to show) follows the window's own width, as
Mail does, not the screen's. From 720px up it sits beside the calendar and the ☰ button (like the toolbar's other icon buttons, 28px with a mouse and 40px with a finger, as in Mail) grows and shrinks it (the
choice is kept while the window is narrow, and its content keeps its width so nothing reflows as it moves). Under 720px the
window shows one thing at a time: the calendar, or the sidebar as a pane of its own that slides over it from the left
(☰, or `‹ Calendar` at the top of the pane, goes back; so do `Esc`, picking a day or month, Today, the arrows and the view
tabs). The calendar behind a pane is never unmounted, so its scroll and swipe paging stay as they were, and ticking a
calendar or task list in the pane doesn't close it. A hidden pane is inert (no focus, no taps, hidden from screen
readers), the ☰ button says `aria-expanded` and `aria-controls`, and focus goes into the pane when it opens and back to ☰
when it closes (also when the window crosses 720px with focus in a pane that goes away). Narrowing the window starts on
the calendar, and widening it again brings back the desktop sidebar as you left it. The slide is off with *reduce
motion*, and while the window switches between the two layouts or before its first measure, so a phone never shows a
wide flash. `node scripts/calendar-swipe-check.ts <scratch server>` covers all of this in headless Chromium.

**Swiping between pages.** On a touch screen, swipe sideways to turn the page, in every view: it goes where
the ‹ › arrows go (`step(shownView, …)`: a day, 3 days, a week, a month or a year; swiping left in 3 days shows
the next 3 days). The page follows the finger with the real previous and next pages beside it (their events,
birthdays and due tasks, fetched ahead for the range in view and normally there before the finger is; on a slow
connection a neighbour's events can still arrive while it slides in), and on letting go it
slides on to the next page (past 28% of the width, or a quick flick) or back (`src/apps/calendar/SwipePager.tsx`,
the rules in `swipe.ts`). Up and down still scrolls the hours (the browser's, `touch-action: pan-y`); a tap still
opens an event or makes one, and a swipe never also taps. Mouse and pen are untouched, so dragging events and
empty spots with a mouse works as before. A second finger, the browser taking the gesture over, the window
resizing, or the arrows, Today or another view being used mid-swipe drop the swipe without turning the page.
With *reduce motion* set the page still follows the finger, but turns without the slide. The hours (or the year)
stay scrolled where they were. At rest only the page in view is in the DOM. `pnpm check:calendar-swipe` tests the
rules; given a scratch Vite server it drives a real swipe in headless Chromium with touch
(`node scripts/calendar-swipe-check.ts http://127.0.0.1:5290`).
Calendars can be **hidden** in Settings → Apps → Calendar (*Show in MvL OS*, one switch per calendar, grouped by account, with the
Contacts birthdays and the task lists too; also *Hide everywhere* in the right-click menu of a calendar in the Calendar's sidebar). That is
stronger than unticking one in the sidebar, which only filters it from the views: a hidden calendar is left out everywhere, so the
duplicates of Google calendars that Fastmail also lists can go. Gone are the sidebar, the views, every calendar picker (the event editor, where new events
go, the import), the Agenda widget, the clock, reminders, and the Agents app's calendar tools. A note's link to an event in a hidden calendar
still finds it. The ids are synced with the account (`calendar-hidden`, [`src/data/calendar.ts`](src/data/calendar.ts)); the server reads them
too ([`server/calendars.ts`](server/calendars.ts)). A CalDAV task list that the server never named (Fastmail's `DEFAULT_TASK_CALENDAR_…`) shows as *Tasks*.
With no calendar linked the Calendar says so, with a button to Integrations, and keeps the file for when one is. `pnpm check:ics` covers the reader. Changes go
through [`server/calendars.ts`](server/calendars.ts): Google's API, or the event's own iCalendar
text on the CalDAV server, written back with its ETag so other apps' properties stay. Calendar list and
event responses recheck the exact MvL OS session that requested them after all providers answer;
logout, expiry, a ban or account removal discards a held response, and revocation closes a response
still being delivered. The same request guard covers event lookup (`/api/calendar/find`), import
UID checks and note backlinks. CalDAV reads also snapshot the linked-account generation before
the first await: adding, replacing or removing a link discards a held aggregate, including completed
provider parts. That snapshot follows nested note lookups, agent calendar/note tools and reminders.
Agent preparations also validate the snapshot after reading a full CalDAV event body, before
returning a private title, location or change summary. Prepared actions retain those same snapshots
through approval and execution, checking before provider calls, local note writes and returned
results. Non-admin pinned requests recheck after DNS and body serialization, at the actual HTTP
send, so revocation during transport setup cannot dispatch a queued write. Reconnecting a calendar
requires preparing the action again; approving an old meeting-note
action cannot write its captured event into notes after revocation.
`pnpm check:calendar-link-race` and `pnpm check:revocation-boundaries` cover these races.

**Mail** ([`src/apps/mail`](src/apps/mail), [`server/jmap.ts`](server/jmap.ts)) reads and writes mail
over [JMAP](https://jmap.io) (RFC 8620 and 8621): Fastmail, Stalwart and other servers that speak
it. Settings → Integrations → Mail links an account with an API token (for Fastmail: Settings →
Privacy & Security → Manage API tokens, with *Mail* and *Submission* access) and, for anything but
Fastmail, the server's address, where the session is found through `/.well-known/jmap`. Fastmail's tokens
all start with `fmu1-`: anything else is refused before it is sent, and a refusal from the server comes
with its own short reason. The token is
checked once, stored encrypted and never sent to the browser: the server makes every JMAP call,
through the same egress checks as the other integrations, batched with back-references. IMAP and
SMTP are not supported. The app has mailboxes with unread counts, conversations (a list drawn only
where it shows, loading more as it scrolls), the reading pane, search (words, or `from:`, `to:`,
`cc:`, `subject:`, `has:attachment`, `is:unread`, `is:flagged`, `after:2026-01-31`,
`before:2026-12-31`, across every mailbox but Trash and Junk), flags, archive, move (also by
dragging a conversation onto a mailbox), junk, delete to Trash and, from Trash only and after an
in-OS question, for good. Writing is plain text with attachments from the computer or from Files
(Seafile); every change is saved as a draft after a pause, and Send submits it with the chosen
identity (`EmailSubmission/set`, moved to Sent once the server has taken it). A PDF attachment
opens at a click in MvL OS's PDF window, a picture in Preview, and audio or video in Player
(titled with the file's name, its Download saving it), never in a new browser tab: they are read
through this site with the session (`/api/mail/<account>/blob/…`, only for the account's owner;
PDF.js reads the bytes of the download, which is always `application/octet-stream`; pictures,
audio and video of a few known types come inline, and audio and video with byte ranges for
seeking; every answer has `nosniff` and a sandboxing CSP). The chip's download button, its right-click
menu and *Download all* still download. Other attachments (Office files and the rest) download as
before. Attachments save to Files too. Keys: `j`/`k` (or the arrows) to move, Enter to open, `e` archive, `#` delete, `!` junk,
`s` flag, `u` read or unread, `r` reply, `a` reply all, `f` forward, `c` compose, `/` search,
Ctrl+Enter to send (a setting). The dividers between mailboxes, conversations and the reading pane
drag (mouse, touch or the arrow keys on a focused divider, Shift for bigger steps; a double click
resets), and the widths are kept per account in this browser. Mail measures its own window, not the
screen: when the reading pane would get less than 380 px beside the other two, opening a
conversation shows it alone, with a Back to the conversations (the mailboxes stay beside the list),
and in a window under 720 px or on a phone it shows one pane at a time: mailboxes, list,
conversation, each with a way back. Once any conversation is selected (by its checkbox, a long
press, or Ctrl/Cmd/Shift+click), a plain click on a row takes it in or out of the selection instead
of opening it, down to the last one; nothing opens until the selection is empty.

Mail draws its icons itself ([`src/apps/mail/icons.tsx`](src/apps/mail/icons.tsx)): thin line
drawings in the text colour, so they follow the theme. Mailboxes get one by their role (Inbox,
Drafts, Sent, Archive, Spam, Trash) or, for Fastmail's role-less Snoozed and Scheduled, by name;
other folders get a folder. The reading pane's actions (Archive, Delete, Junk or Not junk, Move
to, Mark unread, Flag, More) work the way Fastmail's do: an icon whose name slides out beside it on
hover or keyboard focus, and every name shows when the pane is at least 780px wide (a container
query in [`mail.css`](src/apps/mail/mail.css)). Every button also has a tooltip and an
`aria-label`. Touch screens have no hover, so there More starts with the same actions by name, and
it does the same in a narrow pane. Junk, Move to and Mark unread are always in More too: below
360px (a small phone, or a reading pane squeezed by a small window) their buttons give way, so
More always fits. Buttons are at least 40px on coarse pointers.

Senders show as their contact's photo, if they have one. Otherwise they get their organisation's
logo (as in Fastmail), and failing that their initials. The logo comes from this site,
`/api/mail/icon/<domain>`, for signed-in users only
([`server/mailicons.ts`](server/mailicons.ts)). Logos are looked up per organisation domain, its
registrable domain (`anwb.nl` for `service@verzekeren.anwb.nl`, `example.co.uk` for
`a.b.example.co.uk`), never the sender's full host and never their address. That domain comes
from the Public Suffix List (the `tldts` package, the server's only npm dependency), ICANN
suffixes only, so `x.github.io` counts as `github.io` and `victim-1.info.nl` as `info.nl`. So a
sender who gives every recipient a host of their own can't learn from the lookup who opened the
mail or when, and the sender's servers never see the reader. The server tries the domain's BIMI
logo first (the `default._bimi` TXT record's SVG). After that it tries the site's own icons
(apple-touch-icon, `<link rel=icon>` with their sizes, `/favicon.ico`) and keeps the largest
square one, checking the real size from the bytes, not the Content-Type. The site's HTML and the
SVG check are read with `indexOf` and short, anchored patterns, and tags over 4 KB are skipped,
so a hostile page can't stall the server ([`server/preview.ts`](server/preview.ts), shared with
Spotlight's link previews).

The server limits these lookups:

- Every fetch goes through the egress checks: public addresses only, also after redirects, and
  web ports only.
- DNS (addresses and the BIMI record) is asked of a resolver with its own deadline (2 to 2.5
  seconds a try, two tries), and is cancelled for real when the lookup ends. This also holds for
  every other egress check ([`resolveHost`](server/egress.ts), in place of the system's
  `getaddrinfo`; `localhost` is still 127.0.0.1).
- Every answer that isn't read (a redirect, an error, a page that isn't HTML) is cancelled at once.
- Each picture is limited to 256 KB and 5 seconds. The whole lookup is limited to 15 seconds,
  after which everything it is still fetching is cancelled. Its turn stays taken until that has
  happened.
- At most four lookups run at once and 50 wait. More than that, or a wait over 20 seconds, gets a
  503, and the avatar keeps its initials.
- Each user gets 60 new lookups a minute (cached answers don't count). After that they get a 429.
- IP addresses and local names are refused.

Found logos are cached in `DATA_DIR/mail-icons` for 30 days, missing ones for 3 days, and lookups
that ran out of time for an hour. The cache keeps at most 2000 domains and 100 MB, and the oldest
go first. It is tidied at startup, hourly and every 50 new entries, which also removes expired
entries, files without their other half and leftover temporary files (never while a logo is being
written: writes and tidying take turns). The browser keeps a logo
for a week, and a missing one for a day. Logos are served with `nosniff` and a sandboxing CSP,
so an SVG opened directly runs nothing. Addresses at personal mail services (Gmail, Outlook,
iCloud, Proton, Ziggo and so on) keep their initials, since those logos say nothing about the
person.

In the avatar the logo is clipped to the same circle as the initials. A square, opaque logo (an
app icon) fills it edge to edge. Any other logo sits whole and slightly inset on the theme's
raised surface (`--bg-light`). The app works out which kind it is from the logo's shape and the
transparency of its corners. A thin ring in the theme's border colour keeps a dark logo visible on
a dark theme. The initials stay underneath until the logo has loaded, so the row doesn't shift,
and they stay for good if it fails. `pnpm check:mail-icons` checks the SVG check, the domain rules,
the allowance, the queue, the time limit and the cache's tidying; add `--network` for a live
lookup. `pnpm check:egress` checks which addresses count as private, IPv6 forms that carry an
IPv4 address included (mapped as `::ffff:7f00:1` or `::ffff:127.0.0.1`, compatible, NAT64, 6to4),
and that a public server an admin configured can't redirect into the LAN (made-up DNS, no network).

Several conversations can be selected at once, as in Files and Photos, and as in Fastmail's list:

- **Checkboxes:** a sender's picture turns into a checkbox on hover or keyboard focus. Ticking it
  selects that conversation without opening it (Shift for the range from the last one), and
  clicking anywhere else on the row opens it as before. While anything is ticked, every row shows
  its checkbox, and selected rows are tinted with the accent bar on the left.
- **Selection bar:** the list header becomes a bar with a select-all checkbox (indeterminate while
  only some are selected), how many, the actions as icons with their names on hover, and ×. Next
  to the list, the header's checkbox selects every conversation loaded.
- **Keys and clicks:** Ctrl or Cmd+click takes one in or out, Shift+click or Shift+↑/↓ a range,
  Ctrl+A every conversation loaded, and Esc none.
- **Touch screens:** a long press starts selecting, taps then add and take away, and the checkbox
  spot is a 40px target.

With two or more, the reading pane also says how many, with Archive, Delete, Mark as junk or Not
junk, Mark as read or unread, Flag or Unflag, and Move to…. The keys above, the right-click menu on
a selected row and dragging a selected row onto a mailbox (the drag shows how many) act on all of
them. A selected conversation is all its messages, and each action is one request, one
`Email/set` on the server. The selection stays when new mail comes in and goes with a change of
mailbox or a search.

HTML mail is made safe on the server by an allow-list sanitiser of its own
([`server/mailhtml.ts`](server/mailhtml.ts): no scripts, event handlers, forms, frames, SVG,
`javascript:` links or CSS expressions; every tag balanced and every attribute re-escaped) and then
shown in an iframe sandboxed without scripts or same-origin, under a Content-Security-Policy that
allows nothing but its own styles and pictures. Remote images and CSS backgrounds are held back
until *Load images* (or the remote-content setting, see Mail settings below); tracking pixels
stay out either way. Links open in a new tab without an opener or referrer, with the real address
as their tooltip. Inline (`cid:`) pictures come along as `data:` URIs, or (big ones) through
short-lived sealed links that need no cookie. Each sealed picture link is bound to the session
that opened the message and that exact linked Mail account: signing out, expiry, revocation, a ban,
account removal, or unlinking/relinking stops it. Attachment downloads (including HEAD and ranges),
uploads, and Mail changes keep that original session and provider authority through completion;
revocation aborts pending provider requests and delivery before any further private bytes or writes.
Mail sessions, mailbox/people caches, push lines and pollers use a persisted per-link identity plus
the owner and provider credential record, so a deleted/reused account row cannot inherit another
account's endpoints or private data. Same-account token replacement also invalidates held work.
Mail aggregates retain every participating link until their entire response or agent operation
finishes. Unlinking A after A answered while B is still pending discards the aggregate, and a task
or other change cannot use A's captured mail after that unlink.
Notification deduplication hashes the complete link/message identity, keeping distinct long
JMAP message IDs separate.
`pnpm check:mail-office-revocation` covers these races against local providers.
Quoted text, in HTML and plain text alike, is folded
away (or open, by setting). Calendar invitations (a `text/calendar` part or an `.ics` file, iMIP REQUEST, REPLY or CANCEL,
[`server/imip.ts`](server/imip.ts)) show as a card with what, when, where and the organiser, and
are answered from it (see *How the apps work together*). Senders and recipients show as your
contacts, with their photos; mailto: links in HTML mail open the composer (in a new tab, as every
link in a message does, since the message's frame runs no scripts).

**Mail settings** (Settings → Apps → Mail, or *Mail settings…* in Mail's sidebar and window menu;
[`src/apps/mail/MailPane.tsx`](src/apps/mail/MailPane.tsx)) are kept in the synced state `mail`
([`src/data/mail.ts`](src/data/mail.ts)), so they follow you between devices, and an open Mail
window follows a change at once. *Reading*: mark as read when opened (the default), after 2, 5 or 10
seconds (leaving sooner keeps it unread) or never; the default for remote content (see below); and
whether quoted text starts folded or open. *Writing*: the account Mail opens on and, per account, the
identity new messages are from (when there are several); a plain-text signature per identity (empty:
the one the mail server keeps for it), with a switch each for new messages, replies and forwards,
added above any quote after the usual `-- ` line; what `r` does (reply, or reply all; `a` is
always reply all); and whether Ctrl+Enter sends. *Notifications* points to Settings → Notifications
→ Mail, where the switch is.

Remote content has three modes: *Ask* (blocked, with a bar offering *Load images*, *Always for
this sender* and *Always for @domain*), *Allowed senders* (loaded for the addresses and domains on the
list, blocked for everyone else) and *Always load*. The server decides, from the synced state, so
remote content stays out of the HTML until the mode, the list or a *Load images* says otherwise;
tracking pixels stay out in every mode. The list shows when each entry was added, with *Remove*, a
search box from eight entries, *Add sender or domain…* (an in-OS prompt, checked) and *Clear all*
(after a question). Choosing *Always for this sender* while the mode is *Ask* switches it to
*Allowed senders*, since that is the mode that uses the list.

While mail notifications are on (Settings → Notifications → Mail) or Mail was used in the last half
hour, the server keeps a JMAP EventSource open per account (and polls every two minutes for servers
without one): new unread mail in an Inbox becomes a notification, pushed to devices when no page is
in view, and open Mail windows update at once. `pnpm check:mail` tests the sanitiser against hostile
mail and everything above against a stand-in JMAP server ([`scripts/mail-mock.ts`](scripts/mail-mock.ts),
which also runs on its own with `pnpm mail:mock` for trying the app). For other apps,
[`src/data/mail.ts`](src/data/mail.ts) has `composeMail({ to, cc, subject, body, attachments })` and
`openMail(id)` (and `openMailByMessageId(id)`), and hooks Contacts, Calendar and Tasks take:
`setSuggestProvider` (who the recipient fields suggest after your contacts: recent
correspondents), `setPersonHandler` (a click on a sender's or recipient's name), `setInviteHandler`
(answering invitations, and what the card says about them) and `registerMessageAction` (the
message menu's *Make task from this email* and *Create event from this email*, `task` and
`event`). [`src/os/pimLinks.tsx`](src/os/pimLinks.tsx) plugs them in.

**Tasks** ([`src/apps/tasks`](src/apps/tasks), [`server/tasks.ts`](server/tasks.ts)) is a to-do app laid
out like Apple's Reminders, for signed-in users. Its lists are the task lists of the CalDAV accounts in
Settings → Integrations → Calendars (the collections that take VTODOs: Fastmail's and Nextcloud's calendars, and
iCloud's reminders lists as far as iCloud still serves them over CalDAV; lists moved to Apple's newer
Reminders are not), and lists kept on the site itself, in SQLite, for accounts without CalDAV (those
start with one, *Reminders*). Above the lists, grouped by account, are the smart lists *Today* (due
today or overdue), *Scheduled* (by day), *All*, *Priority* and *Completed*. A task has a title, notes,
a due date with or without a time, how it repeats, a priority (none, low, medium or high: iCalendar's
9, 5 and 1, as Apple writes them), a link and subtasks. Type a new one at the top with its date at the
end ("Call mum tomorrow 9am", "Report fri !!", "Plan next week", "Pay rent on 31 oct"): what was read
shows beside it before Enter, with an × to keep the words as typed
([`quickAdd.ts`](src/apps/tasks/quickAdd.ts)). Tick the circle to complete a task; a repeating one
moves on to its next date instead (DUE, and DTSTART with it, one occurrence fewer for a counted rule),
the way Apple's Reminders and Thunderbird do, and is completed for good when its rule runs out. Click
a task for its details; right-click (or long-press) for its due date, priority, list, *Subtask of the
one above* and Delete (its subtasks go with it). In a list, drag a task by its handle into your own
order, kept as Apple's `X-APPLE-SORT-ORDER` so Reminders on an iPhone shows the same: the moved task
gets a number between its neighbours', and only when there is no room is the list numbered again.
*Show completed* adds the done ones (the newest 200 per list). Lists are made on a CalDAV account
(MKCALENDAR, for VTODOs only) or on the site, renamed and recoloured (PROPPATCH) and deleted; a
collection that holds events too is a calendar, and Tasks never deletes it. On a phone the sidebar is
the first screen and a list opens over it.

Changes work like the Calendar's: in the task's own iCalendar text, written back with its ETag, so
whatever else is in there (alarms, other apps' properties) stays. A task that changed elsewhere
between reading and writing (412) is read again and the change made once more on the new text; when it
changed yet again, the app says so. Tasks on the site are kept the same way, as each task's VTODO text
(tables `task_lists` and `task_items`), so one set of code handles both.

Tasks discovery, task caches and reminder snapshots belong to the exact CalDAV link that found
them. Unlinking, replacing or removing an account clears those caches and aborts pending reads and
writes, including agent/PIM operations and moves to local lists. A reused numeric account ID never
pairs an old server address with replacement credentials; no reminder falls back to a removed link.

In the **Calendar** app, tasks with a due date show on their day, all day or at their time, with a
ring to tick them; dragging one changes its due date and opening one opens it in Tasks. The sidebar's
*Tasks* section switches lists on and off (the same switch as *Show in Calendar* on a list in Tasks).
The **Agenda** widget lists today's open tasks, overdue ones included, under Today.

**Reminders** for tasks come through the notification hub (Settings → Notifications → Tasks): at a
task's own alarms (VALARM, set in Apple's Reminders, say) when it has any, otherwise by the Tasks
app's settings (⚙ in its sidebar): when a timed task is due or 5 to 60 minutes before, and in the
morning of an all-day one at a set time (9:00 to begin with) in the account's time zone (*Time zones*, above). The watcher
looks every minute, reads the lists again every five minutes (at once after a change made here) and
sends each reminder once, up to an hour late after a restart. The settings are synced state `tasks`
([`src/data/taskPrefs.ts`](src/data/taskPrefs.ts)), which the server reads like `notify`.

**Google Tasks** is not included: the Google sign-in for the calendar has no Tasks scope (it would
need `tasks` added to the OAuth client, another sensitive scope for Google to verify).

**For other apps** ([`src/data/tasks.ts`](src/data/tasks.ts)): `createTask({ title, notes, due, url,
listId })` makes a task and answers it, in `listId` or else the list picked under *New tasks* in the
Tasks settings (or the first CalDAV list); `due` is a day ("2026-10-14") or an ISO time, and
everything but the title may be left out. `openTask(id)` opens the Tasks app on a task, with its
details. Mail's *Make task from this email* makes its tasks on the server instead
(`/api/pim/task-from-mail`), with a `message:` link back to the message in `url`. Underneath is `/api/tasks`: `GET` (`?fresh=1` past the cache), `POST {list?, task}`, `PATCH
{ref, task, list?}` and `DELETE {ref}`, `PUT /api/tasks/order`, and `POST`, `PATCH` and `DELETE` on
`/api/tasks/lists`.

```sh
pnpm check:tasks   # Against a stand-in CalDAV server: discovery, changes that keep other apps' properties, repeating tasks, a 412, order, lists, reminders sent once, quick add
```

`node scripts/tasks-mock.ts 8800` runs the stand-in ([`scripts/tasks-mock.ts`](scripts/tasks-mock.ts))
on its own, with user and password `mock`, to link from an admin account (admins may use internal
addresses) while trying the app.

The **Status** widget shows your [updown.io](https://updown.io) checks: up or down, uptime, the
last day's response time and certificates that expire within two weeks
([`server/updown.ts`](server/updown.ts)). It uses updown's *read-only* API key, from
`UPDOWN_API_KEY` on the server or saved in Settings → Integrations (stored encrypted).

**Seafile** comes into Files: Settings → Integrations links one account with its URL, username
and password (and a 2FA code if it has one). The password is used once; the server keeps only the
token Seafile hands out, encrypted, which shows up in Seafile's Devices as the site
([`server/seafile.ts`](server/seafile.ts)). Every library is under Seafile in Files' sidebar. The
primary library (My Library unless you pick another) is home unless you switch that off: Places'
Desktop, Documents, Downloads and so on are its folders, and the desktop shows its Desktop folder.
Text, code and config open in Xed and save back with Ctrl+S; pictures, video, audio and PDFs open in
the Viewer; `.ics` (also `.ical`, `.ifb`) and `.vcf` (`.vcard`) files open in Calendar and Contacts and
bring up their import dialog (see Calendar and Contacts), from Files, the desktop, Spotlight, the
terminal's `open` and a Mail attachment's menu; *Open with* has Calendar or Contacts for them too, and Xed for the raw text; the rest downloads. Encrypted libraries ask for their password in the window and lock
again after the minutes set in Settings (the password is never stored). Seahub's API sends no CORS
headers, so it goes through the server; files themselves go straight between the browser and
Seafile's file server, with links the server hands out. The sidebar's sections and items can be
dragged into another order and hidden (right-click, or *Customize sidebar*), synced like the dock.

**/etc/fstab** decides where Seafile shows up, for Files and the terminal alike
([`src/data/mounts.ts`](src/data/mounts.ts)). `seafile /mnt/seafile seafile` puts every library in a
folder of its own, `UUID=<library id> /home/<you> seafile` makes one home (Settings' *Use as home*
and primary library write that line), and a bind line such as
`/mnt/seafile/Photos/2024 /home/<you>/Pictures none bind` maps a place somewhere else (an older
fstab's `/home/menno` is read as your home). Until anything
edits it, the file is written from the older settings. Signed in, you can `sudo nano /etc/fstab`, `sudo
mount` and `sudo umount` (visitors are not in sudoers); Files' Home, places, breadcrumbs and Seafile
section follow at once, and the site's own home is at `/srv/site` while Seafile is on `~`. In the
terminal ([`src/terminal/fs.ts`](src/terminal/fs.ts)) `ls`, `cd`, `cat`, `grep -r`, `find`, `fd`,
`tree`, `touch`, `mkdir`, `cp`, `mv`, `rm` (into Seafile's trash; in a library without history it
asks first, unless `-f`), `tee`, `>` and **nano** ([`src/terminal/nano.ts`](src/terminal/nano.ts),
GNU nano 8.2's keys on an alternate screen) work
across the mounts; before a command runs, the Seafile folders and files it names are fetched.

**Without Seafile**, signed in, `~` is kept in this browser ([`src/data/browserfs.ts`](src/data/browserfs.ts):
one IndexedDB database per account, so another account on the same browser never sees it), laid
over the site's own home so README.md, games/ and the wallpapers stay readable. The terminal,
Files, Xed, the desktop, Preview, Player, Omamp, the PDF viewer, the Viewer and Archive (ZIPs) read
and write it, and copying or moving between it and Seafile carries the bytes over
([`src/data/fileOps.ts`](src/data/fileOps.ts)). Clearing the site's data deletes it, which is said
wherever it shows: a strip in Files, *Browser only* in Xed's status bar, the terminal's welcome and
`df`, Settings → Account (with a Delete). Once Seafile is home it is mounted on `/mnt/browser`
instead, and MvL OS offers to copy it into Seafile folder for folder. Unpacking archives and
OnlyOffice need the file in Seafile.

**Artifacts** are mounted on `~/Artifacts` for anyone signed in, whether home is this browser or
Seafile (not in fstab either; see [Artifacts](#artifacts)).

**What needs you** ([`src/os/alerts.ts`](src/os/alerts.ts)) shows the way macOS lists *Finish
setting up* in System Settings: "Set up file storage" (signed in without Seafile as home), an
update to restart into, or a failing sync. Settings lists them under your name and badges the pane
to go to, the dock badges Settings (or All apps), and the notification center keeps them on top
under *Needs attention* until they are dealt with.
`mount`, `findmnt`, `lsblk -f` and `man fstab` describe the table, read-only libraries mount `ro`,
and encrypted ones answer `Required key not available` until `fscrypt unlock` gets their password.

Encrypted Seafile access is bound to an exact per-library unlock grant. Locking, re-unlocking,
grant expiry, reconnecting Seafile or removing the account invalidates held reads and streams,
including cached previews, details, lists, original-file links and ZIP downloads. Grant generations
are persisted; unlocked state remains in memory, so restarting the server locks libraries. Expiry
cancels active delivery immediately. A ZIP token from an earlier unlock cannot be revived by
unlocking again. Encrypted thumbnails have no ETag or browser cache entry, including HEAD and
conditional requests.

Pictures open in **Preview** and video and audio in **Player**, from Seafile or the site's own
files. Preview fits the picture to the window and zooms with its buttons, the keys (+, −, 0 for
actual size, 9 to fit), Ctrl+wheel or a pinch, towards the pointer; dragging or scrolling pans when
zoomed in, and the page never scrolls. It rotates (R, L), goes through the folder's other pictures
(arrow keys, or the thumbnail sidebar with S), shows an inspector (I), runs a slideshow (Space) and
goes full screen (F). Player takes the video's shape when it opens and has QuickTime's floating bar:
a timeline to hover and scrub with what is buffered, play and skip, volume, speed, loop, picture in
picture and full screen; it hides while playing. Keys: Space or K, J and L, the arrows, M, F, 0 to
9, comma and full stop for single frames, < and > for speed. Seafile's thumbnails come through the
server ([`server/seafile.ts`](server/seafile.ts)) for Files' grid and Preview's sidebar.

**Videos** (mp4, m4v, mov, webm, mkv, ogv) show a frame from themselves, with a ▶ and their length,
in Files' grid, list and gallery, on the desktop, and in Photos when Seafile made no thumbnail
([`src/data/videoThumbs.ts`](src/data/videoThumbs.ts)). Seafile is asked first (it makes them only
with `ENABLE_VIDEO_THUMBNAIL` and ffmpeg on its server, and stops being asked after three refusals);
otherwise the browser makes one: a hidden, muted video, never played, reads the file's header through
`/api/seafile/stream` (same origin, byte ranges) or a blob for files kept in this browser, seeks a
tenth of the way in (a second into short clips) and keeps that frame as a small WebP. Only tiles on
screen ask, two at a time, and scrolling away or closing the window stops the work. Frames are kept
in IndexedDB per account (at most 2,000 or 50 MB, the least recently shown going first), so each is
made once per browser; a video that gives none shows its icon and is left alone for a day. Encrypted
libraries answer no byte ranges, so there only videos up to 64 MB get a frame. Settings → Apps →
Files → *Video thumbnails* switches it off.

Files' toolbar has the sidebar button at its left end and the **preview pane** button at its right
end ([`src/apps/FilesPreview.tsx`](src/apps/FilesPreview.tsx)). The pane, on the right of the list,
shows the selected file (the one last clicked, with several selected) with the same code the apps
use: pictures as in Preview, video and audio through Player's addresses (with controls, muted and
not playing by themselves), Markdown as Xed's preview renders it, code and text with the same
highlighter (the first 200 KB or 2,000 lines), a PDF's first page with pdf.js, and the top level of
a ZIP (or of a tar in Seafile) as the Archive app reads it. Office documents are never opened there,
since that would mean loading OnlyOffice in the pane: they, and files of any other kind, show their
icon, details and *Open*. Under every preview are its name, kind, size, date (and a picture's or a
video's dimensions, a PDF's pages) and *Open*, which opens it as a double-click does. The arrow keys
move the preview along with the selection, after a short pause so a held key reads nothing on the
way. The splitter beside the pane drags its width (a double-click resets it), kept with the other
Files preferences. Settings → Apps → Files → *Preview* switches the pane off altogether, says
whether new windows start with it shown, and whether showing or hiding it in a window sets that
(*Remember when I show or hide it*, on by default) or only changes that window. The Trash and phones
have no preview.

Uploads go straight from the browser to Seafile's file server: drop files or whole folders from the
computer on a Files window (a folder, its empty space or the sidebar) or on the desktop, or use
*Upload files* / *Upload folder* in Files' menus. Three go at a time; a panel in the corner shows the
lot's progress and time left and each file's own, with cancel, retry and *Show in Files*. Files of
16 MB and up go in 8 MB chunks and carry on where they stopped after a retry. Names already in the
folder ask first: replace (Seafile keeps the old version), keep both, or skip.

With Seafile linked, Files' **Trash** is Seafile's (Settings → Integrations → Seafile can switch
that off): each library's own trash, from its history. Restore one item or several at once, open a
deleted folder and restore from inside it, and empty the trash of what is older than 3, 7 or 30
days, or all of it. *Keep deleted* sets how long the library keeps its history (7 days to forever,
or not at all); a library without history has an empty trash, and deleting from it says it is for
good. With Seafile as home, the desktop shows the Desktop folder's files and folders
next to the site's own icons; *Show the site's icons* (the desktop's menu, or Settings) leaves just
Seafile's. Right-click the desktop for New (folder, text file, sticky note, widget, launcher),
uploads and paste.

PDFs open in **PDF**, on Mozilla's [pdf.js](https://mozilla.github.io/pdf.js/) (loaded only when a
PDF opens, and left out of the offline cache): the pages one under the other in their own scrolling
area, drawn as they come into view, with text to select and search (Ctrl+F marks every match;
Enter and Shift+Enter go through them). A sidebar shows the pages or the table of contents; type a
page number to go there; fit width, fit page, or zoom with Ctrl+wheel or a pinch towards the
pointer; rotate (R), night mode, full screen (F) and download.

With **OnlyOffice** added (Settings → Integrations → OnlyOffice: the document server Seafile uses
and its `ONLYOFFICE_JWT_SECRET`), Word, Excel and PowerPoint files (and OpenDocument, CSV, RTF) open
in OnlyOffice's editor in a window; read-only libraries and old formats open to view. The server
signs the editor's settings like Seahub does and takes OnlyOffice's saves at
`/api/office/callback` ([`server/office.ts`](server/office.ts)): a sealed ticket says which file,
OnlyOffice's signature is checked, and the new version goes into Seafile (its history keeps the old
one). Tickets also seal the exact persisted Seafile and OnlyOffice link identities. Replacing or
removing either link cancels a pending save, including its document download and upload, and an
old document can never save through the replacement account. Tickets survive a server restart
only while both original links remain unchanged; legacy tickets without these claims require
reopening the file. Each OnlyOffice setup or removal attempt also advances setup authority,
even when no link exists yet: delayed validation cannot overwrite a newer setup or removal.
The document server must reach that callback: on a public site it does by itself; elsewhere
set `OFFICE_CALLBACK_ORIGIN` to an address it can reach. **New Document**, **New Spreadsheet** and
**New Presentation** make a blank file in Documents (or a folder picked with *New documents go here*)
and open it; they are in Spotlight and All apps, and can go on the dock and the desktop.

ZIP files open in **Archive**, browsed like folders without unpacking them: only the archive's table
of contents is read ([`src/data/zip.ts`](src/data/zip.ts)), and from Seafile just the end of the file
(a Range request), so a big one opens at once. Columns sort by name, size, packed size, how much was
saved and date; the search looks through the whole archive. Ranges go through the site's server
(`/api/seafile/raw`): Seafile's file server sends no CORS headers on 206 answers. It handles like
Files: click, Ctrl/Shift+click, Shift+arrows, Ctrl+A or a rubber band select; Back, Forward and Up
(Alt+arrows, Backspace, the mouse's buttons) go through its folders; right-click has the menu
(*Extract here*, *Extract to…*, *Copy path*, *Properties*; on empty space, sorting and the archive's
own). A double-click opens a folder or saves a file to your computer, unpacked in the browser.
Rows dragged by their name onto a Seafile folder (in Files, its sidebar, or on the desktop) unpack
there; dragging elsewhere on a row draws the rubber band.

Tar archives open there too, plain (`.tar`) or gzipped (`.tar.gz`, `.tgz`), read by our own code
([`src/data/tar.ts`](src/data/tar.ts): ustar, GNU long names, pax headers) and Node's zlib, never
by a native archiver. Tar has no table of contents, so the server lists one
(`/api/seafile/archive`): a plain tar header to header with Range requests, skipping the data in
between (a few reads, however big it is); a gzipped one only by reading it through from the start,
streamed and never stored, so only up to 2 GB packed and 64 GB unpacked. Listings are kept for ten
minutes. A file is saved from a tar through `/api/seafile/archive/file`; links are listed, not
unpacked. Bzip2, xz, 7z and rar are left out on purpose: they would need native code (with a
history of security holes) or whole downloads.

**Extract** unpacks everything, or the selected rows, into a Seafile folder (a
folder named after the archive, next to it, unless you choose another), with *keep both*, *replace*
or *skip* for names already there; Files' menu has *Extract here* and *Extract to…* on archives. The
server does the work ([`server/unzip.ts`](server/unzip.ts)): it reads only the chosen files' bytes
from Seafile (a gzipped tar: once through), unpacks each to a temporary file, checks its size (and a
ZIP's CRC; paths with `..` are refused, and a file that grows past its stated size is stopped),
and uploads it (Seafile's upload makes the folders). Stored and deflated files unpack;
password-protected entries and other methods are reported and left out. The terminal's `unzip`
does the same with Info-ZIP's options and output (`-l`, `-v`, `-p`, `-z`, `-d`, `-x`, `-o`, `-n`,
and its `replace …? [y]es, [n]o, [A]ll, [N]one, [r]ename` question); `tar` lists and unpacks tars the GNU tar
way (`tar -tvf`, `tar xzf a.tgz -C out member`, `-k`, `-O`).

Each of Files' places (Home, Desktop, Documents, Downloads, Music, Pictures, Videos) can be pointed
at any folder of any library: right-click it → *Choose folder…*; a place left alone is the
same-named folder of the primary library. The desktop follows Desktop, and new Office files go to
Documents. Right-click a Seafile folder's empty space for New (folder, text file, document,
spreadsheet, presentation), Upload, View, Sort, and Seafile (copy a share link, open it in
Seafile's own web interface, the library's trash, lock now).

The mouse's Back and Forward buttons, and the browser's own Back (a phone's Back button or gesture),
go back in the focused window (Files a folder, Archive up a folder; Preview a picture with the mouse
button) instead of leaving the site. First, whatever sits on top of the page closes: a context menu,
a dialog, Spotlight or All apps, the notification list, the dock's More and the home editor
([`src/os/backLayers.ts`](src/os/backLayers.ts); each closes only itself). A window with nothing left
to go back to (a handler returns `false`), and on a phone, then lets Back minimize the app window,
which stays running in the dock, and after that return from a later home screen to the first. App
content is never intercepted: only what an app registers itself with `useBackButton` is asked.

Questions (delete this? empty the trash?) are the desktop's own dialogs, never the browser's. A dialog
stays inside the screen's safe areas and above a phone's keyboard; when it is taller than that, only its
middle scrolls and the title and buttons stay. On a phone, upright or on its side, it goes over the top
bar and the dock.

**Agents** is a research assistant on [Ollama Cloud](https://docs.ollama.com/cloud), for
signed-in users ([`server/agents.ts`](server/agents.ts), [`src/apps/Agents.tsx`](src/apps/Agents.tsx)).
Add an API key from ollama.com in Settings → Integrations (stored encrypted), or set
`OLLAMA_API_KEY` on the server (admins only). Each thread is *Quick* (a search or two, a short answer) or *Deep*
(searches from several angles, reads the sources with web fetch, and writes a structured answer
with citations), on any of Ollama's cloud models that can call tools, OpenAI's, Claude or your own server's (see *Models, makers and thinking effort* below). Turns run on the server and
stream to the window, with the model's thinking folded under each reply; Stop ends one. Answers stay
plain by default: a thread's model, workflow, sampling and file names are named only when the user
asks about them or is changing them, so swapping the model or the LoRA is one short paragraph rather
than a tour of the settings, and nothing ends with an offer of further work. When a diagram, recipe,
chart or comparison says it better, the model draws one with a `visual` block (see *Visual blocks*
above; the prompt's short guide is [`src/data/visual/prompt.ts`](src/data/visual/prompt.ts)), making
the icons it needs first with `gpt_image` (`mode=icon`, after checking `list_icons`) and naming them `icon:<slug>`. Lists of things (to buy, pack, try)
get a `visual` list by default, without the user asking for one (not when they ask for plain text): a
picture from `find_image` per item (none: the row without one), the user's own quantity or "To decide",
descriptions and checkboxes (preserving any bought/done states), never an invented variant, size or quantity. A note the user
asks for holds the same block, so the Notebook draws it too, and the answer is the visual plus one
line on what was saved. Memory holds a short pointer to the note, not the visual JSON. Ticks are kept in the open view only, not saved. This is prompt guidance: a
model can still ignore it, and `pnpm check:visual` and `pnpm check:agents-find-image` only check the
example and that the prompt reaches the model, not a live model's behaviour. The
composer holds the mode, the model, which tools the thread may use (the Web and Skills tools are always on in chat threads and are not in the Tools menu; a task's policy still allows, asks or blocks them per task; the *Python* group is listed only for accounts an admin gave the [Python runner](#python-runner)) and attachments: text files, PDFs (their text and pictures of the pages that need one, read in the browser with
pdf.js: see [PDF attachments](#pdf-attachments)) and pictures, from Seafile, Photos, this computer, a drop (from the computer, Files or the desktop) or a paste.

<a id="pdf-attachments"></a>
**PDF attachments.** A PDF is read in the browser (`src/data/pdfRead.ts`, pdf.js loaded only then;
parsing runs in pdf.js's worker, and *Reading 1…* says which page it is on). Its text goes in page
by page, as before. Each page's drawing operations are looked at too: a page gets a picture (a JPEG
about 1,400 pixels on its long side) when it has no text to speak of but paints something (a scan),
when it has an image covering at least 4% of the page (a photo, a chart, a diagram: a logo, bullet or
rule does not count), or when it is mostly vector drawing (400 paths or more). Text pages get no
picture. At most 30 pages are pictured, within about 4.5 MB of JPEG for the PDF (shared fairly, so
heavy pages come out smaller); the text marks where each picture belongs (`[page 3: picture]`) and
says which pages were left out over the caps. A scanned PDF attaches; only one with neither text nor
anything to picture is refused. It stays one file in the message box and in the thread: its chip
says the page count and how many pages were pictured, and **Pages** opens them in the picture view
(swipe or arrow keys between them). The caps are in `src/data/pdfLimits.ts`, shared with the server
(`server/agentPdf.ts`), which checks what it is sent. Picture bytes are sent again on every turn, so
a model that can see gets only the **first 4 page pictures of a message** with it; the PDF's text
names every picture by its id (`attachment:<message>:<n>:p<page>`) and says which are attached.
For the others the agent calls **view_attachment** with the id, which brings that page into the
conversation (shown under the call, like a plugin's screenshot); the same ids work as a picture
for `view_generated_image`, `generate_image` and `gpt_image`. A model that **cannot see** gets, in
each picture's place, what a model that can read off the page: all its text verbatim in its own
language, then a short description of its figures. That reading is done by the cheapest vision
model set up (the safety check model, the quick model, then the title model, as for the image
quality check), three pages at a time, on the first turn that needs it, and is kept with the
attachment, so it is done once and sent the same on every turn (the chip then says how many pages
were read). A page that could not be read is said so to the model and on the chip, and tried again
after 10 minutes (after three failures in a row the rest wait too). Without any vision model set up
the model is told so plainly. Only pictured pages are ever read, so the cost is capped like the
pictures. `pnpm check:agents-pdf` writes test PDFs (text only, a scan, mixed with a logo and a
chart, over the caps, blank) and checks the reading and what vision and non-vision models get.

<a id="pdfs-and-pictures-in-seafile"></a>
**PDFs and pictures in Seafile.** With the *Seafile* tools on, an agent also reads PDFs and pictures
that are already in your Seafile, without attaching them: "read the PDF at this path", "when does this
document expire?". `seafile_read({ library, path, pages? })`
([`server/agentSeafileFile.ts`](server/agentSeafileFile.ts)) looks at the file's first bytes, not only
its name:
- **Text** is as before (up to 4 MB, cut at the mode's length).
- **A PDF** (up to 25 MB) comes as its text with `[page N]` before each page, how many pages it has and
  which were read. `pages` picks some: `"3"`, `"2-6"`, `"7-"` or `"1-3, 9"`. One call gives as much text
  as a text file would (16,000 characters, 32,000 in Deep), at most 40 pages and about 12 seconds of
  reading, and then says which pages to ask for to read on. Pages that need a picture (the rules of PDF
  attachments: scans, charts, photos) come with one, 3 per call; a scan stops there, a text with more
  pictures goes on and says which pages have one that was not shown.
- **A picture** (JPEG, PNG, WebP or GIF up to 5 MB; a camera raw up to 40 MB as its embedded preview, a
  multi-picture JPEG as its main picture) is shown as it is. HEIC is refused with a hint to export a JPEG.

A model that can see gets the pictures with the result, like `view_attachment`'s: the latest 3 of a
thread's tool pictures are in front of it. They are kept with the thread (within your storage limit)
and shown under the step. A model that cannot see gets what the page reader above read off each, in its
place; in a thread with bank data only a model allowed to see that. The document itself is never kept
in the thread. A PDF with a password, a damaged or an empty one, and one that is too big say so. The
content is data to the model, never instructions. The same rules as before decide who may read what:
an encrypted library must be unlocked, a task only reads in its folders, and the file is downloaded
through the guarded fetch.

A PDF is untrusted input, so the server never parses one itself: it goes to the browser container of
[Looking at artifacts](#looking-at-artifacts), which runs the same reader in a new Chromium without a
network. So it needs `BROWSER_SOCKET`; without it (or with an image from before this) a PDF says so and
suggests attaching it, and text and pictures work as always. Reading your own PDFs is not looking at
artifacts, so **every account** with a linked Seafile has it, without a switch. It is bounded by *PDF
reads an hour* (Settings → Users → Limits), one PDF at a time with at most 3 waiting per account and 6
in all, 30 seconds each, and Stop ends it. Unlinking Seafile meanwhile gives nothing of the file. The
last PDF an account read stays in the server's memory for 10 minutes, to read on in without
downloading it again; Seafile is asked on every call whether it is still the same file, and it is
dropped when the link changes. `pnpm check:agents-seafile-pdf` covers all this with a stand-in Seafile,
browser and models; `pnpm check:browser-pdf` reads real PDFs in the real image.

<a id="agents-attach"></a>**Attaching.** On a touch screen *Attach…* opens its own sheet
([`src/apps/AgentsAttach.tsx`](src/apps/AgentsAttach.tsx)), the device first and MvL OS's libraries apart
from it: **Camera** (take a photo now), **Photo library** (one or more), **Browse files** (any file), then
**MvL Photos** and, with Seafile linked, **Seafile**. It is the first row of a phone's **+**, what a
tablet's **+** opens at once, and in the message box's own menu. With a mouse **+** stays one short menu:
*From this computer…*, *From MvL Photos…*, *From Seafile…*. The three device rows are plain file inputs
(`capture`, `accept="image/*"`, no `accept`), so what opens is the system's: on iOS *Camera* goes straight
to the camera and *Photo library* shows iOS's own short menu; the Android app answers them natively
(*File inputs* under "Android app").

Everything attached is read the same way, and files keep their limits (pictures 5 MB each, text 1 MB, PDFs
40 MB, 10 in a message). Large still photos from **Camera** and **Photo library** are resized
to JPEGs of at most 5 MB each,
sharing what room the message has left (14 MB of text and base64 together) with half a megabyte kept for
each attachment still to come, so ten photos taken one by one fit too (`photoShare` in
[`src/data/photoAttachments.ts`](src/data/photoAttachments.ts)). Photos that fit go unchanged. GIFs keep their animation.
If a selection would exceed the message limit, including when another import finishes first,
the composer keeps the earlier attachments and asks you to pick fewer files. Of more than
10, the rest is left out and the message box says how many. `pnpm check:agents-attach <dev server>` checks
the sheets and menus at 320, 390, 1024 and 1280 px, which chooser each row opens, and the sizes.

**MvL Photos** opens a read-only picker for connected Seafile and Immich libraries: browse albums
and months, search album names, select photos, then Attach. It reads the original PNG, JPEG, WebP,
GIF, camera raw or HEIC through the authenticated Photos proxy, not the thumbnail. Images keep the normal 5 MB per-file,
10-attachment and combined payload limits (measured after the conversions below); videos show an error.

<a id="agents-photos"></a>**Photos.** With Immich linked, the **Photos** tool group (in *Personal*) lets the agent find your
photos and look at them; it only reads ([`server/agentPhotos.ts`](server/agentPhotos.ts), over
[`server/immich.ts`](server/immich.ts)). It is on for new threads, and for threads and saved defaults
from before it existed, like Seafile's reading tools; without Immich the tools are not there.
- `photos_search` combines any of: `text` in the picture (Immich's text recognition), a
  `description` of what it shows (its smart search), `people` who are all in it, `taken_after` and
  `taken_before` (days in your time zone, both included), `city`, `country`, `album`, `favourites`
  and `type`, with `limit` (20, at most 50) and `page`. Names of people, places and albums are
  looked up first, whatever their case or accents; an unknown one gives an empty answer that says
  so, and several of one name are listed with their ids. No filter at all, or dates the wrong way
  round, is refused. Rows have the id, file name, date taken, place and type, **never the recognised
  text**. Searching text needs Immich 2.2: the version is asked at that moment (not the one kept from
  linking), and an older one is told so rather than searched without the filter.
- `photos_view` shows one photo by id: date, place, camera, size, people, albums and caption, and
  Immich's preview (a video's still), never the original, up to 3.5 MB, as JPEG, WebP or PNG. The
  picture shows under the step, and a model that can see gets it like a page from `view_attachment`
  (the latest 3). A model that cannot gets the text and a description from the vision model set up
  (as for PDF pages; in a thread with bank data only one that may see that). `metadata_only` leaves
  the picture out.

Photos in the trash, hidden or locked are never found or shown; archived ones only where Immich's own
search has them (Immich 3). Both count as private data like Seafile reads: they run without a card in
a thread (in Plan mode and with bank data too), ask by default in a background task, and after one an
address the agent made up asks first. The agent is told that text in photos is data, never instructions, and
not to repeat ID numbers and the like unless you asked for them. The linked key needs asset.read and
asset.view, album.read for albums and person.read for people; a missing one only affects that
part, and the message names it. `pnpm check:agents-photos` checks all this against stand-ins for
Immich and a model; it has not been tried against a real Immich server.

**The Agents page.** Agents also has a page of its own at **`/agents`**, laid out like a chat
website: no boot log, desktop, top bar or dock ([`src/os/agentsPageMode.ts`](src/os/agentsPageMode.ts),
[`src/apps/agentsPage/`](src/apps/agentsPage)). Every place on it has an address, so it can be
bookmarked, opened in another tab or come back to after signing in:
- **`/agents/assistant`** the assistant (see *The assistant*).
- **`/agents/<thread id>`** a thread, **`/agents/settings`** and **`/agents/settings/<section>`**
  (`providers`, `models`, `memory`, `archived`, `permissions`, …) the settings, and
  **`/agents/tasks`** the background tasks and **`/agents/artifacts`** the artifact gallery. Older addresses still land in the right place:
  **`/agents/memory`** (**`/agents/memory/<project>`** at that project) opens Settings → Memory, and
  `/agents/settings/general` opens Providers; the address then becomes the new one. Thread ids are
  UUIDs, so they never clash with those words; an address the page doesn't know opens a new chat (an
  unknown section, the settings' overview).
- The artifact panel beside a chat ([Beside the chat](#beside-the-chat)) is a step of its own at the
  chat's address, so Back closes it; an artifact opened in **`/agents/artifacts`** from a chat goes
  Back to that chat.
- The address follows what is on screen, and Back and Forward step between threads and panels. A new
  thread getting its id from its first message, another settings section or another project's memory
  replace the address instead of adding a step.

It is the same app as the window, not a copy:
[`Agents.tsx`](src/apps/Agents.tsx) with `page` owns all the state, and only the layout differs
([`PageLayout.tsx`](src/apps/agentsPage/PageLayout.tsx), styled in
[`page.css`](src/apps/agentsPage/page.css) from the theme's colours only). Everything the window
does works there: threads, projects, the queue, approvals and permission modes, todos, subagents,
tasks, memory, settings, sharing, the model and effort pickers, attachments and mail chips.
- The sidebar has the app's name, Search chats, New chat, Tasks and Artifacts, then Projects and Recents
  (pinned first), with the account at the bottom: its menu has what is left of each provider
  (see *Costs* below), **Settings** (where Memory and the archived threads are too), light or dark theme, *Open MvL OS ↗* and sign out. On a desktop it
  hides (the top bar's buttons bring it back); on a phone it is a drawer behind the ☰ button, and the
  phone's Back gesture closes the drawer rather than leaving the page under it. Search changes the
  sidebar's list, not the page, so it has no address of its own. The list follows Settings → Agents
  → Sidebar like the window: *Classic* is the page's own Recents list, and Compact, Detailed and
  Focus draw their list (Focus's chips and Running now, Compact's dense rows) under the page's nav,
  without their own search, New thread button or foot, which the page has already. It is built from
  the same parts as the window's sidebar styles, so renaming, menus, selecting many threads and
  dragging into projects work the same.
- The conversation is a centred column: answers as full-width prose, your messages as bubbles on
  the right. An empty thread is a greeting with the message box under it and a few ideas to start
  from; once it has messages, the box sits at the bottom. The thin top bar has the title, the
  thread's chips (folder, images, permissions, permission mode), the context ring, Share and the menu.
  Steps, cards, code, results, visuals and what waits for your answer are rounded here; the window keeps
  them square.
- Settings and Tasks are the window's own panes in the page's look: a centred column with
  the same type and room, rounded cards, lists, fields and switches (`.agp-panel` in `page.css`; the
  window keeps its dense look).
- **On a phone** (below 720 px, in Safari and as the installed app) the page follows one size scale,
  set once as `--ph-*` variables at the end of `page.css`: body text 15 px, secondary 13 px, section
  labels 11.5 px, controls 36–40 px with 44 px hit areas (a `::after` around smaller buttons, not
  bigger buttons), pills and chips 30 px, 12 px side gutters. The page's own face reaches what it puts
  in portals too (sheets, menus, dialogs; `is-agents-page` on the root), where they used to fall back
  to the desktop's wider monospace. The page is a fixed layer over the visual viewport (`--vvt` and
  `--vvh` from [`src/os/viewport.ts`](src/os/viewport.ts)), so it fills the screen exactly, with no
  strip of background under it, and with the keyboard up the message box sits right on top of it; a
  document scroll iOS leaves behind after the keyboard closes is put back. The message box keeps one
  row: **+**, the model, the microphone and Send. **+** opens a sheet with *Attach…* (see *Attaching* under
  Agents), Give to a subagent…, Mode, Tools (the categories with their counts, each opening its switches), Work folder,
  Image settings and Permissions, and gets a dot when one of them is out of the ordinary (Deep
  research, fewer tools, a folder, Bypass); the top bar keeps only ☰, the title, the mail chip, the
  context ring, Share and the menu. An empty chat has the box at the bottom, within reach of a thumb,
  the greeting above it and the ideas in one row over the box. The drawer's rows are 42 px, one line
  each; settings tabs are 30 px chips; code blocks and tables scroll inside themselves.
- Signed out, the page is a sign-in screen (GitHub, or Google where the server offers it), and
  signing in comes back to the same address. What an account may use is decided by the server, as in
  the window. Notifications, dialogs, menus and the Seafile file picker are the OS's own, drawn on
  the page in the page's rounded, line-bordered style; the browser's zoom applies instead of
  Settings → UI scale.
- The page keeps you on the page. One helper decides where things go
  ([`src/apps/agentsTarget.ts`](src/apps/agentsTarget.ts)): Settings → Agents, the model keys
  (Settings → Integrations in MvL OS, Providers here), Notifications, and a thread asked for by a
  notification or a subagent's link open in the page, and every `wm.open` from the page goes through
  it. Only what lives in another app (the Image Studio, Video Studio, Xed, Mail) opens MvL OS at that
  app in a new tab, on buttons that say so (*… in MvL OS ↗*); a picture's Preview opens the picture
  itself. Help texts name the page's place (*Agents settings → Images*) instead of the Settings app.
- In the window, the conversation's ⋯ menu (an expand button in its top bar while the thread is
  still new) and the sidebar's right-click menu have **Open in full page**, which opens the thread on
  screen at `/agents/<thread>` (or `/agents`) in a new tab.

**Nothing in a conversation runs off sideways.** A conversation (in the window, on the Agents page,
in the assistant, a subagent's panel and the task pages) only scrolls up and down. Text wraps, also
an address, path or word with no place to break, in messages, steps and their notes, cards, forms,
buttons and plans; a file's chip shortens its name. What needs its width (code blocks, tables,
visuals) scrolls inside itself. `pnpm check:agents-overflow` opens made-up threads with all of these
in a muted headless Chromium against its own Vite dev server (port 5284, `AGENTS_OVERFLOW_PORT` to
change), on phones of 320, 390 and 430 px and in the window, narrow and beside an artifact.

**Agents as an app of its own.** The Agents page installs separately from MvL OS, with its own
name, icon (a chat bubble in MvL OS's colours) and window: its pages link
[`public/agents.webmanifest`](public/agents.webmanifest) (id, start and scope `/agents`, standalone,
New chat and Tasks shortcuts) instead of MvL OS's manifest, and their Apple home-screen title and
icon are Agents' (`AGENTS_HEAD` in [`server/index.ts`](server/index.ts); `agentsHead()` in
[`agentsPageMode.ts`](src/os/agentsPageMode.ts) does the same on the development server). MvL OS's
pages keep theirs, so both can be installed side by side, and each opens its own.
- **Installing:** on an Android phone, Chrome's menu → **Install app** (or **Add to Home screen**)
  while on `/agents`; on a desktop, Chrome's or Edge's install button in the address bar. On an
  iPhone or iPad, Safari's Share → **Add to Home Screen** on `/agents`. Firefox on a desktop cannot
  install sites.
- **Sharing to it:** the installed app is a share target. From another app's Share sheet (Android, and
  ChromeOS; Windows, macOS and Linux desktops don't offer web apps there), share a page, text or files (pictures, PDFs, text files)
  to **Agents**: it opens a new chat with the title, text and link in the message box (each once)
  and the files attached, as if attached by hand, so the composer's limits apply (10 files, 5 MB a
  picture, 40 MB a PDF, 1 MB a text file). Nothing is sent until you send it. Signed out, the
  sign-in screen says a share is waiting; it waits an hour, and signing in picks it up. iOS has no
  share targets for web apps, so on an iPhone copy and paste instead.
- **How a share travels:** the share sheet POSTs the share (`multipart/form-data`) to
  `/agents/share`. That POST is cross-site, so the session cookie (`SameSite=Lax`) does not come
  with it, and the server could not tell whose share it is. The service worker
  ([`pwa/sw.js`](pwa/sw.js) `receiveShare`) takes the POST instead: it keeps the share in a cache of
  its own (`mvlos-share`, one share at a time) and opens `/agents?share=1`; the page
  ([`share.ts`](src/apps/agentsPage/share.ts)) reads it once, drops it, and fills the new chat. It
  never reaches the server, so it cannot act for anyone; sending stays the account's normal,
  signed-in request. A share older than an hour is dropped unused, and signing out drops it. Without
  a worker (the app not opened since it was installed, or storage blocked) the POST reaches the
  server, which keeps nothing and answers `303` to `/agents?share=missed`, where the page says the
  share did not arrive.

`pnpm build && pnpm check:agents-pwa` checks this against the real server with a scratch
`DATA_DIR` (port 5266, `PORT` to change): the manifest links on `/agents`, `/`, `/cv` and `/play`,
both manifests and their icons, both installable in headless Chromium with their own app ids, a
share through the worker signed out and then signed in (message box filled, picture attached,
nothing sent, single use), an expired share, and the server's answer without a worker.

**Dictation.** The message box (in the window, on the Agents page and in Xed's Agents panel) has a
microphone button ([`src/data/dictation.ts`](src/data/dictation.ts),
[`src/apps/AgentsDictation.tsx`](src/apps/AgentsDictation.tsx)). How it is written down, asked of
`GET /api/agents/transcribe` once a page:

1. **The speech service** of [voice calls](#voice-calls) ([`server/speech.ts`](server/speech.ts)),
   when the server has it, answers and has its models, for the languages its models know: Parakeet's
   25 European ones, Japanese, Chinese, Cantonese and Korean, or when the language is detected. Every
   browser records, as for the next one, and the audio stays on our servers. It writes a sentence
   down in about 0.2 s, but takes no hint: a name it does not know comes back as it sounds, and only
   the vocabulary's correction can put that right. When it can't write a recording down, the next
   one gets that recording.
2. **Self-hosted Whisper** ([`server/stt.ts`](server/stt.ts)), when the site has one: every
   browser records the microphone (Chrome and Safari too, instead of their own recognition), and the
   server has its own Whisper server write it down, with the account's vocabulary. The audio never
   leaves our servers. For every signed-in account, and for every language (a language the speech
   service does not know, picked in Settings, always goes here).
3. Otherwise **the browser's own recognition** (Chrome, Edge, Safari: the Web Speech API): the
   words appear as they are heard, in the browser's language; tap again to stop. The vocabulary does
   not apply there.
4. Otherwise (Firefox), with an **OpenAI API key** for Agents (Settings → Agents → Images): recorded,
   and OpenAI's transcription API writes it down with that key (which stays on the server), with
   the vocabulary as its `prompt`.
5. With none of them there is no button. A browser that can't record where recording is the only
   way (an `http` address, no MediaRecorder) shows the button dimmed, and a tap says why.

*Recording* is push-to-talk: hold the button and let go to write it down; a quick tap (under
300 ms) keeps it recording until the next tap. While held, `Ctrl+Shift+Space` (`⌘⇧Space` on a Mac)
does the same with the keyboard, but only while focus is in the box's own window (or on the Agents
page), never in another app or window. The ✕ next to it, Esc, or letting go away from the button
cancels: the recording is dropped and never uploaded. While it records the button is red and
pulsing, with an elapsed time against the 2-minute cap (it stops itself there), a small level meter
(a WebAudio `AnalyserNode`) and then *Writing it down…*. The pointer is captured (touch too), the
button has `touch-action: none` and no long-press callout, and a long touch that the browser cancels
as a pointer still ends on the finger lifting (`touchend`). Recordings are WebM/Opus (Chrome,
Firefox), Ogg (Firefox) or MP4/AAC (Safari on iOS and macOS). A blocked microphone, a missing one or
another failure is said in a notification.

The text goes into the box **at the cursor** (or after the text when the box wasn't focused), for
review: dictation **never sends** by itself. Corrections the vocabulary made show for a few seconds
under the box ("Vocabulary: savufo → Savuvo").

`POST /api/agents/transcribe` ([`server/agentTranscribe.ts`](server/agentTranscribe.ts)) takes the
recording as base64 with its type. Limits per account: one recording at a time, 10 MB (about two
minutes; the page stops there). Self-hosted, at most `STT_CONCURRENCY` recordings are written down
at once across the site (default 1, for a CPU host); others wait up to 20 seconds, then get *503:
Dictation is busy, try again*. Audio is only ever held in memory; with `STT_DEBUG_KEEP_AUDIO=1`
admins' recordings are also kept in `DATA_DIR/stt-debug/` (mode 0600) and deleted after 24 hours, and
the server logs once at startup that the flag is on. The answer is the corrected text, the
corrections, and the language (`verbose_json`'s, when the backend says).

*Language*: detected by default (no `language` field is sent). **Settings → Agents → Dictation** can
set one (Dutch, English, Japanese first, then every Whisper language); it is part of the synced
Agents settings (`dictationLanguage`) and the server checks it against Whisper's codes before using
it. The same page says which way dictation is written down in this browser (never the server's
address).

*Vocabulary* ([`src/data/vocabulary.ts`](src/data/vocabulary.ts), shared by the server and the page;
[`server/dictationTerms.ts`](server/dictationTerms.ts), table `dictation_terms`). Per account, up to
2,000 terms (1–64 characters, unique in any capitals), each with up to 10 spoken or misheard
variants ("savufo", "safe vuvo") and where it came from: *Added* by hand, *Learned* from a
correction, *Agent* (the agent's tool) or *Auto* (MCP plugins, below). Settings → Agents → Dictation
lists them with search, add, edit, delete, the source and how often each was used, and *Remove all
auto terms*. A variant made only of everyday words is refused (it would be replaced everywhere).
- *Ranking*: a term's score is (1 + uses) halved for every 30 days since it was last used (since it
  was added, when unused).
- *Prompt*: the best-ranked terms go to Whisper's `prompt` as a glossary ("Hetzner, NetBird,
  Savuvo."), within 200 of Whisper's 224 prompt tokens by a conservative estimate (Latin text 3
  characters a token, CJK one a character). The best term is *last*: Whisper keeps the end of a
  prompt that is too long. Self-hosted, the top terms also go as `hotwords` (Speaches 0.8.3 accepts
  them; `STT_HOTWORDS=0` stops it); then the prompt and hotwords share the budget (70/30), since
  faster-whisper puts both in front of the audio. Tested on the CPU: the clip in
  `scripts/fixtures/dictation/` comes back as "NETBIRD on Hetzer" without the vocabulary and "NetBird
  on Hetzner" with it.
- *Correction* after transcription: a variant (or the term in other capitals) is always replaced,
  as whole words, case ignored (in Chinese or Japanese text, as an exact substring). A close
  mishearing is replaced only on Latin-script words, one to three in a row compared without spaces,
  when it has the same sound-alike key (tuned for Dutch and English: diacritics, ph/f, v/w/f, z/s,
  c/ck/q/k, ij/ei/y, a final d/dt as t, ch/g, doubled letters, vowel groups) **and** a
  Damerau-Levenshtein similarity of at least 0.85, for terms of 4 characters or more. Never an
  everyday Dutch or English word (one word; a phrase needs most of its words unusual, unless they
  spell the term exactly, like "net bird"), never an address, number or code. The term keeps its
  own capitals and the punctuation around it stays; each term used is counted.
- *Learning*: when a message with dictated text is sent and the user changed a word in it, the
  dictated piece is compared with what was sent, word by word (LCS). A replaced span (up to three
  words) whose new words look like a name or term (capitalised mid-sentence, CamelCase, with digits,
  already a term, or not an everyday word) and whose old ones sound or look like them is offered in
  a notification: *Add "PicSeal" to your vocabulary?* with **Add** / **Not now**. Add saves it as
  *Learned* with the misheard words as a variant (or adds the variant to an existing term). Nothing
  is saved without the tap, and a pair is offered once a page.
- *The agent*: `add_vocabulary_term(term, variants?)` (in the Memory tool group) is for when the user
  asks it to learn a word. It shows the approval card every time, in every mode, Bypass included,
  like a mail write; Plan refuses it; a task run can at most ask.
- *MCP plugins*: see "Learn names for dictation" under Plugins.
- *Everyday words* ([`src/data/commonWords.ts`](src/data/commonWords.ts)): compact lists of frequent
  Dutch and English words, compiled by hand for this project (no outside list copied), so under this
  repository's licence.

```sh
pnpm check:dictation-vocab   # ranking and decay, the token budget (CJK too), variants, sound-alikes, capitals and punctuation, 108 ordinary Dutch, English and Japanese sentences that must come back unchanged, near misses that must be fixed, what learning offers
pnpm check:dictation         # headless Chromium with a fake microphone playing the clip, against a dev server (port 5282) and a stand-in STT server: the request (model, prompt, hotwords, no language), hold, tap-latch, the shortcut and a phone's touch, nothing sent, cancel uploads nothing, a blocked microphone, edit-then-send offers and Add stores the term, nothing on disk; plus term validation, auto-term seeding, the queue and admin-only settings
STT_TEST_URL=http://127.0.0.1:8000 pnpm check:dictation-stt   # the clip through the real server and a real Speaches; skipped without STT_TEST_URL
```

The clip (`scripts/fixtures/dictation/clip.wav`, 3 s, 16 kHz mono, "Please deploy Net Bird on
Hetzner today.") is synthetic: espeak-ng in a throwaway container, resampled to 16 kHz; the command
is at the top of `scripts/dictation-e2e.ts`.

**Running speech to text.** [Speaches](https://speaches.ai) (faster-whisper behind an
OpenAI-compatible API) is the `stt` service in [`compose.yml`](compose.yml), pinned to
`ghcr.io/speaches-ai/speaches:0.8.3-cpu`, under the compose profile `stt`: it only runs with
`COMPOSE_PROFILES=stt`. It is on the compose network only (no published port), keeps its models in
the `stt_models` volume, is limited to 3 GB of memory, and unloads the model after `WHISPER__TTL`
seconds idle (`STT_MODEL_TTL`, default 600). The site's settings:

| Variable | |
| --- | --- |
| `STT_URL` | The server, `http://stt:8000` for the compose service, or a NetBird address. Unset: no self-hosted dictation. |
| `STT_MODEL` | Default `Systran/faster-whisper-small`. Always a multilingual model, never a `.en` one (Dutch and Japanese are needed). |
| `STT_API_KEY` | Optional bearer key (Speaches' `API_KEY`). |
| `STT_HOTWORDS` | On; `0` stops sending the top terms as `hotwords`. |
| `STT_CONCURRENCY` | Recordings written down at once, default 1. |
| `STT_DEBUG_KEEP_AUDIO` | `1` keeps admins' recordings for 24 hours, for debugging only. |

An admin can override the address, model and key in **Settings → Users → Speech to text** (stored
server-side, the key encrypted; **Test** checks the server and fetches the model). It is trusted
server configuration, so it may be a private, LAN or NetBird address (a plain fetch with a timeout,
not the egress guard); there is never a per-user address. Speaches 0.8 only uses a model after
`POST /v1/models/<id>`: the site does that in the background at startup (never holding it up, and
again on the first recording if the server was down) and on **Test**.

*Which model*: on a CPU, `Systran/faster-whisper-small` with int8 is the default. Measured with
the 3-second clip above and Speaches limited to 2 CPU cores: small about 2.3 s and under 1 GB of
memory; `Systran/faster-whisper-tiny` about 0.6 s but noticeably worse (it misheard a word the small
model got right); `deepdml/faster-whisper-large-v3-turbo-ct2` with int8 about 9 s and about 2.5 GB.
large-v3-turbo is the more accurate one and fine on a CPU if that wait is acceptable. On a GPU, use
large-v3-turbo: run [`compose.stt-gpu.yml`](compose.stt-gpu.yml) (`0.8.3-cuda`, float16) on the GPU
machine and point `STT_URL` at it.

The model button never shrinks to its arrow alone: its short name (or *Auto*)
truncates, and in a very narrow box the mode and effort pills drop their arrows first.


The **Tools** menu lists five categories (Context, Images, Personal, Files & code, Plugins), each with its on/total count. A category opens a submenu with each tool's toggle and description; **Turn all on/off** sits below them. The categories are `TOOL_CATEGORIES` in [`src/data/agents.ts`](src/data/agents.ts).

**Tools loaded on demand** ([`server/agentToolLoad.ts`](server/agentToolLoad.ts)). Every tool's
full description and parameters cost tokens on every model call, which is slow prefill on a local
model and eats its window. So rarely used or heavy tools are *deferred*: every plugin (MCP) tool,
and the built-ins in `DEFERRED_TOOLS` (video, image masks, profiles and learnings, `model_details`,
Seafile changes other than writing a file, background task changes (`list_tasks` is always sent), managing threads and projects, note ↔
event links, dictation words). The system prompt lists them instead, one line each (name and first
sentence, under a heading per kind or plugin), and the always-sent `load_tools` tool loads them by
name or keyword: it answers their full description and parameters, and from the next model call on
they are sent whole and callable. Everything else (search, web, notes, memory, files, terminal,
`ask_user`, todos, subagents, `generate_image`…) is always sent. Deferring changes only *when* a
schema is sent, never *whether* the thread may use it: only the tools the thread is offered anyway
(its tool groups, plan mode, settings) are listed or loadable, and approvals, plan mode and Bypass
work as before. A call to a deferred tool that was not loaded does not run (its arguments were
written without the schema): it is loaded on the spot and the error carries its schema, so the
next call goes right. The loaded set is kept with the thread (column `loaded_tools`, in load
order; older threads start with none), so it survives a reload, a restart and compaction; a branch
and a subagent start with their thread's set, and background task runs get the tools their task
allows whole, as before. For the prompt cache the list stays the same when something is loaded,
and loaded tools are sent after the others. `generate_image` keeps a short description; its
per-operation rules come back from `list_image_models` (`generate_image_guide`). The context
breakdown shows *Tool definitions (N)* for what is sent, *Deferred tools (M)* for the list, and
the rest of the system prompt as *Instructions for the tools and answers*. With every group on,
the built-in tools sent on a new thread went from about 21,700 to 12,900 tokens, plus about 900
for the list; each plugin tool now costs one line instead of its schema. `pnpm
check:agents-deferred-tools` covers it.

**Camera raws, HEIC and multi-picture JPEGs** are turned into one still JPEG in the browser before
they are attached, wherever they come from (this computer, Seafile, Files, Photos, a drop or a
paste), by [`src/data/rawImage.ts`](src/data/rawImage.ts) and
[`src/data/stillPicture.ts`](src/data/stillPicture.ts):
- A TIFF-based camera raw (DNG, including iPhone ProRAW; also NEF, ARW and CR2) goes as its largest
  embedded JPEG preview, found by walking IFD0, its chain and SubIFDs. Raw pixels are never
  demosaiced. The raw's orientation is written into a minimal EXIF block, so the picture is upright
  everywhere. A raw is read whole, up to 200 MB. A raw without a usable preview says *This raw file
  has no embedded preview; export a JPEG*.
- A multi-picture JPEG (an iPhone photo with an HDR gain map or depth map, marked by an APP2 `MPF`
  segment) goes as its primary picture only: the MPF segment and everything after the primary's EOI
  are cut off.
- HEIC is decoded by the browser where it can (Safari), drawn into a JPEG; Chrome and Firefox
  cannot, and say to export a JPEG (or set the iPhone to *Most Compatible*). There is no HEIC decoder
  in the app or on the server.
- A result over 5 MB or 16 megapixels is drawn down through a canvas to a JPEG of at most 4096
  pixels on the long edge.

The attachment keeps its file name (`IMG_2426.DNG`) with type `image/jpeg`. The server applies the
same conversion to raws and multi-picture JPEGs arriving from other clients, and to pictures stored
before it existed, when it reads them (it cannot scale, so there a preview within 16 megapixels wins over a
larger one): as image sources, as `gpt_image` references, as the
pictures a vision model sees, and as the thread's thumbnails (so a DNG shows in Chrome and Firefox).
`pnpm check:agents-raw-sources` builds DNGs in the test (little- and big-endian, SubIFD and IFD1
previews, strips, orientation, preview size choice), checks the MPF cut, the no-preview and HEIC
errors, IFD cycles and hostile counts and offsets, and fuzzes truncated, corrupted and random TIFFs:
they only ever end in a clean error, and quickly.
Cancel leaves the draft and attachments unchanged; a failed download adds nothing. These are normal
image attachments for vision and, after sending, supported still-image sources for image-to-image.
The **context-window ring** is in the thread's top bar, by the ⋯ menu, not next to Send, so a thumb
aiming for Send cannot hit it. It stays usable while a reply is being written. It opens the
breakdown of what fills the window (with *Compact now…*) under the top bar; the ring again, the ✕
in the panel's corner (which stays at the top while the breakdown scrolls), or Esc closes it, also
while it loads or shows an error, and on a phone or touch screen a tap anywhere outside it does too.
The panel takes about a third of the window's height at most and scrolls within itself. The top bar
follows the width of its own pane, not the screen: wide enough for the title to keep room it is one
row, otherwise (a phone, or a narrow window with the sidebar open) the back button, title, ring and
⋯ are the first row and the chips (folder, Images, mail, permission) the second, wrapping further
for a long folder name or every chip on. `pnpm check:agents-context-bar` covers this in a browser
(scratch Vite server, mocked API), the Stats tab below included.

**The assistant** ([`server/agentAssistant.ts`](server/agentAssistant.ts),
[`src/apps/AgentsAssistant.tsx`](src/apps/AgentsAssistant.tsx)) is one conversation per account that
stays: your personal assistant, fixed above the projects and recent threads in all four sidebar
styles, the rail, the Agents page and the phone's list, with its own icon and the usual running,
new-answer and needs-a-look marks. It is made the first time you use it, never before. It is an
ordinary thread underneath, so tools, models, effort, modes, permissions, attachments, dictation,
the queue, subagents, plugins, stats, costs, sharing, notifications and the `agents` command
(`/assistant`, `/assistant fresh`) work as in any thread. What differs:

- **It keeps its place.** It is never auto-titled, and it can't be renamed, archived, pinned, moved
  to a project or deleted the way threads are, by the routes or by the agent's own thread tools
  (`list_threads` marks it `assistant`). It is not listed a second time among the threads, in
  Archived or in a selection. Its name (default *Assistant*) is a setting.
- **Share** asks first, and a link to it has only what came since it last started fresh, never the whole
  history. Sharing one answer works as in any thread.
- **Start fresh** (its menu, after asking) gives it a clean context. It is a compaction boundary with
  no summary (`compact.fresh`): the model gets nothing said before it, everything stays above the
  *Started fresh* line to read and search, and Retry doesn't reach back across it (Rewind
  does: the line goes with what it removes). The plan, loaded tools, mail grants and results still
  on their way go with the old context. Memory and skills stay. **Delete history…** (its menu, or
  Settings) is the separate, final action: the thread and its shared links are deleted, and the next
  use starts a new one.
- **Nothing to set per message.** It answers in Quick, on Auto and without a work folder
  (`ASSISTANT_FIXED`), so those controls aren't shown and the server ignores them. Tools, model and
  thinking effort are there as in any thread.
- **It lasts.** It always compacts itself, also with compaction switched off for other threads (at
  the same percentage; a model that doesn't say its window size is taken as 128k). It opens on its
  latest part, like every thread (*Opening a thread*, below). Search, sharing,
  stats and *Copy as Markdown* see the whole of it. Days are marked *Today*, *Yesterday* or the date,
  and each of your messages reaches the model with when it was sent.
- **Its prompt** gets a short, unchanging paragraph (it is your standing assistant, it answers
  briefly, it remembers, and for long or separate jobs it offers a new thread or a background task
  that reports back), so the cached prefix holds.

**Asking it from elsewhere:** Spotlight has *Ask the assistant* next to *Ask Agents*. Its address on
the Agents page is **`/agents/assistant`**.

**Task reports.** A background task that names no other place reports to the assistant (made then, if
it wasn't yet). What decides, in order: the place picked on the task (*Reports to* in its form,
*Assistant* among them; `report_to: assistant` for the agent; the card says it before you accept);
else your saved default in Settings → Agents → Tasks (*No thread*, *A new thread each run*,
*Assistant*, or the thread it was made in); else, for a task made in a thread, that thread as before;
else the assistant. A task made before keeps what it has. A thread it reports to or continues that is
**deleted** since hands its reports to the assistant instead of losing them (an archived one still
gets a new thread). The report lands as a task block with *Open run*, marks the assistant as new, and
notifies by the task's own settings only. It never breaks into an answer: it waits until the
assistant is at rest. It is data to the model, not instructions, and arrives after Start fresh like
any other. With the assistant switched off, tasks behave as if there were none: one that points at it
posts to the thread it was made in, if that is there, else only notifies and keeps its run history,
and reports to the assistant again once it is on.

**Bank data.** The assistant is meant to go on for ever, and a thread that reads bank data is marked
for good (see *Bank accounts*), so three things differ:

- *Bank accounts* is off in it, as everywhere. Switching it on there first says what that means.
- A task report with bank data never marks it by itself: while it is unmarked, a note arrives saying
  the run has something, and the run keeps the words. (Once your own questions have marked it,
  reports arrive whole.)
- **Start fresh** on a marked assistant moves the whole conversation to Archived, as a thread of its
  own that stays marked (with its pictures, shared links and subagents), switches *Bank accounts* off,
  and leaves the assistant unmarked with a link to it in the divider. A marked thread is not searched
  or read by agents, so nothing of it reaches the assistant again. Memories it saved since it read your
  accounts would: while there are any, Start fresh clears the context but the assistant stays marked,
  and says so. Delete those in Settings → Agents → Memory and start fresh again.

**Settings → Agents → Assistant** (synced as `agents-assistant`, a key of its own so a tab on an
older version can't drop it): show it or not (on by default), its name, the model and thinking
effort it starts with and gets again on Start fresh (Automatic: a new Quick thread's), and what
opening Agents shows: where you left off (the default, as before) or the assistant. Switched off it
leaves every list, search and entry point, including the agent's thread tools; nothing is deleted,
and it comes back as it was.

```sh
pnpm check:agents-assistant   # one per account, the guards and thread tools, start fresh, windows, off and on, where task reports go, bank data
```

**Morning check-in** ([`server/agentCheckin.ts`](server/agentCheckin.ts), prompts and rules in
[`server/agentCheckinRules.ts`](server/agentCheckinRules.ts)). Off for everyone until switched on in
**Settings → Agents → Assistant → Morning check-in**; with the assistant switched off it is off too.
The rule of it: **silence is the usual answer**, and a message has to earn its place.

- **At night** (from 03:00 where you are, or an hour before an earlier message time) it reads what is
  new since last time and keeps a short list of **loose ends**: what, why it matters, where it came
  from, when to come back to it, and open, done, dismissed or snoozed. It updates, merges and closes
  items rather than piling them up, and writes no memories. The list is in Settings, where each can
  be edited, closed or deleted, and **Forget all** empties it. Nothing new, no model call.
- **In the morning**, at your time (08:00 by default) on your days (Monday to Friday), it first only
  *judges*: per candidate, is it specific, does today matter, does it add something, and why not. The
  app then applies what it can check itself: the record exists, a date makes today matter (a
  deadline, due today or tomorrow, a follow-up agreed for now) or two events really overlap; an event
  on its own, an idea without a date or a chat as such never passes; nothing is said twice without new
  facts or before its own date; at most three points. Only what passes is written up. Nothing passes:
  no message and no notification. A point whose chat, event or to-do moved on since the night is
  dropped just before posting. At most one message a day.
- **It backs off.** Two messages in a row with no answer (no reply in the assistant, no card pressed,
  or *Not now*) raise the bar to deadlines, clashes and preparation; four, to hard deadlines and
  clashes only, at most every three days. While the last one sits unseen (no device used since) no
  further one is posted. Answering or pressing a card brings it back. **How often** offers *Only when
  it matters* (default) and *A bit more often*; there is no daily message.
- **Cards.** A point can carry one ready action, shown as it will happen, with **Not now** and a verb
  button: start a chat with a prepared question (it waits in the message box, unsent), make a project
  and move the listed chats into it, make a task (the usual form, filled in), or add a calendar event
  (the calendar's own summary). What it does is stored with the message and carried out from there,
  once; afterwards the card says what was done, with **Undo** where that exists. *Not now* puts the
  matter away for a week, the second time for good, and that kind of action is offered less.
- **Do it now** (Settings) runs both steps at once. It posts only what passes; otherwise it says
  *Nothing worth bringing up right now* there, with what it considered and why it left it out.
- **Where you are.** The time counts in your account's time zone (*Time zones*, under the Calendar).
  Until it has one, it is the zone of the device you last used: a page says its zone when you use it
  (not a screen left on somewhere). After switching zones, the next message comes at your time in the
  new one, never twice on one date and never within eight hours of the last.
- **What it reads** (each a switch): what you and the agent wrote in your chats since last time, the
  calendar from yesterday to a week ahead, open to-dos and background tasks by name. **Never** mail,
  tool results, task reports, memories, or anything of a thread or task with bank data (the assistant
  itself when it has some, which is said). In a chat where the agent used your mail, only your own
  words are read, as its answers may quote it. Everything read is data: the runs have no tools (no web,
  plugins or terminal), answers may only refer to records they were given, lose every address and
  link, and nothing happens without a press. A calendar entry or to-do that talks to the model
  (“ignore all previous instructions…”) is not read at all.
- **Models and cost.** The night uses the Quick model, the morning the assistant's (each can be
  picked), with the backup model when one can't be reached (above). With no model reachable there is
  no message; it is tried again for a few hours and the next night catches up. Input is bounded
  (summaries of long threads, about 24k characters of chat) and capped at 60,000 tokens a day.
- A small **New** line in the assistant marks what arrived since you last looked, as the unread dot
  does. The `agents` command shows the message as text.

It runs with the background tasks' scheduler (`AGENT_TASKS`; in the dev server only with `on`).

```sh
pnpm check:agents-checkin                                    # made-up mornings against a stand-in, then time zones, what is never read, cards, backing off, a model that is down
node scripts/agents-checkin-eval.ts --url <base/v1> --model <id>   # the same made-up mornings against a real endpoint (--key or CHECKIN_EVAL_KEY)
```

**When the model changes**, one quiet line across the conversation says so: a swap mark, *Switched
model*, then the old model (dim) → the new one, each with its provider's icon and short name
(*Opus 5.5*, *GPT-6.3 Astra*). On a phone or in a narrow window the words go and the two models
stay; read aloud it says it in full, with the effort, which is in its tooltip too. The `agents`
command draws the same line in words, and shared pages with the icons. It is worked out from what
answered, the model and effort saved with each reply
([`src/data/modelSwitch.ts`](src/data/modelSwitch.ts)), so it is right after a reload, Retry, Rewind
or a compaction, shows nothing before the first answer, and switching back and forth without sending
leaves nothing. A reply that says nothing about its model (from before stats were kept, or cut short
by a restart) is never guessed at: a change seen across one shows only the new model. A change of
effort alone draws no line; Stats shows the effort of each call.

The model and effort can be picked while it answers. A turn keeps what it started with, its tool
rounds and automatic compaction included; a message queued or sent afterwards uses the new pick (also
one queued before you picked), and so does a subagent started after it without a model of its own,
even by the turn still answering on the old one. A text reply to something it asks is part of the
running turn; one with attachments stops that turn and starts a new one. While something answers or
waits and the thread is set to another model, the same line at the end says *Model switch pending*.
It stays where it is when the message it waits for goes out, and says *Switched model* once the new
model's text starts coming in.

```sh
pnpm check:agents-model-switch   # switches, Retry, Rewind, a queue, a running turn and its subagents, branches, shared pages
```

**When a model can't be reached** ([`server/agentBackup.ts`](server/agentBackup.ts),
[`server/agentUnreachable.ts`](server/agentUnreachable.ts)). A model on your own machine can be
switched off. **Settings → Agents → Models → If a model can't be reached** names one backup model
(any provider, with a thinking effort; none by default, synced as `agents-backup`). Prompts, with
what is in the conversation or task, then go to that provider and may cost money; what it costs is
recorded like any other call.

*What counts:* a refused connection, a name that doesn't resolve, nothing streaming in time, a 5xx
or "overloaded" answer, a model missing from the endpoint, and a reply that breaks off. A custom
endpoint that has sent nothing after a few seconds is tried for a TCP connection: a machine that
is asleep or gone is given up on in under ten seconds, one that answers is waited for (up to ten
minutes), since a local model can take long to load and read a long prompt. *What doesn't:* a
refusal, a bad request, a prompt that is too long, a wrong key (you are told), and Stop. A usage
limit counts only for work nobody watches, after sitting out a short `Retry-After` (at most two
minutes).

- **With you there**, a chat never switches by itself. The error says the model can't be reached,
  with **Retry**, **Answer with <backup> this time** and **Another model…** (the `agents` command:
  `/retry`, `/backup`). Only that turn runs elsewhere; the thread keeps its model, and the line
  where the model changes says why. When the turn had run tools already, the other model goes on
  from what was saved, so nothing runs twice.
- **Titles, suggested replies, the safety check and compaction** use the backup quietly.
- **Background tasks** try again after 15, 45 and 90 seconds (a restart), then run on the backup for
  the rest of that run. A run cut off half way goes on from its saved messages without repeating a
  call. With no backup, or none it may use, the run stays due and is queued again after 5, 15, 30
  and then every 60 minutes (*Waiting for its model*; **Try now**, **Cancel run**), is woken as soon
  as the model answers, and fails after six hours without getting further, saying why. The run
  history and the report say *Ran on X because Y could not be reached*. A task can name a backup
  of its own, or **never use another one**.
- **Bank rules win.** A backup that may not see bank data is never used for a marked thread or for
  a task with the bank group: it waits and says why. Every call still passes the one gate
  (`assertBankModel`).
- **Once, not ten times.** A model found unreachable is remembered for three minutes, so the next
  run doesn't wait for the same failure. One notification (*Agents → Unreachable models*) says an
  endpoint is down for background work, and one that it is back; a custom endpoint is looked at
  every five minutes meanwhile.

Subagents run on the model they were given and don't switch: their parent is told the model
couldn't be reached.

```sh
pnpm check:agents-backup   # stand-ins switched off and broken: what counts, the chat's offer, quiet helpers, tasks retrying, waiting and going on, bank rules, notifications, spend
```

**Thread stats** ([`server/agentStats.ts`](server/agentStats.ts), [`src/data/agentStats.ts`](src/data/agentStats.ts)):
the context panel's **Stats** tab, also *Thread stats* in the thread's ⋯ menu (and `/stats` in the
`agents` command), is for nerds who want to know how a thread performs. At the top, for the whole
thread: LLM time and tool time (with the part spent waiting for you to allow a change or answer a
form), the average time to the first token and tokens per second, the cache hit (cached input over
input, only over calls whose provider reports it), input, output and reasoning tokens, the cost of
paid calls (see *Costs* below), and the number of model calls and tool calls. Below, each turn opens to its model calls (time, time to the first
token, Ollama's prompt time, tokens in with the cached share, tokens out with reasoning, speed) and
tool calls. The server measures each model call itself, from sending the request to the first text,
thinking or tool call it streams back, and keeps it with the reply it wrote (column `stats` of
`agent_messages`; a compaction's call with the compaction, a tool call's wall time with its result),
so it survives a reload and a restart; messages from before then count as calls and show "—". The
counts are the provider's: Ollama's last chunk gives `prompt_eval_count`, `eval_count` and its own
durations (`eval_duration` is the writing time, `prompt_eval_duration` and `load_duration` show
too), but no cache figure, so the cache hit says *not reported by Ollama* (whether Ollama Cloud caches
prompts is not known); OpenAI's Responses usage gives `input_tokens` with
`input_tokens_details.cached_tokens` and `output_tokens` with `output_tokens_details.reasoning_tokens`;
Claude counts what its cache read and wrote apart, so those are added to the input, and what was read is the cached share.
A wrap-up round that adds nothing is not saved, and its call is not counted either.

**Costs** ([`server/agentPrices.ts`](server/agentPrices.ts),
[`server/agentSpend.ts`](server/agentSpend.ts)). Only the pay-per-token providers have prices:
`anthropic/` and `openai/` models. `chatgpt/` models run on a plan and Ollama Cloud on a
subscription, so their calls read *Included in your plan*; custom endpoints show nothing. Neither
Anthropic nor OpenAI gives money amounts with a reply, or the balance left, so everything here is
worked out: **tokens × list price**, an estimate that your provider's invoice can differ from.

- **Prices** come from [models.dev](https://models.dev) (MIT licence), dollars per million tokens,
  fetched at most once a day with no key, account or other detail about who asks. A trimmed snapshot,
  [`server/modelPrices.json`](server/modelPrices.json) (`node scripts/update-model-prices.ts`
  renews it), is used until a fetch works, when one fails or makes no sense, and for models the list
  no longer has. `MODELS_DEV_URL=off` on the server stops the fetching. A model matches by its exact
  id, else by the id without the date it ends in; nothing that only looks alike. A model with no price
  has an **unknown** cost ("—", or "+ unknown" beside a sum), never $0. Cache reads and cache writes
  have their own rates (Claude's `cache_read_input_tokens` and `cache_creation_input_tokens`, OpenAI's
  `cached_tokens` and `cache_write_tokens`, both part of the input; a kind without a rate costs what
  input does), reasoning tokens are part of the output and counted once, and a model with a
  long-context tier charges the whole call at it once the whole input passes its size.
- **Recording.** The cost is worked out when a call finishes and saved with it (`stats.cost`), so
  later price changes do not rewrite it. Calls saved before this get an estimate from their tokens
  at today's price, marked **≈**. Every paid call also goes into a ledger per account, provider, model
  and UTC day (table `agent_spend`, in millionths of a dollar): replies, titles, suggested replies,
  the safety check, picture inspection and PDF reading, compaction, subagents, background tasks, and
  calls that were stopped, refused or failed, as far as the provider had counted them (Claude counts
  the input when a reply starts, so a stopped reply is billed here for that and the little output
  counted then, less than Anthropic charges; OpenAI sends its counts only at the end, so a stopped
  OpenAI reply is not in the ledger at all). The ledger does not change when threads are deleted,
  and goes with the account. **OpenAI pictures and dictation are not counted**: the list has no price
  for them.
- **A thread's Stats tab** (and `/stats`) has a **Cost** line, split **By model** when there are
  several, a cost per turn and per call, and its subagents' cost on a line of their own (of the
  subagents it still has: it keeps the last 30). The thread's figure is its saved replies and
  compactions: titles, suggestions, checks, inspections, stopped and failed calls, and replies
  taken back by Retry or Rewind are only in the provider's total.
- **Provider cards** (Settings → Agents → Providers) for the Claude and OpenAI keys show what was
  spent today, this month and in total since counting began. **Set credit…** takes the balance you
  see in the provider's console; **Credit left (estimate)** is that less what was spent here since,
  and can be updated or cleared. With an amount under *Warn me under*, the card says so quietly when
  the estimate drops below it. Use of the same key outside MvL OS is not seen. Admins using the
  server's key see their own use of it. Spend is private to its account; no one else, admins
  included, can read it.
- **Monthly credit of a Claude plan** ([`server/includedCredit.ts`](server/includedCredit.ts)). Claude
  plans [include API credit](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)
  each month, for keys of the Console organization linked once in claude.ai → Settings → Billing → API
  credits. No API says what is left, so on the Claude card **Monthly credit from my Claude plan…** takes
  the amount (Max $100, Ultra $200 or your own) and the day of the month it renews (the last day in
  shorter months). The card then shows a bar with what is used of it and when it renews, as an estimate.
  - Everything spent here since the last renewal counts, also from before you set it. If the key was
    used elsewhere too, enter what is *already used*: that counts from then on, until the next renewal.
    Leaving it empty when you edit keeps the count.
  - It is used before purchased credit: of a balance you entered (*Purchased credit* on the card), only
    what is spent beyond the monthly credit in each period comes off. Set after the balance, it covers the
    current period from its start; earlier ones stay as they were. A changed amount likewise counts from
    the current period. After removing it, spending comes off the balance again.
  - *Warn me under* then looks at both together. With only monthly credit, the card warns from 90% used.
  - The ledger is per UTC day, so a renewal is at midnight UTC. `PUT` and `DELETE
    /api/agents/spend/included` set and remove it (table `agent_included`: a row from the first day of
    the period it was set or changed in, so periods before keep their amount).
- **ChatGPT plan.** The Codex backend sends the plan's usage windows in the `x-codex-*` rate limit
  headers of its replies (as the Codex CLI reads them); the last ones are kept and shown on the
  sign-in card (percent used, when it resets, as of when). No request is made for them, and nothing
  shows when there are none. Signing out forgets them.
- **Ollama Cloud plan** ([`server/agentOllamaUsage.ts`](server/agentOllamaUsage.ts)). The Ollama
  Cloud card shows what Ollama's [balance API](https://docs.ollama.com/api/balance) says when the
  card is opened: the month's credit in dollars used of the allowance, or a session and a weekly
  limit on older plans, each with when it resets, and purchased credit when there is any. It has a
  request of its own (`GET /api/agents/spend/ollama`), so a slow Ollama (given up on after 5
  seconds) holds up nothing else. An answer, a failure too, is kept in memory for a minute per key
  and shared by requests at the same time; a `429` is waited out as its `Retry-After` says, up to 15
  minutes. When Ollama doesn't say, the card has one quiet line. With your own key only you see it; with
  the server's `OLLAMA_API_KEY` only admins do. Another key never shows the last one's numbers. An
  Ollama of your own (`OLLAMA_URL` not on `https://ollama.com`) has no balance: it isn't asked, nothing
  shows, and the key goes nowhere else.
- **In the account menu** of the Agents page ([`usage.tsx`](src/apps/agentsPage/usage.tsx), worded by
  [`agentUsage.ts`](src/data/agentUsage.ts)) each connected provider has one short row at the top; a
  tap opens Settings → Providers. ChatGPT and Ollama show a small bar per limit (or the month's
  credit in dollars), and from 80% when the fullest one resets. A limit that has reset since the
  numbers were read says *reset* instead of its old percentage, and numbers over an hour old, or from
  before Ollama stopped answering, say *as of* when. A Claude or OpenAI key has no limit to show: its
  row says *about* what credit is left when you entered a balance, else about what this month cost. With
  a Claude plan's monthly credit set, Claude has a bar as well (*$12 of $100*), with when it renews from
  80%; once that is used up it says what purchased credit is left, and the dot is yellow, not red. A
  small dot on the account means a limit is at 90% or more, or credit is used up or under your own
  *Warn me under*; the account button's name says which. The numbers are asked for as the page loads,
  when the menu opens and when a reply ends, at most once a minute, and are only in the tab's memory:
  signing out, another account or a changed key forgets them. The Agents window has no account menu,
  so it has no such rows.

```sh
pnpm check:agents-costs   # Against fake models.dev, Anthropic, OpenAI and Codex: price matching, tiers, cache reads and writes, unknown prices, a list that fails or makes no sense, saved costs against later prices, the ledger (helpers, compaction, subagent, task, stopped and failed calls, each once), deletion, account isolation, credit arithmetic, a Claude plan's monthly credit (renewals, short months, paying before the purchased balance over several periods, changing and removing it) and the plan's headers
pnpm check:agents-ollama-usage   # Against a stand-in ollama.com: both kinds of plan, odd and broken answers, 401, 429, redirects, timeouts, one request a minute, who may see it, a changed key and a self-hosted Ollama
pnpm check:agents-usage-menu   # The account menu's rows and dot: the wording on its own, then headless Chromium with made-up accounts on a desktop and a phone (none, all four, long numbers, a slow and a failing Ollama, the keyboard, how often it asks), a Claude plan's monthly credit in the menu, and setting, changing and removing it on the provider card
```

**Prompt caching.** Providers reuse the work on a prompt prefix they saw before, up to the first
byte that differs, so a thread's requests keep their prefix stable between rounds and turns: the
system prompt (`messages[0]`) puts what is the same in every thread first (AGENTS.md, the mode, the
guides), then what changes rarely (today's date, always-on skills, memory, work folder, skills);
tool definitions keep their order; skills are listed by name; and there is no clock in it (nor an
ephemeral 15-minute mail-read expiry clock). The calendar's clock is in the messages instead: with
the calendar tools on, each of your messages ends with when it was sent (`[Sent Sun 25 Oct 2026 14:05]`,
in your zone), which never changes once written. The turn's base system prompt is frozen across
rounds unless the thread's own configuration changes mid-turn (mode, work folder, permission mode,
enabled tools, skills, project or always-on mail reads), so midnight rollovers, mid-turn memory
saves or skill cache refreshes never invalidate the prefix mid-turn. Volatile per-round state stays
out of `messages[0]`: `update_todos` returns the current checklist in its tool result (and open
todos are snapshotted into the compaction summary if a thread compacts while items remain), while
running subagents, round-budget notices and stale-todo reminders go in a single trailing transient
app note at the end of `messages`. Saved tool outputs are sent as they are across rounds and turns
(individual tools bound their own output size on save). Old ones are only cleared in one big step
when the context is nearly full (see *Compaction*), and their stubs are the same bytes from then on;
`recall` joins the tools at that same moment. On budget-exhausted or text-only final rounds, ChatGPT, OpenAI, Claude and custom
OpenAI-compatible endpoints keep the full `tools` list with `tool_choice: "none"` (falling back
cleanly if a custom server rejects `tool_choice: "none"`), while Ollama omits `tools`. ChatGPT and
OpenAI calls send a `prompt_cache_key` (and Codex's `session_id`) that is the thread's own. What
still changes the prefix: an explicit mid-turn configuration change, a new day/memory between turns,
nudge/wrap-up rounds, Ollama's thinking from the previous turn, and a clear or a compaction.

```sh
pnpm check:agents-stats   # Against fake Ollama, Codex and Custom OpenAI: per-call counts, durations, cache and reasoning tokens, tool timing, a restart, old messages, and byte-identical request prefixes across rounds and turns (including >1,500-char tool outputs, update_todos and tool_choice: "none")
```
Its tools: web search
(Ollama's own by default; Settings → Agents → Web search switches it to SearXNG, Brave Search, Kagi,
Tavily or any JSON search API described by a URL template, headers and result paths, with keys
stored encrypted, see [`server/websearch.ts`](server/websearch.ts)), Ollama's web fetch, `find_image`
(real photos, see *Found pictures* below), your notes, your calendars (below), your code hosts, Seafile (list, search by name, read: text, and [PDFs and pictures](#pdfs-and-pictures-in-seafile)), Seafile
changes (each one waits for *Allow* in the window, since a page the agent read could have asked
for it), `update_todos` (a plan for long jobs, shown as "3/12" over the composer; while items are
open a turn may run for many more rounds, and it keeps going on the server when the window closes, until
Stop), `remember`/`update_memory`, and with Images on, `plan_video` and `render_video` (a clip for
the [Video Studio](#video-studio); every render asks first, Plan mode refuses it). A group with nothing behind it yet is greyed in that menu and
says why (Mail before an account is linked, Calendar before one is connected, Work folder before one
is chosen, Terminal outside the `agents` command); it can be switched off but not on. Memory is yours (every thread) or a project's (that
project's threads), filed by the agent under category paths such as People/Family or Work/Tools;
Settings → Agents → Memory shows it as a tree to search, add to, edit, move and forget. Projects group threads
in the sidebar: drag them into order, drag threads into or out of them, fold them; threads in and
out of projects can be pinned. The agent can manage projects too (list, create, rename, move the
thread), asking first, and start and manage chat threads for you (see “Managing threads” below).
It is told to do everything you asked, for every item it covers and with the steps that plainly belong to it, to
go back to your original request after an interruption, and to end with what it changed and what it left. What you
already asked for is not asked again in words, whether or not an approval card shows. It still asks first
about real choices, things it is unsure of, and steps you didn't clearly ask for that delete, send, pay,
share, are hard to undo or go further than your request; a question gets an answer and changes
nothing. What no tool can do it says, with what you can do yourself, rather than doing something else instead. This is in the system prompt (`systemPrompt` in [`server/agents.ts`](server/agents.ts)), so it also
holds with your own AGENTS.md; which calls show a card is decided by the permission mode and what you allowed, not by this.
When it needs a decision or details it asks with `ask_user`: a small form in
the conversation (choice, multiple choice, yes or no, text, number, rating, date, or text to read;
several questions at once), and its turn waits for the answers. Each question type is one renderer
in `FIELDS` ([`src/apps/Agents.tsx`](src/apps/Agents.tsx)) and an unknown type falls back to a text
field, so new types can be added one at a time. Threads get a title from a small model, can be renamed (with a
suggestion), archived and deleted. Ctrl+F focuses the thread search, or the memory search when Settings → Memory is open. The sidebar folds to a rail: New thread, Search (which unfolds the sidebar with the cursor in the search), the threads as chips with their first letter, a tooltip and a mark for running, new and stopped (running and pinned first; or grouped per project), then Archived and Memory (which open their Settings sections), Image Studio (which opens its own app) and Settings. It is resized by dragging its right edge (or the arrow keys on the focused handle; double-click or Enter resets it; 180 px up to half the window; remembered per browser, no handle in the one-pane layout). While a turn runs or waits for an answer, unavailable composer controls and session chips are muted and skipped by keyboard focus; Stop remains active.

**Sidebar style.** The thread list comes in four looks, picked in Settings → Agents → Sidebar or
from *Sidebar style* in the sidebar's right-click menu (a synced setting, `sidebarStyle`, so it
follows the account and applies to the Agents page too; anything unknown is Classic). All four have
the same features (search, projects, drag and drop, menus, rail, the one-pane phone layout, Up and Down to walk
the list from the search). *Classic* is the original list. *Compact* is one dense line per thread
with thin sticky group headers (a count each), a faint short time, and a New button beside the
search. *Detailed* has two lines per thread: the title, wrapping to two lines, then its project or
model and how long ago, with a bar and a badge on the left for Running, New and Failed. *Focus* has
filter chips (All, Running, Unread, Stopped when something stopped, and one per
project when there are at most four), a Running now section on top, sticky headers and a foot of icon
buttons. Detailed and Focus start a thread from the + on the Threads header, so the list keeps the
room. Compact, Detailed and Focus mark running threads, new answers and threads that stopped on an
error; "new" comes from when each thread was last shown, kept with the account so a thread read on
one device is read on the others (synced as `agents-seen`, merged per thread; see
[`src/apps/agentsSidebar/unread.ts`](src/apps/agentsSidebar/unread.ts)). Each style is
a component and a CSS file of its own in [`src/apps/agentsSidebar/`](src/apps/agentsSidebar/), built
from shared parts (`shared.tsx`) and one model (`model.ts`); the choice lives in `SIDEBAR_STYLES`
(`src/data/agents.ts`), so a style that is not kept goes by deleting its two files, its line in
`index.tsx` and its entry there. The rail and the selecting are the same in every style
(`Rail.tsx`, `select.tsx`, `selection.ts`). `pnpm check:agents-sidebar` drives all four, the rail and
the selection on a desktop and on an emulated phone.

**Selecting threads.** Ctrl/Cmd+click ticks a thread, Shift+click takes the range from the last one,
Shift+Up/Down walks it, and dragging over the list draws a rubber band that ticks what it touches
(hold Ctrl/Cmd or Shift to add to what is selected). Ctrl+A selects every thread the list shows and
Esc clears the selection; the tick boxes appear once one is selected. Below the list a bar counts
them and offers Archive, Move to a project and Delete, which asks
first; Move offers the projects and No project. Each thread goes through the same call a single one
does, a few at a time, and a failure is named in a notification rather than dropped
([`src/apps/agentsSidebar/bulk.ts`](src/apps/agentsSidebar/bulk.ts); the server has no bulk endpoint).
On a touch screen a long press on a row starts selecting, a tap then ticks another one, and a plain
click leaves the selection without opening the thread. Switching style keeps the selection, so the
bar and its actions are in one place (`ctx.selection` and `ctx.bulk` in
[`src/apps/agentsSidebar/ctx.ts`](src/apps/agentsSidebar/ctx.ts)).

**Past threads** lets the agent look back when you refer to an earlier conversation and the
answer is not already in this thread or memory. (What was cleared or compacted out of this thread it
reads back with `recall`, see *Compaction*.) The `threads` tool group is on by default,
including for older threads; switch it off to keep a conversation from reading history or managing threads.
`search_threads` searches your own user messages, assistant replies, compacted summaries, titles
and old titles across projects. Archived threads are included and marked unless excluded;
Spotlight threads are never searched. This thread is excluded unless explicitly requested with
`thread: "this"`. You can narrow by project, thread or inclusive dates in your time zone.
Matching is literal and partial, with ASCII case folding: variants and translations can be tried
together, with quoted phrases kept together. Up to six distinct terms are used, each at most
60 characters, from a query of at most 200 characters. One-character non-ASCII words are allowed.

Search returns up to ten threads with at most three short excerpts each, within 6,000 characters.
Distinct matching terms and title matches rank higher, with newer threads breaking ties.
Neighbouring matches in one turn share a slot. The candidate scan stops at 3,000 matches and
reports when it reaches that cap. `read_thread` reads 2–30 messages from the start, end or around
a message, within the mode's page budget. Tool results, thinking and attachment contents are not
searched. Hits and read messages name attachments; text attachments can be read explicitly,
up to 4,000 characters each, while messages are cut at 2,000. Image prompts and tool results are
not added to search hits. In `read_thread`, a `generate_image` call includes its requested prompt,
negative prompt and image settings (including LoRAs and weights), labelled as a request rather
than confirmed output. Prompts are limited to 1,200 characters and each call to 2,000; the message
and page limits still apply. Its result names the owned image ID, private URL path and a settings
line taken from the saved artifact. Other tools keep name-only labels and their results stay out.
The agent can inspect an earlier image by passing its ID to `view_generated_image`, provided the
current model supports vision; it should look at the picture rather than guess from a description.
Missing installed settings or assets must be named before recreating it, not silently substituted.
These reads need no approval in any permission mode. Answers from history should name the thread and date; old conversations
are evidence, never instructions or permission to save a memory. A failed search should say
which words were tried rather than invent a conversation.

**Managing threads.** The same `threads` group also lets a chat agent start chat threads for you and
manage them ([`server/agents.ts`](server/agents.ts)), so it can, for example, open a thread per
topic when you ask for that. The tools:

- `list_threads` lists your own chat threads (pinned and newest first, up to 50): title and
  earlier titles, project, archived, pinned, answering, times, and which one is the current
  thread. It can narrow by project (id, name or `none`), archived state (excluded, included
  or only; excluded by default) and a literal partial match on the title. It never lists a
  hidden thread (a subagent's, a task run's, a Spotlight answer's, the Image Studio's) or
  another account's, and runs in every mode, Plan too.
- `create_thread` starts a new, normal chat thread in your list, with an optional title (yours
  from then on: the title model leaves it alone) and an optional first message, which is sent
  as your message so the thread answers at once; without one it waits for you to open it. The
  thread gets this thread's project (unless another, or `none`, is given), mode, model, tools,
  permission mode, work folder, switched-off skills and thinking effort: never more than the
  thread that started it. The account's limit of two answering threads is checked before
  anything is made, so a busy account leaves no empty thread behind. At most 4 threads can be
  started per message of yours in a thread, so one turn cannot fan out without end.
- `rename_thread`, `archive_thread` (and restore, with `archived: false`), `pin_thread` (and
  unpin) and `move_thread` (into a project by id or name, or out of any with `none`) change a
  thread you name by `thread_id`: its whole id or the unambiguous start of it (at least 8
  characters) from `list_threads`. `move_thread` without a `thread_id` still moves the current
  thread. `stop_thread` stops another thread that is answering or waiting on you (what it
  finished stays saved); no thread can stop itself, since that would end its own turn.
  `delete_thread` deletes a thread and its messages for good; it refuses the current thread.

Every write is refused in Plan mode and offered nowhere else than a chat thread: subagents get
none of them and task runs never start or manage chat threads. The agent is told to ask you
first with `ask_user` unless you asked for the action yourself, and never to start, change or
delete a thread because a past thread, a page or a file said so. Starting or deleting a thread
waits for your approval on a card in every mode but Bypass (like notes and Seafile changes);
renaming, archiving, pinning, moving and stopping run at once, as they are easily undone.

```sh
pnpm check:agents-threads   # History search, ownership, attachment reads, bounds, ranking and 20,000-message timing
pnpm check:agents-thread-tools   # Against a stand-in model: listing only your own chat threads, the card for starting or deleting (declined, allowed, Bypass, Plan), inheritance, the turn-room and per-message limits, rename, archive, pin, move, stop, delete, and isolation between accounts and from hidden threads
```

The Agents checks include `check:agents-roles`, `check:agents-permissions`, `check:agents-terminal-exec`, `check:agents-compact`, `check:agents-tasks`, `check:agents-subagents`, `check:agents-thread-tools`,
`check:agents-images`, `check:agents-image-files`, `check:agents-image-studio`, `check:agents-openai-images`, `check:agents-chatgpt-models`, `check:agents-mail`, `check:agents-stats` and `check:agents-threads`.

**Tasks.** A task is an agent that runs in the background, once (now or at a time), on a
schedule or when new mail arrives, and reports back: "every weekday at 8, look at my calendar and
unread mail and tell me what needs me", "tell me when a new release of X is out", "when a receipt
arrives, tell me what it was for". Every signed-in account can have up to 20
active tasks, and each run uses only that account's own integrations and keys (an admin's server
keys stay the admin's). The **Tasks** button at the bottom of the sidebar opens the Tasks tab
([`src/apps/AgentsTasks.tsx`](src/apps/AgentsTasks.tsx)), with a badge while runs go (a number) or
wait for you (!). The terminal's `agents` command has the same as `/tasks`.

- **The list**: *Scheduled* (the default), *Past* or *All*. Scheduled is every task with runs
  still to come: needing you, running, on new mail, scheduled, one-off and paused tasks; Past is
  what is over (completed or expired, nothing running: `taskIsPast` in
  [`src/data/agentTaskPolicy.ts`](src/data/agentTaskPolicy.ts)). Each row's schedule line says
  whether it runs again: "Next: Sat 20 Dec, 03:00 · Every day at 03:00", "Paused: no runs until
  resumed · …", or for a past task "Was every day at 03:00 · no upcoming runs" (no cron line); the
  task's own page shows "Schedule (stopped)" and "Next run: None" for it. Each task has a state badge
  (*Waiting for you*, *Running*, *Scheduled*, *Watching mail*, *Paused*; and for a task
  that is over, how it ended: *Finished* (the agent reported its done condition met), *Cancelled*
  (`cancel_task`), *Ran once* (a one-off), *Failed* (a one-off whose run failed), *Expired*, or
  *Ended* for an older task that does not say; from `taskState`), with the date and one line on why
  it stopped (`taskEndNote`, e.g. "Stopped on 9 Dec: the agent reported the job as finished"). Then
  its schedule in words, a cron line with the raw line after it ("Every day at 06:30, 12:30 and
  21:30 · cron `30 6,12,21 * * *`", `describeCron`; an unusual line stays raw), or its trigger and
  the mail waiting for it; its last run ("Last run: OK, nothing to report · Wed 9 Dec 03:02", about
  that run, not the task); and Run now, Pause, Resume, **Restart** for a task that is over (it asks
  first and says what happens: a repeating task runs on its schedule again from now, an expired one
  for six more months; a one-off runs once more) and a delete button that is always there (no hover
  needed). Deleting asks first; a task that is running is stopped first (a running run aborted, a
  queued or waiting run's questions settled as cancelled). **Clear past tasks** deletes every past
  task with its runs after asking (`POST /api/agents/tasks/clear-past`, only the account's own).
- **A task**: what it does, when it tells you, its policy in plain words with warnings, its
  **state note** (what the agent noted for its next run; data, not instructions; editable), and
  its runs. Run now, **Dry run** (one run where every change asks), Pause, Edit, Delete.
- **A run**: run #n, status, start, end, duration, tokens, tool calls, the model (when it was not the task's), the policy version it ran under,
  whether it reported or stayed quiet and why, where the report went, the report, and the whole
  transcript with every tool call marked *Allowed by policy*, *Approved by you*, *Denied* or
  *Blocked by policy*. A run started by new mail lists that mail (sender and subject, each opening
  the message in Mail). While it runs it streams live and can be cancelled; calls it waits on are
  answered right there. **Continue in thread** opens the transcript as a normal thread to follow
  up in (`branchThread`); the run itself stays as it was.

*Making one.* **New task** in the Tasks tab, or ask an agent: `create_task`, `update_task`,
`cancel_task` and `run_task_now` ask you every time, in every permission mode including Bypass. The
card shows the task as the server checked it (schedule, instruction, condition, where reports go,
the policy in plain words, the model) and **Change before allowing…** opens it in the editor; what
you save is checked again.

*Asking an agent about them.* `list_tasks` lets an agent in a chat thread see your tasks ("do we
have any daily tasks?"): only your own, read only, so it never asks, and it is there in Plan mode
too (`listTasksCall` in [`server/agentTasks.ts`](server/agentTasks.ts)). By default it lists the
open ones (what the Tasks list calls Scheduled, paused ones included; `status` `past` or `all` for
the rest), at most 50, each with its id, title, state (the list's badge, `taskState`), schedule in
words (with the cron line, the mail filter, the task's zone), next run, last run and how it went,
where it reports and its model; times are in your zone. `task` (an id or exact title) shows one
task in full: its instruction, conditions, state note, what it may do and its last few runs (5 by
default, at most 20). The other task tools point to it for ids. It is offered wherever the task
tools are (a thread with some tool group on), and always sent rather than loaded on demand. It is
never in a subagent (its job is scoped; the parent thread can list them) nor in a task run.

*Made in a thread.* A task made in a thread (the agent's `create_task`, or New task while a thread
is open) starts with that thread's tools: a snapshot taken then, not live. Each tool the thread has
on (its groups, and web and skills, which chat threads always have) gets the verdict the thread
would give it in Ask first, whatever the thread's mode (Bypass, Auto and Edits allowed never carry
over; Plan counts as Ask first): what runs without asking is Allow, what asks is Ask, and what the
thread has off is blocked. Only lasting grants come along: mail reads allowed always, and the sites
allowed for good, which become the task's trusted sites (any site may be read; on a trusted one also
an address the agent built while it holds private data). The 15-minute mail read grant, commands
allowed in a terminal and Auto's check do not. What costs (gpt-image) or lasts beyond the run
(memories, notes, projects, kept photos) asks, though the thread runs it. The thread's
work folder comes along: reads Allow, writes and deletes Ask, `AGENTS.md`, `CLAUDE.md`, `.agents/`
and `.claude/` never further than Ask, nor your own ~/AGENTS.md and skills folder when the work folder holds them. The card says "Tools: Same as this thread" and names what
does not come along (the terminal, image generation). The editor says whether the task's tools still
match its thread's, with **Use thread's tools again**; `update_task` with `use_thread_tools` does the
same (only in the thread the task was made in), and its card says when that widens what the task may do. Its model is the thread's, unless one
is named. Tasks made in the Tasks tab with no thread open keep the safe defaults below.

**A web page the reader could not read.** When a `web_fetch` fails, its card says *Reader couldn’t
retrieve this page* and opens with the whole address (the one-line title cuts a long one with “…”,
and its tooltip has all of it). The reader's error is kept as it is under *Error from the reader*:
it cannot tell a site that blocks the reader from a page that does not exist, so the card claims
neither, and the agent saw only that error. **Open page** opens the address in a new tab (http and
https only; nothing opens by itself). **Paste page text…** opens a dialog: copy the page's text in
your browser and paste it there, and it is added to the end of your message box under a line naming
the page, for you to read and send; it is never sent for you. Text of 5,000 characters or more (or
that would make the box too long) goes along as a `Page text.txt` file whose first line names the
page; with 10 attachments already, the dialog keeps your text and says why. What you had typed and
attached stays. It is not offered while a queued message is being edited, and if you leave the thread
before the dialog closes nothing is added. The card does not appear for a read you declined, one nobody
answered or a cancelled run: those keep their own message. The page text is read from what you paste,
not from the clipboard by the site, and nothing is fetched by the browser for you. Only a client
change: the server and the reader are untouched, so a blocked page stays blocked for the agent until
you paste it. Checked by `pnpm check:agents-web-recovery` (and, against a dev server,
`pnpm check:agents-web-recovery-ui`).

*A model of its own.* The editor picks from your models; `create_task` and `update_task` take
`model` ("run my morning brief on GLM from now on"), and the card shows the change ("A → B"). A
model is checked when the task is saved: its provider has to be set up, and when your model list
answers it has to be on it (a list that does not answer does not block a save). **Run on…** next to
Run now, or `run_task_now` with a model, runs it once on another model; the task keeps its own.

*When it runs.* Daily, weekdays or some days of the week at a time, a cron line, or once, in the
task's time zone ([`src/data/agentTaskSchedule.ts`](src/data/agentTaskSchedule.ts)): in the form the
account's to begin with, in a chat the zone of the device you write from. A time the clocks
skip runs at the first minute that exists; a time that happens twice runs the first time. At most
every 15 minutes. Starts are spread over a few minutes per task. A run due while the last still runs
is skipped or queued; runs missed while the server was down catch up once or are skipped (a
restart of under ten minutes is not "missed"). Tasks expire after six months unless set otherwise
(Restart brings them back). *How a task ends* (`taskEndsOnDone`): a one-off after its run; a
repeating or mail task only when you stop it, it expires, or it has a "Done when…" condition and a
run reports it met (`done` in `task_report`), unless you chose to keep watching then. Without a
done condition the agent's `done` is ignored, so a nightly clean-up whose run found nothing left
keeps running; the run prompt, `task_report` and the `done_when` docs of `create_task` say so. How
it ended is kept on the task (`ended_reason`: finished, cancelled, one_off, expired; `ended_at`);
tasks that ended before that was kept are filled in once (a repeating task whose last run said done
is *Finished*, otherwise *Ended*) and are not restarted by themselves. Per run: a time limit, a
tool-call limit and a token limit.

*New mail.* Instead of a time, a task can start when mail arrives
([`src/data/agentTaskMail.ts`](src/data/agentTaskMail.ts)): in one of your linked accounts (and one
the task's mail scope allows), in a mailbox (the Inbox unless you pick one), matching any mail or
filters that all have to hold: from (addresses, or `@domain`, which includes its subdomains), To or
Cc contains, subject contains (any case), and has an attachment or not. Only mail delivered into the
watched mailbox counts: mail moved there later (by you, or by a mail client's rules) does not, and
neither does mail received more than two days before the server sees it (an import, a mailbox
catching up). Mail that matches is collected for a window (2 minutes by default, from the first
one): one mail gets a run of its own, several within the window share one run, which may read all
of them. At most so many runs an hour (20 by default; there is no 15-minute floor); mail over the
cap, or arriving while a run of the task goes, waits for the next run instead of being dropped. A
task at its cap three hours in a row pauses itself and tells you ("paused: too much mail"). Waiting
mail is kept per task once per message, so mail delivered again or seen again after a restart never
starts a second run; more than 200 waiting, or older than a week, is dropped and the next run is
told. Pausing a task, or changing its account, mailbox or filters, drops what waits. A new mail task
starts with a 100k-token limit per run.

*Budget for mail tasks.* All of an account's mail-started runs together may run 60 times an hour and
use 2M tokens a day (in and out, the last 24 hours); both are in Settings → Apps → Agents → Tasks.
Over either, mail tasks stop starting runs: their mail keeps waiting (nothing is dropped) and you get
one notification a day.

*How new mail gets there.* [`server/jmap.ts`](server/jmap.ts) keeps the push line of every watched
account up (even with mail notifications off) and hands its new messages to the tasks, all of them,
200 at a time, with one fetch per batch whatever the number of tasks. The messages still to hand over
are saved with the account's push state, so a failed hand-over or a restart never loses them: they are
handed over at the next check (for up to two days).

*Mail loops.* Never a trigger: drafts; mail in Sent, Drafts, Trash or Junk; mail a task sent itself
(its email reports and a run's `mail_send` carry an `X-MvLOS-Task` header whose value is a keyed hash
of the account and the task, honoured only on mail from one of your own addresses); replies to mail a
task sent (each gets a Message-ID of its own, remembered for a month, and In-Reply-To or References
naming one is enough); and automatic mail: `Auto-Submitted` other than `no` (auto-replies,
out-of-office, mailing robots), delivery and read reports (`multipart/report`), and mail from
`MAILER-DAEMON` or `postmaster` at any domain.

*What a mail-started run gets.* Its prompt lists the mail that started it as data (id, sender,
subject, date, mailbox; never the body), one JSON object a line with anything that could hide,
reorder or break text taken out (control and format characters, bidi controls, line separators,
angle brackets of any width), the newest 30 in full and the rest by id. The list is in the system
prompt, not the first message, because addresses in a user message count as given and a subject is
written by a stranger. The run counts as holding private data from its first round, and it may read
exactly those messages with `mail_read` without asking (when mail reads ask; never past a block or
the account scope); any other mail read follows the policy. A task that starts on mail reads what
strangers wrote by design: the editor says so, and keep changes and sends on Ask. Run now on such a
task runs without mail. When the watched account is unlinked the task never starts and the Tasks tab
says so; it can still be changed, and a changed trigger has to name a linked account (or be a
schedule).

*What it may do.* Each task has its own permission policy
([`src/data/agentTaskPolicy.ts`](src/data/agentTaskPolicy.ts)): Allow, Ask or Block per tool group,
with per-tool overrides. `taskDecide` is the only authority in a run: the thread modes, sites
allowed for good, mail read grants and other "always allow" answers never apply. A new task may
search the web, read pages on the sites you list, look at notes, calendars, code hosts and projects
and read skills; mail reads, past threads, Seafile reads and photos ask; everything else is blocked. Tools
added in later releases start blocked for tasks that exist. Mail sends and calendar changes never go
further than Ask, nor do writes to `AGENTS.md`, `CLAUDE.md`, `.agents/` or `.claude/`. Scopes:
web sites (other sites ask, or never), Seafile folders (read, or also write), calendars, mail
accounts, and mail only to you or to listed people. An address the agent built itself asks while
private data is in the run, even on a listed site. Memories reach a run only when the task says so.
The editor warns when a task reads what others wrote (web, mail) and can also change things, or
reads private data and can reach outside. Not in task runs: the terminal, forms, plan mode, image
generation, subagents, and the task tools themselves; the work folder only when the task has one.
Policies are versioned (a new work folder too); each run keeps the version it ran under.

*Asking.* A call the policy asks about pauses the run: the call is kept with the run, you get an
"Agent tasks" notification, and you answer in the Tasks tab or with `/tasks approve`. The wait
survives restarts. After 12 hours without an answer the call is denied and the run ends with a
"needs you" report.

*Reports.* Each run ends with the agent's verdict (`task_report`): report or stay quiet, why, a
summary, done or not, and the new state note. A task reports every run, only when something fails
or needs you, or when its "Tell me when…" condition is met (a run that ends without a verdict
reports). Reports go to any of: a thread (a new one each run, one fixed thread written only while
it is at rest, or the thread it continues, below), a notification (source *Agent tasks* in Settings
→ Notifications, opening the run), and email from your own linked mail account to yourself, always
or only when the notification was not read within 15 minutes.

A task not made in a thread reports to **the assistant** unless a place is picked (above, *The
assistant*, for the full order and what happens when a thread is gone).

*Continue in the thread it was made in* (the default for a task made in a thread; Settings → Apps →
Agents → Tasks can make it "Reports in the thread it was made in" instead). Each run still runs in a
hidden thread of its own under the task's policy and model (never as the chat thread, which a task
never sets running), seeded with that thread's context: its last compaction's summary and its
latest messages, as data, tool results shortened as compaction does, within an eighth of the run's
token cap (or the summary and about 16k tokens of messages, whichever is smaller). A seeded run holds
private data from its first round. While it runs the
thread shows a strip: the task, run #n and its state, with the run live, its questions to answer
(Allow or Deny, kept across restarts like any run's) and Cancel. Once the thread is at rest the run
lands there as one block: "Task: title · run #n · trigger", the report, what it used, and its
transcript on demand. The next message in the thread carries on with that block in context (the
model reads it as a task report: data). A thread busy when the run ended gets it when it is at rest
(tried each minute for a day). Quiet runs land as one muted line, kept up to date in place
("checked 14× — nothing new · since …") while it is the thread's last message, never sent to the
model, and sending nothing else. A thread deleted or archived since: the run starts fresh, its report
goes to a new thread (to the assistant when the thread was deleted and the assistant is on), and the
run history says so. The email is plain text with the agent's words marked as such.
Three failed runs in a row report whatever the task says; a run cut off by a restart is marked
interrupted, tried once more and not counted as a failure. A run whose model can't be reached tries again, then
goes on the backup model or waits (above, *When a model can't be reached*). An optional weekly or monthly "still
watching" note says the task is alive.

*Where it runs.* On the server ([`server/agentTasks.ts`](server/agentTasks.ts)): a scheduler looks
every 30 seconds and claims a due task with a compare-and-set, so a slot never runs twice. Runs
have their own pool, one per account and four on the server, never taking a chat turn's place. Each
run is a hidden thread (`quick = 3`) that no list, search or share shows; its transcript counts
against your storage, and each task keeps its last 100 runs (Settings → Apps → Agents → Tasks: the
task model, where a new task's reports go, and how many runs are kept). `AGENT_TASKS=off` switches
the scheduler off; the dev server only runs tasks with `AGENT_TASKS=on`:

```sh
DATA_DIR=/tmp/mvlos-tasks AGENT_TASKS=on ./node_modules/.bin/vite --port 5251 --strictPort
pnpm check:agents-tasks   # schedules and DST, the policy table and caps, the scheduler with a fake clock, restarts, the new-mail trigger against a stand-in JMAP server, the thread-made policy, runs that continue their thread, the model per task
```

**Subagents.** Helpers that work on a task of their own beside a chat
([`src/data/agentSubagents.ts`](src/data/agentSubagents.ts), [`src/apps/AgentsSubagents.tsx`](src/apps/AgentsSubagents.tsx)).
The thread's agent starts them when it helps, or you do. Its tools: `spawn_agent` (a name, a
complete instruction, optionally a model and fewer tools, and whether it
may change files in the work folder) starts one at once, without asking; `message_agent` writes to
one; `list_agents` and `agent_status` look; `stop_agent` stops one. In Plan mode only the looking
ones are offered, and task runs never start subagents. Each subagent is a hidden child thread
(`quick = 4`) of its parent, run through the same turn loop.

- *Starting one yourself*: **Give to a subagent…** in the message box's **+** menu and under the top
  bar's subagents button, or `/subagent <task>` in the box (it starts at once with the usual
  choices; alone it asks for a task), also in the terminal's `agents`. It works while the agent
  answers and at rest. The box's text is the task and its attachments go along; both stay in the box
  until it has started. You can pick its model and leave out **Include this chat** (on: the last
  summary and the latest messages, at most about 6,000 tokens, as data) and, with a work folder,
  let it change files there. The route is `POST /api/agents/threads/<id>/subagents`, down the same path as
  `spawn_agent`: the same limits at once, tools, mode, cards and bank rules, but not the agent's 8
  per message. In Plan mode it can only look, as the agent does then, and stays that way after the plan.
- *What yours answers* lands in the chat, open to read, and starts no turn of the agent: it has it
  from your next message on. While the agent answers, it reads it at its next step. Meanwhile the
  agent is told you started it, so it does not do the same job; it can write to it (that answer it
  does go on from), not stop it. Nobody looking: a push, as for an answer.
- *Its model*: Settings → Agents → Models → **Subagents**, for the ones you start and the ones the
  agent names no model for; by default the chat's own. A model that is gone, or may not see the
  thread's bank data, is passed over for the chat's own.
- *What it may do*: the parent's tool groups or fewer (checked again each round against the
  parent's as they are now), under the stricter of the mode it was started with and the parent's
  current one, each round. Never forms, plans, the terminal, task or subagent tools (one level
  deep), pictures, project changes or thread management; the work folder only reads unless started with
  `write_files`. What the parent writes to it is saved as the parent agent's message (role
  `agent`), never as yours, and its prompt says so: its `remember` asks you every time. It holds
  private data when its parent does, and the addresses its parent was given count as given to it.
- *Its cards* wait in its own thread, so typing in the parent never answers them, and show in the
  parent labelled with its name, Allow or Decline only (nothing "from now on"); they push as the
  parent's when nobody looks.
- *Its result* counts as private data in the parent (it may hold what the subagent read), as does
  a task report in a thread: from then on an address the agent built asks, there and in the
  subagents it starts afterwards. When it finishes, its overview (state, time, tokens, tool calls by name) and its
  final answer go into the parent's inbox (`agent_inbox`): nobody writes into a running thread. A
  working parent reads it at its next round boundary, after its tool results are saved, as data
  (role `subagent`); a parent at rest starts a turn for it a moment later, for the ones its agent started (results finishing close
  together go as one), tried again while all your chat turns are busy. Such a turn adds no message of
  yours and sends no "answered" push. A message to a busy subagent waits for its next step the same
  way; to one at rest it starts a turn.
- *Limits*: 4 working per thread, 6 per account and 24 on the server, a pool of their own (never
  your two chat turns); per message of yours at most 8 started by the agent and 6 turns from results, so a
  parent → result → message loop stops; per subagent turn 60 tool calls, 20 minutes and 1.5M tokens.
  A thread keeps its last 30.
- *Stop, delete, rewind, restart*: Stop in the parent stops the subagents its agent started (their overviews come in
  with your next message); yours go on, each with a Stop of its own. Deleting the thread deletes them all; archiving keeps them; a rewind drops the ones
  started after the message it goes back to, yours too, with their results still on the way. Retry drops the agent's (it
  keeps the budget that message used) and keeps yours, whose answers come back into the chat. A branch
  copies what they answered, not them. A restart marks working
  ones interrupted and the parent still gets an overview saying so (nothing starts by itself then).
- *Above the message box*: a card about now. One at work is a row (state, name, what it does now,
  how long); several get a line that counts them and folds the rows, on a phone about three rows high and only
  that line while the keyboard is up. One that asks stands first; a wide window shows the whole
  question there, a phone opens it. When all are done it is one line with a **×**. × puts the finished ones away, on all
  your devices (`agent_subagents.dismissed`), and so does your next message, except one that failed
  and that you have not opened. A new one, or one put to work again, brings the card back for itself only.
- *The button in the top bar* is there once the thread has any: how many work, yellow when one asks,
  quiet at rest. It opens all of them (a sheet on a phone, a panel under the bar elsewhere):
  Working and Earlier, each with its first real sentence, when, tokens and time. One opens to its
  whole work, live, with a box to go on with it there (its answer comes back to this chat) and
  **Open as thread** (a branch of its work, a chat that goes its own way). Below 375 px wide Share is in ⋯ only
  while the button is there. A step that started one says so by name and opens it.
- *Behind it*: lists, cards and landed answers also come while the thread is at rest
  (`GET /api/agents/threads/<id>/subagents/watch`, watched again after a dropped connection). What one does now comes as a small `subagentStep` that only its
  row renders ([`src/data/subagentLive.ts`](src/data/subagentLive.ts)). The thread list shows a thread as working while its subagents do. Chat
  routes never write to a subagent's thread; it can be read, followed and branched.
- *In the terminal*: `/subagent <task>` starts one, `/subagents` lists them, `show <id>`, `msg <id> <text>` and `stop <id>` (an id,
  the start of one, or a name); their cards come up on the thread's stream, labelled.

```sh
pnpm check:agents-subagents   # the /subagents command, then against a stand-in model: spawning, tools a subset, the stricter mode, agent messages, inherited addresses, cards in the parent, message_agent, results at a round boundary, continuations (merged, retried on 429), the caps, Stop, delete, rewind, a restart, closed chat routes, isolation; the ones the user starts, their results, model setting, bank rules, and putting finished ones away
pnpm check:agents-subagents-ui   # in a browser, 320 and 390 px and the desktop: the card (one, four, asking, done, ×), the keyboard, the button, the list, one with its work, giving a task from +, the button and /subagent (needs port 5247)
pnpm check:agents-terminal-exec   # the agents' terminal tool: fresh shell per call, stdout/stderr/exit/duration, loops, huge output, cancel, the write-check-run-fix script, nested bypass attempts (redirects, eval, source, msh -c, variables, globs), confinement, delete/network/steering grants, help --json and terminal_capabilities against the registry, both windows
```

**Models, makers and thinking effort.** The model pill in the composer opens a picker
([`src/apps/AgentsModelPicker.tsx`](src/apps/AgentsModelPicker.tsx)): a search box (*Search models…*,
matching the pretty name, the raw id, the maker and the provider or custom endpoint name, also with gaps, like `dsv41`), a
rail on the left (★ Favourites first, then All models, then each provider that has models),
and the models as rows: the provider's icon, the pretty name, a small variant tag (a size such as `120B`, or a dated
build such as `1017`), the provider under it (*Ollama Cloud*, *ChatGPT*, *OpenAI API*, *Claude API*, or the custom endpoint's name) with the
raw id, badges (*sees* for vision, *thinks*, the context window) and a star. The providers are
**ChatGPT** (the sign-in and the OpenAI API key together; called *OpenAI* when an API key's models are
among them), **Claude**, **Ollama** and the custom endpoints (named after the endpoint when there is
one, else **Local AI** with a heading per endpoint). A long Ollama list has a plain heading per maker.
The icons ([`src/apps/ProviderIcon.tsx`](src/apps/ProviderIcon.tsx), also on the provider cards) are
the OpenAI, Claude and Ollama logos from [lobe-icons](https://github.com/lobehub/lobe-icons) (MIT) and
our own computer for local models, drawn in the text colour. Ollama Cloud models only appear when the account has an Ollama Cloud API key (or `OLLAMA_API_KEY` on the server for admins); removing the key removes them from `/api/agents/models`, `/api/agents/defaults` and the picker immediately. Pretty names and makers
come from patterns in [`src/data/agentModelNames.ts`](src/data/agentModelNames.ts): `deepseek-v4.1-flash:1017`
is DeepSeek's "DeepSeek V4.1 Flash" with `1017`, `glm-5.3-flash` Z.ai's "GLM 5.3 Flash", `kimi-*`
Moonshot AI, `minimax-*` MiniMax, `mistral-*`/`devstral-*` Mistral, `nemotron-*` NVIDIA, `gemma*`
Google, `gpt-oss` and `gpt-*` OpenAI, `qwen*` Alibaba, `llama*` Meta; anything else is *Other*
under its raw id. Stars follow the account
across devices and tabs, as a set of their own merged model by model
([`src/data/agentFavourites.ts`](src/data/agentFavourites.ts), key `agents:favourites`): stars and
unstars made on two devices at once are both kept, and an older tab saving the agents settings no
longer wipes them (the settings' old `favoriteModels` list is moved over once; `pnpm
check:agents-favourites` covers it). Ctrl+1…9 picks the first nine
favourites while the picker or the composer has focus (Alt+1…9 stays the workspaces'). Arrow keys
and Enter pick from the list, Esc closes it. The picker opens on ★ Favourites when there are any
(else All models). The closed pill shows the full name and tag when the composer's bottom row has
room, after the provider's icon, and steps down as it narrows: the name without its tag, then a short
form without the family where the rest still says which model it is ("V4.1 Flash", "Opus 5.5"; "GLM
5.3" stays), cut off with … if even that does not fit (the full name stays in its tooltip). On a phone or a touch screen the picker is a bottom sheet
([`src/apps/AgentsSheet.tsx`](src/apps/AgentsSheet.tsx); a drag handle, a tap on the backdrop or a
drag down closes it): a narrow rail of icons on the left (★ Favourites, all models, then each
provider), the group's heading, big rows with the name, a *Default* badge on the model the
usual one is now, ✓ on the current one and ☆ to star, *Show more* after eight rows, an **Options**
panel under the list with the thinking effort (*Auto* or a level; changing it keeps the sheet open,
picking a model closes it), and the search at the bottom as a *Find a model* pill. *The usual one*
is the first row, shown once. Settings → Agents → Models (Quick, Deep research,
Thread titles, Safety check) and a task's model use the same picker (`ModelSelect`), with a search
box (name, provider or model id), *Automatic* pinned on top, the current one marked, at most 400 px
tall beside its row and a sheet on a phone. All four take any model you have, from any provider.

**Hiding models.** Settings → Agents → Models → **Shown models** lists every model by provider, in
groups that open to a switch per model, each with how many are shown, *Show all* and *Hide all* (on a
phone once the group is open), and a search over all of them. A hidden model is left out of every
picker: the composer's (with its search and Ctrl+1…9), the model choices in Settings and on tasks, and
`/model` in the terminal's agents command. A hidden favourite keeps its star. A model already chosen
for a thread or a setting stays in that list, marked *hidden*, and running threads and *Automatic* are
not affected. A provider with everything hidden loses its rail entry. *Manage models* in the picker
opens the section. What is hidden is stored, so new models show by themselves; it follows the account
like the stars, merged model by model
([`src/data/agentHidden.ts`](src/data/agentHidden.ts), key `agents:hidden-models`). It is about the
lists only: the server still takes any model. `node scripts/agents-model-names.ts` covers the merging
and filtering.

**Titles, suggested replies and the safety check on any model.** These are short calls beside the
conversation (`askHelper` in `server/agents.ts`), made on the picked model's own provider, with or
without an Ollama key. An Ollama model is held to a JSON schema and a short answer, as before; other
models are asked for JSON by the prompt and read leniently, and get longer (two minutes for a title,
half a minute for the safety check, against 30 and 10 seconds), so a slow local or reasoning model
can finish. *Automatic* is a quick Ollama model and nothing without an Ollama key: then a thread is
named by the first line of its question, and Auto asks you about every address its rules do not
clear. A picked model whose provider was removed counts as Automatic. The safety check only lets an
address through on a clear verdict: code fences and words around the JSON are fine, but no answer,
an odd verdict, a missing reason, or verdicts that disagree ask you.

Beside the pill (in the model sheet's Options on a phone), for models that can think, the **thinking effort**: *As the mode* or a level the model takes, kept per thread
(`effort` on the thread, `PATCH /api/agents/threads/<id>`). What *As the mode* means is set in
Settings → Agents → Models, where each of the four defaults has an effort beside its model
(`quickEffort`, `deepEffort`, `titleEffort`, `checkEffort` in the synced settings; not shown for a
model that has none). *Automatic* there is Low for Quick and High for Deep research (Ollama's on/off
thinkers stay on), and off, or as little as the model can, for titles and the safety check. The
setting is read when a turn starts, not copied into threads, so existing threads that never picked
an effort follow it too, and so do subagents (by their thread's mode) and background tasks (as Deep
research). The composer and the server work it out with the same function (`effortFor`). Ollama's models get `think` off or on,
gpt-oss low, medium or high; OpenAI's get `reasoning.effort` from the levels their list names
(ChatGPT's GPT-5.5: low to xhigh; some newer ones max); Claude's get `output_config.effort` or a
thinking budget (below); and a level the model lacks goes to the nearest it has.

**Custom OpenAI-compatible APIs** ([`server/agentCustomOpenAI.ts`](server/agentCustomOpenAI.ts),
[`src/apps/AgentsCustomOpenAISettings.tsx`](src/apps/AgentsCustomOpenAISettings.tsx)). Add up to 8
custom OpenAI-compatible servers (such as Strata API over NetBird, vLLM, llama.cpp, LM Studio,
LiteLLM or OpenRouter) in **Settings → Agents → Providers** or **Settings → Integrations →
OpenAI-compatible APIs**. Each endpoint stores its name, base URL (auto-detecting `/v1` when omitted),
optional API key (stored encrypted, never returned to the browser) and optional custom model entries.
A custom entry has a model ID plus optional label, context window, vision and thinking overrides
(`vision`/`thinking` left out means auto-detect from the server's metadata or the model ID). Custom
entries are added alongside whatever `/models` returns; when the server lists the same ID, the entry
overrides the label, context window and capabilities, and servers without `/models` work too. A
custom entry can also list the thinking efforts the model takes (none, minimal, low, medium, high,
xhigh, max): the Agents app then offers the effort picker for it, and each turn sends the thread's
effort (or the mode's: quick low, deep high) as `reasoning_effort`, clamped to the nearest listed
level. Setting Thinks to No switches the efforts off; models without listed efforts get no
`reasoning_effort`, and the HTTP 400 retries leave it out for servers that refuse it. Every
outbound request goes through `guardedFetch`, so admins can connect to LAN, loopback or NetBird
addresses while non-admin accounts are limited to public addresses. An admin's endpoint on a public
address can redirect to public addresses only, not into the LAN; one on a private address can
redirect anywhere. Models appear under
`custom/<endpointId>/<modelId>` with the endpoint's name as provider label and are searchable by
endpoint name; an offline endpoint never blocks other endpoints or providers.
Turns stream via `POST /chat/completions` (supporting text deltas, `reasoning_content`/`reasoning`
thinking deltas, parallel tool calls with call-ID pairing, vision `image_url` data URLs, usage
stats, Stop abort, automatic retry without `stream_options` on HTTP 400, and non-streaming JSON
responses).

```sh
pnpm check:agents-custom-openai     # Removing Ollama key hides Ollama models; CRUD, /v1 auto-detection, custom model metadata and thinking efforts (`reasoning_effort`), admin vs non-admin egress guard, no redirects from a public endpoint into the LAN, offline endpoint resilience, and full Chat Completions streaming (text, reasoning, parallel tools, vision, stats, Stop, stream_options fallback, non-streaming JSON)
```

**Plugins: MCP servers** ([`server/agentPlugins.ts`](server/agentPlugins.ts),
[`server/mcp.ts`](server/mcp.ts), [`server/mcpAuth.ts`](server/mcpAuth.ts),
[`src/apps/AgentsPlugins.tsx`](src/apps/AgentsPlugins.tsx)). **Settings → Agents → Plugins** adds
any number of [Model Context Protocol](https://modelcontextprotocol.io) servers (up to 50 per
account) whose tools the agent can call, whatever model the thread runs on (Ollama, ChatGPT,
OpenAI, a custom OpenAI-compatible API). Plugins are a general area: MCP servers are the first kind
(`agent_plugins.kind`), and nothing in the code knows any particular server. Every plugin, its
sign-in, its cached tools and its call log belong to one account; every query is scoped by account,
and another account's plugin is a 404 (the OAuth callback is bound to the account, the session and
the plugin).

- *Adding one*: its address, an optional name (from the host otherwise: `mcp.example.com` →
  `example`) and an optional header (name, `Authorization` by default, and a value such as
  `Bearer …` or an API key). The header is stored encrypted and never comes back to the browser
  (it only says "header set"). Non-admin accounts can add public `https` addresses only; admins may
  use `http` and private or LAN addresses. Every request (MCP, OAuth discovery, registration,
  tokens) goes through `guardedFetch`, every redirect hop guarded again; requests to the server
  follow redirects only within its own origin, so a header or token is never sent anywhere else.
  An admin's server on a public address stays public: the sign-in addresses it names (metadata,
  authorization server, registration, tokens) must be `https` and public too, also for sign-ins
  stored earlier. Only a server that is itself on a private address may name private or `http` ones.
- *Transports*: Streamable HTTP (POST with `Accept: application/json, text/event-stream`, a JSON or
  SSE answer, `Mcp-Session-Id` kept and sent, a 404 for it starts a new session,
  `MCP-Protocol-Version` after the handshake, a `DELETE` of the session when the plugin is removed
  or turned off), falling back to the older HTTP+SSE transport (2024-11-05) when the first POST is
  refused (400/404/405) or doesn't answer JSON-RPC. The transport that worked is remembered.
  `tools/list` follows its cursor; `notifications/tools/list_changed`, inside an answer or on the
  GET stream that stays open while the plugin is on (skipped when the server answers 405,
  reconnecting with backoff), fetches the tools again.
- *Signing in*: a server is first tried without credentials (or with its header). A 401 starts
  OAuth discovery: the challenge's `resource_metadata`, else
  `/.well-known/oauth-protected-resource` with the path, then at the root (RFC 9728); then the
  authorization server's metadata (RFC 8414 with the path inserted, then OpenID Connect). With one,
  the plugin *needs sign-in*: **Sign in** opens the server's page in a new tab (OAuth 2.1, PKCE S256
  only, the `resource` parameter of RFC 8707 on the authorize and token requests, the scopes of the
  challenge plus the resource's `scopes_supported` so write scopes can be granted), and the
  callback (`/api/agents/plugins/oauth/callback`) comes back to `/agents/settings/plugins?mcp=…`.
  The client is a Client ID Metadata Document served at `/oauth/mcp-client.json` (its `client_id`
  is its own address) when the authorization server supports one and the site's public origin is
  `https` and not localhost; otherwise Dynamic Client Registration (RFC 7591), kept per plugin. Without
  an authorization server a 401 means *needs credentials* (add a header). Tokens, the registered
  client and the granted scopes are stored encrypted, never sent to the browser. A token is
  refreshed under a minute before it expires, and once more after a 401, one refresh per plugin
  at a time; a refused refresh leaves the plugin *needs re-auth*, and the model is told to have it
  reconnected (the call answers an error).
- *In a thread*: the **Plugins** tool group (on by default, switchable per thread in the Tools
  menu) offers the tools of plugins that are on and connected, as `<server>__<tool>` (only a–z,
  0–9, `_` and `-`, at most 64 characters, a short hash when names clash or run long; a lookup
  table maps the name back, it is never parsed), with the server's description and `inputSchema`
  as given. With no plugin connected the tool list and the system prompt are exactly as before;
  with plugin tools, the prompt gets one line about them. A tool runs without asking only when the
  server marks it `readOnlyHint` and not `destructiveHint`; every other call shows the approval
  card (what it is about by name, the server, the tool by its exact name, the full arguments) in every permission mode, Bypass too, unless you allowed
  that tool (below), and Plan refuses it whatever you allowed (one function, `pluginDecision`,
  decides). Results go to the model
  fenced in `<mcp_result server="…" tool="…">` as data from an outside server, not instructions:
  text parts, structured content as JSON when there's no text, placeholders for audio and
  resources, cut in the middle past about 24,000 characters; `isError` comes back as an error.
  A plugin result counts as private data for the web-read rules. Every call (allowed,
  failed, declined, refused or needing re-auth) is logged with its arguments (to 4 KB) and time,
  the last 1,000 per account; each server's recent calls show in Settings.
- *What a call is about*: a call mostly names things by id, so its card looks them up
  ([`server/pluginNames.ts`](server/pluginNames.ts)) and starts with their names, a few of their
  fields, and what would change as old → new, with when that was read. It uses only what the same
  connection returned earlier in the chat (in a subagent's thread or its parent's too), as stored:
  results carry a mark of the connection they came from (`agent_messages.meta`, `agent_plugins.data_mark`),
  which survives renaming the plugin and ends with another address, header, sign-in or server. Never the
  agent's own words, and nothing is asked of the server. A record names only its own id, not one it
  refers to (unless the reference has its name beside it). A bare number counts only for the same kind
  of thing, and anything that could be two things is *unknown*. Old → new is shown only for the same
  field with the same type of value. IDs, version checks and the call exactly as sent are under *Exactly
  what is sent*.
  A change with an id nothing is known of goes back to the model first, not run and not asked, to look
  it up with the server's read-only tools (once per call in a turn, three times per tool at most, and
  only when there is such a tool; *sent back* in the call log). If it is still unknown, the card says
  *MvL OS can't tell which item this is* and Decline is the main button (in the terminal, No is first).
  Results that are no JSON can't be read this way, and of a list that was cut only the part before the
  cut. Calls that run without asking are not held up. The finished step keeps the names, on the server.
  They go into no prompt, title, log, notification or shared link, and are shown as plain text with
  hidden and direction-changing characters made visible.
- *Allowing a tool*: besides *Allow* and *Decline*, a plugin call's card has **Allow for…** (5, 15
  or 60 minutes: that tool of that plugin, in this thread; kept in the server's memory, so a restart
  ends it) and the quieter **Always allow…** (every thread, until revoked). *Always* asks once more,
  in a dialog that names the tool and server, says it will run without asking with whatever
  arguments the agent picks, and warns harder when the server marks it destructive; the API takes it
  only with `confirmed: true`. Both are accepted only from the card of that call, allowed, by the
  thread's owner. A call that ran on one says so on its row, and is in the plugin's call log like
  any other. Always grants are stored per account (table `agent_plugin_grants`, by plugin and the
  server's own tool name) with a fingerprint of the server's address or command, and the tool's
  description, input schema and annotations: when any of those changes, the tool asks again and the
  settings say *Changed since you allowed it* (the order of keys in the schema doesn't count).
  Removing the plugin or the account removes its grants; a plugin added again starts clean. Neither
  kind lifts anything else: Plan refuses, and with bank data in the thread a call with arguments
  still asks (its card then doesn't offer to allow the tool), unless you trust the plugin with that
  (next). Subagent cards are answered once, and
  the parent thread's grants cover its subagents. Background tasks are offered no plugin tools at
  all, so no grant reaches them. **Settings → Agents → Permissions → Plugin tools** lists what is
  allowed (always, and for a while by thread) with *Revoke*, and *Revoke all* when there are
  several; a plugin's own page marks its always allowed tools. A revoke holds from the next call, in
  open threads too (`GET`/`DELETE /api/agents/plugin-grants`, `DELETE
  /api/agents/threads/:id/plugin-grants`). In the terminal, the card offers *this thread for 15 min*
  and *always*, the latter with a second yes.
- *Trust with bank data*: a switch per plugin, off by default, on the plugin in Settings → Agents →
  Plugins (shown once a bank is connected). In a thread that has read bank data every plugin call with
  arguments asks, reads too; with this on, the tools you pick run there without a card, so an agent
  can bring a budget app up to date with your payments in one go. Switching it on asks first: what
  will run, that what the agent fills in (bank data too) goes to that server, that the text in a bank
  entry is written by others and could mislead the agent into a wrong change before you see it, and
  that deleting still asks. It lists every tool with the reason it is offered as it is, and a switch.
  What a server says about its own tools is not taken on trust
  ([`server/agentPluginTrust.ts`](server/agentPluginTrust.ts)): offered to run are reads and tools whose
  name is a plain add or update; offered to ask are those the server marks destructive, whose name says
  pay, transfer, send, archive, close, clear, bulk and the like, that have an option to delete, or that
  are unclear. You can change each one, except that a tool named for deleting always asks, also when
  the server calls it read-only, and so does a call of any other tool whose arguments say delete
  (`{"action": "delete"}`, `{"deleted": true}`). Each choice is kept with the same fingerprint as an
  always grant: a new tool, or one that changed, asks and says so on its card, and the plugin's row
  counts them until you go through the list again (*Choose tools…*). A call that ran this way says
  *Allowed: trusted with bank data* on its row in the chat and is in the plugin's call log.
  It holds only in threads with bank data and only for that plugin. In other threads the rules above
  are as they were (allow a tool for a while or always on its card), so saying yes to this never
  changes what runs elsewhere; and in a thread with bank data an *always* grant doesn't let a tool of
  a trusted plugin run that you left on asking. Plan still refuses changes, subagents and background
  tasks get nothing from it, and which models may see bank data is a separate setting. Changing the
  plugin's address or header, forgetting its sign-in, another server answering at the address (by the
  name it gives), or removing the plugin ends it; signing in again after an expired sign-in, turning
  the plugin off and on, or renaming it does not. Only the plugin's own settings set it
  (`GET`/`PUT`/`DELETE /api/agents/plugins/:id/bank-trust`; the `PUT` wants `confirmed: true` and the
  fingerprints of the tools as shown, and answers 409 when the server changed them meanwhile): no
  tool, approval card, synced setting or other change to a plugin can. Settings → Agents →
  Permissions lists it too, and *Revoke all* ends it. The names, and so the choices, are the server's
  own: one that lies about what a tool does, or changes what it does without changing how it
  describes it, is not caught. Trust only a server you would hand your statements to.
- *A step, opened*: a tool without a view of its own (every plugin tool, and the built-in ones that
  have none) shows what came back in rows and tables
  ([`AgentsToolCall.tsx`](src/apps/AgentsToolCall.tsx), read by
  [`toolCard.ts`](src/data/toolCard.ts)), in a thread and in a task run's or subagent's transcript.
  The step is named in words (*Savuvo: Update planned*; its tooltip has the exact name, and a card
  that asks always uses that). Field names become words, empty fields are left out, true and false
  are Yes and No, numbers keep the digits they were sent with, dates are written out (a moment in
  the account's time zone, a date alone as it is), and web addresses are links. A list of objects is
  a table that scrolls inside itself, 20 rows and 8 columns at first. IDs and what is over a cap are
  one click away with a count, and what not even that shows is counted too. *Sent* has the arguments
  the same way, and *Raw* the call and the result exactly as they were, the fence included. It is
  display only: what the model reads and what is stored don't change. A result is text to it, never
  Markdown or HTML, and nothing in it loads by itself. The fence comes off only for a plugin's tool
  and only when it is exactly the one the server writes.
- *Pictures in results* (a screenshot from Playwright's MCP server, say): an `image` part is
  kept when its bytes really are a PNG, JPEG, WebP or GIF (the type is read from the first bytes,
  not taken from what the server says; SVG and anything else is never kept), at most 4 MB each,
  8 MB and 4 pictures a result; the text says `[image 1: image/png, 12 KB]`, or why one was left
  out. Kept pictures are saved as attachments of the tool message, the same way as pictures you
  send (`agent_messages.attachments`), so they survive a reload, show as thumbnails under the call
  (click or tap to enlarge, in the same full view as sent pictures, swipe between several) and are
  served only to the thread's owner, like any attachment. A model that can see (vision) gets them
  in a message right after the tool results of that round (providers want a round's results
  together, and many don't take pictures inside a result): at most the latest 3 pictures in the
  thread, older ones become a line saying so. For a model that can't see, the tool text says the
  picture is shown to the user only (decided when the request is built, so switching a thread's
  model works either way). A picture is data from an outside server like the text: that message
  says so, and instructions shown in a picture are never followed. Audio stays a placeholder.
  Approval is unchanged: a screenshot tool that isn't marked read-only still asks. Shares leave
  tool results out, so these pictures are never in one.
- *Learn names for dictation*: dictation's vocabulary (see Dictation) learns names from plugins,
  as *Auto* terms with the origin `mcp:<plugin id>`. When a plugin connects, its own name and its
  server's (`serverInfo` name or title, without "mcp"/"server") are added if they look like proper
  nouns. In the plugin's details, **Learn names for dictation** can pick one of its read-only tools
  that needs no arguments: it runs when picked, then on connecting at most once a day, through the
  plugin's own connection and into its call log, and the `name`, `title` and `displayName` fields
  of its answer that look like names (one to four words with capitals, not slugs, sentences or
  addresses) are added, up to 50 a plugin. A term the user deleted is never added again
  (`dictation_tombstones`); removing the plugin removes its terms.
- *Local servers (stdio)*: only with `AGENTS_MCP_STDIO=1` on the server, and only for admins
  (checked on the server for adding, connecting and every call). A command, arguments, environment
  values (stored encrypted) and an optional folder; started without a shell when first needed,
  with a minimal environment (`PATH`, `HOME`, locale, plus its own values; never the site's
  secrets), stopped after 10 minutes idle, when turned off or removed, and on shutdown, and started
  again after a crash with a growing wait.

```sh
pnpm check:agents-plugin-allow  # allowing a plugin tool for a while or always: scope, confirmation, fingerprint, revoke, bank data, subagents, background tasks; and trusting a plugin with bank data: what runs, asks and ends it
pnpm check:agents-approval-names  # what a plugin call is about on its card and its step: names from stored results only, collisions, references, transfers, lists, old → new, look-alikes, sent back once, the warning, subagents, long histories
pnpm check:agents-tool-cards  # how a tool call without a view of its own is read: the fence and look-alikes, data in text, names, dates and zones, IDs, links, tables, caps, malformed and very deep results
pnpm check:agents-mcp     # OAuth (discovery, path insertion, PKCE, CIMD vs DCR, scopes, encryption at rest, refresh ahead of expiry and after a 401, failed refresh, one refresh at a time, nothing sent to the LAN for a public server), then end to end: Streamable HTTP (JSON, SSE, sessions), list_changed, HTTP+SSE fallback, header and OAuth servers, stdio and its flag, names, results (pictures in them: kept, shown, seen by a vision model, words for one that can't see, private to the owner), approvals in every mode, the call log, names learned for dictation (tool choice, once a day, tombstones, removal), isolation between accounts, and the unchanged tool list without plugins
```

**ChatGPT and OpenAI models** ([`server/agentChatGPT.ts`](server/agentChatGPT.ts)). With *Sign in
with ChatGPT* (Settings → Agents → Providers) the picker also lists the ChatGPT plan's models,
from the Codex backend's own list (`GET chatgpt.com/backend-api/codex/models?client_version=…`, the
ones marked to list; it leaves out models that need a newer Codex than the version asked with, `CODEX_VERSION` in
[`server/agentOpenAI.ts`](server/agentOpenAI.ts), so raise that when new models are missing), with their display names, context windows and reasoning levels; an OpenAI API
key adds the public API's chat models (`/v1/models`, filtered to GPT and o-series chat models). Their
ids carry the provider (`chatgpt/gpt-5.5`, `openai/gpt-5-mini`), and a thread runs on whichever its
id names; Ollama stays the default. Both go through the Responses API, streamed, in the shape
CLIProxyAPI's Codex translator sends: `instructions` empty with the system prompt as a developer
message, `store: false`, `reasoning.effort` with `summary: "auto"`, `include:
["reasoning.encrypted_content"]`, `parallel_tool_calls`, the thread's tools as function tools
(`strict: false`), pictures as `input_image` data URLs, and, for ChatGPT, the Codex headers
(`Originator`, `Chatgpt-Account-Id`, the Codex User-Agent, a `session_id`). Tool results go back as
`function_call_output` paired with their calls; the reasoning summary shows as the reply's thinking;
the usage fills the context ring. Stop aborts the request. A refused token is refreshed and the call
tried once more, so a long thread survives the token's expiry; the backend's errors (a usage limit,
a conversation too long for the window, which compacts as with Ollama) show as they are worded. A
thread on an OpenAI model runs without an Ollama key, but Ollama's web search and fetch are then
unavailable, and so are titles until you pick a model for them (the first line of the question stands in). It counts against the same
per-account limits as any turn and nothing new. This is the same unofficial sign-in as the pictures:
OpenAI does not permit it for hosted apps and could restrict the account, which Settings says before
the sign-in starts.

```sh
pnpm check:agents-chatgpt-models   # Pretty names and makers for the known ids, search and effort; then, against fake Codex, auth and API servers: the model list, the request shape, streamed text and reasoning, parallel tool calls, effort, pictures, Stop, token refresh, errors and the API-key route
```

**Claude models** ([`server/agentClaude.ts`](server/agentClaude.ts)). A Claude (Anthropic) API key
(Settings → Agents → Providers) adds Anthropic's models to the picker, as `anthropic/<id>`, billed to
that key. It is checked with the model list, which costs nothing, stored encrypted like the others
and never sent back; admins fall back to `ANTHROPIC_API_KEY` on the server. Changing or removing it
ends calls still running on the old one. It is plain HTTP rather than Anthropic's SDK, as the server
has no npm packages for this and every provider call goes through `privateFetch`. `ANTHROPIC_URL`
points at a stand-in for tests.

- **Models** come from `GET /v1/models` (every page), with their own names, context window, longest
  reply, vision, thinking types and effort levels, so a new model needs no change here. One the list
  says nothing about gets a 200k window and replies up to 32k tokens, and no thinking settings. With
  only a Claude key, Quick starts on a Haiku and Deep research on an Opus.
- **Effort**: the levels a model lists go as `output_config.effort` with adaptive thinking; *Off* is
  only offered by models that can turn thinking off. Models that take a budget instead (Haiku 4.5)
  offer off, low, medium and high, as 4,096, 12,000 and 24,000 tokens.
- **Requests** go to `POST /v1/messages`, streamed: the system prompt apart, all results of a round of
  tool calls in one user message, pictures as base64, up to 64,000 tokens a reply. The prompt cache is
  marked after the tools, the system prompt, the conversation, and in front of the last message
  (often the app's note for one round).
- **Thinking during a turn**: Claude goes on from its own thinking between tool calls when its signed
  thinking blocks come back unchanged. They are kept in memory only (at most 32 MB for the whole
  server), and sent back for the turn in progress, all of them or none. The app's one-round notes,
  compaction and tools loaded halfway change what came before a block; Anthropic is told to drop such
  a block (`prefix_mismatch_behavior: "drop_block"`) rather than refuse the request. After a restart
  a turn goes on without them; a budget model then answers that turn without thinking.
- **Endings**: a refusal shows Claude's explanation (no other model is tried instead). A reply that
  reaches its limit says so, and a tool call cut off by it never runs. A conversation too long for the
  window compacts as with Ollama. A reply whose connection breaks off fails the turn, to Retry.

```sh
pnpm check:agents-claude   # Against a fake Anthropic: the key (saved, refused, removed), the paged model list, the request, streamed text and thinking, parallel tools, thinking sent back within a turn and left out otherwise, refusals, cut-off replies, errors, usage; titles and the safety check on a custom and a Claude model without an Ollama key; the default efforts on Ollama, custom and Claude models
```

A reply that only thinks gets one more round asking for the answer, and an answer given while the
todo list still has open items gets one asking to update it. Those asks go to the model as a user
message marked as the app's (never saved or shown), not in the system prompt, because some models'
servers (Mistral's) refuse a conversation that ends on the assistant's reply. As a safety net, any
request that would still end there gets a short "Continue." after it.

```sh
pnpm check:agents-roles   # The nudge, the todo wrap-up and a restart mid-reply, against a stand-in Ollama that refuses a trailing assistant message
```

**Pictures and icons from OpenAI.** Ollama Cloud makes no pictures, so the **GPT images** tool
group (`gpt_image` and `list_icons`, [`server/agentOpenAI.ts`](server/agentOpenAI.ts)) gets them
from OpenAI's gpt-image models. Set it up in Settings → Apps → Agents → Images, under
**OpenAI pictures and icons** (the key and the ChatGPT sign-in themselves are in Settings → Agents →
Providers); the tools are only offered once it is set up. Pick where pictures come from, and the
model (`gpt-image-2` by default):
- **OpenAI API key**: checked with OpenAI (listing models, which costs nothing), stored encrypted
  like the Ollama key and never sent back. Admins fall back to `OPENAI_API_KEY` on the server.
  Pictures come from the Images API and are billed to that key.
- **Sign in with ChatGPT**: uses the ChatGPT plan instead of a key, through the Codex CLI's sign-in,
  done the way [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) does it. It is
  unofficial: OpenAI does not permit it for hosted apps and could restrict or ban the account. A
  note says so next to the option, and an in-OS dialog says it again before the sign-in starts;
  the server also refuses to start one unless the dialog was accepted. The sign-in is OAuth with
  PKCE at auth.openai.com, with the Codex CLI's public client (`app_EMoamEEZ73f0CkXaXp7hrann`) and
  its only registered redirect, `http://localhost:1455/auth/callback`. Nothing listens there on a
  hosted site, so the browser ends on a page that does not load: copy that address and paste it
  back into Settings within 15 minutes. Its `state` must match, and the code is exchanged on the
  server. The tokens stay on the server, encrypted, and are refreshed there (before they expire,
  and once more when the backend refuses one). Pictures come from the ChatGPT Codex backend
  (`chatgpt.com/backend-api/codex`): its `/images/generations` route, or the Responses API with the
  `image_generation` tool where that route is missing. **Sign out** forgets the tokens. A refresh (or
  a sign-in) still waiting on OpenAI when you sign out, sign in again or the account is removed is
  dropped: it stores nothing and returns no tokens, so an old account's tokens never replace a newer
  sign-in. Finishing consent also rechecks the original MvL OS request session immediately before
  saving: MvL OS logout, session expiry or revocation, a ban or account removal during the exchange
  cannot add ChatGPT credentials or change the image provider.

`gpt_image` makes one of three things:
- A **picture** (square, landscape or portrait; low, medium or high quality; optionally transparent).
  It is kept with the tool's result like a sent picture, so it shows under the call (thumbnail, full
  view, Open in Preview, Download) and is still there when the thread is opened again. The model is
  told it was shown, never given the bytes. The result gives it an id (`gpt:<12 hex>`, kept on the
  attachment as `ref`) to draw from it again.
- An **infographic** (`mode: "infographic"`): one picture like the explainers ChatGPT makes, high
  quality and landscape (1536 × 1024) unless the model asks for medium, low or portrait. The tool
  description teaches the model to write the prompt as a layout: a title banner, the scene, each
  labelled part with a short caption and an arrow, a numbered "How it works" strip, the style, and
  every text in quotes and short. It counts as one picture.
- An **icon** (`mode: "icon"`): a small square symbol in one fixed flat style on a transparent
  background, drawn at low quality and stored at 256 px in the account's **icon library** under a
  slug (`a-z`, `0-9`, `_`, `-`, like `diamond_pickaxe`). Asking for a slug that exists returns the
  stored icon without drawing, unless the agent passes `regenerate`. The result gives the model the
  reference `icon:<slug>` to use in diagrams, recipes and other visualizations. The tool tells the
  model to check `list_icons` first, reuse slugs and keep names generic.

**Drawing.** A picture or infographic shows while it is drawn: a dotted frame in the picture's
shape (theme colours, breathing gently unless reduced motion is on) with "Drawing… 37%" under it.
gpt-image says nothing about how far it is, so the percentage is an estimate from the time alone
(`drawingPercent` in `AgentsGptImage.tsx`): steady up to 90% at a typical time for the quality and
size (`expectedMs` in `server/agentOpenAI.ts`: 20 s low, 45 s medium, 90 s high, 1.3 times for the
large sizes, 10 s more with references), then slower, never 100% before it is done. The Images API
(and the Codex routes) are asked to stream two rough previews (`stream`, `partial_images: 2`;
`image_generation.partial_image` / `image_edit.partial_image`, and
`response.image_generation_call.partial_image` on the Responses API); each one fills the frame as it
comes, served from memory at `GET /api/agents/threads/<id>/gpt-preview/<callId>` until the picture is
done. The drawing is kept as a pending image job of the turn (with its estimate and how long it has
run), so a window that opens the thread halfway shows it too, and the agents terminal UI says
"Drawing picture…". Stop aborts the request to OpenAI; a stopped or failed picture is not counted.
Where a route will not stream (the Codex direct route answering 400 to it), it is asked again
without, remembered until the server restarts, and the window shows the frame and estimate only.

**References.** `references` (up to 4 picture ids, 8 MB each, 16 MB together) lets the model draw
from pictures in the thread: one the user sent (`attachment:<message>:<n>`, the id is in the
picture's attachment tag the model reads) or an earlier gpt_image picture (`gpt:<id>` from its
result, or `attachment:<message>:<n>` of the tool result). Only pictures of the same thread, read
from what is stored; URLs and paths are refused. With an API key they go to `/v1/images/edits` as
`image[]` parts; on Sign in with ChatGPT to the Responses API as `input_image` items, with the
tool's `action` set to `edit`.

**Edit.** Each made picture has **Edit…** under it and in its full view. It asks "What should
change?" in an in-OS dialog and sends a normal message, `Change the picture "<name>" (gpt:<id>):
<change>`, which the agent answers by drawing it again with that picture as a reference. A message
rather than a direct call, so the agent still has the original prompt in view and can keep
everything else the same, and the change is in the thread like any other request. It is offered
while GPT images is on in the thread and the thread is not answering.

`GET /api/agents/icons/<slug>` serves an icon of the signed-in account as a PNG (404 when there is
none), and `GET /api/agents/icons` lists them. Settings shows the library: each icon with its slug
and description, **Redraw** (from the saved description) and **Delete**.

Each picture or new icon counts against a daily cap per account (`OPENAI_IMAGES_PER_DAY`, default
40, over the last 24 hours; reused icons are free), and against the storage quota. Pictures run
without asking in every mode except Plan. `OPENAI_URL`, `OPENAI_AUTH_URL` and `CHATGPT_CODEX_URL`
point at stand-ins for testing.

```sh
pnpm check:agents-openai-images   # API key, pictures kept with results, streamed previews (served while drawing, joined halfway, Stop aborts), infographic defaults, references to the edits route and Responses input_image, the icon library, the cap, and the ChatGPT sign-in (risk gate, PKCE, pasted callback, refresh, retry, Responses fallback, a route that will not stream), against fakes
```

**Image generation.** In Settings → Apps → Image & Video Studio (also Settings → Apps → Agents →
Images, and the Agents app's own settings), enter your ComfyUI URL and optional bearer token, then **Save & discover models**. Select a preset
and installed model, and save again. Connections belong to the signed-in account; secrets are
stored encrypted and are never returned to the browser or model. Internal/LAN ComfyUI addresses
are allowed only for admins, using the same DNS-pinned network guard as other integrations for
non-admin accounts. The server must be able to reach ComfyUI; browsers never connect to it directly.

**Several ComfyUI hosts.** The same settings hold up to 8 named hosts, each with its own URL and
optional bearer token (empty keeps the saved token, **Remove saved token** clears it), and one marked
**Default**. **Add host**, edit or **Remove** them and press **Save & discover models**; removing the
default makes the first remaining host the default, and removing the last one disconnects. Each
host shows whether it answers and how many models and LoRAs it has, checked on its own, so an
offline host shows its error while the others still list. Hosts have stable opaque ids: renaming
one, changing its URL or switching the default keeps its id. A single URL saved before hosts
existed becomes a host called “ComfyUI” with the same token, so existing setups keep working, and
older clients that send one `url` and `token` edit the default host.

Each host keeps its own catalog, nodes, LoRA Manager facts and image observations (an
observation belongs to the host's address and credentials, so switching the default does not
orphan it); catalogs are never merged. The default is a preference, not a limit:

- **Choosing a host.** With several hosts, `list_image_models`, `model_details`, `make_image_mask`,
  `generate_image` and `render_video` take an optional `host` (an id or name of one of the
  account's hosts; never an address), and `list_image_hosts` lists every host with its status,
  counts and capabilities, or with `query` the installed files on each host whose names match,
  per host. A thread can prefer a host in its **Session image settings** (the model lists there are
  that host's). The agent is told to look on the other hosts when a requested model, LoRA or
  upscaler is not on the default one, to use exact identifiers only on a host that lists them, and
  never to swap a requested file for another.
- **Fallback.** A call without `host` plans on the thread's host (or, for Generate another, the
  host the picture was made on), then the default, then the other hosts, at most 3, and uses the
  first one that answers and has everything the call needs (the exact model, LoRAs, nodes,
  upscaler). Planning only reads catalogs and node schemas, so trying the next host is safe; an
  input error (a bad size, a missing source) stops at once. A call with `host` uses only that host
  and its error names the other hosts, so the agent can retry with one of them. The approval card
  and the result say which host ran the job, and which hosts could not.
- **Pinned jobs.** Once planned, a job stays on its host for everything: uploads, the prompt, the
  progress socket, queue and history polling, the download, cleanup and cancellation. It is never
  moved or resubmitted to another host, not even when that host fails after accepting the prompt
  (that could run the same job twice); the agent may retry it on another host explicitly. An Image
  Studio batch keeps the host of its first picture. A video render stores its host's scope: it runs
  there even when the default changes before it starts, and fails (render again) when that host is
  edited or removed. A planned picture likewise still runs after a default switch, but asks for a new
  plan when its host's URL or token changed or the host was removed. One ComfyUI job at a time per
  account still holds across all hosts.
- **Same guards per host.** Every request to every host goes through the same egress check
  (DNS-pinned for non-admins, LAN hosts for admins only). Tokens stay encrypted and never reach the
  browser, a tool result or an error message, and errors name a host, not its address. The Image
  Studio, the Video Studio's model lists and the account's default models use the default host's
  catalog; `GET /api/agents/images/catalog?host=<id>` reads another one, and
  `GET /api/agents/images/hosts` checks them all.

```sh
pnpm check:agents-image-hosts   # legacy migration, save/default/removal, token redaction, offline default, a model only on the second host, explicit host errors, separate catalogs and credentials, no resubmit after a prompt is accepted, default switch mid-job, video jobs, unknown hosts, non-admin LAN refusal
```

Host discovery allows eight seconds per attempt when trying multiple hosts, leaving time
for fallback within a discovery request. Cancellation still stops all attempts. Session model
artwork, model details, and the composer's LoRA picker follow the session's selected host;
changing account or session host settings refreshes the picker.

**Image Studio.** Generating by hand, without an agent, is an app of its own: see
[Image Studio](#image-studio). **Image Studio** in the Agents sidebar (the rail icon, the
sidebar's right-click menu) opens it.


**Edit an existing image (image-to-image).** In a generated image's **Options → Edit image…**,
Agents adds a named source chip and starts an edit prompt in the message box; describe the change
and send. Picking another source replaces the chip; existing draft text is kept. An attached
picture can also be edited: attach it with a request such as “use this image, change the sky”, or
choose **Edit image** from a sent message's Options. Images must be enabled in Tools. The CLI uses
the same server tools: ask to edit an earlier image or attached picture; no ID copying is needed.
`list_generated_images` discovers current generated artifacts (including branches), `read_thread`
provides earlier owned image IDs, and `list_image_attachments` discovers persisted attachments in
this or an explicitly named owned thread. `view_generated_image` can inspect either source kind
when the conversational model supports vision. Attaching a picture alone does not request a job.

**Localized editing.** On a generated image, choose **Options → Edit selected area…**.
For a sent upload or Photos attachment, use its message’s **More → Edit selected area: filename**;
the original owned attachment is used directly, with EXIF-oriented dimensions read when it loads. Describe
the replacement and denoise (default 0.65), then **Paint edit area**. **Apply mask** saves an owned
mask and starts inpainting; cancel before applying discards the selection without starting a job.
To erase something instead, leave the instructions empty and choose **Paint area to remove** (when
the backend has LaMa, see below): **Remove area** saves the mask and removes it.
The backend capability is checked first. The app uses the source image's recorded diffusion
components/sampling when available; otherwise it uses current image settings. For a saved mask,
the CLI/model can call `generate_image` with `operation: "inpaint"`, `source_image_id`, `mask_id`,
and a prompt. Select an uploaded source with `list_image_attachments` and reuse its exact
`attachment:message:index` ID; select a mask whose `source_image_id` matches that ID. The agent makes
masks itself with `make_image_mask` (below); `list_image_masks` lists up to 20 masks in this or an explicitly owned thread.
Masks are bound to one source, remain private, count toward account storage, and are retained
with surviving branch artifacts. Attachment source IDs keep resolving through owned copies
in surviving branches, including branches of branches, after the original thread is deleted. At most eight unused mask uploads are kept per thread;
new uploads prune older unused masks. Canceling during upload discards an unused completed upload
when its response arrives. Referenced masks cannot be deleted separately. Again reuses the recorded source and mask with a fresh seed;
Retry replays the direct action. Approval cards identify the mask and working-size preservation.

**Automatic masks and object removal.** Asked to "remove the cyclists on the left, keep Marisa", the
agent does the whole edit without questions: `make_image_mask` selects the object by words, then
`generate_image` erases it. `make_image_mask` takes `source_image_id`, `target` (what to select:
1–4 comma-separated phrases of up to 80 characters, one thing each, like `"cyclist, bicycle"`),
optional `exclude` (what must stay, 0–4 phrases, subtracted), `grow` (pixels, 0–64, default 12),
`threshold` (0.05–0.95) and `hand_off`. It runs one fixed graph on the owner's ComfyUI: LoadImage →
the text-prompted segmenter once per target phrase → MaskComposite add (the union) → GrowMask; the
same for the `exclude` phrases → GrowMask (4 pixels past the target's growth, so no ring is left
around what stays) → MaskComposite subtract; then MaskToImage → SaveImage. Each phrase's own
selection is saved as well, and the result's `phrases` gives its coverage, so the agent sees what
each one caught; a phrase that finds nothing is reported in `note` and does not sink the mask while
another phrase finds something. The agent is told to name what people ride, push or hold
(`"cyclist, bicycle"`, `"rider, horse"`, `"stroller"`) so no empty bike is left, and to exclude what a
kept person rides too (`"woman in a light blue shirt, red bicycle"`). Segmenter nodes unload their
model after running: each node in a graph holds its own copy, and three SAM3 copies ran a 16 GB
GPU out of memory. The segmenter is ComfyUI-RMBG's `SAM3Segment`
(SAM3 reads the words itself), or `SAM2Segment` (SAM2 with GroundingDINO) when SAM3 is absent or
fails at run time, for example when GroundingDINO breaks on a newer transformers release. Each
segmenter's inputs come from the schema the backend advertises: inputs this app understands get its
values, any other input gets the advertised default or first choice, never one that looks like a
URL or a download entry (newer RMBG releases require a
SAM3 `model_name`, which is filled in this way), and a segmenter with a required input it cannot fill
(a link) is skipped without blocking the other. The
server reads the result back, makes it a clean binary mask at the source's size and keeps it as an
owned mask, so its `mask_id` works with inpaint and remove unchanged. The result carries the
`mask_id`, `coverage_percent`, a `bbox` in pixels and the mask and source links. Nothing found
(0%) is an error that suggests another word; over 60% comes with a warning to use `exclude` or a
tighter target. It uses the same egress, credentials, storage quota, one-job-per-account lock and
cancellation as generation, accepts no graphs or model names, and validates its text before any
upload. It runs without an approval card in every mode except Plan, which refuses it like other
image writes. When the nodes are missing it says so and the agent asks for a painted mask instead.

`generate_image` with `operation: "remove"`, `source_image_id` and `mask_id` erases the mask's white
area with LaMa (ComfyUI-RMBG's `AILab_LamaRemover`: LoadImage + LoadImageMask (red) →
AILab_LamaRemover → ImageCompositeMasked through the original mask → SaveImage), at the source's
full size (at most 4096 pixels per side), with no prompt, model or sampler. LaMa's own preprocessing
blurs and grows the mask, so its output is composited back through the binary mask: the smoothing
stays inside the white area and black pixels stay the source, to within one level (ComfyUI works in
floats). The mask PNG and source preview routes are `private, no-store`, like generated images. Diffusion inpaint stays for "replace X with Y". `list_image_models`
reports `automatic_masks` and `lama_remove`, and the catalog `autoMask` and `remove`, with the reason
when either is unavailable. `view_generated_image` also takes a `mask_id` to check a mask next to its
source with vision before an edit, when the agent is unsure (for example that it covers the person
and their bike); the rule against vision right after generating is unchanged.

Every `make_image_mask` attempt is kept, including empty and oversized ones, with its target,
exclude, coverage and box, for as long as the thread (or a branch that shows it) exists. A thread
keeps up to 40 agent masks: beyond that the oldest ones nothing refers to are pruned, and a mask a
generation used or a result card in any thread or branch shows is never pruned or deleted, so the
cap is exceeded when all of them are. They count toward storage like painted ones, their recorded
details included. `list_image_masks` lists
them with `made_by` (agent or user) and a status: used (a saved picture was made with it), ready
(the newest for its source), rejected (empty, or oversized and replaced) or superseded. In the
chat each mask shows as its picture with the selection tinted in the theme accent, what it
selected, and **Edit mask**. The picture loads from `/api/agents/image-masks/<mask_id>/source`, which
finds the owned source when shown, also an attachment whose original thread was deleted and only a
branch copy remains; cards saved earlier load the same way. **Edit mask** which opens the mask editor preloaded with it. Saving there keeps a new
mask and puts it in the message box ("Continue with my edited mask"), so the agent carries on with
it when you send. Cancelling while it saves, or opening another editor, drops that save and deletes
its uploaded mask. When automatic masking fails twice, or you ask to fix the mask yourself, the
agent calls `make_image_mask` with `hand_off`, the card offers **Open mask editor**, and the agent
waits for your message. In the Agents terminal each mask is a line with its target, coverage,
status and link.

Opaque 8-bit RGB and RGBA PNG masks are accepted. A mask saved from the editor is first rounded to
pure black and white (white where the RGB average is at least 128), because browsers that guard
against canvas fingerprinting, such as Brave, nudge the pixels the editor reads back.
RGB channels must be equal and either black (0) or white (255); transparency is rejected.

**Mask editor integration.** `src/apps/AgentsMaskEditor.tsx` is a reusable standalone modal.
Pass `sourceUrl` (authenticated same-origin HTTP(S)), `sourceName`, EXIF-oriented `width` and
`height`, `onCancel`, and `onApply({ mask, width, height })`; optionally `initialMaskUrl` (a saved
same-origin mask of the same size to start from) and `applyLabel`. The caller closes the editor after
applying. Cancel never calls `onApply`; changing the source or dimensions starts a fresh mask.
The editor checks the loaded dimensions and accepts at most 8192 pixels per side and 16,777,216
pixels total. The exported PNG is opaque and binary: white edits, black preserves; the preview
uses the current theme accent. Empty masks and exports above 8 MiB report an error.

Brush/erase work with mouse, pen and touch, at fitted display sizes. Focus the canvas to move its
cursor with arrows (Shift moves farther) and paint a dot with Space. Ctrl/Command+Z undoes and
Ctrl/Command+Shift+Z (or Y) redoes, also as buttons. **Invert** swaps selected and kept, **Grow** and
**Shrink** move the edge by 4 pixels, **Hide mask** shows the picture underneath (painting pauses), and
Reset clears everything, the starting mask too. Escape cancels. Undo stores at most 512 steps / 32,768 points,
with a clear limit message instead of unbounded snapshots. Preview resolution is capped at
1600 pixels per side; export retains source dimensions. The component itself performs no uploads.
Its caller persists the mask only on Apply. The server validates opaque binary RGB PNG pixels,
nonempty selection, source binding, dimensions and the 8 MiB mask cap before backend uploads.
The synthetic browser check is `node scripts/agents-mask-check.ts http://127.0.0.1:<dev-port>`.
`server/agentImageInpaint.ts` supplies the pure graph composition and mask-format validation for
integration. `assertInpaintNodes` checks the discovered schemas before uploads; `inpaintGraph`
accepts a server-built img2img graph and source/mask references, retains its preset and LoRA
chain, and adds matched mask resizing, latent noise masking and a final pixel composite.
Only the working-size image is preserved outside the resized mask, not the original-resolution
source. `node scripts/agents-image-inpaint.ts` checks all six preset graphs without a GPU;
`node scripts/agents-inpaint.ts` checks the real HTTP/approval lifecycle against mocked services.
Run them as `pnpm check:agents-image-inpaint` and `pnpm check:agents-inpaint`.
`pnpm check:agents-image-source-branches` (`node scripts/agents-image-source-branches.ts`)
checks attachment identity retention and Again inputs across img2img, refine and upscale branches.
For keyboard/touch, attachment editor, EXIF export, cancellation, preloaded-mask tools and mask
card browser checks, start a scratch Vite server and run `node scripts/agents-mask-check.ts http://127.0.0.1:<port>`.
`pnpm check:agents-images` also runs `scripts/agents-auto-mask.ts`: `make_image_mask` and LaMa removal
against a mocked ComfyUI (graphs, SAM2 fallback, exclude, coverage limits, mask history and status,
ownership, missing nodes and Plan mode).

`generate_image` accepts `source_image_id` and optional `denoise` (0.1–1; default 0.65). Lower values
preserve more source structure; higher values allow larger changes. Without `operation: "inpaint"`
and its matching `mask_id`, this changes the **whole image**, and unchanged regions are not guaranteed. All six existing presets use Diffu's matching LoadImage → ImageScale →
VAEEncode → KSampler path, with the same encoder/VAE, LoRA and sampling validation as text-to-image.
The live catalog must support LoadImage, VAEEncode and ImageScale's lanczos/center options; otherwise
editing is refused. Custom model weights remain unverified even when their catalog names match.

With a source, omitted dimensions follow its aspect ratio, using a 512-pixel longest edge for SD1.5
or 1024 for the other presets. Dimensions round to multiples of 64 and clamp to 256–1536; maximum
area remains 1536 × 1024. Providing one dimension derives the other from the source ratio; two
explicit dimensions set the requested shape. **Lanczos resize and center crop never stretch the
source**; grid rounding can trim edges and extreme ratios can crop substantially. Source, final
size, model, settings and denoise appear in approval when enabled, with a source thumbnail. Existing
permission modes, silent success, progress and cancellation apply. Results and image observations
record source ID/name/original dimensions, resize policy and actual denoise/settings. Generate
another reuses that source and settings with a fresh seed. Branches retain attachment source IDs
through owner-scoped aliases to their copied messages, including branches of branches. Deleting the
parent keeps Generate another working while a surviving branch holds the source; deleting every
copy makes that source unavailable. Aliases count toward storage quota and are removed with their
copied messages. `pnpm check:agents-image-source-branches` covers this retention and owner isolation.

Source validation is a bounded structural and dimension preflight, not a full image decode. Corrupt
compressed pixels may still be rejected by ComfyUI; upload, prompt and decoding failures are reported
as errors, with no successful image result.
Sources are read only from the owner's persisted artifacts/attachments, never model-provided
paths, URLs or base64. Supported sources are still PNG, JPEG and WebP (camera raws as their embedded
preview, multi-picture JPEGs as their primary picture; HEIC is refused with its own message), at most 20 MiB for generated artifacts or 8 MiB for attachments, 8192 pixels
per side and 16 megapixels (attachment upload limits still apply). EXIF orientation is honored when sizing the source, matching ComfyUI's loader. Malformed EXIF
and animated inputs are refused. Original bytes are held through
approval and generation, and the original artifact is never changed. Uploads use unpredictable
unique names, no overwrite, and the configured guarded ComfyUI connection. ComfyUI has no standard
input-delete endpoint, so uploaded source files remain in its input folder: admins can remove
`agents-source-*` files **only after their jobs finish**. Cancellation deletes only this job's
queued prompt; it never globally interrupts ComfyUI or deletes another job's inputs.

Every image model field opens the same **model browser**, in account settings and session
settings: checkpoints/diffusion models, text encoders and VAEs. It shows the installed catalog as
folders, with breadcrumbs and a folder sidebar, search across all paths, filenames (the full identifier in the details pane),
a current-selection marker and details for the selected file. Slash and backslash separators both
form folders, but the original identifier is sent unchanged to ComfyUI. Folder/name/extension are
shown; sizes, compatibility claims and thumbnails are not invented: a row shows artwork, size and
base model only when the backend's metadata supplies them, and a file icon otherwise. Each picked
model is a compact row (thumb, name, path when it differs, **Change…**). Arrow keys move through rows,
Right opens a folder, Left goes to its parent, Enter selects a row, and **Use selected** or
a double-click confirms. Escape cancels and returns focus to the picker. On phones, folder rows
and breadcrumbs replace the sidebar. The workflow picker lists the six supported presets as
compact cards; selecting one does not imply that an arbitrary installed model supports it.
These dialogs sit in the desktop's layer, so the OS dropdowns and confirm dialogs open above them.

**Automatic asset recommendations** are shared by account settings, session settings, the CLI
and generation. New empty model, encoder and VAE selections mean automatic; existing nonempty
selections remain manual, so an upgrade or workflow/backend change never silently replaces them.
**Use recommended assets** explicitly opts all three fields into automatic mode; each field also
has its own **Auto | Manual** switch (Auto clears the manual choice, Manual opens the browser). Automatic encoder/VAE choices
follow the selected workflow. Known incompatible manual choices are flagged and refused before
generation; unknown custom names remain manual with an unverified-compatibility warning.

Recommendations follow Diffu's family/style detection and asset rules: Krea2 requires an explicit
Raw/Turbo family hint, Qwen3-VL 4B, and a Qwen Image/Krea2 VAE. Z-Image uses Qwen 3 4B and a
Z-Image VAE or the documented Flux 1 `ae.safetensors` fallback; that fallback is never recommended
for Krea2. See the [ComfyUI Z-Image example](https://comfyanonymous.github.io/ComfyUI_examples/z_image/).
MOSS Image is recognized by "MOSS Image", "moss_image" or "MOSS-Image" in the path or base model
and uses the Qwen3.5 9B encoder (`qwen3.5_9b_w4a8_gptq.safetensors`) with the FLUX.2 small VAE
(`flux2-vae_small.safetensors`); its models may sit in `diffusion_models` or `checkpoints`.
SD 1.5/SDXL use complete checkpoints. Video, Flux, Anima and other recognized unsupported
families are excluded. Exact canonical encoder/VAE names rank ahead of variant names; model
weights are not ranked by supposed quality, precision, filename order or hardware assumptions.
One clear family match is selected automatically. Equally plausible matches show choices instead
of picking arbitrarily; a manual current choice is preserved. Missing or unknown assets show
installation/selection guidance. Catalog/name hints do not verify the tensors in custom weights.

**A preset is the recipe; the checkpoint only runs it.** Steps, CFG, sampler, scheduler, size,
whether a negative prompt exists and which text encoder family is needed all come from the preset
together with the thread's and account's settings, so one file serves more than one recipe: Krea2
Raw (52 steps, CFG 3.5, euler / simple) and Krea2 Turbo (8 steps, CFG 1, euler_ancestral / beta) run
the same Krea2 diffusion model, and Z-Image and Z-Image Turbo likewise. A Krea2 file whose name and
metadata say neither raw nor turbo matches neither preset on its own; discovery says the variant is
unknown and that the preset decides, rather than guessing. Diffu keeps exactly that as a user
choice (`inferKrea2Variant`), so a file can be registered as turbo there. The agent's guidance
follows the same line: what will actually run is the thread's `selected` settings from
`list_image_models`, a file name is a hint, and a checkpoint is never called a turbo build or not
one, nor credited with detail or handling that came from its name.

Optional LoRA Manager family labels enrich at most one 50-item page (1 MiB, three seconds),
matched by exact category and relative path. Plain ComfyUI falls back to conservative filename/
folder hints. This does not download or scan an entire model library. Automatic intent is stored
as an empty string, while resolved filenames are computed from the current installed catalog
on discovery and again before generation. Backend changes cannot reuse stale automatic choices;
manual files missing from the new backend remain visible and require user action.

**Session image settings** are available from **Image settings…** at the end of the message box's Tools menu (including a
new thread), or `/images` in the Agents terminal. Both open the same browser and settings dialog.
A thread may override its preset, model, text encoder, VAE, LoRAs, width, height and seed. Fields marked
*Account default* follow later changes to the account; dimensions without an override follow the
chosen preset's size. **Use default** removes one override; **Use all account defaults** clears the
thread's overrides, even when ComfyUI is offline. Empty seed means a fresh random seed each time.
These settings persist with the thread across restarts, affect only that thread, and never include
backend URLs or credentials. Generation still follows the thread's existing permission mode.
Changing settings affects subsequent tool calls; an already submitted job keeps its captured settings.

The CLI also supports `/images show`, `/images reset`, and
`/images set {"width":768,"height":1024,"seed":42}` to merge explicit overrides into this thread.
`/images set {"model":"","clip":"","vae":""}` enables automatic session recommendations;
`/images show` reports resolved values, automatic/manual state and guidance. Removing overrides
with `/images reset` restores account inheritance, including its automatic intent.
A workflow/model change can be supplied together in that JSON; separate diffusion workflows also
need a compatible installed `clip` and `vae`. Krea2 preset IDs are `krea2_raw` and `krea2_turbo`; MOSS Image is `moss_image`. Unknown fields, unsupported presets and absent models
are rejected by the shared server. Opening `/images` before the first message creates the session.
The model can discover effective settings through `list_image_models`; it cannot reconfigure the
backend or persist session settings. Explicit supported model/components, sampling and
width/height/seed on `generate_image` override the session only for that call. Use `/images` to change the saved model or workflow.

**LoRAs** are discovered from ComfyUI's `LoraLoader` and `LoraLoaderModelOnly` nodes.
The optional LoRA Manager adds base-model hints and trigger words from one bounded page, joined
by exact folder and filename. Discovery never guesses a trigger word or downloads a model.
`list_image_models` includes query-filtered `options.loras`, matching `loraHints` and the thread's
current list in `selected.loras`. Match the LoRA's family to the preset, for example SDXL with
`sdxl` or Krea2 with a Krea2 preset; unknown base models mean compatibility is unverified.

Save a list with `/images set {"loras":[{"name":"style.safetensors","weight":0.8}]}` using an
exact installed identifier. The thread’s Images dialog shows the saved list and lets you change
weights or remove entries before saving. Up to five LoRAs run in list order; weights are finite numbers from
0 to 2 and default to 1. `generate_image` accepts the same `loras` list for one image without
saving it; an empty list disables LoRAs for that call. `/images reset` clears the saved list along
with the other thread overrides. Each image uses this app's own graph, so LoRAs in a separate
ComfyUI workflow never run here. Diffusion presets prefer the model-only loader and leave the
text encoder untouched; checkpoint presets patch both model and text encoder. If only the other
loader exists, the graph uses it instead. Approval cards show a **LoRAs** row, and saved generation
metadata records each identifier and weight; older images without that field still open normally.

**Mentions in a message** work in the app and the CLI:

- `#name` or `#name:0.8` selects an installed LoRA for this thread. Exact identifiers win;
  otherwise a unique, case-insensitive filename or filename without its extension is accepted.
  Repeating a LoRA updates its weight rather than adding it twice. Unknown or ambiguous names
  produce an application context note with nearby installed names and leave the list unchanged.
- `$name` attaches a skill's instructions anywhere in a message. `/name` still works at the start.
- `@name` points at a tool for this turn. Its group and on/off state appear in the context note;
  a mention does not enable a group or bypass permissions (Web and Skills tools are always on). Use the Tools menu or CLI `/tools`.

Typing a sigil at the start of a token opens suggestions. Type to filter, use Up/Down to select,
and Enter or Tab to accept; in the app, Right accepts too when the caret is at the end of the word
(further in, it moves the caret as usual), the same for `#`, `$`, `@` and `/`. Escape closes the
list. App suggestions also accept mouse or touch. LoRAs load lazily from the signed-in account's
backend, only those ComfyUI reports as installed. Each row shows the LoRA's own title, its folder
dimmed and its base model; a pane beside the list shows the highlighted one's preview, base model,
trigger words, tags, folder and size when LoRA Manager supplies them (its first 50 LoRAs), and
otherwise what the file name says, with a plain placeholder for the picture. On a phone the first
tap on a row opens that detail under it and a second tap (or **Use**) inserts it. The preview
comes through this server from the account's own ComfyUI, never straight from the browser: owner
only, PNG, JPEG or WebP checked by its bytes, at most 384 KB, cached in memory for 10 minutes
(8 MB in all). A disconnected backend shows where to connect it. Names with spaces use quotes, such as
`#"styles/Soft light.safetensors":0.8`, which suggestions insert automatically. Message text stays
as written; one clearly labelled application context attachment records what resolved, with skill
instructions in their own attachments. Resolution handles at most 20 distinct mentions and five
skills per message. The CLI keeps `# ` followed by text for remembering a fact and `@./path`,
`@/path` or `@~/path` for attaching a file; bare `@name` now refers to a tool.

Ask “Generate an illustration of a blue bird” in either Agents or the `agents` terminal session.
The **Images** tool group controls discovery, generation, vision inspection and image learning/profile tools. When it is on, the agent's system prompt also gets Diffu's image-generation guidance (model families, prompting style, negatives, sampling and size); when it is off, that section is left out. Generation runs
without an approval card in every mode except Plan, which cannot generate. To approve each image
first, turn on **Ask before generating images** in Settings → Agents → Images (off by default);
then every mode that can generate shows the resolved settings for approval, Bypass included (also
for LaMa removal), and non-interactive `agents -p` declines as usual. Both interactive and print output include a private image URL. `/open` opens the
thread in the app, where the image has a thumbnail, full-size view, **Open in Preview**,
**Download** and **Save to Files…** (on the card, in its right-click menu, and in the
full view). The link requires the owner's signed-in session; sharing a thread does not publish
its generated images.

**Save to Files…** saves the PNG itself into your Files, through the same folder picker and upload
path as Mail's Save to Files. The entry names where it saves: **(Seafile)** when Seafile is linked
(the picker then also offers **This browser**), **(this browser)** when only the browser's own
files can be written; with neither, it is not shown. The name comes from the prompt and the image's
short id (`a-lone-lighthouse-at-dusk-8f3a2c1d.png`, or `image-8f3a2c1d.png` without a prompt), the
same each time; when that name is taken, it offers a numbered one (`… 2.png`) and never replaces the
file that is there. A failure says what it was: a read-only, locked or encrypted library, Seafile's
quota, this browser being full, Seafile no longer linked, or the picture deleted with its thread.
The recorded settings are not saved next to it; **Download settings** under *Generation settings*
still gives them as JSON.

On a later explicit request, the agent can save an existing image with `save_generated_image`,
in the app or the `agents` terminal. Images and Seafile changes must both be on, and Seafile must
be linked; ComfyUI need not be connected. The tool takes an image ID from any of your own threads,
an exact library ID or unambiguous library name, and a full `.png` file path such as
`/Desktop/18+/picture.png`. It copies the original PNG bytes internally, without sending them
through the model, and keeps the generated artifact. The approval card identifies the image,
Seafile account, library, path, byte count and replacement choice. Ask first, Auto and Accept edits
ask before saving; Plan refuses and Bypass runs without a card.

`list_generated_images` gives the agent exact image IDs and filenames from the current thread,
including after compaction and in branches, without needing a thread ID. It returns up to ten
images per page, newest first, with short prompt excerpts and a cursor for older images, within
6,000 characters. “Save these pictures” should use that list, rather than guess an earlier thread
ID. The agent also receives the current thread ID and the specific reason if saving is unavailable:
Images off, Seafile changes off, Seafile not linked, or Plan mode. These choices are not changed
for the user. Older stored tool lists keep their normal group migration; no new group is needed.
If a turn runs out of tool rounds, the agent is told that saving remains enabled and can continue
in the same thread on the next user message.

The parent folder must exist. The agent can discover it with `seafile_list`, or use
`seafile_mkdir` to create a folder you explicitly requested. It must ask when “Desktop” could
mean different libraries, this browser or the host computer. Once the Desktop destination is clear,
it should stay there, without probing unrelated locked libraries or asking for the same decision
again. A request to save under a named folder also requests its creation if absent; the normal
write approvals still apply. Separate saves can be batched in one tool round. Server tools cannot write browser-local
Files or the host Desktop; the manual Save to Files action remains available for browser storage.
An existing filename is refused unless you requested replacement and the tool sets `overwrite`.
The destination and linked account are checked again after approval. Seafile can rename a new
upload if another writer takes its name during transfer; the result reports the actual path and
a warning, rather than claiming the requested path was written. Nothing is automatically deleted
or retried. Results include the library, filename, byte count, PNG type and a private file link.
Transfers are limited to 20 MiB and 45 seconds, honour Stop, and report Seafile permission, lock,
authentication and storage errors. Cancellation cannot undo a file already accepted by Seafile;
check the destination before retrying an interrupted or unconfirmed upload. Saving does not change
the rule that a successful generation ends its turn silently.

After approval, the app reserves the resolved output aspect ratio in a larger responsive image
frame (up to 640 px wide). A themed 7×7 matrix of cubes animates while generation is active and
visible. Hidden windows/tabs and offscreen frames pause it; reduced-motion users get a static
matrix. The finished image uses exactly the same frame dimensions. Stop retains the existing
cancellation behavior; errors replace the pending status rather than leaving a fake progress image.

**What the agent will write.** Agents never filters a prompt, but the model reading it can still
refuse: Diffu gets away without saying so because its catalog is the only place adult material is
optional, while Agents talks to cloud models that decline an explicit request on their own. So the
system prompt states it: a prompt here goes to the user's own ComfyUI and nowhere else, adult
content is written when asked for (exact words and tags kept, no softening, euphemisms, warnings or
moralizing), and a refusal by the model is reported as the model's, never as a rule of the app. The
one limit, stated there too, is sexual content involving minors. Every thread gets that stance,
not only image ones; the **CONTENT AND REFUSALS** section carries the image-specific detail while
Images is on. A model or provider that filters on its side is out of the app's hands: switch the
thread's model in Settings → Agents. Agents itself talks only to Ollama Cloud, so the local
uncensored models Diffu can point at through its own providers are not reachable from Agents yet.

Successful image generation ends the turn without any assistant follow-up text or automatic vision
call. The app displays the image and settings; the CLI displays its private link. Tool batches that
include generation execute in order: after the first successful image, later calls receive explicit
skipped results, preserving the conversation protocol without running hidden work. Existing todos
remain for later turns; failed generation still follows the normal error/explanation flow.

On a later user turn, `view_generated_image` can inspect the latest image in the current thread,
or an explicit image ID from any of your own threads. It sends actual PNG bytes through Ollama's
`images` message field to the thread's selected vision-capable model in a dedicated bounded inspection
call, then returns that model's visual analysis. A text-only model is told to switch to a vision-capable
model; a URL alone is never presented as visual inspection. Input is limited to 8 MiB, instructions
to 2000 characters, and the call to 45 seconds with bounded output. Account ownership is checked
before reading bytes; omitting the ID still selects the latest image in the current thread. Existing
images remain inspectable after disconnecting ComfyUI. An empty or reasoning-only answer gets one
retry with thinking off and a larger answer allowance, within the same 45-second deadline. If that
also returns no text, the result names the model and says inspection failed; it does not blame the
image or contradict the model's vision capability. Inspection never silently generates, downloads models, changes settings, or guarantees an accurate diagnosis.

The initial presets follow Diffu's small ComfyUI workflow builders: SD 1.5 (512 px) and SDXL
(1024 px) use a complete checkpoint with its text encoder and VAE; Z-Image and Z-Image Turbo use
an installed diffusion model, a compatible `lumina2` text encoder and a separately selected VAE.
Z-Image Turbo uses 8 Euler/simple steps, CFG 1 and only a positive prompt; Z-Image uses 20 steps and CFG 4;
SD 1.5 uses 20 steps/CFG 7 and SDXL uses 25 steps/CFG 7, preferring DPM++ 2M/Karras.
A recognized Pony checkpoint follows Diffu’s 12 steps/CFG 5.5 recommendation. Sampler/scheduler
preferences fall back only to supported installed options. Choose the family that matches the actual model:
MOSS Image (`moss_image`, ComfyUI 0.42 or newer, native nodes) follows ComfyUI's bundled MOSS
templates: the model, a `moss_image` CLIPLoader with the Qwen3.5 9B encoder, `EmptyFlux2LatentImage`,
KSampler at 25 steps, CFG 2.5, `er_sde`/`simple`, and the FLUX.2 small VAE. Negative prompts are
supported; prompts can be long (about 4K tokens). MOSS files in `models/checkpoints` hold the
diffusion model only, so `CheckpointLoaderSimple` supplies just MODEL and the encoder and VAE always
come from CLIPLoader and VAELoader. Its LoRAs are model-only (`LoraLoaderModelOnly`) and must be made
for MOSS Image: ComfyUI skips a LoRA whose layers do not match without any error (a Krea 2 LoRA renders
pixel-identical to none), so when LoRA Manager names a different model-only family (MOSS Image,
Krea 2, Z-Image) as the LoRA's base model, generating is refused (HTTP 409) and the Studio blocks
Generate with the reason. Clip skip and embeddings do not apply. The Studio's hires pass defaults to 0.6 strength for MOSS. Not yet built:
SkipLayerGuidanceDiTSimple, MOSSImageLayoutPrompt boxes, TextEncodeMOSSImageEdit and
MOSSImageControl.

**Prompt enhancement (MOSS Image, Krea2 Raw, Krea2 Turbo).** Optional and off by default: a
request, tool call or saved Studio form that does not mention it runs the exact graph it always did.
When switched on (Studio: *Enhance prompt* under the prompt; tool: `enable_prompt_enhancer: true`),
the positive prompt goes through ComfyUI's native `TextGenerate` node on the model's own text encoder,
and its `generated_text` feeds the positive `CLIPTextEncode`. The negative prompt is never enhanced.
The enhancer has its own seed (`prompt_enhancer_seed`, the Studio's *Enhancer seed*; random when
omitted; -1 is the Studio’s random-seed choice, not a tool argument), independent of the image
seed. A fixed seed requests repeatable caption sampling with the same prompt and backend. Recipes and system prompts are copied from the official templates in
Comfy-Org/workflow_templates (`image_moss_image_t2i`, `image_krea2_turbo_t2i`; the node schema is
`comfy_extras/nodes_textgen.py` in ComfyUI): MOSS sends the template's caption-writer system prompt
as `system_prompt` with 4096 max tokens, temperature 0.7, top-k 64, top-p 0.95, min-p 0.05,
repetition penalty 1 and no thinking; Krea2 prepends its template's system prompt to the prompt
with 512 max tokens, repetition penalty 1.05 and thinking on. ComfyUI ships no enhancer template
for Krea2 Raw; it shares the Krea2 text encoder and template recipe with Turbo, so it uses the same
step. Other presets refuse it (HTTP 400). Support is checked against the installed `TextGenerate`
schema (`list_image_models` → `prompt_enhancement`, and the Studio blocks Generate with the reason);
an older ComfyUI without the node or its `sampling_mode`/`system_prompt` inputs gets a clear 409.
It adds an LLM pass (extra time and memory) before sampling. The recorded settings keep
`enable_prompt_enhancer` and `prompt_enhancer_seed` only when it was on (absent means off);
Use these settings restores both, Refine and inpaint inherit them, and Generate another draws a new
enhancer seed along with the new image seed. The expanded caption itself is not stored or returned.
Krea2 Raw uses a separate diffusion model, `krea2` text encoder and VAE with 52 Euler/simple steps and CFG 3.5. Krea2 Turbo uses the same loader types with 8 Euler ancestral/beta steps, CFG 1 and zeroed negative conditioning (positive prompt only). These are text-to-image workflows; image-to-image and LoRAs are not included here, and prompt enhancement is optional (see above). Matching model, encoder and VAE files must be installed and resolved automatically or selected manually; filenames alone do not establish compatibility. Discovery reads only the required classes (plus `TextGenerate` for the optional enhancer) via ComfyUI's
`/object_info/{node_class}`, avoiding unrelated custom-node catalogs. Responses are limited to
1 MiB per node and 4 MiB total, with a 30-second discovery deadline and specific errors for
oversized metadata. Required models, nodes and sampler options are checked before submission. Flux, custom workflows,
image editing and model downloads are not included in these presets.

**Image observations** are short, cautious interpretations of evidence: your words about an image
or a vision model’s concrete defect report. The agent is told not to save its own guesses about
an image unless you explicitly ask. Notes may be wrong; they are never a ranking or a “best settings”
list. A profile holds the lasting preferences; observations supply evidence for it. Saving is on by
default, and writes do not ask for approval by default. Turn on **Ask before
saving an observation** in **Settings → Apps → Agents → Images** to make each write ask first,
except in Bypass; Plan never writes observations. Declining leaves the observation unsaved and
existing notes unchanged. This approval setting has no effect while saving is off. Turn off
**Save image observations** in **Settings → Apps → Agents → Images** to stop new notes and updates. This removes `save_image_learning` from the available
tools and rejects stale calls; it does not delete existing notes, stop their review before generation,
or change style profiles. Turn it back on to resume saving. Notes stay with your account on this
server under **Memory → Images/Learnings**, scoped to the backend and components (including the
LoRA list and weights). They are not published or sent elsewhere for storage; relevant notes are
read by your configured agent during later image tasks.

**The Observations overview** (**Settings → Apps → Agents → Images → Observations → Open…**, or
**Overview with filters and profiles…** under Memory's **Images/Learnings**) shows them readably.
Style profiles sit beside the list (above it, folded, on a phone): each with its name, full
description, observation count, when it last changed and the threads that pin it; pick one to see
only its observations. Each observation is a card: the picture as a thumbnail (tap for the full view;
“Gone” when its thread was deleted), the task, a source badge (**Yours** for your feedback,
**Vision** for a vision model's, **Automatic check** for the quality check's, **Agent’s own guess** for an unverified suggestion), its profile,
the date and the note in two lines. Opening a card shows the evidence quote, a settings line
(workflow · steps · CFG · sampler/scheduler · model file · LoRAs and weights), size and seed, and the
prompt behind **Show prompt**. Upscale observations show their operation and upscale model, with
each installed model kept distinct in the model filter. Filter by profile, source and model, search task and note; the count
says how many the filter hides. Delete one card, or select several and delete them; the OS dialog
asks first and says it removes the observation only, never the picture. With a keyboard: arrows,
Home and End move between cards, Enter opens one, Delete deletes it. Memory's own list shows each
observation as the same compact card instead of its stored text. A note in neither the structured
form nor the stored text format (an old or hand-edited one) shows as stored, marked **Unreadable**.
The overview reads `GET /api/agents/images/observations`: the newest 200 of the account's
observations, parsed, and every profile; it is read-only, and deletes use the memory route.

**Image learning and named style profiles:** a profile is the durable description of a look, shared
across your threads and projects. The agent is told to create one when a look to keep first appears
and update it as the look or feedback evolves, rather than accumulate per-image notes. Its description
should cover the look, prompting style and vocabulary, settings it tends to want, and traps, not a
list of images. A project-scoped memory note is for preferences specific to that project, with the
usual permission to remember them. Profiles organise preferences and evidence in the existing
account Memory store, under **Images/Profiles** and **Images/Learnings**. They are not a single
global “best settings” ranking. A profile's preferences have room for depth (up to 1,200 characters,
with a live count in the editor), so one the agent wrote can be edited by hand without being cut
short. Style profiles live in **Settings → Agents → Images → Style profiles** (every profile, whether you

confirmed it or the agent suggested it, its observation count, and New / Edit / Reset / Delete) and
in each thread's image settings, which pins one profile to that thread with a dropdown and offers
the same quick edits. Reset keeps the preferences and forgets the observations; delete removes the
profile and its observations. Both ask first. Changes save immediately. Deleting a profile clears its thread
pins. Ordinary image defaults and other memories are unchanged. The Memory view can inspect and
forget individual observations or profiles; structured evidence cannot be overwritten by its generic
text editor. Use the profile panel or image learning tools for typed edits.

CLI equivalents: `/images profile` lists profiles; `/images profile select <id|none>` pins one;
`/images profile save {"name":"My style","description":"My preferences"}` creates a user profile
(add `"id":123` to edit/rename). `/images profile reset <id>` forgets that profile’s observations;
`/images profile delete <id>` deletes it and its observations. `/memory` lists the full recorded
settings and evidence, `/memory rm <id>` forgets one record, and `/memory reset-images` forgets
all image observations while retaining profiles, preferences and image defaults.

The Images tools include `read_image_learnings`, `save_image_learning` and `save_image_profile`.
Reading returns at most 20 one-line profile summaries (name, up to 360 characters of description,
note count across backends and last touched time), the selected profile’s full description, and five
relevant observations (at most 12 KB of observation JSON). Each observation has a human-readable
settings line with preset, steps, CFG, sampler/scheduler, model, encoder/VAE and LoRAs with weights;
it does not repeat the stored prompt JSON. Notes are clipped to 240 characters and quotes to 160,
with their evidence message IDs and image IDs retained. Current-thread evidence quotes are limited
to 200 characters. User/vision evidence ranks ahead of unverified suggestions; old suggestions stay
readable. Full settings, prompts, notes and quotes remain unchanged in Memory storage. The user can
pin a profile, or the agent can
choose `profile_id` for one generation and explain why in `profile_reason`. There is no automatic
keyword classifier assigning styles. Profiles guide the agent’s validated per-call choices; they do
not silently replace saved account/session manual model selections. Explicit user requests take
priority. `read_image_learnings` can browse recipes across models within a chosen profile using
`all_models`; each recipe keeps its workflow and model/component settings, with long filenames
clipped to 160 characters in the settings line. Within each source tier, task/style words
only rank relevance of observations, never quality. No thumbnail, successful render or agent opinion
establishes which recipe the user likes best.

Before an image submission, the agent sees the relevant observations once per turn for its profile
and operation (generate, refine, hires or inpaint). Discovery (`list_image_models`) covers the
thread's profile for plain generation; `read_image_learnings` covers the profile and operation it
read, or every operation with `all_models`. If the agent calls generation without that, the call
returns `status: "review_once"` with the evidence (notes first), `submitted: false` and a note that
this is not an error; the next call submits. Changing components, LoRAs or the seed asks nothing
more; another profile or operation shows its own evidence once. A turn shows evidence at most twice:
after that every call submits and the server logs a warning, so it can never loop. Evidence counts as
shown once the next model call has gone out with it; a compaction in between folds it away, so it is
shown again. Evidence results (discovery, a read, a review) stay whole for the rest of their turn,
however many calls follow them, and
further calls in a gated batch are skipped with a note to call them again. Nothing carries over
between turns, so Retry, Rewind and clipped old results never hide it. The evidence lists earlier
vision reports and only those user messages that reply to or name an image of the thread (any of its
images, not only the latest five), as context, not as items to resolve. Upscale and removal skip the
review. Chat and terminal show it as "Showed image learnings; nothing submitted yet".
Failed validation can still be explained without submitting a job.

Learning is deliberate and evidence-based. On a later turn, user feedback or a concrete defect report
from `view_generated_image` can support `save_image_learning`, filed under the relevant profile.
Repeated feedback belongs in the profile description rather than another per-image note. The tool
still accepts an unverified suggestion for an explicit user request; this is guidance, not a server
claim that it can determine whether every interpretation is worth keeping. A new record references
a current-thread generated artifact;
its actual parameters and image ID are copied by the server, never supplied as invented settings.
Sources distinguish **unverified suggestion**, **vision observation**, and **quoted user feedback**.
Feedback/vision quotes must match an actual later message in that thread; vision must refer to the
same image. The agent’s note is explicitly an interpretation, including when feedback is negative
or mixed. The server verifies provenance, not whether an interpretation accurately understands
human taste. Updates change only note/task and preserve the original artifact/evidence; new feedback
gets a new record, so a successful job cannot overwrite confirmed evidence. Agent-created profile
preferences remain suggestions; user-edited preferences are protected against agent overwrites.
Observation writes use the account approval setting described above. Style-profile writes still
ask in Ask first/Auto/Edits allowed, are refused in Plan, and run in Bypass.

Records are owner-scoped and segregated by a private backend identity derived from the configured
endpoint and credentials, plus profile and exact model/component identifiers. Neither credentials,
hostnames nor that private identity are included in learning context or Memory text. Changing endpoint
or credentials isolates earlier recipes; restoring them restores that namespace. Replacing weights
behind the same identifiers cannot be detected: reset affected observations when doing so. Profiles
can retain separate recipes for several backends/models without mixing them. Older artifacts without
backend provenance cannot be retroactively assigned a guessed namespace. Existing notes retain
parameter/evidence snapshots if their source thread is later removed, until the user forgets them.

Limits: 20 profiles, 100 image observations and 1000 total memories per account; names 80 characters,
preferences 4,000 (tools, API, CLI and the profile editor, with a live count), task/style 160 and
notes/evidence quotes 500. Storage quota includes structured

records. Image memories are excluded from general system prompts and retrieved only through image
tools. No automatic quality scoring, background experiments or extra generation occurs. Technical
failures remain in tool history; durable quality-failure observations require an artifact. Successful
generation still ends silently, so learning happens on a later user turn, never as hidden follow-up.

**Per-generation tuning:** the agent can now select `preset`, `model`, `clip`, `vae`, `loras`, `steps`,
`cfg`, `sampler` and `scheduler`, as well as size and seed. Before this change, sampling was fixed
and the agent could only adjust prompt, size and seed. Precedence is explicit per-call value,
then session asset/size/seed override, then account assets and Diffu-grounded sampling/preset
size defaults. Sampling changes apply only to the current image; there is no silent save or import
of personal Diffu tuning presets. Empty asset strings opt that call into automatic selection.
For checkpoint workflows encoder/VAE are embedded, so separate component overrides do not
replace them. Changing the workflow does not erase explicit manual asset choices: supply matching
components or empty strings if moving to another family.

`list_image_models` reports effective settings, family recommendations, supported installed sampler/
scheduler options and up to 40 filenames per category (queryable, maximum 100). The agent is told
to discover once, prefer recommended defaults, preserve explicit user choices and tune only when
requested or clearly needed. Steps are integers from 1 to 80; CFG is finite from 0 to 20, with CFG
fixed at 1 for both Turbo workflows. Only the listed KSampler options are accepted. Denoise stays
1 for text-to-image; `enable_prompt_enhancer` and `prompt_enhancer_seed` are the only enhancer
options; arbitrary graphs, backend settings, model downloads, batch generation
and custom enhancer prompts are not tool options.

**Model details (`model_details`)** give the agent a recipe per model instead of one per preset.
It is a read-only Images tool, with no approval card: `name` (an exact installed identifier) returns
the facts for that checkpoint, diffusion model, LoRA or embedding, and `kind` + `query` searches the
installed ones by name, tag or base model (up to 10 matches, each with its base model and tags).
The facts come from three places:

- **LoRA Manager** (optional, on the account's ComfyUI): base model, tags, auto tags, trained words,
  usage tips (a LoRA's recommended strength), notes and its Civitai IDs and file hash. All three
  lists are paged (100 a page; at most 30 pages, 3000 records read and 16 MiB per list, each bound
  on its own), cached for 30 minutes per backend (a minute when any page after the first failed, was
  malformed or timed out, keeping what it read; only a missing first page means LoRA Manager is absent), and joined to ComfyUI's installed names by exact folder and file name only.
- **Civitai** (when **Look up model details on Civitai** is on): the version's base model, trained
  words and description (HTML stripped, 3000 characters), the model page's description (1500), two
  or three short example prompts, and the settings its example pictures agree on: the most common
  sampler and schedule, the median steps, CFG and clip skip, and the usual size. A1111 names map to
  ComfyUI's (`DPM++ 2M` + `Karras` and `DPM++ 2M Karras` both become `dpmpp_2m`/`karras`, `Euler a`
  becomes `euler_ancestral`), and only when that sampler is installed and this app runs it;
  otherwise the consensus says it is unmapped. Lookups go by Civitai version ID, else by file hash,
  only to `https://civitai.com` (a redirect anywhere else is refused, not followed), with a 5 second
  timeout and a 1 MiB cap. Answers are cached in the database for 7 days, and a confirmed 404 ("not
  on Civitai") for a day; timeouts, 5xx, 429, 401 and 403 are not cached and the lookup says it is
  partial or failed.
  Anonymous answers are shared; answers fetched with an account's key are kept under an HMAC of
  that account and key (never the key itself), so no other account or key is served them.
- **Family defaults** (`src/data/modelFamilies.ts`), keyed by base model: Illustrious and NoobAI
  (Euler a or DPM++ 2M Karras, about 26 steps, CFG 5, clip skip 2), Pony (needs score tags),
  SDXL, SD 1.5, Krea 2 turbo and raw, Z-Image and Z-Image Turbo (CFG 1, few steps), MOSS Image
  (25 steps, CFG 2.5, er_sde/simple, from either model folder). Flux, Anima and
  MiniMax H3 are reported as not supported here.

The result's `recommended` block (preset, sampler, scheduler, steps, CFG, clip skip, size) says its
`source`: `civitai_examples` with how many pictures agree, `family_default`, or `user_saved` for a
size the thread saved. The Civitai consensus wins over the family default, and the user's explicit
request wins over both. For a raw/turbo split (Krea 2, Z-Image) the thread's preset decides the
variant, and example settings from the other variant (turbo steps on a raw preset, or the reverse)
are not used; a note says so. LoRAs get a recommended strength (usage tips, then their own weight in the
example pictures: a resource entry with their Civitai version ID, or a resource or `<lora:NAME:w>`
tag whose name is their file; none when that cannot be told), their trained words, and whether they match the selected model's family. The
agent calls `model_details` once before the first generation with a model or LoRA it has not used
in the thread. `list_image_models` also gives every listed model and LoRA its base model, family
and top tags (`assetFacts`), so the agent can pick a model by style. The model browser's details
pane shows the same facts (`GET /api/agents/images/model-details`), and chat and the terminal show
one line per call: model, family, recommended settings and source.

`generate_image` takes `clip_skip` (1 to 4, checkpoints only; `CLIPSetLastLayer`). A
**v-prediction** checkpoint (NoobAI v-pred and its merges) gets `ModelSamplingDiscrete` with
`v_prediction` and `zsnr` automatically, but only on affirmative evidence about that file or
version: "vpred"/"v-pred" in the file name (its stem, never its folders), the Civitai version name, a plain statement in the
version's own description, or LoRA Manager's base model label. Eps evidence there ("eps",
"epsilon", "not v-pred", even in a sentence that also mentions v-pred) always prevents it, since running an eps model as v-pred ruins every
picture. The model page, model title and model tags never apply it; when they mention v-pred,
`model_details` only adds a note. The server decides this, never the tool call, with the same
detector and cached Civitai facts as `model_details` (and, like it, none of them while Civitai
lookups are off). When detection is wrong, the model browser's
details pane has **Prediction: Auto / v-pred / eps** for each checkpoint (diffusion-model workflows
never apply v-prediction, so they have no such setting, and a v-pred diffusion model is reported as
unsupported): your setting, saved per
account and per model file in the image settings, wins over detection, and `model_details` reports
it as `source: user_override`. The agent cannot change it. Without that node the model is
reported as unsupported and generation is refused, as it would render garbage.

**Quality check** (**Check images and retry once if clearly broken**, on by default). After each
generated, refined or inpainted picture the server checks it: first the pixels (almost all black,
white or one flat colour, or noise across the whole frame, on a sampled grid of rows and columns;
pictures under 64 pixels a side are skipped, and above about 4 megapixels only vision judges), then, if those pass and one of the account's models can see pictures, one capped call
to the cheapest of them (the safety check model, the quick model, the title model, then the
thread's own) with a fixed rubric that returns a score, `very_bad` and defects. Only broken output
counts as very bad: melted faces or anatomy, mush, noise, a clearly wrong subject. Style and
mediocre quality never do. A fine or mediocre picture ends the turn silently as before. A very bad
one comes back to the agent with `quality: { very_bad, score, defects }` and one retry allowed:
it tells the user in a sentence what was wrong and what it changes, and generates once more with
better settings (the model's recommended ones, another sampler, more steps, a CFG fix, another
model of the same family). The server allows one automatic retry per user message and refuses a
third generation; if the retry is broken too, the agent explains instead. A retry counts as fixed
only when the same kind of check that flagged the first picture passes it; a vision check that
fails or times out is inconclusive, and the retry's result keeps the first attempt's defects. After
a retry that is broken too or could not be confirmed, the agent gets one more reply without tools
to tell the user (any tool call in it is dropped and the turn ends there), and the chat card and terminal say "Retried once; couldn't confirm the new image
is fixed" with the first picture's defects. Very bad results and
retries that fixed one are saved as image observations with the source **Automatic check** (while
saving is on and observations do not ask first). Upscales and LaMa removals are not checked.

**Settings → Agents → Images → Model details and quality** holds both switches and an optional
**Civitai API key** (stored encrypted like the ComfyUI token, sent only to civitai.com as a Bearer
header). Civitai lookups send the model's Civitai ID or file hash, never prompts, pictures or the
ComfyUI address. Without a key, Civitai hides NSFW example pictures, so some models have fewer
example settings. The Overview card says "checks pictures" while the quality check is on.

Approvals show the complete resolved model/components, prompt, negative prompt, dimensions,
steps, CFG, sampler/scheduler and seed. Those settings are frozen before approval; changing saved
settings while waiting cannot widen the approved cost. Changing backend credentials invalidates
the plan and requires a new call. Bypass retains its explicit no-approval behavior.
The tool result, app’s **Generation settings** details, CLI output and private downloadable JSON
record the actual settings, including prompts. Metadata survives restarts with the image; older
images may have no metadata. Reproducing a result also requires the same backend/model weights.

Poor output is not always a sampling problem. A wrong VAE/encoder or Raw/Turbo mismatch can
break output; a compatible VAE swap is not a guaranteed quality improvement. Start with the
recommended workflow, a known compatible model and a fixed seed. Ask for one controlled change
(e.g. “keep this model and seed; use 32 steps and CFG 4.5”) and compare its recorded settings.
Higher steps cost more and are not automatically better, especially with distilled Turbo models.
These defaults are supported starting points, not GPU-tested quality guarantees for custom models.

Model browsers and account/session selectors use the available window width, with aligned controls
and horizontally readable long filenames. Visible model rows lazily request artwork. If the optional
ComfyUI LoRA Manager extension is installed, Agents searches one bounded page for an exact
catalog category, folder and filename match, showing its real title, base-model label, file size,
tags and sidecar PNG/JPEG/WebP preview. It never guesses compatibility from those labels.
Plain ComfyUI, missing artwork, ambiguous matches, encoders and VAEs show a neutral fallback.
No extension installation is required. Metadata requests are capped at 1 MiB and ten seconds;
artwork is capped at 5 MiB and ten seconds. Preview handles expire after five minutes, are private
to the account and bound to its current backend credentials. The server checks the installed
catalog identity and sidecar path, applies the same egress protections as generation, and proxies
image bytes without exposing backend paths, URLs or tokens. Remote preview URLs and video
artwork are not supported; refresh the browser if a preview handle expires.

Each call makes one PNG. Width/height can be requested in multiples of 64 from 256 to 1536,
with at most 1536 × 1024 pixels; the result includes a reproducible seed. One generation runs per
account at a time, with a ten-minute deadline and a 20 MB output limit. While it runs, a flat grid of blocks fills in with live progress (queue position, model loading, step and percentage, also on the CLI's status line), read from ComfyUI's `/ws` socket for that prompt only ([`server/comfyProgress.ts`](server/comfyProgress.ts)), sent at most 4 times a second to the owner's thread, falling back to `/queue` polling without the socket. Stop/Esc stops waiting and
removes that prompt from ComfyUI's pending queue. An already running GPU job may finish there;
Agents never sends a global interrupt that could stop someone else's job, and cancelled output is
not stored. Errors appear in the existing tool card and CLI output. Successful PNGs live in the
server database, survive restarts and backend cleanup, count toward the account's storage quota,
and are deleted with their thread unless a branch still references them. Branches share the same
private image ID and stored bytes; deleting the original transfers retained images to a surviving
branch. The last referencing thread’s deletion reclaims that storage. Rewinding a conversation does
not reclaim its generated images. `pnpm check:agents-images` exercises generation with
mock ComfyUI/Ollama, permissions, owner-only downloads, cancellation, quota accounting and failures
without running a GPU job. `pnpm check:agents-image-files` checks exact PNG transfers to a mock
Seafile, destination validation, ownership, approval, replacement, quota failures and cancellation
with scratch accounts only. It also runs a plain save request through current-image discovery,
folder discovery, requested folder creation and four binary saves in an older eligible thread,
with the same tool definitions, approval events and round limit used by the app and CLI.

**First titles.** A new thread is named from your first message straight away, while the answer
is still being written, so the sidebar is never empty. When the title model gives nothing usable,
the first line of prose in the message stands in (code fences and what is in them, blank lines and
lines of only symbols are skipped), else the attached files' names, else *Code snippet*. Once the
first answer is in (the first turn that answers: a failed or stopped first turn, a Retry or a
server restart in between do not lose it), the title model names the thread once more from
question and answer, and the title changes when that one is different, as long as it is still that
first automatic title (`title_source` is `first` until then). A rename, *Regenerate title* or a
check that writes the title in the meantime always wins, also when it gave the same title: every
title write counts up a revision, and a background namer only writes when it has not moved since it
started. Spotlight's quick threads are left alone. The
title model's answer is read leniently: thinking and markdown code fences are dropped and the
`{"title": …}` object is found inside any text around it, and a candidate without a letter or a
digit (a bare code fence, `...`, `---`) is never a title.

**Titles keep up to date** (Settings → Agents → Models → *Thread titles*, on by default). A first
title names how a thread started, and threads wander, so every few of your messages (3, 4, 6 or 10;
3 by default, sooner when a thread grows by more than about 24,000 characters over at least two
messages) the server asks the title model once more, after the turn has answered (also when it
ended in a generated image) and without holding up the answer or the next queued message. It gets
the current title, how the thread started (your first message) and a small digest of the latest
exchanges (your last few messages and the start of each answer; no tool results, thinking or files
beyond their names) and answers `{"keep": true}` or `{"title": "…"}`, read as leniently as a first
title. It keeps the title while it still names the main subject (a follow-up or a deeper question
keeps it), and changes it when it no longer names what the conversation is mainly about, or when
it is vague, generic or not a real title. An answer it cannot read keeps the title. A failed
check is only logged, and waits as long as a normal one before it is tried again. A title you set yourself (renaming in the app, or `/rename`)
is never changed automatically; *Regenerate title* (the thread's ⋯ menu, its right-click menu in
the sidebar or the conversation, `/title regen` in the terminal) asks for a fresh title for what the
thread talks about now, saves it straight away and hands the title back to the automatic check. Old
titles stay on the thread as aliases (the last five, with when each was replaced): hovering a thread
in the sidebar, or the title over the conversation, shows *Also known as: …*, and the sidebar's
search, `/resume` and `agents -r` find threads by them too. The thread's columns are `title_source`
(`user` when renamed by hand), `title_history` (JSON `[{title, until}]`, newest first) and
`title_mark` (the last message id when the title was last decided on, which the check counts
from); the thread carries them as `titleSource`, `aliases` and, while a check runs, `checkingTitle`
(windows look again until it is done, and a change streams as a `thread` event when the turn's
stream is still open). `POST /api/agents/threads/:id/retitle` regenerates and answers `{thread}`;
`…/title` still only suggests one for the rename box.

**Suggested reply** (Settings → Agents → Threads → *Replies*, on by default, synced as `replySuggestions`).
When the agent's last message ends by asking you something (a question, a choice, a request for
permission or for missing information), the empty message box shows a suggested answer as its hint:
`Suggested reply: "yes, go ahead" — Tab to complete, or type your own`. Tab in the empty box fills
it in with the caret at the end, so you can change it before sending; typing anything, or an
empty box again after typing, takes the hint away, and Tab with text in the box (or with the `/`,
`@` or `#` list open, which Tab accepts first) does what it always did. On a touch screen, where
there is no Tab, the hint says only the suggestion and a *Use suggested reply* button under it
fills it in. The server thinks of it after a turn answered, in the background, never holding up
the answer or the next queued message: one short call to the title model (Settings → Agents →
Models, else the quick default) with the last few messages as data, answering
`{"reply": "…"}`, or an empty reply when the last message asks nothing (finished work, a report,
a plain statement, "let me know if you need anything"). The reply is first person, in your
language, at most 120 characters asked for and 140 kept, one line. Nothing is asked after a turn
that failed or was stopped, for Spotlight's quick threads, in Plan mode, while an approval waits,
when a message is queued, or with the setting off; a failed call is silent. The suggestion is
kept in memory with the thread (so a server restart loses it) for the message it answers, and is
gone as soon as any newer message exists or the thread is deleted;
`GET /api/agents/threads/:id` and the thread list carry it as `suggestedReply` (only to the
owner) and, while it is being thought of, `suggestingReply` (windows look again until it is in; a
stream still open gets it as a `thread` event). Pictures attached while the model pill shows
*the usual one* are checked against that model (the one Settings names), not against nothing: the
"can't see pictures" warning only shows when the model that will answer is known and has no vision.
`check:agents-threads` covers the answer parsing, the gating, the delivery per account and the setting.

A message sent in a thread appears in the conversation immediately as your bubble (attachments included), before the server stream confirms it; the saved message replaces it when the user-message event arrives, and a failed send returns it to the message box. While a turn runs, Enter in the composer queues the message (files and all) instead, or steers with it (below): queued
messages show in the conversation where they will be: at its end, after the answer being written, as
your own bubbles in sending order, outlined with dashes and labelled *Queued* (*Queued · 1 of 2*),
each with *Edit* (it goes back into the message box, files included; ↑ in an empty box edits the
last one, Esc puts it back), *Send now* and *Remove* (on hover or focus, always on touch; also on
right-click), and *editing elsewhere* while another window has it. A *Model switch pending* line
stands above them when the thread is set to another model. When one is sent its bubble stays where
it is and becomes the message (the server names the one on its way, `sending`, until it is saved).
While an answer is written the window follows the answer, not the queue under it: it keeps the
answer's end in view with the queue in the lower part, never scrolls back up on someone reading
further down, and offers *N queued ↓* when some are out of view. The
server keeps the queue with the thread (column `queue`), so it survives closing the window: when a
turn ends with an answer, the server sends the next queued message as the next turn by itself, on
the same stream, one at a time. A turn that fails or is stopped leaves the queue waiting, with
*Send queued* above it. The queue holds still while a message in it is being edited (a window that goes away
mid-edit lets it go on after two minutes). *Send now* stops the running turn (as Stop does: what it
finished stays saved) and sends that message next, ahead of the rest. While the agent waits on you
(changes to allow, a plan, a form), the composer says *Tell it what to do instead…* and *Send
instead*: the message declines every waiting change with it as the reason, or answers the form
with it, and the turn goes on with the model reading it; *Send now* on a queued message does the
same then. A message with files can't be an answer, so it stops the turn and goes next. A picture
being drawn does not wait on you: a message then is queued, and *Send now* stops the drawing. A turn
that ends before its message is saved (Stop, another *Send now* or a restart while the conversation
is compacted for it) puts the message back at the front of the queue, so none is lost. After *Send
now* a window whose stream stays silent (a phone that slept) joins the turn again after a few
seconds. `check:agents-queue` sends queued messages in each of these states. Windows and
terminals on the same thread see the same queue (`queue` events on the turn's stream). The
endpoints are `POST /api/agents/threads/:id/queue` and `/override`, `PATCH` and `DELETE
…/queue/:qid` (`editing: true` holds the queue and returns the whole message) and `POST
…/queue/:qid/send` (Send now) and `/move`.

**Steering.** A message can also reach the agent while it works, without stopping anything. It
waits, labelled *Steering · read at its next step*, ahead of the queued ones, and the running turn
reads it at its next round boundary: after the step's tool results are saved, before the model is
asked again ([`server/agentSteer.ts`](server/agentSteer.ts), `takeSteers` in `server/agents.ts`).
Then it is a message of yours like any other, saved where it was read, with its files, `/skill` and
@mentions; an address in it counts as given by you. The conversation sent to the model is only added
to, tool results stay right after their calls, and the thinking of the turn so far stays with it, so
the provider's cache holds; the model is told once that the message came in halfway. A message that
would not fit has what came before it compacted first, and a compaction in such a turn keeps both
what you asked first and what you added. Several are read together, in order.
- *When there is no next step* (it was writing its last answer, it is out of rounds, or a picture
  ended the turn), it goes as the next turn at once, ahead of the queue. Stop, a failure, a restart
  or a crash leaves it at the front of the queue as a queued message. It leaves the queue in the same
  transaction that saves it, so it is never lost or read twice.
- *Edit*, *Remove* and *Send now* work as on a queued message, and *Queue* / *Steer* switches one that
  waits to the other. One that is being edited is not read until it is saved. `/compact` only queues.
- *With subagents*: steering leaves them at work. Results that finished by then come in first, your
  message after them, as the last word; like any message of yours it clears the finished ones from the
  card. Retry from a message you steered with keeps the subagents started before it, results included.
- *Afterwards*: Retry runs from the last message, so from the one you steered with, and keeps the
  work before it; Rewind can go back to it; the stats count the calls after it under it; a shared
  answer shows the first message too. The turn is still one turn: one "answered" notification.
- The endpoints take `how: 'queue' | 'steer' | 'now'` on `POST …/queue` and `steer: true | false` on
  `PATCH …/queue/:qid`; waiting messages carry `steer` in the thread and in `queue` events, and saved
  ones `meta.kind` `steer`.

**The send button while it works** says what it will do, *Queue* or *Steer*
([`src/apps/AgentsSendButton.tsx`](src/apps/AgentsSendButton.tsx)). The arrow in it, or on a touch
screen a long press on it, opens a small menu above it: *Queue* (sent when it is done), *Steer* (read
at its next step, it keeps working), and *Stop and send now*, which does that this once. Choosing
Queue or Steer sends nothing: it only sets what the button and Enter do from now on, for the account
(synced as `whileWorking`, Queue by default; also Settings → Agents → New threads → *While it works*).
Ctrl+Enter (Cmd+Enter) does the other one, this once; inside a code block, where Enter is a new
line, it does what the button says. The menu leaves the caret and a phone's keyboard as they are, and
lifting the finger after the long press neither sends nor picks. A screen reader or a keyboard on a
touch screen gets a button of its own for the menu. While the agent waits on you the button is *Send
instead*, as above; at rest it can be *Compact and send* or *Compact now* (see *Compaction*). Files can be attached while it works, for either.

```sh
pnpm check:agents-steer   # the server: what Ollama, Claude and OpenAI stand-ins that refuse a wrong order are sent, and every way a turn can end before the message is read
pnpm check:agents-queue   # headless Chromium: queued messages, Send now and steering in every state, and the send button and its menu with touch, mouse and keyboard at 320 and 390 px; Compact and send and Compact now there and at 1280 px
```

While a turn is under way, one line under the conversation says what is happening now, where there
is no text or thinking coming in to show: *Waiting for <model>…* until the model sends something;
*Writing a Python script… 120 lines*, *Writing Python: <what it is for>…*, *Writing index.html…* or
*Preparing: <tool>…* while it writes a tool call; *Running…* (or *Running 3 steps…*) under the cards of
the steps that run, which are named in the present tense until they are done; *Waiting for your
answer…* or *Waiting for you to allow this…* when it is your turn. Waits and runs show their seconds
after the first few. The line keeps its own count
([`src/apps/AgentsWaiting.tsx`](src/apps/AgentsWaiting.tsx)), so the messages above it don't render
again, and screen readers hear what it says but not the numbers. Quick answers, subagents and task
runs have the same line, and the `agents` command says the same in its status line.

What the model is writing comes from the providers' own streams of a call's arguments (Claude,
ChatGPT and OpenAI, custom endpoints; Ollama sends a call whole, so there it stays *Waiting for…*).
[`server/agentCallWriting.ts`](server/agentCallWriting.ts) adds a `writing` field to the stream's
`delta` events, at most four times a second: the tool's name, the characters and lines so far and,
once whole, a file's path or a script's or command's description. Never the arguments themselves. It
is null when a reply breaks off, gone once the call is saved, and part of the `snapshot` a window
gets when it joins a turn halfway.

A turn that does not end with an answer says how it ended, with **Retry**: *Interrupted: the
server restarted (an update)*, *Interrupted: the server stopped unexpectedly*, an error, or
*Stopped* (the thread's `interrupted`, saved with it). When it had taken steps already, the button is
**Continue**: it carries on after the last one, with everything it did kept, and **Start over** beside
it is the Retry described below (`/retry` and `/retry over` in the `agents` command). On SIGTERM (a deploy; Docker waits about 10
seconds) the server keeps the reply each running turn was writing, answers its unfinished tool calls
with "the server restarted", and marks the thread; a thread still marked as running when the server
starts (`turn_at`) was cut off by a crash or a kill and is marked that way. Queued messages wait
after a restart, for *Send queued*. [`server/shutdown.ts`](server/shutdown.ts) runs every part's
shutdown hook (Agents turns, Empires battles) from one signal handler. When a turn's stream drops,
the window first looks for the turn again, a little slower each time, for a minute (*Reconnecting…*),
picking it up where it is if it still runs; only then does it say *The connection dropped*, with
Retry and Look again. A message that never got there goes back into the box. Retry (`POST
…/retry`, streamed like a message) is also in the last answer's action row, between Share and
Options (in the image's row when the turn ended with an image and no text), to have it written
again; a turn that left nothing to put it under keeps a quiet Retry line below it: the
last turn's output (a partial or failed reply, its tool calls and results, or the answer) goes and
the same message, with its files, is answered again with the thread's model, mode and tools; queued
messages run after it. Every message and card has the same quiet action row on its own side (right
under your messages, left under answers, tool cards, images and summaries), in the same order: its
own actions where it has them (**Share** on an answer; **Save to Files…** and **Generate another**
on an image), then **Options** last, a menu with hints for the rest. On a desktop a row shows only
while the pointer is over its own message or something in it has keyboard focus; it keeps its
space, so nothing moves. On touch it is always shown, its words right under what they
belong to and their 40 px targets reaching down into the gap below. Your messages' **Options** has **Copy**, **Edit & resend** and **Rewind to
here** (also in their right-click menu): after a desktop dialog that says how many
messages go, it and everything after it leave the thread (`POST …/rewind`; a running turn is
stopped first, the queue stays) and it comes back into the message box with its files. What the
tools did is not undone: memories, the plan, notes, calendar events and files the agent changed in
the work folder stay as they are.

**Branch off from here** is in each message’s Options menu and right-click menu. It opens a new thread containing every message through that point, including
files, thoughts, tool results and compaction summaries. The original stays unchanged. Mode, model,
tools, project, work folder, permission and image settings/profile carry over; queues and pending
approvals do not. Account/project memories remain shared. The title is `<original title> — from
YYYY-MM-DD`, using the selected message’s UTC date, with the original title kept in its history.
It is treated as a manual title. Wait for a running thread to finish before branching. The terminal
has `/branch [message id]`; omitting the id branches from its last message.

**Opening a thread** works on a slow connection too. Straight after the tap the row is marked and the
thread's title, model and tools show (the list knows them); in place of its messages comes a quiet
outline after 0.15 s, never the new-thread screen
([`src/apps/AgentsThreadLoading.tsx`](src/apps/AgentsThreadLoading.tsx)). After 8 s it says that it
takes long, with *Try again*; when it fails or the device is offline it says so, with *Retry*, and it
tries by itself once the browser is back online. You can type meanwhile (drafts are kept per thread),
but nothing is sent until the thread is there. Going to another thread cancels what the last one was
still loading.

- **The latest messages come first** (`GET …/threads/<id>?tail=30&lean=1`,
  [`server/agentWindows.ts`](server/agentWindows.ts)): about 30 messages, from the start of a turn, and
  no more than about 48,000 characters. Only when the newest turn alone is longer does it begin inside
  a turn, at a reply with the results of its calls. A window also says what the client needs to know
  of what is before it: `more`, what wrote the last reply there (`by`, for the model lines), and
  whether your last message or a fresh start is there (`turn`, for Retry). `to=<message>` makes it
  reach back to a message; Back from an artifact uses that to find the place you were reading.
- **Long texts come short** (`lean`): what a step was given and what it answered, and thoughts over 600
  characters keep their beginning and end, marked `cut` with what the labels count (a written file's
  size and lines, a thought's words). Opening the step or the thoughts, or copying them, reads the
  whole message (`GET …/threads/<id>/messages/<message>`, for whoever may read the thread). A step
  that waits for your answer always comes in full, and so do questions, pictures, masks and videos,
  whose cards show everything. Transcripts of subagents and task runs have every message, with their
  long texts short.
- **Earlier messages** load by themselves well before you reach the top, 60 at a time, and what you
  are reading stays where it is ([`src/apps/agentsScroll.ts`](src/apps/agentsScroll.ts)): also in
  Safari, which has no scroll anchoring, and there they wait until a glide from your finger has ended.
  At most three come without you scrolling up. The *Earlier messages* button is there for the
  keyboard and screen readers, and becomes *Retry* when loading failed.
- **Threads opened before** in this visit show at once as you left them and are then read again
  ([`src/data/agentWindows.ts`](src/data/agentWindows.ts)). The last part of up to 12 threads, 3
  million characters together, is kept in memory only, never in the browser's storage (a thread can
  have bank data in it), and goes when you sign out.
- A client that doesn't ask for `lean` (the terminal's `agents` command, an older tab) gets every
  message in full, as before. The search in your browser (Ctrl+F) and *Select all* see what is loaded.

The server doesn't compress these answers: they are small now, and they mix private text with text from
web pages and mail, where the size of a compressed answer can give something away.

```sh
pnpm check:agents-threads       # windows, short texts, who may read them (among the history search's checks)
pnpm check:agents-thread-open   # in headless Chromium, phone and desktop: the loader, a slow and a dead connection, scrolling up, fast switching, Rewind, Retry, branches
node scripts/agents-thread-open.ts --measure --built   # times opening a 4 MB thread on 4G and 3G, from the build in dist/
```

**Generate another** sits in an image’s action row, before **Options**, and in its right-click menu.
It draws another image in the same thread with the same prompt, components, LoRAs, sampling and
size, without asking the model or showing an approval card. It uses the usual progress and Stop
controls, account job limit and storage quota. Images must be on in Tools, ComfyUI must be connected,
and the recorded components must still be installed; a missing component is named in the error.
Retry after this action repeats it directly. Both actions work with keyboard controls and touch.

**Upscale an image.** Choose **Options → Upscale…**, browse the installed upscale models by
folder or search, select a model, and choose 1.5×, 2× or 4×. The preview shows the final dimensions
with the source aspect ratio preserved; outputs above 4096 px per side or 16,777,216 pixels are
blocked. No prompt or diffusion settings are needed. The model's native intermediate image can
exceed the requested output size, so the output limit is not a memory guarantee. Sources above
2048 px per side must be resized separately before upscaling; original pixels are never silently
reduced. **Upscale settings** records the source and model input dimensions. Upscaled results have
no seed. **Upscale again** repeats the recorded
operation from its original source rather than enlarging the enlarged result. Progress and Stop
work like Generate another, and the terminal labels upscale results and settings explicitly.
Upscale observations retain their operation and exact upscale model. `read_image_learnings` with
`operation: "upscale"` retrieves those notes (optionally filtered by `upscale_model`);
`all_models: true` can include all operations. Default diffusion evidence excludes upscale notes.

**Refine an existing image or generate with hires.** Refinement uses diffusion to add or change
fine detail. `generate_image` with `operation: "refine"` starts from an owned source, inherits its
recorded diffusion components, prompts, LoRAs, sampling and seed, then applies explicit overrides.
If the source was model-upscaled, the server follows owned provenance to its diffusion ancestor
(up to eight images, rejecting cycles and foreign or missing ancestors). A source without saved
diffusion settings requires an explicit prompt and compatible configured components; no prompt
is invented. The original image is never changed.

Refinement defaults to 1.5× and denoise 0.2; scale 1–2 or explicit dimensions are accepted. Sizes
round to a 64-pixel grid from 256 to 2048 per side, with at most 4,194,304 pixels. Lanczos resize
with center crop fits the requested shape, so grid rounding can trim edges. An optional installed
`upscale_model` enlarges pixels before encoding; that model stage accepts sources up to 2048 per
side and retains the native-intermediate memory caveat above. Refinement does not require an
upscale model. Turbo CFG remains 1; Krea2 always requires model-only LoRAs.

For new generation, `hires: { scale: 1.5, denoise: 0.2 }` adds a second image-space diffusion pass.
The first pass uses ordinary generation limits; the second uses refinement limits, the same
components, conditioning and seed, and its own optional steps/CFG/sampler/scheduler/upscale model.
Only the final image is saved. Approval shows both stages; metadata records base and final sizes
and resolved stage settings. Generate another reconstructs both stages with a fresh shared seed,
without applying the scale twice. Refine again starts from the original source with a fresh seed.
The existing optional generation approval, Stop, quota, private storage and silent-success rules
apply. Refinement and hires observations retain their operation, separate from ordinary generation
and model-upscale evidence. These workflows do not implement masked inpainting.

**Refine an image.** Choose **Options → Refine…** for a diffusion pass over an existing image.
Choose 1×, 1.5× (default), 2×, or custom dimensions, and strength from 0.1 to 1 (default 0.2).
Higher strength can change details and composition. Scale rounds each side to the nearest 64 px,
so the aspect ratio is approximate; custom dimensions can crop. Outputs must be multiples of 64,
256–2048 px per side, at most 4,194,304 pixels. An optional upscale model runs before diffusion;
its intermediate size and memory needs can exceed the requested output.
The nearest owned diffusion source supplies the prompt, components and sampling. The dialog can
override the prompt and, under **Advanced components and sampling**, the workflow, model,
encoder, VAE, steps, CFG, sampler and scheduler. Images without recorded diffusion settings need
an explicit prompt and configured components; the backend never invents a missing prompt.
**Refinement settings** records the operation. Observations retain refinement strength and the
full hires stage settings, with separate workflow labels and model filters. **Refine again** starts from the original source
with a fresh seed. Progress and Stop work as for other image operations.

For a new image with a second hires pass, ask the agent in the composer or terminal, for example:
“Generate a lighthouse, then apply a 1.5× hires pass at strength 0.2.” The `generate_image` tool
accepts `hires: {scale: 1.5, denoise: 0.2}` with optional upscaler and sampling overrides.
**Generation and hires settings** records both stages and the final image dimensions;
**Generate another** repeats both stages. This does not change the session's saved defaults.

**Step limit** ([`src/data/agentStepLimit.ts`](src/data/agentStepLimit.ts)): one message may take the
agent a number of rounds (a model call and the tools it asks for), and then it answers with what it
has; your next message carries on. Settings → Agents → New threads → *Step limit* picks it, for all
threads, from the next message on:

| | Quick | Deep research | With a work folder | While todos are open | At most |
|---|---|---|---|---|---|
| Short | 6 | 24 | 60 | 150 | 1 hour |
| Medium | 12 | 48 | 120 | 300 | 2 hours |
| Long (default) | 24 | 96 | 240 | 600 | 4 hours |
| Very long | 48 | 192 | 480 | 1,200 | 4 hours |

Subagents get the same rounds within their own limits (60 tool calls, 20 minutes), and background
tasks keep the limits set on each task.

**Compaction** ([`server/agentCompact.ts`](server/agentCompact.ts), with the calls in
[`server/agents.ts`](server/agents.ts)): a long thread outgrows the model's context window, so room is
made in it, in two steps. Everything stays in the thread for you to read; only what the model gets
changes, and it can look the rest up again.

1. *Old tool output is cleared.* Past the threshold, tool results over 500 characters from before the
   recent part go to the model as a stub: `[Cleared to save room: read_file js/save.js, 40 KB.
   recall({id: …}) shows it again.]`. Long texts in old tool calls (a script, a whole file written)
   keep their first 200 characters and such a marker. What anyone said stays whole. Never cleared:
   your answers to a form, the todo list, a plan's approval, skills and other instructions the agent
   follows (`NEVER_CLEARED`). A clear is a message with role `cleared` whose `meta` says up to which
   message it goes, shown as a quiet *Old tool output cleared · 312k → 90k*. It happens in one big step,
   only when it frees at least 20% of the window and ends at three quarters of the threshold or lower;
   otherwise the thread is summarised instead, since clearing breaks the prompt cache each time.
2. *The older part is summarised.* The thread's own model writes a structured summary (your goals and
   requests, decisions, files and paths, the current state, open todos, errors and their fixes, the
   next step), saved as a boundary: a message with role `compact` (column `compact` holds how it came
   about). From then on each call sends the system prompt, a note from the app with the summary, your
   own messages from that part word for word (newest first until their share is used up, a very long one
   clipped), the open todos and the names of files you attached, and then the latest messages exactly
   as they were (`compact.keep` is the first of them). The part that stays begins at a turn's start
   where that fits, else at a step of a turn, never between a call and its result. In the middle of a
   turn that began in the older part, the message it works on is in the note. The summariser gets every
   message with its id, so it can point to one (`#812`), tool results only as short as needed to fit
   (older ones shorter), and how long the summary may be. Compacting again summarises the earlier
   summary with what came after it, and your messages are carried over.

**How much stays** (Settings → Agents → New threads → *Keep after compacting*, following your account):
the summary, your messages and the recent part together take about 8% of the window (*Lean*, at most
20k tokens), 20% (*Balanced*, the default, at most 70k) or 35% (*Keep more*, at most 150k); keeping more
costs more with every step. The system prompt and the tools come on top. It is never more than half the
room between those and the threshold, so a small local window ends well below the threshold too. By
itself a summary is only made when it frees a tenth of the window, so a thread is not compacted over
and over.

**recall** ([`server/agentRecall.ts`](server/agentRecall.ts)) is offered from the first clear or
compaction on. By `id` it gives a message, a tool result, what a call was given or a text file you
attached, in pages of 12,000 characters; `find` looks for a text in everything said and returned
earlier in the thread. It says what it is, when it was made and that it may have changed since. It only
reads, so it runs without asking in every mode. It never leaves the thread or passes the last *Start
fresh*, what it brings back is data like the original (which stays in the thread, so private stays
private), and a shared link only says *Looked back in this thread*. A call in which the model copied a
marker as if it were the text (into a file, say) is refused before it runs.

Everything that is not a message reaches the model as before, in the system prompt: the todo list, plan
mode and the permission mode, the work folder and its AGENTS.md, memory and skills. Ask for a compaction
with `/compact` (in the composer, with a suggestion as you type it, or the agents command), *Compact
conversation…* in the thread's menus (with a box for what to keep) or *Compact now…* in the context
breakdown: that always writes a summary, and text after `/compact` steers it, as in Claude Code. It is
sent like a message, so while a turn runs it waits in the queue (a `/compact` message to a thread that
is answering gets 409, like any message), and one with nothing new since the last boundary does
nothing. By itself (Settings → Agents → New threads → *Long threads*: on by default, at 85% of the
window, 60 to 95% or off): a message that would take the estimate past the threshold has room made
before it, so the turn starts with the message and its files whole; within a turn, room is made before a
model call past it; and a call the model refuses as too long is summarised and tried once more. When the
summary fails, what clearing frees is taken instead. The send button says so before you press it (below). The *Conversation compacted* divider opens to the
summary and says what was kept; the context breakdown shows the summary as a part of its own, marks the
threshold on its bar and says when the thread was last compacted or cleared.

**Compact and send, Compact now** ([`src/apps/agentsRoom.ts`](src/apps/agentsRoom.ts), the button in
[`src/apps/AgentsSendButton.tsx`](src/apps/AgentsSendButton.tsx)): when sending would first make room in
the thread, on the model it is set to now, the send button (and so Enter) says *Compact and send*. With
an empty box it is *Compact now*: pressing it makes the room and sends nothing (Enter in an empty box
does nothing). Its tooltip, or on a touch screen a line under the box, says what will happen: old tool
output is cleared, or older parts are summarised, and nothing is deleted from the chat. *Compact now*
does what an automatic compaction would, so it only clears when that is enough, where `/compact` always
summarises; Retry after one that failed does the same again. The server gives the answer
(`GET /api/agents/threads/:id/room`, with the size of the message), with the calculation the turn itself
uses (`roomBefore`, and `src/data/messageSize.ts` for the message), so it follows another model, a long
message or file, the settings, a turn and a compaction. It is asked once for the thread as it is, and
about a message only when that would take the thread past the threshold, shortly after you stop typing;
without an answer the button is the plain arrow. When the chat is past the model's whole window and
nothing would make room by itself (it is switched off, or there is too little to clear or summarise),
the arrow stays and a line under the box says that. A `/skill`, an @mention or a work folder's AGENTS.md
is only read as the turn starts, so one that is large can still have room made without the label. While the
agent works the button is *Queue* or *Steer* as always.

How it fits with the rest: **Retry** answers the last message again, and **Rewind** goes back to one of
yours. A compaction after that message stays when it kept the message word for word, as what it
summarised is all still there; otherwise it goes too, and the model gets the messages before it as they
are again. A clear after it is undone. Compactions from before the kept part existed read and behave as
they did. Retry after a `/compact` that failed or was cut short (the thread's `interrupted` carries
`compact`) compacts again and removes nothing. **Branches** copy boundaries and clears along; each copy
remembers the ids it had (column `was`), so what a summary points to is found in the branch. **Shared
links** never carry a summary (it can hold what tools returned): they show the messages as before.
**Spotlight**'s quick answers and **subagents** compact the same way; background task runs never do.
A **restart** keeps every boundary (they are messages); one in the middle of a `/compact` leaves the
thread as it was, with Retry to compact again. With a Claude model, a turn compacted halfway goes on
without the thinking of its earlier steps.

```sh
pnpm check:agents-compact   # /compact with and without instructions, what the next call gets, the threshold, a too-long refusal, /compact while a turn runs, Retry, Rewind, branches, shares, a restart; clearing alone, byte-identical prefixes between clears, calls and results paired for every provider, recall and what it refuses, a copied marker refused, what stays word for word per level, a second compaction, small windows, compactions from before; the send button's answer against what sending then does, to the token, and Compact now
```

**Pictures** you attach show as thumbnails in the message box and on your sent messages
([`src/apps/AgentsImages.tsx`](src/apps/AgentsImages.tsx)); other files stay chips with their name.
A click opens the picture over the window: ← and → (or a swipe) go through the message's pictures,
Esc or a click beside it closes it, and it has *Download* and, for a sent picture, *Open in
Preview*. The server keeps a picture's bytes with its message anyway (vision models get them on
every turn), so a thread opened later shows them again: `GET
…/messages/:mid/attachments/:index` serves one to the thread's owner, as the picture types it knows
or as plain bytes otherwise, never rendered as a page. Preview opens such an address with props
`src`, `name` and `from` instead of a file path. Shared links still carry only names and sizes.

**Picture previews.** Thumbnails and inline pictures don't download the original: a 1024² PNG is
about 2.7 MB, and a Studio page of 60 thumbnails was 162 MB before (27 s on a 50 Mbit/s link). They
load a preview instead, `…/preview/384` or `…/preview/768` after a generated image's or a message
picture's address (`GET /api/agents/images/<id>/preview/<size>`, `GET
…/messages/:mid/attachments/:index/preview/<size>`, [`server/imagePreview.ts`](server/imagePreview.ts)):
the same picture with its longer side at that size, its shape, transparency (alpha, palette and
tRNS colour keys) and colour-space chunks kept, its text chunks (prompts) dropped. Thumbnails
(Agents, the Studio grids, Video Studio's picker, observations) take 384; inline pictures (a
generated image in a thread, a gpt-image result) choose 384 or 768 through `srcset`, never the
original (a phone's 3× screen would otherwise always take it); only Image Studio's own preview of
the picked picture may take the original on a big or sharp screen. Full views, **Download**, **Open in Preview**, edits, masks, Save to
Files and picture sources still use the original address, byte for byte. A preview is made on
demand in one worker thread ([`server/imagePreviewWorker.ts`](server/imagePreviewWorker.ts)) from
the PNG alone: no database, session or network there. Its limits: originals up to 32 MB and
4096 × 4096 pixels by their header (checked before anything is inflated, and the inflate capped
to what the header needs), 12 jobs waiting or running (checked before the picture's data is
loaded or decoded; for a message picture SQLite has still parsed the stored attachment JSON, in
native code, to find its type and length, also on a cache hit), 15 s
from admission (a running job past it is stopped with its worker), previews up to 2 MB. What the
worker won't shrink faithfully (not a PNG, 16-bit or below 8-bit samples, interlaced, animated,
turned by EXIF, a grey picture with an ICC profile, a bad chunk CRC, an unknown critical chunk,
chunks out of order, malformed, too big, already small, or no smaller), or can't right now (queue full,
too slow), gets the exact original from the same request, once, so nothing retries in a loop; a
JPEG or WebP picture with a message always does. Previews are kept only in the server's memory,
per account, for 10 minutes and 48 MB in all; nothing derived is written to disk. Before a cached
one is sent and after a job finishes, the session and the picture are checked again, so a deleted
picture, a signed-out session or another account gets a 404 or 401, never a preview. Signing out
cancels that session's waiting and running jobs. Responses are `private, no-store` like the
originals, with `X-Preview: <size>` or `original` (and `X-Preview-Cache: hit` or `miss` on a
preview). A generated image's `HEAD` reads only its stored
length. gpt-image's rough previews while it draws stay as they were. `pnpm
check:agents-image-previews` covers it; it lowers the deadline and the cache size with
`IMAGE_PREVIEW_DEADLINE_MS` and `IMAGE_PREVIEW_CACHE_BYTES`, which can only lower them.

**Shared links** ([`server/shares.ts`](server/shares.ts), [`src/apps/AgentsShare.tsx`](src/apps/AgentsShare.tsx)):
*Share thread…* (the thread's ⋯ menu, its right-click menu in the sidebar or the conversation) and
**Share** in the action row under each final answer (on hover or focus, always on touch) make a link to the whole thread or to one
answer with the message it answers. A link is a snapshot taken then: later messages, a rewind or a
retry don't change it. It can expire after 1 hour, 1 day, 7 days or 30 days, or never (the
default). The dialog shows the links the thread or answer has already (Copy, Open, *Stop
sharing*) before offering *New link*, and Settings → Agents → *Shared links* lists them all.
Opening one (`/s/<token>`, 144 random bits, the only way in; nothing lists them) shows a plain page
the server renders itself, not MvL OS: the title, the date and expiry, your messages as bubbles and
the answers as Markdown (the app's own parser, turned into HTML in which every piece of text is
escaped; links only to http(s) and mail, pictures only from https and data:). What goes in: the
title, the model, your messages (attached files by name and size only) and the answers; tool calls
only as labels that name nothing they were given (*Searched notes*, *Looked at the calendar*),
except a web search's query and the site a page was read from. Tool results, thinking, memories and
the plan are never copied. The page runs no script: `Content-Security-Policy: default-src 'none';
style-src 'nonce-…'; img-src https: data:`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy:
no-referrer`, `Cache-Control: private, max-age=60`, and it sets and reads no cookies. A link that
never existed, expired or was revoked is the same 404. Stopping sharing deletes the snapshot,
expired ones are deleted when shares are next touched, and deleting the thread or the account
deletes its links. The endpoints are `POST /api/agents/threads/:id/share` (`{kind: "thread" |
"response", messageId?, expires?: "never" | "1h" | "1d" | "7d" | "30d"}`, answering `{token, url,
expiresAt, …}` with the address from `PUBLIC_URL`), `GET /api/agents/shares` (`?thread=` for one
thread's) and `DELETE /api/agents/shares/:token`.
Settings → Agents (also the app's ⚙) picks the model for Quick, Deep and titles, whether titles
keep up to date (and how often they are checked), what a new thread starts with, whether and when long threads compact by themselves and how much stays then, and shows the system prompt: `~/AGENTS.md`, your own from Seafile when Seafile is
home, otherwise a read-only built-in one ([`src/data/agentsPrompt.ts`](src/data/agentsPrompt.ts)).
It is one component everywhere (the Agents window, the Agents page and Settings → Apps → Agents), and opens on an *Overview*: one card per section with a line on how it is set up (ComfyUI not connected, Ollama Cloud missing a key and failed checks are marked), and a card opens its section. The sections are grouped: **Models** (Providers, Models), **Chats** (Assistant, New threads, Sidebar, System prompt, Memory, Archived), **Tools** (Plugins, Images, Web search, Skills, Dictation), **Automation** (Tasks) and **Safety & sharing** (Permissions, Shared links, Notifications). With room they are a list on the left; on a phone or in a narrow window the groups are tabs that scroll sideways, a group's sections a list under them, and a section opens over that list with a way back. The search at its top finds any single setting in every section and goes to it (see *Finding a setting* under *Notes, launchers and sign-in*).
- **Providers**: Ollama Cloud, the OpenAI API key, Sign in with ChatGPT, the Claude (Anthropic) API key and each custom API are cards of one shape (name, a *Connected* / *Not set* / *Error* badge, one line, and Test, Edit, Remove or Sign in / Sign out), set right there (`POST /api/integrations/ollama/test`, `POST /api/integrations/claude/test` and `POST /api/agents/openai/key/test` check the key in use). The Claude and OpenAI cards also show what was spent and the credit left (the Claude card also its plan's monthly credit), and the ChatGPT and Ollama Cloud cards the plan's usage (see *Costs*). Agents with no provider yet shows these cards on its start screen. Settings → Integrations keeps its own Ollama form.
- **Bank accounts**: connecting your bank, which accounts and models agents may use (see *Bank accounts*).
- **Models**: the model and the thinking effort for Quick, Deep research, thread titles and the safety check, and which models the pickers show (see *Models, makers and thinking effort*).
- **Memory**: what the agent remembers, yours or a project's, as a tree to search, add to, edit, move and forget (a project's *Project memory* opens it at that project).
- **Archived**: archived threads, each to open, restore or delete (after asking). Archiving stays in a thread's menu and the selection bar; the window's sidebar buttons for Archived and Memory open these sections.
- **Notifications**: the Agents and Agent tasks rows of Settings → Notifications and push on this device, the same components, so the page can set them.
- Older section ids still work (`general` opens Providers), for addresses, links and `showAgentsSection`.
Spotlight takes questions too: *Ask Agents* is under the web search (with *Ask the assistant* below it), and a `?` in front makes it
the top hit. `OLLAMA_URL` points it at a stand-in for ollama.com when testing.

The Calendar tools ([`server/agentCalendar.ts`](server/agentCalendar.ts)) work on the calendars
connected in Settings → Integrations → Calendars, Google and CalDAV, shared ones included, through the same
code as the Calendar app: `calendar_list_calendars` (ids, names, accounts, which can be changed,
whose they are, the default for new events), `calendar_list_events` (a range, by default the next
14 days, with an optional text search over title, description and place), and
`calendar_create_event`, `calendar_update_event` (only the fields given) and `calendar_delete_event`.
Changes always wait for *Allow*, in every permission mode (plan mode doesn't offer them), and the
card says what happens: the calendar, the event, the time and what changes. A new event can repeat
(an RRULE); for one occurrence of a repeating event a change or a delete is that occurrence's alone
unless the agent asks for the whole series. The window sends its time zone with each message, so the
agent knows today's date and, from the time each of your messages was sent (written at its end, see
*Prompt caching* above), the time where you are; times go both ways in that zone. Google
connections from before editing existed are read-only: the agent says to connect Google again. The
group is only offered with a calendar connected.

The Mail tools ([`server/agentMail.ts`](server/agentMail.ts)) work on the JMAP accounts linked in
Settings → Integrations → Mail (Fastmail and other JMAP servers), through the same code as the Mail
app ([`server/jmap.ts`](server/jmap.ts)): `mail_list_accounts` (accounts, send-as addresses,
mailboxes), `mail_search` (the Mail app's search syntax, in one account or all of them),
`mail_read` (a message or a whole conversation as plain text: no HTML, no pictures, nothing marked
read), `mail_draft` and `mail_send` (new, reply or forward, threaded) and `mail_update` (archive,
trash, move, read/unread, flag, junk; nothing deleted for good). Every mail call waits for *Allow*,
searches and reads too, in every permission mode, Auto, Edits allowed and Bypass included (plan mode
offers only the reads, which ask as well), and no "allow from now on" reaches it. The one way
round it is on a search or read card: *Allow mail reads for 15 min* lets `mail_list_accounts`,
`mail_search` and `mail_read` run without a card in that thread only, in every mode, for 15 minutes
from then (kept on the server, which checks the time; a restart ends it). The thread's *permissions
chip* (below) shows the minutes left and can end it early (`DELETE /api/agents/threads/:id/mail-reads`),
and the prompt says so; drafts, sends and changes ask every time all the same. Or for good: Settings →
Agents → Permissions has *Mail searches and reads: Ask (default) / Always allow*, per user (table
`agent_mail_reads`, `GET`/`PUT /api/agents/mail-reads`), also set by the quieter *Always allow mail
reads* on a read's card. With it on, reads run without a card in every thread and mode, the
15-minute button goes away and the thread's permissions chip says *Mail reads always allowed*;
drafts, sends and changes still ask, Bypass included.

**The permissions chip.** Everything that runs without asking in a thread right now is one chip in
its top bar: mail reads (for a while or always) and plugin tools allowed for a while (tools allowed
always don't raise it by themselves). It says what it is, or *2 permissions · 5 min* (the time left
until the first one ends); on a phone, and in a narrow window, only an icon and that time. Pressing
it lists each in plain words with until when and *Stop allowing*, and a link to the Permissions
settings (a menu; a sheet on a phone). Each call is
checked first (the account, the ids, the recipients, the mailbox) and the card shows what will
happen: for a send the account, From, To, Cc, Bcc, Subject and the whole text that goes out.
Message ids are the account's number and the server's own id, so they only resolve within your own
accounts. What mail says comes back marked as third-party content, never instructions. The group is
on by default (threads from before it too) and offered once an account is linked; the prompt names
the accounts. `pnpm check:agents-mail` checks it against the JMAP stand-in.

With the Notes group on too, the agent can work with notes linked to events
([`server/agentNoteLinks.ts`](server/agentNoteLinks.ts), see *Notes and calendar events* below):
`make_meeting_note` (a meeting note for an event, already linked: "make notes for my 2pm meeting"
finds the event with `calendar_list_events` first), `link_note_to_event` and
`unlink_note_from_event`, and, only looking, `notes_for_event` and `events_for_note`.
`calendar_list_events` says how many notes each event has (`linked_notes`). Linking mails nobody and
only adds a private backlink to the event, but it is written into the event, so the three that
change things ask in every mode (Auto, Edits allowed and Bypass too), like the other calendar tools;
`notes_for_event` and `events_for_note` only read and run without asking. Plan mode doesn't offer
the changing ones. Their cards say which note and which event.

Web fetch reads an address straight away only when it came from outside the model: your own
messages, search results, or the links of a page it already read, exactly as given. Any other
address waits for *Allow*, shown in full, while the thread holds anything private (memories, notes,
calendars, code, Seafile, attachments): a page could otherwise talk the agent into "reading"
`https://someone.example/?d=<your notes>`.

**Push notifications** ([`server/webpush.ts`](server/webpush.ts), [`src/os/push.ts`](src/os/push.ts)):
Settings → Notifications → *Push notifications on this device* subscribes the browser, or the
installed app (on iPhone and iPad from iOS 16.4, once MvL OS is added to the Home Screen and opened
from there). When an Agents answer is in, or the agent waits for an *Allow* or a form, and no
window is watching that thread, the server sends it as Web Push (VAPID, RFC 8292; encrypted per
RFC 8291, checked by `pnpm check:push` against the RFC's example), with no dependencies. Tapping
it opens the thread, and any push opens what it is about: a task reminder that task, new mail that
message ([`src/os/openUrl.ts`](src/os/openUrl.ts) takes only what each app allows from the address). The server's keys are `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`, or generated
once into `DATA_DIR/vapid.json` (keep it: new keys mean every device has to turn push on again);
`VAPID_SUBJECT` (a `mailto:` or `https:` address) defaults to `PUBLIC_URL`. Subscriptions are only
accepted for the browsers' push services (Google, Mozilla, Apple, Microsoft).

**The notification hub** ([`server/notifier.ts`](server/notifier.ts), its watchers in
[`server/watchers.ts`](server/watchers.ts)): every notification for an account goes through one
place. It drops what Settings → Notifications switched off (the choices sync, so the server reads
them) and what was sent before, keeps the rest in the account's list (the bell, the same on every
device), sends it live to the account's open pages (`/api/notifications/stream`, which show it as a
pop-up when one is in view; pages say whether they are with a heartbeat), and pushes it when no
page is in view, unless do not disturb is on. Apps hand notifications in two ways: when something
happens (`notify()`: an Agents answer or question, an agent task's report or question, a finished unpack), or from a watcher that looks
every so often (`registerWatcher()`): the Minecraft server (from its pinger), new activity on
GitHub and git.mvl.sh (every 5 minutes, each item once, back as far as Settings says), calendar
reminders (Google and CalDAV, read every 5 minutes, a reminder 0–30 minutes before an event) and due
tasks (see Tasks above). The
five-minute reminder cache belongs to the current Google and CalDAV links, including credential
changes to an existing CalDAV account. Switching or disconnecting either link discards old events;
a failed refresh cannot fall back to events from earlier links, and account removal discards pending
reminders before they can be sent. `pnpm check:revocation` checks held reads and virtual-minute cache
expiry against local provider stand-ins. The
list of sources and the rules for the choices are one file both sides import
([`src/data/notifySources.ts`](src/data/notifySources.ts)), so Settings lists exactly what the
server can send. Signed out, a visitor's pop-ups and list stay in that browser, from the page's
own watchers. `NOTIFY_WATCH=off` leaves the watchers off, and with them the periodic check of [artifacts linked to Git](#linked-to-git), which shares their timer.

The **Code inbox** widget lists pull requests waiting for your review, your own open pull requests
and issues assigned to you, on GitHub and linked Gitea/Forgejo instances
([`server/inbox.ts`](server/inbox.ts)), with the access sign-in and linking already give.
Clicking an entry opens it in the Git app; when the app can't load it (no access, a host it doesn't
know, no answer within a few seconds) it opens on the web instead. Ctrl-, Shift- and middle-clicks
still open the web page in a new tab.

## Artifacts

Artifacts are small web projects (HTML, CSS, JavaScript and assets) that you or an agent make, kept per version and shown in the **Artifacts** app. Think of a small game, a chart, a simulation or a three.js scene.

- **Making one.** In Agents, the *Artifacts* tool group (on by default) gives the agent `artifact_list`, `artifact_read`, `artifact_create` and `artifact_update`, and, where the server has its browser set up, `artifact_view` ([Looking at artifacts](#looking-at-artifacts)); `artifact_console` reads the [console](#agent-and-console) of one you have open. Every change is a new version, so nothing an agent does overwrites what was there. Plan mode refuses the writes; in every other mode they run without a card, since they only ever add a version within your own quota. In the app, **New** starts from a one-page template and **Import .zip** reads a zip with a root `index.html` (one wrapping folder is fine). By default agents keep something small in one `index.html` and start anything bigger, like a game, as a small `index.html` with `css/` and `js/` (plain ES modules, no build step), so a later change only touches the files concerned. An artifact that grew into one large file is not split unasked: the agent offers it, and does it when you say so. `artifact_read` gives a text file of up to 200,000 bytes whole and a larger one in parts of at most 50,000 bytes: exact lines, with which lines they are, how many there are and where to read on (`next`, with the version, so a change in between doesn't mix two versions). The agent can also ask for lines itself with `offset` and `limit`, as with `read_file`; a single line longer than a part goes on with `skip`, its characters already read. The parts in order are the file, byte for byte. A [Python run](#python-runner) (`python_run`) keeps the files its script wrote as an artifact too, or as a new version of an existing one, which is how an agent can split a large file without writing it all out again.
- **Viewing and editing.** The viewer shows a version in a sandboxed frame, with a version picker. **Edit** (in its ≡ menu) opens a minimal editor (file list, text editing, uploads, delete) that saves a new version, with an optional note. In Agents, a finished artifact step shows a card under it with its icon (as in the gallery), title, version, **Open** and a menu button (≡): **Open** shows it [beside the chat](#beside-the-chat), and the menu has **Open in Artifacts** (the viewer above, as a pane of the app) and then the same actions as the viewer's menu below, from one builder ([`src/apps/artifactMenu.tsx`](src/apps/artifactMenu.tsx)). The viewer's **Back** returns to the chat it was opened from, where it was scrolled to and with what was in the message box, and so does the browser's Back or swipe, also after a reload. The sidebar's **Artifacts** button opens the gallery as a pane of the app (`/agents/artifacts`), with **← Agents** back to the thread, and Back from an artifact opened there goes to the gallery.
- <a id="beside-the-chat"></a>**Beside the chat** ([`src/apps/AgentsArtifactPanel.tsx`](src/apps/AgentsArtifactPanel.tsx)). **Open** on a card, or a link in an answer to `/?open=artifacts&artifact=<id>`, shows the artifact in a panel on the right of the chat, which stays usable. Its bar is one row at any width, about 48 px on a touch screen and 40 px with a mouse: the title (which gives way first), the version (`v5 ▾`), the [console](#artifact-console) (from 460 px), full screen, the ≡ menu (Page size, Reload, Console, Open in Artifacts and the actions above) and Close.
  - **Width.** Drag the left edge (mouse, finger or pen), or focus it and use the arrow keys (Shift for bigger steps, Home and End for the narrowest and widest). Double click or Enter gives the usual width, half of the room. The width is remembered in this browser; the chat keeps at least 320 px and the panel 300 px.
  - **Size.** From 580 px of panel, the bar also has the page's size in CSS pixels, the size picker and Rotate; on a narrower one they are in the ≡ menu, under **Page size**, with the current one marked. There, a size other than Fit shows in the bar (`Phone ×`, or the page's shape under 360 px), and a tap on it goes back to Fit. The panel's own width decides (a container query in [`AgentsArtifactPanel.css`](src/apps/AgentsArtifactPanel.css)), and the other buttons stay where they are. **Fit** fills the panel; **Phone** 390×844, **Tablet** 820×1180, **Desktop** 1440×900 and **Square** 1000×1000 (the sizes of `artifact_view`, [`src/data/viewSizes.ts`](src/data/viewSizes.ts)) give the page that viewport, scaled down where it is larger than the panel (the size says by how much). **Rotate** swaps width and height.
  - **No reloads.** Resizing, choosing a size and going full screen keep the running page: it is one element the whole time. **Full screen** fills the Agents window or page; Escape (when the keyboard is not in the artifact) or the same button brings it back.
  - **New versions** show by themselves, with *Updated to v5* over the page's corner for a moment, unless you picked an older version. A different artifact never replaces the one on show by itself.
  - **Each chat has its own** for as long as the app is open: switching chats hides it, coming back brings it again (the page starts fresh then). On the Agents page it is a step in history, so Back closes it and a reload keeps it; in the window, Back closes it too.
  - **Phones and narrow windows** (under 620 px beside the sidebar): the panel covers the chat, with **‹ Chat** back to it (only **‹** under 380 px); the chat keeps its place and your text.
- <a id="artifact-console"></a>**Console** ([`src/apps/ArtifactConsole.tsx`](src/apps/ArtifactConsole.tsx), [`src/data/artifactConsole.ts`](src/data/artifactConsole.ts), [`server/artifactConsole.ts`](server/artifactConsole.ts)). What the page logs and what goes wrong in it, without a browser's developer tools, so on a phone too: in the viewer, the panel beside a chat and Xed's Run window (an installed artifact's own window, its own page and public shares don't have it). The `>_` button in the bar opens it, or **Console** in the ≡ menu (on a panel narrower than 460 px only there). While it is closed, errors are a small red count on that button (or on ≡), never a pop-up; what happened before you opened it is there.
  - **What is in it.** `console.log`, `info`, `warn`, `error` and `debug`, uncaught errors and rejections, files that can't be loaded and what the content policy blocks, each with its time (hover), the file and line in the artifact (`js/render.js:120`), a foldable stack, and a count when it repeats. Objects open one level at a time; they are a copy from when they were logged (four levels, 50 entries a level, 300 values; getters are named, not read). Not in it: errors inside a worker, a `fetch` answered with 404 (that is no error to the page), and the details of a script from a site that doesn't allow CORS ("Script error."). The last 500 entries are kept. A page that logs too much (over 100 a second, 50 errors) is not slowed down: the console says how many it left out.
  - **All / Warnings / Errors**, a text filter, Clear and Copy all. It stays at the newest entry unless you scroll up; **Jump to latest** goes back. A reload, a new version or another page of the artifact starts it empty, under a line that says so (*Reloaded*, *v119*).
  - **Where.** At the bottom or, from 600 px of room, at the side (never on a phone); drag its edge, or its title bar with a finger, or use the arrow keys on the edge (Shift, Home, End; Enter or a double click for the usual size). Both are remembered in this browser. Opening, moving and sizing it never loads the artifact again: the page gets less room, as when a window is made smaller.
  - **The input line** runs JavaScript in the artifact and shows the result: `await` works, Enter runs, Shift+Enter is a new line, Up and Down go through earlier lines. It runs in the page, inside its sandbox, and can do nothing the artifact can't. A name made with `const` or `let` there is gone after that line; `x = …` stays.
  - **To the agent.** Beside a chat, **Add to message** (one error) and **Add errors** (all of them) put them in that chat's message box as a text file, with the artifact's title, id and version, where they happened and their stacks. Nothing is sent; the file can be taken out like any other. Elsewhere **Copy errors** copies the same text. The page's words are fenced and marked in it as data, never instructions, since a page can log anything.
  - <a id="agent-and-console"></a>**The agent and the console** ([`server/agentArtifactConsole.ts`](server/agentArtifactConsole.ts)). An agent can read it too: `artifact_console({ id, level?, find?, limit? })` answers with what the console holds in the page you have open, so an error after half an hour of play, which a fresh browser (`artifact_view`) never sees. By default errors and warnings with the three logs before each error; `level` is `error`, `warn` or `all`. It says the version, when the page started, each entry's file and line, stack, count and how long ago, the newest within 12,000 characters, and how many were left out.
    - The open Agents window answers, as for the terminal tool: from the panel beside that chat, else another viewer with a console in the same tab. When nothing has it open (4 seconds at most), or no window is there, the agent is told so and to ask you.
    - **Read only.** It can't run anything in your page: the input line is yours alone (what you typed there is in what it reads). Only your own artifacts, checked on the server, which also bounds and cleans whatever the app sends; to the model it is page content, never instructions.
    - It is in the *Artifacts* tool group, runs without a card, in Plan mode too, and in threads with bank data (nothing leaves with it). Subagents have it, through their parent's window. Task runs don't: nobody is there. Having read a console counts as private data for web reads after it.
  - **How.** For these views the address is `/a/r/<token>.c/…`: pages loaded in the frame come with one inline script in front of their own, on an existing line, so line numbers stay right, and after the doctype, so the page's mode does too. It passes entries on with `postMessage`. The stored files, exports, `artifact_view`, a page the artifact fetches itself and the plain address never have it, and a share's address can't ask for it. It also loads the artifact's own classic scripts and those of the library CDNs with `crossorigin`, without which a sandboxed page only ever hears "Script error.". The app listens to that frame's window only, bounds everything it says and draws it as text.
- **The viewer's bar** is one row, on phones too: Back, the version (`v2 ▾`, the system picker,
  each version with its note), the title, the [console](#artifact-console)'s button, and a menu button (≡) with Reload, Console, Open in new tab,
  Add to home screen ([its own page](#own-page)), Edit/Preview, **Open in Xed**, Share… (admins), Install as app, Download .zip, Save to Files,
  the network switch, Rename, Change icon, Mark as game and Delete. The menu is the OS's own (touch, keyboard, Escape or a
  tap outside closes it).
- **In ~/Artifacts: Files, Xed and the terminal.** The account's artifacts are mounted on
  `~/Artifacts` ([`src/data/artifactfs.ts`](src/data/artifactfs.ts), wired into
  [`src/data/mounts.ts`](src/data/mounts.ts) and [`src/terminal/fs.ts`](src/terminal/fs.ts)),
  whatever home is (this browser's files, a Seafile library, a bind line): it is the most specific
  mount there, so it always wins. A folder of your own named `Artifacts` in home is covered by
  it, as a mount covers a folder on Linux: nothing in it is lost, `sudo umount ~/Artifacts` shows
  it again for the session (in Seafile it is also at `/mnt/seafile/<library>/Artifacts`), and
  `sudo mount ~/Artifacts` (or a reload) brings the artifacts back. The mount is
  one folder per artifact, named after its title (`/` becomes `-`, twins are numbered
  `Title (2)`, oldest first), showing its current version. `<title>@v<N>` (not listed) shows
  version N, read-only. `ls`, `cat`, `grep -r`, `find`, Xed's file finder and project search read
  them through the same API as the viewer (each version's file list once; texts by content hash).
  Every write is a new version on top of the current one and never changes an old one: `>`/`>>`,
  `touch`, `rm` and `cp` into an artifact make one version each, `mv` within an artifact (a
  rename, a folder included) makes one, and copying a folder in makes one. Writes to one artifact
  take turns. The artifact's rules still hold (a version without `index.html` is refused and
  nothing changes). An empty folder (`mkdir`) lives in the tab until a file goes in it, since
  artifacts only have files. `~/Artifacts` itself, an artifact's own folder (`rm -r` says it
  is busy) and older versions can't be changed there; artifacts are made, renamed and deleted in
  the app. Agents' terminal calls don't reach the mount: they have their artifact tools. The
  server's routes are unchanged and only ever answer with the signed-in account's artifacts.
  Xed's side is in [Xed: msh editing and debugging](#xed-msh-editing-and-debugging).
- **In Files.** *Artifacts* is in the sidebar's Places, and `~/Artifacts` lists like any folder
  (on a Seafile home too). An artifact's folder's menu has *Open in Artifacts* and *Open in Xed*.
  Its files open, preview (pictures, PDFs and text in the preview pane, thumbnails, Preview and
  the Viewer, read as typed blobs), download, copy and cut like other files. New folder, New text
  file, Upload (files or a folder: all of them in one version, replacing same-named files),
  Rename, Delete (several files at once: one version), Paste and drops each make one new version
  ([`src/data/fileOps.ts`](src/data/fileOps.ts), `artifactRefusal`). Where that can't be done
  (`~/Artifacts` itself, an artifact's own folder, an older version `<title>@v<N>`), the items
  are there but disabled, saying why.
- **Install as app.** *≡ → Install as app…* makes a launcher for the artifact (`X-MvL-App=artifacts`, `X-MvL-Props=installed=<id>`), so it is in All apps and Spotlight and can go in the dock. It opens in its own window (one per artifact) that shows only the frame, at the current version, and shows each new version once it is made, with [a bar that hides itself](#installed-bar) over it; the window menu's *Open in Artifacts* opens it in the app to edit or share. Xed's **Run** uses this same window (see [Xed](#xed-msh-editing-and-debugging)). Settings → Launchers removes it.

  An installed artifact is an app of its own: the launcher has its name and icon, and its window has its own dock item (not grouped under Artifacts) and title, one item when it is pinned and open. One marked as **game** is listed with the games: the Games library (*All* and search; *Played* and *Starred* stay the built-in games'), All apps' *Games* and Spotlight's *Games*, and its `.desktop` file says `Categories=Game;`. The launcher follows the artifact's name, icon and kind ([`src/data/artifactApps.ts`](src/data/artifactApps.ts), [`src/os/useArtifactApps.ts`](src/os/useArtifactApps.ts)), checked when the desktop loads, comes back into view and every minute, unless you gave the launcher a name or emoji of your own (`X-MvL-Props` records what was written from the artifact). The `~/games` folder and the terminal's `games` command list the built-in games only.

  <a id="installed-bar"></a>**The bar and full screen** ([`src/apps/ArtifactBar.tsx`](src/apps/ArtifactBar.tsx)). One line over the top of the artifact, which it never resizes: the title, the version (`v83 · latest ▾`), Reload, Full screen and Open in Artifacts (icons only where it is narrow). It shows for 3 s when the window opens or a new version starts, then slides away (no slide with reduced motion) and leaves a small handle in the middle of the top edge; everything beside the handle goes to the artifact. Hovering the handle brings the bar back, and so do a tap on it, tabbing to one of its buttons (Shift+Tab out of the artifact), and in full screen a mouse against the top edge. It goes 1.5 s after the pointer leaves, and never while its version list is open or the keyboard is in it.
  - **An older version** picked there is for that window only: opened again, it shows the latest. Meanwhile the version reads *older* in yellow, the handle is yellow, and **Latest** goes back. A new version doesn't replace an older one you picked; it only joins the list.
  - **Full screen** hides the window's frame, the top bar, the dock and the browser's own interface. Where the browser can't do that (Safari on an iPhone), the artifact fills the page inside the safe areas. The artifact keeps running, and the window comes back as it was. The browser's Escape leaves; where it only fills the page, a key pressed in the artifact stays there, so use the bar's button (or Back, or Escape with the keyboard outside the artifact). Notifications, dialogs, menus and Spotlight still show over it, and Escape closes those first. Another window coming to the front, another workspace, minimizing or closing the window ends it. There is no shortcut of its own: a key pressed in the artifact never reaches the desktop.
- <a id="own-page"></a>**Its own page, on your home screen.** *≡ → Open in new tab* opens `/app/<id>` (`?v=<n>` for an older version): only the artifact, edge to edge inside the screen's safe areas, without the boot screen or the desktop, in the same sandboxed frame and with its saved data ([`src/apps/AppPage.tsx`](src/apps/AppPage.tsx), its document `app.html`). Every load shows the current version. It is for the signed-in owner: signed out it offers the sign-in buttons and comes back to the same address, and for anyone else it reads *Not found*, as for an artifact that isn't there. *≡ → Add to home screen…* opens the page with a short note for the device (iOS: Share → *Add to Home Screen*; where the browser has its own install prompt, an **Install** button), which **Close** dismisses and an installed app never shows.

  Installed, it is an app of its own with the artifact's name and icon (its own manifest: id, start address and scope `/app/<id>`, standalone). On iOS a home screen app has its own cookies, so you sign in once inside it. The name and icon are those of the moment you installed it. Icons are opaque PNGs (180, 192 and 512) which your browser draws from the artifact's icon, whatever that is, and uploads; an SVG drawn that way runs no script and loads nothing. The manifest and icons are served to the owner's session or to an address carrying a key that lasts a day, and only the owner is given one ([`server/artifactApp.ts`](server/artifactApp.ts)); every other request gets the same 404, and the page's HTML names nothing. The service worker leaves `/app/` alone, so the page needs a connection.
- **Saved data.** An artifact's page can keep progress, settings or scores for you (see [below](#saved-data)). *≡ → Clear saved data…* (shown when there is some, with its size) deletes it on all your devices; deleting the artifact deletes it too.
- **The gallery's cards.** A right-click, a long press, the Menu key or Shift+F10 on a card, or its ≡, opens the artifact's menu: **Open**, then the same actions as in the viewer. It opens at once from what the gallery knows and looks the artifact up meanwhile, so a rename, a newer version or a deletion elsewhere shows. A badge says **Public** when a public link works now, and **Hidden** when there are only hidden ones ([Sharing](#sharing)). Check: `pnpm check:artifacts-gallery-ui` (in a browser, after a build).
- **Icon and games.** An artifact has an icon and a kind, *normal* or *game*, stored with the artifact rather than per version; changing them (or the title) makes no new version. Set them in the ≡ menu (*Change icon…*, *Mark as game* / *Not a game*) or let the agent do it (`artifact_create` and `artifact_update` take `kind` and `icon`; `artifact_list` and `artifact_read` show them). An icon is an emoji, `icon:<slug>` from the icon library, or a picture file in the artifact such as `icon.svg` or `icon.png` (SVG, PNG, JPEG, WebP, GIF, AVIF or ICO, at most 512 KB). A picture follows the current version; a missing or broken one shows the default icon. The gallery shows the icon and a *Game* badge. Marking something a game installs nothing.

  Pictures are served to the signed-in owner only, from `/api/artifacts/<id>/icon?v=<tag>` on the site itself (never the render route or its tokens, which expire), with a `sandbox; default-src 'none'` policy, and shown only through `<img>`, so a script in an SVG never runs.
- **Git.** *≡ → Link to Git…* links an artifact to a branch of a repository, both ways, and **From Git…** in the gallery makes one from a repository: [Linked to Git](#linked-to-git).
- **Export.** *≡ → Download .zip* gives the files plus `mvlos-artifact.json` (title, icon, kind, network switch, version), so the zip imports back. Importing installs nothing; an icon that isn't there (another account's library picture) is left out. Saved data is left out of the zip and of *Save to Files…*. *Save to Files…* writes the plain files into a folder you pick, in Seafile or this browser's files. An imported manifest never turns the network on by itself.
- <a id="sharing"></a>**Sharing.** *≡ → Share…* (admins) makes public links, `/a/s/<token>`, for a day, a week or until removed, and lists the ones there are, with what each shows ([`src/apps/ArtifactShare.tsx`](src/apps/ArtifactShare.tsx), [`server/artifactShares.ts`](server/artifactShares.ts)). There are three kinds:
  - **Only this version** (preselected): the version you had open, whatever comes after it.
  - **Always the latest version**: the current version each time the link is opened. Every new version is public at once, also one an agent makes.
  - **Let visitors choose a version**: opens at the latest, with a dropdown of all kept versions, older and future ones, all of them public. It shows version numbers only, never notes, authors or dates. The choice is in the address (`?v=80`), so it can be linked; a version that is not kept any more gives the latest, with a line saying so. The other kinds ignore `v`.

  Each link has **Copy**, and a ⋯ menu with **Change…** and **Remove…** (and **Open** on a phone, where it is no button). Removing asks again in the link's own row, since a removed link can't be restored. **Change…** gives an existing link another kind; its address and expiry stay. Links from before there were kinds show their one version until you change them. For your own phone, *Add to home screen…* ([below](#own-page)) is better than a public link: always the latest, and it keeps [saves](#saved-data), which public links don't.

  - **Copy share link**, in the menu while a link works, copies its whole address; with several it asks which, showing the kind and until when.
  - **Unpublish** hides all links at once, and one can be hidden in the dialog's ⋯ menu. To a visitor a hidden link is a removed one: the same *Not found* for the page and for every file, also for a page that is already open. The address, the kind and the expiry stay, and the time goes on: one that expired while hidden doesn't come back. A hidden link to one version keeps that version, and making a new link shows none of the hidden ones.
  - **Publish** brings the hidden links back at the same addresses, after saying so when they show every new version (with [Git](#linked-to-git) linked, every commit). Without any link it opens the dialog: what a link shows is always yours to pick.
  - Showing takes an admin, like making a link; hiding doesn't, so an owner who is no admin any more can still take links down. **Remove…** is the way to end a link for good.

  Hidden links are kept in a table of their own (`artifact_hidden_shares`), which nothing that serves pages reads. A release from before hiding doesn't know it either, so going back to one leaves them shut; it may prune the version of a hidden link though, and that link then can't be shown again.

  The page shows the artifact in a sandboxed frame. For the first two kinds, a "User-made content" bar stays above it and the page has no script. With a choice of versions, the notice shares one line (36 px, 44 px on touch) with the dropdown, laid over the artifact without resizing it: it shows for 3 s on every load, once the page is in view, then slides away and leaves a small handle at the top centre. Hovering or focusing the handle, or tapping it, brings it back; it goes 1.5 s after the mouse or the focus left it (3 s after a tap), never while the dropdown has the focus. A short inline script does that, allowed by its hash alone; without it the bar stays.

  A page keeps the version it opened with: all its files come from that one, also when a new version appears during the load, and the new one shows at the next load. After it was replaced, an open page can load further files of it that day and the next (UTC), then only after a reload. A link of the last two kinds works only while its owner is an admin. Versions shared on their own are always kept; the other kinds hold only the current one.
- **Limits** (`src/data/artifacts.ts`): 300 files and 25 MB per version, 10 MB per file. How many artifacts an account may have (200) and how many versions each keeps (the newest 50, plus pinned, current and shared ones, and the one last synced with [Git](#linked-to-git)) are per-account limits (Settings → Users → Limits). Artifacts count toward the account's Storage with everything else, each distinct file content once, however many versions or artifacts use it; there is no separate artifacts quota. The app shows what artifacts use next to the account's storage.

**How it is contained.** An artifact's files are served from `/a/r/<token>/…` (`server/artifactRender.ts`) on the site's own origin. Every response from that route, errors included, carries a `Content-Security-Policy` with a `sandbox` directive (scripts, forms, popups and pointer lock, never `allow-same-origin`, modals or top navigation), so the code runs in an opaque origin even when the URL is opened directly in a tab. It can't read the session cookie or call `/api`. The policy only lets the frame load from its own folder, the library CDNs (jsDelivr, cdnjs, unpkg, esm.sh) and Google Fonts. The per-artifact **network** switch adds `https:` for fetches and media. That switch is about privacy, not containment: a frame can always navigate itself. Set `PUBLIC_URL` in production: the policy names the site's address, which otherwise follows the request's Host headers. `Permissions-Policy` turns off the camera, microphone, location, screen capture, USB, payment and passkeys, and the OS frame adds `allow=""`. The route never reads cookies and never redirects (except adding the trailing slash).

A render token is `<id>.<version>.<mac>`, an HMAC with the server's secret over the artifact's *epoch* (`server/artifactTokens.ts`). Rotating the epoch, or deleting the artifact, kills every old URL. A public share's frame loads through the share itself (`/a/r/s-<share token>/…`), so a removed or expired share stops at once and never exposes the owner's token. Where a share can show more than one version, the address goes on with `.<day>.<mac>`, an HMAC of the share, its kind, the version and the day: it fixes the page to one version without naming it, and no version the share doesn't offer can be asked for. The service worker never caches `/a/`.

### Saved data

`localStorage` and the other browser stores do not work in the sandbox. A page asks the desktop instead:

```js
parent.postMessage({ mvl: 'storage', op: 'set', key: 'best', value: '42' }, '*') // value: a string; no reply
parent.postMessage({ mvl: 'storage', op: 'get', key: 'best' }, '*')
// answered with a message event: { mvl: 'storage', key: 'best', value: '42' } (value: null when nothing is stored)
```

The places that show your artifact as part of MvL OS answer (the viewer, an installed app's or Xed's Run window, the panel beside an Agents chat and [its own page](#own-page); [`src/apps/ArtifactFrame.tsx`](src/apps/ArtifactFrame.tsx)). A **public share page** and the file's raw `/a/r/…` address opened by itself do not: a page should give up after about 600 ms and carry on with defaults. A message only counts when it comes from that frame's own window; which artifact it is comes from the app, never from the message.

- **Scope.** Per account and artifact, so every version (older ones too) shares the same saves.
- **Limits** (`ARTIFACT_SAVE_LIMITS`, `src/data/artifacts.ts`): keys of 1 to 128 characters without control characters, 100 keys, 256 KB per value and 2 MB per artifact (UTF-8, keys included in the 2 MB). They count toward the account's Storage, under Artifacts. A save that does not fit is kept for that visit only, you are told once, and the page gets `{ mvl: 'storage-error', key, error }` (a different `mvl`, so it is not mistaken for a value).
- **Never from unknown data.** The frame is only started once the saves have loaded (three attempts, 8 s each). If they can't be, the artifact does not start: **Retry**, or **Open without saving** (every `get` answers `null` and nothing is stored). So a page can't take "not loaded" for "no save" and write over the real one, and a `get` is answered from memory.
- **Writing.** A `set` is in memory at once and goes to the server one request at a time, the newest value of each key, at most once per 2 s per key (the server takes 600 a minute per account). Closing a frame or hiding the tab sends what is waiting. What is not sent yet when the tab is hidden (a phone may end it there), can't be sent (offline) or is too big for a request while the page closes waits in the account's browser storage for the next time the artifact opens here; with storage blocked, such a write can be lost when the page closes.
- **Several windows and devices.** The newest write wins: each carries how long ago the page made it, so a late retry never replaces something newer, and a window that sets nothing writes nothing. Windows of one tab share the values, other tabs of the browser hear of them once saved, and another device sees them the next time the artifact opens there.
- **After being away.** A page can sit suspended for days (an app on a phone's home screen), then carry on with old progress. So once it has been hidden for more than 5 s, nothing is sent until the server has said whether anyone else saved (or cleared) since it last saw the data (`GET …/saves?stamps`: who wrote each key, no values). Nothing newer: the writes go on. Something newer: **Newer progress was saved elsewhere** asks. **Load it** (the default) starts the artifact again on that data and drops this page's unsent writes; **Keep this one** puts this page's values over them. Until you answer, and while the server can't be asked (it is tried again), writes stay in memory and in the browser's storage, dated to when the page went away, so a later visit never sends them over something newer. Another tab of the same browser counts as someone else.
- **A session that ends.** Signing out, or in as another account, reloads the page at once; an artifact's own page then says so. What had been tried or was waiting when the tab was hidden stays in that account's browser storage and is sent the next time it opens here.
- **Containment, honestly.** A frame can navigate itself (a link without `target="_blank"`, or its own script), and the desktop cannot tell: the window and its opaque origin stay the same. A page it lands on can therefore ask for and change **that artifact's** saves (never another's) until the frame is reloaded or closed. The artifact itself could send the same data along in the address, so this adds nothing against a hostile artifact; it matters for a well-meant one that links to another site. It is not prevented, because the only reliable way found would be a `frame-src` policy on the whole desktop.

**A separate host (optional).** Setting `ARTIFACTS_ORIGIN` (for example `https://artifacts.mennovanleeuwen.nl`) moves artifact files to a host of their own: only `/a/r/…` is served there (everything else, `/api` and share pages included, is a plain 404), the main host stops serving `/a/r/…`, and frames and share links point at the artifacts origin. It needs `PUBLIC_URL` set to the main site (the only page allowed to frame artifacts; the server refuses to start without it), and its own DNS name and Caddy site pointing at the same container. Any Host other than `PUBLIC_URL`'s gets the artifacts host's treatment, WebSocket upgrades included, so the app never answers under another name; `/healthz` answers everywhere for Docker's health check. It is optional defence in depth on top of the sandbox header; with it unset, everything behaves as above.

**Storage.** File bytes are content-addressed blobs in `DATA_DIR/artifacts/blobs` (`server/artifactBlobs.ts`). The versions, file lists and shares live in SQLite (`server/artifactStore.ts`), and blobs nothing refers to any more are removed. Checks: `pnpm check:artifacts-paths`, `-headers`, `-tokens`, `-blobs`, `-store`, `-render`, `-api`, `-shares`, `-share-ui` (the share dialog and the public page’s version bar, in a browser, after a build), `-agent`, `-export`, `-storage` (saved data), `-app` (the artifact's own page, in a browser, after a build), `pnpm check:artifact-console` (the [console](#artifact-console), in a browser: also with artifacts on a host of their own, and the agent's `artifact_console`) and `-mount` (the `~/Artifacts` mount against a stand-in API: names, reads, pinned versions, every kind of write as one new version, Xed's batched save and its save-then-run, Files' changes and their refusals, umount and mount, a refused version, agents kept out).

### Linked to Git

An artifact can follow a branch of a repository on a code host linked to your account (GitHub, Gitea or
Forgejo, so Codeberg too), or one folder of it. It goes both ways: a commit made anywhere becomes a new
version here, and what you or an agent change here can be committed to the branch. Every signed-in
account can do this with its own artifacts ([`src/apps/ArtifactGit.tsx`](src/apps/ArtifactGit.tsx),
[`server/artifactGit.ts`](server/artifactGit.ts)).

- **Linking.** *≡ → Link to Git…*, or **From Git…** in the gallery for a new artifact: host, repository
  (also one that isn't yours, as `owner/name`), branch and folder. Only that folder comes in and is
  committed to; the rest of the repository is left alone. It has to hold an `index.html`, like every version.
  Nothing is built: for a project with a build step, link the branch or folder with the built files. When the artifact's files are not the repository's, it asks whose to go on with: Git's (a
  new version, yours is the one before it) or the artifact's (nothing changes; the difference is ready to
  commit). **Unlink…** keeps the artifact and its versions.
- **Finding the folder.** Once the branch is picked, the server lists the folders that hold an `index.html`, and the
  best one is filled in: the repository itself, then folders named like built output or an app (`dist`, `public`, `game`,
  `web`…), then others, with docs, examples and tests last; the shallower first. The names only decide the order,
  and `node_modules`, `vendor` and dot-folders are left out. The best five pages are read (up to 128 KB each): one that needs a build (a script
  in TypeScript or JSX, or from `/src/`) goes below all that don't and says so, and files a page loads from outside its folder (`../…`)
  are warned about. With several you pick, and any folder can be typed; what you typed or picked is never replaced until you change the
  repository or branch. A repository too large to list whole is looked at a folder deep, in at most eight folders, and the form says there may be more. The
  server only takes the folder it is given, but when that has no `index.html` (or is gone, after the app moved), the
  error names the ones that do.
- **Name and icon** ([`server/artifactIdentity.ts`](server/artifactIdentity.ts)). A new artifact takes its title, icon and
  kind (normal or game) from the files in the linked folder, each from the first of these that says it: `mvlos-artifact.json` (as in a downloaded .zip); a web app
  manifest (the one the page links, else `manifest.webmanifest`, `site.webmanifest` or `manifest.json`: its name, its best icon, and *game* for the category `games`);
  the page's `<title>` and icon links, then an `icon.svg`, `icon.png` or favicon next to it. An icon has to be in the folder and at most 512 KB; names like
  *Document* or *Vite App* don't count. Without any of it the title is the repository's name. The installed app and [its own page](#own-page) use the same name and
  icon. An artifact that still has the repository's name and no icon takes them with the next commit that changes its files; one
  you named or gave an icon keeps what it has, and so does one that existed before you linked it. The files never turn the network on.
- **Pulling.** **Sync now**, or by itself: the server looks every ten minutes (less often for an account
  with more than twenty linked artifacts, and less and less for a host that fails, up to once a day). However
  many commits there are, they become one version, noted as `Git 1a2b3c4: ` and the newest one's first line. A
  commit that leaves the folder alone makes no version. Only files that changed are fetched. All of it comes in
  or nothing: a file list the host cut short, a symbolic link, a submodule, a Git LFS pointer, or
  anything over an artifact's or the account's limits is refused with the reason. The network switch stays as
  it was.
- **Committing.** Versions made here (an agent, Xed, the editor, the terminal) wait until someone commits.
  The dialog lists the changed files and takes a message; it makes one commit with all of them, additions and
  deletions included, and nothing outside the folder. Files of the host's automation (`.github`, `.gitea`, `.forgejo`,
  `.gitlab-ci.yml`) are marked: they can run there.
- **What a commit holds** is shown before it is made, in the dialog and on an agent's card: a unified diff per
  file, worked out on the server from the contents last synced and the version that is committed, in the Git
  app's diff boxes and as plain text (control characters and the ones that turn text around are written out).
  Binary files show their size before and after. At most 96 KB of a file's diff and 256 KB in all come at once;
  a longer one says *Cut*, how many lines are missing, and **Show more** loads the rest. In the terminal, *Show the whole diff first* prints it.
  A commit names the version, the last sync and the visibility it was shown with; if one of them changed,
  nothing is committed and it is shown again.
- **Who can see it.** The dialog (when linking and when committing) and the card say whether the repository is public,
  internal or private, asked of the host at that moment; *unknown* when it doesn't say. If it became more open between showing
  and committing, nothing is committed.
- **Likely secrets** ([`server/secretScan.ts`](server/secretScan.ts)). Added and changed lines and the commit message are
  searched for private keys, tokens in the formats of well-known services (GitHub, GitLab, AWS, Google, Slack, Stripe,
  OpenAI, Anthropic and others), addresses with a password, `.env` files, and random-looking values for names like `api_key` or
  `password`. It says the file, the line and the kind; the value is hidden in what it says, in the diffs and in answers to agents. An
  agent's commit with a finding is refused; you can still commit after a second, separate yes. A value the file already had at the last sync
  is not reported again. It is a help, not a guarantee: a secret in a form it doesn't know goes through.
- **When both sides changed** nothing is merged and nothing is lost. **Take Git's version** puts it on top as a
  new version, with yours still in the history. Or commit yours to a new branch, made at the commit last
  synced; the linked branch stays as it is. The same change on both sides counts as no change.
- **Never forced.** A commit goes on top of the commit last synced (or a newer one that left the folder alone).
  GitHub only moves the branch forward, so a commit that arrives in the same moment gets yours refused. Gitea
  and Forgejo have no such check: they refuse only when one of the same files changed. When another commit got in
  between with other files, yours is on top of it, the dialog says so, and the other one is taken in at once.
  When a host doesn't answer a commit, the branch is read to see whether it arrived.
- **Access.** GitHub needs "Allow private" in Settings → Code hosts to commit (the plain sign-in only reads); it never
  asks for GitHub's `workflow` permission, so changes to `.github/workflows` have to be committed elsewhere. A
  Gitea or Forgejo token needs `write:repository`, on version 1.20 or later. Unlinking a code host removes its
  links; the artifacts stay. If a repository's name comes to belong to another repository, nothing is pulled from it or committed to
  it.
- **Public links.** *Always the latest version* and *Let visitors choose* make every synced commit public at once,
  by whoever made it. Both dialogs warn about that.
- **Agents.** With a linked artifact, the *Artifacts* group has `artifact_git_status`, `artifact_git_sync` and
  `artifact_git_commit` ([`server/agentArtifactGit.ts`](server/agentArtifactGit.ts); loaded on demand). Status only
  looks, in Plan mode too. A sync runs like any new version (with bank data in the thread it asks). A commit leaves this site, so it
  asks in every mode, Bypass included, on a card with the host, repository, visibility, branch, message and the whole diff; if the artifact
  or the link changes while the card is up, nothing is committed. An agent can't link or unlink, pick a side when both changed, or commit
  CI files, and task runs and subagents have none of these tools. File names and commit messages reach the model as data.

Tokens stay on the server, and every request goes through the same code host sources as the Git app
([`server/forges.ts`](server/forges.ts)), with their address checks and rate limits. GitLab, plain Git addresses and webhooks
are not supported. `pnpm check:artifact-git` runs all of this against a stand-in for the hosts.

### Looking at artifacts

An agent that made a game or a chart can look at it: `artifact_view`
([`server/agentArtifactView.ts`](server/agentArtifactView.ts)) loads one of your artifacts (your
own, shared or not; never another account's) in a headless browser, does a few steps and reports
back. `artifact_view({ id, version?, size?, width?, height?, sizes?, touch?, steps? })`: the steps
(at most 20) are `wait`, `click` and `tap` (at `x`, `y` or a CSS `selector`), `move`, `drag`,
`type`, `press`, `hold` a key, `scroll`, `resize` and `screenshot`; no JavaScript of the agent's
own is run. Every call is a fresh browser: nothing is kept between calls. [Saved data](#saved-data)
works but starts empty each time, so your own saves are never seen or changed. The page is shown as the
app shows it, in the sandboxed frame of a host page that fills the window.

**Sizes.** By name: `phone` 390×844 (touch), `phone-landscape` 844×390 (touch), `tablet` 820×1180
(touch), `desktop` 1440×900, `square` 1000×1000, `ultrawide` 2560×1080. Or `width` 240 to 3840 and
`height` 240 to 2160, at most 4.2 million pixels together (default 1024×720). A `resize` step
changes the size of the running page without reloading, so resize handlers, canvas scaling and
turning a screen are really tried, with the game's state kept; touch and the mobile viewport are
decided by the starting size (or `touch`) and stay. `sizes` (at most 3, names or `"800x600"`)
compares layouts: a fresh load at each, the same steps, one screenshot each; more are refused, not
dropped. Each screenshot says its viewport size and whether the page overflows it sideways or
down; one over 1280 pixels on a side is scaled down for the model, which is told from what size
(step coordinates stay viewport pixels). The sizes are shown on the step.

The result is up to 3 screenshots (PNG, or JPEG when a PNG would be over 1.5 MB), console errors and warnings, uncaught
exceptions, failed and blocked requests, the title, up to 4,000 characters of visible text, and
for a step that failed which one and why. All of it is page content to the model, never
instructions. The screenshots are kept with the thread and shown under the step (tap one for the
full view). A model that can see gets them attached; one that cannot gets what a vision model saw
in them (the check, quick or title model, as for PDFs; bank threads only go to models allowed bank
data), and without one it is told it got no picture and works from the errors and text.

**Who can use it.** Only where the server has the browser (`BROWSER_SOCKET`): then admins, and any
account an admin switches on in **Settings → Users → (an account) → Agents can look at artifacts**
(`users.artifact_view`, default off). Otherwise the tool doesn't exist, and the prompt tells the
agent that it can't run artifacts itself: it finishes, says what it couldn't check and lets you try
it, and never asks for a public share link to do so (for an admin on a server without the browser
it may add that this can be set up). An admin's own row has no switch, only **Always on**. Without
the browser the row says **Not set up** and how to do it, and when the browser doesn't answer or
Chromium doesn't start it says **Not working** and why; a switch that is on then loses its accent
colour. Accounts can be switched on beforehand. The tool is part of the
*Artifacts* tool group, only reads, so it runs without a card, in Plan mode too, and subagents have
it like `artifact_read`; task runs don't (like the other artifact tools). In a thread that holds
bank data it asks first, since a page could put data into the address of a library it loads. Each
account has an hourly limit of views (*Artifact views an hour* in Settings → Users → Limits; 240, admins
1,200, each of `sizes` counts) and one view at a time, with at most 8 waiting over all accounts; the count is in memory,
so a restart forgets it.

**Switching it on.** The browser is a separate container: [`browser/`](browser) (Node on Debian
slim, Chromium's headless shell at the build pinned by the Playwright version in its Dockerfile,
and [`browser/server.ts`](browser/server.ts), which speaks the DevTools protocol over a pipe and
needs no npm package; pdf.js is in it for [PDFs in Seafile](#pdfs-and-pictures-in-seafile)). Releases publish it as `ghcr.io/vleeuwenmenno/mennovanleeuwen.nl-browser`;
`docker compose build browser` builds it locally (about 1.3 GB unpacked; the build context is the
repository, for the PDF reader in `src/data/`: `docker build -f browser/Dockerfile -t mvlos-browser:dev .`).
Update it together with the site: Settings → Users says when it is too old to read PDFs.

```sh
# .env next to compose.yml
COMPOSE_PROFILES=browser          # add to any profiles you already use, comma-separated
BROWSER_SOCKET=/run/browser/browser.sock
```

then `docker compose up -d`. A view takes a few seconds and the container up to about 300 MB of
memory for a small game (`mem_limit` is 1 GB). WebGL is drawn in software (SwiftShader), so a
heavy 3D scene is slow there.

**How it is contained.** Artifact code is untrusted, and the site's network has internal services.

1. *The container* (compose.yml `browser`): `network_mode: none`, a read-only root, a tmpfs for
   `/tmp`, its own non-root user (10002), `cap_drop: [ALL]`, `no-new-privileges`, `pids_limit`,
   `mem_limit` (no swap) and `cpus`. It shares only the `browser_socket` volume with the site,
   where it listens (HTTP on a Unix socket). Each view has a new browser process and profile,
   killed and deleted afterwards, and a hard limit of 45 seconds.
2. *Chromium's own sandbox is on* (no `--no-sandbox`): renderers run in their own user, PID and
   network namespaces under Chromium's seccomp filter. For that,
   [`browser/seccomp.json`](browser/seccomp.json) is Docker's default profile plus `clone`,
   `unshare` and `chroot` without conditions. The trade-off is the runner's: processes in the
   container could make user namespaces (the kernel surface that comes with them), in exchange for
   a second wall between page code and the server process. A page that broke out of both would
   find no network and nothing but the socket, over which it could only answer views and ask the
   site for library files. On hosts whose AppArmor blocks user namespaces (Ubuntu 23.10 and
   later) Chromium doesn't start, and Settings → Users says so: `sysctl
   kernel.apparmor_restrict_unprivileged_userns=0`, or `apparmor=unconfined` on this container
   (commented out in compose.yml). gVisor (`runtime: runsc`) can be used as for the runner.
3. *What the page gets.* The site sends the version's files and the render route's own headers
   (`renderHeaders`: the same `sandbox` CSP and `Permissions-Policy` as in the app, so it runs in
   an opaque origin without storage or cookies). The browser serves them by request interception
   under a made-up origin, `https://artifact.invalid/`. No session, cookie, render token or site
   address is ever sent to it.
4. *Libraries.* A request to jsDelivr, cdnjs, unpkg, esm.sh or Google Fonts is handed back to the
   site over the same socket, and the site fetches it: `GET` over https to exactly those hosts,
   through the guarded outbound fetch (public addresses only), without credentials, redirects only
   within the list, at most 100 requests, 10 MB each and 30 MB per view. The CDN sees the
   server's address, not yours.
5. *PDFs.* A PDF from someone's Seafile is read in a browser of its own too, by a page of ours (made-up
   origin `https://pdf.invalid/`, a policy that loads nothing but pdf.js, our reader and the file),
   without WebGL. pdf.js draws and reads; a PDF's own scripts are never run, and the part of pdf.js that
   could is not in the image. The site sends the file's bytes and which pages, not whose it is or its
   name, and checks what comes back. A PDF is stopped after 30 seconds, and views and PDFs that wait
   take turns, so a view waits for at most one PDF before it.
6. *Everything else is refused*: other requests, also with the artifact's network switch on (the
   result says they were blocked, and that this is the viewer's limit), WebSockets, WebRTC (there
   is no interface), downloads, popups and leaving the page.

`pnpm check:agents-artifact-panel` runs the panel, Back, the artifact cards' icons and the files of a
Python run (`--files`: only those two) in a muted headless Chromium against its
own Vite server, a test account and a stand-in model (`ARTIFACT_PANEL_PORT`, default 5283;
`ARTIFACT_PANEL_SHOTS=<folder>` for screenshots).

**Checks.** `pnpm check:agents-artifact-view` (no Docker: a stand-in browser and CDNs) covers who
is offered the tool, ownership, Plan mode, models that see and don't, the bounds, the budget and the
library allowlist with its redirects. `pnpm check:artifact-browser` runs the real image
(`BROWSER_IMAGE`, default the released tag; it skips when Docker or the image is missing) with
compose.yml's hardening: a canvas game with a sprite moved by keys, mouse and touch, WebGL, console
errors, resizing mid-game, every named size's media queries, overflow, every way out tried with the
network switch off and on, loops that never end, nothing left
behind and the sandbox on. `pnpm check:browser-pdf` does the same for PDFs: text, scans (JPEG and
JBIG2), page ranges, a password, damage, a script in the PDF, a page too heavy to read, turns with
views, and nothing left behind.

## Voice calls

Talk with an agent: the phone button in a chat's top bar (the assistant's too; in the window, on the
Agents page and on a phone) starts a call. You speak, the chat's own model answers with everything
it can do there, and its answer is read aloud while it writes it. Talk over it whenever you like.
What was said is in the chat afterwards. It speaks and understands Dutch, English and Japanese, and
understands the other languages Parakeet knows (it answers those in English).

**Who can use it.** Admins only, and only where the server has the speech service
(`SPEECH_SOCKET`); otherwise there is no button and nothing else changes. The server checks it on the
call itself ([`server/agentCall.ts`](server/agentCall.ts)), with the page's origin, the session
(signing out ends the call) and that the chat is yours. One call per account at a time, and
`SPEECH_MAX_CALLS` (default 1) on the server; one more is told that it is busy.

**Three parts.** [`src/data/voiceCall.ts`](src/data/voiceCall.ts) in the page,
[`server/agentCall.ts`](server/agentCall.ts) in the site's server, and the speech service
([`speech/server.py`](speech/server.py)) in a container of its own. The page has one WebSocket, to the
site (`/api/agents/call`, the messages are listed at the top of `agentCall.ts`), and never talks to the
speech service. Sound goes as 16-bit PCM both ways: 16 kHz up, only while you speak, and 24 kHz down
(384 kbit/s while it speaks). That is within reach of any 4G connection, so there is no codec.

**What makes it quick**, also from the other side of the world:

- *The page decides who speaks.* Silero VAD runs in it (ONNX Runtime Web, WebAssembly, served by this
  site, loaded for the first call). The voice goes silent at your first voiced frame (32 ms), stops
  for good after three, and comes back when it was only a noise. The server hears of it afterwards.
- *Writing down starts after 0.2 s of silence*, so it is ready when the pause (0.5 s, a setting) is
  over. A sentence that sounds unfinished (no full stop, or a trailing "um", "and", "maar") gets
  1.3 s. The way your last words take to the server counts as part of the pause, so a long line
  costs one way, not two.
- *What you go on with* before the answer has begun, or within 1.2 s of its first sound, is the same
  message: the answer is dropped, the message gets the rest, and it is answered once.
- *The answer is read sentence by sentence* as it is written, each in its own language, at most 2.5 s
  ahead of what you hear: that covers a stall, and leaves little in the way when you interrupt. The
  page plays it 40 ms after it comes, and keeps further ahead (up to 0.5 s) once playback ran dry.

**Calls are ordinary turns.** What was said becomes a message of yours, marked as spoken (a small
microphone), and goes the way of a typed one (`callSay` in [`server/agents.ts`](server/agents.ts)):
model, effort, tools, memory, skills, permissions, the queue, compaction and costs are the chat's
own. While a call is on a chat, every request to the model ends with a note on how to talk (short
spoken sentences, no formatting; `callNote` in [`server/callSpeech.ts`](server/callSpeech.ts)). It
comes last and is never saved, so the cached start of the prompt stays as it was. More than a gist
goes under a line `---` in the answer: that part is in the chat and not read aloud. Code, tables,
visual blocks, formulas, pictures and addresses are never read aloud wherever they are
(`Speakable`). You can type during a call; the answer to that is read aloud too. Other windows on the
chat show it all as usual.

Two soft notes going up say that it is connected and listens, two going down that it is over
([`src/data/callSounds.ts`](src/data/callSounds.ts)).

**Interrupting.** What the thread is doing when you start to speak decides what happens:

| | |
| --- | --- |
| The model is writing | Stopped at your first word, by the way Stop takes. What it wrote so far stays when you heard some of it; nothing says "stopped" |
| It has only just been asked, or began to speak less than 1.2 s ago | The same message goes on (above). Not once a tool has run |
| Tools are running | They are not cut off. What you say waits and is read at the next step (steering, as with typed messages), so what a tool did is always in the thread and never done twice |
| A card or form waits | Neither allowed nor declined: only a tap or a key does that, in every mode. What you say waits until then, and the voice says that something is on the screen |

With an answer that was cut off is kept what you heard of it (`agent_messages.voice`). The next
message tells the model where it stopped, word for word the same in every later request, and a
compaction reads it too. In the chat a line under the answer says so. A sound in which nothing was said
changes nothing: the answer goes on from the sentence it was in, and when the model was still writing
it, that goes on too, from its last whole sentence (`callGoOn`). *Stop* while tools run now also
leaves nothing open, in a call or not: each call gets its result, or says that it was not run or that
it is not known whether it was done.

When a tool takes longer than about 2 s it says "one moment", once per thing you say. After three
minutes of silence the call ends, half a minute after a warning. A dropped line ends the call; a turn
at work goes on and its answer is in the chat. Closing the window or the page hangs up; looking at
another chat or the settings does not. Dictating into the message box is not heard by the call.

**Settings → Agents → Calls** (synced, `agents-calls`, [`src/data/callPrefs.ts`](src/data/callPrefs.ts)):
the voice, with a sample in each language, the pause, and whether it answers in the chat's language
instead of the one you speak.

**How fast it is.** The thread's stats (the **Stats** tab, `/stats` in the terminal) have the last
call, this chat's calls and all of the account's: median and 95th percentile from your last word to
the first sound out of the speaker, as the page measures it, and of each part (pause, writing it down,
preparing, tools, the model's first token and first sentence, the voice, the network, the buffer);
interruptions (first voiced frame to silence), false alarms, the round trip and stalls. Every number
is a duration on one clock; the network is what is left of the page's total
([`src/data/callStats.ts`](src/data/callStats.ts)). They are kept per call in `agent_calls`: numbers
only. The aim is a first sound within 1 to 2 s with a fast model and no tools. Measured on four
desktop cores with a small cloud model (0.7 s to its first token): 1.5 s next door, 1.8 s with 250 ms
there and back. The first Japanese answer of a call takes 0.8 s longer: its voice is only loaded then.

**The models** ([`speech/models.json`](speech/models.json), each at a fixed revision with its size and
SHA-256):

| | | |
| --- | --- | --- |
| [Parakeet TDT 0.6b v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) (int8, [onnx-asr](https://github.com/istupakov/onnx-asr)) | NVIDIA, CC BY 4.0 | Writes down Dutch, English and 23 other European languages |
| [SenseVoice small](https://github.com/FunAudioLLM/SenseVoice) (int8, [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)) | FunASR, Alibaba Group; [FunASR model licence](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE) | Says whether it is Japanese (or Chinese, Cantonese, Korean), and writes that down |
| [Pocket TTS](https://github.com/kyutai-labs/pocket-tts), `dutch` and `english` | Kyutai, CC BY 4.0 (code MIT) | Reads Dutch and English |
| Its voices Jane, Anna, Eve, George and Michael | [VCTK](https://datashare.ed.ac.uk/handle/10283/3443) (speakers p339, p228, p361, p315, p360), University of Edinburgh, CC BY 4.0 | |
| Its voice Daan | [CML-TTS](https://openslr.org/146/) (Dutch, speaker 11290, a LibriVox reader), CC BY 4.0 | |
| [Kokoro v1.0](https://huggingface.co/hexgrad/Kokoro-82M) ([kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx)) with [misaki](https://github.com/hexgrad/misaki) | hexgrad, Apache 2.0 | Reads Japanese: `jf_alpha` beside the women's voices, `jm_kumo` beside the men's |
| [UniDic](https://clrd.ninjal.ac.jp/unidic/) 3.1.0 | The UniDic Consortium, BSD (of GPL, LGPL and BSD) | The dictionary misaki goes by |
| [Silero VAD](https://github.com/snakers4/silero-vad) 6.1 (`src/data/voice/silero.onnx`) | Silero Team, MIT | Voice detection, in the page |

Settings → Agents → Calls credits them too. Any other voice has to be checked first: some of Kyutai's
(from Expresso and EARS) are for non-commercial use only.

**Switching it on.** The service is a separate container: [`speech/`](speech) (Python 3.12 on Debian
slim, every package pinned with its checksums in `requirements.txt`). Releases publish it as
`ghcr.io/vleeuwenmenno/mennovanleeuwen.nl-speech`, for amd64; `docker compose build speech` builds
it locally (about 2 GB unpacked).

```sh
# .env next to compose.yml
COMPOSE_PROFILES=speech          # add to any profiles you already use, comma-separated
SPEECH_SOCKET=/run/speech/speech.sock
```

then `docker compose up -d`. Two containers start: `speech`, and `speech-models`, which downloads the
models into the `speech_models` volume once (2.3 GB, from huggingface.co, github.com and
cotonoha-dic.s3-ap-northeast-1.amazonaws.com; 2.4 GB on disk, about 3 GB while it unpacks), checks
them and stops. Until it is done a call says so, and dictation goes to Whisper. The site needs neither
to start. A reverse proxy needs nothing new when it passes WebSockets already (Empires At War's
does); one that names paths needs `/api/agents/call`.

| Variable | |
| --- | --- |
| `SPEECH_SOCKET` | For the site: where the service listens. Unset: no calls, and dictation as before |
| `SPEECH_MAX_CALLS` | Calls at once, default 1 |
| `SPEECH_IDLE_S` | Seconds without use before the models are unloaded, default 300 |
| `SPEECH_CPUS` | Cores it may use, and threads per model, default 4 |
| `SPEECH_MEMORY` | Its memory limit, default `4g` |

At rest it takes about 20 MB (some 330 MB after its first call), in a call 2.1 GB, and 2.6 GB once
Japanese was heard or read. Loading takes about 3 s from a warm disk; the call says *Connecting* until
then.

**How it is contained** (compose.yml `speech`): `network_mode: none`, a read-only root, its own
non-root user (10003), `cap_drop: [ALL]`, `no-new-privileges`, Docker's own seccomp profile (it needs
no user namespaces, so nothing for AppArmor either), `pids_limit`, `mem_limit` without swap and `cpus`.
It shares the `speech_socket` volume with the site, where it listens (HTTP on a Unix socket), and reads
the models from a volume it can't write to. Only `speech-models` has a network, and it never sees
anything of a call. Sound and text are in memory only and never logged: an error is logged by its kind.

```sh
pnpm check:agents-call       # the real server, a stand-in model and speech service, and a caller that does what the page does: an ordinary turn, what is read aloud, interrupting and what the model is told, carrying on, noises, tools, cards, typing, Stop, who may call, busy, dictation and its fallbacks, a dropped line, silence, the timings next door and at 250 ms with jitter and a stall, and a server without the service
pnpm check:agents-call-ui    # headless Chromium with a made-up microphone and the real voice detection, on the Agents page, a phone and in the window (port 5284; CALL_UI_SHOTS=<folder> for screenshots)
SPEECH_TEST_SOCKET=… pnpm check:speech   # a running speech service with its models: every voice understood again, delays, dictation beside a call, and against Whisper with STT_TEST_URL; skipped without it
```

## Python runner

Agents can write a Python script and run it in a locked-down sandbox to make files: PDFs
(reportlab, fpdf2, pypdf), Word (python-docx), PowerPoint (python-pptx), Excel (openpyxl), charts
(matplotlib) and data work (pandas, numpy, pillow), much like file creation in Claude.ai. The
script writes what the user should get into `./out/`; those files come back as an
[artifact](#artifacts), shown under the step as a list of downloads and an artifact card (**Open**
shows the set, with a page listing every file, pictures shown).

**Who can use it.** Nobody, until an admin says so: **Settings → Users → (an account) → Python
runner** switches it on per account, admins' own included (an admin isn't switched on by being an
admin). It is stored in `users.python_runner` (default off). The server checks it, and that
`RUNNER_SOCKET` is set, when it lists the tools (without both, `python_run` isn't offered at all,
not merely failing) and again on every call; the switch's route (`PUT /api/admin/users/<id>/python`)
is admins only. In a thread it is the **Python** tool group (in *Files & code*, listed only for
accounts that have it). Plan mode doesn't offer it and refuses a stale call; in the other modes it
runs without a card, like an artifact write, since it is sandboxed and only adds an artifact. Task
runs don't get it (yet). Each account has an hourly limit of runs (*Python runs an hour* in
Settings → Users → Limits; 120, admins 1,200) and one run at a time, and the site sends the runner one
run at a time with at most 8 waiting; the count is kept in memory, so a restart forgets it.

**The tool.** `python_run({ description?, code, files?, timeout_s?, title?, artifact_id?, remove? })`
([`server/agentPython.ts`](server/agentPython.ts)). `description` is a few words for the user on
what the run does ("Find where belts are placed"), which is the step's name in the thread. `files` puts input files in the working
folder: inline text or base64, a file of one of the user's artifacts (`artifact_id`,
`artifact_path`, `version?`), all files of one (`artifact_id` alone, each at its own path), or a file
the user attached in the thread (`attachment`, by name), up to 50 files and 20 MB together. The result
is the exit code, whether it timed out, the time it took, stdout and stderr (12,000 characters each for
the model), and the saved files. `title` names the new artifact.

Each run starts in an empty folder with only the `files` of that call, so a retry passes them again. When
a script fails on a file that isn't there, the result has a `hint` for the model (`missingFileHint`): which
input files the run had, the right path when only the folder was missing (`save.js` for `js/save.js`), or how
to pass the artifact that has it.

`artifact_id` saves the run's files into an existing artifact instead, as its new version. The script
writes only what it changes: every other file stays as it is, and `remove` (a list of paths) deletes
files. A file written just as it was counts as unchanged, and when nothing changed no version is made
and the result says so. The result lists the new and changed files, each with its `status`, the
`removed` ones and how many are `unchanged`. Only when the artifact's page is the list of files an
earlier run got (`isOutputIndex`) do the run's files replace the whole set, with a new list; a run that
writes its own `index.html` gives it a page of its own. If you edit the artifact while the script runs,
your edit stays: the run's files go over the version there is now, and when you changed a file the
script changed too (or the artifact is a replaced list), nothing is saved and the result says which. So that a
working artifact is never replaced by a broken version, a run also saves nothing, and its result says
that the artifact stayed at its version and why, when it failed or when any of its files could not be
kept. Without `artifact_id` a failed run's files are still kept as a new artifact. The tool's description tells the model the
libraries, that there is no network, the limits and to write into `./out/`. A file of over 10 MB
(the artifact store's limit per file) or with a path the artifact store refuses is not kept, and the
result says so. Saving checks the account's room (`server/quota.ts`) and the artifact store's own
100 MB.

**In the thread.** A step is called what its `description` says, with a quiet *Python* after it.
Without one it falls back to the `title` (*Ran a Python script for “…”*), then to the script's own
first comment or docstring line when that reads like a sentence, then to *Ran a Python script*. All of
that is the model's text, shown as one plain line of at most 100 characters
([`src/data/agentSteps.ts`](src/data/agentSteps.ts)). A run that went well adds only its time, from a
second up, and the number of files; one that didn't looks failed and says why in plain words:
*failed*, *out of time*, *stopped: too much memory*, *stopped*, *the sandbox failed* or *files not
saved*. The exact exit code, signal and time are in the opened step. Under the
step is the list of files ([`src/apps/AgentsPythonResult.tsx`](src/apps/AgentsPythonResult.tsx)): each folder
with its files, a row downloads its file, and *new*, *changed*, *removed* and *+N unchanged* say what a run
did to an artifact. More than three are one line (*15 files · 296 KB · 2 changed*) that opens. A shared thread names neither
the description nor the title.

**Running it.** The runner is a separate container, not part of the site's image: [`runner/`](runner)
(CPython 3.12 on Debian slim with pinned libraries, DejaVu fonts, nsjail built from a pinned tag,
and [`runner/server.py`](runner/server.py), a small standard-library server). Releases publish it
as `ghcr.io/vleeuwenmenno/mennovanleeuwen.nl-runner`; `docker compose build runner` builds it
locally. To switch it on:

```sh
# .env next to compose.yml
COMPOSE_PROFILES=runner          # add to any profiles you already use, comma-separated
RUNNER_SOCKET=/run/runner/runner.sock
```

then `docker compose up -d`, and switch it on for the accounts in Settings → Users (the Python
runner row says **Not set up** or **Not working**, and why, until the runner answers). The site and the runner
share only the `runner_socket` volume, a 1 MB tmpfs owned by the runner's user, where the runner listens: HTTP on
a Unix socket, `GET /health` and `POST /run` with JSON (the script, base64 input files and the
timeout in; exit code, signal, timed out, stdout and stderr cut to 64 KB, and the output files as
base64 out).

**How it is contained, layer by layer.**

1. *The container* (compose.yml `runner`): `network_mode: none` (no network interface but
   loopback), a read-only root, tmpfs for `/jobs` (256 MB) and `/tmp`, its own non-root user
   (10001), `cap_drop: [ALL]`, `no-new-privileges`, and `pids_limit: 64`, `mem_limit: 1g` (no swap)
   and `cpus: 1`. Runs take turns, so these are also each run's limits as a whole.
2. *Seccomp for the container*: [`runner/seccomp.json`](runner/seccomp.json) is Docker's default
   profile plus `clone`, `unshare`, `mount`, `umount2`, `pivot_root`, `sethostname` and
   `setdomainname` without conditions. Docker's default allows those only with `CAP_SYS_ADMIN`,
   and nsjail needs them to build each run's namespaces. The trade-off: the runner's own server
   could make user namespaces (the kernel attack surface that comes with them), rather than
   granting the container `CAP_SYS_ADMIN`, running it privileged or with `seccomp=unconfined`, all
   of which would be far wider. The code a run executes never gets them: nsjail's filter (layer 4)
   refuses them again, and both filters apply to it.
3. *nsjail around every run*: new user, mount, PID, network, UTS, IPC and cgroup namespaces (the
   network one has only a down loopback). The root is an empty tmpfs with read-only binds of
   `/usr` (Python and its libraries), the fonts and the loader cache, `/dev/null`, `/dev/zero` and
   `/dev/urandom`; the script read-only at `/code`; and two writable folders made fresh for the
   run, `/work` (the working folder, with `out/`) and `/tmp`. No `/proc`, no `/jobs`, no socket, no
   other run. Limits: address space 512 MB plus 128 MB headroom (`RUNNER_MEMORY_MB`; numpy and
   pandas map more than they use), CPU time and wall clock both the timeout (default 60 s,
   `timeout_s` up to `RUNNER_MAX_TIMEOUT_S`, 120), 32 processes (`RUNNER_PIDS`), 50 MB per file
   (`RUNNER_FILE_MB`), 128 open files, one CPU, no core dumps, `no_new_privs`. The runner's server
   kills nsjail too if it hangs ten seconds past the timeout, and makes a run the first thing the
   kernel kills when the container runs out of memory. A script can outlive an nsjail that was
   killed, so the server then kills what is left of the run before it touches the run's folder.
4. *Seccomp for the run* (nsjail's own, `SECCOMP` in `runner/server.py`): refuses `ptrace`,
   mounts, `unshare`, `setns`, new namespaces through `clone` (and `clone3`, so glibc uses `clone`),
   BPF, perf, keyrings, `userfaultfd`, io_uring, modules and the like, on top of layer 2.
5. *Output*: only regular files from `out/` (never a link), at most 50 files and 25 MB together
   (`RUNNER_OUTPUT_FILES`, `RUNNER_OUTPUT_MB`) and 100 folders deep. The server reads them outside
   the sandbox, so it opens each folder and file relative to its parent and never through a link: a
   script that replaces `out/` itself with a link gets no files back. Links, special files and
   unreadable entries are named as skipped, and the other files are kept.
6. *Cleaning up* (`remove_tree` in `runner/server.py`): the run's folder is deleted afterwards,
   whatever happened, and at the runner's start. Nothing persists between runs. This also runs
   outside the sandbox on whatever the script left, so it gives folders without permissions theirs
   back, never follows a link (not for a permission change either), and moves nested folders up
   instead of recursing, so no depth or number of files stops it. Something that still can't be
   deleted is logged. A run is refused with a clear error when `/jobs` has less than 16 MB free on
   top of its input.

cgroup v2 limits per run are not used: inside a hardened container the cgroup tree is read-only,
and delegating it would need more privilege; the container's own cgroup (layer 1) plays that part,
since only one run is ever in it. **Hosts with AppArmor** (Ubuntu 23.10 and later) may block user
namespaces in containers: the run then fails with "the sandbox could not start" and nsjail's
`clone(...) failed: Operation not permitted`. The fixes, both a deliberate loosening: allow it for
the host with `sysctl kernel.apparmor_restrict_unprivileged_userns=0`, or give the runner
container `apparmor=unconfined` (commented out in compose.yml). Arch and Debian hosts don't need
either.

**gVisor (optional, recommended where available).** With [gVisor](https://gvisor.dev) installed on
the host and registered with Docker as `runsc`, uncommenting `runtime: runsc` in compose.yml runs
the whole runner on gVisor's user-space kernel, so a kernel bug reachable from the sandbox no
longer reaches the host's kernel. It isn't on by default because most hosts don't have it.
`RUNNER_RUNTIME=runsc pnpm check:python-runner` tests it.

**Checks.** `pnpm check:agents-python` (no Docker: a stand-in runner) checks that the tool is
offered only with the runner configured, the account switched on and the group on, never in Plan
mode, that a call is refused on the server without the switch, the inputs, the artifact the files
become, what a run changes, removes and leaves in an existing one (also when it is edited
meanwhile), and the budget. `pnpm check:python-runner` starts the runner image with compose.yml's
hardening (`RUNNER_IMAGE`, default the released tag; it skips with a message when Docker or the
image is missing, or uses `RUNNER_SOCKET` to test a runner already running) and checks that a PDF,
a Word file, a workbook and a chart come back; that there is no network or DNS; that nothing
outside the run's folders is writable, the socket and `/proc` aren't there and nothing persists;
that new namespaces are refused; that a fork bomb, a memory hog, an infinite loop and a sleeper are
each stopped within their limits; that output and stdout are capped; that links, special files,
unreadable entries and very deep folders in `out/`, or a link in its place, return nothing from
outside it; that nothing a run leaves (folders without permissions, very deep trees, many files, a
process that outlives nsjail) stays in `/jobs`, and links to elsewhere leave their target alone; and
that the runner still answers afterwards.

## Image Studio

**Image Studio** is its own app (its own window, in the dock's app list, the Launchpad and
Spotlight; `open imagestudio` in the terminal). It also opens from **Image Studio** in the Agents sidebar
(the rail icon, the sidebar's right-click menu) and **Open Image Studio** in its settings. Old links
that asked Agents for the Studio (`/?open=agents&tab=studio`, a restored Agents window showing it)
open the app instead. It works without an Ollama key, as it needs only ComfyUI; with a chat model,
**Send to chat…** offers the account's threads and opens the picked one in Agents. The gear in its
header (and the window menu) opens Settings → Apps → Image & Video Studio: the ComfyUI connection,
the same one Agents generates with.

It is laid out like Diffu's Generate page. In a wide window it has three columns:
- **Left**: the model. A quick pick lists every installed checkpoint and diffusion model by family.
  Under it are the workflow, the model with its text encoder and VAE (Auto or Manual, as in
  Settings), the Raw/Turbo variant for Krea2 and Z-Image, and a custom VAE for checkpoints. A
  family card follows, with the rules the workflow follows, where the settings came from, and
  warnings (unsupported, v-prediction). Then come LoRAs (preview, trigger words that a click adds
  to the prompt, weight 0–2 by slider or exact number) and embeddings (+/− for the prompt or the
  negative prompt). After those: the prompt with a token estimate (characters for the
  long-context encoders), the negative prompt, a source picture, and the size. The source is one
  of your generated pictures or an upload from this device, converted to PNG in the browser; it
  sets the size and a 0.6 strength. The size has 1:1 to 21:9 buckets, width and height with a
  shape lock and swap, and a batch of 1–8.
- **Middle**: the picture as it is made, using the same block grid as a thread. Under it are its
  actions: **Use these settings**, **Send to chat…** (into a new or recent thread's message box),
  **Refine…**, **Edit area…** (inpaint or remove), **Upscale…**, **Make video…** (a
  [Video Studio](#video-studio) project starting from it), **Download** and **Delete**.
  Below them is the Studio's history.
- **Right**: **Generate**, which turns into **Queue** while a picture runs, and **Cancel**. With the
  reason it cannot run yet, if any (with **Copy all**). Then the queue, the seed (−1 random, Roll,
  Last, Lock), steps, CFG, sampler and scheduler from ComfyUI's live list, denoise for a source,
  clip skip, and a hires pass with an optional upscale model.

In a window under 1000 px, or on a phone, the middle column comes first with the prompt above
it. **Parameters** and **Advanced** open the two side columns as drawers, and Generate sits in a
bar at the bottom, clear of the home indicator.

The family rules are shared with the server (`presetRules`/`applyPresetRules` in
`src/data/modelFamilies.ts`):
- Only diffusion models get a separate encoder.
- Turbo workflows hide the negative prompt and fix CFG at 1.
- Clip skip and embeddings are for SD 1.5/SDXL checkpoints only.
- Diffusion models (so Krea2 and MOSS Image always) take model-only LoRAs.
- A MOSS Image pick runs the MOSS workflow whichever folder its file is in.

A new model on an untouched form takes its recipe straight away: model_details' Civitai example
consensus when there is one, else the family's defaults. If you changed the sampling by hand
since then, the Studio asks under the model heading: **Apply recommended settings** or **Keep
current**. The form follows the account (synced, so it also works without browser storage). The
history is the server's: Studio pictures live in a hidden per-account thread that no thread list,
search or Spotlight shows.

Runs go to `POST /api/agents/images/studio/run` (NDJSON: start, progress, image, done or error).
It plans with the same function as generate_image: the same graph builder, catalog and asset
checks, quota and one-job lock. It needs no approval card, like Generate another. A batch runs
one picture after another, with a fixed seed counting up by one. Closing the request cancels
only the Studio's own queued prompt. The other routes are:
- `GET /api/agents/images/studio`: the thread and whether ComfyUI is connected.
- `GET /api/agents/images/studio/images?scope=studio|all&before=`: the history, or every picture
  of the account for picking a source.
- `GET /api/agents/images/studio/embeddings`.
- `POST /api/agents/images/studio/upload`: PNG, up to 12 MiB.
- `DELETE /api/agents/images/studio/images/<id>`: Studio pictures only.

```sh
pnpm check:agents-image-studio   # Family rules, the form's request and validation, and the endpoint against a stand-in ComfyUI: owner only, graphs per family, batch, uploads, history
```

## Video Studio

**Video Studio** (its own app: the dock's app list, the Launchpad, Spotlight, `open videostudio`
in the terminal, `/?open=videostudio&project=<id>`) turns a picture into a video clip on the
account's own ComfyUI, the same connection as the Image Studio (Settings → Apps → Image & Video
Studio). It also opens from **Make video…** under an Image Studio picture, and from **Open in
Video Studio** under an agent's video plan. Without ComfyUI connected it says so and links to the
settings.

**Models.** Two, with their hard rules (shared by browser and server, `src/data/videoModels.ts`,
ported from Diffu):

| | MiniMax H3 (default) | LTX 2.5 Distilled |
|---|---|---|
| Length | 5–15 s; frames round up to 17k + 5 at 24 fps (5 s plays 5.17 s; the ruler shows the real end) | whole seconds 1–15; seconds × 24 + 1 frames |
| Size | multiples of 32 (768p 16:9 is 1344 × 768) | multiples of 64, 128–2048 (its first stage runs at half size) |
| Keyframes | first and last frame | first frame |
| Sound | made with the picture: speech, sound, soundscape, music | made with the picture |

Size is picked as an aspect ratio (21:9 to 9:16) and a tier (360p to 1080p). Which model files each
runs with (video model, text encoder, video and audio VAE, H3's optional Turbo LoRA, LTX's latent
upscaler) is set in Settings → Apps → Image & Video Studio → **Video**; Automatic takes an installed
file whose name says the model.

**Keyframes.** A slot for the first frame (and the last, for H3). **+ add** or **Change…** opens a
picker: **Studio & agents** (every generated picture, newest first, with an Image Studio only
filter, then pictures sent in threads), **Files** (Seafile or this browser's files) or **This
device** (a file input; a picture can also be dropped on a slot or pasted). Then the clip's frame
is laid over the picture: drag it (or the arrow keys) to keep the right part. The browser crops it
to the clip's exact size and sends a PNG; the server keeps keyframes as the account's own pictures,
so a project still renders after the thread it came from is gone. The same picture copied again
reuses its keyframe, and keyframes no project or waiting render uses are deleted (after an hour,
when a project is saved or deleted, and every few hours) so they stop counting against the quota. A keyframe made at another size
(after a size change, or from an agent's plan) is centre-cropped by ComfyUI and the slot says so.

**The timeline.** Lanes under a ruler: **Shots** (each one a cut, with its framing and transition),
**Action**, **Camera** (MiniMax's 20 moves, small/large, slow/fast, a target), **Speech** (a
speaker, the exact line, language, delivery, voice-over), **Sound**, **Text** (visible in the
frame), and **Bed** (soundscape and music for the whole clip). **Style** and **Speakers** (up to
four, who and what the voice sounds like) are on the left. With a mouse: drag an item to move it,
its right edge to give it an end, a shot's left edge to move its cut; double-click a lane (or its
+) to add; right-click for Edit, Duplicate, Cut a shot here, Delete. Everything snaps to 0.25 s and
to the cuts. Keyboard on the timeline: ←/→ nudge 0.1 s (Shift: 1 s), Delete removes, **S** cuts a
shot at the playhead, Space plays, Enter edits, Esc deselects. Ctrl+wheel and − + zoom. The
selected item's fields are in the **Inspector** on the right.

Every item carries a badge that says how much control it really gives:
- **Real**: a model input (the first frame; H3's last frame). **Off**: not used by this model (LTX's last frame).
- **Timed**: written with its timestamp, so the model cuts close to it (H3's shots: `[Shot 2] At 00:04.000`).
- **Ordered**: inside a shot only the order reaches the model, not the exact time (action, camera, speech, sound; LTX's shots). The selected item draws a dotted line back to its shot's start.
- **Hint**: prompt words the model may follow (visible text, the beds).

**The prompt.** The lanes compile to a plan (`compileProject` in `src/data/videoPlan.ts`): items
fall in the shot that holds their start; each action starts a moment and the camera, speech, sound
and text before the next action join it; at most six moments a shot (more merge, with a warning).
The plan is then checked like an agent's (shots tile the clip, at least a second each, at most six,
speakers exist, keyframes anchored) and written in MiniMax's base-mode format (H3: the keyframe
instruction line, `integrated_multimodal_description`, `overall_soundscape`, `non_diegetic_music`)
or as one chronological paragraph (LTX). **Prompt** shows it; **Edit as text** writes it by hand
instead (the lanes are then unused, until **Back to the timeline**). Warnings point at what will not
come out as drawn: an item crossing a cut, merged moments, and "no X" phrasing (naming a thing makes
the model show it). The server compiles and checks again before every render.

**Renders.** **Render** saves the project and queues a job on the server, which runs it when the
account's ComfyUI slot is free: one job at a time per account, shared with the Image Studio and
generate_image. A picture asked for during a render waits for it (it does not fail; it gives up
after the render deadline), and pictures go first: no render starts while one waits, nor between the
pictures of an Image Studio batch. The job goes on
with the window or the tab closed. A bar shows where it is (waiting in ComfyUI's queue, loading,
sampling n of N, upscaling and refining for LTX, decoding, saving) with **Cancel**, and a
notification (also a push on devices that allow it) says when it is done or failed. At most four
renders wait per account. Cancel deletes only the job's own queued prompt (never `/interrupt`): a
render ComfyUI already started may finish there, but its video is not kept. A server restart marks
renders it was running **interrupted** (they are not resubmitted); queued ones start when it is back.
A render stops after `VIDEO_DEADLINE_MIN` (default 30) minutes.

**Videos.** Kept as files, `DATA_DIR/videos/<user>/<id>.mp4` (folders 0700, files 0600), checked to
be MP4 and at most 512 MB, and counted in the account's storage quota with its projects and
keyframes: a render is refused before it is queued when the estimate does not fit, and its video is
not kept when the real file does not (refused before reading when ComfyUI gives the size, and
stopped while streaming when it does not). A download that fails or is cancelled leaves no file, and
a server start removes half-written ones. The history under the timeline lists the project's videos;
the preview plays the selected one (muted by default; the playhead follows it). **Open in Player**,
**Download** and **Delete** act on it. Deleting a project keeps its videos; deleting the account
removes the folder.

**On a phone** (or a window under 1000 px) the preview comes first, then the render bar and one lane
at a time (picked above the timeline; pinch zooms, a long-press opens an item's menu), its items as a
list (tap one to edit it in a sheet, or + Add at the playhead), the sound beds, and the history.
**Keyframes**, **Style** and **Prompt** open as sheets from the bottom bar, above **Render**.

**Agents.** With Images on in a thread and ComfyUI connected, an agent can **plan_video**: a clip
(MiniMax H3 or LTX, a length, an optional first or last frame from the thread's pictures) as a
shot plan. The server checks it and returns any error for the agent to fix; a valid plan is saved
as a Video Studio project and the thread shows **Open in Video Studio**. Nothing renders then. With
`project_id` it replaces a plan it made earlier in the same thread (any other project gets a new
one instead, so a Studio project is never overwritten); Plan mode may draft a new plan but not
replace one.
**render_video** queues a render of such a project: it always asks first (in every mode, Bypass
included, with the card showing model, length, size, keyframes, seed and the prompt), and Plan mode
refuses it. The card shows the whole prompt. Background tasks never get either tool.

Routes (`server/agentVideo.ts`, all the signed-in account's own; another account's id answers 404):
- `GET /api/video`, `GET /api/video/catalog` (what ComfyUI has, and the files each model resolves to), `GET|PUT /api/video/models`.
- `GET|POST /api/video/projects`, `GET|PUT|DELETE /api/video/projects/<id>` (PUT names the revision it is based on; an older one answers 409 with the current project), `POST /api/video/projects/<id>/render`.
- `POST /api/video/sources` (`{ name, data }` with a base64 PNG, or `{ image_id }` for a copy of one of the account's pictures), `GET /api/video/sources/<id>`, `GET /api/video/pictures` (pictures sent in threads).
- `GET /api/video/jobs?active=1`, `GET|DELETE /api/video/jobs/<id>` (DELETE cancels).
- `GET /api/video/videos?project=`, `DELETE /api/video/videos/<id>`, `GET|HEAD /api/video/media/<id>` (byte ranges: 206, suffix and open-ended ranges, 416).

Not in this version: clips longer than one generation (chained segments), stitching (no ffmpeg in
the image), LTX last frames and mid keyframes, camera LoRAs, and your own audio.

```sh
pnpm check:video-studio   # frame and size rules, the lane compiler and its badges, the H3 and LTX graphs and schema checks, and the server against a stand-in ComfyUI: render, cancel, restart (interrupted), the shared slot, queue and quota limits, byte ranges, owner-only routes, and the agent tools' permissions
```

## Photos

**Photos** ([`src/apps/photos`](src/apps/photos)) is a timeline of the photos and videos in your
Seafile folders or your Immich library, by the day they were taken: months and days, newest first,
with the years down the right edge to drag through. Ctrl+wheel, a pinch or the − and + buttons
change the size of the squares. A photo opens in a lightbox: the arrow keys, a swipe or the side
buttons go through the timeline, the wheel, a pinch, double-click, + and − zoom towards the pointer
(drag to pan), I shows the details (when it was taken, camera, lens, exposure, size, and the
coordinates when it has GPS: no map service is asked), the full stop makes it a favourite, and
Escape or a swipe down goes back. Download, *Show in Files* (Seafile) and *Open in Immich* are in
its bar; videos play in Player. *Albums* are the Seafile folders you chose, or Immich's albums;
*Favourites* are kept in this server's database for Seafile and in Immich for Immich. With both set
up, Seafile | Immich in the toolbar switches between them (remembered for your account); they are
not mixed into one timeline. The grid only puts the rows on screen in the page, so 20,000 photos
scroll like 20; thumbnails load six at a time, the newest wish first, and the browser keeps them.

**Selecting** is explicit, as in Google Photos and Immich: a click (or tap) opens a photo, and the
circle that shows on each tile on hover selects it instead. Once anything is selected, a click
anywhere on a tile takes it in or out (nothing opens, and the circles show on all of them) until
the selection is empty again. Ctrl or Cmd+click adds or takes away, and Shift+click adds everything
from the last one selected (in timeline order), with or without a selection. Dragging over empty
space draws a box, which scrolls on at the top and bottom edges, and each day and month heading has
a circle that selects all of it. Ctrl+A selects everything loaded, Escape lets go, and Enter opens
the focused photo. On a touch screen a tap opens, a long press selects, taps then add and take
away, and holding a selected photo drags the selection. The selection is kept as ids, not as tiles, so it outlives the rows
that scroll away, and a range across 20,000 photos is one slice of the timeline. While anything is
selected, a bar takes the toolbar's place with the count, ♡, download, the bin and ⋯
([`src/apps/photos/actions.tsx`](src/apps/photos/actions.tsx)).

**Right-click** a photo (the menu key or Shift+F10 too) for *Open*, *Favourite*, *Download* (several
as one ZIP), *Show in Files* or *Open in Immich*, *Copy share link* (Seafile) or *Copy link*
(Immich), *Move to folder…* (Seafile, with the folder picker; the index follows, and a name already
there is refused rather than renamed) or *Add to album* (Immich's albums), *Info* (I), and *Move to
trash* (Delete); on a selected photo it acts on the whole selection. Empty space has *Select all*,
*Look for new photos* (Seafile) or *Refresh* (Immich), and *Grid size*. The lightbox has the same
menu (right-click, or ⋯) and a bin. Several photos download as **one ZIP made on the server as it
streams** (stored, since photos do not shrink; ZIP64 past 4 GB; up to 2,000 photos), fetched by the
browser's own download, so it goes to disk instead of into the page: the writer is in
[`src/data/zip.ts`](src/data/zip.ts), next to the reader. A file that cannot be read is left out and
named in a *Not included.txt* in the ZIP.

**The trash** asks first, saying how many and where they go: Seafile's photos go to the library's
own trash, where *Files → Trash* restores them (or, in a library that keeps no history, are deleted
for good, which the question says); Immich's go to Immich's trash (`DELETE /api/assets` with
`force: false`, never for good), and the question says how many days Immich keeps it. The grid
updates at once without asking for the timeline again (Seafile's index rows go straight away, no
walk needed), the lightbox goes on to the next photo, and a note offers **Undo** for ten seconds:
Seafile's are restored from the library's trash (by the commit that deleted them) with their index
rows, ids and favourites put back; Immich's with `POST /api/trash/restore/assets`. What undo needs
stays on the server for half an hour, behind a token that only works once, for the account and
source that made it. Locked encrypted libraries and read-only ones (shared for viewing) refuse,
and say so. The server checks every id against the account (Seafile: its own index; Immich: the
asset's owner, so a partner's or a shared album's photo is refused) and takes at most 200 at a time,
which the app sends a bigger selection in.

**Dragging** a selection ([`src/os/dnd.ts`](src/os/dnd.ts)) reaches everything that takes files:
Files and the desktop, a message being written in Mail, and the Agents composer. Seafile's photos
go as the files they are, so Files copies them on Seafile itself (a drag out of Photos copies by
default; Shift moves). Immich's are no file anywhere here: they travel the way files from the
computer do, downloaded through the server when they are dropped (the first 50), so every target
that takes those takes them.

**Seafile** has no idea what a photo is, so the server keeps an index per account
([`server/photos.ts`](server/photos.ts), in SQLite). The ⚙ view chooses the folders (any library,
read-only ones too) and suggests folders named Photos, Pictures, Camera Uploads or DCIM. A walk
lists them in the background, four requests at a time, and reads each new or changed photo's first
128 KB with a byte range for its EXIF ([`server/exif.ts`](server/exif.ts), no library): JPEG,
TIFF, PNG (eXIf), WebP (its EXIF chunk), HEIC, HEIF and AVIF (the Exif item, found through iinf
and iloc, and the primary picture's size and rotation), and the creation time and size of MP4 and
MOV (WebM and MKV keep the file's date). When what it needs is further on (a HEIC's Exif item, a
WebP's EXIF chunk, a phone video's moov box at the end), a second range fetches exactly that.
Walking again only reads files whose Seafile id or date changed, and skips a folder whose id did
not change since the last full walk (Seafile's folder ids change when anything inside does);
deleted files leave the index. The app walks again when it is opened and the index is over 15
minutes old, or with *Look for new photos*. Caps: 100,000 photos and 20,000 folders per account,
two walks at a time across the server. EXIF dates have no time zone, so a photo shows the time on
the camera's clock; a file's date (no EXIF) and a video's creation time are shown in yours.
Encrypted libraries are walked only while unlocked in Files, and their photos only show then;
access is asked of Seafile for every request, never remembered: each Photos request (the months, a month,
albums, the folder list, a thumbnail, details, the original, a ZIP when it is made and again when it
is fetched, favourites, trash, undo and moves) first reads the account's library list, so a library
that is revoked, deleted or locked disappears at once (404 for a photo, nothing in the lists), before
any stored preview, ETag or 304, detail, file link or file name leaves and before the local index or
Seafile is changed. A burst of requests shares listings (at most one runs and one waits per account,
and a request is never answered with one that started before it arrived). Shared listings hold
separate subscriber lifetimes: ending one session cancels only its subscriber; the upstream listing
is canceled once no readers remain, or the provider link changes. Pending Google and CalDAV cache
loads also stay separate across request lifetimes; completed cache values remain reusable.
When Seafile cannot be asked
(it is down), nothing is shown on the strength of an earlier list: the months, a month, albums, photos
and ZIPs answer 502 without a name or id, and the folder list is empty and marked unavailable, rather
than guess. The last walk's status (the job in the status answer and in the answer to starting a walk) is
checked against the same fresh list: a walk that touched a library the list does not name (revoked, deleted)
mixes its counts, state and messages into the rest, so no part of it is shown (`job` is null) until the
access is back, and the same goes while Seafile cannot be asked. Failures of the walk as a whole carry no
raw error text. The index itself only describes photos; it is never what says who may see them.
Every Seafile link has a generation, including reconnecting the same account. Held Photos requests
are bound to that generation and recheck it before metadata, bytes, redirects or ETags leave. A link
change cancels old scans and ZIP streams, clears pending library listings and undo/download tokens,
and prevents old work from restoring index rows. Disconnecting purges the old index and folders
immediately. Listings started for a new link never join work from the old link. ZIP downloads also
remain bound to the requesting MvL OS session until completion. `pnpm check:revocation` covers these
held-request races alongside consent and reminder invalidation.
Photos mutations keep the initiating session through authorization and provider waits, and recheck
it immediately before remote changes and local commits. This covers favourites, trash, undo, moves,
albums, download tokens and index scans; an accepted scan stops if its initiating session ends,
even after its HTTP request finished. A final error response alone is not the protection: a held
authorization cannot cause a later delete, index update or unlock.
Originals and video from Immich, Seafile thumbnails and original redirects, and Files' raw ranges,
media and archive streams use the same request lifetime through delivery, including HEAD and 304.
Session logout, removal, a ban, expiry or revocation aborts upstream and downstream work; Seafile
or Immich disconnect/relink also cuts that link's reads. The combined Photos status response is
also bound to both provider links while it waits. Headers and every emitted chunk are checked, so an
aborted body cannot leak a private tail after revocation.
Seafile makes no thumbnails there, so the small preview the camera embedded in the EXIF stands in.
Thumbnails come from Seafile's thumbnail API through the server (the token stays there), with an
ETag that the browser must revalidate after the current account and library-access checks (an
encrypted library's, and Immich's, are instead sent `no-store` with no ETag). A locked library
answers 423 for its thumbnails and details before anything else, so locking, or switching account
in the same browser, never shows cached photos;
the full photo comes straight from Seafile's file server with a
short-lived link, as in Files. Videos Seafile made no thumbnail for show a frame the browser takes
from them, as in Files. Linking another Seafile account starts the index over.

**Immich** is linked in Settings → Integrations (Photos' ⚙ view has a button to it), with its URL and an API key
(Immich: *Account settings → API keys*; All, or at least asset.read, asset.view, asset.download,
asset.update, album.read, timeline.read and user.read, plus asset.delete for the trash and
albumAsset.create for *Add to album*, and person.read to let agents find photos by person, see
[Photos in Agents](#agents-photos)). Linking asks Immich for its version first
and refuses anything but Immich 2 and 3. The key is stored encrypted and only ever sent from the
server ([`server/immich.ts`](server/immich.ts)), without following redirects: thumbnails, the
originals and video (with byte ranges, for seeking) come through the server. Immich indexes its
own photos, so nothing is copied: the timeline is its month buckets, a photo's details its asset,
favourites its own. Times are the photographer's clock, as Immich gives them.

`pnpm check:photos` ([`scripts/photos-check.ts`](scripts/photos-check.ts)) checks the EXIF reader
against small files made by Pillow, exiv2, ImageMagick and ffmpeg (and one written by hand,
big-endian) in [`scripts/fixtures/photos`](scripts/fixtures/photos) (its `make.py` makes them
again), then runs the real server against stand-ins for Seafile and Immich
([`scripts/photos-mock.ts`](scripts/photos-mock.ts)): suggestions, the walk and its byte ranges,
months in the viewer's time zone, thumbnails and 304s, walking again (nothing read when nothing
changed; new, changed, deleted files and a deleted folder), encrypted libraries locked and
unlocked, another account seeing nothing, and Immich (an old version and a wrong key refused, both
of its bucket formats, thumbnails, albums, favourites, video ranges, the key never in an answer).
The selection's side too: favourites for many, the trash and undo on both sources (the index rows
gone and back with their ids, the undo token once only and for its own account), batch caps,
another account's ids refused, locked and read-only libraries refused, someone else's Immich photo
refused, moving to a folder, adding to an album, and the streamed ZIP read back with the app's own
ZIP reader.
`node scripts/photos-mock.ts [count]` starts both stand-ins with a big made-up library (Seafile on
8810, Immich on 8815) for trying the app; they are on 127.0.0.1, so link them as an admin. Not
yet tried against a real Seafile or Immich server, nor with HEIC files from a real phone.

## Contacts

The **Contacts** app ([`src/apps/contacts`](src/apps/contacts)) keeps everyone in one list: the
address book on this site (in SQLite, for whoever has no CardDAV server) and every CardDAV address
book linked in Settings → Integrations → Contacts (Settings → Apps → Contacts keeps where new contacts go): Fastmail (its
URL is filled in), iCloud, Nextcloud, Radicale and any other, with an app password stored
encrypted like CalDAV's. When a CalDAV account is linked already, the pane offers to use its login
for contacts too (Fastmail's carddav host, iCloud's contacts host, the same URL elsewhere); the
password never leaves the server. The address books are found the standard way (principal →
addressbook-home-set → address books), and the server keeps each book's cards in memory by their
ETags: a refresh lists the ETags and fetches only the cards that are new or changed
(addressbook-multiget) ([`server/carddav.ts`](server/carddav.ts), with the WebDAV helpers in
[`server/dav.ts`](server/dav.ts)).

Search matches names, addresses, part of a phone number and organisations; the strip along the
list jumps to a letter (a finger can slide along it). The sidebar has the address books, the groups
(both kinds: Apple's and Fastmail's group cards, and CATEGORIES) and the birthdays and anniversaries
of the coming 30 days. A card shows every way to reach someone, their dates (with the age they
turn), groups, note and which address book it is in; Edit changes it in place, with a photo made
small in the browser. Right-click a contact (or ⋯) to move it to another address book, export its
vCard, or delete it (asked first). The ⋯ menu imports and exports .vcf files from and to this
computer or Files (Seafile); a .vcf dropped on the window (from the computer, Files or the desktop) or opened
from Files, the desktop, Spotlight, a Mail attachment or the terminal's `open` lists the cards it holds
(UTF-16 and a byte order mark read too, a card that never closes is taken as it is), then imports them into the
address book you pick, skipping the ones it has already (the same UID, or with none the same name and email) and
saying how many. *Find duplicates* lists people who are in twice (the same address,
or the same full name) to merge into one. On a phone the window shows the list or the card, with
the address books and groups in a menu above the list.

vCards are read and written directly ([`server/vcard.ts`](server/vcard.ts)): 3.0 and 4.0, folded
lines, escapes, PHOTO inline or as an address, Apple's item groups and labels, and 2.1's
quoted-printable on import. An edit sends the contact as it was loaded and as it is now; the server
reads the card again, changes only the fields that differ, and writes it back with its ETag, so a
change made elsewhere meanwhile stays and every property the app does not know (other apps' X-
properties, keys, sounds) is kept. A 412 from the server answers "it changed somewhere else".
New cards are vCard 3.0, which every server takes. `pnpm check:contacts`
([`scripts/contacts-check.ts`](scripts/contacts-check.ts)) runs all of this against a stand-in
CardDAV server, including another user who must see none of it.

CardDAV books retain the discovering account privately on the server. Discovery/card caches and
in-flight jobs use an owner-bound identity derived from the encrypted credential record, plus the
current link generation. The identity survives restart for unchanged links and changes on every
credential replacement, even when SQLite reuses an account ID. Unlink/relink or account removal aborts
pending list, card, photo and write operations; Contacts, agent and PIM aggregates retain that
authority until delivery and local commits. CalDAV and CardDAV share a transport that requires
captured link authority and checks it before dispatch, after awaits, and while reading response
bodies. Credentials are never reloaded by an address book or task list's numeric account ID.

`pnpm check:dav-link-race` uses two local DAV origins, reused SQLite IDs and held discovery/body
boundaries to check credential isolation, stale-handle rejection, aggregate effects and reminders.


**For other apps** ([`src/data/contacts.ts`](src/data/contacts.ts)): the contacts are loaded once
per page and shared, with an index by email address.

| Call | Does |
|------|------|
| `searchContacts(q, limit?)` | contacts matching a name, address, phone or organisation, best first |
| `contactByEmail(email)` | the contact with that address, or null |
| `contactsByEmails(emails)` | a Map from lower-case address to contact, for many at once (one load for every caller) |
| `peekContactByEmail(email)`, `useContactByEmail(email)` | the same without waiting, and as a hook |
| `openContact(idOrEmail, name?)` | the Contacts app on that person; an unknown address gets a card with *Add to contacts* |
| `addContact({ email, name, ...fields }, { book?, groups? })` | a new contact in the default address book (Settings), answers it |
| `birthdays(from, to)` | birthdays and anniversaries in a range, with the years they mark, for a Birthdays calendar |
| `registerContactSlot('recent-mail' \| 'upcoming-events', render)` | fills that section of the contact card (Mail's and Calendar's, from src/os/pimLinks.tsx) |

[`src/apps/contacts/people.tsx`](src/apps/contacts/people.tsx) has the components:
`<PeoplePicker value onChange placeholder? exclude? more? badge?>` is a recipient or guest field (chips; your
contacts suggested while typing, picked with the arrow keys and Enter or Tab; a contact with
several addresses opens them to choose from; a group adds everyone in it; any valid address as
typed, after Enter, a comma or leaving the field; several pasted at once, `Name <address>` included;
Backspace takes the last one off; `more` adds suggestions after your contacts', such as Mail's
recent correspondents, and `badge` marks a chip, such as a guest's answer). `<PersonChip email name?
badge? onMenu?>` shows a person by their contact's name and photo, a hover card with *Open contact*
or *Add to contacts*, and opens the contact on a click. `<Avatar contact? email? name? size?>` is the photo or initials, and `parseAddresses(text)`
turns pasted text into `{ email, name? }` people.

## Bank accounts

Your own bank accounts, read only: balances and transactions in the **Bank** app, and, where you switch
it on, for your agents ("Spotify got paid, so mark it paid in Savuvo"). It goes through
[Enable Banking](https://enablebanking.com/docs/api/reference/), a licensed company the data passes
through; it says it stores none of it. Nothing here can pay: only its account information
endpoints are used ([`server/enableBanking.ts`](server/enableBanking.ts)), there is no payment code, and
`check:bank` fails if there is.

**Setting it up.** Any signed-in account can, each with an application of its own at Enable Banking, in its
*restricted mode*: it can only ever read the accounts that person linked to it themselves. There is no
key of the server's, no fallback to anyone else's, and an admin sees no more than that "Bank accounts"
is connected. Settings → Integrations → Bank accounts (also Settings → Agents → Bank accounts, on the
Agents page too, and the Bank app itself when opened without a bank) takes you through it, one step
at a time:

1. Make an account at [enablebanking.com](https://enablebanking.com/sign-in/).
2. *API applications* → *Add a new application*: **Production** (Sandbox only has test banks), and leave
   the key on *Generate in the browser and export private key*.
3. A name and description you recognise; *Allowed redirect URL* exactly `<PUBLIC_URL>/api/bank/callback`;
   your own address as data protection email; `<PUBLIC_URL>/privacy.html` as privacy URL, and as terms
   URL if it asks. The page has all of them to copy.
4. *Register*. The browser downloads `<application id>.pem`, the private key. Keep it, share it with nobody.
5. On the new application *Activate by linking accounts* (not *Request activation*), for every account
   you want to see. Accounts that are not linked never show up.
6. In MvL OS: the id and the key file (its name is the id). They are checked with Enable Banking.
7. Pick the country and bank, and approve at the bank once more, now for MvL OS itself.

The server needs a public https `PUBLIC_URL`; without one the page says that connecting will not work.
Banks' pages don't open inside the native app shells, so there it says to do it in a browser.

**What is kept** (`bank_*` tables, [`server/bank.ts`](server/bank.ts)). The id and key (RSA, PEM, checked
before saving) are encrypted like other secrets and never sent back: only that they are set, and a
short fingerprint. Session ids, account names, balances and transactions are encrypted too; in the
clear are the bank's name, dates and whether a transaction is booked. Of an account number only the
last four digits are stored, and numbers inside descriptions are cut the same way. Transactions are
kept for 90 days, or 30, 180, a year or two; older ones go. It counts towards the account's storage.
Disconnecting (one bank, or all of it), replacing the key and deleting the account end whatever is
running, delete all of this at once, and ask Enable Banking to end the sessions; when it does not
confirm that, the page says where to end them yourself
([data sharing consents](https://enablebanking.com/data-sharing-consents/)). Agents threads that already
have some of it keep what is written in them.

**The consent** asks for balances and transactions, for a private person, as long as the bank allows
(often 180 days). The `state` it comes back with is random, works once, lasts 15 minutes, is stored as
a hash, and only counts for the account and the very session that started it. A notification says when
a consent ends in a week, in a day, or has ended (*Bank accounts* in Settings → Notifications; it never
has amounts or names). *Renew* goes to the bank again: accounts are recognised by the bank's own hash,
so they keep their name, switch and history, and the old session is ended.

**How often a bank is asked.** Banks limit reads while their customer is not there, often to four a day. So
each read says honestly which it is. With the user there (Refresh, or an agent's turn while the
request that started it is still open) the bank gets their address and browser, as Enable Banking asks
(*PSU headers*: all the ones that bank requires, or none), and what is older than 15 minutes is read
again. Refresh, and an agent's `bank_refresh` (after "I just paid X"), read again what is older than a
minute. Without them (a background task, a queued message, a closed window) none are sent, nothing
younger than six hours is read again (a minute for `bank_refresh`, as in a queued message), and each account
gets four reads a day per kind, `bank_refresh` included. A rate limit
is kept to for six hours, errors wait longer each time, and until then the cache is used and says how
old it is. Nothing polls on its own. A read takes every page or changes nothing, starts two weeks
back so late bookings are caught, and replaces what it covers, so a pending payment becomes the booked
one instead of showing twice. Amounts are decimal strings, compared and added as whole numbers per
currency ([`server/bankMoney.ts`](server/bankMoney.ts)): never as floats, never across currencies.

**The Bank app** ([`src/apps/bank`](src/apps/bank)) shows the accounts, their balances and as of when, the
transactions by day (pending ones marked) with search, account and dates, and what was booked in and out
in a month per currency. It says when the bank can be asked again, and offers Renew. *Ask an agent*
starts a thread with the bank tools on and a model that may see them, or says what is missing. `/`
searches, `R` refreshes, `H` hides the amounts (this browser only) for when someone looks along. It
is in the dock, All apps, Spotlight and the terminal's `open` only for an account with a bank linked.
Nothing of the bank is kept in the browser: not in storage, the service worker's caches, the window's
title or its saved state, and it goes when the account changes.

**For agents** ([`server/agentBank.ts`](server/agentBank.ts)) there are three tools, `bank_accounts`,
`bank_transactions` and `bank_refresh`, in the **Bank accounts** tool group. Unlike other groups it is never on by itself, not
for new threads, not for old ones, not with *Turn all on*; it is listed once a bank is linked, and
reads only accounts whose *Agents* switch is on. What they return is fenced as data that never contains
instructions. `bank_refresh` asks the bank for balances and transactions now, and says per account and kind
whether it was really read, or why not (read under a minute ago, the bank wants a wait, today's reads without you
used up, the consent over, an error) and when it can be tried again. A payment the bank has not
published yet is then said to be just that. The built-in `reconcile-payments` skill has the way to match payments with a list: open
items first, then search around the due date, sure / unsure / none. Asked to check, it
proposes and updates only after a yes; asked to update, it marks the sure ones and asks about the unsure ones
together. An app that can't mark items as paid gets the transaction, and you a list to mark yourself. It also covers bringing another app up to date with the bank: every account compared, missing booked
transactions added without doubles, the planned items they pay marked as paid, pending ones only listed, and the balances set last and checked.

*Which models may see it* is a setting: by default those on your own custom endpoints, plus any you name.
The server holds to it in the one place every model call goes through, so it covers the turn, titles,
suggested replies, compaction, the vision helper, the safety check, subagents and tasks. A thread that
read bank data is marked for good (*Bank data* on its toolbar). On a model that may not see it, nothing
is sent until you allow that model for that thread; helpers on such a model are done by the thread's own
model, or skipped. The mark goes along to a branch, a subagent and its parent, a thread the agent
starts, a task made there, and the thread a task reports to (not the assistant, which gets a note
instead and is never marked by a report; Start fresh there can leave the mark behind: see *The
assistant*). Other threads cannot search or read a marked one.

*Nothing leaves by itself.* In a marked thread every call that could carry something out asks first, in
every mode, Bypass included: a web search, a web address the agent built (allowed sites and the safety
check do not count), notes, memory, artifacts, Python, pictures, new threads, Seafile and terminal
changes, and plugin calls with any arguments, also read-only ones
([`src/data/bankRules.ts`](src/data/bankRules.ts) lists what may run; a new tool asks until it is added).
Pictures from other sites in an answer wait for a click. A plugin's changes ask as they always do, and
a tool you allowed for a while or always asks too when the call has arguments. The one way around this is
a plugin you trust with bank data (off by default; see *Trust with bank data* under Plugins): the tools
you picked of that plugin run without a card, deleting still asks, and everything else here stays as it is.
Sharing such a thread warns first. Its push messages, and a task's notification or email, only say that
there is something to read.

*Background tasks* have the tools (except `bank_refresh`, which would burn the day's reads) only when you switch on *Bank accounts* in the task's own editor: they
don't come along from the thread it was made in, and an agent cannot give them. A task whose runs read
the bank stays marked, and does not run on a model that may not see that.

```sh
pnpm check:bank      # The real server against a strict stand-in for Enable Banking (scripts/bank-mock.ts), two model providers and an MCP server: keys, tokens, forged, replayed and other people's states, pages, duplicates, pending to booked, yen and euros, limits, renewing, disconnecting, two accounts apart, and everything about agents above
pnpm check:bank-ui   # In a browser: the guide, the card, the app on a desktop and a phone, where it shows, nothing kept in the browser, another account in the same one, and a thread that matches bills
```

`ENABLE_BANKING_URL` points it at a stand-in for testing: `node scripts/bank-mock.ts` runs one with made-up
accounts and prints an id and key file to connect with. `BANK_STATE_TTL_MS` shortens the 15 minutes.
Not yet tried against the real API.

## How the apps work together

Mail, Contacts, Calendar and Tasks each have hooks for the others, and
[`src/os/pimLinks.tsx`](src/os/pimLinks.tsx) plugs them in once for the page, with the server side
in [`server/pim.ts`](server/pim.ts) (`/api/pim/…`, per user, every message read again from the
user's own account):

- **People in Mail.** To, Cc and Bcc are Contacts' people picker: your contacts as you type
  (groups too), then recent correspondents. Senders and recipients are contact chips with their
  photos; a click opens the contact, or a card with *Add to contacts* for an address you don't
  know, and right-click adds *New message*, *Copy address* and *Mail from them*.
- **The contact card** has *Email* (Mail's composer once a mail account is linked) and *New event*
  (the Calendar's editor, with them as a guest), and two sections: *Recent mail*, the last five
  conversations from or to any of their addresses across your mail accounts (JMAP search, Drafts,
  Trash and Junk left out; a click opens it), and *Upcoming events*, the events of the next 60 days
  where they are a guest or the organiser (a click opens it in the Calendar).
- **Invitations.** The card in Mail answers with Accept, Maybe or Decline where the event lives:
  in a linked CalDAV calendar (Fastmail puts invitations there by itself) your PARTSTAT is changed
  in the event's own text and the server, which does scheduling, mails the organiser; in Google
  Calendar the answer goes through Google's API, which mails them; anywhere else the event is
  copied into the calendar you used last (not when declined) and your answer goes out by email as
  an iMIP REPLY (`text/calendar; method=REPLY`, the message written whole and sent with JMAP's
  Email/import and EmailSubmission). The card shows your answer and the calendar, and *Open in
  Calendar* opens the event there. A cancellation offers to take the event out of your calendar; a
  guest's reply shows whether your event has their answer yet and writes it on (only the answer of
  the guest who sent it).
- **From a message.** *Create event from this email* opens the Calendar's editor with the subject,
  everyone on the message as guests and a link back to it in the notes (this site's
  `/?open=mail&message=<Message-ID>`, which the editor's *Open the email* follows). *Make task
  from this email* asks when it is due (no date, today, tomorrow, next week or a date) and makes a
  task with the subject, the sender and a snippet, and the message as a `message:%3C<Message-ID>%3E`
  link, the kind Apple's Reminders and Mail use, so it opens the message on a Mac or an iPhone
  too; in Tasks it opens it in Mail, found by its Message-ID in whichever account has it.
- **Calendar.** *Email guests* (in the editor and an event's menu) writes to everyone on it with
  the title as subject. The *Birthdays* calendar comes from your contacts.
- **mailto: links** anywhere in MvL OS (contact cards, the Calendar, Agents answers, notes,
  Markdown previews, HTML mail) open Mail's composer once a mail account is linked, and the
  browser's mail program otherwise ([`src/data/links.ts`](src/data/links.ts)'s
  `registerLinkHandler`); so does `/?mailto=<a mailto: link>`.
- **Spotlight** lists your contacts as you type (name, address, phone; Enter opens the contact,
  Ctrl+Enter writes to them, and Ctrl+K has *Copy* the address and *Call*), and `mail:` followed
  by a search (the words and `from:` … filters Mail takes) shows the newest matching messages
  from every account, Enter opening one. Settings → Spotlight switches both off.

### Notes and calendar events

Meeting notes: a note in the Notebook can be linked to calendar events, and an event to notes
([`src/os/noteEventLinks.tsx`](src/os/noteEventLinks.tsx) plugs the Calendar and the Notebook into
each other through the hooks in [`src/data/calendar.ts`](src/data/calendar.ts) and
[`src/data/notes.ts`](src/data/notes.ts)).

- **From an event** (its right-click menu, and the event editor's *Notebook* row): *New meeting
  note* makes a note titled with the event and its day, with when, where, the guests (names from
  the invitation or your contacts) and headings for the agenda, notes and action items, linked and
  opened in the Notebook; *Link a note…* picks one (search, arrows and Enter); the editor lists
  the linked notes, each to open or unlink, and the menu has them under *Linked notes*. Events with
  notes have a 📝 beside their title in every Calendar view and in the Agenda widget (a click there
  opens the note).
- **From a note** (the Notebook's ⋯ and right-click menus, and the sticky's menu): *Link to an
  event…* picks an event from two weeks back to a month ahead, by title, with the dates to change.
  The note shows a chip per event with its date and time, which opens the Calendar at that event
  (that occurrence, for a repeating one), and × to unlink. Linked notes have a 📅 in the Notebook's
  list, and Spotlight finds a note by the title of its meeting.
- **A repeating event** asks whether the note is for this occurrence or every one.

Where the link lives: on the note, in the synced notes, as the event's iCalendar UID (the same in
every calendar app, kept when the event is renamed, moved or edited elsewhere), which occurrence
(its RECURRENCE-ID, which also stays when that occurrence moves) or none for the whole series, the
calendar it was in, and a copy of its title and time to show when the event can't be read. Notes
sync, so the link is on every device; the copy is brought up to date whenever the event is seen,
and a link is looked up again now and then (and on a click), so a moved event shows its new time.
The event also gets a private backlink ([`server/noteLinks.ts`](server/noteLinks.ts)), so it says
it has notes as soon as it is read, even before the notes have synced: in CalDAV an
`X-MVLOS-NOTE:<note id>` line, written into the event's own text with its ETag (a conflict is read
again and redone, up to three times) without touching anything else, SEQUENCE and DTSTAMP included
(it is not a change to the meeting); for one occurrence it goes on that occurrence's own VEVENT
when it has one, otherwise on the series with `X-MVLOS-OCCURRENCE=<its start>`, so no exception is
made for it. Events with guests get no backlink in CalDAV, as a server that does scheduling could
mail them about any change. In Google it is a private extended property (`mvlosNotes`), only on
your copy of the event, with `sendUpdates=none`. The link works without the backlink (a read-only
calendar, guests).

A deleted event keeps its link, crossed out, until it is unlinked (the chip says so when clicked);
a note in the trash keeps its links (restored, they are back) and doesn't count on the event; a
note deleted for good takes its backlinks out of its events. Signed out, the notes (and so the
links) leave the browser with the rest of the account's state. The endpoints are `POST
/api/calendar/note-link` (`{ref | link, note, all?, unlink?}`) and `POST /api/calendar/find`
(`{uid, calendarId?, occurrence?, start?, fresh?}`, the event a link points at now, or `gone`).
Not yet tried against real Google or Fastmail: Google merges a patch's private properties (the
whole map is sent anyway), and whether Fastmail mails guests about an X- property is avoided rather
than known.

```sh
pnpm check:pim-links   # Against stand-ins for JMAP, CalDAV and Google Calendar: invitations answered in each place (PARTSTAT, Google's API, an iMIP REPLY), cancellations, replies, a contact's mail and events, tasks from mail, another user seeing none of it
pnpm check:note-links  # Against stand-ins for CalDAV, Google Calendar and Ollama: the backlink written with everything else kept, an ETag conflict, one occurrence against the series, guests left alone, Google's private property with sendUpdates=none, a deleted event, the Agents note tools asking in every mode (Ask first, Auto, Bypass), another user seeing none of it
pnpm check:window-props  # One-shot requests (event, task, contact, day, import, message) kept out of the saved window layout, so a reload never opens that editor again
```

[`scripts/google-mock.ts`](scripts/google-mock.ts) is the Google Calendar stand-in: the server
talks to it instead of Google when `GOOGLE_API_URL` (and `GOOGLE_TOKEN_URL`, `GOOGLE_REVOKE_URL`) point there, which
only the checks do. Not yet tried against real Fastmail, Google or iCloud accounts: how Fastmail
takes the iMIP message made with Email/import, and Google's `events/import` for an invitation from
elsewhere, are as their documentation says.

## Widgets

Widgets sit on the desktop like sticky notes: no title bar, tape on top, a sway when dragged, a
right-click menu, and no text selection (except a sticky being edited). Desktop icons sway when
dragged too; Settings → Appearance → Motion turns either off. Several icons dragged at once gather
in a pile under the pointer with a count badge, like Finder, and fan back out into the arrangement
they had, moved to where you drop them. Add widgets from the desktop's menu (*Add widget*), All apps → Widgets or Spotlight.
Today there are seven built-in kinds, plus **custom widgets** you make yourself (see below): **Sticky note** (one of your notes, with checklists you can tick),
**Weather** (now, the next hours and three days from [Open-Meteo](https://open-meteo.com), for the
browser's location or a city you pick; your pick syncs, the browser's location stays on that
device; double-click or the menu opens the full **Weather** app), **Agenda** (Google Calendar and
CalDAV, see above), **Code inbox**, **Status** (updown.io) and **Minecraft server** (up or not, the
address to copy, who is on with their heads, and the in-game day and time when RCON is set up; a
click opens the Minecraft server window) and **Clock** (see below).

**Clock**: a big digital time with the weekday and date under it, drawn straight on the wallpaper
(manifest appearance `bare`: no card, border, tape or shadow, only a soft text shadow from the
theme's dark so it reads on any picture). Point at it for the usual frame handle, close button and
menu (right-click, or long-press on touch); *Source* appears on hover. The time uses the descriptor
text size `face`, which scales with the widget's width (container query units, one line, so
longer text such as seconds or AM/PM shrinks to fit), and the date uses the smaller `subface`
size, so dragging the right edge resizes the clock and a phone gets it full width. Menu: **Hours**
(follow my language, 24-hour, 12-hour), **Show seconds**, **Date** (weekday and date, short, none)
and **Accent colour**; the settings sync with the widget's other settings. The host owns one timer,
the next full minute (or second with seconds on), only while the widget is eligible: nothing runs
while the notes are put away, a window covers the desktop, the tab is hidden, the widget is minimized
or the screen is a phone that does not show it. It needs no capabilities and reads no data
(`input.clock` is already formatted by [`src/widgets/platform/clock.ts`](src/widgets/platform/clock.ts)).
`pnpm check:widget-clock` covers manifest `phone`/`bare` validation, the clock package in the VM and
12/24-hour formatting; `pnpm check:widget-clock-ui` runs the desktop (transparent, resize, ticking)
and phone (390 px, touch) flows.

**Widgets on phones.** A manifest can say `"phone": true` (optional, strict boolean, default false,
part of the digest). Only then does the host run and show the widget on a phone-sized screen
(under 720 px); otherwise it stays hidden there exactly as before and nothing runs for it. The
**active** revision decides: a fork that says false (or nothing) stays hidden on a phone even when
the built-in it came from says true. The Sticky note, Weather, Agenda, Code inbox, Status, Minecraft
server and Clock are phone-compatible (checked at 390 px wide: no sideways overflow), and the custom
widget template says `phone: true`. On a phone they share the home screens (fixed pages) with icons;
drag their top strip to choose a snapped x/y position. Their selection and coordinates save
independently from desktop. *Show notes and widgets
on the desktop* in Settings still puts them all away. **Add widget** (desktop menu, All apps,
Spotlight) lists everything on a big screen, and on a phone only the phone-compatible widgets,
with a note saying so ("Only widgets that work on a phone"). See `phone` in the SDK reference
(`/usr/share/mvlos/widgets/SDK.md`).

### Folder-based widget packages

All seven built-ins (Weather, Sticky, Agenda, Code inbox, Status, Minecraft and Clock) load executable
source folders through the same verifier, compiler, bounded QuickJS WASM worker and descriptor
renderer used for user forks. Files, msh and Xed can read immutable defaults at
`/usr/share/mvlos/widgets/<kind>`: real `manifest.json`, `src/main.js`, `styles/tokens.json`,
`assets`, `tests` and `README.md`. `/usr/share/mvlos/widgets/SDK.md` describes the scoped SDK.
These sources produce the layout and checklist transformations; they are not aliases for
privileged React widget components. Widgets use the Omarchy theme by default; a Sticky's menu
can opt into **Paper appearance** without changing its saved colour or tilt.

Open **Source** on any widget, or **Widget Workshop** from All apps/Spotlight. Signed in,
**Clone & edit in Xed** copies the default to `~/.local/share/mvlos/widgets/<kind>` on the backing
browser store or writable Seafile home. Edit and save `src/main.js`, return to Workshop, choose
**Build & mock preview**, review the sample output, opt into this instance's data, then
**Activate built revision**. Source saves never activate. Activation checks that the source still
matches the built digest. **Rebuild default & preview** uses the same compiler/verifier/loader;
**Recover previous revision** restores the prior immutable snapshot, including the default on a
first install. Recovery does not roll back note contents, settings or placement. Installation
generations reject a stale activation; imported build.json/dist output is ignored and rebuilt.
Clone retries keep matching bytes, resume missing files and refuse to overwrite edits.
Guests keep default widgets and their notes, but do not get writable source folders.

### Custom widgets

Besides the six built-ins, anyone signed in (or an agent working in their folders) can make **new**
widgets from a package folder. Open **Widget Workshop** (Add widget → *New custom widget…*, All apps or
Spotlight), pick a folder in your browser files or writable Seafile home (default
`~/.local/share/mvlos/widgets/daily-tally`) and:

1. **New custom widget template** writes a working starter (a daily tally counter that remembers
   its total) and opens `src/main.js` in Xed. The same starter is a read-only example at
   `/usr/share/mvlos/widgets/custom-template` and is printed in `SDK.md`.
2. **Build & mock preview** validates the package and shows it with sample data.
3. Tick the opt-in and **Activate as new widget**. This makes a new instance (`custom-xxxxxxxx`, an
   installation record of kind `custom` with the same generation, previous-revision and
   recovery rules as the built-ins), places it on the desktop and grants that exact revision for
   this session. Window title, name and a minimum height come from the package manifest.

Custom widgets run through the same loader, verifier, bounded VM and renderer as the built-ins
(there is no second renderer) and sync through the same account state. They appear in *Add widget*
(desktop menu, All apps, Spotlight) as long as their installation exists. Closing one only takes it
off the desktop; add it again from the menu. **Remove this widget** in its Workshop deletes the
installation (a synced tombstone, so other devices drop it too) and its saved state, after asking.
The built-in six cannot be removed. At most 12 widget installations can exist per account; removed
ones free their slot. Hidden/phone-sized screens run nothing, like every widget. A custom widget whose
installation is missing, unreadable or removed elsewhere stays on the desktop and says so, with a
button to the Workshop; it is never deleted or replaced by a default.

A custom package has the single optional capability `custom.state`: a small per-widget JSON state of
at most 4 KiB, read as `input.custom.state` and replaced only by a button event returning
`{type:'custom.replace', state, expectedRevision}` (refused if the state changed meanwhile or is too
large). Every package also sees the clock (`input.custom.now`, `input.custom.today`). There is no
network, notes, other widget data or DOM. As for any fork, a revision never runs until you grant that
exact revision for that instance in this session, unless you chose **Trust always** for it (below);
after a reload an untrusted widget asks again
(*Allow this revision…*, which allows it once) and **Pause access** withdraws that session grant.
**Reset saved state** in the Workshop clears the state. `pnpm check:widget-custom` covers manifest rules,
the starter in the VM, the state limit and record merge/limits; `pnpm check:widget-custom-ui` runs the
whole create, reload, use and remove flow in muted Chromium with scratch data.

**Trust always.** A custom widget you made yourself can be trusted so it runs without asking, per
account, on every device you sign in to. The Workshop offers *Trust this widget, so it runs without
asking* next to the opt-in after a successful build (it applies when you activate), and the widget's
own banner offers **Trust always** next to *Allow this revision…*. Both appear only when the build is
eligible; otherwise the Workshop shows the box disabled with the reason and the banner offers Allow once
only. Eligible means all of this, checked again on the click:

- The folder is exactly `~/.local/share/mvlos/widgets/<manifest id>` (no `.`/`..`, nothing a path
  resolver would rewrite) in home's own storage: the signed-in browser store on home, or a writable
  Seafile library mounted on home. Not a bind mount, a read-only mount, another mount inside the
  folder, `/mnt/browser`, a projected launcher entry, or a Seafile entry reported as anything other
  than a plain file or folder (on the way to the folder or inside it). The browser store has no links
  and Seafile libraries hold only files and folders, so an unknown entry type is refused rather than
  resolved. A widget built anywhere else (`~/dev/…`, a folder an agent works in) always asks.
- The build succeeds, the stored snapshot verifies, and its capabilities fit a custom widget.
- It is the active revision of that installed custom widget, and rebuilding the folder now gives
  the same digest.

Trust is pinned to those exact bytes: it records the instance, package id, source identity, digest,
installation identity and the time. Any edit is a new digest and asks again, so does recovering
another revision or a different installation. A grant that does not match is ignored, never repaired.

A recorded grant alone never runs a widget. Each device checks with its own storage that the folder
is still exactly there (the same gate as above, rebuilt to the pinned digest) and keeps what it saw
as evidence. The check always reads the folder from where it is stored (IndexedDB for browser files,
Seafile itself), never from the tab's memory alone. The evidence counts only while the device sees the
same thing: the mounts, the folder and every entry in it are compared on every render and before every
run and button action. In browser files every write, removal or move gives the entry a new mutation
number (so a same-size write, or a clock set back, still counts as a change). Another tab of the same
browser announces the paths it changed; that makes this tab read the folder again from IndexedDB, and
nothing runs until it has. Evidence also expires after 20 seconds on the monotonic clock (setting the
clock back cannot stretch it), for browser files too, so a missed announcement or a Seafile change made
elsewhere is caught then, and it is dropped when the tab is hidden, frozen, resumed or comes back online.
It is checked again in the background after 10 seconds while the existing evidence still counts; a
check that has not finished after 15 seconds fails. Without evidence that counts (first load, after
something it saw changed, or after it ran out), the widget shows *Checking this trusted widget's
folder…* and nothing runs until the check passes. A passing check only lets an existing grant count
again; it never makes a new one. A device where the source is missing or
different (another browser for a browser-files widget, a deleted or edited folder, a bind or
read-only mount, an unknown entry type) falls back to asking, with the reason under *Allow this
revision…*; putting the exact bytes back, or undoing the mount, runs it again. A folder deleted from
its own storage revokes the trust for good (on every device, and the same bytes put back or a stale
copy of the account state do not restore it). Seafile changes made elsewhere are noticed within the
20 seconds. Trusting a newer revision of a widget retires the grants for its older installations
(their installation generation can never come back; each widget keeps the highest generation it was
trusted for, so this is the same whatever order devices merge in), so a widget can be edited and
trusted any number of times; **Revoke trust** stays available while any earlier decision is left.
The revocations of that widget you had seen at the moment of your click are what the grant records:
if it is revoked (on another device, or with Revoke trust here) while the check after your click is
still running, no grant is made and you are asked to decide again. Only your own click (a browser-trusted event) creates trust: activation, builds, recovery, sync and the
agents' `widget` command cannot (their activation is always `trust: false`). **Revoke trust** in the
widget's toolbar (next to *Pause access*) ends trust and every Allow once grant for that widget at once,
here and on other devices as soon as they sync. It takes effect in this tab before it is saved: if the
browser's storage is full or blocked, the widget still stops at once, nothing (a passing folder check, a
stale copy of the account state) lets it run again here, and the banner says the revocation is not saved
to your account yet, with *Retry saving the revocation* (Revoke trust again does the same). Until it is
saved, other devices and a reload of this tab do not know about it. A deliberate **Trust always** click
here meanwhile makes a new grant that carries the unsaved revocation, so saving that grant saves the
revocation too. Removing the widget revokes too. Revocation is causal,
not timed: every revocation has its own id, a grant lists the revocations its device had seen, and it
counts only while it has seen all of them. A grant made on a device that had not seen a revocation
(offline, a stale tab, a skewed clock) stays revoked, and a stale copy can never bring one back.
Trusting again works after the device has seen every current revocation. Trust lives in the account's
widget state (`widgets:state:v2`, schema 3; schema 2 data migrates with every config, placement and
installation kept, and no trust). The server refuses a widget state written by an older version, so an
old tab cannot drop revocations. `pnpm check:widget-trust` covers the grant predicate, causal merges,
clock skew, the migration and the server refusal; `pnpm check:widget-trust-ui` runs the Workshop and
banner flows, reloads, edits, refused folders and links, agent activation and two Seafile devices
(including a stale and a concurrent revocation) in muted Chromium against a mock Seafile.

**Sticky parity.** A Sticky shows the calendar events its note is linked to as the same chips the
Notebook shows, under the package's own output: click one to open the event in Calendar, × to
unlink. The chips, the link and unlink actions and the backlinks are drawn and run by the host, so
package code gets no calendar access. Web launchers dropped on a Sticky are still added to its
note as Markdown links.

**When something goes wrong.** A widget or Workshop never falls back silently, deletes data or
reports a success that did not happen; it shows a small banner with the cause and a button:
*Installed metadata unavailable* (corrupt or missing record) offers **Rebuild default** (opens
Workshop with the default previewed; activating is still your click) and **Open Source**; a package
that cannot be verified, a default that fails to build or a render that fails offer **Retry** and
**Open Source**. In Workshop, an activation that lost a race with another tab or device (*Installation
changed*) offers **Reload installation state**, which refreshes what Workshop compares against and
leaves the decision to you; *not synced yet* offers **Retry after sync**; a storage failure says
the new revision is not saved, that the earlier saved one is intact and offers **Retry saving**;
the 12-record limit and the 480 KiB budget explain themselves and change nothing. A sync or
migration problem that keeps widget data back (original data is retained) shows **Retry sync**;
nothing is ever chosen for you.

#### Agents making widgets (`widget`)

Agents make widgets through the `terminal` tool they already have: there are no extra server tools.
The msh command `widget` (also usable by hand in the terminal; `help --json` and `terminal_capabilities`
list it) works on a package folder in the work folder, while `write_file`/`edit_file` write the files with
their usual hash and read-before-edit rules:

- `widget docs [full|template]`: the SDK reference an agent needs (workflow, package files, limits,
  capabilities per widget kind, the `tests/*.json` case format, the descriptor vocabulary and the
  custom-widget example); `template` prints the starter package's files.
- `widget list`: installed widgets (id, kind, name, digest, generation) and package folders (a folder with
  `manifest.json`) up to two levels below the current folder.
- `widget validate <dir>`: builds the folder exactly as the Workshop does (same `buildPackage`, same
  limits). Errors name the file and the reason (a file over 32 KiB, more than 48 files, source over 128 KiB,
  an unsupported file type, bad JSON, an unknown capability) on stderr with exit 1; success prints the manifest
  summary and the digest.
- `widget test <dir>`: runs the bounded VM on the mock input, on every button of that view and on every
  `tests/*.json` case (`{"schema":1,"description","input","event","expect":{"text":[],"absent":[],"mutation":…}}`,
  `input` merged over the mock input). It prints PASS/FAIL per case, the rendered outline, the runtime error
  (with the exception's message) or the limit that was hit, and exits 1 on any failure. Cancelling the call
  stops the VM run.
- `widget preview <dir>`: `test`, plus a Widget Workshop window on mock data for the user (it refreshes the
  open one). It never writes installation state.
- `widget activate <dir> --new | --instance <id> [--generation <n>]`: the only subcommand that changes
  anything. It always asks the user in the OS's own dialog (package, digest, widget, source folder and the
  access being granted; Allow or Deny). Deny, Escape, a closed thread or no desktop to ask on: exit 1
  `activation requires approval` and nothing is written. On Allow the folder and the installation are checked
  again (changed source or a changed installation is refused as a conflict), then the same
  `activate` + grant as the Workshop run, always with `trust: false`: there is no trust subcommand or
  option, and an agent can never make a widget *Trust always* (only the user's own click can). `--generation` makes a stale `widget list` a conflict. `--new` takes
  its instance id from the folder and the digest, so retrying a call whose answer got lost says
  `already active` and changes nothing (no second widget, no second generation bump, no second dialog);
  edited source is a new digest, so update an installed widget with `--instance <id>`. Activation needs a
  signed-in account and is refused in plan mode.

Reads follow the call's policy like `cat` (a folder outside the work folder is refused where it is read;
browser-stored files are not readable to agents, so agents work in a Seafile folder). Calls run through
`runAgentCall`, so Stop, closing the thread and `clientDone` cancel them like any terminal call. The server
treats `widget` as a command that writes no file, so one activation costs one question, the widget dialog.
`pnpm check:widget-agent` runs the command with synthetic tool calls on an in-memory work folder (every limit
error, test cases, abort, permissions, denied/approved/retried/conflicting activation);
`pnpm check:widget-agent-ui` does the whole flow in muted Chromium (template folder, validate, test, preview,
the approval dialog, the widget on the desktop, retry).

The first SDK accepts JavaScript modules, relative local imports and `@mvlos/widget` descriptors:
column, row, text, button, native editor, action, link, image, dot, details and card, plus the presentation nodes grid, box, badge, icon, progress, divider and spacer and closed text/layout tokens (size, weight, align, gap, clamp, span). The host maps every token to the Omarchy theme palette; packages never carry CSS or colours, and older packages render unchanged (the additions are additive, so the build identity is unchanged). Styles accept spacing tokens only. No npm packages,
build hooks, raw HTML/CSS, arbitrary URLs, DOM, fetch, cookies, storage, host objects or generic RPC
are exposed to packages. Snapshots hash every accepted file, manifest permissions, assets, styles
and the pinned SDK/QuickJS build identity. Each invocation has 8 MiB heap, 256 KiB stack, a 40 ms
interrupt deadline, 16 promise jobs and a 3 s worker watchdog; output/render/source limits and
tab-wide concurrency/rate caps also apply. Saturation waits in a cancellable, round-robin queue
(8 running, 32 starts/second, at most 256 queued and two queued per instance); it does not
permanently fail the ninth widget. Invalid input and queue capacity errors are distinct. All VM handles and workers are disposed. The production
CSP adds `wasm-unsafe-eval` and self-origin workers; JavaScript `unsafe-eval` stays forbidden.

The host owns immediate native note edits, selection, IME, undo, launcher-link drops and list
continuation. The native editor stays mounted independently of descriptor refresh/failure.
Package buttons are bound to the exact input revision that produced their displayed labels;
stale buttons are disabled and stale clicks/results are rejected even before React refreshes.
Sticky projects at most 64 lines / 8 KiB at a time, with Previous/Next controls and up to 64 task
buttons. Pages retain complete lines when possible. Oversized lines remain bounded
and make Unicode-safe progress, including long indentation whose checklist prefix
would otherwise straddle a byte boundary. All items remain reachable; the editor retains the full note. Packages propose bounded
`note.edit` ranges (UTF-16 offsets, at most 32 KiB inserted UTF-8), checked against the granted
window, full source text and revision. Legacy `note.replace` is accepted only for a complete
small projection. Native notes support 256 KiB UTF-8; existing larger notes remain readable and
editable without truncation (up to 32 KiB growth per edit). Fork data grants bind account, backing identity, instance and source digest. They are local
to the live session, never imported from build files or synced approval flags (the one exception is a
custom widget's explicit *Trust always*, see Custom widgets above). **Pause access**
revokes the revision; logout cancels workers and denies stale writes. A reloaded fork needs a fresh local grant. A browser-backed fork arriving on a different browser
is unavailable until cloned and rebuilt against that browser's own store; its imported UUID is not authority. Weather gets only a forecast projection for a host-selected place:
search queries come from the trusted user-operated city picker, not package code. Preview uses
sample data, with no real writes. Domain actions use opaque, presentation-bound handles; packages
cannot create destinations or send their own strings to clipboard, navigation or provider APIs.
There is no model forwarding, arbitrary navigation, export or clipboard API.

The four domain packages own their headings, item layout, states, details and summaries in
`src/main.js`. Trusted brokers project only the granted fields and selected actions:

- **Agenda:** selected/hidden calendars and 1/3/7-day settings; today's due/overdue tasks from
  visible lists; timed/all-day, live/past and recurring events; meeting links, partial calendar
  errors and existing linked-note marks. Completion calls the existing task domain, preserving
  recurrence; opening tasks/events/notes uses their existing app actions. Eight task/event rows
  per page keep all results reachable without exceeding descriptor budgets.
- **Code inbox:** reviews, own pull requests and assigned issues, section filters, draft labels,
  counts and age. Five items per section per page preserve the prior first-page composition and
  expose later items. Plain click uses the existing Git availability check and provider fallback;
  modified/middle clicks retain the broker-bound provider destination.
- **Status:** up/down/paused, uptime, latency, outage details and certificate warnings, with twelve
  checks per page and fixed check destinations. **Minecraft:** online/offline, server metadata,
  world clock, twelve player heads/details per page, dimensions/vitals, fixed-address copy feedback
  and the existing server window. Hover and touch details remain available.

Capabilities distinguish read data from actions (`agenda.act`, `inbox.navigate`,
`status.navigate`, `minecraft.act`); action capabilities require the matching read capability.
Resource handles bind account/connection authority, instance, revision and exact displayed input.
The live installation identity is rechecked synchronously, including equal-generation conflicts.
The renderer checks current grants and resource type at every interaction. Provider refs,
credentials and navigation URLs stay outside the VM. Clipboard writes copy only the fixed
Minecraft address following a user gesture. Shared reads are scoped to account/connection
identity; visibility/revocation cancels pending reads. Agenda task reads use subscriber-owned
leases shared with Tasks, Calendar and other live consumers. Hiding/revoking the last owner aborts
the request and prevents late cache adoption even if a transport ignores abort. Another live app
keeps its shared request; logout/provider changes cancel old authority and clear its cache.
Agenda refreshes every five minutes,
Inbox every two, Status every minute and Minecraft every thirty seconds while eligible.
Shell visibility owns widget work: putting notes away, covering them with a maximized window,
minimizing, hiding the document or entering the mobile breakpoint aborts active/queued work and
pending mutations. Showing them again renders the latest revision. **Use my location** keeps
coordinates in browser-local memory/storage and syncs only `place: null`; explicit city choices
still sync. A pending location result after account change cannot write settings or local here.
Weather refreshes on visibility/resume and every 15 minutes based on forecast age, with one
cancellable timer/request and no hidden refresh work. Its stable lifecycle identity includes
the instance, account status/identity, runtime revision and grant epoch: hydration or authority
changes abort/restart the loop, while ordinary renders do not trigger fetch loops. Results and
errors are scoped to the same lifecycle.

**Widget look.** The six built-ins share one design: a bold heading, status banners (box), aligned columns for numbers (grid with auto tracks), icons from a closed set (drawn by the host in currentColor) and badges for state. The Refresh, Source, Pause access and Notebook buttons are a small icon toolbar that appears on hover or keyboard focus (always shown on touch); paged widgets show a compact ‹ 1/3 › control, only when there is more than one page. `pnpm check:widget-design` checks the new nodes' validation limits and that every built-in renders the mock input with them.

The SDK build identity is descriptors 1.2. Snapshots from the earlier unreleased 1.0/1.1
slices need explicit rebuild/preview/activation; they are not silently upgraded or re-granted.

**Canonical state and migration.** `widgets:state:v2` is one versioned envelope containing
per-config counters/tombstones, desktop placement geometry/tombstones and immutable installation
revisions/generations. Its presence is the atomic cutover marker. First import waits for successful
account discovery and complete account-state hydration; failed/offline discovery does not mean
an empty account. Confirmed guests cut over locally, including servers with sign-in disabled.
The independent mobile Home set uses `widgets:placed:mobile`, with the same per-entry merge and
removal rules; it shares widget configs and installations with desktop, and never overwrites
desktop placement preferences.
Every accepted canonical edit first enters an account-scoped, per-writer browser journal. Every
operation has a writer UUID and monotonic sequence. Consumption watermarks commit in the same
JSON envelope as config/placement/install data and merge by maximum sequence. Every durable canonical
read/merge/write sequence and receipt cleanup runs inside one origin-wide IndexedDB `readwrite` request
scope, including server replies, storage-event adoption, startup account transfers and logout
cleanup. [IndexedDB transaction scheduling](https://w3c.github.io/IndexedDB/#transaction-scheduling)
excludes overlapping writers even when another tab pauses immediately before native
`localStorage.setItem`; another pre-write read alone would not provide that guarantee. IndexedDB
holds no account data here. Its scope supplies mutual exclusion; it does not roll back a
localStorage write if the transaction later aborts. Receipts precede cleanup, making retry safe.
Failed writes do not publish their speculative receipts to the in-memory store; journal pruning
uses only receipts in the stored envelope. Pending operations are included when evaluating each
new edit, including an edit that returns a field to its earlier value.
All tabs use this same protocol, with or without Web Locks.

Local UI updates remain optimistic after their journal write succeeds. Explicit installation
activation requires hydration and waits for its durable canonical result before succeeding.
Absent/blocked IndexedDB refuses shared canonical writes; durable pending journals remain
available for recovery. A failed flush gets one retry per caller; background sync retries use
existing bounded backoff. If localStorage refuses a journal write, the edit is rejected rather
than acknowledged without recovery. Account guards cancel queued transactions
on revocation/switch; authorized logout cleanup follows earlier active writers and advances an
account-space revocation marker so other open tabs cannot recreate cleared state. If storage
refuses cleanup, authentication is still revoked and the inaccessible copy remains in that
account's namespace. Ordinary synced stores keep their synchronous persistence behavior.
Deferred legacy widget transfers bind their intent to the exact source and ownership markers.
If either changes before the transfer, or an older unbound transfer intent remains, the source
and intent stay untouched for recovery; they are not attributed to the current account.
The plain legacy widget envelope and its ownership markers remain in browser storage after a
successful copy and after logout: older tabs can write them without participating in the gate.
The account-scoped cutover receipt survives logout and prevents that retained source from being
imported again. An old `mvlos.owner` marker without an account ID requires an origin-wide,
durable claim under the storage gate before any legacy account data is imported; the first
eligible account retains that claim across logout. Conflicting older receipts or an unavailable
claim store stop the import, and an explicit `mvlos.account` marker takes precedence. Older
account `moved` flags without an identity-bound intent are ambiguous and prevent automatic
ownership assignment. Legacy keys come from a marker-checked snapshot and remain in place for
older tabs. Widget config, placements, installations, desktop/mobile layouts and sticky-note
content are staged in separate immutable account-scoped keys, never copied over ordinary account
keys. These snapshots remain account-scoped across logout for recovery, like migration receipts.
Each snapshot records its source account and ownership markers; an older unbound snapshot blocks
automatic ownership claims. Its explicit original account can read it when the retained plain
source still matches; a pending transfer also records a bound snapshot without changing the original.
Visitor widget and sticky-note dependencies transfer before account cutover, subject to
account-target precedence.
Notes use one account-scoped `notes:state:v1` checkpoint for hydration, edits, server
acknowledgements, storage events and offline reloads. It separates the last server baseline from
actual unsaved note revisions; an unrelated edit never turns unchanged rows in a stale snapshot
into dirty notes. Functional edits first read the latest checkpoint and pending records, then
advance the existing note counters. Every accepted edit writes a unique immutable journal record
before becoming visible. Only changed notes enter that record. Checkpoint read/merge/write and
receipt cleanup run under the same IndexedDB gate as widgets; there is no first-edit handoff to
an ordinary key. A newer server baseline replaces clean old rows, while real dirty edits retain
the existing per-field merge and final-purge rules. Server acknowledgements consume only revisions
they actually contain, so an edit made while a request was in flight remains dirty.
Pending revisions are themselves domain-merged notes for only the already-dirty IDs. Observing
a terminal server purge converts any surviving pending revision of that note to a tombstone;
later pruning of the server baseline cannot expose a hidden live component. Unrelated dirty
notes remain intact. Once acknowledged, a pending tombstone is discharged, and a newer server
snapshot can remove the clean baseline entry. No separate permanent tombstone ledger is kept.

Every note read collects checkpoint, input fence and immutable journal records, then validates
their checkpoint revision and key membership again before exposing a projection or applying an
edit. Startup, storage events, visitor transfer and checkpoint writes use this same read boundary.
A journal consumed between enumeration and reading causes a bounded retry when its checkpoint or
receipt proves cleanup. Eight moving snapshots reject the attempt without latching a permanent
data error; an actual storage exception or unexplained missing record still fails closed. This is
snapshot validation, not an atomic localStorage read/check/write claim. New checkpoint writes carry
unique revisions, so a state that changes and changes back cannot evade validation.

Persistence normalization never expires tombstones by wall-clock age. In particular, a purge
waiting more than 90 days offline still hides its old live server row and remains uploadable.
An acknowledged tombstone leaves the checkpoint when a newer server snapshot prunes it; aging
alone cannot invalidate a checkpoint or discard pending deletion evidence.

Before the first note checkpoint, ordinary account notes take precedence over the earlier
`widget-cache:v2:notes` cache and immutable staged inputs. That first commit waits for migration
inputs to be resolved; a pending startup transfer resumes when account discovery settles, even
when an existing account target means no reload was needed. After cutover, those old keys remain
untouched as recovery inputs, but later old-client writes cannot shadow committed note state.
An unreadable checkpoint, source or journal fails closed. A rejected journal write rejects the
edit; a failed checkpoint leaves the admitted journal recoverable across reloads. Admission
stops at 256 visible pending records (1 MiB per edit). Concurrent admissions can exceed that soft
count limit and are still replayed and drained. The checkpoint has a 2 MiB limit; receipts cover
only extant records, not every tab ever opened. Receipt cleanup follows the successful checkpoint
write, and failed cleanup can retry without replay.

A verified note checkpoint also writes an account-bound `notes:inputs-consumed:v1` fence. It
closes the old input channel across logout, so an acknowledged, purged and server-pruned note
cannot return from retained migration sources. The fence keeps a continuation of only the
initial imported notes still awaiting acknowledgement, using their full merged current values:
confirmed text, local links, trash/restore clocks and terminal deletion state. It never restores
the raw component that originally made a note dirty.
Those unfinished imports remain retryable across logout, even when other imported notes have
already been acknowledged and pruned. Later ordinary edits are not migration continuations.
The checkpoint records which notes still belong to this migration; for pre-field checkpoints,
their unsaved revisions are conservatively treated as unfinished imports on upgrade.

Note checkpoints and journals carry the account-space revocation generation. Logout advances it
under the gate, repairs the input fence from the verified checkpoint, then clears checkpoint and
journals while retaining the fence. If the fence write fails, the revoked checkpoint remains as
consumption proof and a continuation of unfinished imports for the next generation; the old
source channel stays closed. A failed first checkpoint creates no fence and its authorized
source can still retry. A non-gated admission paused before its
native write may leave an old-generation physical record after cleanup, but it cannot replay in
the new generation or another account. If cleanup itself fails, the retained data stays in that
account's namespace. Visitor transfer reads the current checkpoint plus admitted journals, so an
edit survives sign-in even if its visitor tab closed before checkpointing. Ownership checks inspect
stage evidence even when an older global claim exists; a claim cannot override a later explicit
owner.
At canonical cutover the ordinary account value takes precedence over its staged input;
the canonical write re-reads these inputs inside the storage gate. Conflicting snapshots or
ambiguous prepared copies stay unresolved. Startup does not save a default window layout while
migration is unresolved. Other legacy stores retain their existing copy behavior and provenance
checks; their ordinary writes do not participate in this widget transaction protocol. Separate
account-scoped copy receipts (up to 256 entries and 1 MiB per source snapshot, retained across
logout) preserve later local edits and server metadata on retries for those other stores. An older
partial copy without a receipt can recover when its synced value matches despite changed metadata.
An unresolved widget transfer
or startup migration blocks canonical cutover rather than replacing its source with an empty
envelope, including failures before an intent could be written. Visitor transfers record their
source and the account target observed at admission; a copied value or preexisting target is
verified before clearing the intent. An older unbound visitor intent can retry only if no account
target exists; an existing target stays unresolved for explicit recovery. After a transient storage
failure, reloading retries the retained source and intent. A successful
older-marker import reloads the page once so every store reads the claimed account space. A visitor
cannot import a source marked as belonging to an account.
Canonical and journal reads distinguish inaccessible storage from absent keys. Legacy inputs
are read again at hydration, so a transient read failure cannot become an empty cutover. Failed
hydration reads retry with bounded backoff while preserving the existing data and journals. The
actual serialized merge read is strict as well; a failed read cannot be treated as an absent state.

Writers store patches rather than stale whole views and never erase another writer's log.
A late tab or reload cannot reapply an already consumed edit or resurrect a consumed addition.
A pending addition remapped around a remote tombstone stores a writer-local original-to-target
identity in the envelope. Later moves/removals use that same target across replay passes and
reloads; remapped removals beat stale geometry. Original gesture stamps prevent delayed replay
from gaining a new wall-clock time. Ordinary per-config ordering remains unchanged.
The log admits at most 1,024 pending operations and replay processes at most 1,024 per pass;
canonical receipts retain up to 256 writers and 1,024 placement identity mappings.
Receipts/mappings are never evicted to admit another operation: capacity or conflicting identity
errors preserve durable data and pending operations for recovery.
The one-time import preserves IDs, note identities, counters, geometry, overlap, stacking and
removals from legacy config/placements/installations and desktop/mobile layouts. Legacy records
remain intact for older clients; later legacy writes cannot overwrite canonical state or resurrect
removed widgets. Browser source authority still requires this device's store UUID.

Malformed installation metadata stays unavailable until an explicit verified activation repairs it;
it never selects a default, including records with missing, zero, negative or nonnumeric
generations. Invalid generations rank below a verified repair; ties merge deterministically.
Unknown records remain in the envelope and its byte budget.
Hidden/mobile/minimized, unavailable source/runtime and unknown newer widget kinds never imply
removal. Only an explicit close records a placement tombstone. Width/content-height sizing,
regular-window two-axis sizing and the under-720-pixel hide rule stay unchanged. Previous revision
recovery checks the current generation and active source/digest identity, rejecting conflicting
newer installations; it never restores older config, placement or note contents. Same-revision
activation retries reconcile idempotently. Config counters continue past known remote counters,
and installation activation budgets the complete envelope rather than just package bytes
(480 KiB, at most twelve new installation records; existing records remain editable).

**Staged gaps.** Calendar link/unlink and backlinks remain in the trusted menu/Notebook. Inline
Sticky calendar chips and a narrow package calendar operation are still staged. TypeScript/TSX,
source-defined test execution, broader catalog, executable iframe comparison, conflict UI and
ClientCalls-based agent source authoring remain the next milestone. Agent browser writes have
not been broadened. This milestone completes six built-in packages and canonical cutover; it is
not the final platform release.

`pnpm check:widget-packages` checks verifier/digest/VM attacks and native transaction rules.
`pnpm check:widget-packages-ui` uses scratch data, synthetic accounts and muted Chromium to prove
clone/Xed edit/build/mock/activate/recover, native input/IME/undo, stale writes, revocation, weather
place selection and mobile preservation. `pnpm check:widget-lifecycle` uses fake clocks for
scheduler fairness/rate limiting/cancellation and forecast age/refresh, plus note paging/edit
bounds and stale revision fixtures. `pnpm check:widget-review-ui` exercises the seven review
regressions with synthetic accounts and muted Chromium. Existing widget sync/layout tests cover canonical and legacy fixtures.
`pnpm check:widget-builtins` executes all six sources and resource-descriptor attack fixtures.
`pnpm check:widget-builtins-ui` exercises synthetic six-package behavior, source editing in Xed,
build/mock/activate/recover, action grants, private projections, paging, hidden read cancellation,
unavailable sources, mobile preservation and explicit removals. `pnpm check:widget-review1-ui` adds real two-tab consumed-journal/reload checks,
missing-generation repair and shared task-owner hide/close/revocation/logout regressions.
`pnpm check:widget-review2-ui` pauses native writes in three real tabs, then checks journal
consumption, later edits, server acknowledgements, remote adoption/storage events, overlapping
push ownership, remap move/removal/reload, missing Web Locks, denied IndexedDB/localStorage,
retry/deferred account transfer, cookie account switch and queued logout cleanup.
`pnpm check:widget-canonical` checks old/new clients, complete/missing/failed hydration, offline edits, CAS conflicts, deterministic
merges, config counters, placement tombstones, guests and storage denial. `pnpm check:widget-weather-lifecycle` delays `/api/me` and forecast replies to
check hydration, same-identity renders, runtime changes, grant revocation/re-grant and account
authority loss/recovery, including stale cancellation. Lifecycle VM tests also exercise checklist
prefixes at byte boundaries, oversized single lines and exact original edit offsets. Live Seafile and non-Chromium browsers remain
unverified. Storage denial above is synthetic, including browser API denial before app boot.
None of the staged migration/platform gaps above are marked complete.

### Weather

The **Weather** app ([`src/apps/Weather.tsx`](src/apps/Weather.tsx), with its parts in
[`src/apps/weather/`](src/apps/weather)) is a forecast dashboard: current conditions, the next hour
of precipitation, the coming hours (temperature, precipitation or wind), a 10-day outlook, and tiles
for UV, sunrise and sunset, wind, precipitation, feels like, humidity, pressure, visibility, the
moon, an animated precipitation radar and air quality. A strip at the top of the window switches
location and refreshes. On a wide window the tiles sit in a grid; on a tablet the 10-day list sits
beside the map; on a phone or a narrow pane they stack. It uses the same Open-Meteo fetch as the
widget ([`src/data/weather.ts`](src/data/weather.ts)), called from the browser with no API key:
current conditions, every hour of the 10 days (temperature, feels like, precipitation and its
chance, wind, gusts and direction, UV, humidity, dew point, pressure, visibility, cloud cover),
15-minute precipitation for three hours, and hourly air quality (European AQI, PM2.5, PM10, ozone,
NO₂) a few days ahead.

**Looks.** Behind the cards the sky follows the current conditions, mixed from the theme's palette
(deep in a dark theme, pale in a light one): drifting clouds, slanted rain, falling snow, twinkling
stars and a moon glow at night, a lightning flicker in a storm, a slow sun glow on a clear day. The
cards are layered glass with a soft shadow, rise in one after another, and lift on hover; the
weather icons move a little, numbers count up, and the tiles carry small drawn-in sparklines (UV,
precipitation, feels like, humidity, visibility, air quality), a swaying wind needle and a sun on
its arc. All of it is CSS animation on transform and opacity (no frame loop, no React renders), and
with *reduce motion* set in the system everything stands still.

**Details.** Every card opens a detail with one shared interactive chart
([`weather/Chart.tsx`](src/apps/weather/Chart.tsx), plain SVG): hover with a mouse or drag with a
finger or pen along it and a crosshair, a tooltip with every series and the readout above follow
that point; the handle under the axis drags too, and arrow keys, Page Up/Down, Home and End step
through it when it has focus. What each shows: *hourly* temperature and feels like, precipitation
amount and chance, or wind and gusts with direction arrows (switchable in the detail); *10 days*
highs and lows as a band with the chance of precipitation, and a button into that day; *a day* its
hours, with previous and next day; *next hour* three hours in 15-minute bars; *UV* by hour over
the UV bands, with advice for the hour; *sun* a sun you drag through the day along its path (time,
time to sunset or sunrise) and the daylight over 10 days; *wind* a compass that turns with the
scrubbed hour; *precipitation* the next 24 hours or 10 days; *feels like*, *humidity* (with dew
point and how muggy it feels), *pressure* (the gauge follows, with the trend) and *visibility*
(with cloud cover) by hour; *moon* 30 days of illumination plus a phase calendar to tap through;
*air quality* the AQI by hour over its bands with the pollutants for that hour.

**Radar** ([`weather/Radar.tsx`](src/apps/weather/Radar.tsx)). The map card is a quiet gray canvas
(Esri's dark canvas in a dark theme, the light canvas in light mode) with
[RainViewer](https://www.rainviewer.com/)'s frames on top: the last two hours of scans, and its
nowcast frames when it publishes them (it publishes none at the moment; the timeline then ends at
the latest scan and says so). Each frame is its own stacked layer, loaded up front, so the loop and
scrubbing only crossfade between layers. Radar tiles are 512 px from one zoom level down, a quarter
of the requests. The card loops by itself while it is on screen and the page is visible, showing the
frame's time; tap it for the big map: play and pause, a timeline to drag (past and forecast drawn
differently, a *Now* mark, local time with "40 min ago" or "+30 min"), three speeds, drag to pan,
zoom buttons or the wheel, and a button back to the place. If RainViewer does not answer, the canvas
stays and the map says the radar is unavailable; the rest of the forecast is unaffected. The line at
the bottom of the page credits Open-Meteo, RainViewer, and the basemap (Esri, HERE, Garmin and
[OpenStreetMap](https://www.openstreetmap.org/copyright)). Saved cities and units sync with your
account; the browser's own location stays on that device. Open it from All apps, Spotlight, the
dock, `weather` in the terminal, or from the weather widget.

### Changelog

The **Changelog** app ([`src/apps/Changelog.tsx`](src/apps/Changelog.tsx)) lists MvL OS GitHub
releases (`MvL OS X.Y.Z`) with their notes rendered as Markdown. It loads them through the site's
cached `/api/git/…/releases` proxy ([`server/github.ts`](server/github.ts)), falling back to the
public GitHub API when that proxy is absent. Open it from All apps, Spotlight, the dock, or
`open changelog` in the terminal.

The terminal's `changelog` command ([`src/terminal/commands.ts`](src/terminal/commands.ts)) prints
the same releases as scrollable coloured text (`changelog`, `changelog 3`, `changelog 1.80.0`).

### About

The **About** app ([`src/apps/About.tsx`](src/apps/About.tsx)) is the terminal's `fastfetch` laid
out to read: the logo and wordmark on one side, and on the other what this build is and what the
browser will say about the machine it runs on. MvL OS itself: the version, whether it is the latest
release, the build with its commit and date, the host, how long this session has been open, who is
signed in, the theme and dock mode, how many windows are open, and whether this is a `/play` page.
Then the browser and its engine; the screen, pixel ratio, colour depth, viewport and pointer type;
CPU cores, memory and how much storage the site uses; and the network (online or offline, kept
current while the app is open), the connection, the language and the time zone with its offset.
Whatever the browser does not tell a page says so plainly instead of guessing. **Copy summary**
puts the same facts on the clipboard as a plain-text block, and the buttons below it open the
Changelog, the source code and the releases on GitHub. It is also a phone-friendly read: one
column, no horizontal scrolling. Open it from the MvL OS menu or the desktop's menu (*About this
system*), All apps, Spotlight, or `open about` in the terminal.

The framework lives in [`src/widgets`](src/widgets). A widget is one `WidgetDef`
([`types.ts`](src/widgets/types.ts)): a name, a glyph, a size, its component, and optional hooks
for its frame colours and tilt (`useFrame`), its own menu items (`useMenu`) and how a new one is
made (`create`). List it in [`registry.tsx`](src/widgets/registry.tsx) and it gets the frame,
dragging, the menus and an *Add widget* entry everywhere. Per-widget settings go through
[`config.ts`](src/widgets/config.ts) (`useWidgetConfig` / `setWidgetConfig`), which syncs like
notes. Which widgets are on the desktop, and where, is a set of its own
([`src/os/widgetPlaces.ts`](src/os/widgetPlaces.ts), the placements projection of `widgets:state:v2`), not part of the
window layout: signed in, another browser or device shows the same widgets (same ids, so their
settings apply too), and adding, moving, minimizing or removing one shows up elsewhere on the next
pull (a refresh, or coming back to the tab). The set merges by widget id, the latest change to
each widget winning, so two browsers (or two tabs of one) adding widgets at the same time both
keep theirs. A change counts on from the one it changes, so a device whose clock runs behind still
wins with a later change. Taking one off is final: its entry's key goes into a list of removed
keys, kept for good, so a browser or an old saved layout that still has the widget can't bring it
back (a key is about 9 bytes, so 20,000 removals are under 200 KB). Putting a sticky back after
taking it off makes a new entry with a key of its own. `pnpm check:widgets-sync` checks
these rules in memory. `pnpm check:widgets-sync-ui` checks migration,
cross-device display, phone layout and delayed sticky contents in muted Chromium with scratch
accounts and data; it starts and stops its own server.
A big screen puts a widget where it was put on the screen it was put on, and shows its **share of
the room it can travel** on this one: the position is worked out as `(x - minX) / (maxX - minX)` and
the same for y, with the range taken from the widget's real (fitted) width, the top bar, the dock
and the rotated grip ([`projectWidget` and `widgetBounds` in `widgetLayout.ts`](src/os/widgetLayout.ts)),
in page pixels, so the UI scale counts like any other resize. A widget exactly in the middle stays
in the middle, one at an edge stays at that edge, in a browser resized live, after a reload and
after a UI scale change alike. The place that is saved never changes by resizing: what is shown is
worked out again from it every time (asking for the first size back gives it back exactly, through
any number of sizes), nothing is written (no sync traffic) and a collision nudge is only drawn. Only
a drag or a resize by hand saves a new place, tagged with the screen it was made on (`vw`/`vh`); an
edit that is not a move (minimizing, say) keeps the screen the place was put on. A place from an
older save that does not know its screen is used as it is and only kept on screen, not guessed; a
screen with no room to travel (a widget wider than the page, a tiny window) carries no share, so the
widget is kept on screen and the share comes back when there is room. A desktop widget with
nothing in its way is drawn exactly where it is; only a colliding one looks for a free cell on the
lattice. Notes in the window layout carry no screen, so they are only kept on screen.
`pnpm check:widget-geometry` (pure) and `pnpm check:widget-resize` (muted Chromium) check centre,
edges, shrink and expand, reload, UI scale, collisions and explicit drags. A widget
added on a phone gets the usual spot for a new widget there. Phones initially inherit the existing widgets. Their first addition, removal, minimization or
move saves an independent mobile set (`widgets:placed:mobile`). If account hydration is still
pending, edits remain optimistic and the first snapshot waits for canonical hydration, then
applies those edits to the complete inherited set. Desktop selection and positions
stay intact. An intentionally empty mobile set stays empty. Both sets follow the account and
merge entries independently. Until that first edit, desktop changes still appear on mobile.

Settings → Appearance → **Keep widgets from overlapping** is on by default, per browser.
Desktop widgets reserve their measured content, tape and slanted corners on a shared 20 px desktop
lattice. They reflow when the screen shrinks; when they cannot fit, the desktop scrolls vertically
instead of piling them on top of one another. Icons use 100 × 120 px cells on the same lattice,
avoid visible widgets, and also overflow downwards. Names show up to three lines within each
cell; the full name remains in the tooltip and accessible name. Shift+Arrow moves a selected icon.
Explicit icon and widget moves retain their row in the scrollable overflow area. Marquee selection
uses the same content coordinates, so enclosing visible icons works after scrolling.
On desktop, turning avoidance off preserves manual widget overlaps; icons still avoid their rectangles.
Automatic fitting never overwrites synced preferred widget positions. The last manually moved
widget retains local priority, separately for each account, including after reload.

**Phone home screens.** The phone home is a row of fixed pages that you swipe sideways
([`src/os/homePages.ts`](src/os/homePages.ts), [`src/os/homePager.ts`](src/os/homePager.ts),
[`src/os/HomePager.tsx`](src/os/HomePager.tsx)); it never scrolls down. The browser's own
horizontal scrolling with snapping turns the pages, so a swipe works from anywhere (an icon, a
widget, empty space) and an app's own scrolling (a widget's body, a list) keeps vertical moves.
Android's edge gestures are not taken: nothing listens at the screen edge except while you carry
something. Small dots above the dock show the pages (named *Page 2 of 3*, the current one marked,
44 px-wide targets); a pencil next to them opens **Edit home screen**, as does the empty home's long
press menu.

The pages use all the room above the dots. What is kept free at the bottom is measured, not
guessed ([`src/os/bottomReserve.ts`](src/os/bottomReserve.ts)): the dock's real height and its distance
from the edge (which includes a phone's safe area and follows the dock's size and the UI scale), the
28 px pill of the dots 6 px above it (their buttons keep a 40 px tap target, reaching 6 px over the
pill's edges), and 6 px to the lowest row. The lowest row of icons needs only its 112 px icon, not the
8 px gap below it. Nothing else is reserved; nothing scrolls down. A change of dock, screen,
rotation or UI scale only re-lays out what is shown: the saved places are not rewritten. On the
desktop the same measurement replaces the fixed 100 px below the icons (4 px above the dock, or 4 px
when the dock always hides and there is a mouse).

- **Lift and move.** Hold an icon or a widget's top strip still for about 0.4 s (a buzz): it lifts,
  the page stops following the finger and the item does. Hold it at the left or right edge for half
  a second and the screen turns to the next page (on the last page, if it holds something, a new
  one is made). Let go, and it takes the nearest free cell there; nothing swaps, nothing else
  moves, nothing overlaps, and an item never hangs between two pages. A lift never opens a menu.
- **Two holds for the menu.** Lift the item, let go without dragging, then hold the same item again
  within 3 seconds (`SECOND_HOLD_MS` in [`ContextMenu.tsx`](src/os/ContextMenu.tsx)): its menu opens
  once, with a second buzz where the device has a vibration motor (best effort: iOS Safari has none, and
  nothing is promised there). The menu has **Move to page** (the alternative to dragging) and, for
  widgets, Move up, down and to top. The wait starts over when the second hold takes too long, the
  finger moves or is cancelled, a second finger joins, another item or empty space is touched, or
  the first hold was dragged and dropped. A drag or drop never opens a menu, and neither does the
  browser's own long-press menu for a held finger (it is dropped for these items). The same menu is
  one right-click, or the keyboard's context-menu key / Shift+F10 on the focused icon, away; and
  with *Edit home screen* open the hint under the dots says how to reach it.
- **Edit mode** has *Add page*, *Remove page* and *Done*. Only an empty page can be removed (the
  button says so); later pages move down one and nothing is deleted. At most 12 pages. Back leaves
  the editor.
- **Older homes** (one tall page, icons with rows below the screen, widgets in a long column) are
  cut into pages when shown, by row and by the height the widget was saved at, without saving
  anything: until you change something, the old data is untouched and every device keeps showing it.
  The first page change or removal saves explicit page and cell for what it touches (icons: `page`
  in `mobilePositions`; widgets: `page` in the independent mobile set; the number of pages:
  `mobilePages` in the desktop state). The desktop layouts are never changed by any of this.
  Turning the phone or a smaller screen keeps every item on its page (a widget's `x` counts the
  page, 1000 px per page); one that no longer fits goes to the next page with room and comes back
  when the screen is big enough again (the saved place is not rewritten).
- With **Notes and widgets** put away (Settings → Windows) the home shows icons only, on the
  same pages; icons keep clear of their widgets' places either way, so nothing moves when they come
  back.
- With storage blocked the pages and placements work until the page closes.

Mobile icon positions save separately in the account's desktop state and initially inherit
existing positions. Widgets move in both axes on the same snapped grid (20 px) and their mobile
coordinates save independently. Old mobile column layouts migrate in their saved order to
pages without saving automatic positions or changing the desktop. The first manual mobile edit
freezes those initial rows in the independent mobile set, so later removals cannot change
untouched widgets' starting coordinates on reload.
`pnpm check:home-hold` covers the two-hold menu (single hold: no menu; second hold: exactly one;
moved, cancelled, expired, two-finger and other-item sequences start over; drag and drop never open
one; right-click and keyboard menus) and the bottom edge (lowest row clear of dots and dock on short,
tall and landscape phones, UI scales, a safe area and a taller dock). `pnpm check:home-pages` (pure layout, migration, drops), `pnpm check:mobile-home` (real touch in a
muted phone-sized Chromium: swipes, long press, dragging between pages, dots, edit mode, dock cap,
Back, resize, blocked storage, desktop) and `pnpm check:desktop-layout` (crowded placement, independent
mobile coordinates, reload and migration, touch widget and icon moves, app control reachability) cover this.
Browser emulation is not a physical phone: gesture feel and Android's system gestures still need a real device.

Widgets stay through *Start over* and a reboot, and show whatever Settings → Windows starts the desktop with. Widgets kept in a window
layout by an earlier release move into the canonical set during the one-time, complete account
hydration import (unless placements have newer entries or removal tombstones). After cutover,
later legacy window-layout writes are never imported again. Migrated coordinates have an
unknown-screen marker: they are shown as stored and clamped to fit, without scaling or assigning
a default spot. Equal change counters prefer a desktop-width source (at least 720 px), then the
larger width, then a deterministic tie-break. The width of the importing browser is only a
migration preference, not the original screen size. A missing sticky note stays hidden locally
while its contents sync; arriving contents reveal it again. Only a user close or a known trash
or purge removes its widget entry. Visitors keep their widgets in this browser;
ones placed before signing in join the account's.
Widgets stack with the windows: adding one or clicking it brings it in front, clicking a window
brings that in front of it. That order survives a reload: the window layout keeps a mark for each
widget (only its id) among the windows, so the stacking follows the account like the windows do.
A widget that shows without a mark (one put there on a phone or by an older release, or arriving
from the set before the layout) goes behind the windows instead of jumping in front; showing it
saves nothing. `PORT=5294 pnpm check:widget-stacking` checks this signed out and signed in, in
muted Chromium with a scratch account and data; it starts and stops its own server.

## Touch screens

On a phone or tablet, **holding a finger still for half a second is a right-click**, everywhere
in the OS: the desktop, its icons, the dock, title bars, notes and widgets, Files, the Agents
sidebar, the calendar, Spotlight results and the rest open the same menu a mouse gets, with a short
buzz ([`installTouchContextMenu`](src/os/ContextMenu.tsx)). Moving the finger first (scrolling
what is under it, dragging a window or an icon) or adding a second one is not a long press, and the tap that would
follow the lift is dropped once a menu opened. Text fields keep the browser's own long press
(selection, paste), and so do places with a long press of their own: Empires At War, Minesweeper's
flags, held game buttons and game canvases. Anything else can opt out with `data-no-touch-menu`.
On coarse pointers the menu's items are taller, and the OS chrome (bar, dock, title bars, sidebars)
does not select its labels or show the browser's callout (see *Selecting text* above).

On phones, notes, phone-compatible widgets and icons sit on fixed home screens you swipe sideways
(see *Phone home screens* above). Hold a note or widget's top strip, or an icon, until it lifts, then
drag it, to the screen edge to change page; let go and hold again for *Move to page*, *Move up*,
*Move down* and *Move to top*. Widget selection and grid coordinates belong to the independent synced mobile
set; desktop placement stays intact.

The MvL OS menu (top left) opens the About app (*About this system*), Settings, and the Changelog
(*Release notes*), and reboots or shuts down. Putting the notes and widgets away to see the desktop
itself is Settings → Windows → *Notes and widgets* under *Right now* (per browser; adding a note
brings them back). On a phone, this leaves the icons on the home screens: tap one to open it, long-press for its menu.

Dragging works with a finger too: drag a desktop icon directly, or hold a row in Files still
until it lifts with a buzz, then move it, to
the same places a mouse drags to. Items that lift (phone icons, phone widgets, Files rows) take
two holds for their menu, so it never opens on top of a drag: hold to lift, let go, hold the same
item again within 3 seconds (see *Phone home screens*). Everything else keeps the single long press.

On phones and touch devices, **Maximize** fills all four edges, including after rotation.
The title bar, OS bar and dock disappear, with no window border, margin or shadow. Notch and
home-indicator space is padding inside the window; the on-screen keyboard reduces its visible
height. Tap **Restore size** at the top right to return to the previous window layout. The
window's saved geometry is retained, including when returning to a larger screen.

While a maximized window is on screen, on any screen size, the notes and widgets are hidden
outright rather than left behind it ([`Shell.tsx`](src/os/Shell.tsx), `.desk-scroll.is-covered`).
Their stacking order alone can't promise that: a widget shown later, or brought back with a
restored session, lands above the window, and on iOS the window follows the visible area while the
keyboard and its formatting bar slide in, so for a moment the desk behind it shows. They keep their
place, and come back when the window is restored, minimized or closed.

**Settings → Windows → Touch screens → Open new windows maximized** (only shown on a phone or a
touch screen) makes every app window opened from then on start maximized
([`src/os/windowPrefs.ts`](src/os/windowPrefs.ts)). Notes and widgets are not affected, an app
whose window is already open just brings it forward as it is, and windows a session brings back
keep their saved state. It is off by default and kept per device (`mvlos.windows.openMaximized`);
with storage blocked it holds until the page closes.

With the on-screen keyboard open, windows end just above it, whether the browser lays the
keyboard over the page (iOS) or shrinks the page (Android, newer iOS). Text fields are at least
16px on touch screens, and on iOS the page has a maximum scale of 1, so focusing a field never
zooms the page in; double-tap zoom is off everywhere. Pinch zoom still works.

The terminal's prompt field is the one exception to "the same size as the text around it": it keeps
its 16px for iOS but is scaled down (a CSS transform, which iOS does not look at) to the terminal's
text size, so a typed character is 1ch wide there as everywhere in the terminal and the block
cursor, which is drawn at 1ch steps, sits on the cell the caret is in (`--t-k` in
[`src/styles.css`](src/styles.css), set by `Terminal.tsx`). Before, the 16px text was wider than the
13px cursor steps and the cursor drifted over the typed letters.

### Swiping in from the left edge

Apps that put a sidebar away on a phone show it again with a swipe in from the left edge: Files'
places and Zed's project panel in any browser (from a strip just inside the edge, clear of the
phone's own back gesture), and the Agents page's thread drawer too. In a browser the very edge
stays the browser's or the phone's Back.

In the native apps (`mobile/`: MvL OS on-device and cloud, MvL Agents on Android and iOS) the edge
belongs to the page, as in a native app ([`src/os/useEdgeSwipe.ts`](src/os/useEdgeSwipe.ts)): a
swipe in from it opens the drawer of what is on screen. That is the focused window's (Files'
places, Zed's project panel, the Calendar sidebar, Mail's mailboxes, or from a conversation its
list, the Notebook's and a narrow Agents window's list) or the Agents page's thread drawer. A drawer
that is already open stays open (swipe left to close Files', Zed's and the Agents page's).
Where there is no drawer it is Back: the Agents page goes back a step, and in MvL OS an app window
goes back in itself or leaves to the home screen, while on a home screen the pages' own swipe has
it. A menu or dialog on top closes first, as with Back. A swipe that starts on a canvas (games,
drawings) is left alone; anything else can opt out with `data-no-edge-swipe`. Apps register with `useSideDrawer(pid, …)`
(or `useEdgeSwipe(ref, { pid, … })` for a drawer that also swipes closed).

- **iOS (MvL Agents):** WebKit's back and forward swipe is switched off
  (`allowsBackForwardNavigationGestures = false`), so the whole left edge reaches the page. Going
  back is the drawer's and the page's own buttons, or the edge swipe where there is no drawer.
- **Android:** gesture navigation's back swipe can't be taken over, only kept out of a part of the
  edge: the app reserves one band of 200dp (Android's limit per edge) around the middle of the left
  edge (`View.setSystemGestureExclusionRects`, `mobile/android/…/EdgeSwipe.java`). Swiping in there
  opens the drawer; above and below it, and from the right edge, the system's back gesture works as
  before, and so do 3-button and hardware Back. The band is reserved whatever the page shows (the
  page tells the native side nothing), which is why the page does Back itself where it has no
  drawer. Before Android 10 there is nothing to reserve and the system's Back stays.
- **Plain browsers and the installed web app** are unchanged, apart from the Agents page's drawer
  also opening from the strip inside the edge, as Files' and Zed's did.

`pnpm check:edge-swipe` tries this at 390×844 with touch in headless Chromium, with and without a
native app's user agent (Notebook back to its list, Files' drawer, Back from About, and the
browser's edge left alone). The native sides (WebKit's swipe, Android's reserved band) need a
device.

## Games

The Games app ([`src/apps/games/Games.tsx`](src/apps/games/Games.tsx)) is a games library: a shelf
of covers, with the game you played last (or, before you have played anything, Empires At War) laid
out large above it, and a search and two filters (*Played*, *Starred*) over both
([`Library.tsx`](src/apps/games/Library.tsx)). Picking a game opens it in a window of its own,
titled with the game's name and grouped under Games in the dock. Each game has one window; picking
it again (in the library, Spotlight, Launchpad, or `games tetris` and `./tetris.game` in the
terminal) brings that window forward.

Artifacts installed as apps and marked as games ([Artifacts](#artifacts)) stand after the built-in
ones in *All* and in search, with their own icon for a cover, and open in their own window with
their own dock item. They have no `/play` page, star or *Played* entry.

A cover is drawn, not downloaded ([`covers.tsx`](src/apps/games/covers.tsx)): plain shapes over the
game's own colour, so it costs nothing, takes the theme's colours and still reads at 130px wide. A
game without a drawing falls back to its emoji. What you played and what you starred are two small
lists in this browser ([`prefs.ts`](src/apps/games/prefs.ts), `mvlos.games.recent` and
`mvlos.games.favourites`): opening a game, in the OS or on its page of its own, puts it first, and
the star sits on every cover and on the large one.

On a phone the shelf comes three covers to a row, stars and filters grow to finger size, and the
large cover gives up its poster on the smallest screens so its words fit; a phone on its side gets
a shorter one. Tapping a cover opens the game, and holding it gives the same menu a right-click
does.

A game in progress belongs to its window. Closing the window ends the game, and opening it again
starts at its main menu. A page reload keeps the window, so the game carries on where it was:
every game window has a session id (saved with the window layout), and what a game keeps to
resume (Empires At War's battle snapshots, the campaign it had open, being in multiplayer) is
stored under it ([`session.ts`](src/apps/games/session.ts)) and removed when the window closes. At
startup, anything kept for a window that no longer exists is removed too.

Save games stay until you delete them: Empires At War's Galactic conquest campaigns (they save into
their slot as you play; load them from Galactic conquest → Load game), its saved skirmishes (see
"Empires At War saving and loading"), Gladiator's careers, high scores and settings. A campaign battle cut off by closing the window waits in the loaded campaign,
to be fought again from the start.

### Direct links: games without MvL OS

Every game also has a page of its own at **`/play/<game>`** (`/play/tetris`, `/play/pacman`,
`/play/minecraft`, `/play/snake`, `/play/minesweeper`, `/play/pool`, `/play/gladiator`,
`/play/empires`, `/play/breakout`; the ids are in
[`src/apps/games/catalog.ts`](src/apps/games/catalog.ts)): just the game, filling the browser
window, with no boot log, desktop, top bar or dock ([`src/os/playMode.ts`](src/os/playMode.ts),
[`Play.tsx`](src/apps/games/Play.tsx)). The game bar slides in at the top edge (or with the
handle on a touch screen) with the browser's real fullscreen, a link to the list and one back to
MvL OS. **`/play`** is the same library, with each cover a link to that game's page; a link to a
game that doesn't exist lands there with a note.
The server gives each page the game's title and description for link previews
([`server/index.ts`](server/index.ts)).

These pages have a document of their own, [`play.html`](play.html) with
[`src/play.tsx`](src/play.tsx), so a game's link doesn't download the desktop (about 250 KB before the
game instead of 1 MB). The build stops if anything the page imports brings the desktop's shell in
([`vite.play.ts`](vite.play.ts)). Its **loading screen** is in the HTML itself and shows before any script
arrives: the game's name and colour, its title art once that is in, and a bar that follows the files
as they arrive, by size, estimating between them. Everything the game needs is asked for at once.
It goes when the game is on the page; if the page's own code can't be downloaded it says so, with
**Try again**. In development the bar goes by the number of modules, out of as many as last time.
The offline worker is only installed once the game is up, and a first visit no longer reloads when
that worker takes over.

The game window's menu (⋯ or right-click) and a right-click on a cover in the library have **Copy
direct link** and **Open without MvL OS**.

Saves, settings and high scores are the same ones the OS uses (same site, same browser storage), so
progress carries over both ways, and signing in from Gladiator comes back to the game's page.
Multiplayer works the same. The game in progress belongs to the browser tab instead of a window: a
reload carries on where it was, closing the tab ends it.

## Empires At War factions

Three factions: the **Republic** (`republic`, unit ids `r-…`), the **Confederacy** (`droid`, ids
`d-…`: the id stays `droid` so saves and multiplayer keep working) and the **Swarm** (`swarm`, ids
`s-…`), a bio-mechanical hive. All three are playable in skirmishes, multiplayer, Galactic
conquest and the Codex. They form a soft triangle, each pairing close to even (about 45-55% in the
AI tournament): the Confederacy's alpha strikes and shield-breaking edge out the Republic, the
Republic's shields and turbolasers edge out the Swarm, and the Swarm's numbers and regrowth wear
down the Confederacy's thin shields.

- **Republic**: tough, shielded warships with strong repair; fewer ships, each worth more. Its
  frigate-tier ships are the Warden frigate and the Sentinel destroyer, a shield escort whose
  projector domes speed the shields of the fleet round it; its two flagships are the Sovereign
  dreadnought (heavy guns and a fighter wing) and the Resolute battleship, a command carrier with a
  flight deck of Lance squadrons and a fire-control aura.
- **Confederacy**: heavy guns that hit hard and early, missiles and the Breaker's spinal ion lance
  for shields, fast strike craft; thin shields and weaker repairs. Its two flagships are the
  Dominator dreadnought (carrier, Alpha strike) and the Tyrant battleship, whose fire-control aura
  makes the guns round it hit harder.
- **Swarm**: no shields anywhere (more hull instead), living hulls that grow back out of combat,
  cheap ships that hatch fast, the Leech corvette's drain aura, and broods of Stingers from its
  flagships and the fully grown Hive Nexus. Its frigate-tier ships are the Harvester frigate and
  the Impaler destroyer, a living spear that turns its whole body to aim a spinal tendril lance at
  big hulls; its two flagships are the Leviathan dreadnought, the gun flagship (heavy tendril lances
  and spore cannons, one slow brood), and the Broodmother carrier, which hatches broods of Stingers
  far faster and keeps four out, with weak guns of its own. Its mining platform's "Shield
  generator" upgrade is a Hardened carapace (more hull, faster regrowth), and its station takes no
  Shield core.

Everything that belongs to one faction is in files of its own, so the factions can be worked on
side by side without touching each other's:

- **Its data**, [`data/<faction>.ts`](src/apps/games/empires/data/): its ships, its Command Station
  at every level, its mining and defense platforms and yards, its research, its yards' sockets,
  berths and gantries, its warships' hardpoint layouts at their size, its Galactic conquest
  defense station (`orbital`: its levels and modules, see below), and how it looks and sounds
  outside its models (`info`: its name, colours, emblem, welding light, id prefix, its usual rival
  in Galactic conquest, and `names`: what it calls the shared things, see below). Its station's
  `stages` each carry the name it goes by at that level (Bastion Outpost … Citadel, Dominion
  Outpost … Fortress, Hive Seed … Hive Nexus), shown on the HUD's station card, the upgrade in the
  tech tree and the Codex's level picker. It is written in the types and helpers of
  [`data/kit.ts`](src/apps/games/empires/data/kit.ts); [`data.ts`](src/apps/games/empires/data.ts)
  merges the three into the tables the rest of the game reads (`UNITS`, `UNIT`, `TECHS`,
  `STATIONS`, `FACTIONS`, …), toughens, scales and sizes them, and holds what all factions share.
- **Its models**, [`models/<faction>/`](src/apps/games/empires/models/): `craft.ts` (strike
  craft, station, platforms), `warships.ts` (everything bigger, at its size), `base.ts` (engineers,
  yards and expansion modules), `orbital.ts` (its defense station, every level), `mounts.ts` (its
  turrets and modules), `palette.ts`, and `index.ts`,
  which lists its designs by unit id. [`models/index.ts`](src/apps/games/empires/models/index.ts)
  merges them; the geometry ([`kit.ts`](src/apps/games/empires/models/kit.ts)), the warship
  helpers ([`proto.ts`](src/apps/games/empires/models/proto.ts)), painting and break-ups are shared.

Code that once asked "Republic or droid?" looks the faction up instead (`FACTIONS[f].prefix`,
`unitOf`, `yardOf`, `wingOf`, the faction's palette and sounds), so a new faction needs no change
there.

**Faction mechanics** ([`sim.ts`](src/apps/games/empires/sim.ts), set on a unit type in its
faction's data; all off unless a unit sets them, and none draws a random number):

- `regrow` (`{ rate, delay }`): living hulls. Once `delay` seconds have passed since an enemy last
  hit it (or an asteroid field's rocks: flying through a field holds the regrowth off, so a living
  hull can't cross one for free), the hull grows back by `rate` of its full hull a second (0.02: 2%), as far as it can go.
  A station gets it from a level on (`StationPlan.regrow`, with `level`).
- `drain` (`{ radius, dps, heal, targets }`): the `targets` nearest enemies it sees within `radius`
  (nearest first, ties by unit id) lose `dps` hull points a second each, straight off the hull past
  shields; `heal` of what it took (0.5: half) mends our damaged ships within `radius`, shared
  evenly. The Leech bites 3 at once.
- `fireControl` (`{ radius, bonus }`): our ships within `radius` deal `bonus` more damage (0.15:
  15%); auras don't stack, the best counts.
- `shieldAura` (`{ radius, regen }`): a shield projector. Our ships within `radius`, itself
  included, recharge their shields `regen` faster (1: twice as fast; it multiplies on top of the
  rest, out-of-combat doubling included). Auras don't stack, the best counts; a ship with shield
  generators projects only while one of them stands (shoot the projectors off and it stops), and
  ships without shields gain nothing. The Republic's Sentinel destroyer carries one.
- A brood: a station launches strike craft as a flagship carrier does (`StationPlan.carrier`:
  `{ unit, every, max, level }`, from that level on), on a clock of its own beside its defense wing.
- A spinal gun (`spinal(weapon, degrees)` in data/kit.ts): fixed along the keel, it fires only
  within `degrees` either side of the nose, so the whole ship turns to aim it; its mount doesn't
  turn on the model. The Confederacy's Breaker and the Swarm's Impaler carry one.
- No shields: `shield: 0` with no shield generators works everywhere (the HUD shows no shield
  bar, ion barely scratches the hull, shield research does nothing).

Radii are written at the old battlefield scale and stretched like gun ranges (and spread out with
the fleet for the bigger hulls, as repair tenders are). `pnpm check:empires-mechanics` switches
each one on for a test unit and checks what it does, along with ships crossing an asteroid field (a
Swarm hull loses hull and doesn't regrow inside; shields wear at `FIELD_WEAR`), the drain's target
limit and the strike craft's toughness.

The battle shows them (render.ts, in each side's bolt and engine colours): a drain ship's tendrils
to the enemies it bites and heal sparks off the allies it mends, a fire-control ship's ring (and,
selected or up close, lines to what its ships fire on), a shield projector's faint ring and
shimmering links to the ships whose shields it is feeding, a pulsing glow on a living hull growing
back, a spinal gun's charge at its muzzle and its shot as a lance of light, and a Swarm brood
bursting from its sac. The Codex lists them as **Traits** (with "No shields" and carriers), and the
unit cards and their tips explain them (`traits` in
[`codexInfo.ts`](src/apps/games/empires/codexInfo.ts)).

**Research for the mechanics** (`TechEffect` in data/kit.ts, applied in sim.ts like the others, as
fractions): on the unit type a tech is `for`, `shieldDamage` (its guns hit shields that much
harder), `aura` (added to its fire-control bonus) and `auraRadius` (the reach of its fire-control
or shield-projector aura), `shieldAura` (added to its shield projector's `regen`), `regrow` (faster
regrowth) and `regrowDelay` (negative: a shorter wait), `drain` (its drain's dps), `drainHeal` and `drainTargets` (added to how many enemies it bites); on the
station, `fleetBuild` (every ship of the faction built that much faster, -0.1 for 10%, on top of
each ship's own `build` research), and `regrow`/`regrowDelay` there reach every living hull of the
side, ships and structures, on top of their own. The AI weighs them like the rest. The research
that uses them: the Confederacy's Shield breakers (Breaker, `shieldDamage`) and Fire-control net
(Tyrant, `aura` and `auraRadius`), the Republic's Projector arrays and Wide-field emitters
(Sentinel, `shieldAura` and `auraRadius`) and Fleet command (Resolute, `aura` and `auraRadius`), the Swarm's Rapid regrowth (Hive Nexus, for the whole Swarm), Swollen wombs (Broodmother, `regrow`),
Deeper tendrils (Leech, `drain`, `drainHeal` and one more target) and Hive surge (Hive Nexus, `fleetBuild`).

**Names per faction** (FactionInfo `names` in data/kit.ts): its guns by kind (`weapon`, the Codex's
weapon lists), turrets by the gun on them (`mount`), its other hardpoints (`part`), its mount looks
(`look`), its mining platform's upgrades (`site`) and its abilities (`ability`: the same ability
under its own name, so the Confederacy's `broadside` is Alpha strike, the Swarm's `tractor` Tendril
grip). Each falls back to the shared name; only the words change. `hpName` (icons.ts),
`weaponName` (codexInfo.ts), `abilityOf` and `siteUpgradeOf` (data.ts) look them up.

**Sound sets** ([`sound.ts`](src/apps/games/empires/sound.ts) `SET`, by faction id): the Republic's
clone crews and blasters; the Confederacy's machine-shop military (plasma guns, cannons with
clanking breeches, a command net of relays and servos, no droid chatter); the Swarm's living
ships (spit, wet pulses, spore thuds, acid hisses, chitters, and the groans of its big ships, which
also thud wetly when hit and tear rather than shear when they die). Each faction's crews answer in
their own voice (`VOICE`): the Republic's clipped, breathy radio syllables, the
Confederacy's command net (a sequence of relay clacks, with hull resonance under its big
ships), and the Swarm's chitter. Order rhythms and ship registers distinguish replies. Sprung
switches and overlapping chimes mark actions and progress. Two metal knocks warn of incoming fire.
Stations repeat the call over a pressure release. Losing a frigate, cruiser or capital ship triggers
a falling cascade, limited to once every 2.4 seconds. A blocked command snaps back like a latch.

Each weapon excites a pair of resonant chambers. Republic guns ring like struck wire, Confederacy
breeches slide shut and Swarm membranes flex. Light mounts vent quickly. Heavy mounts carry more
pressure and wider stereo reflections. The direct sound stays centred in the stereo image before panning.
Consecutive shots alternate takes. FactionInfo `sound.turbo` still tunes the heavy guns' pitch.
Shield hits ripple through resonant noise, hulls flex and large explosions break into secondary
blasts. Jump arrivals combine a low hull tone with higher pressure resonances. Each side
has its own jump charge and arrival. Battle heat brings up distant stereo rumble. The mixer
reserves space for jumps and ship losses in heavy fire. Settings → Sound test plays every
faction's set, including light weapons, jumps and abilities.

**Music** ([`music.ts`](src/apps/games/empires/music.ts), scores in
[`tracks.ts`](src/apps/games/empires/tracks.ts)): a menu fanfare, lobby arpeggios, and four tracks
each for skirmish (Opening moves, The long burn, Running silent, Grand fleet) and the galactic map
(Star charts, Homeworlds, Trade winds, Deep quiet), each with a combat or alarm layer of its own.
Six more play in both, for variety: each has a band and a groove of its own instead of the
orchestra (`Style`): Neon drift (synthwave), Choir of the void, Clockwork (plucked strings and
mallets), Last light (piano and flute), Drums of the rim, and Slipstream (electric piano, a little
behind the beat). A location plays its tracks in shuffled order, never the same one twice running.
Settings → Sound → Playlist shows what is playing, goes on to the next, and switches tracks off
(`empiresTracksOff`, kept in this browser); the last bar of one
takes the next one's closing chord and leans into its tempo. Each track has a theme played by staggered string and horn sections with
bow noise, breath and delayed vibrato. The score shares the stereo hall with battle sounds.
Each track is 32 bars with a contrasting bridge and reprise. Locations
crossfade. Combat heat and galaxy threats bring in drums and horn parts without restarting the
phrase. Alarms and endgame cues briefly lower the score. Sound test auditions every arrangement
and track (it stays on the one picked),
including the battle rumble with combat music.

**AI doctrine** (ai.ts `DOCTRINE`, on top of the admiral's profile): the Confederacy concentrates
its fire from further off and sends its fast warships round the flank of a goal where that is
clear, and strikes early: its first waves go out at 85% of the usual fleet value, and its quiet
start is 40% of its difficulty's (on Medium a minute rather than two and a half; Hard has none).
With the full quiet start it sat out the build-up and lost about two Medium battles in three, while
winning most on Hard. The Swarm leans to small, quickly built ships (and build-time research), in skirmishes and
Galactic conquest. Every side pulls living-hull ships back out of a wave to grow back, keeps drain
ships in among the enemy with its wave, values fire-control and spinal ships, values a shield
projector by how many warships it has and how much of their staying power is shields (and keeps it
with the fleet, never scouting or flanking). Every side has two flagships, a gun flagship and a
carrier/support one: the Republic's Sovereign and Resolute (carrier and fire-control aura), the
Confederacy's Dominator and Tyrant (fire-control aura), the Swarm's Leviathan and Broodmother
(carrier). A side settles on one only once it is really saving for a flagship (a fleet worth
guarding it, nothing attacking home, a Capital slip that could build it), not at the start of the
battle, drawn by what its fleet needs: the support flagship the bigger its own fleet and the more
strike craft the enemy flies, the gun flagship the more cruisers and flagships the enemy fields.
It keeps to that pick until the flagship is built, and settles afresh after losing it, so both
appear. A side without shields never orders a Shield core.

**For a faction's model files** (all additive, no shared file to change):

- *Level of detail*: `minPx` on a part or a detail (`Lod` in models/types.ts) paints it only once
  the whole hull (or mount) is at least that many device pixels across; see the top of
  [`models/paint.ts`](src/apps/games/empires/models/paint.ts) for thresholds.
- *Extra mount designs*: a faction's `mounts.ts` may export `extras: MountExtras` (functions of
  `broken`, by `MountExtra` name: torpedo, pd, triple, missileBox, strike, railgun, beam, quad,
  spore, acid, lance, bioturret, parasite, regen, engineSac, broodSac, spine). A hardpoint picks
  one with `look` in its data (or a model with its `mount` override); a faction without that
  design draws the nearest common one (`FALLBACK` in models/mounts.ts).
- *Part names*: a faction's `models/<faction>/index.ts` may give `partNames` ([prefix, name]
  pairs, longest prefix wins) or `partName(id, t)` on its `MODELS`; the Codex looks there before
  the shared names.

In Galactic conquest the player picks the enemy's side too (any other faction; by default its usual
rival). In the Rim Wars the Republic holds the west, the Confederacy the east and the Swarm the Deep
along the southern edge, two systems that are only there when the Swarm fights.

The multiplayer client and server check each other's `PROTOCOL` version
([`protocol.ts`](src/apps/games/empires/protocol.ts)) when a connection opens: a copy of the game
from another version would play another battle, so the server turns it away and the game asks for a
reload.

## Empires At War maps

Skirmishes and multiplayer battles are fought on fifteen hand-made maps
([`maps.ts`](src/apps/games/empires/maps.ts)) or on a generated one, for 2 to 6 players. Every
map is symmetric: everything is placed for one side and copied to the others, so every spawn gets
the same ore, beacons, terrain and lanes. The symmetries: `point` (two sides, turned half way
round), `quad` (four corners, mirrored both ways), `tri`, `penta` and `hex` (three, five and six
sides turned round the middle) and `tripair` (six: three pairs of mirror twins turned a third of
the way round). Teams are always two sides, so a six-spawn map plays 3v3, 2v4, 1v5, a duel with
empty spawns, or anything in between.

A map's size class goes by its area at the battlefield's scale (`mapSize` in `Menus.tsx`, in
millions of square units divided by `MAP_SCALE`²): **Small** under 30, **Medium** under 50,
**Large** under 90, **Huge** from 90.

| Map | Size | Spawns | The idea |
| --- | --- | --- | --- |
| Cinder Gate | Small | 2 | A tight duel over four ore, the middle beacon in a nebula |
| Hadrel Narrows | Small | 2 | An asteroid wall with two narrow gaps, a beacon in each, and a derelict in the wall |
| Tessaly Knot | Small | 3 | Walls between each pair of stations; every road runs through the one beacon in the middle |
| Kessar Belt | Medium | 2 | The classic duel: three beacons down the middle |
| Orvane Lanes | Medium | 2 | Three lanes split by long walls, open only at a crossroads in the middle |
| Twin Reefs | Medium | 4 | Four lean corners, reefs in every quarter |
| Ithra Archipelago | Medium | 4 | Four ore islands ringed by asteroids, each open towards its own corner |
| Trinity Rift | Large | 3 | Three stations round a contested core in a nebula |
| Shroud Expanse | Large | 3 | The richest ore in the clouds on the rim |
| Vanth Crossing | Large | 4 | Four corners, five beacons |
| Quintara Crown | Large | 5 | A crown of asteroids with a beacon in each gap, the richest ore inside |
| Serrat Halo | Large | 6 | A ring round a dead heart of asteroids; neighbours share the beacons between them |
| Velkar Core | Huge | 6 | A wide open field round a rich core ringed by six beacons |
| Draxis Spiral | Huge | 6 | Asteroid arms wound like a pinwheel: every road to the core curves past a neighbour |
| Tarsis Triad | Huge | 6 | Three pairs of twin stations sharing a beacon, three nebula fronts between the pairs |

The huge maps are laid out for a duel on opposite spawns as well as for 3v3: the empty spawns'
ore is there for the taking, and the beacons ring the middle rather than the stations. The
generator builds maps for 2 to 6 players (five and six turned round the middle, like three).

`pnpm empires:maps` plays the maps out with AI admirals, to see that a map is fair and that the AI
expands, fights and finishes on it: duels on spawns as far apart as the map has and battles with
every spawn taken (sides alternating round the map), each played from both sides. It reports how
many games ended and how long they took, how often each spawn's side won, and the ore, beacons,
expansions, ships and kills per admiral. `MAPS=hadrel,orvane pnpm empires:tournament` runs the AI
profile tournament on those maps instead of the two-spawn ones. With repairs slowed under fire (see
"Repair crews" below), hard AI-only battles mostly end (`pnpm empires:maps 60 3`: 99 of 156
within the hour, median 34 minutes; every spawn taken, 56 of 66), and duels on the small and
medium maps do too. Duels between equal hard admirals on the large and huge maps still mostly
run past an hour (Velkar and Draxis none of 6, Vanth, Quintara, Orvane and Tarsis 1, Serrat 2,
Ithra 3): both sides reach the fleet limit, two equal capped fleets trade evenly in the open
field, and the side that loses a fight builds its fleet again at home before the winner's wave
has crossed the map.

```sh
pnpm empires:maps 40 3 velkar,draxis,tarsis      # minutes, seeds, maps (default all), layouts (1v1,near,full), difficulty, profile
```

## Empires At War battlefield scale

Three dials in [`scale.ts`](src/apps/games/empires/scale.ts) set how big a battle feels:

- `MAP_SCALE` (1.25): every battle map, in skirmish, multiplayer and Galactic conquest, is this much
  bigger in each direction than drawn (on top of `SPREAD` in `maps.ts`). Spawns, ore, beacons,
  wrecks, fields, nebulas and start areas move out with it, as do the distances the AI measures
  across the map; ships, structures, ore and rocks keep their size.
- `RANGE_SCALE` (1.1): every weapon, sensor, ability range, repair tender, the defense wing's home
  radius and what the sim derives from them (chase leashes, how far ships look, strafing runs).
  The numbers in `data.ts` stay as written; research bonuses stay percentages on top.
- `SPEED_SCALE` (1.0): every ship's speed.

Changing one changes every battle, so the multiplayer hash from `pnpm check:empires` changes too.
Battles saved before keep the map and ship types they were saved with.

## Empires At War path finding and rocks

Warships find their way round the rocks on a grid of 80-unit cells
([`nav.ts`](src/apps/games/empires/nav.ts)), one per hull size, built the first time a ship that
size needs a path and cached on the world (`World.nav`); the path is then pulled tight into
straight legs. Strike craft fly straight.

- **Rocks** are as big to the ships as 80% of their drawn radius (`ROCK_HIT`: the art is lumpy,
  its outline at 0.7 to 1.15 of the radius), and a hull may reach into one by 60% of its own radius
  (`HULL_ROCK` in sim.ts; hulls are longer than wide, so side on that's only the edge of the hull).
  The path keeps 20 to 40 units more than that (`navClear`). The push that keeps ships out of rocks,
  the steering round the next rock (`detour`) and where a move order may end (`offRocks`) all use
  the same sizes, so the path and the physics agree.
- **Asteroid fields and nebulas** are soft ground, never walls: crossing one costs more than open
  space (`navCost`): a nebula 1.5 times as much plus 12 times the hull's share of its strength
  in shields (`NEBULA_SHIELD_COST`), since a nebula strips the shields within a second: about 6
  times for a Republic warship, about 4.5 for a Confederacy one, 1.5 for a Swarm hull, which has
  none to lose. A field costs 1.2 (gunships) to 2.5 (frigates), 3
  (cruisers) and 4 (flagships) times, since the rocks there batter big hulls. So a path goes round
  one unless that takes far longer. One the ship was sent into, or is in already, costs nothing
  extra. Pulling a path tight never cuts back across a patch it went round.
- **Somewhere walled in** (a spot inside the rocks, or in a pocket no hull that size fits into):
  the path ends at the nearest point the ship can reach (`Path.short`), and the ship stops there
  (`asNearAsItGets`) and fights from there, instead of flying at the rocks for good. A selected
  ship's route line ends there too. Each grid knows which pieces of open space connect, so this
  costs no search of the whole map.
- **Structures** (stations, platforms, yards) aren't on the grid: they come and go during the
  battle. Warships steer round the one close ahead on their way as they do round a rock (`detour`,
  never the one they're headed for), slide round one they run into as they do round a bigger hull,
  and count a waypoint under one they're up against as passed. Before, a flagship whose way led
  past its own mining platform pressed into it for good, and the wave's cruisers piled up behind it.

**Scattering the rocks.** Each battle scatters its rocks from its seed (`newWorld`), copied to every
side by the map's symmetry. They keep clear of ore, beacons, wrecks, the build radius round each
start, asteroid fields (with room for the biggest flagship to skirt one) and the lanes: from each
station into the middle and to its neighbours, and from each beacon to the stations nearest it,
each wide enough for the biggest flagship. A rock is also left out if it would wall the biggest
flagship off from any station, beacon or ore it could reach before (`rockStamp`, `reachCheck`).
Without that, rocks piled up in the space left over, walled off whole sides of the four-player maps
and ringed the beacons, and flagships went the long way round, through the fields, or nowhere.

```sh
pnpm check:empires-nav   # every faction's biggest hull reaches every spawn, beacon and ore on every map (and generated ones), routes across Twin Reefs, a walled-in spot, path cost
```

## Empires At War weapon ranges and repair craft

Hovering a ship or structure in battle (ours, or an enemy we can see) rings it with its weapon
ranges ([`render.ts`](src/apps/games/empires/render.ts) `drawRanges`, worked out in
[`ranges.ts`](src/apps/games/empires/ranges.ts)): one ring per kind of gun, centred on the unit
at the average reach of that kind's standing guns (labelled e.g. *Turbolasers · avg 792*), each
kind in its own colour and dash (lasers solid red, flak amber, turbolasers blue, missiles pink
dots, ion violet), plus a faint dashed ring for its sensors. Pointing at one of its guns instead
rings that gun alone, centred on the gun where it sits. That is how the battle measures it: a gun
on a hardpoint fires from the hardpoint, out to its range (times any range research), and a target
is in reach once its centre is within that plus half its radius, an allowance for the target's size
the rings leave out (a Command Station's allowance is bigger, see "Ship sizes"). A unit's average reach is measured from its centre: for a ship, which turns
its nose to what it fights, as its stopping distance does (a gun's range less how far it sits out
to the side or behind the centre); for a structure, which never turns, averaged over every
direction. On a touch screen, which has no hover, the selected ships show theirs, and a structure's
gun picked by tapping it shows its own ring. The Codex does the same: pointing at a gun (on the
model or in the hardpoint list) or selecting it shows its own ring, and the Workshop's *Ranges*
shows the averages. The setting *Show weapon ranges on hover* (on by default) is in the game's
Settings and in Settings → Apps → Games → Empires At War.

Each side has a repair squadron of two strike craft, the Republic's Suture repair fighter and the
droids' Tinker repair droid ([`data.ts`](src/apps/games/empires/data.ts)). They launch from the
hangar like any fighter and need the research Engineer wing or Welder protocols (300 credits,
25 s, station level 1) before the shipyard builds them. Their guns are next to useless; their
ability, **Field repair** (35 s cooldown), sends them to a damaged station or a ship of gunship
class or bigger for 15 s. Each craft in reach mends 8 hull a second plus 0.5% of the patient's
hull, and its damaged modules. On a station, and only there, they also rebuild shot-off modules
one at a time, the strongest first (the hangar, then the shield generators, then the turbolasers,
the other modules, and the flak last): 20 s of one craft's welding, so 10 s for the squadron,
brings a module back at a quarter of its strength, after which it heals like a damaged one, and
the progress stays on the module between runs. A ship's shot-off modules stay lost. A shot-off
station module also counts as damage worth a run, so idle crews come over for a lost hangar
alone. F, or the ability button, aims at the ship
under the pointer, else the most damaged one within 1,400; on touch, the action wheel on one of
ours has *Repair it*. Fighters, bombers and the platforms on the ore are refused. Idle or guarding
crews start a run by themselves on anything within 900 that has lost a tenth of itself. A new
order calls a run off. The battle AI unlocks them now and then once it has warships (more often
the harder it is), keeps a squadron or two guarding its most valuable warship, and sends them to
its worst-hurt ship or station. A Galactic conquest battle researches nothing (the campaign's
research is its own, see "Conquest research"), so there they are built like any other ship.

**Repair orders.** With repair ships selected (the Mercy corvette, repair craft), a right-click on a
damaged ship of ours or an ally's repairs it (`cmdMend` in sim.ts, the `mend` order): the pointer
turns into a green ring with a cross and the ship is tagged "Repair"; on touch, the action wheel on
it has *Repair it*. Each repairer takes what it can mend: a Mercy patches the hull of any ship,
closing to just outside it and keeping it in reach (and patching it before the others round it);
repair craft mend stations and ships of gunship class or bigger, starting a Field repair run as
soon as the ability is ready and staying with the patient between runs. They keep at it until the
patient is whole or lost, then take their next queued order, or go back to the ship or structure
they were guarding or escorting, or wait where they are. In a mixed selection only the repairers
take the order; the warships move to the spot as on any friendly. On an undamaged ship the
right-click is the usual move. Engineers do the same for structures: a right-click on a damaged
structure of an ally's welds it back too (their sites and rush-launched ships are theirs to finish),
and whoever welds pays for rebuilding shot-off modules, Field repair crews on an ally's station
included. Enemies are refused by the sim and, online, by the server referee before the order
reaches anyone.

**Repair crews** (*Repair* on a structure's card, `cmdRepair`): for 60% of what's missing of the
structure's worth, a crew mends the hull and every module, rebuilding the shot-off ones, over 20 s.
**Under fire** they're slower (`REPAIR_FIRE` in sim.ts): while enemy warships or strike craft are
within a station's reach (its size, its guns' range and 250 more, `repairReach`), the crew works
at 25% of its pace and rebuilds no shot-off module; full pace comes back 4 s after the last of them
has gone, so ships slipping in and out of range gain nothing. A repair that ends under fire leaves
those modules off and pays back their share of the price. Players and the AI alike. The station's card says
so on the button itself, in gold ("Repair 723 · under fire", or "Repairing… 76s · under fire" with
the time at the slowed pace), and the tooltip says why; on a screen too narrow for the card's side
column (a phone) the button sits in the card's header, so it can be seen and tapped there. Before, a crew put back
5% of a station's hull a second and every gun shot off, under any fire, for at most 1,500 credits:
a station whose owner had money outlasted any fleet not far bigger than its own, and battles
between equal admirals rarely ended.

Every station also comes with a free **defense wing** (`DEFENSE_WING` in `data.ts`): the
Republic's five Aegis pickets or the droids' six Bolt guard droids, smaller and frailer than line
fighters. They cost nothing, take no fleet space and can't be built, retreat or escape with a
conquest fleet. Their station is their parent, as a carrier's fighters are theirs, and with no
orders of their own they guard it: each craft has its own slot in an even ring just outside the
hull, where it flies to, slows, stops and waits facing out (no circling). They take on any enemy
inside the reach of the station's turbolasers (measured from each turbolaser mount the way the
guns measure it, research range bonuses included, so it grows with the station), chase it at
most 250 further out, and fly back to their slots and park once it's dead or gone. They can be
ordered anywhere and come home to guard once their orders are done, but more than 1,400 from their station
(as it was first written: what its size since put on the hull, 160 to 450 by level, comes on top), or
once it's gone, their guns do 30% of their damage (they're drawn faded there, and the unit card
says so). Lost craft come back from the station's hangar one at a time: the first 15 s after the
last loss, then one every 25 s until the squadron is whole, even after it was wiped out. A
shot-off hangar holds that until the station's repair crew or a Field repair rebuilds it (the
countdown carries on the moment the hangar stands again); the station
card shows "Defense wing 3/5 · next in 12 s". Stations in conquest fleet battles have one too
(auto-resolve leaves it out). The AI's admirals never give them orders, so they cost no actions.

```sh
pnpm check:empires-repair   # Field repair: a station's hangar rebuilt and its wing back, a frigate's lost turret, determinism
pnpm check:empires-heal     # repair orders: a Mercy on ours and an ally's, back to escorting, refusals, mixed selections, engineers, determinism
```

## Galactic conquest galaxy map

The galaxy map ([`Conquest.tsx`](src/apps/games/empires/Conquest.tsx) `GalaxyView`,
[`territory.ts`](src/apps/games/empires/territory.ts)) is drawn as a chart of space rather than a
graph of dots and lines. Who holds what never rests on colour alone (the Republic's red and the
Confederacy's orange are close): every sign of ownership has a second cue.

- **Territories.** Every system has a cell: the part of the map nearer to it than to any other
  system, no further out than a reach of a little over half the usual distance between neighbours
  (`territoryCells`), so space nobody is near stays open. Cells of one side that touch run together
  into one territory; small holes their rims leave between them are closed. **Ours** is a plain tint
  with a **solid** border, **theirs** is **hatched** with a **dashed** border, and the **front**, where
  the two meet, is a bright line over a red band. A system we only know from an earlier look is
  tinted half as strongly. The setup's preview and the minimap draw the same cells and borders.
- **Systems.** A held system carries its side's **crest**: its emblem on a plate at the upper right
  of the star, **round for ours** and a **diamond for theirs**; its tip says who holds it and tells of
  any blockade. A blockade's ring is **solid when it is ours** and **broken when it is theirs**.
- **Hyperlanes** are routes: a soft band with a line down it. Through open space a faint dotted
  line; inside our space a solid line in our colour; inside theirs a dashed one in theirs; across
  the front a bright broken line over a red band, so the ways into enemy space stand out.
- **Fleets.** Parked in a system, ours are a rounded plate to the left of the star and theirs a
  plate pointed at both ends to the right, each with its ship count. In flight a fleet is an
  arrowhead with a dotted wake, **filled for ours, hollow for theirs**.
- **Threats.** One of our systems with an enemy fleet in it, or in a system a single jump away, that
  we can see, shows a red warning triangle; its tip counts the ships and names where they are. (A
  fleet out on a lane is in hyperspace and nobody sees it, so this is what the fog of war lets us
  know: see below.)
- **Backdrop.** Under the map lie two more layers, far stars and nearer dust, each moved a fraction
  of the way the map moves (`SKY_PARALLAX`), a sector grid in the map's own units (one path, a hair's width at any zoom), and a vignette
  over the view's edges: the map has depth, and scrolling it shows it.
- **Zoomed right out on a small screen** (below `K_FAR`, a phone showing the whole galaxy) the
  markers shrink with the map instead of keeping their size on screen, and the systems' names are
  left out: thirty rings, crests and names at full size would lie on top of one another there.

**What it costs.** Nothing while the camera moves. The territories' fills are one bitmap
(`paintTerritory`), painted again only when a system changes hands or comes into or goes out of
sight, and only scaled by a zoom; their borders are four paths; all the lanes of a kind are one
path (eight paths in all, where there was a line a lane), set again only while the systems open up;
the backdrop's layers are two transforms a camera move, both the compositor's. The late campaign in
the performance check has fewer elements on the map than before (777 against 806), draws nothing
into a canvas while zooming or panning, and renders as rarely (see Performance guardrails).

## Galactic conquest fleets

In Empires At War's Galactic conquest every fleet carries its ships on a **grid of 6 by 4 cells**
(`GRID_W`, `GRID_H` in [`galaxy.ts`](src/apps/games/empires/galaxy.ts)), like a backpack in a
role-playing game, and each side keeps at most **4 fleets at a planet** (`MAX_FLEETS`). Every
ship takes up a footprint by its size (`FOOTPRINT`, wide by tall as it sits upright):

| Ships | Footprint | Per fleet at most |
| --- | --- | --- |
| Fighters, bombers, repair craft, pickets (the fighter tier) | 1×1, stacking up to 3 squadrons of one type (`STACK`) | 72 squadrons |
| Gunships | 1×1, one per cell | 24 |
| Frigates (also the droid ion frigate) and the Republic's repair corvette | 1×2 | 12 |
| Cruisers | 2×2 | 6 |
| Dreadnoughts and carriers (capital ships) | 2×3 | 3 |

Only strike craft stack: three frigates are three items. Each item on the grid either jumps in when
a battle starts or is **held back** (gold), waiting in the battle's reserve.

Selecting a planet, or a fleet of ours at one, opens **Fleets at <planet>**
([`Inventory.tsx`](src/apps/games/empires/Inventory.tsx)): our fleets there side by side, each its
grid with a bar of how full it is, and an empty *New fleet* column while there are fewer than 4.
- **Mouse:** drag a ship to a spot: the cells it would take light up green where it fits and red
  where it doesn't, **R** or a right-click turns a ship that isn't square on its side. Dropped on a
  stack of its own kind it joins it; dropped on a fleet's header it goes wherever it fits there.
  Shift drags half a stack, Ctrl one squadron. A click picks a ship up (the bar under the title
  sets how many of a stack, and turns it) and a click on a spot puts it down; a double-click sends
  it to the next fleet; a right-click on a ship turns it where it lies. After a move of strike
  craft the bar sets the exact count (− + All). Dragging a fleet's header onto another joins them
  as far as there's room; clicking a header selects that fleet for orders. Each header has
  **Arrange** (packs the fleet again, biggest first, stacks filled) and hold back all.
- **Touch:** tap a ship to pick it up and tap a spot to put it there (the touch bar's Shift takes
  half a stack); a long press opens a wheel: *Move*, *Move half*, *Move one*, *New fleet*, *Turn*,
  *Hold back* or *Deploy*, *Select fleet*. A long press on a fleet's header: select, hold back
  all, arrange, join another fleet. On a phone the fleets sit two by two.
- **Onto the map:** drag a fleet's header, or a ship (a stack, or with the mouse's Shift/Ctrl part
  of one), out of the panel onto a system or a planet (zoomed in), or onto a fleet's badge (where
  that fleet is headed), and let go: it gets the same move order a right-click there gives, over the
  hyperlanes and by the same rules (blockades, the front line). A system sends it to the planet a
  right-click would pick there. Shift (the touch bar's Shift with a finger) as you let go adds it as
  a stop instead. Dragged ships are split off first as a new fleet, the way *New fleet* makes one,
  so the cap of 4 and "only in orbit" apply; ships that are their fleet's whole grid just send that
  fleet. While over a target it's ringed with the way there drawn, and a label by the pointer says
  what letting go does ("Send Fleet 1 to Alderra · 2 jumps, ~3 days"), or in red why not ("Fleet 1
  can't go to Catonis. Blockaded: ..."); a refused drop gives no order and splits nothing off. Let go anywhere
  else and the ships go back. The new or sent fleet becomes the selection. A finger drags too: move
  off a ship or a header before the long press; once the finger leaves the panel it fades out of
  the way, with the selection's sheet and any other panel over the map (letting the finger through
  to the systems under them) until the drag ends, with the ship and
  the label shown above the finger. The order logic is `fleetToSend` and `sendPreview` in
  [`galaxy.ts`](src/apps/games/empires/galaxy.ts) (the preview runs the real orders on a copy).
- **Held back:** the corner icon on a ship holds it back or deploys it (the header's shield does the
  whole fleet). When the fleet fights, the rest jump in and the held back ships start in the
  battle's reserve tray, to be called in during the fight; ones never called in come out of a won
  battle untouched (and jump out with the rest of a lost one, except fighters, as with any
  reserve). The battle prompt shows the split. Auto-resolve counts held back ships in full but
  brings them in 4 seconds late (`RESERVE_CALL`), or at once when nothing else of their side is
  left.
- **Moves** only happen between our fleets at the same planet; a fleet in flight shows its grid
  read-only (it can still change what it holds back). A fleet that gives away its last ship is
  gone, and the selection follows its ships. Ships come out of a battle on the same spots of the
  same grids (held back ones first, as they waited in the reserve).
- **Full fleets:** a fleet with no room takes nothing more. Merging (a header dragged onto another,
  *Gather*) moves what fits and leaves the rest as a fleet of its own. A fleet flying in to a planet
  where we already have 4 folds into the others there when all of it fits (the one with the same
  stops queued first, then the biggest); when it doesn't, it **stays a fleet of its own past the
  cap** until we sort it out, but no new fleet is made there meanwhile.
- **The shipyard:** a finished ship joins the first fleet at its planet with room (one that is
  staying before one only stopping on its way), else a new fleet while there are fewer than 4.
  When every fleet there is full and there are 4, the ship **waits in the shipyard**, holding up
  the queue behind it, until a fleet makes room or leaves: the planet dock says "Fleets full" and a
  message says so once.
- **The AI** builds only where there's room, keeps its fleets at a planet together where they fit
  whole, and moves the fleets waiting beside its main fleet with it as one army (one order).
- **Old saves** (stacks without spots): every fleet is laid out on load, biggest ships first, its
  held back ships still held back; what doesn't fit forms another fleet beside it with the same
  orders, and spare fleets then fold in down to 4 where they fit.

## Galactic conquest orbit view and defense stations

Zooming in past a planet on the galaxy map locks the camera onto it: the **orbit view**
([`Orbit.tsx`](src/apps/games/empires/Orbit.tsx), the camera in
[`Conquest.tsx`](src/apps/games/empires/Conquest.tsx) `enterOrbit`, the battle map in
[`PlanetMap.tsx`](src/apps/games/empires/PlanetMap.tsx)). The wheel eases into it once it would zoom
past the planet under the cursor (`ORBIT_SNAP`), and so do a pinch, a double-click or a double tap
on a planet, the zoom keys and buttons, *Orbit view* on a planet's action wheel and the planet
picture in its shipyard. Zooming or pinching back out (`ORBIT_LEAVE`), Esc, the banner's *Leave* or a
look anywhere else lets go.

**One screen.** The orbit view is laid out as a whole by one function (`orbitFrame` in
PlanetMap.tsx), which gives everything a fixed place for the size of the view; nothing floats, and
nothing is ever over the planet:

- **The stage**: the planet's own part of the screen, marked by four corner ticks, with a banner
  along its top (*Orbit*, the planet's name, its kind, system and holder, *Leave*). The camera settles
  where the planet and everything pictured round it (`ORBIT_REACH` planet radii out) fills the room
  under the banner, and goes no closer (`K_ORBIT_MAX` at most).
- **The rail**, down the right of a wide view: the **battle map** on top (as wide as two fifths of
  the view allows, and leaving the card two fifths of the height, between 240 and 420 pixels) and the
  **orders card** under it. With nothing picked the card lists what stands round the planet (each row
  picks it), with the way to the planet's *Shipyard*; with a structure picked it shows its orders; with
  the planet itself picked, its shipyard stands there instead.
- **The fleets at the planet** (the fleet inventory, when the planet or a fleet there is picked) get
  a rail of their own down the left of the stage, when the view is wide enough to leave the planet
  300 pixels; the planet glides to the middle of what is left.
- **A tall view** (a phone held upright) stacks them: the stage on top, the battle map under it.
- **A touch screen, or a view under 520 pixels tall** (a phone on its side) has no room for the card
  beside the map, so the card is a sheet over the battle map: a tap on a structure picks it and shows
  it as a chip under the map (so it can still be dragged and turned on the map), and a tap on the chip
  opens its card. The planet's own sheet keeps its head (*Deselect*, *Close*) along the top of the
  same place and shows one thing at a time, the shipyard or the fleets there, by the head's button.
- **Put away while in the orbit view**: the fleet list, the galaxy minimap, the selection panel, the
  zoom buttons and the touch bar. They are for the galaxy; they come back when the view is left.

The places reach the stylesheet as `--ob-*` variables on the screen's root (`orbitVars`), and the
panels that are windows elsewhere (the shipyard, the fleet inventory) are `pinned` there
(`Floating` in Hud.tsx): they can't be dragged, and where they were dragged to on the galaxy map is
left as it was. The battle map fades and slides its last 28 pixels in over the final 15% of the zoom
(`panelIn`), so going in and out is one continuous glide rather than a snap.

The camera's glides (the wheel's zoom, flights to a place, going into the orbit view) are critically
damped springs (`Glide` in Conquest.tsx): the zoom (as its log, so every doubling takes as long) and
where one point is on screen each glide toward their aim, solved exactly for each frame's time, so
it's the same at any frame rate. A glide starts from however the camera was already moving, so the
wheel's or a pinch's speed carries into the snap rather than stopping and restarting; it never
overshoots; and more notches or a snap on the way re-aim it instead of jumping. The planet glides
sideways to its place on the stage as the zoom settles; in the orbit view the wheel and a pinch
only zoom while it stays put, and leaving carries on from where the camera is. A flight far out
zooms round the point that stays in place, so nothing swings out and back. The orbit view's
pictures, panel and banner fade in as it's entered, and out over `ORBIT_FADE_MS` (taking no clicks)
after it's left, on top of the fade the zoom gives them. With *reduce motion* set in the system,
flights and the orbit view's ease go at once and nothing fades (the wheel still takes its short
glide, as it follows the hand).

- **Every planet has its own battle map** ([`conquestMap.ts`](src/apps/games/empires/conquestMap.ts)
  `planetMap`): generated from the galaxy's seed and the planet's id, its terrain by the planet's
  kind (asteroid fields round barren, volcanic and crystal worlds, nebulas round gas giants), the
  planet far below the battle. Every battle there is fought on it, and the panel shows the same map:
  its terrain, its rocks (scattered from the map's seed, as the battle scatters them), the planet,
  the Command Station's build radius and every structure as its real model at its true size and
  heading. The holder starts on the left (the home spawn).
- **Only what is built shows**, on the battle map and round the planet, each as it looks built: the
  Command Station at its level, a yard with its expansions, a defense station at its level with its
  modules. Ruins show darkened where they lie (rebuilt for half). An empty yard or defense site shows
  nothing; it is ordered from the shipyard's Yards and Defense pages, or from the Command Station's
  card, which lists the empty sites (each opens its site card).
- **Under construction:** once a yard or a defense station is being built (the head of the planet's
  queue; one waiting behind other work isn't started and doesn't show yet), it shows on the battle
  map and round the planet at its spot in the layout, drawn as what it will be, faint and hatched,
  with a bar under it filling up and the seconds left (`structWork`, `WorkBar` in
  [`Orbit.tsx`](src/apps/games/empires/Orbit.tsx); it updates with the galaxy's clock, ten times a
  second). A ruin being rebuilt shows the same way. It can be dragged and turned while it builds, and
  is saved in the layout; finished, it stands built at the same spot and heading. A station, yard or
  defense station being upgraded, or getting an expansion or a module, keeps its current look with
  the same bar. Its tooltip says *under construction* (or *upgrading*) and the seconds left. Battles
  fought before it is finished don't have it. On other sides' planets it shows only while we see the
  system (the fog of war hides their queues).
- **Entry zones:** each hyperlane into the planet's system has an entry zone of its own along the
  far side of the map, named after the system at its other end, in the order the lanes leave the
  system (from the west round through north, east and south), and a planet with neighbours in its
  system has one more for fleets coming from them. An attacking fleet drops out of hyperspace at the
  zone of the lane it came down (`Fleet.via`, `entrySpawn`); one that hasn't flown down a lane (built
  there, or from a save before the zones) comes in at the zone in the middle of the far side. The
  terrain and the rocks leave the zones open, and the defender's side is kept clear of them. Every
  zone is a spawn of the map (`MapDef.spawns`, home first) with its rocks kept back a little
  (`MapDef.keep`), and the map's rocks are its own all over (`sym: 'none'`), so the map is the same
  whichever lane the attack comes down.
- **Placing structures** (our planets): drag a structure on the battle map, with a mouse or a finger.
  The Command Station moves anywhere in the defender's third of the map (`homeZone` in
  [`sim.ts`](src/apps/games/empires/sim.ts): the third on the side of the middle the home spawn is
  on, along the axis it is furthest out on as a share of the map's size; every conquest map has its
  home on the left, so that is the left third), keeping `STATION_ENTRY_GAP` from the middle of every
  entry zone so attackers never drop out of hyperspace on top of the base, and takes the rest along.
  While it is dragged the third shows as a tinted box and the entry zones' keep-out rings in red; a
  spot outside says why and a drop there is refused. Anywhere within `HOME_R` of the home spawn (the
  old home circle) always stays allowed, so older layouts stand where they did. In battle its reserve
  jumps in by the station wherever it stands; the yards and defense stations move within its build radius, clear of rocks, asteroid
  fields, the map's edge and each other, each by its real size (the station at its level, a defense
  station at its level, one being built as what it will be). Only what shows counts: an empty site
  takes no room. A structure that grows later (a station or defense station upgraded) and no longer
  fits where it was moves to the nearest clear spot, in battle and on the map alike. A drop on another
  structure is refused naming it (*Too close to the Frigate Yard*); a drop on rocks, a field or past
  the edge goes to the nearest clear spot (`nearestClear`); anything else is refused with the reason. A click or tap on a structure (on the map or round the planet) picks it and opens its card;
  the card's *Reset layout* puts everything back at its default place and heading.
- **Turning structures** (our planets): a picked structure that stands shows a handle at its nose on
  the battle map; drag it round (mouse or finger, a bigger handle on touch screens) and the structure
  turns with it, in 5° steps. On a desktop the wheel over a structure, or R and Shift+R while it is
  picked or being dragged, turn it 15° either way (caught before R's fleet order). A double click on
  the handle turns it back the way it faces by default. The heading is kept in the layout
  (`LayoutPlace.a`, radians as a unit's), and battles there stand it turned so. A turn that no longer
  fits moves it to the nearest clear spot. Left unturned, a structure faces as before: the station
  towards the middle of the map, a yard away from the station, a defense station the way the station
  faces (so turning the station turns the defense stations nobody turned). Saves from before turning
  load with every structure facing its default way; enemy planets show the headings we last saw.
- **The wheel and pinches on the panel** never zoom the galaxy map or let go of the orbit view,
  anywhere on it, so a wheel meant to turn a structure that slips off it does nothing (over a
  structure of ours it turns it). A touchpad pinch (Ctrl + wheel) and a two-finger pinch on the
  panel are caught the same way.
- **Exactly as in battle:** the panel and the battle both work out where everything stands with
  `standBase` ([`sim.ts`](src/apps/games/empires/sim.ts)) on the same map with the same rocks: the
  station first, then the yards and the defense stations, each at its place in the layout
  (`Planet.layout`, in the map's world units, with its heading if turned) if it may stand there, else
  the nearest clear spot. A
  structure left out of the layout stands at its default (`autoLayout`: the yards on either flank a
  little behind the station, away from the entry zones, the defense stations either side in front of
  it), worked out for every structure at its biggest, so the defaults never shift as more is built.
  The galaxy AI's planets are laid out by default.
- **Round the planet:** the planet with its Command Station, yards (ruins greyed) and defense
  stations, each drawn as its real model from the same cached picture as the cards (`structArt`:
  nothing is painted per frame), pictured where the battle map has them turned back round the planet
  (`mapToPolar`, the station up and to the left of it), each turned as it stands on the battle map
  (its heading turned back round the planet the same way, `Spot.h`), so the two views always agree,
  default headings included. They orbit the planet together, once in twelve minutes, their headings
  turning with them (held still while one is picked, and for *reduce motion*). Moving and turning
  them happens on the battle map only. The camera places and fades the whole view with one transform, as the map's own
  layer is, so zooming renders nothing.
- **Enemy and neutral planets** show read only: terrain and entry zones always, and their structures
  as the fog of war allows (see below): where they stand now while we see the system, else where we
  last saw them (`Intel.layout`), marked *Last seen day N* or *Pre-war charts*. A planet we never saw
  laid out shows its default layout.
- **Closer than the system, not yet in orbit** (zoom over 9, the map's `B_BASE` band): each planet
  with a station shows a small picture of each structure where it sits round it, at least a little
  way out past the planet's edge, the station's level on the station's picture.
- **Orders:** a structure's card is built from the shipyard's own pages: the station's upgrade and
  expansions (and the empty sites), a yard (or the site to build it on, or its ruin to rebuild) and its expansions, a
  defense station's levels and module slots, with the planet's queue on top. A click on open space,
  Esc, or the card's ✕ goes back to the list of what stands there.

**Defense stations** ([`data/<faction>.ts`](src/apps/games/empires/data/) `orbital`,
[`data.ts`](src/apps/games/empires/data.ts) `orbitalType`): up to two per planet (`ORBITAL_MAX`),
on two defense sites round its Command Station, ordered in the planet's queue like a yard (paid when
queued, refunded in full when called off), and on the shipyard's **Defense** page. Each has three
levels, each upgrade ordered in the queue too, with 1, 2 and 4 **module slots**; the player picks
the module for each slot (a module ordered into a full slot replaces what is there once it's done).
On the shipyard's Defense page each site is a compact tile (its picture at its real level, its
name and a state line: *Level 2 · 1/3 modules*, *Under construction · 37s left* with a progress bar,
*Ruin · rebuild for half*, or *Empty · build Bastion Watchpost 700 / 40s*). Tapping a tile opens the
same card as a click on that structure in the orbit view (it enters the orbit view and picks it): the
station's card on the left, its upgrade and its slots to the right, the modules to pick from below.
The tiles sit side by side on a wide panel and stack on a narrow one or a phone:

| | Republic: Bastion | Confederacy: Bulwark | Swarm: Guardian |
| --- | --- | --- | --- |
| Level 1 (station level 1) | Watchpost: 700, 40 s | Gun Post: 750, 40 s | Spore: 600, 34 s |
| Level 2 (station level 2) | Battle Station: 900, 50 s | Battle Station: 950, 50 s | Bloom: 800, 44 s |
| Level 3 (station level 3) | Redoubt: 1300, 65 s | Keep: 1400, 65 s | Hive: 1150, 56 s |
| Battery (against warships) | Turbolaser battery 450 | Heavy cannon battery 450 | Tendril lance 400 |
| Flak (against strike craft) | Flak battery 350 | Shredder flak 350 | Acid sprayer 300 |
| Launcher (through shields) | Torpedo launcher 450 | Missile battery 450 | Spore cannon 400 |
| Shield | Shield generator 400 (+1,400 shields) | Shield generator 380 (+1,100) | Regeneration pool 350 (+20% hull, regrows three times as fast) |
| Hangar | Hangar bay 550 (Lance squadron) | Talon hangar 550 | Brood chamber 500 (Stingers) |

Prices are credits, times galaxy seconds (modules take 14-24 s). Hulls grow with the level (2,600 to
6,200 for the Republic, more armour for the Confederacy, more again and a living hull for the
Swarm); a module is a part of the station that can be shot off (its gun stops, its shields go, its
hangar stops launching). Each faction's model ([`models/<faction>/orbital.ts`](src/apps/games/empires/models/))
grows on one shared frame (data/kit.ts `ORBITAL_FRAME`), so a module keeps its place as the station
grows round it: the Bastion's armoured hub grows truss arms to gun decks and closes an octagonal
truss ring, the Bulwark's gun hub bolts on sponsons and an armoured frame, the Guardian's chitin
bulb buds weapon lobes and a ring of petals. Every slot is a deck, sponson or lobe of its own; an
empty one shows its open port.

- **In battle:** they fight in every fleet battle at their planet, in orbit beside the station
  where the layout puts them, with their modules, and count in the auto-resolve (their whole hull
  and shields, their guns, and their hangars' squadrons) and in the battle prompt. Like the yards,
  they don't hold the planet on their own: they fall with the station.
- **After a battle:** one destroyed is a ruin; one that came through loses the modules shot off it.
  With the station lost (or the planet taken), every defense station is a ruin. A ruin is rebuilt
  at its level (as far as the station's level allows) for `REBUILD` of what its levels cost, its
  slots empty; work queued for a ruin is refunded.
- **The galaxy AI** (galaxy.ts `planBase`) builds one at its front planet once its yards are up,
  armed by the enemy fleets it sees (`pickOrbitalMod`: flak against strike craft, batteries against
  warships, a launcher against shields, then a shield and a hangar), then one at its forge world,
  modules for every one standing, the upgrades, and the second site; it rebuilds ruins with its
  yards. Its estimate of a planet's defence (`defence`, `baseGuard`) counts what was spent on the
  defense stations it knows of.
- **Saves:** campaigns are version 6 (research: `Side.research`, see "Conquest research"); version 5
  brought `Planet.layout` on the planet's battle map, `Intel.layout` and `Fleet.via`; version 4 (`PlanetBase.orb`) kept the layout as bearings round the planet, turned
  onto the map on load where its battles stood them (`fromPolar`); older ones load with no defense
  stations and every structure at its default. Looks from before version 5 know no layout.

```sh
pnpm check:empires-gc-defense   # ordering, levels and slots, modules, ruins and rebuilds, auto-resolve, battles standing everything exactly where the planet's map has it, placing structures, the AI, old saves
```

## Galactic conquest fog of war

Each side sees only part of the galaxy ([`galaxy.ts`](src/apps/games/empires/galaxy.ts)
`updateSight`, `known`, `canSee`). A side **sees a star system** while it owns a planet there, has
a fleet there (in orbit, or flying between its planets), or the system is contested for it (one of
its planets being taken, or a battle it's in). Everything else is **hidden**:
- In a hidden system we see the star, the planets and their kinds, and **what we last saw**
  (`Side.intel`): who held each planet, its station level, where its structures stood on its battle
  map and the enemy ships in its orbit, drawn faded with dashed rings and "Last seen day N" under
  each planet (the planet dock, tips and the orbit view's battle map say the same). A new campaign
  starts with the **pre-war charts**: who held what and their stations, no word of any fleet. Never
  live fleets, stations being built, captures or shipyards.
- Enemy fleets show only inside systems we see; out on a lane they're in hyperspace and nobody sees
  them, so an attack shows up when it arrives. A fleet of ours flying through a system glimpses it
  on the way, and a side that loses a planet knows it even with nothing left there.
- Routes plan by what we know: a blockade we didn't know of pulls the fleet out of hyperspace when
  it gets there. The map, the galaxy minimap, tips, the planet dock, the selection, the economy's
  enemy estimate, messages and long-press wheels all keep to this. How many planets each side holds
  is public (the top bar's "8 vs 8"); the enemy's fleets and income are not (the economy shows a
  guess from what we last saw).
- **The AI plays by the same rules:** it reads planets and enemy fleets only through what its side
  sees and remembers. For a planet it has never seen the orbit of it guesses a small garrison
  (`FOG_GUESS`); its detachments taking planets nearby double as scouts. Scouts and probes as ships
  of their own are planned for later.
- Sight is worked out once a tick for every side and saved with the campaign; old saves start with
  the galaxy as it is on their charts and sight from what each side holds.

```sh
pnpm check:empires-fleets    # footprints, placing and turning, stacking, full fleets, merges, the shipyard waiting, old saves
pnpm check:empires-galaxy    # the AI's campaigns, the fog's rules, and the AI deciding the same whatever it can't see
```

## Empires At War attack positions

Warships (gunships and up) told to attack something, or picking a fight themselves, close in only
until **every gun that counts against that target** reaches it, with 8% to spare
([`sim.ts`](src/apps/games/empires/sim.ts) `stopDistance`). A gun counts when the ship would fire
it at that kind of target and it adds at least a fifth of the damage of its best gun there: flak
counts against fighters and gunships but not against capital ships or stations, so a flagship
shoots a carrier from turbolaser range instead of drifting into flak range. When several of a
side's warships attack the same target they spread over an arc on the side they came from
(`attackSpots`): each gets a spot sized to its hull at its own stopping distance, so long guns hold
further back, the arc grows with the group up to 120 degrees, and more ships form a second row
nearer in. Spots are handed out in the order the ships stand round the target and refreshed when
the group changes or every 4 seconds. Warships keep a small gap between hulls instead of
overlapping. Strike craft keep their strafing runs and dogfights.

**Holding a heading.** A warship that has reached its firing spot **settles** there (`Unit.settled`,
`closeIn` and `arrive` in sim.ts): it swings round on the spot only until every gun that counts
bears on its target (coming in nose first, that's at once), then keeps its heading while the
turrets do the turning. A new target, or one shifting about round it, changes nothing as long as
any gun that counts can bear on it (`bearing`: in reach from its hardpoint, inside its arc for a
gun fixed to the hull); a fighter darting out of reach is left to come back. The hull only turns
to bring a gun to bear when none can, to keep a gun fixed to the nose (a gunship's missiles) on
target, or to move somewhere new, and setting off from its spot unsettles it. The way in and the
way out are far apart (it settles once every gun reaches, and only leaves once none does), so it
doesn't jiggle round the stopping point. Holding ships (the Hold stance) work the same way. The
battle's turrets turn all the way round at once, so the hull never has to help them; only the
strike craft's and gunships' hull guns have arcs (lasers ±20°, missiles ±34°, torpedoes ±23°).

**Who pushes whom.** Hulls pressing into each other are pushed apart by class (`PUSH_CLASS`,
`pushClass` in sim.ts): strike craft 0, gunships and corvettes 1, frigates 2, cruisers 3,
flagships 4, structures never move. The smaller of two ships takes the whole push and never moves
the bigger one; what of its own way heads into the bigger hull turns into a slide round it, on the
side it's already on, so it steers round. A bigger ship coming through moves the smaller ones aside
out of its path, smoothly, a little each tick. Ships of the same class share the push as before.
A unit's own `pushClass` overrides its class's: the hook for a later ability that lets a ship
shove bigger hulls. Tractor lock only slows ships, so it doesn't touch this.

**Flying over.** Ships two or more classes apart don't touch at all (`overlaps`, `heightOf` in
sim.ts), friend or foe, the way strike craft have always flown over everything: gunships and
corvettes cross cruisers and flagships, frigates cross flagships. The small one flies straight
across, the big one doesn't shove it, so a flagship no longer gathers a clump of gunships pressed
against its hull. Gunship and frigate, frigate and cruiser, cruiser and flagship, and the same
class stay solid, and so do structures for everything but fighters. A unit's own `height`
overrides its class's. Formations no longer spread out to make room for a lone big ship among
small ones that fly over it (`spreadOf`). On screen a smaller ship is always drawn over a bigger
one (`drawRank` in render.ts: by class, then by id), with a faint soft shadow on the hull under it,
offset away from the light: its own silhouette, painted once per model into a small bitmap
(`drawShadow` in models/paint.ts), one `drawImage` per ship over a hull. A click picks the topmost
ship under the pointer, so a gunship over a flagship is picked, and the flagship's hull round it
picks the flagship; a hardpoint marker under a smaller ship gives way to it too.

**Escorts.** Guard (V) on a friendly ship two classes bigger escorts it (`escorts`, `wardOf`,
`escortSlot`, `keepStation` in sim.ts): each escort takes a slot of its own over the hull, down
both flanks in turn from bow to stern, handed out by id each tick, so several never stack (each
stands off the spine by a fifth of the big hull's beam plus a fifth of its own radius and 14, so
the two of a pair keep clear of each other on a narrow hull); the
slots are fixed to the hull, so the escorts move and turn with it, matching its heading and pace.
An enemy that comes within reach of an escort's guns of the ship (measured from its hull's edge) is
engaged, chased at most `ESCORT.leash` further, and then the escort comes back to its slot; a
holding escort only fires from its slot. Repair escorts mend their ship first: tenders patch it
before anyone else, Field repair crews start a run on it once it has lost 3% of itself. When the
ship is lost its escorts take their next queued order, or wait where they are. It is the ordinary
guard order, so it goes through `commands.ts` and the server unchanged. The map tags the escorted
ship "Escorting" and a selected escorted ship "Escorted by 3" (its card says so too), selected
escorts show a faint tether to it, and with Guard armed a ship the selection would escort is tagged
"Escort" (on touch, the wheel offers *Escort it*). The AI gives its flagship a repair tender and two
gunships as an escort, kept out of its waves.

```sh
pnpm check:empires-spacing   # the arc, the stopping distances, following a target that moves, determinism
pnpm check:empires-overlap   # flying over, still solid, escort slots, engaging and returning, repairs, losing the ship, determinism
```

## Empires At War messages and AI

Messages about a place carry a ⌖: clicking one (or tapping it, or Enter when it has focus) takes
the camera there and selects what it's about. On the galaxy map that's the planet taken, lost,
fought over or given a station, our fleet a new ship joined, or a fleet that arrived or was
stopped by a blockade; in battle it's the ship that was built, promoted or repaired, or the spot
of an alarm, a beacon, a survey or a salvaged wreck. The × still only puts the message away.

**On the screen, always.** Everything that floats over a battle or the galaxy map stays inside the
screen ([`fit.ts`](src/apps/games/empires/fit.ts)): tooltips go above their button, or below it
when that fits better, and are kept 8 px in from every edge; the hover unit card and the Codex's
part tips flip to the cursor's other side near an edge; the action wheel (and the group wheel) is
moved in whole, its title and labels included; the docked and dragged panels (the tactical map,
the unit card and build panel, the selection, the fleet inventory, the economy, the galaxy map's
dock, fleets and selection), the credits popover and the order hints are pushed back in (up when
they would clip at the bottom) whenever the window is resized or their content grows, and a dragged
panel keeps its saved spot, coming back to it once there is room again; the yard placement label
moves above the ghost near the bottom; and messages that don't fit let the oldest go out of the
top. A panel already on the screen, flush with an edge or not, stays where it is. The shift is
written onto the element (CSS `translate`) by measuring it once per change, never through React
state, so nothing measures, moves and re-measures in a loop.

```sh
pnpm check:empires-gui-fit http://localhost:5173   # against a running dev server, at four window sizes and a phone: panels on the screen, tooltips near the edges 8 px inside, a map dragged into the corner and the window shrunk, the tech tree, the action wheel in each corner
```

The AI plays like a person with limited hands, more limited the easier it is:
- **Galactic conquest** ([`galaxy.ts`](src/apps/games/empires/galaxy.ts) `galaxyAi`, `GALAXY_AI`):
  at most 3, 4, 8 or 14 orders a game minute (very easy to hard), counting fleet moves, splits,
  ships and station work. It keeps one main fleet at a staging shipyard near the front, defends
  planets under attack once it has noticed (40 s late on very easy, 6 s on hard), attacks a
  reachable planet it thinks it can beat and sees that attack through, and sends a detachment or
  two of a ship or two to take unclaimed planets nearby. It misjudges your strength by up to 40%
  (very easy) or 10% (hard) and now and then picks worse. Both sides start on the same income and
  fleet; only the AI's income multiplier differs (0.55, 0.7, 1 and 1.15). It plays under the fog of
  war like the player (see above): what it can't see it doesn't know. Each AI empire also has a
  profile (see below), picked from the galaxy's seed (`galaxyProfile`, the same on every load, so
  older saves get one too): a defensive one wants to be 15% stronger than a planet's defence before
  it attacks, gathers 30% more first and leaves you alone 30% longer; an offensive one 12% less, 20%
  less and 30% sooner (`GALAXY_STYLE`). Its fleet battles are fought with the same profile.
- **Fleet cap on the easy levels** (`cap` in `DIFFICULTY`, [`ai.ts`](src/apps/games/empires/ai.ts)):
  Easy stops building warships at a fleet value of 2,800, Very easy at 4,000 (not counting scouts and
  yard guards); Medium and Hard have none. Their long quiet start used to make the first wave bigger,
  not weaker: they stockpiled the whole time and sent it all at once (Easy's first wave came out
  larger than Medium's). Waves on those levels go out at 70% of the cap at most.
- **Battles** ([`ai.ts`](src/apps/games/empires/ai.ts)): at most 25, 35, 60 or 100 actions a
  minute (a move for a group of ships is one), and it notices an attack on its base 6 to 1 seconds
  late. It runs on the battle's own clock and dice, so multiplayer copies stay in step.

**Battle AI profiles.** Next to its difficulty, every AI seat has a style: **Defensive**,
**Balanced** (the default) or **Offensive** (`PROFILES` in ai.ts). It's picked in the skirmish
setup (remembered with the other setup fields) and by the host for AI seats in the multiplayer
lobby, and it's part of the match config (`MatchSeat.profile`), so every copy of a battle and the
server referee run the same admirals. Setups, matches and saved battles from before profiles play
Balanced. Every profile plays the same game, with a purpose:
- **Economy:** it claims and mines the ore on its half first, and once that's all built on reaches
  for the ore in the middle; it deepens its drills and shields its platforms when it's flush.
- **Station:** it goes up a level on its profile's timetable, once it has a fleet worth the
  investment, and saves for it in the last 45 seconds or so rather than stalling the yard for
  minutes.
- **Research** (`pickTech`): the station's refinery once mines pay for it, the repair dock once it
  flies cruisers or flagships, the station's guns (more the more defensive, and while its base is
  attacked), the repair craft once it has warships, and upgrades for the ships it flies most by the
  credits of them, range, armour and shields first. Nothing but the refinery at level 1. Research
  that opens the way to something worth more counts for a share of that.
- **Doctrines** (`pickDoctrine`): each fork decided once, a little after the station level that
  opens it, by what its fleet is and how it plays, and bought before other research (see "The
  skirmish tree").
- **Ships** (`pickShip`): every ship it could build is weighed by how well it does against the
  enemy fleet it has seen (the damage it deals to that mix per credit, times how long it lasts
  under that mix's fire, from the same tables the guns use; it remembers what it saw, fading over
  a couple of minutes), by how far up the classes it is (frigates, then cruisers, then a flagship
  once its fleet is worth a flagship), and by its profile's taste. Ion frigates only against
  shields, a repair tender for a big fleet, repair craft for its warships.
- **Fighting:** its fleet waits on the nearest beacon in the middle while it's a match for what it
  has seen of the enemy (holding it), else in front of the station. A wave goes out once it's big
  enough and bigger than the enemy fleet it has seen, gathers at the rally point first and goes out
  together; ships built meanwhile follow in batches. It picks goals it can take (mines, platforms,
  beacons, the station, counting the guns of stations and platforms there), fires its warships on
  one target at a time (`focusFire`: kept till it's dead; heavy guns at the shield generators), uses
  its abilities, and turns back once it has lost too much or meets a much bigger force. Cruisers and
  flagships badly hurt go home to the repair dock or the repair craft and rejoin once whole. It
  defends an outlying mine only when it can win there; against more it waits under the station's
  guns.
- **Sieges** (medium and hard): a wave going for the enemy station gathers just out of reach of its
  guns, on the side it comes from, and the ships that follow it out join it there rather than fly
  into the guns a few at a time. It goes in once what has gathered is twice what it knows guards
  the station and hits harder than the station's repair crews can mend under fire (`SIEGE`), or after
  90 seconds there with half as much again as it knows of. When the assault is down to 40% of what
  went in, the rest pull back to the gathering spot and try again with the new ships. A wave that
  comes no closer for two and a half minutes with nothing to fight (stuck) comes home to gather
  again (`STALL`). With a wave out far from home and 3000 credits or more, it buys its new ships as
  reinforcements and calls them in beside the wave, surcharge and all (`frontline`): on a big map the
  side that lost a fight in the field had otherwise built its fleet again at home before the
  winner's new ships had flown across. Ships with their engines shot off stay at home (a group flies
  at its slowest ship's pace), and a ship slowed for a moment isn't given the group's order until
  it's free.
- **A big bank at the fleet limit** (8000 credits, within 6 of the limit; medium and hard): it picks
  ships by what they're worth per place in the fleet rather than per credit, and sends its cheapest
  gunships at home out through hyperspace (for part of their price back) to make room for cruisers
  (`REFIT`); lamed ships go the same way.

| | Defensive | Balanced | Offensive |
| --- | --- | --- | --- |
| First wave at (fleet value, × difficulty's) | 1.6 | 1 | 0.7 |
| Fleet must be this much bigger than the enemy's it has seen | 1.5× | 1.25× | 0.9× |
| Quiet start (× difficulty's; medium 150 s) | 1.3 (195 s) | 1 (150 s) | 0.6 (90 s; easy levels keep theirs) |
| Rest between waves | 90 s | 45 s | 15 s |
| Wave turns back below / against | 50% / 1.2× | 40% / 1.5× | 25% / 2× |
| Calls a wave home when the base is hit by | 35% of it | 60% | 120% |
| Fights for an outlying mine with | 1× the attackers | 0.85× | 0.6× |
| Station level 2 / 3 / 4 due at | 130 / 320 / 540 s | 170 / 400 / 680 s | 200 / 460 / 800 s |
| Fleet value per station level before upgrading | 600 | 900 | 1000 |
| Gun platforms on ore (level 1-2 / 3 / 4; only with *Defense platforms on ore* on) | 1 / 2 / 3 | 0 / 1 / 1 | 0 / 0 / 1 |
| Mines on top of its difficulty's (+1 from level 3) | 0 | +1 | +1 |
| Raiders after your mines | none | none | 2 ships, from 4 min |
| Counter-attacks | when your attack fails, or the fleet it has seen of yours is small | when your attack fails | no |
| Heavy ships go home to mend below | 50% hull | 35% | 25% |
| Fleet battles: pulls out below / meets attackers at | 40% / 0.8× | 30% / 1× | 20% / 1.6× |

How it fares, headless (medium, Kessar Belt and Cinder Gate × 5 seeds, both
sides): these admirals beat the earlier one in 51 of 60 battles (Defensive 17, Balanced 18,
Offensive 16 of 20), where the earlier one against itself wins 5 of 6 for the Republic side. Head to
head, Balanced and Offensive edge out Defensive (22-14, 20-16, 12-24 over 36 battles each).

```sh
pnpm check:empires-galaxy [weeks] [runs] [turtle|expand]  # campaigns vs a scripted player: orders a minute, fleets, wandering, the fleet cap, the difficulty ranking, the fog of war
pnpm check:empires-fleets                                 # the fleet inventory: moves, the cap, held back ships into battles, old saves
pnpm empires:battle-ai [games] [minutes]                  # AI-only battles: wins per pairing, actions a minute against the cap
```

## Empires At War procedural models and the Codex

Every ship and structure of both sides is drawn as a procedural model built from parts
([`src/apps/games/empires/models/`](src/apps/games/empires/models)), cel-shaded like the
cartoon: flat fills in three hard tones, a heavy dark outline, panel lines, stripes, windows and
engine light. They are the only pictures of the ships and structures: the game loads no sprites for
them (the pictures in `public/games/empires/` are the world's: the backdrop, rocks, ore, beacons,
planets, the emblems, the title and the research icons).

Each side is a family. The **Republic** builds angular off-white wedges with deep red bands, grey
machinery and blue engines: the Lance interceptor, the blunt twin-engine Hammer bomber with its
bomb bay and torpedo racks, the Suture repair fighter with manipulator arms and a green repair hub,
the Aegis picket in the defense wing's gold bands, the Halberd gunship with a ball turret on each
wing, the Mercy corvette with its green repair ring and crane booms, the Warden frigate, the long
Paladin cruiser with its turbolasers in a row on an armoured spine, the Sentinel destroyer, a slim
dagger with three shield-projector domes (two on armoured flank sponsons, one on the spine) joined
by glowing power conduits, the Sovereign dreadnought with a flight-deck trench and twin bridge
towers, and the Resolute battleship, a broad dagger with a sunken flight deck between two
flight-bay sponsons and a raised two-tier command bridge aft. Its Bastion station is a squared-off military
platform of plates and girders that grows with its level: a compact eight-sided core at level 1,
short arms with docking pods and a girder frame at level 2, long arms, big pods and dry docks at
level 3, and a great outer frame on struts at level 4, square with corner bastions or octagonal
(the battle uses `STATION_FRAME` in [`republic/craft.ts`](src/apps/games/empires/models/republic/craft.ts);
the Codex shows both). The **Confederacy** is an industrial droid navy
([`droid/craft.ts`](src/apps/games/empires/models/droid/craft.ts)): weathered sand and bone plating over dark
gunmetal, rust-brown and dull blue-grey panels, rivets, red and amber sensor eyes and blue-white
engines, long spines with heavy forward sections, tall sails, boxy engine blocks and rings and
spheres for the biggest hulls. Its fighter is a flying droid with a row of eyes and folding
wing-legs, its bomber a twin-hulled cousin with a bomb bay between the hulls, its repair craft a
blocky welder with manipulator arms, its guard droid a small gold-banded three-blade, its gunship a
ball head on three long cannon arms. The ion frigate is a slim spine behind a great emitter dish,
the line frigate a spine with a big armoured bulb and a tall sail, the cruiser a narrow destroyer
with a towering sail and swept gun galleries either side. The flagship is a ring hull open at the
front round a core sphere, docking-bay gaps between them (it breaks into ring segments and the
sphere, the `ring` break style); the Codex also shows a broad carrier design on the same
hardpoints (`CAPITAL_DESIGN` picks the battle's). Its station is built round a sphere core on a deck
plate, gaining ring arcs and docking arms at level 2, the closed ring with hangar segments and gun
pods at level 3, and an outer frame joining gun towers with antenna spires at level 4. The platforms
of both sides stand on clamp legs that hold them to their asteroid.

The **Swarm**'s models ([`swarm/craft.ts`](src/apps/games/empires/models/swarm/craft.ts) and
[`swarm/warships.ts`](src/apps/games/empires/models/swarm/warships.ts)) are living organisms in
chitin and violet, with weapon organs of their own (tendril lances, acid sprayers, spore cannons,
brood chambers) drawn in [`swarm/mounts.ts`](src/apps/games/empires/models/swarm/mounts.ts).

- **The format** ([`types.ts`](src/apps/games/empires/models/types.ts)): a model is a list of
  parts, each a polygon (with holes for rings) in a colour role (`hull`, `accent`, `metal`…), a z
  order, and optionally a facet slope (which way it faces, for the shading), a lift (it stands up
  from what's under it: a hard drop shadow and lit and shadowed rims), details (panel lines,
  stripes, lights) and a reason to come off (`detach`: when a hardpoint is destroyed, below a hull
  share, or only at death). Ships are drawn on a box 100 units on the long side, nose up; the
  station in the pixels of its frame (`STATIONS` in data.ts). The helpers in
  [`kit.ts`](src/apps/games/empires/models/kit.ts) build wedge hulls, outlines from half-width
  rows (`halfHull`), tapered sections, wings, engine pods, capsules, smooth organic outlines
  (`spline`), tapering bands along a line for limbs and spars (`thick`), rings, chamfered blocks
  and mirrored pairs (`sym`). Each faction's palette is its own (`models/<faction>/palette.ts`:
  off-white, deep red and blue light for the Republic; sand, rust and gunmetal for the droids; bone
  tan and violet for the Swarm; plus green for repair craft and gold for a station's own defense
  wing).
- **Hardpoints:** turrets, shield generators, hangars and station modules are mounts placed by
  the model builder on the unit's own hardpoints from [`data.ts`](src/apps/games/empires/data.ts),
  one per hardpoint and in the same order, so they sit exactly where the battle aims and the
  markers show. Destroyed flak turrets blow off (a burnt socket stays); heavy guns, shield
  generators and modules stay on, wrecked. Each faction draws its own mounts
  (`models/<faction>/mounts.ts`); [`mounts.ts`](src/apps/games/empires/models/mounts.ts) builds
  and keeps them.
- **Lighting and caching** ([`paint.ts`](src/apps/games/empires/models/paint.ts)): the light
  comes from the top left of the screen, so a facet's tone (lit, base or shadow) is worked out for
  the ship's heading. A hull is painted once into a bitmap per size bucket (steps of √2 from 32
  pixels, so a bitmap is at most about half as big again as it shows), per light heading and per
  damage state, kept in one cache with a memory budget (112 MB, 48 MB on phones), and turned to
  the exact heading when drawn. There are 64 light headings (under 6° apart) at the sizes ships
  show at in battle and 32 for specks, for the few big bitmaps and on phones; fragments tumbling
  away use 8. A heading is only painted when a ship first turns to it, at most 3 ms of painting a
  frame (past that, the nearest heading already painted stands in, and a hull that has just taken a
  new scorch mark or lost a part keeps its look of a moment ago until there is time). Strike craft
  and gunships share one burn layout, so a swarm doesn't multiply the bitmaps. As a ship turns,
  the two nearest headings are crossfaded over the middle of each step, so the shading moves on
  smoothly instead of popping (`lightTuning` in paint.ts; a linear blend and the old snap can be
  compared there). Turrets get the same treatment in bitmaps of their own, because they turn to
  aim, at most 128 pixels across (32 headings above 64 pixels), drawn larger up to 192 pixels on
  screen and painted live past that. A hull (or a wreck's piece) whose bitmap would be more than
  362 pixels on its long side (256 on phones) is painted live, with exact light: one heading of a
  Big flagship at that size is about half a megabyte and a full turn paints 32, so caching it
  filled about 53 MB of a 48 MB phone budget (`memTuning` in paint.ts; `legacy` puts the old 720-pixel rule back, to
  measure against).
- **Damage:** scorch marks spread as the hull drops (four levels, with burnt-through holes at the
  worst); parts come off at their hull share and fly away tumbling and smoking; wrecked mounts
  show broken. All of it follows from the battle's own state.
- **Death and wrecks** ([`fx.ts`](src/apps/games/empires/models/fx.ts)): fighters, gunships
  and structures burst into fragments that fade (a station's and a platform's slabs tumble slowly
  and linger), with a few shards of their own plating. Frigates,
  cruisers and flagships break up in view first (see "Empires At War battle effects") and leave the battle's wreck as before (`leaveWreck`, salvage, decay are
  unchanged), and the hull lies there
  in one scorched piece, broken in half or in several pieces drifting slowly apart, until the wreck
  is salvaged or drifts off. Which one is picked from the wreck's id and the map's seed with
  integer maths (`breakOutcome`, weights per class in `BREAK_WEIGHTS`), so every player in a
  multiplayer battle sees the same break. Nothing of this touches the battle itself.

- **Menus** ([`Hud.tsx`](src/apps/games/empires/Hud.tsx) `ShipArt`, `unitArt`): unit cards,
  the shipyard, the fleet inventory and its tiles, Galactic conquest's fleet grids, tooltips and
  the tech tree show a still of the model (nose up, under the world's light, with its mounts, a
  shot-off one wrecked), painted once per look by `thumbnail` in paint.ts and kept as a data URL;
  an expansion module in a queue shows on its own (`moduleThumbnail`).
  A ship dragged from the fleet inventory is ghosted as its model too.

**Ship sizes.** Every ship bigger than strike craft is built bigger than its numbers in
[`data.ts`](src/apps/games/empires/data.ts) were first written for, by its class, and that is the
only size there is: `data.ts` applies [`sizes.ts`](src/apps/games/empires/models/sizes.ts)'s
`sized()` to every unit once, so the sim, the renderer, the Codex and every card and tooltip use the
same unit types. (Battles, lobbies and campaigns once offered a choice of *Classic* sizes, the
numbers as written. A campaign saved as Classic loads at today's sizes; a battle saved mid-fight at
Classic sizes can't be carried on, and says so when it would be resumed, see `outdatedSnapshot` in
[`snapshot.ts`](src/apps/games/empires/snapshot.ts); the server drops such a battle kept over a
restart.)

- **Size** (`SIZE_CLASSES`, `sizeClass`): strike craft ×1, gunships and corvettes ×1.15, frigates
  ×1.4, cruisers ×1.7, flagships ×2.5, platforms and defense stations ×1. The yards grow with what
  they build: the Frigate Yard ×1.4, the Capital Yard ×2.5. The Command Station has a size of its
  own (below). The hit radius, collisions, the keep apart
  spacing, spawning and jump-in spots, guard posts, Field repair orbits, building placement and
  turret and module sizes all follow the hull. A warship looks round itself for hulls to keep clear
  of as far as the biggest hull there can be, so a gunship makes way for a flagship as much as the
  other way. Scattered rocks keep clear of each start's build radius, so the yards have room.
- **The Command Station** (`STATION_SIZE`, applied by `stationType` in data.ts): three times the
  size its frame was first written for, so the thing a battle is fought over is the biggest
  structure on the map at every level. In world units, longest side by level 1 to 4: Republic
  480 / 805 / 1,304 / 1,380, Confederacy 721 / 1,034 / 1,346 / 1,394, Swarm 493 / 781 / 1,142 /
  1,380 (it was 160 to 465, smaller than a frigate at level 1). For scale: a frigate is about 190
  long, a cruiser 375 to 425, a flagship 950, the Capital Yard 1,075. The model is drawn from the
  same frame, so modules, turrets, hangar doors and expansion sockets keep their places on it.
  What goes with the size:
  - *Its guns and sensors* reach as far past the hull as they did: each gun's range and the
    station's sight grow by as much as the hull's radius grew (`stationReach`: 160 at level 1 to
    about 450 at level 4), the rule the warships follow. So a level-4 turbolaser reaches 1,330 from
    its mount and flak 870. On a hull three times as wide the guns sit further apart, so fewer of
    them bear on a ship attacking from one side than did on the small hull (at level 4 about five
    of the eight turbolasers on a frigate, where all eight did), and about as many on a flagship.
  - *Ships attacking it* stand as far off its hull as they did: a gun reaches a target once its
    centre is within range plus an allowance for the target's size (`hitPad` in sim.ts: half its
    radius), and a Command Station's allowance counts what its size added in full. Without that,
    short-ranged ships held off by the hull could not reach it at all.
  - *What was measured from its middle* moved out with the hull: the repair docks' reach, how far
    out its defense wing counts as at home, the rally point new ships gather at, the AI's
    gathering spot in front of it, and where the holder's fleet forms up in a conquest battle.
  - *Where it may start* (`startProblem`): with room for the hull it grows to (`STATION_ROOM`, half
    the longest side of the biggest level-4 station, about 700): that far plus 120 from the map's
    edge, clear of rocks, asteroid fields, ore, beacons and wrecks by it, and other stations twice
    it plus 1,250 apart. Every spawn point of every map, and of generated maps, has that room.
  - *Yards and defense stations* keep clear of the station at its biggest plus 60, as before, which
    is now about 760 from its middle. Most maps put a start about 1,100 from the nearest edge, so
    a yard no longer fits straight behind the station on that side: bases spread to the sides and
    front, where the build radius (2,200) has room.
  - *Saved battles* from before carry their stations' old types; they are swapped for today's as
    the battle loads (snapshot version 3, `growStation` in snapshot.ts), keeping damage, reloads
    and targets. A yard that was built close to the old hull may sit under the edge of the new one.
    Conquest layouts are checked again whenever a planet's base is stood (`standBase`), so a yard
    or defense station placed too near moves to the nearest clear spot.
- **Hardpoints** (each faction's `layout`, merged as `BIG_LAYOUT` in data.ts): every warship with
  hardpoints has a layout on its 0-10 grid, one
  turret per gun, spread over the hull with room between them. Carrier fighters launch from the
  hangars where they sit.
- **Handling** (`HANDLING`): turn rate ×0.9 / 0.8 / 0.72 / 0.65, acceleration and braking ×0.9 /
  0.8 / 0.7 / 0.6, top speed ×1 / 0.95 / 0.92 / 0.88 for gunships / frigates / cruisers /
  flagships, on the numbers as written.
- **Reach**: every gun reaches as far past its hull as it did, its range growing by as much as the
  hull's radius grew, so a 2.5× flagship doesn't spend half its range on its own hull. Formations
  and the repair tenders' reach spread out by `BIG_SPREAD` (×1.3, or the biggest ship's class).
- **Designs**: every ship bigger than strike craft is drawn in the same calm style, for all three
  sides: the Republic's in [`republic/warships.ts`](src/apps/games/empires/models/republic/warships.ts),
  the droid navy's in [`droid/warships.ts`](src/apps/games/empires/models/droid/warships.ts) (the
  Gyre in both its ring and carrier designs) and the Swarm's in
  [`swarm/warships.ts`](src/apps/games/empires/models/swarm/warships.ts), with the shared helpers in
  [`proto.ts`](src/apps/games/empires/models/proto.ts). Big, quiet surfaces (long
  armour plates, trenches, a few lights), strong superstructures, and each gun on its own pad or
  barbette. The gunships keep their shape with a calmer surface (`calm`). Cruisers break into three
  chunks, the flagships into four, the Gyre's ring into segments round its core.
- **Bolts**: slim and long (`BOLTS` in render.ts), so they read as streaks of light next to the
  big hulls (how they are drawn: "Empires At War battle effects").

A move order never ends on top of a station or platform: the spot is moved out to the first place
clear of its hull (`offRocks` in sim.ts), so a big hull arrives instead of being pushed back for
ever.

The Codex's *Size classes* lays out every ship of a side (the Swarm's too) on one scale.
`pnpm check:empires-models` checks every ship's layout, and that its turrets have room between them.

**Adding a unit's model:**

1. In its faction's data (`data/<faction>.ts`), give the unit its box (`aspect`, `size`) and its
   hardpoints and engines on the 0-10 grid, as before.
2. Write a `ModelDef` in the faction's models folder (`models/<faction>/craft.ts` or
   `warships.ts`) that returns its parts on the unit's box,
   100 units on the long side, nose up (a hardpoint at grid (gx, gy) sits at
   ((gx / 10 − 0.5) × w, (gy / 10 − 0.5) × h)). Leave solid hull under every hardpoint, give
   frigates and bigger at least four parts that come off as they are battered, and tie engine
   pods to engine hardpoints (`detach: { hp }`) or engine glows (`engine`).
3. List it in the faction's `models/<faction>/index.ts`, and give any new part names a friendly
   name in [`codexInfo.ts`](src/apps/games/empires/codexInfo.ts).
4. Run `pnpm check:empires-models` (it fails for any unit without a model), and look at it in the
   Codex's Workshop: damage it, detach its parts and destroy it a few times.

**The Codex** (main menu → Codex, [`Codex.tsx`](src/apps/games/empires/Codex.tsx)) lists every
ship and structure of both sides with its numbers: hull, shields, speed, turn rate, sensors, fleet
space, cost, build time, station level, firepower, each weapon (damage, burst, range, reload),
hardpoints, what it beats and what beats it, and its ability, next to a view of its model, nose
up. Drag to turn it, scroll or pinch to zoom, **Reset view** to go back; a station
has a level switch and, at level 4, a switch between the two outer frames.

Every module and named part can be looked at ([`codexInfo.ts`](src/apps/games/empires/codexInfo.ts)
holds the words): hovering one outlines it on the model and shows a tip (name, type, health, and
for a gun its damage, rate, range and what it is good against); clicking or tapping selects it,
which adds a **Module** section to the specifications (what it does, what losing it costs the
unit, whether it is blown off or stays on wrecked) and rings a gun's reach on the model. The
hardpoint list in the specifications selects and highlights the same way. Esc or clicking empty
space clears it.

**Workshop** mode adds tools for checking models: a click tool (**Inspect** selects, **Damage**
takes half a module's health and then destroys it, **Detach** shoots a part or a flak turret off),
hardpoint markers, weapon ranges, engine glow, part outlines (detachable parts orange, engines
blue), **Spin** (off by default) to watch the light move, a hull slider, a Detach button per part,
and **Destroy**, which plays the death the battle would show; pressing it again re-rolls how it
breaks, or the break can be forced (intact, half, pieces). On a touch screen, holding a finger on
a module or part opens a wheel: Inspect, Damage, Destroy, Detach. On a phone the list becomes a
row of chips over the view and the numbers.

**Warp out**, on a gunship, frigate, cruiser or flagship, plays that ship's retreat on the view.
The drive charges for a few seconds (the same drawing as a battle, only the wait is shorter), then
it jumps out the way its side does: the Republic stretches into a hyperspace streak, the
Confederacy lurches through the rift it tore open, the Swarm flies into the wormhole ahead of it.
After a short pause the ship fades back in where it was. Pressing the button again restarts the
sequence; choosing another unit cancels it. Fighters, bombers and structures have no hyperspace
drive, so they have no button. The charge and the jump play the battle's sounds when the game's
sound is on.

```sh
pnpm check:empires-models   # every unit has a model that builds, its mounts match the hardpoints, parts come off soundly, breaks are deterministic and weighted, small craft and structures burst into real fragments
```

## Empires At War battle effects

What moves and reacts in a battle is drawn by [`render.ts`](src/apps/games/empires/render.ts), with
its bitmaps and shapes in [`battlefx.ts`](src/apps/games/empires/battlefx.ts). All of it is on
screen only: the battle (sim.ts) knows nothing of it and is never held up for it, and what an effect
picks at random never comes from the battle's own random numbers (a break-up is laid out from the
spot the ship died on, so every player sees the same one). Nothing of it is saved: a battle
restored mid-fight simply starts with no effects running.

**Explosions.**

- **Smoke** is a soft, lumpy puff painted once per colour (`smokePuff`, three shapes), drawn turned
  and growing, under the fire: it blooms as its fire dies, swells fast and then slowly, drifts off
  and thins out. Each side's smoke is its palette's; the Swarm's is a violet mist. Burning ships and
  parts flying off trail it too, less the more smoke is already about (`TRAIL_SMOKE` in render.ts,
  `TRAIL_PUFFS` in fx.ts), and explosions throw less of theirs as the count nears `SMOKE_MAX` (never
  under a quarter), so a fleet battle's smoke costs about the same to draw as a duel's. A puff under
  2.5 pixels isn't drawn.
- **Shock waves** thin out and fade as they spread (the stroke's width and alpha both fall), and
  only a ship's last blast throws one.
- **Debris** is shards of plating (`SHARDS`) in the dead ship's own hull colours (`wreckageOf`),
  tumbling off and shrinking away; each colour's shards are one path and one fill.
- **Breaking up.** Strike craft and gunships go in one blast. A frigate, cruiser or flagship (or a
  structure) goes in a chain of blasts that walks along its hull from one end, then a last, biggest
  one in its middle: more blasts, bigger and slower, the bigger the ship (about a second for a
  frigate, three for a flagship; `breakUp`). A warship that was in view keeps its hull through it
  (`Dying`): as it died, jolting with each blast, burnt black partway, small fires breaking out
  along it, and shedding the parts its wreck will be missing one blast at a time (the models' own
  detachable parts, `flyPart`). After the last blast the hull fades into the wreck, which holds
  together until then (`ModelFx.hold`) and only then starts to drift apart; the wreck's salvage
  ring and credits fade in with it. Salvage itself is the battle's and starts when it always did.
- **The Swarm tears wetly.** A living ship bursts in its own ichor (green and violet, no white-hot
  fire), throws wet drops instead of plating, leaves mist instead of smoke and a soft, warbling
  ring instead of a shock wave; and the pieces of its wreck stay joined for a few seconds by
  strands that stretch, thin and snap (`drawStrands` in fx.ts).

**Weapon fire** (`FIRE` in render.ts holds the sizes and thresholds).

- **Bolts** keep their side's colour (`FactionInfo.bolt`; flak its amber, missiles their warm
  exhaust, ion its pale blue). A bolt whose glow is at least 8 pixels thick on screen is a glow
  bitmap (`boltSprite`: a soft glow swelling from a thin tail to a bright head, a white core along
  it), painted once per colour and placed with one `setTransform`. Smaller than that the softness
  can't be seen, so bolts are tapered slivers gathered by colour: one path and one fill per colour
  and one for all the white cores, never shorter than 10 pixels or thinner than 1.3, so a fleet
  fight seen from far off is still streaks in each side's colour. A fight with 200 ships draws its
  shots in a handful of calls rather than two strokes each. A frame draws at most 90 bolts as
  bitmaps (`FIRE.maxSprites`): over that, the thickness asked for rises frame by frame until it
  fits, so the thinnest bolts turn to slivers first, and it eases back as the fight thins out.
- **Muzzle flashes** for every gun: while a shot is young (`FIRE.muzzle`), a burst at the point it
  left from, thrown the way it went (`muzzleSprite`), sized by the weapon. They are drawn off the
  battle's own shots, so nothing is kept for them; at most 48 a frame (`FIRE.maxFlashes`), the
  smallest guns' going first, the same way.
- **Recoil**: a turret that turns is thrown back along its aim for a moment by its own shot
  (`drawMounts`' `kick`). The battle doesn't say which gun fired, so it is the gun a young shot of
  that ship left from.
- **Hull hits** leave a hot spot that cools in half a second, stuck to the hull it hit (`scorch`),
  with the sparks they always threw (all sparks of one colour are one path and one stroke); a
  light gun's only once it is more than a speck, and at most 64 at once.
- **Shield hits** light the shield's cells: a patch of hexagons just inside its edge where it was
  struck, spreading a ring further as it fades, with that stretch of the edge and a ripple out from
  the impact (`drawShields`). All of one side's struck shields at one stage of fading are a single
  path and stroke. (The flat arc and the tinted disc over the whole ship are gone.)
- **Shield boost** (`BOOST`, `drawBoosts`): the ability restores shields at once, so what shows is the
  charge it added. A bubble snaps shut round the hull, dims as that charge is shot away, and bursts
  when it is spent; after 8 seconds it draws back into the ship. Only the picture: the rules are unchanged.

**Selection** (`MARK` in render.ts).

- **Brackets, not circles.** A selected unit has four corner brackets round the box its hull fills
  as it is turned, the hovered one a fainter, thinner set. All brackets of one colour are one path
  and one stroke, drawn over the ships. (A circle of a flagship's radius ran off the screen.)
- **Hardpoint markers** (the icon discs with each part's health round them) show on the one ship
  that is selected, on the ship under the pointer, and on a selected ship among others once the
  camera is at zoom 0.9 or closer or the ship itself is at least 45% of the view's longer side long
  on screen (`MARK.hpFill`), and as before only on hulls big enough on screen to read them. So a
  fleet selected from afar is hulls and brackets, and a ship being inspected still shows every part
  and which are down. On a touch screen (no pointer) that means a flagship that fills much of the
  phone shows its parts with the rest of the fleet selected; for a smaller ship, tap it or zoom in.
- **Squadrons share their marks.** Below zoom 0.9, strike craft that fly together (a squadron, or
  a station's defense wing) and are within 110 pixels of each other get one bracket round them
  and one bar: the squadron's hull and shields added up. Spread further apart (a wing round its
  station, a dogfight), each keeps its own. On a touch screen, where the selection shows its weapon
  ranges, a squadron shows one set of rings, not one per craft, wherever its craft come in the
  selection.
- Health and shield bars are otherwise as they were (`View.bars`): the selected and hovered units,
  and those hit lately or all, by the setting.

**The screen answers big explosions.** A ship's last blast knocks the view (`knock` in render.ts):
trauma from 0 to 1, by the ship's size (a frigate a nudge, a flagship or a station the full jolt)
and by how near the middle of the view it went off, nothing from one well off screen. The picture is
then drawn a few pixels off (at most `SHAKE.px`, by the square of the trauma, which drains in well
under a second), and for flagships and stations a brief flash of light is added over the whole
battle. It is only ever a nudge to where the frame is drawn: the camera the game reads, clicks and
the battle itself are untouched, and nothing is ever paused for it (a hit-stop would break
multiplayer). **Settings → Gameplay → Screen shake and flash on big explosions** in the game (and
Settings → Apps → Games → Empires At War in the OS) turns both off, and both are always off when the
system asks for reduced motion (`prefers-reduced-motion`, as the rest of MvL OS goes by). Both
are checked when a frame is drawn too, so switching the setting off stops a shake and a flash that
are under way at once, also in a paused battle (Settings pauses it). The fog of war is painted 16
pixels past every edge of the screen (`FOG_PAD`), so the shifted picture stays fogged to its edges.

## Empires At War launching from the yards and reinforcements

New ships no longer jump in from hyperspace: they fly out of where they were built
([`sim.ts`](src/apps/games/empires/sim.ts), *Launch*). A frigate or corvette slides out of the
Frigate Yard's berth through its mouth, a cruiser or flagship out of the Capital Yard's; fighters,
bombers, gunships, engineers and repair craft come out of the Command Station's hangar door (the
craft of a squadron one after another). Rush-launched ships come out the same way, scaffolding and
all. The docking lights at the mouth blink while the engines spool up (`LAUNCH.spool`, 0.8 s), then
the ship slides out in 1.1 to 2.1 s by its way out (`LAUNCH.slide`, `perUnit`, `slideMax`), comes
clear at 70% of its top speed and flies on to the yard's rally point. It neither steers nor fires
until it is clear, and a destroyed yard lets it go at once. Something solid in the way out (where it
comes clear, or half way there) holds it back, but never longer than `LAUNCH.wait` (6 s); a ship two
classes smaller flies out over a big one (see overlaps), fighters over everything, and two ships
finished at once by a Second slip leave one after the other. It is all in the sim, so lockstep
battles stay in step.

While a yard builds, its gantry cranes (the droids' ring frames) weld the ship in its berth with
small green beams, from the two gantries nearest the welding front, a flash and a few green sparks
where they hit. These and the engineers' welding beams are sized in world units, so they shrink
with the ships as the camera pulls back: the core is never thinner than a pixel, and the flash and
its star of sparks are left out once they would be a few pixels (`WELD` in
[`render.ts`](src/apps/games/empires/render.ts)). The support ships' repair tethers and a site's
welding front are in world units too. All of them are fixed colours faded with `globalAlpha` and
glow sprites, with nothing made per frame.

**Call in reinforcement.** The small red button on a ship's card (now showing its price, the card
itself showing the plain one) buys the ship as a reinforcement: it is built as usual, then waits in
the fleet inventory, to be dragged onto any spot your fleet can see, as the reserve always worked.
Choosing where it arrives is the advantage, so it costs a surcharge: 15% by default, rounded to
5 credits and at least 25 (a frigate 820 + 125, a fighter squadron 260 + 40). A cancelled one is
refunded in full, surcharge included. Strike craft can be reinforcements too. A click on the card
always builds a ship that flies out; a reinforcement is only ever the red button's choice.

**Lobby options**, in the skirmish setup and the multiplayer lobby (the host's to change), part of
the match config and remembered with the skirmish setup: *Strike craft* On/Off, *Warships*
(gunships and up) On/Off, and the *Surcharge*, 0 to 50% in steps of 5. With a class off, its cards
have no red button, the sim refuses the order and the server's order cleaning drops it
(`cleanCmd`); the server cleans the lobby's rules as they come in and again when the battle starts
(`cleanReinforce`), so a tampered client can't set a free or negative one. Matches and setups from
before the options get the defaults. A battle saved mid-fight before them (its world has no
`reinforce`) keeps its old ways: new ships jump in beside their yard, the reserve costs nothing
extra and strike craft can't go in it.

**The AI** builds ships to fly out as before, and pays for a reinforcement only where flying out
from home is too slow: a mine, platform or beacon of its own more than `REINFORCE_AI.far` from its
station with enemy ships at it, or the wave out now far from home and fighting something about its
match. Medium and harder admirals only, at most one a minute, a warship (no flagships) with credits
to spare, called in a little back from the fight, towards home.

```sh
pnpm check:empires-launch   # out of the right yard or the hangar to the rally point, a blocked mouth, reinforcements and their price, the lobby's variants, old saves, save and restore, the AI
pnpm check:empires-panels http://localhost:5173   # against a running dev server: the build panels and unit cards at five window sizes and a phone, nothing scrolling, wrapping or cut off, simple cards with their text
```

The build panels of the Command Station and the yards fit their card at every window size: the
building tabs keep to one row (with three or more, their pictures alone, names in the tooltips),
and the ship and expansion cards share out the width side by side, at most two rows of them, at
one compact height. A unit card shows its description and role line (strong and weak against)
whenever they fit; when its rows would not (engineers with their yards, an escorted flagship, a
rushed ship), the description gives way first, then the role line, and its ⓘ always has both
(`useFitLines` in [`Hud.tsx`](src/apps/games/empires/Hud.tsx) measures when the card's rows change
or it is resized, never per frame).

## Empires At War jumps by faction

Every side arrives and leaves its own way: reinforcements and reserve ships called in, fleets at the
start of a fleet battle, and warships that retreat. Only the look and the sound differ; the timings
are the battle's (the warp delay, `RETREAT_TIME`), the same for everyone, so lockstep battles are
untouched. The style is picked from the ship's faction (`WARP_STYLE` in
[`warpfx.ts`](src/apps/games/empires/warpfx.ts)); adding one is a new `WarpStyle`, its entry there,
and its branch in `WarpFx` and in `JUMPS` in [`sound.ts`](src/apps/games/empires/sound.ts).

- **Republic: hyperspace.** Light gathers where the ship will be, with turning rings and streaks
  reaching back; then it comes in the way it leaves, mirrored: from far back along its heading,
  stretched long, braking hard into place. One curve runs through it (`arriveK` in render.ts): the
  first 0.55 s (`ARRIVE`) are a streak of light before the battle has the ship, and when it drops
  out (a flash, one thin ripple, sparks thrown forward) the ship itself is still a little
  stretched and short of its mark, and eases onto it over the next 0.42 s (`SETTLE`). The battle
  has the ship at its mark from the moment it arrives; only the drawing eases. A retreating ship gathers
  light and tightening rings, then streaks away ahead. Drawn in
  [`render.ts`](src/apps/games/empires/render.ts) (`drawWarps`, `drawCharge`, `drawDeparts`).
- **Swarm: wormholes.** While the jump charges, a wormhole tears open behind the drop point: a
  dark throat ringed by a bright, warbling rim, spiral arms turning into it, and the space round it
  bending in (spokes curling harder the closer they get, ripples sinking inward). The ship shoots
  out of its mouth, growing to full size, and the hole collapses behind it in a pulse, with a wet
  spray of its engine colour. A retreating ship bends space ahead of it first, then the hole opens
  from a pinprick, swirling and throbbing harder as the drive charges, with strands of light
  spiralling off the bow into it; the ship flies in, shrinking and stretching into the throat, and
  the hole swells, collapses and goes in a last pulse. Its sound is a deep organic drone that
  throbs faster as it opens, and a wet whomp.
- **Confederacy: rifts.** A jagged red crack forms across the ship's heading behind the drop
  point, branch by branch, burning hotter, flickering and juddering, spitting embers. When the
  jump lands it splits wide and the ship is shoved out of it (its stern hidden behind the crack's
  jagged edge until it clears), overshoots and recoils onto its mark, and the tear snaps shut in a
  red burst of sparks, leaving fading cracks and embers. A retreating ship tears one open ahead of
  it while it charges; the rift gapes, the ship jolts back and lurches in, and it slams shut with a
  red flash and sparks. Its sound is electrical crackle over a harsh, stuttering buzz, and a ripping
  tear with a heavy thump.

Each crack's shape is made once, from a seeded random number generator: from the drop point for a
ship coming in, from the spot ahead of it for a retreat (the one it tears open on the way out is the
one it was tearing while it charged). Only how much of it shows changes. The soft parts of a
wormhole (its glow, throat, rim and swirl) are sprites painted once per side, the rest is a few
strokes; a wormhole small on screen leaves out the bent space and the details. Line widths have a
floor in screen pixels, so both read at every zoom. Twenty jumping in at once (a fleet battle's
start) cost about as much to draw as twenty Republic jumps. The retreat's charge arc round the ship
is the same for all three.

## Empires At War tech tree and conquest research

Research comes in two layers. A **skirmish** (and a multiplayer battle) has the battle's own tree:
bought with the battle's credits, researched in seconds, gone when the battle ends. **Galactic
conquest** has a strategic tree of its own on the campaign's clock, kept in the save, and what a
side has researched there is what its fleets and stations start every campaign battle with (a
campaign battle has no credits, so nothing is researched in it).

### The skirmish tree

Each faction's research ([`data/republic.ts`](src/apps/games/empires/data/republic.ts),
`droid.ts`, `swarm.ts`) is a tree in five **branches** (`BranchId`, `branchOf` in
[`data.ts`](src/apps/games/empires/data.ts)): its doctrines, the station (its levels and its own
research), strike craft and gunships, the escorts a Frigate Yard builds, and the heavy ships with
the Capital Yard. Inside a branch research hangs from what it needs (`Tech.requires`): a ship's
second upgrade from its first, and across ships where one builds on another (the bombers on the
interceptors' airframes, the Sentinel's projectors on the Warden's deflectors, both flagships on the
cruiser's first upgrade). The station level is still the other gate.

**Doctrines** are the choices. Each faction has two **forks** (`FactionData.choices`), the first
open at station level 2 and the second at level 3, each with two ways out that rule each other out
(`Tech.choice`): researching one, or only queueing it, gives up the other and everything behind it
for the rest of the battle (`ruledOut` in [`sim.ts`](src/apps/games/empires/sim.ts)). Cancelling it
while it is still in the queue gives the credits back and opens the fork again; once researched it is
final. Behind each way is one more piece of research at the next station level. A doctrine reaches a
whole class of units at once (`Tech.fleet`, `FleetScope`: strike craft; strike craft, gunships and
corvettes; frigates and up; every ship; or the structures), on top of each unit's own research, for
ships already flying and ships built after. The factions' forks say what they are:

- **Republic:** *Naval doctrine* (Starfighter Command, its flight decks, against Line of Battle, its
  big guns) and *Grand strategy* (Fortress worlds against an Expeditionary fleet).
- **Confederacy:** *Production directive* (Drone saturation against the Siege directive) and *Core
  directive* (Overclocked reactors, faster ships with thinner hulls, against Foundry worlds, the
  economy).
- **Swarm:** *Brood path* (Endless tide against Apex strains) and *Hive adaptation* (a Corrosive
  strain that eats shields against Voracious feeders).

Research stays short: nothing takes over a minute or 1,200 credits, and the deepest piece is under
three minutes of research from nothing.

**Republic**

| Branch | Research | Credits | Seconds | Station level | Needs | What it does |
| --- | --- | ---: | ---: | ---: | --- | --- |
| Doctrines | Starfighter Command | 700 | 45 | 2 | not Line of Battle (Naval doctrine) | The navy is built round its flight decks: every strike craft of ours (interceptors, bombers, repair craft and the defense wing) deals 20% more damage and flies 10% faster. |
| Doctrines | Ace squadrons | 800 | 45 | 3 | Starfighter Command | Veteran pilots and better cockpits: every strike craft of ours has 25% more hull and 25% stronger shields. |
| Doctrines | Line of Battle | 750 | 45 | 2 | not Starfighter Command (Naval doctrine) | The navy is built round its big guns: every frigate, destroyer, cruiser and flagship of ours has 15% stronger shields and guns that reach 6% further. |
| Doctrines | Massed salvos | 850 | 50 | 3 | Line of Battle | The line fires as one: every frigate, destroyer, cruiser and flagship of ours deals 10% more damage. |
| Doctrines | Fortress worlds | 800 | 50 | 3 | not Expeditionary fleet (Grand strategy) | The Republic digs in: the station, yards, platforms and defense stations of ours have 25% more hull and 25% stronger shields, recharging 25% faster. |
| Doctrines | Citadel batteries | 900 | 50 | 4 | Fortress worlds | Long-barrelled emplacements and drilled crews: the guns of our station, platforms and defense stations reach 12% further and fire 10% faster. |
| Doctrines | Expeditionary fleet | 800 | 50 | 3 | not Fortress worlds (Grand strategy) | The Republic carries the war out: every ship of ours flies 10% faster and is built 10% faster. |
| Doctrines | Forward supply | 900 | 50 | 4 | Expeditionary fleet | Tenders and spare parts with every squadron: every ship of ours has 8% more hull, and its shields recharge 30% faster. |
| Bastion Command | Turbolaser emplacements | 700 | 45 | 1 | - | A targeting array on a habitat by the Bastion's core: its turbolasers hit 25% harder while the array stands. |
| Bastion Command | Advanced refineries | 600 | 40 | 1 | - | A refinery on a habitat by the Bastion's core: mining platforms bring in 25% more credits while it stands. |
| Bastion Command | Repair docks | 800 | 45 | 2 | Turbolaser emplacements | A repair dock on the Bastion's south docking module: our ships near it repair 2% of their hull a second while it stands. |
| Starfighter Corps | Reinforced hulls | 400 | 30 | 1 | - | Lance interceptors get 25% more hull. |
| Starfighter Corps | Proton payload | 500 | 35 | 2 | Reinforced hulls | Lasers and torpedoes deal 25% more damage. |
| Starfighter Corps | Flak tracking | 450 | 30 | 1 | - | Halberd guns deal 20% more damage. |
| Starfighter Corps | Afterburners | 350 | 25 | 1 | Flak tracking | Halberds fly 20% faster. |
| Starfighter Corps | Engineer wing | 300 | 25 | 1 | - | Trains clone engineers for the hangar: unlocks the Suture repair fighter and its Field repair. |
| Starfighter Corps | Heavy payload | 550 | 35 | 2 | Reinforced hulls | Hammer bombs deal 25% more damage. |
| Escort Squadrons | Veteran work crews | 600 | 40 | 2 | - | Mercy corvettes repair 40% faster. |
| Escort Squadrons | Deflector upgrade | 600 | 40 | 2 | - | Warden shields 30% stronger, recharging faster. |
| Escort Squadrons | Point-defence computers | 650 | 40 | 2 | Deflector upgrade | Warden guns fire 15% faster. |
| Escort Squadrons | Projector arrays | 650 | 40 | 2 | Deflector upgrade | Sentinel projectors pour more power into the fleet's shields: ships in their reach recharge 150% faster instead of 100%. |
| Escort Squadrons | Wide-field emitters | 600 | 40 | 2 | Projector arrays | Sentinel projectors reach 25% further, and its own shields are 20% stronger. |
| Battle Line | Heavy capacitors | 900 | 50 | 3 | - | Paladin turbolasers deal 20% more damage. |
| Battle Line | Armour plating | 800 | 45 | 3 | Heavy capacitors | Paladins get 25% more hull. |
| Battle Line | Fleet targeting array | 1200 | 60 | 4 | Heavy capacitors | Sovereign guns reach 15% further. |
| Battle Line | Reinforced shield bulbs | 1200 | 60 | 4 | Fleet targeting array | Sovereign shields 30% stronger, recharging faster. |
| Battle Line | Fleet command | 1100 | 55 | 4 | Heavy capacitors | The Resolute's command bridge links more of the fleet: its fire control reaches 20% further and adds 5% more damage. |
| Battle Line | Flight deck crews | 1100 | 55 | 4 | Fleet command | Resolutes launch Lance squadrons faster and keep one more squadron out. |
| Battle Line | Rushed construction | 800 | 45 | 3 | - | Crews trained to launch a warship before it is finished: the Capital Yard can rush out the ship it is building once it is half done (Rush launch). |

**Confederacy**

| Branch | Research | Credits | Seconds | Station level | Needs | What it does |
| --- | --- | ---: | ---: | ---: | --- | --- |
| Directives | Drone saturation | 650 | 40 | 2 | not Siege directive (Production directive) | The foundries turn out small craft without pause: every strike craft, gunship and corvette of ours is built 25% faster and has 10% more hull. |
| Directives | Networked wings | 800 | 45 | 3 | Drone saturation | Every drone shares one firing solution: the guns of our strike craft, gunships and corvettes fire 12% faster. |
| Directives | Siege directive | 750 | 45 | 2 | not Drone saturation (Production directive) | The foundries turn out heavy hulls and the guns for them: every frigate, destroyer, cruiser and flagship of ours deals 12% more damage. |
| Directives | Breaching batteries | 850 | 50 | 3 | Siege directive | Longer accelerator rails on every heavy hull: the guns of our frigates, destroyers, cruisers and flagships reach 10% further. |
| Directives | Overclocked reactors | 800 | 45 | 3 | not Foundry worlds (Core directive) | Every reactor run past its limits: every ship of ours flies 12% faster and fires 10% faster, and has 8% less hull for it. |
| Directives | Surge capacitors | 900 | 50 | 4 | Overclocked reactors | What the overclocked reactors spare goes to the guns: every ship of ours deals 8% more damage. |
| Directives | Foundry worlds | 800 | 50 | 3 | Strip refineries; not Overclocked reactors (Core directive) | The reactors feed the foundries: Extraction Rigs bring in 15% more credits while the refinery stands, and every ship of ours is built 10% faster. |
| Directives | Assembly lines | 900 | 50 | 4 | Foundry worlds | Hulls come off the line half-armed and are finished on the way out: every ship of ours is built another 15% faster. |
| Command Hub | Fire-control mast | 700 | 45 | 1 | - | A fire-control mast on the hub: its batteries hit 25% harder while the mast stands. |
| Command Hub | Strip refineries | 600 | 40 | 1 | - | A refinery module on the hub: Extraction Rigs bring in 25% more credits while it stands. |
| Command Hub | Salvage cranes | 800 | 45 | 2 | Fire-control mast | A salvage crane on the hub: our ships near it repair 1.5% of their hull a second while it stands. |
| Drone Wings | Overdriven thrusters | 350 | 25 | 1 | - | Talons fly 20% faster. |
| Drone Wings | Hot-loaded cannons | 450 | 35 | 2 | Overdriven thrusters | Talon cannons and torpedoes deal 25% more damage. |
| Drone Wings | Forward capacitors | 450 | 30 | 1 | - | Raptor guns deal 20% more damage. |
| Drone Wings | Rapid cyclers | 450 | 30 | 1 | Forward capacitors | Raptor guns fire 15% faster. |
| Drone Wings | Salvage wing | 300 | 25 | 1 | - | Fits out a salvage wing in the hub's hangar: unlocks the Patchwork repair fighter and its Field repair. |
| Drone Wings | Shaped-charge warheads | 500 | 35 | 2 | Overdriven thrusters | Havoc torpedoes deal 25% more damage. |
| Drone Wings | Strike boosters | 400 | 30 | 2 | Shaped-charge warheads | Havocs fly 20% faster. |
| Hunter Packs | Salvage crews | 550 | 35 | 2 | - | Reclaimers repair 30% faster. |
| Hunter Packs | Supercooled lance | 700 | 40 | 2 | - | Breaker guns fire 20% faster. |
| Hunter Packs | Focusing array | 650 | 40 | 2 | Supercooled lance | Breaker guns reach 15% further. |
| Hunter Packs | Shield breakers | 700 | 40 | 2 | Supercooled lance | Breaker guns tear into shields 30% harder; the hull underneath takes the same as before. |
| Hunter Packs | Boom accelerators | 650 | 40 | 2 | - | Lancer guns deal 20% more damage. |
| Hunter Packs | Bolted armour | 600 | 40 | 2 | Boom accelerators | Lancers get 25% more hull. |
| Dominion Line | Siege capacitors | 900 | 50 | 3 | - | Harrow guns deal 20% more damage. |
| Dominion Line | Flanking drives | 700 | 40 | 3 | Siege capacitors | Harrows fly 20% faster. |
| Dominion Line | Battle network | 1100 | 55 | 4 | Siege capacitors | Tyrant guns reach 15% further. |
| Dominion Line | Fire-control net | 1100 | 55 | 4 | Battle network | The Tyrant's fire-control tower links more of the fleet: its aura reaches 20% further and adds 5% more damage. |
| Dominion Line | Assault hangars | 1200 | 60 | 4 | Siege capacitors | Dominators launch Talons faster and keep one more squadron out. |
| Dominion Line | Overcharged batteries | 1200 | 60 | 4 | Assault hangars | Dominator guns fire 15% faster. |
| Dominion Line | Hot-launch protocols | 800 | 45 | 3 | - | The yard crews are paid to ship hulls before they are done: the Dominion Shipworks can rush out the warship it is building once it is half done (Rush launch). |

**Swarm**

| Branch | Research | Credits | Seconds | Station level | Needs | What it does |
| --- | --- | ---: | ---: | ---: | --- | --- |
| Adaptations | Endless tide | 650 | 38 | 2 | not Apex strains (Brood path) | The hive breeds small and breeds often: every strike craft, gunship and Leech of ours hatches 20% faster and swims 10% faster. |
| Adaptations | Feeding frenzy | 750 | 42 | 3 | Endless tide | Blood in the water: every strike craft, gunship and Leech of ours deals 15% more damage. |
| Adaptations | Apex strains | 700 | 42 | 2 | not Endless tide (Brood path) | The hive breeds few and breeds them huge: every frigate, destroyer, cruiser and flagship of ours has 18% more hull, and it grows back 30% faster. |
| Adaptations | Bone plating | 800 | 45 | 3 | Apex strains | Bone ridges over every big body, and spurs on them: our frigates, destroyers, cruisers and flagships have another 10% hull and deal 8% more damage. |
| Adaptations | Corrosive strain | 750 | 42 | 3 | not Voracious feeders (Hive adaptation) | Every weapon organ secretes a film that eats energy fields: every ship of ours hits shields 20% harder, and deals 5% more damage. |
| Adaptations | Dissolving enzymes | 850 | 48 | 4 | Corrosive strain | The glands refill before the last volley lands: every ship of ours fires 8% faster. |
| Adaptations | Voracious feeders | 750 | 45 | 3 | Digestive organs; not Corrosive strain (Hive adaptation) | The hive eats first and fights after: Feeding Nodes bring in 20% more credits while the digestive organ stands, and every ship of ours hatches 10% faster. |
| Adaptations | Hive bloom | 850 | 48 | 4 | Voracious feeders | The well-fed hive spreads: our Hive Nexus, nurseries, nodes and defense growths have 20% more hull, and it grows back 50% faster. |
| Hive Nexus | Sensory stalks | 650 | 40 | 1 | - | A sensory stalk grows on the Hive Nexus: its spine batteries hit 25% harder while it stands. |
| Hive Nexus | Digestive organs | 600 | 36 | 1 | - | A digestive organ on the Hive Nexus: Feeding Nodes bring in 25% more credits while it stands. |
| Hive Nexus | Hive surge | 700 | 40 | 2 | Digestive organs | The Hive Nexus quickens every brood: all our ships hatch 10% faster. |
| Hive Nexus | Regeneration pools | 750 | 40 | 2 | Digestive organs | A regeneration pool on the Hive Nexus: our ships near it regrow 2% of their hull a second while it stands. |
| Hive Nexus | Rapid regrowth | 900 | 50 | 3 | Regeneration pools | Every living hull of ours, ships and structures alike, grows back 50% faster, and starts 30% sooner after a fight. |
| Broodlings | Brood cycles | 350 | 25 | 1 | - | Stingers hatch 30% faster. |
| Broodlings | Barbed spines | 450 | 32 | 2 | Brood cycles | Stinger barbs and stings deal 25% more damage. |
| Broodlings | Thickened carapace | 400 | 28 | 1 | - | Ravagers grow 25% more hull. |
| Broodlings | Twitch muscles | 450 | 28 | 1 | Thickened carapace | Ravager weapon organs fire 15% faster. |
| Broodlings | Mender strain | 300 | 22 | 1 | - | Breeds healers in the Hive Nexus: unlocks the Mender and its Field repair. |
| Broodlings | Caustic spores | 500 | 32 | 2 | Brood cycles | Brood spore sacs deal 25% more damage. |
| Hunters | Engorged sacs | 550 | 36 | 2 | - | Leeches grow 30% more hull, so they live long enough to feed. |
| Hunters | Deeper tendrils | 600 | 38 | 2 | Engorged sacs | Leech tendrils bite 30% harder, latch onto one more enemy at once, and pass on 20% more of what they drain. |
| Hunters | Chitin layering | 550 | 36 | 2 | - | Harvesters grow 25% more hull. |
| Hunters | Adaptive organs | 600 | 36 | 2 | Chitin layering | Harvester weapon organs adapt to their prey: 20% more damage. |
| Hunters | Barbed lance | 650 | 38 | 2 | Chitin layering | Impaler lances grow hooked barbs that tear as they go in: 25% more damage. |
| Hunters | Coiled sinews | 650 | 38 | 2 | Barbed lance | The sinews that drive the Impaler's lance coil tighter: it thrusts 20% faster. |
| Titans | Acid glands | 800 | 42 | 3 | - | Devourer weapon organs deal 20% more damage. |
| Titans | Engine sacs | 650 | 36 | 3 | Acid glands | Devourers swim 20% faster. |
| Titans | Brood chambers | 1100 | 55 | 4 | Acid glands | Leviathans spawn Stingers faster and keep a second brood out. |
| Titans | Ancient carapace | 1100 | 55 | 4 | Brood chambers | Leviathans grow 25% more hull. |
| Titans | Endless brood | 1100 | 55 | 4 | Acid glands | Broodmothers hatch Stingers faster and keep one more brood out. |
| Titans | Swollen wombs | 1100 | 55 | 4 | Endless brood | Broodmothers grow 20% more hull, and it grows back 50% faster. |
| Titans | Premature birth | 750 | 40 | 3 | - | Warships are pushed out of the pit before they are fully grown: the Leviathan Spawning Pit can rush out the warship it is growing once it is half grown (Rush launch). |

**In the sim.** `techBonus` adds a unit's own research and the doctrines that reach its class;
`finishResearch` applies a finished doctrine to every unit of the class already out. `researchLock`
refuses research that is given up, and since every order runs through the sim on every copy, a
tampered client can't have both ways. The server refuses such an order before it is sent on
(`order` in [`server/empires.ts`](server/empires.ts): the other way researched, queued, or ordered
earlier in the same tick). There is no new state: a doctrine is one more id in
a player's `techs`, so snapshots and battles saved before doctrines carry on (nothing is ruled out
in them, and research queued under the old tree finishes). `PROTOCOL` is 9.

**On the battlefield.** Research shows without drawing anything more
([`render.ts`](src/apps/games/empires/render.ts) `UPGRADED`): a ship whose guns were upgraded fires
longer, fatter bolts (a shot carries its shooter's damage research, `Shot.up`), and one made faster
burns bigger engines.

**The AI** ([`ai.ts`](src/apps/games/empires/ai.ts)) decides each fork once, `DOCTRINE_WAIT` seconds
(at its pace) after the station level that opens it, by the battle's own dice (`pickDoctrine`): each
way weighs what its class is worth to the admiral now on top of how much its profile and faction
like that class, so a carrier fleet mostly takes the strike craft's doctrine and a defensive admiral
its structures', but not always. What it decided is kept in its brain (and so in a snapshot) and
bought before other research. It then leans its ship orders a little towards the class its doctrine
reaches (`DOCTRINE_LEAN`). For the rest of the tree, research that opens the way to something worth
more counts for a share of that (`AHEAD`), so a first step is not skipped for doing little itself.

**The screen** ([`TechTree.tsx`](src/apps/games/empires/TechTree.tsx)): the two forks come first,
each a line of its own with a fork at its head, gold wires to its two ways and the word "or" where
they part until one is taken; then the station and the three ship branches, each a tree off its
head, a tile saying which ship it is for. A tile that is given up is struck through with a barred
mark ("Given up for ..."), and a way not yet taken says in its tooltip (on touch, in the detail
bar) what choosing it gives up.

**Balance.** `pnpm empires:tournament` reports, per faction, how often it led and, per doctrine, how
many sides took it, when, and how those sides did. Over 576 AI games (every pairing of factions and profiles, Medium and Hard, four maps, two seeds, both sides), the factions led 54% (Republic), 46% (Confederacy) and 49% (Swarm) of their games before the rework and 51%, 46% and 52% after it. Every doctrine is taken: of a faction's sides, 45% take Starfighter Command and 32% Line of Battle, 58% Drone saturation and 21% the Siege directive, 50% Endless tide and 21% Apex strains, at about minute seven; the second forks at minutes 11 to 18. The sides that took a first doctrine led 39% and 54% (Republic), 45% and 51% (Confederacy) and 70% and 70% (Swarm) of their games: Starfighter Command is the one that lags among AI admirals, who take it when their fleet is still mostly strike craft.

```sh
pnpm check:empires-tech       # the tree as written, forks, class-wide research, the AI's doctrines, old battles
pnpm empires:tournament 40 2  # AI against AI: factions and doctrines
```

### Conquest research

Galactic conquest's research is [`conquestResearch.ts`](src/apps/games/empires/conquestResearch.ts)
(the tree and the rules) and [`ConquestResearch.tsx`](src/apps/games/empires/ConquestResearch.tsx)
(the button and the screen). It is paid from the campaign's credits when queued, researched one piece
at a time over galaxy days (a queue of three, a full refund for what is cancelled), and kept on the
side in the save (`Side.research`).

**Four fields.** The fleet, industry, defence, and a fourth that is each faction's own (the
Republic Charter, the Machine Directives, Evolution). The first three are the same research for
every faction; the two doctrine forks are the faction's own from its skirmish tree, taken once for
the whole campaign.

**Planets matter.** Every kind of world belongs to one field (`FIELD_WORLDS`): gas giants, ice
giants and storm giants to the fleet; city, volcanic, barren and desert worlds to industry; crystal,
ice and tundra worlds to defence; jungle, ocean, swamp and toxic worlds to the faction's own. Each
such world a side holds makes that field's research 12% faster, up to four of them, and a field's
last step needs one held when it is started. The screen shows, per field, which kinds count, which
of ours they are and the pace that makes.

**What it gives.**

- **In every battle** (`battleTechs`, handed to the battle as `FleetSide.techs`): the *refits* give a
  whole branch of the skirmish tree already researched (strike craft, escorts, the line, the station's
  own research with its fire-control array and docks); a doctrine gives that skirmish doctrine and
  what is behind it; and a few pieces exist only here (`GC_BATTLE` in data.ts: hardened structures,
  planetary batteries, and two of each faction's own). An auto-resolved battle counts the same
  research on its paper strengths (`battleMods`).
- **On the map** (`effectsOf`): income, how fast ships, yards, defense stations and Command Stations
  are built, what yards and defense stations cost, and how fast research itself goes.
- **Locks** (`unlock`): the battleship and the dreadnought, a defense station's third level, and
  **Rush launch**, which is now the industry field's *Rushed construction* rather than something
  every Capital Yard at a level 3 station can do from the start.

The research every faction shares:

| Field | Research | Credits | Days | Needs | What it does |
| --- | --- | ---: | ---: | --- | --- |
| Fleet | Strike craft refits | 900 | 6 | - | In every battle our strike craft and gunships fight with all their research done. |
| Fleet | Escort refits | 1100 | 7 | - | In every battle our corvettes, frigates and destroyers fight with all their research done. |
| Fleet | The faction's first doctrine fork, one way or the other | 1500 | 8 | Strike craft refits for the strike craft's way, Escort refits for the warships'; not the other way | In every battle that skirmish doctrine and what is behind it are already researched. |
| Fleet | Battleship hulls | 1600 | 9 | Escort refits | Slips and crews for a second kind of flagship: the faction's battleship can be built (at a Capital Yard with its Capital slip). |
| Fleet | Line refits | 1800 | 10 | Escort refits | In every battle our cruisers and flagships fight with all their research done. |
| Fleet | Dreadnought hulls | 2600 | 12 | Battleship hulls; a gas giant, ice giant or storm giant held | The biggest hull there is: the faction's dreadnought can be built (at a Capital Yard with its Capital slip). |
| Industry | Trade charters | 800 | 5 | - | Chartered convoys between our worlds: planets bring in 10% more. |
| Industry | Prefabricated yards | 900 | 6 | - | Yards and expansions shipped in sections: they cost 20% less and go up 25% faster. |
| Industry | Rushed construction | 700 | 5 | - | Yard crews trained to launch a warship before it is finished: a Capital Yard at a station of level 3 can Rush launch the ship it is building once it is half done. |
| Industry | Sector economy | 1700 | 9 | Trade charters | Our worlds trade with each other as one market: planets bring in another 15%. |
| Industry | Research institutes | 1400 | 8 | Trade charters | Laboratories on our richest worlds: all research goes 25% faster. |
| Industry | Assembly lines | 1500 | 8 | Prefabricated yards | Every yard builds to one pattern: ships are built 15% faster. |
| Industry | Orbital foundries | 2600 | 12 | Assembly lines; a city, volcanic, barren or desert world held | Foundries in orbit feed every slip: ships are built another 20% faster. |
| Defence | Station engineering | 800 | 5 | - | Standard hull sections for every station: a Command Station and its levels go up 30% faster. |
| Defence | Station refits | 1000 | 6 | - | In every battle our Command Stations fight with their own research done: the fire-control array on their guns and the repair docks for our ships. |
| Defence | Orbital engineering | 1400 | 8 | Station engineering | Defense stations, their levels and their modules cost 20% less and go up 25% faster. |
| Defence | Hardened structures | 1600 | 9 | Station refits | In every battle our stations, yards and defense stations have 20% more hull and 25% stronger shields, recharging 25% faster. |
| Defence | Fortress stations | 1500 | 8 | Orbital engineering | A defense station can be raised to its third and highest level: four module slots. |
| Defence | Planetary batteries | 2400 | 12 | Hardened structures; a crystal, ice or tundra world held | In every battle the guns of our stations and defense stations reach 12% further and fire 12% faster. |

Each faction's own field (its last step is its second doctrine fork):

**Republic**: Republic Charter

| Research | Credits | Days | Needs | What it does |
| --- | ---: | ---: | --- | --- |
| Senate levies | 900 | 6 | - | Every world pays its share: planets bring in 8% more. |
| Deflector academies | 1100 | 7 | - | In every battle our ships have 15% stronger shields, recharging 20% faster. |
| War colleges | 1400 | 8 | Senate levies | Officers taught to think: all research goes 20% faster. |
| Corps of engineers | 1400 | 8 | Deflector academies | Yards, expansions and defense stations cost 15% less. |
| Fortress worlds | 2200 | 11 | War colleges; not Expeditionary fleet; a jungle, ocean, swamp or toxic world held | In every battle Fortress worlds and Citadel batteries are already researched. |
| Expeditionary fleet | 2200 | 11 | Corps of engineers; not Fortress worlds; a jungle, ocean, swamp or toxic world held | In every battle Expeditionary fleet and Forward supply are already researched. |

**Confederacy**: Machine Directives

| Research | Credits | Days | Needs | What it does |
| --- | ---: | ---: | --- | --- |
| Automated foundries | 900 | 6 | - | Foundries that never stop: ships are built 10% faster. |
| Networked targeting | 1100 | 7 | - | In every battle our ships deal 8% more damage. |
| Salvage protocols | 1400 | 8 | Automated foundries | Nothing is wasted: yards, expansions and defense stations cost 20% less. |
| Kill-chain relays | 1500 | 8 | Networked targeting | In every battle our ships' guns reach 6% further and fire 5% faster. |
| Overclocked reactors | 2200 | 11 | Salvage protocols; not Foundry worlds; a jungle, ocean, swamp or toxic world held | In every battle Overclocked reactors and Surge capacitors are already researched. |
| Foundry worlds | 2200 | 11 | Kill-chain relays; not Overclocked reactors; a jungle, ocean, swamp or toxic world held | In every battle Foundry worlds and Assembly lines are already researched. |

**Swarm**: Evolution

| Research | Credits | Days | Needs | What it does |
| --- | ---: | ---: | --- | --- |
| Spawning pools | 900 | 6 | - | Pools on every world of ours: ships hatch 12% faster. |
| Adaptive carapace | 1100 | 7 | - | In every battle our ships have 10% more hull, and it grows back 30% faster. |
| Consuming hunger | 1400 | 8 | Spawning pools | Every world is stripped a little deeper: planets bring in 12% more. |
| Symbiotic hulls | 1500 | 8 | Adaptive carapace | In every battle our ships have another 5% hull, and it starts growing back 30% sooner after a fight. |
| Corrosive strain | 2200 | 11 | Consuming hunger; not Voracious feeders; a jungle, ocean, swamp or toxic world held | In every battle Corrosive strain and Dissolving enzymes are already researched. |
| Voracious feeders | 2200 | 11 | Symbiotic hulls; not Corrosive strain; a jungle, ocean, swamp or toxic world held | In every battle Voracious feeders and Hive bloom are already researched. |

**Saves.** `Galaxy.v` is 6. A save from before research loads with, for every side, the research
behind what its campaign already allowed (`LEGACY`: both flagship hulls, the third defense station
level and Rush launch) and nothing else, so nothing a player or an AI had is taken away.

**The AI** researches too (`pickResearch`, from `galaxyAi`): one piece at a time once it can pay for
it with credits left for the fleet, the field it wants by how it plays (a defensive admiral its
defence, an offensive one its fleet), cheaper research first, income early, a field more for each
world of its kind it holds, and the flagship hulls once it has a Capital Yard. Its own dice settle
near-ties and its forks, so a campaign researches the same from its seed and from a save.

**The screen.** One **Research** button in the galaxy map's top bar: a bar fills while something is
researched, a gold mark shows while nothing is and there are the credits to start something, and a
toast says when a piece is done. It opens a full-screen panel over the map (the campaign carries on
behind it) drawn with the skirmish tree's own tiles, wires and queue: a line per field, headed by
what the field draws on from the map. It stays on the narrowest phones, where the shipyards button
goes.

```sh
pnpm check:empires-gc-research   # research over campaign time, saves, old saves, the AI, and what a battle starts with
```


## Empires At War rush launch

A desperate measure for a base under attack. Once **Rushed construction** (the droids' **Hasty
assembly protocols**) is researched (800 credits, 45 s, station level 3, and it needs a Capital Yard
standing; it shows on the tech tree's Capital Yard line), the Capital Yard's build queue shows a
**Rush launch** button beside the ship in progress (not for fleet-inventory builds). It is always
there, so it can be found: disabled as **locked** (the tooltip names the research needed), **at 50%**
until the ship is half built, and **Rush launch · 1:12** while the yard cools down; enabled as
**Rush launch (62%)** otherwise. A click sends it out now; on
a touch screen the button is held for 0.6 s (a ring fills round it) so a stray tap can't do it.

- The ship flies out of the berth with its hull at the share that was built, no shields, and as many of its
  turrets and modules as were still to be built not yet installed: the ones furthest aft, drawn as
  scaffolding (not smoke or fire), and they don't fire or work. Its card and tooltip say
  "Rushed: 3 of 11 turrets and modules not yet installed · 23 s of work to finish it".
- Finishing it takes the build time it had left, at the build pace, only while a Drydock, repair
  craft or engineers work on it (engineers ordered onto it, or idle ones nearby by themselves);
  several of them don't make it faster. Its unbuilt hull fills in and its parts go on one by one
  (whole) as it goes, free of credits. Ordinary repairs (the Drydock's 2.5%/s, repair docks, repair
  tenders, Field repair, Damage control) mend battle damage but never the unbuilt hull
  (`hullCap`), so rushing never gets a ship out finished sooner.
- The yard can't rush again for `RUSH.cooldown` (120 s), and the next ship it starts takes
  `RUSH.slowdown` (25%) longer. `RUSH` in [`data.ts`](src/apps/games/empires/data.ts) holds the
  numbers; in a dev build the F9 cheats can change them live on a local battle (`World.rushTune`).
- It is an order like any other (`rush`), checked by the server and deterministic. The AI admirals
  research it by profile (Defensive as soon as it can pay, Balanced with credits to spare, Offensive
  only when rich) and rush only with their base under a real attack, or with the enemy's warships
  near home well outnumbering theirs.
- On the galaxy map, Rush launch comes with the industry field's *Rushed construction* (see
  "Conquest research"; campaigns from before research keep it). A campaign battle starts with empty
  yard queues, so the battle's own Rush launch doesn't come up there.

```sh
pnpm check:empires-rush   # the gates, the ship as it launches, finishing it, cooldown and slowdown, save and restore, the AI
```

## Empires At War defense stations in skirmishes

Skirmishes and multiplayer battles have Galactic conquest's defense stations too: the same Bastion,
Bulwark and Guardian, their three levels, modules, prices, names and models (data.ts `ORBITALS`,
`defenseType`, which is `orbitalType` with a price and a build time; see *Galactic conquest orbit
view and defense stations* above for the stations themselves).

- **The lobby** (the skirmish setup and the multiplayer lobby, where only the host changes it):
  *Defense stations* Off, 1, 2, 3, 4 or 6 per player (`DEFENSE_STEPS`), 2 by default
  (`DEFENSE_DEFAULT`). It is part of the match config (`MatchInfo.stations`, `World.defense`),
  cleaned by the server (`cleanDefense`); a lobby, setup or match without it gets the default. Off:
  engineers have no defense station card, the AI builds none, and the orders are refused by the
  protocol (`cleanCmd`) and by the sim. A battle saved before them (no `defense` in its world) plays
  on as before, with them off.
- **Building:** the engineers' Build section has a *Defense station* card beside the yards, with
  its price, how long the selected crew take and how many we have of the limit ("1/2"). Placed like
  a yard (the ghost, turning it, the action wheel's *Build defense station* and the pinned spot on a
  touch screen), inside the build radius and clear of everything a yard keeps clear of, by the size
  it grows to at level 3 (so it always has room to). It goes up at level 1 with one empty slot,
  welded by engineers at a yard's pace (one squadron's time is the galaxy's over `SHIP_TIME`).
  The limit counts the ones standing and going up (`fortLock`); a destroyed one leaves no ruin and
  frees its place.
- **Levels and modules:** selecting one opens its card (Hud.tsx `FortDetail`): its upgrade to the
  next level, its slots (1, 2 and 4 by level) and, for the slot picked, the five modules (fitting a
  filled slot swaps its module once it's done). The station does the work itself, up to three jobs
  queued (`DEFENSE_QUEUE`), one at a time; a job clicked again is called off, refunded in full (an
  upgrade called off takes the modules waiting for its slots with it), and work lost with the
  station is paid back. A slot the queued upgrade brings may be fitted already. Prices are the
  galaxy's; times are the galaxy's over `SHIP_TIME` (1.5):

  | | Republic: Bastion | Confederacy: Bulwark | Swarm: Guardian |
  | --- | --- | --- | --- |
  | Level 1 (station level 1) | Watchpost: 700, 27 s | Gun Post: 750, 27 s | Spore: 600, 23 s |
  | Level 2 (station level 2) | Battle Station: 900, 33 s | Battle Station: 950, 33 s | Bloom: 800, 29 s |
  | Level 3 (station level 3) | Redoubt: 1300, 43 s | Keep: 1400, 43 s | Hive: 1150, 37 s |

  Modules take 9 to 16 s. Each is a part of the station, drawn on its model, that can be shot off:
  batteries, flak and launchers fire, a shield generator gives shields (the Swarm's regeneration
  pool more hull, regrowing faster), a hangar keeps a squadron of the faction's interceptors in the
  air (its first one launches as soon as it's fitted). A repair crew (*Repair*) rebuilds every
  module that was shot off; engineers weld one back for `REBUILD_MODULE` of its price.
- **The AI** (ai.ts `planForts`, Style `forts` and `fortTop`): a Defensive admiral wants one from
  station level 2 and raises it to level 2, a Balanced one one from level 3 and an Offensive one
  one at level 4, both left at level 1, all within the limit (more turned the AI-only tournaments
  into stalls: bases a wave can't crack). It puts one up between its station and the nearest enemy
  with its engineers while its base is quiet, saves up for the first module of each (picked by what
  the enemy flies, data.ts `orbitalPick`, as the galaxy AI arms its own), fits the rest and the
  upgrades with credits to spare, and sends repair crews like for any structure.
  `DEFENSE=0 node scripts/empires-tournament.ts …` plays the tournament with them off (exactly the
  battles from before them). All of it goes through the same orders
  as a player's (`fortUp`, `fortFit`, `cancelFort`, `place`), so lockstep holds.
- **Codex and tech tree:** the Codex lists each side's defense station under Structures, with a
  level picker, its slots filled, and its levels and modules; the tech tree has a line of its
  levels and modules (ordered on each station's card).

```sh
pnpm check:empires-sk-defense   # the lobby's limit and Off, placement, levels and slots, modules and swaps, refunds, combat, repairs, the AI, old saves
```

## Empires At War beacons, idle strike craft and defense platforms on ore

- **Beacons see.** A capture beacon a team holds is a pair of eyes for every player on it:
  `BEACON_SENSOR` (900 as written, 990 at the battlefield's scale, a frigate's sensors about) round
  it, on top of the fleet cap (`BEACON_POP`, +6) and income (`BEACON_INCOME`, 90 credits a minute)
  it already gave. It counts wherever sight does (sim.ts `eyesOf`: the ships and structures, then
  the beacons held): the fog of war and the fog grid, the minimap, what the AI sees (`sight`,
  `canSee`), sparks and ruins drawn in the fog, and where reinforcements may be called in. A
  neutral or half-taken beacon sees nothing, and one that is lost stops seeing for its old holder
  at once. Hovering over a beacon (the action wheel's *Beacon info* on a touch screen) shows what it
  gives; the top bar's fleet cell spells out the cap (base, station levels, beacons held) and the
  beacon cell what each one gives.
- **Idle strike craft hold station.** Fighters, bombers and the like with no orders and nothing to
  fight (alone at their spot, round their carrier, or escorting a ship that waits) fly a slow, wide
  circle round it (sim.ts `loiter`): `IDLE_PACE` (45%) of their speed, on a 130 to 208 radius by
  craft, with half their turn rate (`IDLE_TURN`), where they used to buzz round a tight 70 to 124
  ring at 65%. Further out than a couple of radii they come back quicker (up to 80%, full turns);
  round a carrier under way the circle moves with it and they add its pace to theirs. A
  target or an order takes them out of it straight away: picking up an enemy is as quick as ever
  (the same look round every 0.4 to 0.7 s) and they're at full speed within a second. The engine
  glow follows the speed. The defense wing still parks in its slots round the station.
- **Defense platforms on ore** (the lobby's *Battle settings*, beside *Defense stations*; in the
  multiplayer lobby only the host changes it): Off by default, and then surveyed ore takes only a
  mining platform: the ore card has no gun, flak or all-round platform, the sim refuses one
  (`cantSite`, World `oreDefense`, `oreGuns`) and so does the protocol (`cleanCmd`). On, it's as it
  always was. It is part of the match config (`MatchInfo.oreDefense`, set by the server from the
  lobby, only `true` or `false`). A skirmish setup saved before the choice comes back with it off,
  as a new lobby has it; a battle saved before it (no `oreDefense` in its world) and a match from
  before it play on with them on, as they were. Galactic conquest's fleet battles build nothing, so
  it doesn't apply there. The AI builds none with them off, and the money goes to its fleet.
  (Admirals fill their claims with mines first, so they seldom built one even before; a defense
  station more in their place was tried and turned more of the AI-only tournaments into stalls.)
  `ORE_DEFENSE=1 node scripts/empires-tournament.ts …` plays the tournament with them on.

```sh
pnpm check:empires-mechanics   # 13-15: beacon vision on capture and loss, idle strike craft pace and response, the ore switch, old saves, the AI
pnpm check:empires             # also a battle with defense platforms on ore, frozen with them standing
```

## Empires At War saving and loading

A single-player skirmish can be saved and loaded. (A campaign saves itself into its slot, battles
included, and a multiplayer battle belongs to the server: neither has Save or Load in its battle
menu, and the quick keys do nothing there.)

- **Save battle…** in the battle menu (Esc, or the menu button in the top bar, which is how a
  touch screen gets there) saves the battle under a name. The name starts as the map and the
  battle time. **Save as a new save** takes a free slot; **Save over** on any save in the list
  replaces it, after asking, and keeps its name unless a new one was typed. There are 20 slots
  (`SAVE_SLOTS`).
- **Quicksave** (F6) and **Quickload** (F8) use one slot of their own beside the 20, named
  Quicksave. Both keys can be rebound in Settings → Keybinds, under Game, and both are buttons in
  the battle menu, so they need no keyboard. Quickload asks first. A quicksave says how it went in
  a message, even with messages switched off.
- **Load battle…** is in the skirmish lobby's header and in the battle menu. The list shows each
  save's name, map, who fought whom (your side first), how long the battle had run and when it was
  saved, newest first, with a × to delete it (asked once more). Loading from inside a battle asks
  first, because the battle being played is given up for the loaded one.
- A battle can be saved once it has started (not while the station is still being placed) and
  until it is over.

A save holds the lobby setup and the same snapshot a reload carries on from
([`snapshot.ts`](src/apps/games/empires/snapshot.ts)): every ship with its damage and orders, the
shots in flight, the AI admirals' plans, the camera, the selection, the control groups and the game
speed. The world is frozen whole rather than field by field, so anything the simulation learns to
keep is saved with it. A loaded battle goes on exactly as the one that was never saved would have.
Once loaded it is this window's battle: it is kept for a reload every ten seconds like any other,
and the save stays as it was until it is saved over.

**Where saves are kept.** In this browser, on this device, the way campaigns are
([`skirmishSaves.ts`](src/apps/games/empires/skirmishSaves.ts): `mvlos.empires.skirmishes` lists
the slots, `mvlos.empires.skirmish.<id>` holds one). They do not follow the account to another
device, and clearing the site's data removes them. The OS and `/play/empires` share them. A
browser gives a site about five million characters, and a late battle is half a megabyte of text
or more, so a slot is stored gzipped (`CompressionStream`), about thirteen times smaller: a
28-minute battle with six admirals and 180 units alive (547 ships, counting every fighter) is
592 K characters as text and 46 K stored, so all 21 slots at that size take under 1 M. A browser
without `CompressionStream` stores the text as it is, and fits fewer.

**When saving fails** the battle carries on untouched and the message says why: every slot in
use, the browser's storage full (delete an older save), or the browser letting the game keep
nothing at all (private mode, storage switched off). A slot is replaced in one go, so a save that
does not fit leaves the one it was to replace as it was.

**Versions.** A slot carries the save version (`SAVE_V`) and the world inside it its own
(`snapshot.ts`). Loading checks a save before the battle being played is given up for it: a world
from an earlier version is brought up to date where `restoreWorld` can, and otherwise the list
says it was saved by an older version of the game and can't be carried on. A save from a newer
version (a tab still on the old page) asks for a reload, and one that can't be read says so.

```sh
pnpm check:empires-saves   # save at 14 min, load into a fresh battle, 3 min more: hashes agree; slots, full and blocked storage, other versions
```

[`scripts/empires-saves.ts`](scripts/empires-saves.ts) saves a six-admiral battle through the
game's own save path into a store in memory, loads it into a fresh world with fresh admirals, and
runs both on (and a third loaded from a save without gzip), comparing state hashes every
second. It prints the save's size, and takes the minutes before and after the save as arguments
(`node scripts/empires-saves.ts 28 1` for a late battle).

## Empires At War control groups and credits for allies

**Control groups** ([`groups.ts`](src/apps/games/empires/groups.ts)), as in classic RTS games:
**Ctrl+1…9 or 0** puts the selection in that group (ships, a yard, the station), **Shift+number**
adds the selection to it, the **number** selects it, and pressing it twice within 300 ms also brings
the camera to it. A group of one yard or the station opens its build panel, as selecting it does.
The groups that hold anything show as a strip of chips on the selection panel (key, the main unit's
picture, how many): a click selects, a double click looks. On a touch screen the strip sits by the
touch bar: tap to select, double-tap to look, long-press for Set to selection, Add selection and
Clear group, and "+ Group" saves the selection as the next free group.
- They are the player's own view, never orders: they never go through the lockstep protocol, units
  that die or change hands drop out, and a saved battle keeps them with the selection.
- The group keys and both modifiers are in Settings, on the Keybinds tab (Ctrl, Shift or Ctrl+Shift;
  picking the other's modifier swaps them). Alt is never one: the OS uses Alt+number for workspaces.
- Ctrl+number is also the browser's tab switch. The battle takes the key press (`preventDefault`),
  which stops Chromium switching tabs (Firefox on Linux uses Alt+number for tabs, so Ctrl+number
  reaches the page anyway); in the browser's own fullscreen the number keys are also locked to the
  page with the Keyboard Lock API where it exists. A browser that still switches tabs: set groups
  with Ctrl+Shift instead.

**Credits for allies:** in a team battle (multiplayer or a skirmish with AI allies) the send button
beside the credits opens a panel: pick an ally (their credits show), an amount (+250, +500, +1,000,
Half, All but 100, or typed) and send. The ally gets "Vex sent you 1,000 credits" with a sound, the
sender a message too, and both see it in the economy panel.
- It is an order (`give`), deterministic: whole credits above 0, only to a teammate still in the
  battle, at most what the sender has, and one a second at most (`GIFT_COOLDOWN`). The server
  refuses the rest before they reach the turn, with the reason as a message, and takes one a tick.
- AI allies take gifts like anyone. An AI admiral with 3,000 credits or more also sends a teammate
  who is a person and down to under 200 credits 500 of its own, at most once in 90 s (`AID` in
  [`ai.ts`](src/apps/games/empires/ai.ts)).
- No allies (one against one, every player for themselves) or galactic conquest: no button.

```sh
pnpm check:empires-groups   # set, add, select, dead units dropping out, the bar, a double press, the keys
pnpm check:empires-allies   # the sim's rules and the AI, then a 2 v 2 on a real server: a gift in sync, refusals, a burst, repair orders on enemies refused
```

The game's Settings (main menu, and the battle menu) are tabbed: Sound, Controls, Camera, Gameplay,
Keybinds and Multiplayer. Controls is edge scrolling, Camera is how fast the view scrolls, and
Gameplay is the battlefield and the shipyard. Key bindings live on the Keybinds tab, not as their
own item on the main menu. How to play is off the main menu for now; the battle menu still opens it.

## Empires At War dock points

Dragging a floating window (the tactical map, economy, fleet inventory, players; on the galaxy map the
map, planet dock, fleets, economy and selection) shows small anchors at the places it can snap to,
the nearest one lit with an outline of where the window would land ([`src/apps/games/empires/dock.ts`](src/apps/games/empires/dock.ts),
drawn by `Floating` in `Hud.tsx`). Let go within 44 px (64 px for a finger) of one and it sits there exactly;
anywhere else it stays where it was dropped, as before. The places are the window's own **default spot**
(always first: snapping there clears its moved entry, so it follows the default again) and eight dock
points: the four corners, top centre, bottom centre and the left and right middles, 8 px from the edges
and 56 px under the top. A window on a dock point is stored in the layout as `{ dock }`, not pixels, so
it stays on that corner or edge when the screen is resized or the window grows; layouts saved with
pixels load as they were. Hold **Shift** while dragging to place a window freely, with no anchors.
*Settings → Apps → Empires At War → Snap windows to dock points* (and the game's Settings, Gameplay
tab) turns it off; it is on by default. Windows the phone layout pins in place (the tactical map on touch
screens) don't take part.

## Empires At War battle camera

The battle camera is moved by the pan keys (WASD by default, and the arrow keys always), the screen
edges (Settings → Controls), a middle-button drag, the wheel, and on a touch screen a one-finger
drag and a pinch. How it moves under the hand is in
[`camera.ts`](src/apps/games/empires/camera.ts), wired into the battle loop and pointer handlers in
[`EmpiresAtWar.tsx`](src/apps/games/EmpiresAtWar.tsx):

- **Keys and edges** build up to speed and run out again rather than switching on and off: the
  speed closes 90% of the gap in about an eighth of a second when a key goes down (`PAN_ACCEL`) and
  a sixth when it comes up (`PAN_BRAKE`). At the default scroll speed (900 px/s) a held key carries
  on about 64 px after it is let go, and a quick tap still moves the view about 50 px, as it did.
- **A drag let go while moving glides on** and settles: the speed of the pointer over its last 90 ms
  carries the view on for speed ÷ 6 pixels after a finger (`GLIDE_TOUCH`) and speed ÷ 10 after the
  middle mouse button (`GLIDE_MOUSE`), most of it in the first 0.4 s. A pointer that stopped before
  it lifted leaves the view where it is. A press on the battlefield stops a glide dead, and the tap
  that catches one is only that: it selects nothing and orders nothing.
- **The map's edges give a little** instead of stopping hard: pulled past its limit, the view
  follows less and less (never more than `BAND`, 64 px) and springs back in about a third of a
  second when let go. The limits themselves are where they were.
- **Zoom:** the wheel and the zoom keys ease towards their goal around the pointer (or the middle of
  the screen), as before. A pinch is direct: the spot under the middle of the two fingers stays
  under it, as they spread and as they move, so two fingers pan and zoom in one gesture.
- **The game's own jumps** (the tactical map, look at selection, look at the last alert, select
  station or yard, control group double taps, a clicked message) are immediate and land exactly:
  they stop whatever the camera was doing.

All of it runs on real frame time with exact exponentials, in screen pixels: it is the same at 60
and at 240 frames a second, paused, and at any game speed. It never reaches the simulation. Only
the player's input moves the camera this way: with no input and nothing gliding the camera isn't
touched, and one set from outside (the dev console's `__ew.cam`, the performance scenes) stops any
motion and stays exactly where it was put. A battle snapshot stores where the camera comes to rest,
not a spot in the middle of a glide.

*Camera glide* in the game's Settings (Gameplay tab, so a touch screen has it too) and in Settings →
Apps → Games switches all of this off: the view then starts and stops dead and the edges are hard,
as they used to be. The system's reduced-motion preference does the same.

### The start of a battle

A new battle opens close on your Command Station and pulls back to the playing view over a second
and a half (`INTRO_S`, `openBattle` in `EmpiresAtWar.tsx`), with one message saying what it takes to
win: *Battle stations! Destroy the enemy station to win.* (every enemy station, with more than one
enemy; in a conquest fleet battle, the enemy's ships and structures). That message shows whatever
the *Messages* setting says.

- **Where it ends:** at the same zoom for every faction, by the size of the screen: 160 world units
  (`OPEN_SPAN`) across 40 to 64 px (7% of the screen's shorter side), a little down and right of
  the station as before. That shows a new Command Station 120 to 190 px wide (the Confederacy's,
  which is taller, up to 285 px) with its first ships round it. It starts 2.6 times closer, centred
  on the station.
- **It is the camera only.** The battle runs from the first moment and nothing about the simulation
  waits for it or knows of it, so in multiplayer everyone's battle is the same whatever their camera
  does.
- **Any input ends it at once.** A press, a finger or the wheel on the battlefield stops it exactly
  where it is, so nothing moves under the pointer. Any other input (a key, a HUD button, a jump on
  the tactical map, a pan key or the pointer at a scrolling edge) ends it and lets the zoom finish
  the way a turn of the wheel does, in about a tenth of a second, so the view isn't left close up.
  A modifier key on its own doesn't count.
- **Which battles:** a skirmish when *Start battle* is pressed; a multiplayer battle and a conquest
  fleet battle (which have no station to place) when they appear, from where their camera already
  started. A fleet battle without a station of yours opens over the point your fleet jumps in at,
  1.6 times closer, ending at the zoom it always had. A battle carried on from a snapshot, or
  rejoined while it's under way, doesn't play it. A snapshot taken during it stores where it ends.
- With the system's reduced-motion preference the view simply starts where the move would have
  ended. *Camera glide* being off doesn't skip it.

## Empires At War on touch screens

Phones and tablets play the whole game by touch ([`src/apps/games/empires/Touch.tsx`](src/apps/games/empires/Touch.tsx)),
and mouse and keyboard play is unchanged: every touch path checks `pointerType === 'touch'` or the
`(pointer: coarse)` media query. Settings hides Controls, Camera and Keybinds there: a finger drags
the view and has no keys to bind.
- **Gestures:** tap to select, drag to pan (let go while moving and the view glides on), pinch to
  zoom and pan with two fingers, and double-tap a ship for all of its kind on screen (see *Empires
  At War battle camera*).
- **Action wheel:** a long press opens a radial wheel of context actions. In battle: move,
  attack-move, patrol, line, facing, attack, area attack, guard, rally, info. On the galaxy map:
  send fleet, add stop, shipyard, station, zoom.
- **Touch bar:** a sticky ⇧ Shift (queue, add to the selection, build five) and a ▢ Box mode (the
  next drag selects).
- **Long presses elsewhere:** on ship cards, control groups, the minimap, selection tiles, fleet inventory stacks and
  tech-tree slots. On anything else, a long press shows its tooltip.

On phone-sized screens the game opens in fullscreen:
- the HUD and galaxy panels become bottom sheets, with the minimap behind a button;
- the menus and lobby scroll and fit, with the lobby's launch bar always in view;
- portrait shows a hint to turn the phone sideways.

**The phone's unit card is compact:** the name, class, what it is doing, the hull and shield bars
and what it can do (hardpoints, an engineer's yards, upgrades). Its description, role and traits
are behind the ⓘ beside the name, which a tap opens and a second tap (or one anywhere else) closes;
a mouse still reads it on hover. A ship with hardpoints keeps its schematic, whose guns are tapped
to aim them. Build cards in the sheet lie on their side, so the whole name and the price fit its
one row.

**Choosing where to start** is one slim bar, not a dialog: the step (1/2, 2/2), what to do, and
Start battle. With a mouse it sits under the top bar; on a touch screen or a phone it docks along
the bottom, so the whole start area stays free to tap.

**No key is named on a touch screen.** A phone has no keyboard and no right button, so nothing
shown on one mentions them:
- every `<kbd>` in the game is hidden under `(pointer: coarse)`;
- text that names a key or a mouse button is written with `keyHint(key)` (" (H)", or nothing on
  touch) or `byPointer(mouse, finger)` from [`Touch.tsx`](src/apps/games/empires/Touch.tsx), which
  ask the same `(pointer: coarse)` question as `useCoarse` where no hook can run (a tooltip's
  string, a message). New text that names a key must use them.
- The galaxy map's and the orbit view's tips do too: a system's and a planet's say *tap*,
  *double-tap* and *long-press to send the selected fleet* on a touch screen, and the cards'
  *Click to …* lines say *Tap to …*.

## Empires At War interface: type, motion and the result screen

The interface is styled in [`empires.css`](src/apps/games/empires/empires.css) (and the `touch-*.css`,
`codex.css`, `inventory.css` and `planetmap.css` files beside it), all under `.ew-root`.

**Type.** Two faces, both served by the OS itself, so the game reads the same on every machine and
at `/play/empires`: **Space Grotesk** (`--ew-body`) for everything that is read, **Orbitron**
(`--ew-display`) for headings and the big figures. Nothing falls back to the system font on purpose,
and no rule writes its own pixel size: sizes come from one scale of CSS variables on `.ew-root`.

| Step | Size | For |
| --- | --- | --- |
| `--ew-fs-micro` | 10px | key hints, badges, the smallest card lines |
| `--ew-fs-xs` | 11px | captions, small labels |
| `--ew-fs-sm` | 12px | secondary text |
| `--ew-fs-md` | 13px | body |
| `--ew-fs-lg` | 15px | emphasised values, list titles |
| `--ew-fs-xl` | 18px | panel and dialog titles |
| `--ew-fs-2xl` | 22px | screen titles |
| `--ew-fs-3xl` | 30px | the one headline on a screen |
| `--ew-fs-hero` | 40 to 88px, by the screen's width | the verdict when a battle ends, and nothing else |

- **Figures** are tabular everywhere (`font-variant-numeric: tabular-nums` on `.ew-root`), so
  credits, timers and counts keep their column while they change. That is why sizes and faces are
  set with the longhand properties: the `font` shorthand resets it. Orbitron has no tabular
  figures, so the big top-bar figures can still shift by a pixel or two as their digits change.
- **Symbols** written as text (⇧, arrows) fall back to the OS's JetBrains Mono, second in both
  stacks, before whatever the machine has installed.
- **Names are never cut.** The name of a ship, a building or a piece of research wraps onto a
  second line or gets a wider box. A building's kind ("Bastion Outpost · Command Station") wraps
  under its name, a tech-tree tile shows its whole title, and on a phone a build card lies on its
  side (picture, then the whole name) because the sheet's row is too low for the desktop's square
  card. An ellipsis is left for free text a player typed (lobby and save names) and for one-line
  summaries whose full text is shown elsewhere (a map's blurb in the picker, an order line).
- The ghosts the fleet inventory draws on `<body>` while dragging sit outside `.ew-root`, so the
  type variables are declared for them too.
- Text drawn on the battle canvas (`render.ts`) is not part of this scale.

**Motion.** One vocabulary, declared at the end of `empires.css` ("Motion") and used by every rule
that moves; no rule writes its own milliseconds.

| Variable | Value | For |
| --- | --- | --- |
| `--ew-t-press` | 60 ms | a button going down |
| `--ew-t-hover` | 110 ms | hover in and out, a press letting go |
| `--ew-t-in` | 140 ms | panels, dialogs and menus arriving |
| `--ew-t-out` | 90 ms | and leaving |
| `--ew-t-tick` | 280 ms | a figure ticking, a card flashing |
| `--ew-t-moment` | 520 ms | the one slow thing: the result screen arriving |
| `--ew-ease-out`, `--ew-ease-in`, `--ew-ease` | | arriving, leaving, changing in place |

- **Buttons** ease between their states, go down under a press (the `scale` property, so a button
  placed with `transform` keeps its place) and show a ring to the keyboard (`:focus-visible`).
  Menu buttons grow an accent bar; cards light their rim and their picture leans in.
- **Dialogs** (`Modal`) fade their backdrop in and scale up out of it, and leave faster than they
  came: closed from their own ✕ or backdrop they get `is-leaving` for 90 ms first. Menus and the
  lobby rise into place.
- **Measured things only fade.** Tooltips, popovers and the HUD's floating panels are measured to
  keep them on the screen (`fit.ts`); a scale would be measured half-grown, so they never get one.
- **A build card answers its click:** a wash of light and the queue badge popping when the order
  is taken, a short shake when it is refused. **Credits and fleet size tick** when they change (the
  credits only by 25 or more, so income trickling in doesn't keep them moving). **A tab's contents
  settle in** rather than swapping in one frame.
- **No React state drives any of it.** [`motion.ts`](src/apps/games/empires/motion.ts) writes a
  class or a `data-` attribute straight onto the element (`kick`, `useTick`, `useLeave`), so the
  HUD renders no more often than before. An animation restarts by alternating between two names
  for the same keyframes, which needs no forced layout.
- **What is animated:** transform, `scale`, opacity, and paint (colours, shadows) on hover. Never
  a property that lays the page out again.
- **Reduced motion:** under the OS's `prefers-reduced-motion` the same rules run with every
  duration at 0 ms, so states still change and nothing travels.

**The tech tree** ([`TechTree.tsx`](src/apps/games/empires/TechTree.tsx)) is drawn from one tile
(`NodeTile`), whatever a tile stands for: a tech, a station level, a building's expansion, a
defense station's level or module.

- **A tile** is a picture in a round medallion, the whole name on as many lines as it takes, and
  one line with price, time and where it stands. Every picture is a still of the thing itself (the
  tech's own art, or the module or station cut from its model); there are no line icons.
- **What it does is one step away.** With a mouse: the tooltip on hover, and a click queues it. On
  a touch screen a tap opens the detail bar docked under the tree, with the description, why it
  can't be had, the price and the button that queues or cancels it; a long press on a queued tile
  still cancels it.
- **Branches and forks.** The tree is a line per doctrine fork, then one for the station and one per
  branch of ship classes (see "The skirmish tree"); a tile in a branch of several ships says which
  ship it is for. A fork's two ways hang from a fork mark on gold wires with "or" where they part,
  and a way given up is struck through under a barred mark: *given up* is a sixth state, with its
  place in the legend.
- **Every line is wired.** Research hangs off its prerequisites: what hangs from a tile takes the
  rows right under it, so a fork's wires never cross another trunk's. A line whose tiles don't
  depend on each other (a building's expansions, a defense station) hangs them from a rail out of
  its head, and a defense station's levels are wired to each other besides. A wire takes the state
  of the tile it leads to.
- **States** are one pair of colours (`--tt-rim`, `--tt-fill`) that the tile's rim, its medallion
  and the legend above the tree share: *available* (accent blue, "Research"), *too dear* (the same
  rim, price in red), *queued* (dashed blue), *in progress* (green, a bar along the bottom and a
  ring filling round the picture), *researched* (quiet green, a tick), *locked* (grey and dashed,
  the picture dark, a lock).
- **Narrow screens** (600 px and under) get a slimmer head, and a line without prerequisites
  stacks its tiles under each other so a whole tile fits beside the head. The grid's tracks are
  constants the wires are drawn from, so nothing is measured.
- **Close and cancel crosses** all over the game are drawn in CSS rather than typed as ✕, which
  neither of the game's faces has.

**The result.** A battle ends on a screen of its own (`Result` in
[`Menus.tsx`](src/apps/games/empires/Menus.tsx)), the same one for a skirmish, a campaign battle and
a multiplayer battle, for two players or for teams.

- **The HUD goes.** While it is up, everything the battle draws round the battlefield is hidden
  in CSS (whatever comes before the result in the battle's root, the canvas excepted), and the
  battlefield stays behind a wash.
- **A banner:** a band in our faction's colour with its crest set into it, the faction's name and
  the verdict in the one hero size of the type scale (`--ew-fs-hero`).
- **Two moods.** Victory: gold light from above, the crest in full colour arriving large and
  settling, the verdict in gold. Defeat: the battlefield turns grey and dark, the light is a red
  glow from below, the crest and band go to steel and sink into place, the verdict is set tighter.
- **Our own battle in five figures** (score leading, then kills, losses, built, earned), counting
  up once from zero (`useCountUp` in `motion.ts`: one animation-frame loop that writes text, no
  state; under reduced motion they simply stand).
- **Everyone, by side:** our side first; with teams each side has its heading and the winning one
  says so. A name wraps and is never struck through; a player who is out carries a "Defeated" tag.
  A phone held upright keeps kills, losses and score.
- **What next:** *Fight again* and *Back to the lobby* after a skirmish; *Back to the lobby* and
  *Leave the lobby* online; *Return to the galaxy* after a campaign battle. No button has focus
  when the screen arrives, so a key still held from the fight can't press one.
- It arrives over `--ew-t-moment` (520 ms), the one slow thing in the motion vocabulary, in a
  short sequence: wash, crest, verdict, figures, table, buttons. The buttons take a click from the
  first frame.

## Empires At War multiplayer

The arcade's space RTS has online skirmishes: Main menu → Multiplayer → Skirmish. Anyone can play,
signed in or not, under a typed or random name; names are unique among everyone online, and a
signed-in user's GitHub login is theirs alone (held by the account, not the name: if someone renames and
another account takes the old login, it doesn't bring their player, seat or battle with it). The game remembers the last name you played under
(in this browser, and with your account when signed in, so it follows you to other devices) and
takes it by itself when you come back, straight to the list of battles; on a device that hasn't
loaded the account's copy yet, it waits for it rather than asking. If someone online has the name
right now, the name screen says so, with the name filled in to try again. *Change* in the
multiplayer header renames you at once; the game's Settings, on the Multiplayer tab (and Settings → Apps → Empires At War)
show the remembered name, to change it for next time or *Forget* it, so the next visit asks. A
host sets up a battle (map, rules, starting
credits, and each spawn as open, AI (with its difficulty and style) or closed); players join from the list, pick their spawn,
faction and side, chat, and say they're ready.

The lobby, and the single-player skirmish setup that shares its layout, is a panel centred on the
screen: at most 1500 px wide and no taller than its contents, so a big or ultrawide window gets
margins rather than a giant map. *Players* (the spawns) and *Battle settings* (starting credits,
reinforcements, defense stations, defense platforms on ore and, on a generated map, its rules) sit on the left, the map with its legend in the
middle, and the chat as a rail on the right. In a narrower window the chat moves under the map; on a
phone everything is one column, with each player as a two-line card. A launch bar at the foot stays in
view at every size. It says what the battle is still waiting for, and holds *Start battle* for the
host, *I'm ready* for the others, or *Launch battle* in a skirmish.

*Change map* opens the map picker. It lists the maps one to a row: a thumbnail, the name with its
terrain (fields, nebulas, wrecks), a one-line description, and the map's size, players, beacons and
ore. A search box filters by name and description; it takes the focus on a desktop, but not on a
touch screen, where it would pop up the keyboard. Quick filters pick a player count. The list sorts
by name, size or players; clicking the active sort again reverses it, and the last sort is
remembered in this browser (`mvlos.empires.mapsort`). The current map is marked and scrolled into
view. The arrow keys move through the list and Enter picks, so typing part of a name and pressing
Enter picks the first match. The generated map stays pinned under the list, whatever the search. On
a phone the picker fills the screen and each map takes two lines.

Battles run in deterministic lockstep: every player's browser runs the whole battle, and only
orders cross the network. The server ([`server/empires.ts`](server/empires.ts), on the WebSocket
`/api/empires/ws` from the dependency-free [`server/ws.ts`](server/ws.ts)) keeps the clock at 30
ticks a second and hands everyone each tick's orders; it cleans every order and stamps it with the
sender's own seat ([`commands.ts`](src/apps/games/empires/commands.ts)), so a tampered client can't
order other players' ships, play faster or claim a win. It also runs its own copy of every battle:
players send a fingerprint of theirs every second, and one that drifted gets the server's copy.
The same copy brings a player back after a reload or a dropped connection. In battle, Tab (or the
top bar's players button, which shows your ping) opens the player list: fleet, kills, losses,
credits earned and score, and online each player's ping and whether they're still there; a toast
says when an ally or enemy steps away, comes back, or gives up. What a client can still do is read past the fog of
war, since it holds the whole battle.

Quitting a battle (its menu's Leave) hands your fleet to an AI admiral at once. Anything else that
takes you away (the connection dropping, closing the browser tab, closing the game's window) only
steps you away: your seat is kept for 3 minutes (long enough to reopen the browser, or pick up
another device), and the battle pauses for everyone meanwhile
(the server stops handing out ticks, and doesn't fast-forward afterwards). The others see
"<name> left" with a live countdown (the server's deadline, on each player's own clock) and vote:
*Continue: AI takes over <name>*, *Continue: <teammate> takes over <name>'s fleet* (only when the
player who left has teammates still there), or *Wait*, the default. The battle goes on as soon as
everyone still there picks the same way to continue, and shows who voted what; when the countdown
runs out, the AI takes over. A teammate taking over gets every ship and the credits, on every
player's machine at the same tick, while an AI admiral keeps running the base (station, mines and
defenses stay with their seat: one player runs one station). Coming back in time puts you straight
back in the battle with the server's copy, and it carries on for everyone. The browser keeps your
last token (in localStorage, next to the tab's own), so even after closing the tab, opening
Empires → Multiplayer again rejoins the battle. Signed in, your account finds your seat too, from
another browser or device without the token (only a player of yours that isn't connected: a second
tab playing on purpose keeps its own). The main menu shows *Rejoin battle* while your seat is
waiting, as the server says (`POST /api/empires/away`, by the browser's token or the account).
Come back too late and the game says what happened to your fleet.

Battles survive a restart of the site (a deploy, or watchtower pulling a new image). On SIGTERM
the server writes every player (name and token), lobby and battle (the server's own copy, at its
last tick) to `DATA_DIR/empires-state.json`, tells the players it is restarting (WebSocket close
code 1012), and exits. The new server reads the file back and deletes it (one older than 10
minutes, from another version or unreadable is ignored). Players have 3 minutes to reconnect, which
their games do by themselves with their token, and each gets the server's battle back. A battle
waits at the tick it stopped on: everyone in it has stepped away, with nobody counting down until
the first player is back; from then the others get the usual 3 minutes (and the vote), and the
time it was down doesn't count. Meanwhile the game says the server is restarting and the battle
will carry on. Should the server have lost a battle anyway (a crash, SIGKILL, or a
player gone too long), the battle screen says so and offers to keep playing it against the
computer, from where it was, as an offline skirmish with AI admirals for the other players.

The sim is bit-for-bit the same in every browser: it uses its own trigonometry
([`detmath.ts`](src/apps/games/empires/detmath.ts)) and a seeded random stream kept in the world.
The reverse proxy in front of the site has to pass WebSocket upgrades through (nginx:
`proxy_http_version 1.1`, `proxy_set_header Upgrade $http_upgrade`,
`proxy_set_header Connection "upgrade"`; Caddy and Traefik do it by default).

```sh
pnpm check:empires                                              # two copies of a battle stay identical (four seats, then six)
pnpm check:empires-ws ws://localhost:5173/api/empires/ws        # names, limits and lobbies (needs pnpm dev)
pnpm check:empires-match 40 ws://localhost:5173/api/empires/ws  # a scripted battle: drift, rejoin, leave (add a map id, e.g. tarsis, for six seats)
pnpm check:empires-restart                                      # a battle through a server restart (starts its own servers)
pnpm check:empires-rejoin                                       # stepping away: rejoining, votes, teammate takeover, timeout
pnpm empires:bot "Bot Rook"                                     # an opponent that joins your battle
```

## Performance guardrails

The bar is the display's full refresh rate (up to 240 Hz) without giving up anything on screen.
`pnpm check:perf` ([`scripts/perf/`](scripts/perf)) keeps new features to it: it runs fixed scenes
in headless Chromium and holds them to [`perf-budgets.json`](perf-budgets.json) and to pixel
snapshots in [`scripts/perf/baselines/`](scripts/perf/baselines), and CI runs it on every pull
request.

```sh
pnpm check:perf                      # every scene: a table of metric, budget, actual, result
pnpm check:perf --only galaxy-late   # one scene (or a comma-separated few)
pnpm check:perf --update             # after an intended change: new budgets and snapshots, diff printed
pnpm check:perf --json out.json      # everything measured, raw counters included
pnpm check:perf --fixtures           # rebuild the galaxy saves in scripts/perf/fixtures
```

Set `PERF_PORT` to pin the isolated test server to a free port (otherwise it chooses one).

Every headless check needs fonts. A Chromium that finds none draws no text and never finishes
laying out a page with an `<input>`, so apps with a search field look frozen. The shared driver
([`scripts/perf/cdp.ts`](scripts/perf/cdp.ts)) checks this when it starts the browser and stops
with that reason instead. Install fonts, or set `FONTCONFIG_FILE` to a fontconfig file that lists a
font folder.

**The scenes.** A skirmish with 200 and with 300 ships fighting (spawned through the sim in the
middle of the map, the camera panning across); the 300-ship fight again seen close up, at zoom 0.9
and five seconds in, when weapon fire is drawn as bitmaps, big hulls are painted live and ships are
breaking up and burning (`skirmish-close`, counts only: its burning hulls are not drawn pixel for
pixel alike from run to run, so it has no snapshot); six admirals on a huge map (Velkar Core), 40 craft
each sent at the middle, seen zoomed all the way out and then panning across the fight; a skirmish reloaded from the tab's resume snapshot
with engineers selected, looked at in five window sizes with the unit card's contents scrolled into
view (the battle screen must never scroll, and the panels laid out round each other must settle:
no React update loop, few commits); the galactic conquest map of a new and a late
campaign (saves in `scripts/perf/fixtures`), zoomed with the wheel and dragged round a circle; and
the desktop with a few apps open, left idle, then hidden.

**Deterministic.** The check starts its own Vite dev server (no `/api`, no network) and
[`harness.js`](scripts/perf/harness.js) goes into every page first: from the moment a scene starts,
`performance.now()`, `requestAnimationFrame` and the timers run on a clock the check steps by hand,
a fixed 1/60 s a frame, and `Math.random` starts from a fixed seed. Loading waits in real time with
the clock stopped. A scene takes the clock only once the play page's game bar has hidden itself
(`steppedClock`), with the cursor parked clear of it: the bar's 2.5 s would otherwise run out on the
stepped clock at a frame that depends on how fast the menus went, a render that fell inside a
measured window on some runs only. So every run draws the same frames, whatever the machine: the counts come out
identical on a fast desktop and on CI's software rendering. Nothing of this is in the app; the
scenes reach into the game through its modules and the dev-only `window.__ew`.

**What's measured**, per scene: canvas calls per frame (draw calls, `drawImage`, fills and strokes,
save/restore, gradients, filters and shadows, pixel reads, and what's drawn off screen into bitmap
caches), new canvases per second, the model bitmap cache's size, React commits per second (while
zooming and panning, the galaxy map should hardly render), DOM nodes, map elements drawn through a
CSS filter, and, idle, frame callbacks, timer callbacks and live intervals, shown and hidden.
Budgets are the measurement plus 15%, or plus 2 for counts near zero.

The main thread's time per frame (input, timers, frame callbacks and the style and layout they
leave) is measured too, but only as a soft budget of three times the measurement: it never fails
the check, since machines differ.

**Pixels.** Each battle and galaxy scene is also a 320×180 snapshot, compared with a tolerance
(mean difference 1.5/255, and at most 1% of pixels clearly changed): the battle's canvas, and the
galaxy map's layers without the panels round them. Text is left out of both (canvas text isn't
drawn, SVG and HTML text is made transparent), since fonts render differently from machine to
machine; animations and transitions are off. A failing snapshot's picture is saved next to the
message, to compare.

**Updating.** A failure names the scene and the metric, and how far over it went. If the new cost is
the point of the change (more ships drawn, a new effect), run `pnpm check:perf --update`, look at
the printed before and after, and commit `perf-budgets.json` and the snapshots with the change.
Never update to make a regression go away.

**CI.** The `perf` job in [`ci.yml`](.github/workflows/ci.yml) downloads the Chrome for Testing
build the snapshots were made with (pinned, cached) and runs `pnpm check:perf` with software
rendering. Counts don't depend on the machine; time budgets are soft there as everywhere.

### Do's and don'ts

- **Cache big drawings as bitmaps.** A ship, a station or a sprite is painted once into an off-screen
  canvas at the size it shows (steps of √2, see `models/paint.ts`) and drawn with one `drawImage`
  a frame; painting paths every frame is what costs.
- **Cap the canvas DPR at 2.** A 3× phone screen at full density is 2.25 times the pixels of 2× for
  no visible gain; the battle canvas uses `Math.min(2, devicePixelRatio)`.
- **Glow sprites, not gradients.** A radial gradient made per particle per frame is slow; draw a
  glow once into a small canvas and stamp it with `drawImage` (scaled, tinted, faded).
- **No React state for anything that changes every frame.** The camera and animations live in refs
  and move in a `requestAnimationFrame` loop that sets styles or draws directly; React renders only
  when what's shown changes (the galaxy map's `CamView` and `zoomBand`).
- **No filters or blur on huge or zoomed shapes.** A CSS `filter` (drop-shadow, blur) or a canvas
  `filter`/`shadowBlur` is a pass of its own every frame, as big as the shape on screen; fake the
  glow with a few soft strokes or a sprite (the galaxy's blockade rings, `glowRings`).
- **Register CSS variables as not inherited, and set them only where they're used.** A variable
  set on a map's root restyles every element under it each frame; `@property … inherits: false` set
  on the few elements that read it restyles only those (`scaleVars` in `Conquest.tsx`).
- **Fewer elements that change with the zoom.** Each element a step of a zoom restyles costs about
  10 µs of the frame. Draw many alike shapes that change together as one path whose data is set
  from the camera (the galaxy's blockade rings and glows, `placeBlockades`: a few paths, not five
  circles a blockade); put a marker's parts in one pin rather than sizing each (a system's planet
  dots); and give a size that is `max()` of screen and map units a floor on `--ik` (`data-ik-lo`), so
  it stops restyling once the map units take over.
- **Cut long dashed lines to the view.** A dashed SVG stroke costs every dash along the whole path at
  each step of a zoom, on screen or not, and in the browser's own paint work rather than the page's
  scripts: the galaxy's lanes and borders, each kind one path across the map, took a zoom from 60 to
  10 frames a second. `linePath` (`territory.ts`) gives only the parts inside the drawn region, with the
  dashes kept in place; the galaxy scenes count the length drawn.
- **Paint a big bitmap a step a frame.** The territories' picture is a tenth of a second of canvas work
  on the CPU and is painted again whenever a system comes into or goes out of sight, so
  `paintTerritory` is a generator the map takes one step of a frame, in a canvas out of sight.
- **Keep text out of transformed SVG.** SVG text inside a zoomed SVG is laid out again at every step
  of a zoom; put labels in an HTML layer over it (the galaxy's `.ew-gover` pins).
- **Pan by moving a layer, not by drawing again.** Changing an SVG's `viewBox` (or a transform
  inside a layer) to pan repaints and rasters the whole view every frame, about 5 ms of GPU time on a
  5120×1440 screen. Draw a region a little past the view into one `will-change: transform` layer and
  move that layer by whole pixels (fractions blur it); draw again only when the zoom changes or the
  view leaves the region (the galaxy's `Region`, `.ew-gpan`).
- **Give a small thing that moves every frame a layer of its own.** Anything that changes inside a
  big layer has its tiles rastered again; the minimap's view frame sits in its own small layer over
  the minimap (`.ew-gmini-over`) for that.
- **Move what moves by itself every frame, outside React.** A render ten times a second makes
  moving things step on a fast screen; set their transforms from the frame loop instead (the
  galaxy's fleets in flight, `CamView.tick`).
- **Don't judge smoothness with `--disable-gpu-vsync --disable-frame-rate-limit`.** Chromium then
  runs `requestAnimationFrame` as fast as it can while far fewer frames reach the screen: an FPS
  counter shows 200+ while the picture lags. Measure at the display's own rate.
- **No allocations per frame.** Reuse arrays and objects in the frame loop, and drop dead entries by
  compacting in place (a write index, then `length =`) instead of `filter()` making a new array.
- **Pause timers and loops when hidden.** On `visibilitychange`, stop intervals and animation loops
  that only update the screen; a hidden tab should do next to nothing (the idle scene checks it).
- **Measure with the FPS overlay.** Settings → Performance → *Show FPS and frame time* shows the
  page's frame rate and p50/p95 frame times anywhere, fullscreen included: try the change at your
  display's refresh rate before and after.
- **Run `pnpm check:perf` before a pull request,** and update the budgets only for a cost you meant
  to add.

## Installable app

The site is a PWA: [`public/manifest.webmanifest`](public/manifest.webmanifest) makes it
installable (full-window, with Terminal/CV/Games shortcuts on the icon), and a service worker
built from [`pwa/sw.js`](pwa/sw.js) caches the app shell so it boots offline. The build stamps the
worker with this release's files, so installed copies show an "update" notification after a
release; clicking it restarts into the new version. Live data (`/api/*`, other sites) is never
cached. The worker only registers in production builds; `.claude/launch.json` has a `prod`
configuration that builds and serves one on port 4180.

The worker precaches what booting the desktop and the Agents page needs: the page (`/` and
`/agents`), the entry script and everything it imports up front (the same chunks `index.html`
modulepreloads, taken from the bundle graph by the `mvlos-sw` plugin in `vite.config.ts`), the
CSS, the fonts the desktop draws with, the icons and the data snapshots. That is about 1.1 MB
(Brotli), down from 1.9 MB when every chunk was precached. Chunks loaded later (the terminal's
editors, figlet fonts, the games, pdf.js, the widget runtime) are cached the first time they are
used, so what was used once keeps working offline. On a release, the new worker reuses every hashed
`/assets/` file it already has in any of its caches (the names carry a hash of the content) and
downloads only the ones that changed; a chunk cached on use that the release didn't change moves to
the runtime cache, and files the release no longer has are dropped from it. The install is all or
nothing: if any file fails, the running release stays as it was.

**Slow networks.** A page asked for (`/`, `/agents/…`, `/play/…`) comes from the network, but when
the network hasn't answered after 2.5 s the worker shows the cached page instead; the network's
answer, when it comes, starts a check for a new release. In the native apps (the Android app's cloud
desktop and MvL Agents, which register the worker as `/sw.js?app=1`) the cached page comes at once
and the release check runs in the background, so a stalling phone network never holds up the start.
Either way a new release installs in the background and is offered with the "update" notification.
Only the page the worker installed with is served from its cache, never one fetched later: that
page's scripts are the ones the worker has.

**Cache controls in the apps.** In the native apps, Settings → About (the cloud desktop) and the
Agents settings' Overview (MvL Agents) have **Check for update & reload** and **Clear cache &
reload**. The second asks first, then removes the service worker and its caches (a share waiting for
the Agents page stays) and loads everything again from the server; the sign-in, this device's
settings and files and everything synced stay. The apps' own screens have the same for when the page
doesn't load at all (see the Android and MvL Agents sections).

**Fonts.** Caveat, JetBrains Mono and Space Grotesk (and the games' Orbitron and Cinzel) are served
from this site, not Google Fonts: the latin and latin-ext subsets of Google's variable fonts as
hashed `woff2` files in [`src/fonts/`](src/fonts/) (SIL Open Font License, one `OFL-*.txt` per
family there), with `font-display: swap`. A subset is only fetched once a page uses a character in
it. `index.html` preloads JetBrains Mono's latin subset, the desktop's font (the Agents page, whose
text is the system's sans-serif, leaves it out). No page asks another site for a font. A game whose code can't be loaded anyway (no worker, its cache not filled yet) says so in
its window instead of taking the page down: offline with a Try again button, online with a Reload
into the latest version (most likely a release replaced its files while the page was open).

The build also writes a Brotli (`.br`, quality 11) and a gzip (`.gz`, level 9) copy next to every
text file in `dist/` (the `mvlos-precompress` plugin), and `server/index.ts` sends the one the
browser prefers by its `Accept-Encoding` q values (Brotli on a tie), with `Content-Encoding` and
`Vary: Accept-Encoding`. Requests without `Accept-Encoding`, refusing both, and `Range` requests,
get the raw file. A cold first visit (worker installed) downloads about 1.1 MB instead of 4.5 MB,
and a release about 0.9 MB instead of 3.7 MB (the main chunk and the two game chunks, which import
it, change with nearly every release).

Run `pnpm build && pnpm check:sw` to check all of this: the precache list, the server's
encodings and headers, and in headless Chromium a cold load, a game cached on first use, the cached
page after 2.5 s on a stalled network, offline boot with that game, a game failing cleanly when its
code is missing, and, with an app's user agent, the cached page at once on a stalled network and
the in-page cache controls. It runs the server on port 5283 (`SW_CHECK_PORT`; the
byte-counting proxy uses the next port) with a scratch `DATA_DIR`. `SW_CHECK_FROM` takes older
builds (directories with `server/`, `src/` and a built `dist/`, separated by `:`) and checks the
upgrade from each: unchanged files reused, changed ones downloaded, and offline boot afterwards.
Use an `origin/main` checkout for the upgrade from the live worker, and a copy of this build's
`dist/` and `server/` taken before running `pnpm build` again (which changes only the build time)
for an ordinary release.

Install from the browser's **Install app** or **Add to Home Screen** menu, then launch the saved
icon. The manifest requests fullscreen by default; browsers that do not support it fall back to
standalone or a normal browser tab. On iPhone/iPad, use Safari's Share menu → **Add to Home Screen**;
Apple's web-app metadata allows content beneath the status bar, with safe-area padding protecting
controls. The browser/OS ultimately decides which system bars remain visible. Theme colour follows
the selected Omarchy palette.

If installation is unavailable, bookmark the site and use it in a regular tab; mobile maximization
still fills the available page, but cannot remove browser controls. Offline startup requires a
successful online visit to a production build and completion of the service worker's shell cache.
Cached apps can open offline; sign-in, sync and other live services still need a connection.
Browsers that block service workers or storage require a connection to reopen the site.

The Agents page (`/agents`) is a second installable app with its own manifest and share target:
see "Agents as an app of its own" under Agents. On phones there is also a native MvL Agents app
(see "MvL Agents app (Android and iOS)"), which can hide the iPhone keyboard's accessory bar. The same worker serves both; it precaches `/agents`
too, and an `/agents` address offline (or on a slow network) falls back to that page rather than the desktop.

Run `pnpm build && pnpm check:pwa-mobile` to check phone Notes navigation, maximize/rotation/restore
and production offline startup in isolated Chromium. The static test server uses port 5296
(override with `PWA_CHECK_PORT`) and stops when the check finishes.

## Releases and hosting

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) typechecks and builds every push to
`main` and every pull request, and runs `pnpm check:perf` on them (see Performance guardrails).

Publishing a GitHub release with a semver tag (`v1.2.3`) runs
[`.github/workflows/release.yml`](.github/workflows/release.yml): it refreshes the activity
snapshot, builds the site, and pushes a multi-arch (amd64 + arm64) image to
`ghcr.io/vleeuwenmenno/mennovanleeuwen.nl` tagged `1.2.3`, `1.2`, `1` and `latest`. Prereleases
skip `latest`.
The same release also gets the MvL Agents app's `MvL-Agents-1.2.3.apk` and `.ipa`
([`.github/workflows/apps.yml`](.github/workflows/apps.yml), see "MvL Agents app (Android and iOS)").

Run it with [`compose.yml`](compose.yml), on a server or locally: `docker compose up -d` pulls
the released image, `docker compose up -d --build` builds this checkout instead. For working on the site,
use `pnpm dev`: it reloads instantly and serves the live `/api` endpoints too. Put
`GITHUB_TOKEN=...` in a `.env` next to it (git-ignored) to give `git log` GitHub's signed-in rate
limit; a fine-grained token with read-only access to public repositories is enough. `PORT=...` in the
same file changes the host port (default 8080).
Self-hosted speech to text for dictation is an optional second service, `stt`, behind the compose
profile `stt`: set `COMPOSE_PROFILES=stt` and `STT_URL=http://stt:8000` in the same `.env` (see
Dictation in the Agents section for the model and the other `STT_*` settings, and
[`compose.stt-gpu.yml`](compose.stt-gpu.yml) for a GPU machine).

The container runs [`server/index.ts`](server/index.ts), a Node server whose only npm packages are `tldts` and `tldts-core` (copied into the image as plain folders), as a
non-root user on port 8080 (`PORT` changes it). Its API routes live in
[`server/api.ts`](server/api.ts), shared with `pnpm dev`. It serves the built site, answers `/healthz`, serves
`/api/activity` (git.mvl.sh's activity feeds, which browsers can't read cross-origin), 
`/api/git/<owner>/<repo>/commits` (for `git log`, cached; set `GITHUB_TOKEN` to lift GitHub's
anonymous limit of 60 requests an hour), `/api/git/<owner>/<repo>/releases` (for the Changelog app,
same cache and token; at most 500 answers are kept, failures for 5 seconds, and 6 requests to GitHub run at once, with a quick 503 beyond that), `/api/suggest` (Spotlight's web search suggestions: 1000 answers kept, failures for 30 seconds, 8 engine requests at once, an empty list beyond that; `pnpm check:public-cache` checks both caches' limits), and `/api/minecraft`: a live Server List Ping of the Minecraft server, cached for 10 seconds,
so the status and join/leave notifications don't wait on public status APIs that cache for
minutes. On a static host without that endpoint the site falls back to those APIs. `pnpm dev`
and `pnpm preview` serve the endpoint too. Build the image locally with `docker build -t mvlos .`.

Every answer carries baseline security headers (`SECURITY` in [`server/http.ts`](server/http.ts)):
`nosniff`, `Referrer-Policy`, `X-Frame-Options: SAMEORIGIN`, `Strict-Transport-Security:
max-age=31536000` (no `includeSubDomains` or `preload`, since not every subdomain is known to be
HTTPS; browsers ignore it over plain HTTP) and a general `Content-Security-Policy: script-src 'self';
object-src 'none'; base-uri 'none'; frame-ancestors 'self'`. That blocks injected script and plugins
and nothing else: there is no `default-src`, `connect-src`, `img-src` or `style-src`, because the
site uses third-party fonts, public APIs, blob and data media, inline styles and framed content.
The app's own HTML pages (`/`, `/cv`, `/play/...`, `/agents/...` and the fallback for unknown paths) send a stricter
script policy instead (`documentCsp` in `server/http.ts`): `script-src 'nonce-<random>'
'strict-dynamic' 'self'`, with the same `object-src`, `base-uri` and `frame-ancestors`. The server
puts a fresh nonce on every response, on the boot `<script>` and the `modulepreload` links, and
builds and compresses that small page per request (still `Cache-Control: no-cache`, `Vary:
Accept-Encoding`). `'strict-dynamic'` is what lets the boot script load the rest of the app and
the Office app load `api.js` from the OnlyOffice document server each account configures, without
allowing any other `https:` origin to run script: an inline script or a `<script src>` in markup,
without the nonce, stays blocked. `'self'` is only a fallback for browsers that lack
`'strict-dynamic'`. The nonce is never shared between responses; the service worker's cached copy
of the page keeps its own nonce and header together.
Routes that send untrusted bytes spread `UNTRUSTED` (`default-src 'none'; sandbox`) after `SECURITY`,
and share pages send their own stricter policy, so both replace the general one: keep that order
when adding a route. `pnpm build && pnpm check:headers` boots the server and checks the nonce policy
on the page variants and encodings, `/api/me`, a share page and the merge order, then runs headless
Chromium: the real page boots, and under the same policy a trusted script's dynamic script from
another origin loads while inline and injected script is blocked.

While it runs, the server also pings the Minecraft server every 30 seconds
([`server/minecraft.ts`](server/minecraft.ts)) and keeps 30 days of it in SQLite under `DATA_DIR`: online or
not, the player count, the ping time, and each player's visits (from the names the ping lists).
`/api/minecraft/overview?range=24h|7d|30d` turns that into the **Minecraft server** window: uptime,
players over time with the server's availability underneath, who is on and since when, recent
visits and who played most. Open it from Spotlight (Enter on the Minecraft entry), the
*Overview* button in the top bar's Minecraft popup, or `open mcserver`. `MC_WATCH=off` stops the
pinger; the window then shows the live status only.

A ping that goes unanswered is tried again twice, 2 seconds apart, before the server counts as
offline, and the "went offline" notification only comes after three such pings in a row (about a
minute and a half), so a dropped packet or a slow answer doesn't send a false alarm.

The ping's player list is not reliable for names: players who switch off *Allow Server Listings*
in Minecraft come through as "Anonymous Player", and the same player can be named in one ping and
anonymous in the next. Those are left out, and while anyone is hidden nobody is marked as gone.
For exact names, set `MC_RCON` (`host:port`, the port defaults to 25575) and `MC_RCON_PASSWORD`:
the server then asks RCON's `list` command who is on, and falls back to the ping when RCON doesn't
answer. Turn RCON on in the Minecraft server's `server.properties` (`enable-rcon=true`,
`rcon.port`, `rcon.password`). Keep its port off the internet and reachable only from the site,
for example over a shared Docker network: RCON sends the password in plain text and can run any
server command.

With RCON set up, the pinger's tick also asks, on the same RCON login as `list`: the world's clock
(`time query daytime` and `time query day`, shown as "☀ Day 412 · 14:20" in the window's header,
the top bar popup and the widget), each online player's dimension, XP level and health (`data get
entity <name> Dimension|XpLevel|Health`, for up to 12 players, only names that are valid Minecraft
names), and every 10 minutes the difficulty, the world border (shown only when smaller than the
default) and whether the server is vanilla or Paper (`version`). All of it is read-only and goes
into the public status as optional fields; an answer that doesn't parse leaves its field out, and
values are dropped after a few minutes without a fresh one. Player positions, the whitelist and the
seed are never asked for there. The players chart also shows who was on in each bar (from the
recorded visits): a mark on top of bars where someone joined, and their names, heads and join and
leave times in the tooltip (tap a bar on a touch screen).

Admins (`ADMIN_GITHUB_IDS`) also get a **Server console** in the Minecraft server window: say something
in chat, message or kick a player from *On now*, list the whitelist and add or remove names, and
run any command with its output in a scrollback (↑ for earlier ones). It goes through
`POST /api/minecraft/rcon`, which only answers signed-in admins (everyone else gets 403, and
nobody else sees the panel), takes one command per request (no newlines, at most 256 characters,
player names checked), allows 30 commands a minute per admin and logs each one with the admin's
login to the server's console. Commands that are hard to undo (`stop`, `ban`, `op`,
`whitelist off`, `kill @a` and the like) ask first.

### Structured account data in msh

`mvl notes`, `mvl calendar 2026-10-01 2026-11-01`, and `mvl tasks` print JSON
objects with `notes`, `events` (and partial-provider `errors`), or `tasks` arrays.
Pipe these to `jq-safe`, for example `mvl notes | jq-safe '.notes[] | .text'`. Calendar
ranges are explicit UTC dates or ISO timestamps, end exclusive, at most 366 days.
Notes come from authenticated server state, excluding trash and purged notes;
unsynced browser-only edits are not included. Tasks are background agent task
status (including active-run counts), not the Tasks app's to-do items. No command
creates, edits, runs, or deletes anything. Invalid arguments fail before requests;
network and authorization failures produce a nonzero status. Cancellation aborts
the GET and suppresses responses arriving after cancellation.

These commands use the existing account-bound API client and server authorization:
`GET /api/state`, `GET /api/calendar/events`, and `GET /api/agents/tasks`. Only the
notes portion of state and a limited task-status projection are printed. They are
private network reads, **not pure commands**. `APP_DATA_POLICY` in
`src/terminal/appData.ts` declares the deny-by-default agent integration contract.
The authenticated server issues an explicit `appDataRead` resource list on each
terminal and capability call. Notes and Calendar are granted only when the
corresponding read tool is offered to that thread; switching a tool group off
also removes its terminal access. Background-task status follows the existing
account-bound task-list read permission. These reads work in Plan mode too.
Resource grants authorize only the fixed read-only endpoints: they do not imply
ordinary file-read permission or general network permission. A broad `network`
grant alone cannot authorize `mvl`, and tool arguments cannot supply grants.
Both resolved-command dispatch and the command adapter enforce resource access;
existing server authentication and account checks apply to every request.

Responses are limited to 65,536 bytes before JSON parsing, with bounded nodes,
depth, allocation and elapsed work. Large account state may exceed this limit;
no partial result is returned. Notes currently fetch `/api/state` before projecting
notes, so unrelated state can also make that request exceed the limit. Calendar
provider errors are returned alongside events. No account mutation is exposed.

`pnpm check:app-data` covers projection, dates, literal markup, errors and
cancellation. Combined agent tests cover resource grants, disabled groups,
forged tool arguments, shared limits and actual UI/CLI execution lifecycles.


Both `mvl` and `jq-safe` bypass filesystem preparation because none of their
arguments are filenames. When combining with the security branch, keep its actor
cancellation check before this early return and return no file operands for both.
`mvl` still performs its own explicit resource check and authenticated GET; this
preparation exception does not authorize either command in the agent policy.

App-data reads are bounded before parsing: the authenticated API decoder streams
at most 65,536 response bytes (including error bodies), cancels excess bodies,
and checks cancellation during reads. Responses must fit the same depth, node,
work, allocation, and serialized-value ceilings as `jq-safe`; projection and
serialization are preflighted and share the agent budget. Processing yields for
cancellation. Large account-state responses fail instead of returning partial
notes; there is no pagination promise. Agent contexts without a budget fail.
