import { useState } from 'react'
import { bankTrustOffer, endBankTrust, trustWithBank, type Plugin, type TrustTool } from '../data/agentPlugins'
import { ask } from '../os/Dialogs'
import { useWM } from '../os/wm'
import { openAgentsSettings, settingsWhere } from './agentsTarget'

// "Trust with bank data", for one plugin (server/agentPlugins.ts): in a thread that has read bank data
// the tools picked here run without a card. Its row on the plugin in Settings → Agents → Plugins, the
// question that goes with it, and the pointer to it on a card. The server decides, and keeps what was
// picked with what each tool was at that moment.

const some = (n: number) => `${n} ${n === 1 ? 'tool' : 'tools'}`

/** The tools, each with why it is offered as it is and a switch; `picked` holds the answer. */
function Pick({ name, tools, picked }: { name: string; tools: TrustTool[]; picked: Map<string, boolean> }) {
  const [, draw] = useState(0)
  const runs = tools.filter((t) => picked.get(t.name)).length
  return (
    <div className="plg-trust">
      <ul className="plg-trust-facts">
        <li>In threads that have read your bank data, the tools switched on below run without asking you, with whatever the agent fills in. You see what they did afterwards.</li>
        <li>What the agent fills in goes to {name}’s server, and can hold bank data.</li>
        <li>The text in a bank entry is written by others. A misleading one could make the agent change something wrong before you see it.</li>
        <li>Deleting always asks you first. So does any tool that is new or changed later.</li>
      </ul>
      <p className="plg-trust-count">
        <strong>Runs without asking</strong> <span role="status">{runs} of {tools.length}</span>
      </p>
      <ul className="plg-trust-tools">
        {tools.map((t) => {
          const on = !!picked.get(t.name)
          return (
            <li key={t.name}>
              <label title={t.description || undefined}>
                <span className="plg-trust-text">
                  <code>{t.name}</code> {t.news && <span className="set-badge">{t.news === 'new' ? 'New' : 'Changed'}</span>}
                  <span className="muted">{t.why}</span>
                </span>
                <span className="plg-trust-says" aria-hidden>
                  {on ? 'Runs' : 'Asks'}
                </span>
                <button type="button" role="switch" aria-checked={on} aria-label={`${t.name} runs without asking`} className={`set-toggle ${on ? 'is-on' : ''}`} disabled={t.locked} onClick={() => (picked.set(t.name, !on), draw((n) => n + 1))} />
              </label>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** Goes through the tools and asks; the plugin as it then is, or null when the user backs out. */
async function chooseTrust(p: Plugin): Promise<Plugin | null> {
  const { tools } = await bankTrustOffer(p.id)
  // What runs first, then what asks, and what can only ask last; it stays put while switching.
  const rank = (t: TrustTool) => (t.news ? 0 : t.run ? 1 : t.locked ? 3 : 2)
  tools.sort((a, b) => rank(a) - rank(b))
  const picked = new Map(tools.map((t) => [t.name, t.run]))
  const ok = await ask({
    title: p.bankTrust ? `What ${p.name} may do with bank data` : `Trust ${p.name} with bank data?`,
    body: <Pick name={p.name} tools={tools} picked={picked} />,
    confirm: p.bankTrust ? 'Save' : 'Trust with bank data',
    // Cancel has the focus, so Enter never switches it on by accident.
    danger: true,
  })
  return ok ? trustWithBank(p.id, tools.map((t) => ({ name: t.name, fingerprint: t.fingerprint, run: !!picked.get(t.name) }))) : null
}

export function BankTrustRow({ plugin: p, busy, run }: { plugin: Plugin; busy: boolean; /** Does the work, showing its error, and takes the plugin as it then is */ run: (work: () => Promise<Plugin | null>) => void }) {
  const t = p.bankTrust
  const ready = p.status === 'connected'
  return (
    <div className="set-row plg-learn plg-trust-row">
      <span className="set-row-text">
        <strong>Trust with bank data</strong>
        <span className="muted">
          {t
            ? `In threads with bank data, ${some(t.run)} ${t.run === 1 ? 'runs' : 'run'} without asking and ${t.ask} ${t.ask === 1 ? 'asks' : 'ask'}. Other threads are as before.`
            : 'In a thread that has read your bank data, every call that sends something asks you. Switch this on to let the tools you pick run there without asking. Deleting still asks.'}
        </span>
        {t && t.review.length > 0 && <span className="t-yellow">{some(t.review.length)} new or changed since you chose: {t.review.length === 1 ? 'it asks' : 'they ask'} until you look.</span>}
        {t && (
          <span>
            <button type="button" className="btn btn-small" disabled={busy || !ready} onClick={() => run(() => chooseTrust(p))}>
              Choose tools…
            </button>
          </span>
        )}
      </span>
      <button type="button" role="switch" aria-checked={!!t} aria-label={`Trust ${p.name} with bank data`} className={`set-toggle ${t ? 'is-on' : ''}`} disabled={busy || (!t && !ready)} onClick={() => run(() => (t ? endBankTrust(p.id) : chooseTrust(p)))} />
    </div>
  )
}

/** On a card that asks because of the bank data in the thread: where that can be changed for this plugin. */
export function TrustHint({ server }: { server: string }) {
  const wm = useWM()
  return (
    <p className="muted agt-ask-why">
      To let {server} go ahead without asking, see{' '}
      <button type="button" className="link-btn" onClick={() => openAgentsSettings(wm.open, 'plugins')}>
        Trust with bank data
      </button>{' '}
      in {settingsWhere('Plugins')}.
    </p>
  )
}
