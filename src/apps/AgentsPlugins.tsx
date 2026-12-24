import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { settingsWhere } from './agentsTarget'
import { ask } from '../os/Dialogs'
import { SecretInput } from '../os/SecretInput'
import { Select } from '../os/Select'
import { useAccount } from '../os/account'
import { revokePluginGrants, addPlugin, changePlugin, connectPlugin, listPlugins, pluginCalls, pluginSignInUrl, removePlugin, signOutPlugin, type Plugin, type PluginCall, type PluginStatus } from '../data/agentPlugins'
import { BankTrustRow } from './AgentsPluginTrust'
import './AgentsPlugins.css'

// Settings → Agents → Plugins: the MCP servers this account added (server/agentPlugins.ts). Each
// server's tools reach the agent as <server>__<tool> while the thread's Plugins tool group is on.
// Signing in to a server opens its sign-in page in a new tab; this list reads itself again when
// the window has focus back, and the tab that comes back says how it went.

const STATUS: Record<PluginStatus, { label: string; tone: 'ok' | 'warn' | 'bad' | 'off' }> = {
  connected: { label: 'Connected', tone: 'ok' },
  new: { label: 'Not connected', tone: 'off' },
  needs_auth: { label: 'Needs sign-in', tone: 'warn' },
  needs_reauth: { label: 'Needs re-auth', tone: 'warn' },
  needs_credentials: { label: 'Needs credentials', tone: 'warn' },
  error: { label: 'Error', tone: 'bad' },
  disabled: { label: 'Off', tone: 'off' },
}
/** What ?mcp= says after a sign-in (server/agentPlugins.ts finishPluginOAuth). */
const RESULTS: Record<string, string> = {
  connected: 'Signed in: the server is connected.',
  denied: 'The server’s sign-in was cancelled or access was not granted.',
  error: 'The sign-in did not complete. Try Connect again.',
  signin: 'Sign in to MvL OS first, then connect again.',
  noauth: 'That server has no sign-in: add a header with an API key or token instead.',
}

type Form = { kind: 'http' | 'stdio'; url: string; name: string; headerName: string; headerValue: string; command: string; args: string; env: string; cwd: string }
const EMPTY: Form = { kind: 'http', url: '', name: '', headerName: 'Authorization', headerValue: '', command: '', args: '', env: '', cwd: '' }

const Toggle = ({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) => (
  <button role="switch" aria-checked={on} aria-label={label} className={`set-toggle ${on ? 'is-on' : ''}`} disabled={disabled} onClick={() => onChange(!on)} />
)

const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(t).toLocaleDateString()
}

/** "KEY=value" lines as an object (empty lines skipped). */
function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t) continue
    const eq = t.indexOf('=')
    if (eq <= 0) throw new Error(`“${t.slice(0, 40)}” is not KEY=value`)
    env[t.slice(0, eq).trim()] = t.slice(eq + 1)
  }
  return env
}

export function PluginsSettings() {
  const account = useAccount()
  const [plugins, setPlugins] = useState<Plugin[] | null>(null)
  const [stdio, setStdio] = useState(false)
  const [max, setMax] = useState(50)
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [open, setOpen] = useState<string | null>(null)

  const load = useCallback(
    () =>
      listPlugins().then(
        (r) => {
          setPlugins(r.plugins)
          setStdio(r.stdio)
          setMax(r.max ?? Infinity)
        },
        (e: Error) => setError(e.message),
      ),
    [],
  )
  useEffect(() => {
    void load()
    // Back from a sign-in in another tab: read again.
    const again = () => document.visibilityState === 'visible' && void load()
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)
    return () => {
      window.removeEventListener('focus', again)
      document.removeEventListener('visibilitychange', again)
    }
  }, [load])
  // This tab is the one a sign-in came back to: say how it went, and take it off the address.
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const result = params.get('mcp')
    if (!result) return
    const id = params.get('plugin')
    if (result === 'connected') setNotice(RESULTS.connected)
    else setError(RESULTS[result] ?? RESULTS.error)
    if (id) setOpen(id)
    params.delete('mcp')
    params.delete('plugin')
    history.replaceState(history.state, '', `${location.pathname}${params.size ? `?${params}` : ''}`)
  }, [])

  const replace = (p: Plugin) => setPlugins((list) => (list ?? []).map((x) => (x.id === p.id ? p : x)))
  const run = async (key: string, work: () => Promise<void>) => {
    setBusy(key)
    setError('')
    setNotice('')
    try {
      await work()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!form) return
    void run('add', async () => {
      const p =
        form.kind === 'stdio'
          ? await addPlugin({ kind: 'stdio', name: form.name.trim() || undefined, command: form.command.trim(), args: form.args.split('\n').map((a) => a.trim()).filter(Boolean), env: parseEnv(form.env), cwd: form.cwd.trim() || undefined })
          : await addPlugin({ url: form.url.trim(), name: form.name.trim() || undefined, ...(form.headerValue.trim() ? { header: { name: form.headerName.trim() || 'Authorization', value: form.headerValue.trim() } } : {}) })
      setPlugins((list) => [...(list ?? []), p])
      setForm(null)
      setOpen(p.id)
      setNotice(p.status === 'connected' ? `${p.name} connected · ${p.tools.length} ${p.tools.length === 1 ? 'tool' : 'tools'}` : `${p.name} added: ${STATUS[p.status].label.toLowerCase()}`)
    })
  }

  const connect = (p: Plugin) => {
    if (p.status === 'needs_auth' || p.status === 'needs_reauth') {
      // The server's own sign-in page, in a new tab (this one keeps its place); a blocked pop-up goes here instead.
      const tab = window.open(pluginSignInUrl(p.id), '_blank')
      if (!tab) location.assign(pluginSignInUrl(p.id))
      else setNotice(`Sign in to ${p.name} in the new tab; this list updates when you come back.`)
      return
    }
    void run(`connect:${p.id}`, async () => {
      const next = await connectPlugin(p.id)
      replace(next)
      if (next.status === 'connected') setNotice(`${next.name} connected · ${next.tools.length} ${next.tools.length === 1 ? 'tool' : 'tools'}`)
    })
  }

  const learnFrom = (p: Plugin, tool: string | null) =>
    void run(`learn:${p.id}`, async () => {
      replace(await changePlugin(p.id, { learnTool: tool }))
      if (tool) setNotice(`${p.name}: names learned for dictation (${settingsWhere('Dictation')})`)
    })

  const trust = (p: Plugin, work: () => Promise<Plugin | null>) =>
    void run(`trust:${p.id}`, async () => {
      const next = await work()
      if (next) replace(next)
    })

  const toggle = (p: Plugin, on: boolean) => void run(`toggle:${p.id}`, async () => replace(await changePlugin(p.id, { enabled: on })))

  const remove = async (p: Plugin) => {
    const ok = await ask({ title: `Remove ${p.name}?`, body: 'Its tools disappear from your agents, and its sign-in and call log are deleted. Threads keep their history.', confirm: 'Remove', danger: true })
    if (!ok) return
    void run(`del:${p.id}`, async () => {
      await removePlugin(p.id)
      setPlugins((list) => (list ?? []).filter((x) => x.id !== p.id))
      setNotice(`${p.name} removed`)
    })
  }

  const forget = async (p: Plugin) => {
    const ok = await ask({ title: `Forget the sign-in to ${p.name}?`, body: 'Its tokens are deleted here. Connect signs in again.', confirm: 'Forget', danger: true })
    if (ok) void run(`signout:${p.id}`, async () => replace(await signOutPlugin(p.id)))
  }

  const saveHeader = (p: Plugin, name: string, value: string, clear: boolean) =>
    run(`header:${p.id}`, async () => {
      const next = await changePlugin(p.id, clear ? { clearHeader: true } : { header: { name: name.trim() || 'Authorization', value: value.trim() } })
      replace(next)
      setNotice(next.status === 'connected' ? `${next.name} connected` : `${next.name}: ${STATUS[next.status].label.toLowerCase()}`)
    })

  if (account.status !== 'user') return <p className="muted">Sign in to add plugins.</p>

  return (
    <>
      <h4 className="set-subhead">MCP servers</h4>
      {!plugins ? (
        error ? <p className="t-red copyable" role="alert">{error}</p> : <p className="muted">Loading…</p>
      ) : (
        <>
          <ul className="set-list plg-list">
            {plugins.map((p) => (
              <PluginRow key={p.id} plugin={p} open={open === p.id} onOpen={(o) => setOpen(o ? p.id : null)} busy={busy} connect={() => connect(p)} toggle={(on) => toggle(p, on)} remove={() => void remove(p)} forget={() => void forget(p)} saveHeader={(n, v, c) => void saveHeader(p, n, v, c)} learnFrom={(tool) => learnFrom(p, tool)} bank={!!account.integrations.bank} trust={(work) => trust(p, work)} revoke={(tool) => void revokePluginGrants({ pluginId: p.id, tool }).then(() => load(), (e: Error) => setError(e.message))} />
            ))}
            {!plugins.length && !form && (
              <li className="set-row">
                <span className="set-row-text plg-wrap">
                  <strong>No servers added</strong>
                  <span className="muted">Add any MCP server by its address: its tools become available to your agents.</span>
                </span>
              </li>
            )}
          </ul>
          {!form && plugins.length < max && (
            <div className="set-actions">
              <button type="button" className="btn btn-small btn-primary" disabled={!!busy} onClick={() => (setForm(EMPTY), setError(''), setNotice(''))}>
                Add server
              </button>
            </div>
          )}
          {form && (
            <form className="set-form plg-form" onSubmit={submit}>
              {stdio && (
                <label>
                  <span>Kind</span>
                  <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as Form['kind'] })} disabled={!!busy}>
                    <option value="http">Web address (HTTP)</option>
                    <option value="stdio">Local process (stdio)</option>
                  </select>
                </label>
              )}
              {form.kind === 'http' ? (
                <>
                  <label>
                    <span>Address</span>
                    <input type="url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://example.com/mcp" spellCheck={false} autoComplete="off" required disabled={!!busy} />
                  </label>
                  <label>
                    <span>Name (optional)</span>
                    <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="From the address" maxLength={32} spellCheck={false} autoComplete="off" disabled={!!busy} />
                  </label>
                  <label>
                    <span>Header (optional)</span>
                    <input value={form.headerName} onChange={(e) => setForm({ ...form, headerName: e.target.value })} placeholder="Authorization" maxLength={64} spellCheck={false} autoComplete="off" disabled={!!busy} />
                  </label>
                  <label>
                    <span>Header value</span>
                    <SecretInput value={form.headerValue} onChange={(e) => setForm({ ...form, headerValue: e.target.value })} placeholder="Bearer … or an API key; leave blank for none" disabled={!!busy} />
                  </label>
                </>
              ) : (
                <>
                  <label>
                    <span>Command</span>
                    <input value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} placeholder="/usr/bin/npx" spellCheck={false} autoComplete="off" required disabled={!!busy} />
                  </label>
                  <label>
                    <span>Arguments</span>
                    <textarea value={form.args} onChange={(e) => setForm({ ...form, args: e.target.value })} placeholder="One per line" rows={3} spellCheck={false} disabled={!!busy} />
                  </label>
                  <label>
                    <span>Environment</span>
                    <textarea className="secret-mask" value={form.env} onChange={(e) => setForm({ ...form, env: e.target.value })} placeholder="KEY=value, one per line (stored encrypted)" rows={3} spellCheck={false} autoComplete="off" disabled={!!busy} />
                  </label>
                  <label>
                    <span>Folder (optional)</span>
                    <input value={form.cwd} onChange={(e) => setForm({ ...form, cwd: e.target.value })} placeholder="/srv/mcp" spellCheck={false} autoComplete="off" disabled={!!busy} />
                  </label>
                  <label>
                    <span>Name (optional)</span>
                    <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="From the command" maxLength={32} spellCheck={false} autoComplete="off" disabled={!!busy} />
                  </label>
                </>
              )}
              <div className="set-actions">
                <button type="submit" className="btn btn-small btn-primary" disabled={!!busy || (form.kind === 'http' ? !form.url.trim() : !form.command.trim())}>
                  {busy === 'add' ? 'Connecting…' : 'Add server'}
                </button>
                <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => setForm(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {notice && <p className="muted set-help" role="status">{notice}</p>}
          {error && <p className="t-red copyable" role="alert">{error}</p>}
          <p className="muted set-help">
            Tools come to a thread while its Plugins tool group is on. Tools the server marks read-only run without asking; every other call asks you first, in every permission mode (Bypass too), unless you allowed that tool. Headers and sign-in tokens are stored encrypted on the server and never sent back to the browser, nor to any other site.
            {account.user?.admin ? ' As an admin, you can add private and LAN addresses.' : ' Only public https addresses can be added.'}
          </p>
        </>
      )}
    </>
  )
}

function PluginRow({ plugin: p, open, onOpen, busy, connect, toggle, remove, forget, saveHeader, learnFrom, bank, trust, revoke }: { /** A bank is connected */ bank: boolean; trust: (work: () => Promise<Plugin | null>) => void; revoke: (tool: string) => void; plugin: Plugin; open: boolean; onOpen: (open: boolean) => void; busy: string | null; connect: () => void; toggle: (on: boolean) => void; remove: () => void; forget: () => void; saveHeader: (name: string, value: string, clear: boolean) => void; learnFrom: (tool: string | null) => void }) {
  const status = STATUS[p.status]
  const [calls, setCalls] = useState<PluginCall[] | null>(null)
  const [header, setHeader] = useState<{ name: string; value: string } | null>(null)
  useEffect(() => {
    if (!open) return
    let alive = true
    pluginCalls(p.id).then((c) => alive && setCalls(c), () => alive && setCalls([]))
    return () => {
      alive = false
    }
  }, [open, p.id, p.updatedAt])
  const where = p.url ?? (p.stdio ? [p.stdio.command, ...p.stdio.args].join(' ') : '')
  const signIn = p.status === 'needs_auth' || p.status === 'needs_reauth'
  const writes = p.tools.filter((t) => !t.readOnly).length
  const learnable = p.tools.filter((t) => t.learnable)
  return (
    <li className="plg-item">
      <div className="set-row">
        <span className="set-row-text">
          <strong>
            {p.name} <span className={`set-badge plg-status is-${status.tone}`}>{status.label}</span>
          </strong>
          <span className="muted" title={where}>
            {where}
          </span>
        </span>
        <Toggle on={p.enabled} onChange={toggle} label={`${p.name} on`} disabled={!!busy} />
      </div>
      <details className="plg-more" open={open} onToggle={(e) => onOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="muted">
          {p.tools.length ? `${p.tools.length} ${p.tools.length === 1 ? 'tool' : 'tools'}${writes ? ` · ${writes} can change things` : ''}` : 'Details'}
          {p.transport ? ` · ${p.transport === 'streamable' ? 'Streamable HTTP' : p.transport === 'sse' ? 'HTTP+SSE' : 'stdio'}` : ''}
        </summary>
        <div className="plg-body">
          {p.lastError && <p className="t-red copyable plg-error">{p.lastError}</p>}
          <dl className="plg-facts">
            {p.server?.name && (
              <div>
                <dt>Server</dt>
                <dd>
                  {p.server.name}
                  {p.server.version ? ` ${p.server.version}` : ''}
                </dd>
              </div>
            )}
            <div>
              <dt>Sign-in</dt>
              <dd>{p.auth === 'oauth' ? 'OAuth' : p.headerSet ? `Header (${p.headerName}) set` : p.stdio ? 'None (local process)' : p.auth === 'none' ? 'None needed' : '—'}</dd>
            </div>
            {p.scopes.length > 0 && (
              <div>
                <dt>Scopes</dt>
                <dd className="plg-scopes">{p.scopes.join(' ')}</dd>
              </div>
            )}
            {p.stdio && p.stdio.envKeys.length > 0 && (
              <div>
                <dt>Environment</dt>
                <dd>{p.stdio.envKeys.join(', ')}</dd>
              </div>
            )}
          </dl>
          <div className="set-actions">
            <button type="button" className="btn btn-small btn-primary" disabled={!!busy || !p.enabled} onClick={connect}>
              {busy === `connect:${p.id}` ? 'Connecting…' : signIn ? 'Sign in' : p.status === 'connected' ? 'Reconnect' : 'Connect'}
            </button>
            {!p.stdio && (
              <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => setHeader(header ? null : { name: p.headerName ?? 'Authorization', value: '' })}>
                {p.headerSet ? 'Change header' : 'Add header'}
              </button>
            )}
            {p.auth === 'oauth' && (
              <button type="button" className="btn btn-small" disabled={!!busy} onClick={forget}>
                Forget sign-in
              </button>
            )}
            <button type="button" className="btn btn-small" disabled={!!busy} onClick={remove}>
              Remove
            </button>
          </div>
          {header && (
            <form
              className="set-form plg-form"
              onSubmit={(e) => {
                e.preventDefault()
                saveHeader(header.name, header.value, false)
                setHeader(null)
              }}
            >
              <label>
                <span>Header</span>
                <input value={header.name} onChange={(e) => setHeader({ ...header, name: e.target.value })} placeholder="Authorization" maxLength={64} spellCheck={false} autoComplete="off" />
              </label>
              <label>
                <span>Value</span>
                <SecretInput value={header.value} onChange={(e) => setHeader({ ...header, value: e.target.value })} placeholder={p.headerSet ? 'Header set; type a new value to replace it' : 'Bearer … or an API key'} />
              </label>
              <div className="set-actions">
                <button type="submit" className="btn btn-small btn-primary" disabled={!header.value.trim()}>
                  Save header
                </button>
                {p.headerSet && (
                  <button type="button" className="btn btn-small" onClick={() => (saveHeader('', '', true), setHeader(null))}>
                    Remove header
                  </button>
                )}
                <button type="button" className="btn btn-small" onClick={() => setHeader(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {(bank || p.bankTrust) && <BankTrustRow plugin={p} busy={!!busy} run={trust} />}
          {(learnable.length > 0 || p.learnTool) && (
            <div className="set-row plg-learn">
              <span className="set-row-text">
                <strong>Learn names for dictation</strong>
                <span className="muted">
                  Names in this tool’s answers (projects, people, products) join your dictation vocabulary, checked at most once a day. Its own name is added when it connects. Removing the plugin removes them.
                  {p.learnedAt ? ` Last checked ${ago(p.learnedAt)}.` : ''}
                </span>
              </span>
              <Select
                className="set-select"
                value={p.learnTool ?? ''}
                onChange={(v) => learnFrom(v || null)}
                disabled={!!busy || p.status !== 'connected'}
                aria-label={`Learn names for dictation from a tool of ${p.name}`}
                options={[{ value: '', label: 'Off' }, ...learnable.map((t) => ({ value: t.name, label: t.title || t.name }))]}
              />
            </div>
          )}
          {p.tools.length > 0 && (
            <ul className="plg-tools">
              {p.tools.map((t) => (
                <li key={t.name}>
                  <div className="plg-tool-head">
                    <code>{t.name}</code>
                    <span className="plg-tool-marks">
                      <span className={`set-badge plg-kind ${t.readOnly ? 'is-ok' : t.destructive ? 'is-bad' : 'is-warn'}`}>{t.readOnly ? 'Read-only' : `${t.destructive ? 'Destructive' : 'Write'} · ${t.allowed && !t.allowed.changed ? 'always allowed' : 'asks'}`}</span>
                      {t.allowed && (
                        <>
                          {t.allowed.changed && <span className="set-badge">Changed since you allowed it</span>}
                          <button type="button" className="btn btn-small" onClick={() => revoke(t.name)} aria-label={`Revoke always allowing ${t.name}`}>
                            Revoke
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  {(t.title || t.description) && <p className="muted plg-tool-desc">{t.title && t.description ? `${t.title}: ${t.description}` : t.title || t.description}</p>}
                </li>
              ))}
            </ul>
          )}
          <h5 className="plg-calls-title">Recent calls</h5>
          {!calls ? (
            <p className="muted">Loading…</p>
          ) : !calls.length ? (
            <p className="muted">None yet.</p>
          ) : (
            <ul className="plg-calls">
              {calls.map((c) => (
                <li key={c.id}>
                  <span className={`plg-call-status is-${c.status === 'ok' ? 'ok' : c.status === 'error' || c.status === 'needs_reauth' ? 'bad' : 'warn'}`}>{c.status.replace('_', ' ')}</span>
                  <code>{c.tool}</code>
                  <span className="muted">
                    {ago(c.createdAt)}
                    {c.ms ? ` · ${c.ms < 1000 ? `${c.ms} ms` : `${(c.ms / 1000).toFixed(1)} s`}` : ''}
                  </span>
                  {c.error && <span className="muted plg-call-error">{c.error}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
    </li>
  )
}
