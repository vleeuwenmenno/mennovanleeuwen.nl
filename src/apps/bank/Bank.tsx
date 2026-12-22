import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BankSettings, renewBank, when } from './BankSettings'
import { bankOverview, bankThread, bankTransactions, hideAmounts, money, refreshBankAccount, useBank, type BankAccount, type BankTx, type BankView } from '../../data/bank'
import { showAgentsSection } from '../AgentsSettings'
import { signIn, useAccount } from '../../os/account'
import { choose } from '../../os/Dialogs'
import { Select } from '../../os/Select'
import { useWM, type WinState } from '../../os/wm'
import './bank.css'

// The Bank app: the account's own bank accounts, their balances, the transactions kept on the
// server, and what came in and went out in a month. It only looks. Everything is read from the
// server each time and kept in memory (src/data/bank.ts): nothing of it goes into the browser's
// storage, the window's saved state or its title, and it is gone when the account changes.
//
// Without a bank linked it is the set-up page. The app is listed only once one is (src/os/account.ts
// appForAccount).

const PAGE = 100
const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const RANGES = [
  { value: 'all', label: 'All that is kept' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: 'month', label: 'The month above' },
] as const
type Range = (typeof RANGES)[number]['value']

/** An amount, or a cover for it while amounts are hidden. */
function Amount({ amount, currency, sign }: { amount: string; currency: string; sign?: 'in' | 'out' }) {
  const hidden = hideAmounts.use()
  return (
    <span className={`bk-amount ${sign === 'in' ? 'is-in' : ''}`}>
      {hidden ? <span aria-label="Amount hidden">••••</span> : `${sign === 'in' ? '+' : sign === 'out' ? '−' : ''}${money(amount, currency)}`}
    </span>
  )
}

const dayLabel = (day: string) => {
  const d = new Date(`${day}T12:00:00`)
  const days = Math.round((new Date(new Date().toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 864e5)
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) })
}

export function BankApp({ win }: { win: WinState }) {
  const account = useAccount()
  const { view, error } = useBank()
  if (account.status !== 'user')
    return (
      <div className="bk-app bk-center">
        <p>Sign in to see your own bank accounts here, read only.</p>
        <button className="btn btn-primary" onClick={signIn}>
          Sign in
        </button>
      </div>
    )
  if (!view) return <div className="bk-app bk-center">{error ? <p className="t-red copyable">{error}</p> : <p className="muted">Loading…</p>}</div>
  if (!view.accounts.length)
    return (
      <div className="bk-app bk-setup">
        <h2>Bank</h2>
        <BankSettings />
      </div>
    )
  // Another account in this tab starts from nothing.
  return <Accounts key={account.user?.id} view={view} win={win} />
}

function Accounts({ view, win }: { view: BankView; win: WinState }) {
  const wm = useWM()
  const root = useRef<HTMLDivElement>(null)
  const find = useRef<HTMLInputElement>(null)
  const [narrow, setNarrow] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [month, setMonth] = useState(() => monthOf(new Date()))
  const [range, setRange] = useState<Range>('all')
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [list, setList] = useState<{ transactions: BankTx[]; total: number } | null>(null)
  const [sums, setSums] = useState<{ currency: string; in: string; out: string; count: number }[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const hidden = hideAmounts.use()
  const [skew] = useState(() => view.now - Date.now())
  const [, tick] = useState(0)
  const now = Date.now() + skew

  useEffect(() => {
    const el = root.current
    if (!el) return
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth < 640))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // "Next in 40 seconds" moves on by itself.
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15_000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 200)
    return () => clearTimeout(t)
  }, [text])
  // Brought to the front: take the keyboard, unless something else is being typed in.
  useEffect(() => {
    if (wm.focusedPid !== win.pid) return
    const active = document.activeElement
    if (active && active !== document.body && !active.closest('.window')) return
    if (!root.current?.contains(active)) root.current?.focus({ preventScroll: true })
  }, [wm.focusedPid, win.pid])

  const account = view.accounts.find((a) => a.id === picked) ?? null
  const filter = useMemo(() => {
    const from = range === 'month' ? `${month}-01` : range === 'all' ? undefined : new Date(Date.now() - Number(range) * 864e5).toISOString().slice(0, 10)
    return { account: account?.id, from, to: range === 'month' ? `${month}-${String(new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate()).padStart(2, '0')}` : undefined, q: query || undefined }
  }, [account?.id, range, month, query])
  // Read again when the filter changes, or an account was read at the bank.
  const stamp = view.accounts.map((a) => a.transactionsAt).join()
  const turn = useRef(0)
  useEffect(() => {
    const mine = ++turn.current
    bankTransactions(filter).then(
      (r) => mine === turn.current && setList(r),
      (e: Error) => mine === turn.current && setError(e.message),
    )
  }, [filter, stamp])
  useEffect(() => {
    let alive = true
    bankOverview(month, account?.id).then((r) => alive && setSums(r), () => alive && setSums([]))
    return () => {
      alive = false
    }
  }, [month, account?.id, stamp])
  const more = async () => {
    const mine = turn.current
    try {
      const r = await bankTransactions({ ...filter, offset: list?.transactions.length })
      if (mine === turn.current) setList((l) => (l ? { ...r, transactions: [...l.transactions, ...r.transactions] } : r))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const targets = (account ? [account] : view.accounts).filter((a) => a.readable && a.status === 'active')
  const ready = targets.filter((a) => a.refreshAt <= now)
  const next = targets.length ? Math.min(...targets.map((a) => a.refreshAt)) : 0
  const lastRead = Math.max(0, ...(account ? [account] : view.accounts).map((a) => a.transactionsAt ?? 0))
  const refresh = useCallback(async () => {
    if (!ready.length) return
    setBusy(true)
    setError('')
    const problems: string[] = []
    // One at a time: some banks refuse two questions at once.
    for (const a of ready) await refreshBankAccount(a.id).then((v) => void (v.error && problems.push(`${a.name}: ${v.error}`)), (e: Error) => problems.push(`${a.name}: ${e.message}`))
    if (problems.length) setError(problems.join(' · '))
    setBusy(false)
  }, [ready.map((a) => a.id).join()]) // eslint-disable-line react-hooks/exhaustive-deps
  // Never read before: the first look fetches it, as Refresh does.
  const first = useRef(false)
  useEffect(() => {
    if (first.current || !view.accounts.some((a) => !a.transactionsAt && a.readable && a.status === 'active' && a.refreshAt <= now)) return
    first.current = true
    void refresh()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const settings = () => wm.open('settings', { section: 'integrations', sub: 'bank', t: String(Date.now()) })
  const askAgent = async () => {
    setError('')
    try {
      const r = await bankThread(view)
      if ('id' in r) return wm.open('agents', { thread: r.id, t: String(Date.now()) })
      const go = await choose({
        title: 'One thing is missing',
        body:
          r.missing === 'accounts'
            ? 'None of your accounts is switched on for agents yet. Pick the ones they may see first.'
            : r.missing === 'provider'
              ? 'Agents has no models yet. Add a provider first; one of your own endpoints may see bank data straight away.'
              : 'None of your models may see bank data. Models on your own endpoints may by themselves; any other one you allow by name.',
        buttons: [{ id: 'no', label: 'Not now' }, { id: 'go', label: r.missing === 'provider' ? 'Open Providers' : 'Open settings', primary: true }],
      })
      if (go !== 'go') return
      if (r.missing === 'provider') showAgentsSection('providers'), wm.open('settings', { section: 'agents', t: String(Date.now()) })
      else settings()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const days = useMemo(() => {
    const out: { day: string; items: BankTx[] }[] = []
    for (const t of list?.transactions ?? []) {
      const last = out[out.length - 1]
      if (last?.day === t.day) last.items.push(t)
      else out.push({ day: t.day, items: [t] })
    }
    return out
  }, [list])
  const names = new Map(view.accounts.map((a) => [a.id, a.name]))
  const ending = view.connections.filter((c) => c.status !== 'active' || c.soon)
  const step = (by: number) => setMonth((m) => monthOf(new Date(Number(m.slice(0, 4)), Number(m.slice(5)) - 1 + by, 1)))
  const onKey = (e: React.KeyboardEvent) => {
    const typing = (e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')
    if (e.key === 'Escape' && typing && text) return e.stopPropagation(), setText('')
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === '/') e.preventDefault(), find.current?.focus()
    else if (e.key === 'r') void refresh()
    else if (e.key === 'h') hideAmounts.set((h) => !h)
  }

  return (
    <div ref={root} className={`bk-app ${narrow ? 'is-narrow' : ''}`} tabIndex={-1} onKeyDown={onKey}>
      <header className="bk-bar">
        <button type="button" className="btn btn-small btn-primary" onClick={() => void refresh()} disabled={busy || !ready.length} title={ready.length ? 'Ask the bank again (R)' : undefined}>
          {busy ? 'Reading…' : 'Refresh'}
        </button>
        <span className="muted bk-fresh" role="status">
          {lastRead ? `Read ${when(lastRead, now)}` : 'Not read yet'}
          {!busy && targets.length > 0 && !ready.length && `. The bank can be asked again ${when(next, now)}`}
        </span>
        <span className="bk-spacer" />
        <button type="button" className="btn btn-small" aria-pressed={hidden} aria-label={hidden ? 'Show amounts' : 'Hide amounts'} onClick={() => hideAmounts.set(!hidden)} title="For when someone looks along (H)">
          {hidden ? 'Show' : 'Hide'}{narrow ? '' : ' amounts'}
        </button>
        <button type="button" className="btn btn-small" onClick={() => void askAgent()}>
          Ask an agent…
        </button>
        <button type="button" className="btn btn-small" onClick={settings} aria-label="Bank settings">
          {narrow ? '⚙' : 'Settings'}
        </button>
      </header>

      {ending.map((c) => (
        <div key={c.id} className={`bk-ending ${c.status === 'active' ? '' : 'is-over'}`} role="status">
          <span>
            {c.status === 'active' ? `${c.bank}: your approval ends ${when(c.validUntil, now)}.` : c.status === 'expired' ? `${c.bank}: your approval is over. What was read before stays until you renew it.` : `${c.bank}: the approval was withdrawn. Renew it to read again.`}
          </span>
          <button type="button" className="btn btn-small btn-primary" onClick={() => renewBank(c).catch((e: Error) => setError(e.message))}>
            Renew
          </button>
        </div>
      ))}
      {error && (
        <p className="t-red copyable bk-error" role="alert">
          {error}
        </p>
      )}

      <div className="bk-body">
        <section className="bk-side" aria-label="Accounts">
          <ul className="bk-cards">
            {view.accounts.length > 1 && (
              <li>
                <button type="button" className={`bk-card is-all ${picked ? '' : 'is-on'}`} aria-pressed={!picked} onClick={() => setPicked(null)}>
                  <strong>All accounts</strong>
                  <span className="muted">{view.accounts.length} accounts</span>
                </button>
              </li>
            )}
            {view.accounts.map((a) => (
              <li key={a.id}>
                <AccountCard a={a} on={picked === a.id || view.accounts.length === 1} now={now} onPick={() => setPicked(picked === a.id ? null : a.id)} />
              </li>
            ))}
          </ul>
          <div className="bk-month" aria-label="Money in and out">
            <div className="bk-month-head">
              <button type="button" className="btn btn-small btn-ghost" onClick={() => step(-1)} aria-label="Month before">
                ‹
              </button>
              <strong>{new Date(`${month}-15T12:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</strong>
              <button type="button" className="btn btn-small btn-ghost" onClick={() => step(1)} disabled={month >= monthOf(new Date())} aria-label="Month after">
                ›
              </button>
            </div>
            {sums?.map((s) => (
              <dl key={s.currency}>
                <div>
                  <dt>In{sums.length > 1 ? `, ${s.currency}` : ''}</dt>
                  <dd>
                    <Amount amount={s.in} currency={s.currency} sign="in" />
                  </dd>
                </div>
                <div>
                  <dt>Out{sums.length > 1 ? `, ${s.currency}` : ''}</dt>
                  <dd>
                    <Amount amount={s.out} currency={s.currency} sign="out" />
                  </dd>
                </div>
              </dl>
            ))}
            {sums && !sums.length && <p className="muted">Nothing booked{account ? ' on this account' : ''} in what is kept.</p>}
            {!!sums?.length && <p className="muted">Booked payments only. Money you moved between your own accounts counts too.</p>}
          </div>
        </section>

        <section className="bk-list" aria-label="Transactions">
          <div className="bk-filters">
            <input ref={find} type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={narrow ? 'Search' : 'Search name, description or amount'} aria-label="Search transactions" spellCheck={false} autoComplete="off" />
            <Select className="set-select" value={range} options={RANGES.map((r) => ({ value: r.value, label: r.label }))} onChange={setRange} aria-label="Dates" />
          </div>
          {!list ? (
            <p className="muted bk-none">Loading…</p>
          ) : !days.length ? (
            <p className="muted bk-none">{query || range !== 'all' ? 'Nothing found with this search and these dates.' : busy ? 'Reading your transactions for the first time. This can take a minute.' : lastRead ? 'No transactions in what the bank gave.' : 'Nothing read yet: press Refresh.'}</p>
          ) : (
            days.map((d) => (
              <div key={d.day} className="bk-day">
                <h3>{dayLabel(d.day)}</h3>
                <ul>
                  {d.items.map((t) => {
                    const key = `${t.account}.${t.id}`
                    return (
                      <li key={key}>
                        <button type="button" className={`bk-tx ${t.status === 'booked' ? '' : 'is-pending'}`} aria-expanded={open === key} onClick={() => setOpen(open === key ? null : key)}>
                          <span className="bk-tx-who">
                            <strong>{t.who || t.text || 'No name given'}</strong>
                            <span className="muted">{[t.status !== 'booked' ? t.status[0].toUpperCase() + t.status.slice(1) : '', !account && view.accounts.length > 1 ? names.get(t.account) : '', t.who ? t.text : ''].filter(Boolean).join(' · ')}</span>
                          </span>
                          <Amount amount={t.amount} currency={t.currency} sign={t.dir} />
                        </button>
                        {open === key && (
                          <dl className="bk-tx-more copyable">
                            {t.text && <div><dt>Description</dt><dd>{t.text}</dd></div>}
                            <div><dt>Status</dt><dd>{t.status === 'booked' ? `Booked${t.booked ? `: ${dayLabel(t.booked)}` : ''}` : `${t.status[0].toUpperCase()}${t.status.slice(1)}: it can still change or disappear`}</dd></div>
                            {t.made && t.made !== t.booked && <div><dt>Made</dt><dd>{dayLabel(t.made)}</dd></div>}
                            {t.original && <div><dt>Charged as</dt><dd>{hidden ? '••••' : t.original}</dd></div>}
                            <div><dt>Account</dt><dd>{names.get(t.account)}</dd></div>
                          </dl>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))
          )}
          {list && list.total > list.transactions.length && (
            <button type="button" className="btn btn-small bk-load" onClick={() => void more()}>
              {Math.min(PAGE, list.total - list.transactions.length)} more of {list.total}
            </button>
          )}
        </section>
      </div>
    </div>
  )
}

function AccountCard({ a, on, now, onPick }: { a: BankAccount; on: boolean; now: number; onPick: () => void }) {
  const [main, ...rest] = a.balances
  // Several balances in other currencies are one account's too; other kinds of the same money are not repeated.
  const others = rest.filter((b, i) => b.currency !== main?.currency && rest.findIndex((x) => x.currency === b.currency) === i)
  return (
    <button type="button" className={`bk-card ${on ? 'is-on' : ''}`} aria-pressed={on} onClick={onPick}>
      <span className="bk-card-name">
        <strong>{a.name}</strong>
        <span className="muted">
          {a.bank} {a.number}
        </span>
      </span>
      {main ? <Amount amount={main.amount} currency={main.currency} /> : <span className="muted">{a.readable ? 'No balance yet' : 'Cannot be read'}</span>}
      {others.map((b) => (
        <Amount key={b.currency} amount={b.amount} currency={b.currency} />
      ))}
      {main && (
        <span className="muted bk-card-when">
          {main.type[0].toUpperCase() + main.type.slice(1)}, as of {a.balancesAt ? when(a.balancesAt, now) : 'unknown'}
        </span>
      )}
      {a.problem && <span className="t-red">{a.problem}</span>}
    </button>
  )
}

