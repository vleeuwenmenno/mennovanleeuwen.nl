import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { adminStats, adminUsers, banUser, deleteUser, getSttAdmin, setAdminSettings, setSttAdmin, signOutUser, testSttAdmin, unbanUser, type AdminStats, type AdminUser, type SttAdmin } from '../data/admin'
import { fileSize } from '../data/agents'
import { timeAgo } from '../data/recents'
import { useAccount } from '../os/account'
import { ask } from '../os/Dialogs'

// Settings → Users, only for admins (ADMIN_GITHUB_IDS on the server, which checks every request
// itself): sign-up open or closed and the cap, the room each account gets, then every account,
// searchable, with what it links and how much it stores. Never what it stores.

const ago = (t: number | null) => (t ? timeAgo(new Date(t).toISOString()) : 'never')

function Toggle({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return <button role="switch" aria-checked={on} aria-label={label} className={`set-toggle ${on ? 'is-on' : ''}`} onClick={() => onChange(!on)} />
}

function Avatar({ u }: { u: AdminUser }) {
  return u.avatar ? <img className="usr-avatar" src={u.avatar} alt="" /> : <span className="usr-avatar is-blank">{u.login[0].toUpperCase()}</span>
}

export function UsersSettings() {
  const account = useAccount()
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [cap, setCap] = useState('')
  const [room, setRoom] = useState('')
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
      setRoom(String(s.storageMb))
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
      setRoom(String(s.storageMb))
    }, (e: Error) => setError(e.message))

  const changed = (u: AdminUser | null, id: number) => {
    setUsers((list) => (u ? list?.map((x) => (x.id === id ? u : x)) : list?.filter((x) => x.id !== id)) ?? null)
    setOpen(u)
    refreshStats()
  }

  if (open) return <UserDetail u={open} room={stats?.storageMb} onBack={() => setOpen(null)} onChange={(u) => changed(u, open.id)} />

  const submitCap = (e: FormEvent) => {
    e.preventDefault()
    void save({ maxUsers: Number(cap) })
  }

  const submitRoom = (e: FormEvent) => {
    e.preventDefault()
    void save({ storageMb: Number(room) })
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

      <section className="set-section">
        <h4>Storage</h4>
        <ul className="set-list">
          <li className="set-row">
            <span className="set-row-text">
              <strong>Room per account</strong>
              <span className="muted">
                {stats
                  ? `${fileSize(stats.storageMb * 1024 * 1024)} of synced settings, Agents threads with their attachments, generated images and memories. Over it, an account can only read and delete.`
                  : '…'}
              </span>
            </span>
            <form className="set-form set-form-row usr-cap" onSubmit={submitRoom}>
              <input type="number" min={1} max={1000000} value={room} onChange={(e) => setRoom(e.target.value)} aria-label="Megabytes per account" />
              <button className="btn btn-small" disabled={!stats || room === String(stats.storageMb)}>
                Set
              </button>
            </form>
          </li>
        </ul>
      </section>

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

function UserDetail({ u, room, onBack, onChange }: { u: AdminUser; room?: number; onBack: () => void; onChange: (u: AdminUser | null) => void }) {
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
              {room ? ` of ${fileSize(room * 1024 * 1024)}` : ''} · {u.threads} Agents {u.threads === 1 ? 'thread' : 'threads'}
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
