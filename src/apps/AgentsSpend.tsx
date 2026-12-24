import { useState, type FormEvent } from 'react'
import { money, type IncludedCredit, type OllamaPlan, type PlanUsage, type Spend, type SpendProvider } from '../data/agentStats'
import { clearCredit, clearIncluded, setCredit, setIncluded } from '../data/agentSpend'
import { clock, dollarsShort, includedWindow, lowCredit, NEARLY, renewalDay, windowName } from '../data/agentUsage'
import { ask } from '../os/Dialogs'

// What a paid provider has cost this account, on its card in Settings → Agents → Providers, with the
// credit left as an estimate (the balance the account entered, less what was spent here since), the
// monthly API credit of a Claude plan (what the account says it includes, and what of it is used), and
// the ChatGPT and Ollama Cloud plans' usage on theirs. From server/agentSpend.ts and
// server/agentOllamaUsage.ts.

const ABOUT: Record<SpendProvider, { billing: { url: string; label: string }; uncounted?: string }> = {
  anthropic: { billing: { url: 'https://platform.claude.com/settings/billing', label: 'platform.claude.com → Settings → Billing' } },
  openai: { billing: { url: 'https://platform.openai.com/settings/organization/billing/overview', label: 'platform.openai.com → Settings → Billing' }, uncounted: 'Pictures and dictation aren’t counted.' },
}

const day = (at: number | string) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', ...(typeof at === 'string' ? { timeZone: 'UTC' } : {}) })
const calls = (n: number) => `${n} ${n === 1 ? 'call' : 'calls'}`

export function ProviderSpending({ provider, spend, onSpend, source }: { provider: SpendProvider; spend: Spend | null; onSpend: (s: Spend) => void; source: 'settings' | 'server' | null }) {
  const [editing, setEditing] = useState<'credit' | 'included' | null>(null)
  const [balance, setBalance] = useState('')
  const [low, setLow] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const data = spend?.[provider]
  // Without a key there is nothing to show, unless something was spent or entered before.
  if (!data || (!source && !data.since && !data.credit && !data.included)) return null
  const { credit, included } = data
  const isLow = lowCredit(spend, provider)
  const about = ABOUT[provider]
  const run = async (job: () => Promise<Spend>) => {
    setBusy(true)
    setError('')
    try {
      onSpend(await job())
      setEditing(null)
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
    setEditing('credit')
  }
  const save = (e: FormEvent) => {
    e.preventDefault()
    void run(() => setCredit(provider, { ...(balance.trim() ? { balance: Number(balance) } : {}), low: low.trim() ? Number(low) : null }))
  }
  const clear = async () => {
    if (await ask({ title: 'Clear the credit estimate?', body: 'The balance you entered and the warning are forgotten. What was spent stays counted.', confirm: 'Clear' })) void run(() => clearCredit(provider))
  }
  const removeIncluded = async () => {
    if (await ask({ title: 'Remove the monthly credit?', body: `The amount and the renewal day are forgotten.${credit ? ' From now on spending comes off the purchased credit.' : ''} What was spent stays counted.`, confirm: 'Remove' })) void run(clearIncluded)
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
        {included && (
          <>
            <dt className="muted">Monthly credit</dt>
            <dd>
              <IncludedUse included={included} purchased={!!credit && credit.left > 0} />
            </dd>
          </>
        )}
        {credit && (
          <>
            <dt className="muted">{included ? 'Purchased credit' : 'Credit left'}</dt>
            <dd>
              <strong className={isLow ? 't-yellow' : ''}>{money(credit.left)}</strong> <span className="muted">estimate, from {money(credit.balance)} on {day(credit.at)}</span>
              {isLow && <span className="t-yellow">{credit.left <= 0 && !(included && credit.low !== null && included.used < included.amount) ? 'Used up' : `Low: under ${money(credit.low!)}${included ? ' with the monthly credit' : ''}`}</span>}
              {!isLow && credit.left <= 0 && <span className="muted">Used up; the monthly credit pays</span>}
              {credit.unpriced > 0 && <span className="muted">{calls(credit.unpriced)} with no known price not taken off</span>}
            </dd>
          </>
        )}
      </dl>
      {!editing && (
        <div className="set-actions">
          <button type="button" className="btn btn-small" disabled={busy} onClick={open}>
            {included ? (credit ? 'Update purchased credit' : 'Set purchased credit…') : credit ? 'Update credit' : 'Set credit…'}
          </button>
          {credit && (
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void clear()}>
              Clear
            </button>
          )}
          {provider === 'anthropic' && (
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => (setError(''), setEditing('included'))}>
              {included ? 'Edit monthly credit' : 'Monthly credit from my Claude plan…'}
            </button>
          )}
          {included && (
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void removeIncluded()}>
              Remove monthly credit
            </button>
          )}
        </div>
      )}
      {editing === 'included' && <IncludedForm included={included ?? null} busy={busy} onSave={(plan) => void run(() => setIncluded(plan))} onCancel={() => setEditing(null)} />}
      {editing === 'credit' && (
        <form className="set-form agt-spend-form" onSubmit={save}>
          <label>
            <span>{included ? 'Purchased credit in the console now, in dollars' : 'Balance in the console now, in dollars'}</span>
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
            . {included ? 'Leave out the monthly credit: that is used first, and only what is spent beyond it is taken off this. The warning looks at both together.' : 'What is spent here after you save is taken off it.'}
          </p>
          <div className="set-actions">
            <button className="btn btn-small btn-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => setEditing(null)}>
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

/** This period of the plan's monthly credit: a bar, how much is used and when it renews. */
function IncludedUse({ included, purchased }: { included: IncludedCredit; /** There is purchased credit to go on with */ purchased: boolean }) {
  const { used } = includedWindow(included)
  return (
    <>
      <span className={`agt-plan-bar agt-spend-bar ${used >= NEARLY ? 'is-high' : ''}`} role="meter" aria-label="Monthly credit used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(used)} aria-valuetext={`about ${dollarsShort(Math.min(included.used, included.amount))} of ${dollarsShort(included.amount)}`}>
        <span style={{ width: `${used}%` }} />
      </span>
      <span>
        <strong className={used >= NEARLY ? 't-yellow' : ''}>{dollarsShort(Math.min(included.used, included.amount))}</strong> of {dollarsShort(included.amount)} used
      </span>
      <span className="muted">estimate · renews {renewalDay(included.renewsAt, true)}</span>
      {used >= 100 ? <span className="t-yellow">{purchased ? 'Used up: purchased credit pays until then' : 'Used up: without purchased credit, requests stop until then'}</span> : used >= NEARLY && <span className="t-yellow">Nearly used up</span>}
      {included.unpriced > 0 && <span className="muted">{calls(included.unpriced)} with no known price not counted</span>}
    </>
  )
}

/** What the Claude plans include a month, in dollars, to pick instead of typing. */
const PLANS = [
  ['Max', 100],
  ['Ultra', 200],
] as const

/** The monthly API credit of the account's Claude plan. No API tells it, so it is entered here. */
function IncludedForm({ included, busy, onSave, onCancel }: { included: IncludedCredit | null; busy: boolean; onSave: (plan: { amount: number; renews: number; used?: number }) => void; onCancel: () => void }) {
  const [size, setSize] = useState(included ? String(included.amount) : '')
  const [renews, setRenews] = useState(included ? String(included.renews) : '')
  const [used, setUsed] = useState('')
  const save = (e: FormEvent) => {
    e.preventDefault()
    onSave({ amount: Number(size), renews: Number(renews), ...(used.trim() ? { used: Number(used) } : {}) })
  }
  return (
    <form className="set-form agt-spend-form" aria-label="Monthly credit from my Claude plan" onSubmit={save}>
      <strong>Monthly credit from my Claude plan</strong>
      <div className="agt-spend-picks" role="group" aria-label="Claude plan">
        {PLANS.map(([name, usd]) => (
          <button key={name} type="button" className="btn btn-small" aria-pressed={size.trim() !== '' && Number(size) === usd} disabled={busy} onClick={() => setSize(String(usd))}>
            {name} ${usd}
          </button>
        ))}
      </div>
      <label>
        <span>Credit a month, in dollars</span>
        <input type="number" inputMode="decimal" min="0.01" max="1000000" step="0.01" value={size} onChange={(e) => setSize(e.target.value)} placeholder="Or your own amount" required disabled={busy} />
      </label>
      <label>
        <span>Day of the month it renews</span>
        <input type="number" inputMode="numeric" min="1" max="31" step="1" value={renews} onChange={(e) => setRenews(e.target.value)} placeholder="1 to 31" required disabled={busy} />
      </label>
      <label>
        <span>Already used this period, in dollars (optional)</span>
        <input type="number" inputMode="decimal" min="0" max={size.trim() || undefined} step="0.01" value={used} onChange={(e) => setUsed(e.target.value)} placeholder={included ? 'Leave empty to keep the count' : 'If the key was used elsewhere too'} disabled={busy} />
      </label>
      <p className="muted set-help">
        It needs linking once: claude.ai → Settings → Billing → API credits → Link organization. Use a key from that organization here.{' '}
        <a href="https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans" target="_blank" rel="noopener noreferrer">
          How monthly API credits work
        </a>
        . Only spending in MvL OS is counted. In a shorter month it renews on the last day.
      </p>
      <div className="set-actions">
        <button className="btn btn-small btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="btn btn-small" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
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
