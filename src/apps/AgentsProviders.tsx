import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { forgetAgentModels } from '../data/agents'
import { cancelChatGPTSignIn, finishChatGPTSignIn, getOpenAIImages, removeOpenAIKey, setOpenAIKey, signOutChatGPT, startChatGPTSignIn, testOpenAIKey, type OpenAIImagesView } from '../data/openaiImages'
import { loadAccount, removeOllamaKey, setOllamaKey, testOllamaKey, useAccount } from '../os/account'
import { ask } from '../os/Dialogs'
import { SecretInput } from '../os/SecretInput'
import { AgentsCustomOpenAISettings } from './AgentsCustomOpenAISettings'

// Settings → Agents → Providers: where the agents' models come from. Ollama Cloud, an OpenAI API
// key, Sign in with ChatGPT and each custom OpenAI-compatible API are a card each, of one shape:
// the name, a badge (Connected, Not set, Error), one line on how, and the same buttons (Test, Edit,
// Remove, or Sign in and Sign out). Everything is set here, also on the Agents page where there is
// no Settings app; the keys stay where they always were (server/agents.ts, server/agentOpenAI.ts).

export type ProviderState = 'connected' | 'unset' | 'error' | 'busy'
const BADGE: Record<ProviderState, string> = { connected: 'Connected', unset: 'Not set', error: 'Error', busy: 'Checking…' }

/** One provider: name and badge, a line under it, its buttons, and what opens under it (a form, steps). */
export function ProviderCard({ name, state, detail, actions, children }: { name: string; state: ProviderState; detail: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <li className={`agt-prov is-${state}`}>
      <div className="agt-prov-head">
        <span className="agt-prov-text">
          <strong>
            {name} <span className={`agt-prov-badge is-${state}`}>{BADGE[state]}</span>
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

export function ProvidersSettings() {
  return (
    <>
      <ul className="agt-provs">
        <OllamaCard />
        <OpenAIKeyCard />
      </ul>
      <AgentsCustomOpenAISettings heading cards />
      <p className="muted set-help">Keys are checked when saved, stored encrypted on this server and never sent back to the browser or the agent. Pictures from OpenAI are set in Images.</p>
    </>
  )
}

function OllamaCard() {
  const account = useAccount()
  const source = account.integrations.ollama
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
      await setOllamaKey(key.trim())
      setKey('')
      setEditing(false)
      setTested({ ok: true })
      forgetAgentModels()
    })
  }
  const remove = async () => {
    if (!(await ask({ title: 'Remove the Ollama key?', body: 'Ollama Cloud models, titles and web search stop until a key is added again.', confirm: 'Remove', danger: true }))) return
    void run('remove', async () => {
      await removeOllamaKey()
      setTested(null)
      forgetAgentModels()
    })
  }
  const state: ProviderState = busy === 'test' ? 'busy' : tested && !tested.ok ? 'error' : source ? 'connected' : 'unset'
  const detail = tested && !tested.ok ? tested.error : source === 'server' ? 'Key set on the server (OLLAMA_API_KEY)' : source ? 'Key set' : 'Models, thread titles, web search and reading pages'
  return (
    <ProviderCard
      name="Ollama Cloud"
      state={state}
      detail={detail}
      actions={
        <>
          {source && (
            <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => void run('test', async () => setTested(await testOllamaKey()))}>
              Test
            </button>
          )}
          <button type="button" className={`btn btn-small ${source ? '' : 'btn-primary'}`} disabled={!!busy} onClick={() => setEditing((on) => !on)} aria-expanded={editing}>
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
            <span>Ollama API key</span>
            <SecretInput value={key} onChange={(e) => setKey(e.target.value)} placeholder={source === 'settings' ? 'Saved; paste a new one to replace it' : 'Ollama API key'} required disabled={!!busy} />
          </label>
          <p className="muted set-help">
            Make one at{' '}
            <a href="https://ollama.com/settings/keys" target="_blank" rel="noopener noreferrer">
              ollama.com → Settings → Keys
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
    </ProviderCard>
  )
}

const RISK =
  'This uses an unofficial sign-in: the one the Codex command-line tool uses. OpenAI does not permit it for hosted apps like this one, and OpenAI could restrict or ban your ChatGPT account for it. An OpenAI API key is the safe option.'

/** The OpenAI API key and Sign in with ChatGPT, read together (one view from the server). */
function OpenAIKeyCard() {
  const [view, setView] = useState<OpenAIImagesView | null>(null)
  const [loadError, setLoadError] = useState('')
  useEffect(() => void getOpenAIImages().then(setView, (e: Error) => setLoadError(e.message)), [])
  if (!view)
    return (
      <ProviderCard name="OpenAI" state={loadError ? 'error' : 'busy'} detail={loadError || 'Loading…'}>
        {null}
      </ProviderCard>
    )
  return (
    <>
      <OpenAIKey view={view} onView={setView} />
      <ChatGPTSignIn view={view} onView={setView} />
    </>
  )
}

/** After a key or sign-in changes: the model list and the start screen follow. */
const refreshAfter = () => (forgetAgentModels(), void loadAccount())

function OpenAIKey({ view, onView }: { view: OpenAIImagesView; onView: (v: OpenAIImagesView) => void }) {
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
      state={state}
      detail={detail}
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
    </ProviderCard>
  )
}

/** Sign in with ChatGPT (unofficial, after a plain warning): the sign-in opens in a tab, and the address it ends on is pasted here. */
export function ChatGPTSignIn({ view, onView }: { view: OpenAIImagesView; onView: (v: OpenAIImagesView) => void }) {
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
    </ProviderCard>
  )
}
