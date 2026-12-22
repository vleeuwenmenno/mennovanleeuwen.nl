import { useEffect, useSyncExternalStore } from 'react'
import { api, getAccount, loadAccount, subscribeAccount } from '../os/account'
import { TAB_UID } from '../os/accountSpace'
import { flagPref } from '../os/localPref'
import { agentModels, agentSettings, createThread, getDefaults } from './agents'
import { bankModelOk, type BankModels } from './bankRules'

// Bank accounts (server/bank.ts): what the settings card and the Bank app show. Everything here lives
// in memory only, never in the browser's storage, and is forgotten the moment the account changes
// or signs out. Amounts are decimal strings from the server and are never turned into numbers.

export type Balance = { amount: string; currency: string; type: string; as_of: string | null }
export type BankAccount = {
  id: string
  name: string
  label: string
  bank: string
  number: string
  currency: string
  agents: boolean
  balances: Balance[]
  balancesAt: number | null
  transactionsAt: number | null
  coversFrom: string | null
  problem: string | null
  connection: string
  status: 'active' | 'expired' | 'revoked'
  validUntil: number
  readable: boolean
  refreshAt: number
  refreshWhy: 'fresh' | 'blocked' | 'budget' | null
  backgroundLeft: number
}
export type BankConnection = { id: string; bank: string; country: string; status: 'active' | 'expired' | 'revoked'; validUntil: number; soon: boolean }
export type BankView = {
  app: { fingerprint: string; sandbox: boolean; countries: string[] } | null
  /** The redirect URL to register, letter for letter */
  callback: string
  origin: string
  /** Why connecting cannot work on this server */
  addressProblem: string | null
  /** The server's clock, which the times above are in */
  now: number
  connections: BankConnection[]
  accounts: BankAccount[]
  models: BankModels
  retention: number
  /** Refresh: what went wrong, while the rest is as it is now */
  error?: string
  /** Disconnect: sessions Enable Banking did not confirm as ended */
  unconfirmed?: number
}
export type BankTx = { id: string; account: string; day: string; status: string; amount: string; currency: string; dir: 'in' | 'out'; who: string; text: string; booked: string | null; made: string | null; original?: string }

let view: BankView | null = null
let failed: string | null = null
/** Whose bank this is: the account the tab started with, until /api/me says otherwise. */
let owner = TAB_UID
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
/** Nothing of one account's bank stays for the next. */
subscribeAccount(() => {
  const { status, user } = getAccount()
  const now = status === 'loading' ? owner : user ? String(user.id) : null
  if (now === owner) return
  owner = now
  view = null
  failed = null
  emit()
  // Still on screen: read for the account it is now.
  if (now && listeners.size) void loadBank()
})
function keep(next: BankView, for_ = owner): BankView {
  // An answer that was on its way when the account changed is dropped.
  if (for_ !== owner) return next
  const linked = next.accounts.length > 0
  view = next
  failed = null
  emit()
  // The Bank app and the tools come and go with the link.
  if (getAccount().status === 'user' && linked !== !!getAccount().integrations.bank) void loadAccount()
  return next
}
const ask = (path: string, init?: Parameters<typeof api>[1]) => {
  const mine = owner
  return api<BankView>(path, init).then((v) => keep(v, mine))
}
export const loadBank = () => ask('/api/bank').catch((e: Error) => ((failed = e.message), emit()))
const snapshot = () => view
const problem = () => failed
/** The account's bank view, loaded when something first shows it. */
export function useBank(): { view: BankView | null; error: string | null } {
  const sub = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
  const v = useSyncExternalStore(sub, snapshot)
  const error = useSyncExternalStore(sub, problem)
  useEffect(() => void loadBank(), [])
  return { view: v, error }
}

export const saveBankApp = (appId: string, key: string) => ask('/api/bank/app', { method: 'PUT', json: { appId, key } })
export const disconnectBank = () => ask('/api/bank', { method: 'DELETE' })
export const removeBankConnection = (id: string) => ask(`/api/bank/connections/${id}`, { method: 'DELETE' })
export const changeBankAccount = (id: string, patch: { agents?: boolean; label?: string }) => ask(`/api/bank/accounts/${id}`, { method: 'PATCH', json: patch })
export const refreshBankAccount = (id: string) => ask(`/api/bank/accounts/${id}/refresh`, { method: 'POST', json: {} })
export const saveBankSettings = (patch: { models?: BankModels; retention?: number }) => ask('/api/bank/settings', { method: 'PUT', json: patch })
export const listBanks = (country: string) => api<{ banks: { name: string; beta: boolean; days: number }[] }>(`/api/bank/banks?country=${country}`).then((r) => r.banks)
/** Off to the bank, by way of Enable Banking, and back to where this was started. */
export async function connectBank(input: { country: string; bank: string; renew?: string; back: 'desktop' | 'agents' }) {
  const { url } = await api<{ url: string }>('/api/bank/connect', { method: 'POST', json: input })
  location.assign(url)
}
export const bankTransactions = (q: { account?: string; from?: string; to?: string; q?: string; offset?: number }) =>
  api<{ transactions: BankTx[]; total: number }>(`/api/bank/transactions?${new URLSearchParams(Object.entries(q).flatMap(([k, v]) => (v ? [[k, String(v)]] : [])))}`)
export const bankOverview = (month: string, account?: string) => api<{ month: string; currencies: { currency: string; in: string; out: string; count: number }[] }>(`/api/bank/overview?month=${month}${account ? `&account=${account}` : ''}`).then((r) => r.currencies)

/** What ?bank= says after a consent (server/bank.ts finishConnect). */
export const BANK_RESULTS: Record<string, { ok: boolean; text: string }> = {
  ok: { ok: true, text: 'Connected. Switch on the accounts your agents may see; the Bank app shows all of them.' },
  denied: { ok: false, text: 'You did not give access at the bank, so nothing was connected.' },
  empty: { ok: false, text: 'The bank gave access, but to none of the accounts linked to your application. At Enable Banking, open your application and link every account you want here ("Activate by linking accounts"), then connect again.' },
  signin: { ok: false, text: 'You were not signed in here when the bank sent you back. Sign in, then connect again in this same browser.' },
  expired: { ok: false, text: 'That took too long. Connect again.' },
  error: { ok: false, text: 'The bank could not be connected. Start again from here, in one go and in the same browser.' },
}

/** Amounts are covered on this screen, for when someone looks along (this browser only). */
export const hideAmounts = flagPref('mvlos.bank.hide', false)

const formats = new Map<string, Intl.NumberFormat>()
/** An amount as people write it in its currency. The string itself is formatted, so no digit is lost. */
export function money(amount: string, currency: string): string {
  let f = formats.get(currency)
  if (!f) {
    try {
      f = new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 10 })
    } catch {
      return `${amount} ${currency}`
    }
    formats.set(currency, f)
  }
  return f.format(amount as unknown as number)
}

/** A new thread that can look at the bank: made when everything it needs is there, else what is missing. */
export async function bankThread(v: BankView): Promise<{ id: string } | { missing: 'accounts' | 'models' | 'provider' }> {
  if (!v.accounts.some((a) => a.agents)) return { missing: 'accounts' }
  const [models, defaults] = await Promise.all([agentModels().catch(() => []), getDefaults().catch(() => null)])
  if (!models.length) return { missing: 'provider' }
  const settings = agentSettings()
  // The usual model when it may see bank data, else the first that may.
  const usual = [settings.quickModel, defaults?.quick].find((m) => m && models.some((x) => x.name === m) && bankModelOk(v.models, m))
  const model = usual ?? models.find((m) => bankModelOk(v.models, m.name))?.name
  if (!model) return { missing: 'models' }
  const thread = await createThread({ mode: 'quick', model, tools: [...new Set([...settings.tools, 'bank' as const])] })
  return { id: thread.id }
}
