import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { agentModels, type ModelInfo } from '../../data/agents'
import { modelName } from '../../data/agentModelNames'
import { BANK_RESULTS, changeBankAccount, connectBank, disconnectBank, listBanks, refreshBankAccount, removeBankConnection, saveBankApp, saveBankSettings, useBank, type BankAccount, type BankConnection, type BankView } from '../../data/bank'
import { BANK_RETENTION } from '../../data/bankRules'
import { browserOnly } from '../../os/account'
import { agentsPageMode } from '../../os/agentsPageMode'
import { ask, askText, tell } from '../../os/Dialogs'
import { inCloudApp } from '../../os/nativeApp'
import { Select } from '../../os/Select'
import { ModelSelect } from '../AgentsModelPicker'
import './bank.css'

// Settings → Integrations → Bank accounts, the same page in Settings → Agents (also on the Agents page)
// and in the Bank app before a bank is linked. First the way there, one step at a time, for someone
// who has never heard of Enable Banking; then the banks, their accounts and who may see them. The
// key goes to the server and is not shown again (server/bank.ts).

const FAQ = 'https://enablebanking.com/docs/faq/'
const PRIVACY = 'https://enablebanking.com/privacy/'
const CONSENTS = 'https://enablebanking.com/data-sharing-consents/'

const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">
    {children}
  </a>
)
const Toggle = ({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} className={`set-toggle ${on ? 'is-on' : ''}`} disabled={disabled} onClick={() => onChange(!on)} />
)

/** A value to copy into a form somewhere else. */
function CopyLine({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () =>
    void navigator.clipboard?.writeText(value).then(
      () => (setCopied(true), setTimeout(() => setCopied(false), 1500)),
      () => {},
    )
  return (
    <div className="bk-copy">
      <span className="muted">{label}</span>
      <code className="copyable">{value}</code>
      <button type="button" className="btn btn-small" onClick={copy} aria-label={`Copy: ${label}`}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}

/** "in 4 hours", "2 days ago": times from the server, against its own clock. */
export function when(at: number, now: number): string {
  const s = (at - now) / 1000
  const a = Math.abs(s)
  if (a < 45) return s > 0 ? 'in a moment' : 'just now'
  const [n, unit] = a < 3600 ? [s / 60, 'minute' as const] : a < 86400 ? [s / 3600, 'hour' as const] : [s / 86400, 'day' as const]
  return new Intl.RelativeTimeFormat('en', { numeric: 'always' }).format(Math.round(n) || Math.sign(n), unit)
}
const date = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

/** What Enable Banking is, said before anything is given to it. */
function Facts() {
  return (
    <aside className="bk-facts">
      <p>
        <strong>Good to know first.</strong> Banks only let licensed companies read accounts for you. Enable Banking is one: your balances and transactions pass through it on their way here. It says it does not keep them.
      </p>
      <ul>
        <li>Read only. Nothing here can pay, and it never sees your bank password: you sign in at the bank itself.</li>
        <li>Each approval ends by itself, for most banks after about 180 days. You can end it sooner here, or at <Out href={CONSENTS}>enablebanking.com/data-sharing-consents</Out>.</li>
        <li>You use an application of your own there, for your own accounts only. No other account here can use it or see yours, and no admin page shows them. Whoever runs this server could still get at what it stores, so only do this on one you trust.</li>
        <li>What was read is kept on this server, encrypted, for as long as you choose. Account numbers are kept as their last four digits.</li>
      </ul>
      <p className="muted">
        Theirs to read: <Out href={FAQ}>questions and answers</Out> · <Out href={PRIVACY}>privacy notice</Out>
      </p>
    </aside>
  )
}

/** The six things to do at Enable Banking, one on screen at a time. Its last page is the form for the id and key. */
function Guide({ view }: { view: BankView }) {
  const [step, setStep] = useState(0)
  const top = useRef<HTMLDivElement>(null)
  const go = (n: number) => {
    setStep(n)
    requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'nearest' }))
  }
  const steps: { title: string; body: ReactNode }[] = [
    {
      title: 'Make an account at Enable Banking',
      body: (
        <>
          <p>
            Open <Out href="https://enablebanking.com/sign-in/">enablebanking.com/sign-in</Out> and enter your email address. There is no password: they send you a link that signs you in, and the account is made the first time.
          </p>
          <p className="muted">It is easiest on the device you are on now: a file is downloaded later that you need here.</p>
        </>
      ),
    },
    {
      title: 'Add an application',
      body: (
        <>
          <p>
            In the menu at the top choose <strong>API applications</strong> (or open <Out href="https://enablebanking.com/cp/applications">this page</Out>), and look for <strong>Add a new application</strong>.
          </p>
          <ul>
            <li>
              Choose <strong>Production</strong>. Sandbox only has made-up test banks.
            </li>
            <li>
              Leave the choice for the key on <strong>Generate in the browser and export private key</strong>.
            </li>
          </ul>
        </>
      ),
    },
    {
      title: 'Fill in the form',
      body: (
        <>
          <p>The name and description are what your bank shows you later, so pick something you recognise. Copy the addresses exactly.</p>
          <CopyLine label="Application name" value="My MvL OS" />
          <CopyLine label="Allowed redirect URL" value={view.callback} />
          <CopyLine label="Description" value="My own accounts in my own MvL OS" />
          <CopyLine label="Privacy URL, and the terms URL if it asks for one" value={`${view.origin}/privacy.html`} />
          <p>
            For <strong>data protection email</strong> use your own address: you are the only one whose data it is about.
          </p>
        </>
      ),
    },
    {
      title: 'Register it, and keep the key',
      body: (
        <>
          <p>
            Press <strong>Register</strong>. Your browser downloads a file with a long name ending in <code>.pem</code>. That is the private key, and its name is your application id.
          </p>
          <p>Keep that file somewhere safe and never send it to anyone. Enable Banking cannot give it to you again; if you lose it, add a new application.</p>
        </>
      ),
    },
    {
      title: 'Link your bank accounts to it',
      body: (
        <>
          <p>
            The new application says it is inactive. On it, choose <strong>Activate by linking accounts</strong>. Not “Request activation”: that is for companies.
          </p>
          <ul>
            <li>Pick your country and bank, and approve at the bank.</li>
            <li>
              Do this for <strong>every account</strong> you want to see here, also at other banks. Accounts you do not link will not show up.
            </li>
            <li>After the first one the application says it is active, in restricted mode. That is right: it can only ever read your own linked accounts.</li>
          </ul>
        </>
      ),
    },
    {
      title: 'Give the id and key to MvL OS',
      body: <AppForm view={view} />,
    },
  ]
  const s = steps[step]
  return (
    <div className="bk-guide" ref={top}>
      <ol className="bk-dots" aria-label="Steps">
        {steps.map((x, i) => (
          <li key={x.title}>
            <button type="button" className={i === step ? 'is-on' : i < step ? 'is-done' : ''} aria-current={i === step ? 'step' : undefined} aria-label={`Step ${i + 1}: ${x.title}`} title={x.title} onClick={() => go(i)}>
              {i + 1}
            </button>
          </li>
        ))}
      </ol>
      <section className="bk-step" aria-live="polite">
        <h4>
          <span className="muted">
            Step {step + 1} of {steps.length}
          </span>
          {s.title}
        </h4>
        {s.body}
      </section>
      <div className="set-actions bk-nav">
        <button type="button" className="btn btn-small" disabled={!step} onClick={() => go(step - 1)}>
          ‹ Back
        </button>
        {step < steps.length - 1 && (
          <button type="button" className="btn btn-small btn-primary" onClick={() => go(step + 1)}>
            Done, next ›
          </button>
        )}
        {step < steps.length - 1 && (
          <button type="button" className="btn btn-small btn-ghost" onClick={() => go(steps.length - 1)}>
            I have the id and key
          </button>
        )}
      </div>
    </div>
  )
}

/** The application's id and private key. The key file's name is the id, so picking the file fills in both. */
function AppForm({ view, onDone }: { view: BankView; onDone?: () => void }) {
  const [appId, setAppId] = useState('')
  const [key, setKey] = useState('')
  const [file, setFile] = useState('')
  const [paste, setPaste] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pick = useRef<HTMLInputElement>(null)
  const read = async (f: File | undefined) => {
    if (!f) return
    setError('')
    if (f.size > 16 * 1024) return setError('That is too big for a key file. It is the small .pem file your browser downloaded')
    setKey(await f.text())
    setFile(f.name)
    const id = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/i.exec(f.name)?.[1]
    if (id && !appId.trim()) setAppId(id)
  }
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (view.app && view.accounts.length && !(await ask({ title: 'Use another application?', body: 'The banks connected now are disconnected, and what was read of them here is deleted. You connect them again with the new one.', confirm: 'Replace', danger: true }))) return
    setBusy(true)
    setError('')
    try {
      await saveBankApp(appId, key)
      setKey('')
      onDone?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="set-form bk-form" onSubmit={(e) => void save(e)}>
      <label>
        <span>Application id</span>
        <input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" spellCheck={false} autoComplete="off" autoCapitalize="off" required disabled={busy} />
      </label>
      <div className="bk-key">
        <span>Private key</span>
        <input ref={pick} type="file" hidden onChange={(e) => (void read(e.target.files?.[0]), (e.target.value = ''))} />
        <button type="button" className="btn btn-small" onClick={() => pick.current?.click()} disabled={busy}>
          Choose the .pem file…
        </button>
        <button type="button" className="btn btn-small btn-ghost" onClick={() => setPaste((p) => !p)} aria-expanded={paste} disabled={busy}>
          Paste it instead
        </button>
        {file && !paste && <span className="muted bk-file">{file}</span>}
      </div>
      {paste && <textarea className="bk-pem" rows={5} value={key} onChange={(e) => (setKey(e.target.value), setFile(''))} placeholder="-----BEGIN PRIVATE KEY-----" spellCheck={false} autoComplete="off" autoCapitalize="off" aria-label="Private key" data-1p-ignore data-lpignore="true" data-bwignore="true" disabled={busy} />}
      <p className="muted set-help">Checked with Enable Banking, then stored encrypted on this server. It is never shown again, here or to your agents.</p>
      <div className="set-actions">
        <button className="btn btn-small btn-primary" disabled={busy || !appId.trim() || !key.trim()}>
          {busy ? 'Checking…' : 'Save'}
        </button>
        {onDone && (
          <button type="button" className="btn btn-small" onClick={onDone} disabled={busy}>
            Cancel
          </button>
        )}
      </div>
      {error && (
        <p className="t-red copyable" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}

const FALLBACK = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GB', 'GR', 'HR', 'HU', 'IE', 'IS', 'IT', 'LI', 'LT', 'LU', 'LV', 'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK']
const back = () => (agentsPageMode() ? ('agents' as const) : ('desktop' as const))

/** Country, bank, and off to it. */
function Connect({ view, onError }: { view: BankView; onError: (e: string) => void }) {
  const countries = useMemo(() => {
    const names = new Intl.DisplayNames(['en'], { type: 'region' })
    return (view.app?.countries.length ? view.app.countries : FALLBACK).map((c) => ({ value: c, label: names.of(c) ?? c })).sort((a, b) => a.label.localeCompare(b.label))
  }, [view.app])
  const [country, setCountry] = useState(() => {
    const mine = navigator.language.split('-')[1]?.toUpperCase()
    return countries.find((c) => c.value === mine)?.value ?? countries.find((c) => c.value === 'NL')?.value ?? countries[0]?.value ?? 'NL'
  })
  const [banks, setBanks] = useState<{ name: string; beta: boolean; days: number }[] | null>(null)
  const [find, setFind] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let alive = true
    setBanks(null)
    setPicked(null)
    listBanks(country).then(
      (b) => alive && setBanks(b),
      (e: Error) => alive && (setBanks([]), onError(e.message)),
    )
    return () => {
      alive = false
    }
  }, [country]) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = (banks ?? []).filter((b) => b.name.toLowerCase().includes(find.trim().toLowerCase()))
  const go = async () => {
    if (!picked || browserOnly('Connecting a bank')) return
    setBusy(true)
    try {
      await connectBank({ country, bank: picked, back: back() })
    } catch (e) {
      onError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <div className="bk-connect">
      <div className="bk-connect-row">
        <Select className="set-select" value={country} options={countries} onChange={setCountry} aria-label="Country" />
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find your bank" aria-label="Find your bank" spellCheck={false} />
      </div>
      <ul className="bk-banks" role="listbox" aria-label="Banks">
        {banks === null && <li className="muted">Reading the list…</li>}
        {banks !== null && !shown.length && <li className="muted">{banks.length ? 'No bank by that name here.' : 'No banks for this country.'}</li>}
        {shown.slice(0, 200).map((b) => (
          <li key={b.name} role="option" aria-selected={picked === b.name}>
            <button type="button" className={picked === b.name ? 'is-on' : ''} onClick={() => setPicked(b.name)}>
              <span>{b.name}</span>
              <span className="muted">
                {b.beta ? 'new · ' : ''}up to {b.days} days
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="muted set-help">You go to Enable Banking and your bank, and approve there once more, this time for MvL OS itself. Then you come back here. Use this same browser for all of it.</p>
      <div className="set-actions">
        <button type="button" className="btn btn-small btn-primary" disabled={!picked || busy} onClick={() => void go()}>
          {busy ? 'Going to your bank…' : picked ? `Connect ${picked}` : 'Connect'}
        </button>
      </div>
    </div>
  )
}

/** Renewing goes to the same bank again; the accounts keep their names, switches and history. */
export async function renewBank(c: Pick<BankConnection, 'id' | 'bank' | 'country'>) {
  if (browserOnly('Renewing a bank connection')) return
  await connectBank({ country: c.country, bank: c.bank, renew: c.id, back: back() })
}

/** "Read 5 minutes ago", and why not later. */
function freshness(a: BankAccount, now: number): string {
  const at = Math.max(a.balancesAt ?? 0, a.transactionsAt ?? 0)
  const read = at ? `Read ${when(at, now)}` : 'Not read yet'
  const next = a.refreshAt > now ? ` · next ${when(a.refreshAt, now)}` : ''
  return `${read}${next}`
}

/** `result`: how a consent went, when the bank's page just came back here. */
export function BankSettings({ result }: { result?: string }) {
  const { view, error: loadError } = useBank()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(() => (result ? (BANK_RESULTS[result] ?? null) : null))
  const [busy, setBusy] = useState<string | null>(null)
  const [reading, setReading] = useState<string[]>([])
  const [adding, setAdding] = useState(false)
  const [replacing, setReplacing] = useState(false)
  useEffect(() => {
    if (result && BANK_RESULTS[result]) setNotice(BANK_RESULTS[result])
  }, [result])
  // On the Agents page the answer is in the address: said once, and taken off it.
  useEffect(() => {
    if (!agentsPageMode()) return
    const params = new URLSearchParams(location.search)
    const r = params.get('bank')
    if (!r) return
    setNotice(BANK_RESULTS[r] ?? BANK_RESULTS.error)
    params.delete('bank')
    history.replaceState(history.state, '', `${location.pathname}${params.size ? `?${params}` : ''}`)
  }, [])
  if (!view) return <p className={loadError ? 't-red copyable' : 'muted'}>{loadError ?? 'Loading…'}</p>
  const run = async (what: string, job: () => Promise<unknown>) => {
    setBusy(what)
    setError('')
    try {
      await job()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  // Reading an account can take the bank a minute, so it goes on by itself: only that account says so,
  // and everything else here stays usable meanwhile.
  const read = (id: string) => {
    setReading((r) => [...r, id])
    refreshBankAccount(id)
      .then((v) => v.error && setError(v.error), (e: Error) => setError(e.message))
      .finally(() => setReading((r) => r.filter((x) => x !== id)))
  }
  const ended = async (v: BankView) => {
    if (v.unconfirmed) await tell({ title: 'Disconnected here', body: <p>Everything is gone from this server, but Enable Banking did not confirm that the approval has ended. You can end it yourself at <Out href={CONSENTS}>enablebanking.com/data-sharing-consents</Out>.</p> })
  }
  const messages = (
    <>
      {notice && (
        <p className={`bk-notice ${notice.ok ? 'is-ok' : 'is-bad'}`} role="status">
          {notice.text}
        </p>
      )}
      {error && (
        <p className="t-red copyable" role="alert">
          {error}
        </p>
      )}
    </>
  )
  const blocked = view.addressProblem ? (
    <p className="bk-notice is-bad" role="alert">
      {view.addressProblem} Banks can only send you back to a public https address. Whoever runs this server can set that.
    </p>
  ) : inCloudApp() ? (
    <p className="bk-notice">Your bank's pages do not open inside this app. Connect in your browser: open {view.origin} there, sign in and go to this same page. It then works here too.</p>
  ) : null

  if (!view.app)
    return (
      <div className="bk">
        <p>See your own bank accounts in the Bank app, and let your agents look up payments. Setting it up takes about ten minutes, once.</p>
        {messages}
        {blocked}
        <Facts />
        <Guide view={view} />
      </div>
    )

  const accountsOf = (c: BankConnection) => view.accounts.filter((a) => a.connection === c.id)
  return (
    <div className="bk">
      {messages}
      {blocked}
      {!view.connections.length && (
        <>
          <h4 className="set-subhead">Connect your bank</h4>
          <Connect view={view} onError={setError} />
        </>
      )}
      {view.connections.map((c) => (
        <section key={c.id} className="bk-conn">
          <div className="bk-conn-head">
            <span className="set-row-text">
              <strong>{c.bank}</strong>
              <span className={c.status === 'active' ? (c.soon ? 't-orange' : 'muted') : 't-red'}>
                {c.status === 'active' ? `Approved until ${date(c.validUntil)}${c.soon ? `, ${when(c.validUntil, view.now)}` : ''}` : c.status === 'expired' ? 'The approval is over: renew it to read again' : 'The approval was withdrawn: renew it to read again'}
              </span>
            </span>
            <button type="button" className={`btn btn-small ${c.status !== 'active' || c.soon ? 'btn-primary' : ''}`} disabled={!!busy || !!view.addressProblem} onClick={() => void run(`renew-${c.id}`, () => renewBank(c))}>
              Renew
            </button>
            <button type="button" className="btn btn-small" disabled={!!busy} onClick={async () => (await ask({ title: `Disconnect ${c.bank}?`, body: 'Its accounts, and everything read of them, are deleted here, and the approval at the bank is ended. Agents threads that already have some of it keep what is written in them.', confirm: 'Disconnect', danger: true })) && void run(`end-${c.id}`, () => removeBankConnection(c.id).then(ended))}>
              Disconnect
            </button>
          </div>
          <ul className="set-list">
            {accountsOf(c).map((a) => (
              <li key={a.id} className="set-row bk-account">
                <span className="set-row-text">
                  <strong>
                    {a.name} <span className="muted">{a.number}</span>
                  </strong>
                  <span className="muted">{a.readable ? freshness(a, view.now) : 'The bank does not let this one be read'}</span>
                  {a.problem && <span className="t-red">{a.problem}</span>}
                </span>
                <span className="bk-account-actions">
                  <button type="button" className="btn btn-small btn-ghost" disabled={!!busy} onClick={async () => {
                    const name = await askText({ title: 'Name this account', body: <p className="muted">Shown here, in the Bank app and to your agents. Empty for the bank's own name.</p>, value: a.label, placeholder: a.name, confirm: 'Save' })
                    if (name !== null) void run(`name-${a.id}`, () => changeBankAccount(a.id, { label: name }))
                  }}>
                    Rename
                  </button>
                  <button type="button" className="btn btn-small" disabled={reading.includes(a.id) || !a.readable || c.status !== 'active' || a.refreshAt > view.now} onClick={() => read(a.id)}>
                    {reading.includes(a.id) ? 'Reading…' : 'Refresh'}
                  </button>
                  <span className="bk-agents">
                    <span className="muted">Agents</span>
                    <Toggle on={a.agents} disabled={!!busy} onChange={(on) => void run(`agents-${a.id}`, async () => { await changeBankAccount(a.id, { agents: on }); if (on && a.readable && c.status === 'active' && !a.transactionsAt && !reading.includes(a.id)) read(a.id) })} label={`Agents may see ${a.name}`} />
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!!view.connections.length &&
        (adding ? (
          <>
            <h4 className="set-subhead">Connect another bank</h4>
            <Connect view={view} onError={setError} />
          </>
        ) : (
          <div className="set-actions">
            <button type="button" className="btn btn-small" disabled={!!view.addressProblem} onClick={() => setAdding(true)}>
              Connect another bank…
            </button>
          </div>
        ))}
      {!!view.accounts.length && (
        <p className="muted set-help">Banks allow few reads a day while you are away, often four, so agents working on their own mostly get what was read before. While you are here, anything older than a quarter of an hour is read again when it is needed.</p>
      )}

      {!!view.accounts.length && <ModelRules view={view} run={run} busy={!!busy} />}

      <h4 className="set-subhead">Kept on this server</h4>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Keep transactions for</strong>
            <span className="muted">Encrypted. Older ones are deleted; a longer time reads them again if the bank still gives them, often 90 days at most</span>
          </span>
          <Select className="set-select" value={view.retention} options={BANK_RETENTION.map((d) => ({ value: d, label: d < 365 ? `${d} days` : d === 365 ? 'A year' : 'Two years' }))} onChange={(retention) => void run('retention', () => saveBankSettings({ retention }))} aria-label="Keep transactions for" disabled={!!busy} />
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Your Enable Banking application</strong>
            <span className="muted">
              Set{view.app.sandbox ? ' (sandbox: test banks only)' : ''} · key {view.app.fingerprint}
            </span>
          </span>
          <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => setReplacing((r) => !r)} aria-expanded={replacing}>
            Replace…
          </button>
        </li>
      </ul>
      {replacing && <AppForm view={view} onDone={() => setReplacing(false)} />}
      {replacing && <CopyLine label="Redirect URL it must have" value={view.callback} />}
      <details className="bk-more">
        <summary>About Enable Banking, and ending access</summary>
        <Facts />
      </details>
      <div className="set-actions">
        <button
          type="button"
          className="btn btn-small btn-danger"
          disabled={!!busy}
          onClick={async () => (await ask({ title: 'Disconnect all of it?', body: 'The key, every bank, its accounts and everything read of them are deleted here, and the approvals are ended. Agents threads that already have some of it keep what is written in them: delete those yourself if you want it gone.', confirm: 'Disconnect everything', danger: true })) && void run('all', () => disconnectBank().then(ended))}
        >
          Disconnect everything…
        </button>
      </div>
    </div>
  )
}

/** Which models may see bank data: the user's own endpoints as a whole, and others one by one. */
function ModelRules({ view, run, busy }: { view: BankView; run: (what: string, job: () => Promise<unknown>) => Promise<void>; busy: boolean }) {
  const [models, setModels] = useState<ModelInfo[]>([])
  useEffect(() => void agentModels().then(setModels, () => {}), [])
  const { own, models: named } = view.models
  const nameOf = (id: string) => modelName(id, models.find((m) => m.name === id)?.label).name
  const add = async (id: string | null) => {
    if (!id || named.includes(id)) return
    if (!(await ask({ title: `Let ${nameOf(id)} see bank data?`, body: 'Whatever it reads goes to the company that runs it: amounts, names, dates, descriptions. That holds for every thread and task with Bank accounts switched on.', confirm: 'Allow', danger: true }))) return
    void run('models', () => saveBankSettings({ models: { own, models: [...named, id] } }))
  }
  const rest = models.filter((m) => !named.includes(m.name) && !(own && m.name.startsWith('custom/')))
  return (
    <>
      <h4 className="set-subhead">Models that may see bank data</h4>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Models on my own endpoints</strong>
            <span className="muted">Every model of the OpenAI-compatible APIs you added yourself</span>
          </span>
          <Toggle on={own} disabled={busy} onChange={(on) => void run('models', () => saveBankSettings({ models: { own: on, models: named } }))} label="Models on my own endpoints may see bank data" />
        </li>
        {named.map((id) => (
          <li key={id} className="set-row">
            <span className="set-row-text">
              <strong>{nameOf(id)}</strong>
              <span className="muted">{id}</span>
            </span>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run('models', () => saveBankSettings({ models: { own, models: named.filter((m) => m !== id) } }))}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <div className="bk-add-model">
        <span className="muted">Allow another model</span>
        <ModelSelect models={rest} value={null} automaticLabel="Choose…" onChange={(id) => void add(id)} label="Allow another model to see bank data" disabled={busy || !rest.length} />
      </div>
      <p className="muted set-help">
        The server holds to this for everything in a thread that has read your bank: answers, titles, suggested replies, summaries, helpers and background tasks. If you move such a thread to another model, you are asked first. Agents only get the bank tools in threads and tasks where you switch on <strong>Bank accounts</strong> under Tools, and it is off until you do.
      </p>
    </>
  )
}
