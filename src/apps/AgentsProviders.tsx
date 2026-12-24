import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { forgetAgentModels } from '../data/agents'
import { cancelChatGPTSignIn, finishChatGPTSignIn, getOpenAIImages, removeOpenAIKey, setOpenAIKey, signOutChatGPT, startChatGPTSignIn, testOpenAIKey, type OpenAIImagesView } from '../data/openaiImages'
import { loadAccount, removeClaudeKey, removeOllamaKey, setClaudeKey, setOllamaKey, testClaudeKey, testOllamaKey, useAccount } from '../os/account'
import { ask } from '../os/Dialogs'
import { SecretInput } from '../os/SecretInput'
import { AgentsCustomOpenAISettings } from './AgentsCustomOpenAISettings'
import type { ModelGroup } from '../data/agentModelNames'
import { ProviderIcon } from './ProviderIcon'
import { getOllamaPlan, getSpend } from '../data/agentSpend'
import type { OllamaPlan, PlanUsage, Spend } from '../data/agentStats'
import { lowCredit } from '../data/agentUsage'
import { noteSpend } from '../data/agentUsageLive'
import { OllamaUsage, PlanUsageBars, ProviderSpending } from './AgentsSpend'

// Settings → Agents → Providers: where the agents' models come from. Ollama Cloud, an OpenAI API
// key, Sign in with ChatGPT, a Claude API key and each custom OpenAI-compatible API are a card each, of one shape:
// the name, a badge (Connected, Not set, Error), one line on how, and the same buttons (Test, Edit,
// Remove, or Sign in and Sign out). Everything is set here, also on the Agents page where there is
// no Settings app; the keys stay where they always were (server/agents.ts, server/agentOpenAI.ts,
// server/agentClaude.ts).

export type ProviderState = 'connected' | 'unset' | 'error' | 'busy'
const BADGE: Record<ProviderState, string> = { connected: 'Connected', unset: 'Not set', error: 'Error', busy: 'Checking…' }

/** One provider: name and badge, a line under it, its buttons, and what opens under it (a form, steps). */
export function ProviderCard({ name, icon, state, detail, actions, children, low }: { name: string; icon: ModelGroup; state: ProviderState; detail: ReactNode; actions?: ReactNode; children?: ReactNode; /** Its credit is running out */ low?: boolean }) {
  return (
    <li className={`agt-prov is-${state} ${low ? 'is-low' : ''}`}>
      <div className="agt-prov-head">
        <span className="agt-prov-text">
          <strong>
            <ProviderIcon group={icon} size={15} /> {name} <span className={`agt-prov-badge is-${state}`}>{BADGE[state]}</span>
          </strong>
          <span className="muted">{detail}</span>
        </span>
        {actions && <span className="agt-prov-actions">{actions}</span>}
      </div>
      {children}
    </li>
  )
}

/** A Test result kept on the card until the next change: its badge says Error, and why. */
type Tested = { ok: boolean; error?: string } | null

/** What the paid providers cost this account; null until read (and where the server cannot say). */
type Spending = { spend: Spend | null; onSpend: (s: Spend) => void }

export function ProvidersSettings() {
  const [spend, setSpend] = useState<Spend | null>(null)
  useEffect(() => void getSpend().then(setSpend, () => {}), [])
  // The Agents page's account menu shows the same numbers.
  useEffect(() => void (spend && noteSpend(spend)), [spend])
  const spending = { spend, onSpend: setSpend }
  return (
    <>
      <ul className="agt-provs">
        <OllamaCard />
        <OpenAIKeyCard {...spending} />
        <ClaudeCard {...spending} />
      </ul>
      <AgentsCustomOpenAISettings heading cards />
      <p className="muted set-help">Keys are checked when saved, stored encrypted on this server and never sent back to the browser or the agent. Pictures from OpenAI are set in Images.</p>
    </>
  )
}

function OllamaCard() {
  const source = useAccount().integrations.ollama
  const [plan, setPlan] = useState<OllamaPlan | null>(null)
  // The usage belongs to the key: forgotten and read again when that changes.
  const [keys, setKeys] = useState(0)
  const onKey = () => setKeys((n) => n + 1)
  useEffect(() => {
    if (!source) return
    let current = true
    void getOllamaPlan().then((p) => current && setPlan(p), () => {})
    return () => {
      current = false
      setPlan(null)
    }
  }, [source, keys])
  return (
    <KeyCard
      name="Ollama Cloud"
      icon="ollama"
      keyName="Ollama API key"
      source={source}
      extra={<OllamaUsage plan={plan} />}
      env="OLLAMA_API_KEY"
      connected="Key set"
      unset="Models, web search and reading pages"
      page={{ url: 'https://ollama.com/settings/keys', label: 'ollama.com → Settings → Keys' }}
      set={(key) => setOllamaKey(key).then(onKey)}
      test={testOllamaKey}
      forget={() => removeOllamaKey().then(onKey)}
      warning={{ title: 'Remove the Ollama key?', body: 'Ollama Cloud models, web search and reading pages stop until a key is added again. So do thread titles and the safety check, unless you picked a model from another provider for them.' }}
      first
    />
  )
}

function ClaudeCard({ spend, onSpend }: Spending) {
  const source = useAccount().integrations.claude ?? null
  return (
    <KeyCard
      name="Claude (Anthropic) API key"
      icon="claude"
      keyName="Claude API key"
      source={source}
      extra={<ProviderSpending provider="anthropic" spend={spend} onSpend={onSpend} source={source} />}
      low={lowCredit(spend, 'anthropic')}
      env="ANTHROPIC_API_KEY"
      connected="Key set · billed to that Anthropic account"
      unset="Claude models, billed to your Anthropic account"
      page={{ url: 'https://platform.claude.com/settings/keys', label: 'platform.claude.com → Settings → API keys' }}
      set={setClaudeKey}
      test={testClaudeKey}
      forget={removeClaudeKey}
      warning={{ title: 'Remove the Claude key?', body: 'Claude models stop until a key is added again.' }}
    />
  )
}

/** A provider that is only an API key: its card, with the form to set one. `first`: Add key stands out while there is none. */
function KeyCard({ name, icon, keyName, source, env, connected, unset, page, set, test, forget, warning, first, extra, low }: { name: string; icon: ModelGroup; keyName: string; source: 'settings' | 'server' | null; env: string; connected: string; unset: string; page: { url: string; label: string }; set: (key: string) => Promise<void>; test: () => Promise<{ ok: boolean; error?: string }>; forget: () => Promise<void>; warning: { title: string; body: string }; first?: boolean; extra?: ReactNode; low?: boolean }) {
  const [editing, setEditing] = useState(false)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<'save' | 'test' | 'remove' | null>(null)
  const [tested, setTested] = useState<Tested>(null)
  const [error, setError] = useState('')
  const run = async (what: 'save' | 'test' | 'remove', job: () => Promise<void>) => {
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
  const save = (e: FormEvent) => {
    e.preventDefault()
    void run('save', async () => {
      await set(key.trim())
      setKey('')
      setEditing(false)
      setTested({ ok: true })
      forgetAgentModels()
    })
  }
  const remove = async () => {
    if (!(await ask({ ...warning, confirm: 'Remove', danger: true }))) return
    void run('remove', async () => {
      await forget()
      setTested(null)
      forgetAgentModels()
    })
  }
  const state: ProviderState = busy === 'test' ? 'busy' : tested && !tested.ok ? 'error' : source ? 'connected' : 'unset'
  const detail = tested && !tested.ok ? tested.error : source === 'server' ? `Key set on the server (${env})` : source ? connected : unset
  return (
    <ProviderCard
      name={name}
      icon={icon}
      state={state}
      detail={detail}
      low={low}
      actions={
        <>
          {source && (
            <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => void run('test', async () => setTested(await test()))}>
              Test
            </button>
          )}
          <button type="button" className={`btn btn-small ${first && !source ? 'btn-primary' : ''}`} disabled={!!busy} onClick={() => setEditing((on) => !on)} aria-expanded={editing}>
            {source ? 'Edit' : 'Add key'}
          </button>
          {source === 'settings' && (
            <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => void remove()}>
              Remove
            </button>
          )}
        </>
      }
    >
      {editing && (
        <form className="set-form agt-prov-form" onSubmit={save}>
          <label>
            <span>{keyName}</span>
            <SecretInput value={key} onChange={(e) => setKey(e.target.value)} placeholder={source === 'settings' ? 'Saved; paste a new one to replace it' : keyName} required disabled={!!busy} />
          </label>
          <p className="muted set-help">
            Make one at{' '}
            <a href={page.url} target="_blank" rel="noopener noreferrer">
              {page.label}
            </a>
            .{source === 'server' ? ' A key saved here is used instead of the server’s.' : ''}
          </p>
          <div className="set-actions">
            <button className="btn btn-small btn-primary" disabled={!!busy || !key.trim()}>
              {busy === 'save' ? 'Checking…' : 'Save key'}
            </button>
            <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => (setEditing(false), setKey(''))}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="t-red copyable agt-prov-error" role="alert">
          {error}
        </p>
      )}
      {extra}
    </ProviderCard>
  )
}

const RISK =
  'This uses an unofficial sign-in: the one the Codex command-line tool uses. OpenAI does not permit it for hosted apps like this one, and OpenAI could restrict or ban your ChatGPT account for it. An OpenAI API key is the safe option.'

/** The OpenAI API key and Sign in with ChatGPT, read together (one view from the server). */
function OpenAIKeyCard({ spend, onSpend }: Spending) {
  const [view, setView] = useState<OpenAIImagesView | null>(null)
  const [loadError, setLoadError] = useState('')
  useEffect(() => void getOpenAIImages().then(setView, (e: Error) => setLoadError(e.message)), [])
  if (!view)
    return (
      <ProviderCard name="OpenAI" icon="openai" state={loadError ? 'error' : 'busy'} detail={loadError || 'Loading…'}>
        {null}
      </ProviderCard>
    )
  return (
    <>
      <OpenAIKey view={view} onView={setView} spend={spend} onSpend={onSpend} />
      {/* The plan's usage belongs to the sign-in: read again when that changes. */}
      <ChatGPTSignIn view={view} onView={(v) => (setView(v), void getSpend().then(onSpend, () => {}))} usage={view.chatgpt ? (spend?.chatgpt ?? null) : null} />
    </>
  )
}

/** After a key or sign-in changes: the model list and the start screen follow. */
const refreshAfter = () => (forgetAgentModels(), void loadAccount())

function OpenAIKey({ view, onView, spend, onSpend }: { view: OpenAIImagesView; onView: (v: OpenAIImagesView) => void } & Spending) {
  const [editing, setEditing] = useState(false)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<'save' | 'test' | 'remove' | null>(null)
  const [tested, setTested] = useState<Tested>(null)
  const [error, setError] = useState('')
  const run = async (what: 'save' | 'test' | 'remove', job: () => Promise<void>) => {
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
  const save = (e: FormEvent) => {
    e.preventDefault()
    void run('save', async () => {
      onView(await setOpenAIKey(key.trim()))
      setKey('')
      setEditing(false)
      setTested({ ok: true })
      refreshAfter()
    })
  }
  const remove = async () => {
    if (!(await ask({ title: 'Remove the OpenAI key?', body: 'OpenAI models and pictures stop using it.', confirm: 'Remove', danger: true }))) return
    void run('remove', async () => {
      onView(await removeOpenAIKey())
      setTested(null)
      refreshAfter()
    })
  }
  const source = view.apiKey
  const state: ProviderState = busy === 'test' ? 'busy' : tested && !tested.ok ? 'error' : source ? 'connected' : 'unset'
  const detail = tested && !tested.ok ? tested.error : source === 'server' ? 'Key set on the server (OPENAI_API_KEY)' : source ? 'Key set · billed to that OpenAI account' : 'GPT models and pictures, billed to your OpenAI account'
  return (
    <ProviderCard
      name="OpenAI API key"
      icon="openai"
      state={state}
      detail={detail}
      low={lowCredit(spend, 'openai')}
      actions={
        <>
          {source && (
            <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => void run('test', async () => setTested(await testOpenAIKey()))}>
              Test
            </button>
          )}
          <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => setEditing((on) => !on)} aria-expanded={editing}>
            {source ? 'Edit' : 'Add key'}
          </button>
          {source === 'settings' && (
            <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => void remove()}>
              Remove
            </button>
          )}
        </>
      }
    >
      {editing && (
        <form className="set-form agt-prov-form" onSubmit={save}>
          <label>
            <span>OpenAI API key</span>
            <SecretInput value={key} onChange={(e) => setKey(e.target.value)} placeholder={source === 'settings' ? 'Saved; paste a new one to replace it' : 'sk-…'} required disabled={!!busy} />
          </label>
          <div className="set-actions">
            <button className="btn btn-small btn-primary" disabled={!!busy || !key.trim()}>
              {busy === 'save' ? 'Checking…' : 'Save key'}
            </button>
            <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => (setEditing(false), setKey(''))}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="t-red copyable agt-prov-error" role="alert">
          {error}
        </p>
      )}
      <ProviderSpending provider="openai" spend={spend} onSpend={onSpend} source={source} />
    </ProviderCard>
  )
}

/** Sign in with ChatGPT (unofficial, after a plain warning): the sign-in opens in a tab, and the address it ends on is pasted here. */
export function ChatGPTSignIn({ view, onView, usage = null }: { view: OpenAIImagesView; onView: (v: OpenAIImagesView) => void; usage?: PlanUsage | null }) {
  const [signIn, setSignIn] = useState<{ url: string } | null>(null)
  const [pasted, setPasted] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (job: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await job()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
      refreshAfter()
    }
  }
  const begin = async () => {
    if (!(await ask({ title: 'Sign in with ChatGPT?', body: <p>{RISK}</p>, confirm: 'I understand, sign in', cancel: 'Cancel', danger: true }))) return
    await run(async () => {
      const started = await startChatGPTSignIn()
      setSignIn({ url: started.url })
      setPasted('')
      window.open(started.url, '_blank', 'noopener')
    })
  }
  const finish = () =>
    run(async () => {
      onView(await finishChatGPTSignIn(pasted))
      setSignIn(null)
      setPasted('')
    })
  const waiting = !view.chatgpt && (signIn || view.signingIn)
  const state: ProviderState = view.chatgpt ? 'connected' : error ? 'error' : 'unset'
  return (
    <ProviderCard
      name="ChatGPT sign-in"
      icon="openai"
      state={state}
      detail={view.chatgpt ? `Signed in${view.chatgpt.email ? ` as ${view.chatgpt.email}` : ''}${view.chatgpt.plan ? ` · ${view.chatgpt.plan} plan` : ''}` : 'Unofficial: uses your ChatGPT plan through the Codex sign-in; OpenAI could restrict the account'}
      actions={
        view.chatgpt ? (
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(async () => onView(await signOutChatGPT()))}>
            Sign out
          </button>
        ) : !waiting ? (
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => void begin()}>
            Sign in…
          </button>
        ) : null
      }
    >
      {waiting && (
        <div className="openai-signin agt-prov-form">
          <ol className="openai-steps">
            <li>
              Sign in to ChatGPT in the tab that opened.{' '}
              {signIn && (
                <a href={signIn.url} target="_blank" rel="noopener noreferrer">
                  Open it again
                </a>
              )}
            </li>
            <li>
              It ends on a page that does not load, at <code>localhost:1455</code>. That is expected: copy the whole address from the address bar.
            </li>
            <li>Paste it here, within 15 minutes.</li>
          </ol>
          <input className="openai-paste" value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="http://localhost:1455/auth/callback?code=…" spellCheck={false} autoComplete="off" aria-label="The address the sign-in ended on" disabled={busy} onKeyDown={(e) => e.key === 'Enter' && pasted.trim() && void finish()} />
          <div className="set-actions">
            <button type="button" className="btn btn-small btn-primary" disabled={busy || !pasted.trim()} onClick={() => void finish()}>
              {busy ? 'Signing in…' : 'Finish signing in'}
            </button>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(async () => (onView(await cancelChatGPTSignIn()), setSignIn(null), setPasted('')))}>
              Cancel
            </button>
            {!signIn && (
              <button type="button" className="btn btn-small" disabled={busy} onClick={() => void begin()}>
                Start again…
              </button>
            )}
          </div>
        </div>
      )}
      {error && (
        <p className="t-red copyable agt-prov-error" role="alert">
          {error}
        </p>
      )}
      <PlanUsageBars usage={usage} />
    </ProviderCard>
  )
}
