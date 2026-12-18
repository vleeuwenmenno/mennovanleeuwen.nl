import { useEffect, useState } from 'react'
import { ask } from '../os/Dialogs'
import { Select } from '../os/Select'
import { loadAccount } from '../os/account'
import { forgetAgentModels } from '../data/agents'
import { deleteIcon, getOpenAIImages, iconSrc, listIcons, regenerateIcon, saveOpenAIImages, type IconInfo, type OpenAIImagesView, type OpenAIProvider } from '../data/openaiImages'
import { showAgentsSection } from './AgentsSettings'

// Settings → Agents → Images, the OpenAI part: where the GPT images tool gets its pictures (the
// OpenAI API key or Sign in with ChatGPT, both set up in Providers), the model, today's count, and
// the icon library the agent draws diagram icons into (server/agentOpenAI.ts).

const PROVIDERS: { value: OpenAIProvider; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'apikey', label: 'OpenAI API key' },
  { value: 'chatgpt', label: 'Sign in with ChatGPT' },
]

export function AgentsOpenAISettings() {
  const [view, setView] = useState<OpenAIImagesView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    getOpenAIImages().then(setView, (e: Error) => setError(e.message))
  }, [])
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      // Signed in or out, a key added or gone: the Agents app's models and its start screen follow.
      forgetAgentModels()
      void loadAccount()
      setBusy(false)
    }
  }
  if (!view) return <section className="set-section image-group">{error ? <p className="t-red copyable" role="alert">{error}</p> : <p className="muted">Loading…</p>}</section>

  return (
    <div className="set-form ws-form image-settings-form">
      <section className="set-section image-group" aria-labelledby="openai-images">
        <h4 className="set-subhead" id="openai-images">OpenAI pictures and icons</h4>
        <p className="muted set-help">For the GPT images tool: a picture when you ask for one, and small icons for diagrams and recipes. The agents run on Ollama Cloud, which makes no pictures, so these come from OpenAI’s gpt-image.</p>
        <ul className="set-list">
          <li className="set-row">
            <span className="set-row-text">
              <strong>Pictures from</strong>
              <span className="muted">{view.ready ? `Ready: ${view.usage.today} of ${view.usage.limit} pictures in the last 24 hours` : view.provider === 'off' ? 'Off: the agent cannot make pictures with OpenAI' : 'Not set up yet: add a key or sign in below'}</span>
            </span>
            <Select className="set-select" aria-label="Where pictures come from" value={view.provider} disabled={busy} options={PROVIDERS} onChange={(provider) => void run(async () => setView(await saveOpenAIImages({ provider })))} />
          </li>
          <li className={`set-row ${view.provider === 'off' ? 'is-off' : ''}`}>
            <span className="set-row-text">
              <strong>Model</strong>
              <span className="muted">The gpt-image model for both ways in. Icons are always drawn at low quality, which is cheapest</span>
            </span>
            <Select className="set-select" aria-label="Image model" value={view.model} disabled={busy} options={view.models.map((m) => ({ value: m, label: m }))} onChange={(model) => void run(async () => setView(await saveOpenAIImages({ model })))} />
          </li>
        </ul>

        <p className="muted set-help">
          The OpenAI API key and Sign in with ChatGPT are in{' '}
          <button type="button" className="btn btn-small agt-inline-link" onClick={() => showAgentsSection('providers')}>
            Providers
          </button>
          .
        </p>
        {notice && <p className="muted image-notice" role="status">{notice}</p>}
        {error && <p className="t-red copyable" role="alert">{error}</p>}
      </section>
      <section className="set-section image-group" aria-labelledby="icon-library">
        <h4 className="set-subhead" id="icon-library">Icon library</h4>
        <p className="muted set-help">Icons the agent drew for diagrams, by name. It reuses them instead of drawing them again; diagrams refer to them as icon:name. Drawing one again uses its saved description and counts as a picture.</p>
        <IconLibrary ready={view.ready} />
      </section>
    </div>
  )
}

function IconLibrary({ ready }: { ready: boolean }) {
  const [icons, setIcons] = useState<IconInfo[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    listIcons().then(setIcons, (e: Error) => setError(e.message))
  }, [])
  const act = async (slug: string, action: () => Promise<IconInfo[]>) => {
    setBusy(slug)
    setError('')
    try {
      setIcons(await action())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  if (!icons) return error ? <p className="t-red copyable" role="alert">{error}</p> : <p className="muted">Loading…</p>
  return (
    <>
      {!icons.length && <p className="muted">No icons yet. They appear here when the agent draws one, for example for a crafting recipe or a flow diagram.</p>}
      {icons.length > 0 && (
        <ul className="icon-library">
          {icons.map((i) => (
            <li key={i.slug} className={busy === i.slug ? 'is-busy' : ''}>
              <img src={iconSrc(i)} alt={i.prompt} width={64} height={64} loading="lazy" draggable={false} />
              <span className="icon-library-text">
                <strong title={`icon:${i.slug}`}>{i.slug}</strong>
                <span className="muted" title={i.prompt}>
                  {i.prompt}
                </span>
              </span>
              <span className="icon-library-actions">
                <button type="button" className="btn btn-small" disabled={!!busy || !ready} title={ready ? 'Draw it again from its description' : 'Set up OpenAI pictures above first'} onClick={() => void act(i.slug, () => regenerateIcon(i.slug))}>
                  {busy === i.slug ? 'Drawing…' : 'Redraw'}
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={!!busy}
                  onClick={async () => {
                    if (await ask({ title: `Delete the icon ${i.slug}?`, body: 'Diagrams that use it can no longer show it. The agent can draw it again later.', confirm: 'Delete', danger: true })) void act(i.slug, () => deleteIcon(i.slug))
                  }}
                >
                  Delete
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="t-red copyable" role="alert">{error}</p>}
    </>
  )
}
