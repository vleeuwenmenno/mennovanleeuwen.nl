import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { adminStats, adminUser, adminUsers, banUser, clearUserLimits, deleteUser, getLimitDefaults, getSttAdmin, runnerHealth, setAdminSettings, setLimitDefaults, setSttAdmin, setUserLimits, setUserPython, setUserViewer, browserHealth, signOutUser, testSttAdmin, unbanUser, type AdminStats, type AdminUser, type LimitPatch, type SttAdmin } from '../data/admin'
import { fileSize } from '../data/agents'
import { checkLimitValue, formatLimit, LIMITS, limitDef, type EffectiveLimit, type LimitDefaults, type LimitId, type LimitTier } from '../data/limits'
import { timeAgo } from '../data/recents'
import { loadAccount, useAccount } from '../os/account'
import { ask } from '../os/Dialogs'

// Settings → Users, only for admins (ADMIN_GITHUB_IDS on the server, which checks every request
// itself): sign-up open or closed and the cap, the limits each account gets (src/data/limits.ts:
// a default for regular accounts, one for admins, and per account), then every account,
// searchable, with what it links and how much it stores. Never what it stores.

const ago = (t: number | null) => (t ? timeAgo(new Date(t).toISOString()) : 'never')

function Toggle({ on, idle, onChange, label }: { on: boolean; /** What it switches doesn't work now, on or off */ idle?: boolean; onChange: (on: boolean) => void; label: string }) {
  return <button role="switch" aria-checked={on} aria-label={label} className={`set-toggle ${on ? 'is-on' : ''} ${idle ? 'is-idle' : ''}`} onClick={() => onChange(!on)} />
}

function Avatar({ u }: { u: AdminUser }) {
  return u.avatar ? <img className="usr-avatar" src={u.avatar} alt="" /> : <span className="usr-avatar is-blank">{u.login[0].toUpperCase()}</span>
}

export function UsersSettings() {
  const account = useAccount()
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [cap, setCap] = useState('')
  const [query, setQuery] = useState('')
  const [users, setUsers] = useState<AdminUser[] | null>(null)
  const [next, setNext] = useState<string | null>(null)
  const [open, setOpen] = useState<AdminUser | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (q: string, cursor: string | null = null) => {
    try {
      const page = await adminUsers(q, cursor)
      setUsers((u) => (cursor ? [...(u ?? []), ...page.users] : page.users))
      setNext(page.next)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  const refreshStats = useCallback(() => {
    adminStats().then((s) => {
      setStats(s)
      setCap(String(s.max))
    }, (e: Error) => setError(e.message))
  }, [])

  useEffect(refreshStats, [refreshStats])
  // Searching as you type, a moment after the last key.
  useEffect(() => {
    const t = setTimeout(() => void load(query), query ? 250 : 0)
    return () => clearTimeout(t)
  }, [query, load])

  if (!account.user?.admin) return <p className="muted">Only admins see the accounts.</p>

  const save = (body: Parameters<typeof setAdminSettings>[0]) =>
    setAdminSettings(body).then((s) => {
      setStats(s)
      setCap(String(s.max))
    }, (e: Error) => setError(e.message))

  const changed = (u: AdminUser | null, id: number) => {
    setUsers((list) => (u ? list?.map((x) => (x.id === id ? u : x)) : list?.filter((x) => x.id !== id)) ?? null)
    setOpen(u)
    refreshStats()
  }

  if (open) return <UserDetail u={open} runner={stats?.runner} browser={stats?.browser} self={open.id === account.user.id} onBack={() => setOpen(null)} onChange={(u) => changed(u, open.id)} />

  const submitCap = (e: FormEvent) => {
    e.preventDefault()
    void save({ maxUsers: Number(cap) })
  }

  return (
    <>
      <section className="set-section">
        <h4>Sign-up</h4>
        <ul className="set-list">
          <li className="set-row">
            <span className="set-row-text">
              <strong>Open for new accounts</strong>
              <span className="muted">{stats ? (stats.open ? (stats.count >= stats.max ? "Open, but full: newcomers see \"We're full\"" : 'Any GitHub account can sign up') : 'Closed: only existing accounts sign in') : '…'}</span>
            </span>
            {stats && <Toggle on={stats.open} onChange={(on) => void save({ registration: on ? 'open' : 'closed' })} label="Open for new accounts" />}
          </li>
          <li className="set-row">
            <span className="set-row-text">
              <strong>Accounts</strong>
              <span className="muted">{stats ? `${stats.count} of ${stats.max} used${stats.banned ? ` · ${stats.banned} banned (they keep their spot)` : ''}` : '…'}</span>
            </span>
            <form className="set-form set-form-row usr-cap" onSubmit={submitCap}>
              <input type="number" min={0} value={cap} onChange={(e) => setCap(e.target.value)} aria-label="Most accounts" />
              <button className="btn btn-small" disabled={!stats || cap === String(stats.max)}>
                Set
              </button>
            </form>
          </li>
        </ul>
      </section>

      <LimitsSection />

      <SpeechToText />

      <section className="set-section">
        <h4>Accounts</h4>
        <input className="set-search usr-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by login or name" aria-label="Search accounts" />
        {error && <p className="t-red copyable">{error}</p>}
        {users === null ? (
          <p className="muted">Loading…</p>
        ) : users.length === 0 ? (
          <p className="muted">{query ? 'Nobody matches.' : 'No accounts yet.'}</p>
        ) : (
          <ul className="set-list">
            {users.map((u) => (
              <li key={u.id} className="set-row set-row-link">
                <button onClick={() => setOpen(u)} aria-label={`${u.login}: details`}>
                  <Avatar u={u} />
                  <span className="set-row-text">
                    <strong>
                      {u.name ?? u.login}
                      {u.admin && <span className="set-badge">Admin</span>}
                      {u.banned && <span className="set-badge usr-banned">Banned</span>}
                    </strong>
                    <span className="muted">
                      @{u.login} · seen {ago(u.lastSeenAt)} · {fileSize(u.storageBytes)}
                      {u.services.length ? ` · ${[...new Set(u.services)].join(', ')}` : ''}
                    </span>
                  </span>
                  <span className="set-chevron" aria-hidden>
                    ›
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {next && (
          <button className="btn btn-small" onClick={() => void load(query, next)}>
            Show more
          </button>
        )}
      </section>
      <p className="muted set-help">Admins see who has an account and how much it stores, never the notes, threads, memories or files in it. Admins themselves are set with ADMIN_GITHUB_IDS on the server.</p>
    </>
  )
}

function UserDetail({ u: listed, runner, browser, self, onBack, onChange }: { u: AdminUser; /** RUNNER_SOCKET is set on the server; undefined while that loads */ runner?: boolean; /** BROWSER_SOCKET is set on the server */ browser?: boolean; /** The admin's own account */ self: boolean; onBack: () => void; onChange: (u: AdminUser | null) => void }) {
  // The list's entry first, then the account in full (with its limits).
  const [full, setFull] = useState<AdminUser | null>(null)
  useEffect(() => {
    let live = true
    adminUser(listed.id).then((x) => live && setFull(x), () => {})
    return () => { live = false }
  }, [listed])
  const u = full?.id === listed.id ? full : listed
  const storage = u.limits?.find((l) => l.id === 'storageMb')
  const [reason, setReason] = useState('')
  const [banning, setBanning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (job: () => Promise<AdminUser | null>) => {
    setBusy(true)
    setError(null)
    try {
      onChange(await job())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const counts = u.services.reduce<Record<string, number>>((m, s) => ({ ...m, [s]: (m[s] ?? 0) + 1 }), {})
  const linked = Object.entries(counts).map(([s, n]) => (n > 1 ? `${s} ×${n}` : s))

  const ban = (e: FormEvent) => {
    e.preventDefault()
    void run(async () => {
      const ok = await ask({ title: `Ban @${u.login}?`, body: 'They are signed out everywhere and can no longer sign in. Their data stays, and so does their spot under the cap, until you delete the account.', confirm: 'Ban', danger: true })
      return ok ? banUser(u.id, reason) : u
    })
  }
  const remove = () =>
    void run(async () => {
      const ok = await ask({ title: `Delete @${u.login}?`, body: 'Their notes, layouts, Agents threads, memories and linked services are deleted for good, and their tokens revoked. They could sign up again later while there is room.', confirm: 'Delete account', danger: true })
      if (!ok) return u
      await deleteUser(u.id)
      return null
    })

  return (
    <>
      <button className="set-up" onClick={onBack}>
        ‹ Users
      </button>
      <div className="set-detail-head">
        <Avatar u={u} />
        <strong>{u.name ?? u.login}</strong>
        {u.admin && <span className="set-badge">Admin</span>}
        {u.banned && <span className="set-badge usr-banned">Banned</span>}
      </div>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>GitHub</strong>
            <a className="muted" href={`https://github.com/${u.login}`} target="_blank" rel="noopener noreferrer">
              @{u.login}
            </a>
          </span>
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Joined</strong>
            <span className="muted">
              {new Date(u.joinedAt).toLocaleDateString()} · last seen {ago(u.lastSeenAt)}
            </span>
          </span>
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Stores</strong>
            <span className="muted">
              {fileSize(u.storageBytes)}
              {storage && storage.value !== null ? ` of ${fileSize(storage.value * 1024 * 1024)}` : ''} · {u.threads} Agents {u.threads === 1 ? 'thread' : 'threads'}
            </span>
          </span>
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Linked</strong>
            <span className="muted">{linked.length ? linked.join(', ') : 'Nothing besides GitHub'}</span>
          </span>
        </li>
        {u.banned && (
          <li className="set-row">
            <span className="set-row-text">
              <strong>Banned</strong>
              <span className="muted">
                {ago(u.banned.at)}
                {u.banned.reason ? ` · ${u.banned.reason}` : ''}
              </span>
            </span>
          </li>
        )}
      </ul>

      <ul className="set-list">
        <ViewerRow u={u} browser={browser} busy={busy} onToggle={(on) => void run(async () => {
          const next = await setUserViewer(u.id, on)
          setFull(next)
          return next
        })} />
        <PythonRow u={u} runner={runner} busy={busy} onToggle={(on) => void run(async () => {
          const next = await setUserPython(u.id, on)
          // The admin's own account: the Agents tool list follows at once.
          if (self) void loadAccount()
          setFull(next)
          return next
        })} />
      </ul>
      {u.limits && <UserLimits u={u} onChange={(x) => (setFull(x), onChange(x))} />}

      {u.admin ? (
        <p className="muted set-help">Admins are managed with ADMIN_GITHUB_IDS on the server, not here.</p>
      ) : (
        <ul className="set-list">
          <li className="set-row">
            <span className="set-row-text">
              <strong>Sign out everywhere</strong>
              <span className="muted">Ends their sessions on every device; they can sign in again.</span>
            </span>
            <button className="btn btn-small" disabled={busy} onClick={() => void run(() => signOutUser(u.id))}>
              Sign out
            </button>
          </li>
          {u.banned ? (
            <li className="set-row">
              <span className="set-row-text">
                <strong>Unban</strong>
                <span className="muted">Lets them sign in again.</span>
              </span>
              <button className="btn btn-small" disabled={busy} onClick={() => void run(() => unbanUser(u.id))}>
                Unban
              </button>
            </li>
          ) : banning ? (
            <li className="set-row">
              <form className="set-form set-form-row usr-ban" onSubmit={ban}>
                <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Reason (they see it when signing in)" aria-label="Reason" autoFocus />
                <button className="btn btn-small btn-danger" disabled={busy}>
                  Ban
                </button>
                <button type="button" className="btn btn-small" onClick={() => setBanning(false)}>
                  Cancel
                </button>
              </form>
            </li>
          ) : (
            <li className="set-row">
              <span className="set-row-text">
                <strong>Ban</strong>
                <span className="muted">Signs them out and keeps them out. Their data stays.</span>
              </span>
              <button className="btn btn-small" disabled={busy} onClick={() => setBanning(true)}>
                Ban…
              </button>
            </li>
          )}
          <li className="set-row">
            <span className="set-row-text">
              <strong>Delete account</strong>
              <span className="muted">Everything they stored goes, for good.</span>
            </span>
            <button className="btn btn-small btn-danger" disabled={busy} onClick={remove}>
              Delete…
            </button>
          </li>
        </ul>
      )}
      {error && <p className="t-red copyable">{error}</p>}
    </>
  )
}

/** One value being edited: the number as typed, or Unlimited. */
type Draft = { text: string; unlimited: boolean }
const draftOf = (value: number | null): Draft => ({ text: value === null ? '' : String(value), unlimited: value === null })
const draftValue = (d: Draft): number | null => (d.unlimited ? null : d.text.trim() === '' ? NaN : Number(d.text))
const sameDraft = (d: Draft, value: number | null) => (value === null ? d.unlimited : !d.unlimited && Number(d.text) === value && d.text.trim() !== '')

/** A limit's number (in its unit) with an Unlimited switch; on a phone the two wrap under each other. */
function LimitField({ id, caption, draft, onChange, disabled }: { id: LimitId; caption: string; draft: Draft; onChange: (d: Draft) => void; disabled?: boolean }) {
  const def = limitDef(id)
  return (
    <div className="usr-limit-field">
      <span className="usr-limit-tier">{caption}</span>
      <span className="usr-limit-input">
        <input type="number" inputMode="numeric" min={def.min} max={def.max} step={1} value={draft.unlimited ? '' : draft.text} placeholder={draft.unlimited ? '∞' : ''} disabled={disabled || draft.unlimited} onChange={(e) => onChange({ ...draft, text: e.target.value })} aria-label={`${def.label}, ${caption}${def.unit === 'MB' ? ', in MB' : ''}`} />
        {def.unit === 'MB' && <span className="muted">MB</span>}
      </span>
      <label className="set-check usr-limit-unlimited">
        <input type="checkbox" checked={draft.unlimited} disabled={disabled} onChange={(e) => onChange({ text: draft.text || (def.unit === 'MB' ? '2048' : String(def.user ?? def.min)), unlimited: e.target.checked })} />
        Unlimited
      </label>
    </div>
  )
}

const TIERS: { tier: LimitTier; caption: string }[] = [
  { tier: 'user', caption: 'Users' },
  { tier: 'admin', caption: 'Admins' },
]

/** Settings → Users → Limits: each limit's default for regular accounts and for admins (server/limits.ts). */
function LimitsSection() {
  const [defaults, setDefaults] = useState<LimitDefaults | null>(null)
  const [drafts, setDrafts] = useState<Record<LimitTier, Record<string, Draft>> | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ ok: boolean; message: string } | null>(null)
  const shown = (d: LimitDefaults) => {
    setDefaults(d)
    setDrafts({
      user: Object.fromEntries(LIMITS.map((l) => [l.id, draftOf(d.user[l.id].value)])),
      admin: Object.fromEntries(LIMITS.map((l) => [l.id, draftOf(d.admin[l.id].value)])),
    })
  }
  useEffect(() => {
    getLimitDefaults().then((r) => shown(r.defaults), (e: Error) => setSaid({ ok: false, message: e.message }))
  }, [])
  const changes = (): Partial<Record<LimitTier, LimitPatch>> | string => {
    const out: Partial<Record<LimitTier, LimitPatch>> = {}
    for (const { tier } of TIERS) {
      for (const l of LIMITS) {
        const d = drafts![tier][l.id]
        if (sameDraft(d, defaults![tier][l.id].value)) continue
        const checked = checkLimitValue(l.id, draftValue(d))
        if (!checked.ok) return checked.reason
        out[tier] = { ...out[tier], [l.id]: checked.value }
      }
    }
    return out
  }
  const pending = drafts && defaults ? changes() : {}
  const dirty = typeof pending === 'string' || Object.keys(pending).length > 0
  const save = (e: FormEvent) => {
    e.preventDefault()
    const body = changes()
    if (typeof body === 'string') return setSaid({ ok: false, message: body })
    setBusy(true)
    setLimitDefaults(body)
      .then((r) => (shown(r.defaults), setSaid({ ok: true, message: 'Saved. The new limits apply right away.' })), (e: Error) => setSaid({ ok: false, message: e.message }))
      .finally(() => setBusy(false))
  }
  // Says where a default comes from when it is the server's environment.
  const note = (id: LimitId) => (TIERS.some(({ tier }) => defaults?.[tier][id].source === 'env') ? ` (${limitDef(id).env})` : '')
  return (
    <section className="set-section">
      <h4>Limits</h4>
      <p className="muted set-help">What each account may keep, and use in an hour: a default for regular accounts and one for admins. One account can get its own limits on its page below. At a limit, an account can still read and delete, but not add more; hourly limits free up as the hour passes.</p>
      {!drafts || !defaults ? (
        <p className="muted">{said && !said.ok ? '' : 'Loading…'}</p>
      ) : (
        <form onSubmit={save}>
          <ul className="set-list usr-limits">
            {LIMITS.map((l) => (
              <li key={l.id} className="set-row usr-limit">
                <span className="set-row-text">
                  <strong>{l.label}</strong>
                  <span className="muted set-row-wrap">
                    {l.help}
                    {note(l.id)}
                  </span>
                </span>
                <span className="usr-limit-fields">
                  {TIERS.map(({ tier, caption }) => (
                    <LimitField key={tier} id={l.id} caption={caption} draft={drafts[tier][l.id]} disabled={busy} onChange={(d) => setDrafts({ ...drafts, [tier]: { ...drafts[tier], [l.id]: d } })} />
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <span className="usr-stt-buttons">
            <button className="btn btn-small btn-primary" disabled={busy || !dirty}>
              Save limits
            </button>
            {dirty && (
              <button type="button" className="btn btn-small" disabled={busy} onClick={() => (shown(defaults), setSaid(null))}>
                Undo changes
              </button>
            )}
          </span>
        </form>
      )}
      {said && <p className={said.ok ? 'muted' : 't-red copyable'}>{said.message}</p>}
    </section>
  )
}

/** One limit's use as written: `1.2 GB of 2 GB`, `12 of 200`, `Unlimited`. */
function limitUse(l: EffectiveLimit, storageBytes: number) {
  const of = formatLimit(l.id, l.value)
  if (l.id === 'storageMb') return `${fileSize(storageBytes)} of ${of === 'Unlimited' ? 'unlimited' : of}`
  return l.used === null ? of : `${l.used.toLocaleString()} of ${of === 'Unlimited' ? 'unlimited' : of}${limitDef(l.id).hourly ? ' in the past hour' : ''}`
}

/** An account's page → Limits: each limit with where it comes from; an admin can give it its own or put it back on the default. */
function UserLimits({ u, onChange }: { u: AdminUser; onChange: (u: AdminUser) => void }) {
  const [editing, setEditing] = useState<{ id: LimitId; draft: Draft } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const limits = u.limits ?? []
  const run = (job: () => Promise<AdminUser>) => {
    setBusy(true)
    setError(null)
    job()
      .then((x) => (onChange(x), setEditing(null)), (e: Error) => setError(e.message))
      .finally(() => setBusy(false))
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!editing) return
    const checked = checkLimitValue(editing.id, draftValue(editing.draft))
    if (!checked.ok) return setError(checked.reason)
    run(() => setUserLimits(u.id, { [editing.id]: checked.value }))
  }
  const overrides = limits.filter((l) => l.source === 'override').length
  const resetAll = () =>
    void ask({ title: `Use the defaults for @${u.login}?`, body: `Their own limits (${overrides}) go, and every limit follows the ${u.admin ? 'admins’' : 'regular accounts’'} defaults again.`, confirm: 'Use defaults' }).then((ok) => ok && run(() => clearUserLimits(u.id)))
  return (
    <section className="set-section">
      <h4>Limits</h4>
      <ul className="set-list usr-user-limits">
        {limits.map((l) => {
          const def = limitDef(l.id)
          const open = editing?.id === l.id
          return (
            <li key={l.id} className={`set-row usr-limit ${open ? 'is-open' : ''}`}>
              <span className="set-row-text">
                <strong>
                  {def.label}
                  {l.source === 'override' && <span className="set-badge">Own limit</span>}
                </strong>
                <span className="muted set-row-wrap">
                  {limitUse(l, u.storageBytes)}
                  {l.source === 'override' ? ` · default ${formatLimit(l.id, l.tierDefault)}` : ` · ${u.admin ? 'admins’' : 'users’'} default`}
                </span>
              </span>
              {open ? (
                <form className="usr-limit-edit" onSubmit={submit}>
                  <LimitField id={l.id} caption="Own limit" draft={editing.draft} disabled={busy} onChange={(draft) => setEditing({ id: l.id, draft })} />
                  <span className="usr-stt-buttons">
                    <button className="btn btn-small btn-primary" disabled={busy}>
                      Save
                    </button>
                    <button type="button" className="btn btn-small" disabled={busy} onClick={() => (setEditing(null), setError(null))}>
                      Cancel
                    </button>
                  </span>
                </form>
              ) : (
                <span className="usr-stt-buttons usr-limit-actions">
                  {l.source === 'override' && (
                    <button className="btn btn-small" disabled={busy} onClick={() => run(() => setUserLimits(u.id, { [l.id]: 'default' }))}>
                      Use default
                    </button>
                  )}
                  <button className="btn btn-small" disabled={busy} onClick={() => (setEditing({ id: l.id, draft: draftOf(l.value) }), setError(null))} aria-label={`Change ${def.label} for @${u.login}`}>
                    Change…
                  </button>
                </span>
              )}
            </li>
          )
        })}
      </ul>
      {overrides > 0 && (
        <button className="btn btn-small" disabled={busy} onClick={resetAll}>
          Use defaults for all
        </button>
      )}
      {error && <p className="t-red copyable">{error}</p>}
    </section>
  )
}

/**
 * Self-hosted speech-to-text for everyone's dictation (server/stt.ts). The server's environment
 * (STT_URL, STT_MODEL, STT_API_KEY) applies unless an admin sets them here; empty uses it again.
 * Trusted configuration, so a private or NetBird address is fine.
 */
function SpeechToText() {
  const [view, setView] = useState<SttAdmin | null>(null)
  const [url, setUrl] = useState('')
  const [model, setModel] = useState('')
  const [key, setKey] = useState('')
  const [said, setSaid] = useState<{ ok: boolean; message: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const shown = (v: SttAdmin) => {
    setView(v)
    setUrl(v.url)
    setModel(v.model)
  }
  useEffect(() => {
    getSttAdmin().then(shown, (e: Error) => setSaid({ ok: false, message: e.message }))
  }, [])
  const save = (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setSttAdmin({ url, model, ...(key ? { key } : {}) })
      .then((v) => (shown(v), setKey(''), setSaid({ ok: true, message: 'Saved' })), (e: Error) => setSaid({ ok: false, message: e.message }))
      .finally(() => setBusy(false))
  }
  const test = () => {
    setBusy(true)
    setSaid({ ok: true, message: 'Checking, and fetching the model if it is not there yet (that can take minutes)…' })
    testSttAdmin()
      .then(setSaid, (e: Error) => setSaid({ ok: false, message: e.message }))
      .finally(() => setBusy(false))
  }
  return (
    <section className="set-section">
      <h4>Speech to text</h4>
      <p className="muted set-help">
        Dictation in Agents for every account, written down by your own Whisper server (Speaches). Empty fields use the server's STT_URL, STT_MODEL and STT_API_KEY.
        {view && (view.active ? ` Now: ${view.active.model} at ${view.active.url}.` : ' Now: not set up, so dictation uses each account’s OpenAI key or the browser.')}
        {view && ` ${view.concurrency} at a time${view.hotwords ? ', with hotwords' : ''}${view.debugKeep ? '. STT_DEBUG_KEEP_AUDIO is on: admins’ recordings are kept for 24 hours' : ''}.`}
      </p>
      <form className="set-form usr-stt" onSubmit={save}>
        <label>
          <span>Address</span>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={view?.env.url || 'http://stt:8000'} aria-label="Speech to text address" />
        </label>
        <label>
          <span>Model</span>
          <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={view?.env.model || 'Systran/faster-whisper-small'} aria-label="Speech to text model" />
        </label>
        <label>
          <span>API key</span>
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={view?.hasKey ? 'Saved (type to replace)' : view?.env.hasKey ? 'From STT_API_KEY' : 'None'} aria-label="Speech to text API key" autoComplete="off" />
        </label>
        <span className="usr-stt-buttons">
          <button className="btn btn-small btn-primary" disabled={busy}>
            Save
          </button>
          <button type="button" className="btn btn-small" disabled={busy || !view?.active} onClick={test}>
            Test
          </button>
          {view?.hasKey && (
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void setSttAdmin({ key: '' }).then(shown, (e: Error) => setSaid({ ok: false, message: e.message }))}>
              Forget the key
            </button>
          )}
        </span>
      </form>
      {said && <p className={said.ok ? 'muted' : 't-red copyable'}>{said.message}</p>}
    </section>
  )
}

type Service = 'checking' | 'ok' | 'missing' | 'failing' | 'unknown'
const SERVICE_BADGE: Record<Exclude<Service, 'ok'>, [text: string, className: string]> = {
  checking: ['Checking…', 'is-muted'],
  missing: ['Not set up', 'is-warn'],
  failing: ['Not working', 'is-bad'],
  unknown: ['Not checked', 'is-warn'],
}

/** Whether a sandbox container (the browser, the runner) is set up and answers, and what is wrong when it doesn't. */
function useService(configured: boolean | undefined, health: typeof browserHealth): { state: Service; message: string } {
  const [got, setGot] = useState<{ state: Service; message: string }>({ state: 'checking', message: '' })
  useEffect(() => {
    if (!configured) return
    let alive = true
    health().then(
      (h) => alive && setGot({ state: h.ok ? 'ok' : h.configured ? 'failing' : 'missing', message: h.message }),
      (e: Error) => alive && setGot({ state: 'unknown', message: e.message }),
    )
    return () => {
      alive = false
    }
  }, [configured, health])
  return configured === false ? { state: 'missing', message: '' } : got
}

const ComposeUp = () => <span className="usr-cmd">docker compose up -d</span>

/**
 * A switch for something that needs its own container on the server: a badge says when that isn't
 * there or doesn't work, and the switch then doesn't look like it is working. `always`: the account
 * has it without a switch, so there is only the badge.
 */
function ServiceRow({ title, about, setup, service, on, always, busy, onToggle }: { title: string; /** What it does, while it works */ about: string; /** How to set it up on the server */ setup: ReactNode; service: { state: Service; message: string }; on: boolean; always?: boolean; busy: boolean; onToggle: (on: boolean) => void }) {
  const { state, message } = service
  // The server words it for anyone who uses it; here the reader is the admin.
  const [said, stopped] = message.split('Ask the admin to start it.')
  const wrong = stopped === undefined ? message : <>{said}Start it with <ComposeUp />.</>
  const later = always ? 'Admins have it once that is done.' : on ? 'It is switched on for this account and works once that is done.' : 'It can be switched on now and works once that is done.'
  const hint = state === 'missing' ? <>{setup} {later}</> : state === 'failing' ? <>Agents can&apos;t use it now. {wrong}</> : state === 'unknown' ? <>Couldn&apos;t check whether it works. {wrong}</> : about
  const [badge, look] = state !== 'ok' ? SERVICE_BADGE[state] : always ? ['Always on', ''] : ['', '']
  return (
    <li className="set-row">
      <span className="set-row-text">
        <strong className="set-row-wrap">
          {title}{' '}
          {badge && <span className={`set-badge ${look}`}>{badge}</span>}
        </strong>
        <span className="muted set-row-wrap">{hint}</span>
      </span>
      {!always && (
        <span className={busy ? 'is-busy' : undefined}>
          <Toggle on={on} idle={state !== 'ok'} onChange={(next) => !busy && onToggle(next)} label={state === 'ok' ? title : `${title} (${badge})`} />
        </span>
      )}
    </li>
  )
}

/**
 * Looking at artifacts for one account (README "Looking at artifacts"): admins have it, anyone else
 * once an admin switches it on here. The server checks it on every view; this only asks.
 */
function ViewerRow({ u, browser, busy, onToggle }: { u: AdminUser; browser?: boolean; busy: boolean; onToggle: (on: boolean) => void }) {
  return (
    <ServiceRow
      title="Agents can look at artifacts"
      about={`Agents can look at this account's own artifacts in a sandboxed browser with no network, to check what they made.${u.admin ? ' Admins always have it.' : ''}`}
      setup={<>This server has no browser for it yet. In .env next to compose.yml, add browser to COMPOSE_PROFILES and set BROWSER_SOCKET=<wbr />/run/browser/browser.sock, then run <ComposeUp />.</>}
      service={useService(browser, browserHealth)}
      on={u.admin || u.viewer}
      always={u.admin}
      busy={busy}
      onToggle={onToggle}
    />
  )
}

/**
 * The Python runner for one account (README "Python runner"): off for everyone until an admin
 * switches it on here, admins included. The server checks it on every run; this only asks.
 */
function PythonRow({ u, runner, busy, onToggle }: { u: AdminUser; runner?: boolean; busy: boolean; onToggle: (on: boolean) => void }) {
  return (
    <ServiceRow
      title="Python runner"
      about="Agents can write and run Python scripts in a sandbox with no network, to make PDFs, documents, spreadsheets and charts."
      setup={<>This server has no runner yet. In .env next to compose.yml, add runner to COMPOSE_PROFILES and set RUNNER_SOCKET=<wbr />/run/runner/runner.sock, then run <ComposeUp />.</>}
      service={useService(runner, runnerHealth)}
      on={u.python}
      busy={busy}
      onToggle={onToggle}
    />
  )
}
