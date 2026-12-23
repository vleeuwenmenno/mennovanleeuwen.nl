import { useState, type FormEvent } from 'react'
import { money, type OllamaPlan, type PlanUsage, type PlanWindow, type Spend, type SpendProvider } from '../data/agentStats'
import { clearCredit, setCredit } from '../data/agentSpend'
import { ask } from '../os/Dialogs'

// What a paid provider has cost this account, on its card in Settings → Agents → Providers, with the
// credit left as an estimate (the balance the account entered, less what was spent here since), and
// the ChatGPT and Ollama Cloud plans' usage on theirs. From server/agentSpend.ts and
// server/agentOllamaUsage.ts.

const ABOUT: Record<SpendProvider, { billing: { url: string; label: string }; uncounted?: string }> = {
  anthropic: { billing: { url: 'https://platform.claude.com/settings/billing', label: 'platform.claude.com → Settings → Billing' } },
  openai: { billing: { url: 'https://platform.openai.com/settings/organization/billing/overview', label: 'platform.openai.com → Settings → Billing' }, uncounted: 'Pictures and dictation aren’t counted.' },
}

const day = (at: number | string) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', ...(typeof at === 'string' ? { timeZone: 'UTC' } : {}) })
const calls = (n: number) => `${n} ${n === 1 ? 'call' : 'calls'}`

/** Whether the credit left is at or under what the account wants to be warned at, or used up. */
export const lowCredit = (spend: Spend | null, provider: SpendProvider) => {
  const c = spend?.[provider]?.credit
  return !!c && (c.left <= 0 || (c.low !== null && c.left < c.low))
}

export function ProviderSpending({ provider, spend, onSpend, source }: { provider: SpendProvider; spend: Spend | null; onSpend: (s: Spend) => void; source: 'settings' | 'server' | null }) {
  const [editing, setEditing] = useState(false)
  const [balance, setBalance] = useState('')
  const [low, setLow] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const data = spend?.[provider]
  // Without a key there is nothing to show, unless something was spent or entered before.
  if (!data || (!source && !data.since && !data.credit)) return null
  const { credit } = data
  const about = ABOUT[provider]
  const run = async (job: () => Promise<Spend>) => {
    setBusy(true)
    setError('')
    try {
      onSpend(await job())
      setEditing(false)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const open = () => {
    setBalance('')
    setLow(credit?.low === null || credit?.low === undefined ? '' : String(credit.low))
    setError('')
    setEditing(true)
  }
  const save = (e: FormEvent) => {
    e.preventDefault()
    void run(() => setCredit(provider, { ...(balance.trim() ? { balance: Number(balance) } : {}), low: low.trim() ? Number(low) : null }))
  }
  const clear = async () => {
    if (await ask({ title: 'Clear the credit estimate?', body: 'The balance you entered and the warning are forgotten. What was spent stays counted.', confirm: 'Clear' })) void run(() => clearCredit(provider))
  }
  return (
    <div className="agt-spend">
      <dl className="agt-spend-rows">
        <dt className="muted">Spent</dt>
        <dd>
          {data.since ? (
            <>
              <span>Today {money(data.today)}</span> <span>This month {money(data.month)}</span> <span>Total {money(data.total)}</span> <span className="muted">since {day(data.since)}</span>
            </>
          ) : (
            <span className="muted">Nothing counted yet</span>
          )}
          {data.unpriced > 0 && <span className="muted">+ {calls(data.unpriced)} with no known price</span>}
        </dd>
        {credit && (
          <>
            <dt className="muted">Credit left</dt>
            <dd>
              <strong className={lowCredit(spend, provider) ? 't-yellow' : ''}>{money(credit.left)}</strong> <span className="muted">estimate, from {money(credit.balance)} on {day(credit.at)}</span>
              {lowCredit(spend, provider) && <span className="t-yellow">{credit.left <= 0 ? 'Used up' : `Low: under ${money(credit.low!)}`}</span>}
              {credit.unpriced > 0 && <span className="muted">{calls(credit.unpriced)} with no known price not taken off</span>}
            </dd>
          </>
        )}
      </dl>
      {!editing && (
        <div className="set-actions">
          <button type="button" className="btn btn-small" disabled={busy} onClick={open}>
            {credit ? 'Update credit' : 'Set credit…'}
          </button>
          {credit && (
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void clear()}>
              Clear
            </button>
          )}
        </div>
      )}
      {editing && (
        <form className="set-form agt-spend-form" onSubmit={save}>
          <label>
            <span>Balance in the console now, in dollars</span>
            <input type="number" inputMode="decimal" min="0" max="1000000" step="0.01" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder={credit ? 'Leave empty to keep the count' : '20.00'} required={!credit} disabled={busy} />
          </label>
          <label>
            <span>Warn me under, in dollars (optional)</span>
            <input type="number" inputMode="decimal" min="0" max="1000000" step="0.01" value={low} onChange={(e) => setLow(e.target.value)} placeholder="5.00" disabled={busy} />
          </label>
          <p className="muted set-help">
            Read the balance at{' '}
            <a href={about.billing.url} target="_blank" rel="noopener noreferrer">
              {about.billing.label}
            </a>
            . What is spent here after you save is taken off it.
          </p>
          <div className="set-actions">
            <button className="btn btn-small btn-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <p className="muted set-help">
        An estimate from list prices: use of the key outside this app isn’t seen.{about.uncounted ? ` ${about.uncounted}` : ''}
        {source === 'server' ? ' Counted: your own use of the server’s key.' : ''} Days are UTC.
      </p>
      {error && (
        <p className="t-red copyable agt-prov-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

/** "5-hour limit", "Weekly limit", as the window's length says. */
function windowName(w: PlanWindow, k: number) {
  if (w.name) return w.name
  const m = w.minutes
  if (!m) return k ? 'Second limit' : 'Limit'
  if (m === 10_080) return 'Weekly limit'
  if (m % 1440 === 0) return `${m / 1440}-day limit`
  if (m % 60 === 0) return `${m / 60}-hour limit`
  return `${m}-minute limit`
}

const clock = (at: number) => {
  const d = new Date(at)
  const today = d.toDateString() === new Date().toDateString()
  return d.toLocaleString(undefined, { ...(today ? {} : { weekday: 'short', day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit' })
}

const cents = (usd: number) => `$${usd.toFixed(2)}`

export function PlanUsageBars({ usage, source = 'from the last reply' }: { usage: PlanUsage | null; /** Where the numbers come from */ source?: string }) {
  if (!usage || (!usage.windows.length && usage.purchased === undefined)) return null
  const now = Date.now()
  return (
    <div className="agt-spend">
      <ul className="agt-plan">
        {usage.windows.map((w, k) => (
          <li key={k}>
            <span>{windowName(w, k)}</span>
            <span className={`agt-plan-bar ${w.used >= 90 ? 'is-high' : ''}`} role="meter" aria-label={windowName(w, k)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.used}>
              <span style={{ width: `${w.used}%` }} />
            </span>
            <span className="muted">
              {w.credit ? `${cents(w.credit.used)} of ${cents(w.credit.of)}` : `${w.used}%`} used{w.resetAt === null ? '' : w.resetAt > now ? ` · resets ${clock(w.resetAt)}` : ' · has reset since'}
            </span>
          </li>
        ))}
        {usage.purchased !== undefined && (
          <li className="is-text">
            <span>Purchased credit</span>
            <span className="muted">{cents(usage.purchased)} left</span>
          </li>
        )}
      </ul>
      <p className="muted set-help">
        Your plan’s usage as of {clock(usage.at)}, {source}.
      </p>
    </div>
  )
}

/** Ollama Cloud's plan on its card, or a quiet line when Ollama didn't say. */
export function OllamaUsage({ plan }: { plan: OllamaPlan | null }) {
  if (plan?.error)
    return (
      <div className="agt-spend">
        <p className="muted set-help">{plan.error}</p>
      </div>
    )
  return <PlanUsageBars usage={plan?.usage ?? null} source="from Ollama" />
}
