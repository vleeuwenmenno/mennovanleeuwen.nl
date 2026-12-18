// The Android app (mobile/, Capacitor): its on-device mode runs this same frontend from
// https://localhost inside the app, without a server. The app exposes one small native plugin,
// MvlosApp, to that bundled page only: `info()` and `openChooser()` (back to the app's
// on-device / cloud server screen). Nothing else crosses: no tokens, no URLs, no storage.
// In a browser or the PWA none of this exists.
//
// The app's cloud mode is different: there the server's own desktop runs in a plain WebView with no
// native plugin at all (mobile/, CloudActivity). It only adds " MvLOSApp/<version>" to the user
// agent, so the page can show hints (`inCloudApp`) and link to `mvlosapp://chooser`, which the app
// turns into its mode chooser. Neither grants anything: a page can claim the user agent too.
//
// The MvL Agents app (mobile/, Android flavor `agents` and mobile/ios) is the same kind of shell
// around this server's /agents page only, on Android and iOS. Its user agent ends in
// " MvLAgentsApp/<version>" (`inAgentsApp`). It counts as a cloud app too (`inCloudApp`): GitHub's
// and Google's pages never open inside it either, so linking a sign-in goes to a browser. The
// Agents page marks it on <html data-native-app="agents"> for styling (src/os/agentsPageMode.ts);
// installing the page as a web app makes no sense there. Hints only, like the above.

type MvlosAppPlugin = { info(): Promise<{ mode: 'local'; savedServer: string | null; version: string }>; openChooser(): Promise<void> }
type CapacitorGlobal = { isNativePlatform?: () => boolean; Plugins?: { MvlosApp?: MvlosAppPlugin } }

const plugin = (): MvlosAppPlugin | null => {
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor
  return cap?.isNativePlatform?.() && cap.Plugins?.MvlosApp ? cap.Plugins.MvlosApp : null
}

/** Whether this page is the Android app's on-device desktop. */
export const inNativeApp = () => plugin() !== null

/** Back to the app's screen for choosing on-device or a cloud server. */
export const openAppChooser = () => plugin()?.openChooser().catch(() => {})

/** Whether this page is the server's /agents inside the MvL Agents app (Android or iOS; hints only, see above). */
export const inAgentsApp = () => typeof navigator !== 'undefined' && / MvLAgentsApp\/[\w.-]+$/.test(navigator.userAgent)

/** Whether this page is a server's page inside a native app shell: the Android app's cloud mode or the MvL Agents app (hints only, see above). */
export const inCloudApp = () => typeof navigator !== 'undefined' && / MvL(?:OS|Agents)App\/[\w.-]+$/.test(navigator.userAgent)

/** Whether this page is the Android MvL OS app's cloud desktop, which has a mode chooser (`CLOUD_APP_CHOOSER`). */
export const inCloudDesktopApp = () => typeof navigator !== 'undefined' && / MvLOSApp\/[\w.-]+$/.test(navigator.userAgent)

/** In the app's cloud mode: back to its on-device / cloud chooser. */
export const CLOUD_APP_CHOOSER = 'mvlosapp://chooser'
