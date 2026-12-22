import { useEffect, useState, type MouseEvent } from 'react'
import { MAIL_READS_EVENT, mailReadsLeft, revokeMailReads, setMailReads, type CallSummary, type Thread, type answerApproval } from '../data/agents'
import { PLUGIN_GRANTS_EVENT, revokeThreadPluginGrant } from '../data/agentPlugins'
import { openMenuAt, type MenuItem } from '../os/ContextMenu'
import { ask } from '../os/Dialogs'
import { useIsMobile } from '../os/useIsMobile'
import { useWM } from '../os/wm'
import { openAgentsSettings, settingsWhere } from './agentsTarget'
import { MenuSheet, type SheetItem } from './AgentsSheet'
import { Icon } from './agentsSidebar/bits'

// What may run without asking, in the thread: the buttons on a plugin call's card that allow its
// tool, and the toolbar's one chip for everything allowed right now (mail reads, plugin tools),
// which opens what each covers, with Stop allowing. The server decides all of it (server/agents.ts,
// server/agentPlugins.ts); this only shows and asks.

type Decide = (allow: boolean, extra?: Parameters<typeof answerApproval>[3]) => void
type CardTool = NonNullable<CallSummary['plugin']>

const MINUTES = [5, 15, 60]

/** "Allow for…": this tool, in this thread, for a while. */
export function AllowPluginFor({ tool, decide }: { tool: CardTool; decide: Decide }) {
  return (
    <button
      type="button"
      className="btn btn-small"
      aria-haspopup="menu"
      title={`Run ${tool.tool} without asking in this thread for a while`}
      onClick={(e) => openMenuAt(e.currentTarget, MINUTES.map((minutes) => ({ label: `${minutes} minutes`, onSelect: () => decide(true, { always: 'plugin', minutes }) })))}
    >
      Allow for…
    </button>
  )
}

/** "Always allow…": a second question first, since it holds in every thread until revoked. */
export function AllowPluginAlways({ tool, decide }: { tool: CardTool; decide: Decide }) {
  const confirm = async () => {
    const ok = await ask({
      title: `Always allow ${tool.tool}?`,
      body: (
        <>
          <p>
            <strong>{tool.tool}</strong> from <strong>{tool.server}</strong> will run without asking, in every thread, with whatever arguments the agent picks.
          </p>
          {tool.destructive && <p className="t-red">The server says this tool can delete or overwrite things. You will not be asked before it does.</p>}
          <p className="muted">You can revoke it in {settingsWhere('Permissions')}.</p>
        </>
      ),
      confirm: 'Always allow',
      // Cancel has the focus, so a second Enter never allows it by accident.
      danger: true,
    })
    if (!ok) return
    decide(true, { always: 'plugin_always', confirmed: true })
  }
  return (
    <button type="button" className="btn btn-small btn-ghost agt-ask-quiet" title={`Run ${tool.tool} without asking from now on, in every thread`} onClick={() => void confirm()}>
      Always allow…
    </button>
  )
}

const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

type Allowed = { key: string; /** The chip's words when it is the only one */ text: string; until: number | null; stop: string; hint: string; run: () => void }

/**
 * Everything allowed without asking in this thread right now, as one chip: mail reads (for a while
 * or always) and plugin tools allowed for a while. Tools allowed always don't raise it by
 * themselves (they are listed in the Permissions settings). On a phone it is an icon and the time
 * left until the first one ends.
 */
export function PermissionsChip({ thread, onChange, onError }: { thread: Thread; onChange: (t: Thread) => void; onError: (e: string) => void }) {
  const wm = useWM()
  const phone = useIsMobile()
  const [open, setOpen] = useState(false)
  // Ticks to count the minutes down; the time itself is read as it draws.
  const [, tick] = useState(0)
  const now = Date.now()
  const plugins = (thread.pluginGrants ?? []).filter((g) => g.until > now)
  const mailUntil = !thread.mailReadsAlways && mailReadsLeft(thread) ? thread.mailReadsUntil! : null
  const ends = [mailUntil, ...plugins.map((g) => g.until)].filter((t): t is number => !!t)
  const next = ends.length ? Math.min(...ends) : 0
  useEffect(() => {
    if (!next) return
    const timer = window.setInterval(() => tick((n) => n + 1), 10_000)
    // And once more right when the first one runs out, so it goes on time.
    const end = window.setTimeout(() => tick((n) => n + 1), Math.max(0, next - Date.now()) + 50)
    return () => (window.clearInterval(timer), window.clearTimeout(end))
  }, [next])
  const fail = (e: Error) => onError(e.message)
  const minutes = (until: number) => Math.ceil((until - now) / 60_000)
  const all: Allowed[] = []
  if (thread.mailReadsAlways)
    all.push({ key: 'mail', text: 'Mail reads always allowed', until: null, stop: 'Stop allowing mail reads', hint: 'Always, in every thread. Sends and changes still ask.', run: () => void setMailReads('ask').catch(fail) })
  else if (mailUntil)
    all.push({ key: 'mail', text: `Mail reads allowed · ${minutes(mailUntil)} min`, until: mailUntil, stop: 'Stop allowing mail reads', hint: `In this thread until ${clock(mailUntil)}. Sends and changes still ask.`, run: () => void revokeMailReads(thread.id).then(onChange, fail) })
  for (const g of plugins)
    all.push({ key: `${g.pluginId}/${g.tool}`, text: `${g.tool} allowed · ${minutes(g.until)} min`, until: g.until, stop: `Stop allowing ${g.tool}`, hint: `${g.server} runs it without asking in this thread until ${clock(g.until)}.`, run: () => void revokeThreadPluginGrant(thread.id, g.pluginId, g.tool).then(onChange, fail) })
  if (!all.length) return null
  const short = next ? `${minutes(next)} min` : 'Always'
  const long = all.length === 1 ? all[0].text : `${all.length} permissions · ${short}`
  const said = `Allowed without asking: ${all.map((a) => (a.until ? `${a.text.replace(/ · .*$/, '')}, ${minutes(a.until)} minutes left` : a.text)).join('; ')}. Open to stop allowing.`
  const settings = () => openAgentsSettings(wm.open, 'permissions')
  const items = (): MenuItem[] => [...all.map((a) => ({ label: a.stop, hint: a.hint, onSelect: a.run })), { separator: true }, { label: 'Permissions settings', onSelect: settings }]
  const press = (e: MouseEvent<HTMLButtonElement>) => (phone ? setOpen(true) : openMenuAt(e.currentTarget, items()))
  return (
    <>
      <button type="button" className="agt-chip agt-perm" aria-haspopup="menu" aria-label={said} title={said} onClick={press}>
        <Icon name="shield" size={13} />
        <span className="agt-perm-long">{long}</span>
        <span className="agt-perm-short">{short}</span>
      </button>
      {open && <MenuSheet title="Allowed without asking" items={items() as SheetItem[]} onClose={() => setOpen(false)} />}
    </>
  )
}

/** Keeps an open thread's chip right when permissions change elsewhere on this page (the settings). */
export function usePermissionEvents(setThread: (change: (t: Thread | null) => Thread | null) => void) {
  useEffect(() => {
    const mail = (e: Event) => setThread((t) => (t ? { ...t, mailReadsAlways: (e as CustomEvent<string>).detail === 'always' } : t))
    const plugins = (e: Event) => {
      const grants = (e as CustomEvent<{ timed: { threadId: string; pluginId: string; server: string; tool: string; until: number }[] } | undefined>).detail
      if (grants) setThread((t) => (t ? { ...t, pluginGrants: grants.timed.filter((g) => g.threadId === t.id) } : t))
    }
    window.addEventListener(MAIL_READS_EVENT, mail)
    window.addEventListener(PLUGIN_GRANTS_EVENT, plugins)
    return () => (window.removeEventListener(MAIL_READS_EVENT, mail), window.removeEventListener(PLUGIN_GRANTS_EVENT, plugins))
  }, [setThread])
}
