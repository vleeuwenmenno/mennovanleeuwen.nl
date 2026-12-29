import { useSyncExternalStore } from 'react'
import { cvMode } from './cvMode'
import { playMode } from './playMode'
import { agentsPageMode } from './agentsPageMode'
import { appPageId } from './appPageMode'
import { loginCookie, setLoginCookie } from './identity'
import { accountGuard, clearAccountSpace, cookieUid, freezeAccount, TAB_ACCOUNT, TAB_UID, waitAccountSpace } from './accountSpace'
import type { OrgsResponse } from '../data/code'
import { inCloudApp } from './nativeApp'

// Who is signed in (GitHub or Google, see server/auth.ts) and which Gitea/Forgejo instances they linked.
// Visitors are "anon"; "off" means this server has no sign-in configured (or no server at all,
// on a static host).

export type ForgeInfo = { id: number; label: string; baseUrl: string; username: string }
export type CaldavInfo = { id: number; label: string; url: string; username: string }
/** The linked Seafile account (one), and the OnlyOffice server it uses if added. Never the token or secret. */
export type SeafileInfo = { url: string; username: string; name: string | null; version: string | null; office: { url: string } | null }
/** A sign-in linked to the account (Settings → Account): GitHub by its login, Google by its address. */
export type Identity = { provider: 'github' | 'google'; label: string; linkedAt: number }
/** `github`: whether GitHub is linked (an account made with Google may not have it). */
export type AccountUser = { id: number; login: string; name: string | null; avatar: string | null; admin: boolean; githubScopes: string[]; github?: boolean; identities?: Identity[]; /** The Python runner is on for this account (Settings → Users) and configured */ python?: boolean }
/** Which sign-ins this server offers. */
export type SignInProviders = { github: boolean; google: boolean }
/** Whether a new GitHub account could sign up now (null: sign-in is off). */
export type Registration = { open: boolean; full: boolean }
export type Account = {
  /** True only after a successful /api/me response; off can also mean offline discovery. */
  resolved?: boolean
  status: 'loading' | 'off' | 'anon' | 'user'
  user: AccountUser | null
  registration: Registration | null
  signIn: SignInProviders
  forges: ForgeInfo[]
  /** Whether this server can link Google Calendar, and the linked account if any */
  googleEnabled: boolean
  google: { email: string; canWrite?: boolean } | null
  /** CalDAV accounts (Fastmail, Nextcloud...) for calendars */
  caldav: CaldavInfo[]
  /** Third-party services with a key on the server: saved in Settings, set on the server, or none */
  /** `openai`: signed in with ChatGPT (`chatgpt`) or an OpenAI API key (`openaiKey`); `claude`: a Claude (Anthropic) API key; `claudeCredit`: its plan's monthly credit is set (server/agentSpend.ts); `customOpenAI`: number of custom OpenAI-compatible endpoints */
  integrations: { updown: 'settings' | 'server' | null; ollama: 'settings' | 'server' | null; openai?: boolean; chatgpt?: boolean; openaiKey?: boolean; claude?: 'settings' | 'server' | null; claudeCredit?: boolean; customOpenAI?: number; /** Whether a bank is linked (server/bank.ts): the Bank app and the agents' bank tools show only then */ bank?: boolean; /** Whether Immich is linked (server/immich.ts): the agents' photo tools need it */ immich?: boolean }
  seafile: SeafileInfo | null
}

let account: Account = { status: 'loading', user: null, registration: null, signIn: { github: false, google: false }, forges: [], googleEnabled: false, google: null, caldav: [], integrations: { updown: null, ollama: null, customOpenAI: 0 }, seafile: null }
const listeners = new Set<() => void>()

/**
 * Clears this tab's account from the browser (signing out, or the account deleted): its space in
 * localStorage (src/os/accountSpace.ts) goes, and its push messages stop arriving here. Nothing of
 * this tab writes the account's state back meanwhile: it is frozen first.
 */
async function forgetBrowserAccount() {
  freezeAccount(false)
  window.dispatchEvent(new Event('mvlos:forget'))
  await clearAccountSpace().catch(() => { /* blocked storage remains account-scoped; auth revocation still completes */ })
  try {
    const sub = await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription()
    await sub?.unsubscribe()
  } catch {
    /* no push here */
  }
  // Anything else that wrote meanwhile goes too.
  await clearAccountSpace().catch(() => { /* blocked storage remains account-scoped; auth revocation still completes */ })
}

function set(next: Account) {
  account = next
  listeners.forEach((l) => l())
}

/** Signed in, or (while that is still being checked) signed in as the browser's cookie says. */
export function useLikelySignedIn() {
  const { status } = useAccount()
  if (status === 'user') return true
  if (status !== 'loading') return false
  return TAB_UID !== null
}

export const getAccount = () => account
export const signedIn = () => account.status === 'user'

export function subscribeAccount(l: () => void) {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useAccount() {
  return useSyncExternalStore(subscribeAccount, () => account)
}

/** JSON request to the site's own API; throws with the server's message on failure. */
export async function api<T>(path: string, init: RequestInit & { json?: unknown; decode?: (response: Response) => Promise<unknown> } = {}): Promise<T> {
  const { json, decode, ...rest } = init
  // A tab of another account than the browser's now sends nothing (src/os/accountSpace.ts).
  if (!accountGuard()) throw new Error('Signed in as another account')
  const res = await fetch(path, {
    ...rest,
    credentials: 'same-origin',
    headers: { ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...rest.headers, 'X-MvL-Account': TAB_ACCOUNT },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })
  const body = (decode ? await decode(res) : await res.json().catch(() => null)) as { error?: string } | null
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`)
  return body as T
}

export async function loadAccount() {
  try {
    await waitAccountSpace()
    const me = await api<{ authEnabled: boolean; registration?: Registration | null; signIn?: SignInProviders; user: AccountUser | null; forges: ForgeInfo[]; googleEnabled?: boolean; google?: { email: string; canWrite?: boolean } | null; caldav?: CaldavInfo[]; integrations?: { updown: 'settings' | 'server' | null; ollama?: 'settings' | 'server' | null; openai?: boolean; chatgpt?: boolean; openaiKey?: boolean; claude?: 'settings' | 'server' | null; claudeCredit?: boolean; customOpenAI?: number; bank?: boolean; immich?: boolean }; seafile?: SeafileInfo | null }>('/api/me')
    const next: Account = { resolved: true, status: me.user ? 'user' : me.authEnabled ? 'anon' : 'off', user: me.user, registration: me.registration ?? null, signIn: { github: !!me.signIn?.github, google: !!me.signIn?.google }, forges: me.forges, googleEnabled: !!me.googleEnabled, google: me.google ?? null, caldav: me.caldav ?? [], integrations: { updown: me.integrations?.updown ?? null, ollama: me.integrations?.ollama ?? null, openai: !!me.integrations?.openai, chatgpt: !!me.integrations?.chatgpt, openaiKey: !!me.integrations?.openaiKey, claude: me.integrations?.claude ?? null, claudeCredit: !!me.integrations?.claudeCredit, customOpenAI: Number(me.integrations?.customOpenAI ?? 0), bank: !!me.integrations?.bank, immich: !!me.integrations?.immich }, seafile: me.seafile ?? null }
    // This tab took its account from the browser's cookie as it loaded (src/os/accountSpace.ts).
    // The server says otherwise (the session ran out, or the cookie was from before it was kept):
    // its answer has put the cookie right, so start again as that account, keeping this one's
    // space as it is (its unsynced changes come back when it signs in again). Only when the cookie
    // took, or this would loop; if it didn't, sync stays off rather than use the wrong space.
    const uid = next.status === 'user' ? String(next.user!.id) : null
    if ((next.status === 'user' || next.status === 'anon') && uid !== TAB_UID) {
      if (cookieUid() === uid) {
        freezeAccount()
        return
      }
      set({ ...next, status: 'off' })
      return
    }
    // The desktop booted as someone else (src/os/identity.ts read an old or missing login cookie):
    // fix the cookie and boot again, once. Only when the cookie took, or this would loop.
    const login = next.status === 'user' ? next.user!.login : null
    let rename = false
    if ((next.status === 'user' || next.status === 'anon') && loginCookie() !== login) {
      setLoginCookie(login)
      rename = loginCookie() === login
    }
    if (rename) {
      location.reload()
      return
    }
    set(next)
  } catch {
    set({ resolved: false, status: 'off', user: null, registration: null, signIn: { github: false, google: false }, forges: [], googleEnabled: false, google: null, caldav: [], integrations: { updown: null, ollama: null }, seafile: null })
  }
}

/** Where sign-in comes back to: this page when it's the CV, a game's direct link, an artifact's own page or the Agents page, else the desktop (server/auth.ts). */
const back = () => (cvMode() ? '/cv' : playMode() || agentsPageMode() || appPageId() ? location.pathname.replace(/(.)\/$/, '$1') : null)

const signInWith = (provider: 'github' | 'google') => {
  const to = back()
  location.assign(`/api/auth/${provider}/login${to ? `?back=${encodeURIComponent(to)}` : ''}`)
}

/** Off to GitHub, and back to this page (the CV page, a game's direct link, or the desktop). */
export const signIn = () => signInWith('github')

/** Off to Google (sign-in only, not Calendar), and back to this page. */
export const signInWithGoogle = () => signInWith('google')

/** Settings → Account: link GitHub or Google to this account. The server answers with where to go (back to /?auth=linked-…). */
export async function linkSignIn(provider: 'github' | 'google') {
  if (browserOnly(`Linking ${provider === 'github' ? 'GitHub' : 'Google'}`)) return
  const { url } = await api<{ url: string }>(`/api/auth/${provider}/link`, { method: 'POST' })
  location.assign(url)
}

/** Settings → Account: remove a linked sign-in (never the last one; the server refuses that). */
export async function unlinkSignIn(provider: 'github' | 'google') {
  const { signedOut } = await api<{ signedOut?: boolean }>(`/api/auth/identities/${provider}`, { method: 'DELETE' })
  if (!signedOut) return void (await loadAccount())
  // Removing GitHub from an admin account signs it out everywhere (server/users.ts): this browser too.
  await forgetBrowserAccount()
  setLoginCookie(null)
  location.reload()
}

/** Whether the account has GitHub linked (accounts from before Google sign-in always do). */
export const hasGithub = (u: AccountUser | null) => !!u && u.github !== false

/** Signs in again, asking GitHub for private repositories too (once, for this sign-in), or only the profile. */
export const signInWithRepos = async (repo: boolean) => {
  if (browserOnly('Changing repository access')) return
  await api('/api/auth/github/scope', { method: 'POST', json: { repo } })
  signIn()
}

/** Whether GitHub gave this account's token access to private repositories. */
export const hasRepoScope = (u: AccountUser | null) => !!u?.githubScopes.includes('repo')

/** Whether the token may list the account's organisations (read:org, or the broader org and user scopes). Tokens from before "Allow private" asked for it lack it. */
export const hasOrgScope = (u: AccountUser | null) => !!u?.githubScopes.some((s) => s === 'read:org' || s === 'write:org' || s === 'admin:org' || s === 'user')

/** The GitHub organisations the account belongs to and whether this site's OAuth app reaches their repositories (Settings → Code hosts). `fresh` loads them again. */
export const orgAccess = (fresh = false) => api<OrgsResponse>(`/api/code/orgs${fresh ? '?fresh=1' : ''}`)

export async function signOut() {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {})
  await forgetBrowserAccount()
  setLoginCookie(null)
  set({ status: 'anon', user: null, registration: account.registration, signIn: account.signIn, forges: [], googleEnabled: account.googleEnabled, google: null, caldav: [], integrations: { updown: null, ollama: null }, seafile: null })
  // The terminal, home folder and boot screen were that account's (src/os/identity.ts): start again as a guest.
  location.reload()
}

/** Deletes the account and everything the server keeps for it, then forgets it in this browser too. */
export async function deleteAccount() {
  await api('/api/me', { method: 'DELETE' })
  await forgetBrowserAccount()
  setLoginCookie(null)
  set({ status: 'anon', user: null, registration: account.registration, signIn: account.signIn, forges: [], googleEnabled: account.googleEnabled, google: null, caldav: [], integrations: { updown: null, ollama: null }, seafile: null })
  // The terminal, home folder and boot screen were that account's (src/os/identity.ts): start again as a guest.
  location.reload()
}

/** updown.io's read-only API key, for the Status widget: checked by the server, then stored encrypted. */
export async function setUpdownKey(key: string) {
  await api('/api/integrations/updown', { method: 'PUT', json: { key } })
  set({ ...account, integrations: { ...account.integrations, updown: 'settings' } })
}

export async function removeUpdownKey() {
  await api('/api/integrations/updown', { method: 'DELETE' })
  await loadAccount() // a key set on the server, if there is one, takes over again
}

/** Ollama Cloud's API key, for the Agents app: checked by the server, then stored encrypted. */
export async function setOllamaKey(key: string) {
  await api('/api/integrations/ollama', { method: 'PUT', json: { key } })
  set({ ...account, integrations: { ...account.integrations, ollama: 'settings' } })
}

/** Whether the Ollama key in use still works (Settings → Agents → Providers' Test). */
export const testOllamaKey = () => api<{ ok: boolean; error?: string }>('/api/integrations/ollama/test', { method: 'POST', json: {} })

export async function removeOllamaKey() {
  await api('/api/integrations/ollama', { method: 'DELETE' })
  await loadAccount()
}

/** The Claude (Anthropic) API key, for the Agents app: checked by the server, then stored encrypted. */
export async function setClaudeKey(key: string) {
  await api('/api/integrations/claude', { method: 'PUT', json: { key } })
  set({ ...account, integrations: { ...account.integrations, claude: 'settings' } })
}
/** Whether the Claude key in use still works (Settings → Agents → Providers' Test). */
export const testClaudeKey = () => api<{ ok: boolean; error?: string }>('/api/integrations/claude/test', { method: 'POST', json: {} })

export async function removeClaudeKey() {
  await api('/api/integrations/claude', { method: 'DELETE' })
  await loadAccount()
}

/** Whether the signed-in account has any chat model provider set up (Ollama Cloud, ChatGPT/OpenAI, Claude, or a custom OpenAI-compatible API). */
export const hasAgentProvider = (a: Account) => !!a.integrations.ollama || !!a.integrations.openai || !!a.integrations.claude || (a.integrations.customOpenAI ?? 0) > 0

/** Whether an app is there for this account: the Bank app only once a bank is linked. */
export const appForAccount = (app: string, a: Account = account) => app !== 'bank' || (a.status === 'user' && !!a.integrations.bank)

/** Whether any calendar is connected (Google or CalDAV), for the Agenda widget and the clock. */
export const hasCalendar = (a: Account) => a.status === 'user' && (!!a.google || a.caldav.length > 0)

/** A CalDAV account: the server finds its calendars first, then stores the app password encrypted. */
export async function addCaldav(input: { url: string; username: string; password: string; label?: string }) {
  const info = await api<CaldavInfo>('/api/caldav', { method: 'POST', json: input })
  set({ ...account, caldav: [...account.caldav, info] })
}

export async function removeCaldav(id: number) {
  await api(`/api/caldav/${id}`, { method: 'DELETE' })
  set({ ...account, caldav: account.caldav.filter((c) => c.id !== id) })
}

/** Google Calendar, attached to the signed-in user: off to Google's consent page and back. */
/**
 * In the Android app's cloud desktop and the MvL Agents app GitHub's and Google's pages never open (src/os/nativeApp.ts):
 * connecting Calendar, linking a sign-in and changing repository access are done in a browser.
 * True when it said so instead.
 */
export function browserOnly(what: string): boolean {
  if (!inCloudApp()) return false
  void import('./notify').then(({ notify }) => notify({ title: 'Use a browser for this', body: `${what} needs a page of another site, which doesn't open inside the app. Open this site in your browser, sign in there and do it there; it then works here too.` }))
  return true
}

export const connectGoogle = () => {
  if (browserOnly('Connecting Google Calendar')) return
  location.assign('/api/google/connect')
}

export async function disconnectGoogle() {
  await api('/api/google', { method: 'DELETE' })
  set({ ...account, google: null })
}

export async function linkForge(input: { baseUrl: string; token: string; label?: string }) {
  const forge = await api<ForgeInfo>('/api/forges', { method: 'POST', json: input })
  set({ ...account, forges: [...account.forges.filter((f) => f.id !== forge.id), forge] })
  return forge
}

export async function unlinkForge(id: number) {
  await api(`/api/forges/${id}`, { method: 'DELETE' })
  set({ ...account, forges: account.forges.filter((f) => f.id !== id) })
}

/**
 * Links Seafile: the server signs in for a token and keeps only that. Resolves 'otp' when the
 * account has two-factor sign-in on: ask for a code and call again with it.
 */
export async function linkSeafile(input: { url: string; username: string; password: string; otp?: string }): Promise<'linked' | 'otp'> {
  const info = await api<SeafileInfo | { otp: true }>('/api/integrations/seafile', { method: 'POST', json: input })
  if ('otp' in info) return 'otp'
  set({ ...account, seafile: info })
  return 'linked'
}

export async function unlinkSeafile() {
  await api('/api/integrations/seafile', { method: 'DELETE' })
  set({ ...account, seafile: null })
}

/** The OnlyOffice document server Seafile uses: its URL and JWT secret, checked and stored encrypted. */
export async function setOffice(input: { url: string; secret: string }) {
  set({ ...account, seafile: await api<SeafileInfo>('/api/integrations/onlyoffice', { method: 'PUT', json: input }) })
}

export async function removeOffice() {
  set({ ...account, seafile: await api<SeafileInfo>('/api/integrations/onlyoffice', { method: 'DELETE' }) })
}
