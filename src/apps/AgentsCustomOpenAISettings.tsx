import { useEffect, useState, type FormEvent } from 'react'
import { ask } from '../os/Dialogs'
import { SecretInput } from '../os/SecretInput'
import { loadAccount, useAccount } from '../os/account'
import { EFFORT_NAMES, forgetAgentModels } from '../data/agents'
import {
  addCustomOpenAI,
  deleteCustomOpenAI,
  listCustomOpenAI,
  testCustomOpenAI,
  updateCustomOpenAI,
  type CustomOpenAIEndpoint,
  CUSTOM_OPENAI_EFFORTS,
  type CustomOpenAIEffort,
  type CustomOpenAIModel,
} from '../data/customOpenAI'
import { ProviderCard } from './AgentsProviders'

// Custom OpenAI-compatible API endpoints (Strata API over NetBird, vLLM, llama.cpp, LM Studio,
// LiteLLM, OpenRouter, etc.): shown in Settings → Agents → Providers and Settings → Integrations →
// OpenAI-compatible APIs, each endpoint a provider card (AgentsProviders.tsx).

type ModelForm = {
  id: string
  label: string
  contextLength: string
  vision: '' | 'yes' | 'no'
  thinking: '' | 'yes' | 'no'
  efforts: CustomOpenAIEffort[]
}

type FormState = {
  name: string
  url: string
  apiKey: string
  clearKey: boolean
  customModels: ModelForm[]
}

const EMPTY_MODEL: ModelForm = { id: '', label: '', contextLength: '', vision: '', thinking: '', efforts: [] }
const EMPTY_FORM: FormState = { name: '', url: '', apiKey: '', clearKey: false, customModels: [] }
const MAX_CUSTOM_MODELS = 32
const MODEL_ID = /^[\w.:/@+-]{1,140}$/

const modelFromEndpoint = (m: CustomOpenAIModel): ModelForm => ({
  id: m.id,
  label: m.label ?? '',
  contextLength: m.contextLength != null ? String(m.contextLength) : '',
  vision: m.vision === undefined ? '' : m.vision ? 'yes' : 'no',
  thinking: m.thinking === undefined ? '' : m.thinking ? 'yes' : 'no',
  efforts: m.efforts ?? [],
})

function modelsFromForm(rows: ModelForm[]): { models: CustomOpenAIModel[]; error?: string } {
  const models: CustomOpenAIModel[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const id = row.id.trim()
    const label = row.label.replace(/\s+/g, ' ').trim()
    const ctx = row.contextLength.trim()
    if (!id) {
      if (label || ctx || row.vision || row.thinking || row.efforts.length) return { models: [], error: 'Give each model a model ID (the name the server expects)' }
      continue
    }
    if (!MODEL_ID.test(id)) return { models: [], error: `Invalid model ID "${id.slice(0, 60)}"` }
    if (seen.has(id)) continue
    seen.add(id)
    const model: CustomOpenAIModel = { id }
    if (label) model.label = label
    if (ctx) {
      const n = Number(ctx)
      if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) return { models: [], error: `The context window for "${id.slice(0, 60)}" must be a positive whole number of tokens` }
      model.contextLength = n
    }
    if (row.vision) model.vision = row.vision === 'yes'
    if (row.thinking) model.thinking = row.thinking === 'yes'
    const efforts = CUSTOM_OPENAI_EFFORTS.filter((e) => row.efforts.includes(e))
    if (efforts.length) model.efforts = efforts
    models.push(model)
  }
  return { models }
}

export function AgentsCustomOpenAISettings({ heading = false }: { heading?: boolean; /** Kept for callers: endpoints are always cards now */ cards?: boolean }) {
  const account = useAccount()
  const [endpoints, setEndpoints] = useState<CustomOpenAIEndpoint[] | null>(null)
  const [editing, setEditing] = useState<'new' | string | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // Test results by endpoint, for each card's badge.
  const [tested, setTested] = useState<Record<string, { ok: boolean; error?: string }>>({})

  useEffect(() => {
    let alive = true
    listCustomOpenAI().then(
      (list) => alive && setEndpoints(list),
      (e: Error) => alive && setError(e.message),
    )
    return () => {
      alive = false
    }
  }, [])

  const openAdd = () => {
    setError('')
    setNotice('')
    setForm(EMPTY_FORM)
    setEditing('new')
  }

  const openEdit = (ep: CustomOpenAIEndpoint) => {
    setError('')
    setNotice('')
    setForm({
      name: ep.name,
      url: ep.url,
      apiKey: '',
      clearKey: false,
      customModels: ep.customModels.map(modelFromEndpoint),
    })
    setEditing(ep.id)
  }

  const cancel = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setError('')
  }

  const refreshModels = () => {
    forgetAgentModels()
    void loadAccount()
  }

  const updateModel = (index: number, patch: Partial<ModelForm>) =>
    setForm((f) => ({ ...f, customModels: f.customModels.map((m, i) => (i === index ? { ...m, ...patch } : m)) }))
  const addModel = () => setForm((f) => (f.customModels.length >= MAX_CUSTOM_MODELS ? f : { ...f, customModels: [...f.customModels, { ...EMPTY_MODEL }] }))
  const removeModel = (index: number) => setForm((f) => ({ ...f, customModels: f.customModels.filter((_, i) => i !== index) }))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!editing) return
    const parsed = modelsFromForm(form.customModels)
    if (parsed.error) {
      setError(parsed.error)
      return
    }
    setBusy('save')
    setError('')
    setNotice('')
    try {
      const payload = {
        name: form.name.trim(),
        url: form.url.trim(),
        ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
        ...(editing !== 'new' && form.clearKey ? { clearKey: true } : {}),
        customModels: parsed.models,
      }
      const res = editing === 'new' ? await addCustomOpenAI(payload) : await updateCustomOpenAI(editing, payload)
      setEndpoints(res.endpoints)
      setEditing(null)
      setForm(EMPTY_FORM)
      const n = res.discovered.length
      setNotice(`${res.endpoint.name} saved · ${n} ${n === 1 ? 'model' : 'models'} available`)
      refreshModels()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const test = async (ep: CustomOpenAIEndpoint) => {
    setBusy(`test:${ep.id}`)
    setError('')
    setNotice('')
    try {
      const res = await testCustomOpenAI(ep.id)
      setTested((t) => ({ ...t, [ep.id]: { ok: res.ok, error: res.error } }))
      if (res.ok) {
        const n = res.models.length
        setNotice(`${ep.name} answered · ${n} ${n === 1 ? 'model' : 'models'} ready`)
        refreshModels()
      } else {
        setError(`${ep.name}: ${res.error || 'Could not reach the endpoint'}`)
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const remove = async (ep: CustomOpenAIEndpoint) => {
    const ok = await ask({
      title: `Remove ${ep.name}?`,
      body: 'Its models will disappear from the Agents model picker. Existing threads keep their history.',
      confirm: 'Remove',
      danger: true,
    })
    if (!ok) return
    setBusy(`del:${ep.id}`)
    setError('')
    setNotice('')
    try {
      const next = await deleteCustomOpenAI(ep.id)
      setEndpoints(next)
      if (editing === ep.id) cancel()
      setNotice(`${ep.name} removed`)
      refreshModels()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const editingEndpoint = editing && editing !== 'new' ? endpoints?.find((e) => e.id === editing) ?? null : null
  // The add or edit form, under the card it is about.
  const form_ = editing ? (
<form className="set-form agt-prov-form" onSubmit={(e) => void submit(e)}>
              <label>
                <span>Name</span>
                <input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Strata API"
                  maxLength={60}
                  required
                  disabled={!!busy}
                />
              </label>
              <label>
                <span>Base URL</span>
                <input
                  type="url"
                  value={form.url}
                  onChange={(e) => setForm({ ...form, url: e.target.value })}
                  placeholder="http://strata.netbird.cloud:8000/v1"
                  spellCheck={false}
                  autoComplete="off"
                  required
                  disabled={!!busy}
                />
              </label>
              <label>
                <span>API key (optional)</span>
                <SecretInput
                  value={form.apiKey}
                  onChange={(e) => setForm({ ...form, apiKey: e.target.value, clearKey: false })}
                  placeholder={editingEndpoint?.hasKey ? 'Saved; leave blank to keep it' : 'Leave blank if no key is needed'}
                  disabled={!!busy || form.clearKey}
                />
              </label>
              {editingEndpoint?.hasKey && (
                <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={form.clearKey}
                    onChange={(e) => setForm({ ...form, clearKey: e.target.checked, ...(e.target.checked ? { apiKey: '' } : {}) })}
                    disabled={!!busy}
                  />
                  <span>Remove saved API key</span>
                </label>
              )}
              <div className="agt-models">
                <div className="agt-models-head">
                  <span>Models (optional)</span>
                  <button type="button" className="btn btn-small" disabled={!!busy || form.customModels.length >= MAX_CUSTOM_MODELS} onClick={addModel}>
                    Add model
                  </button>
                </div>
                <p className="muted set-help agt-models-help">
                  Added alongside whatever <code>/models</code> returns. For a model it already lists, these details override its name, context window and capabilities.
                </p>
                {form.customModels.map((m, i) => (
                  <div className="agt-model-row" key={i}>
                    <label className="is-wide">
                      <span>Model ID</span>
                      <input
                        value={m.id}
                        onChange={(e) => updateModel(i, { id: e.target.value })}
                        placeholder="my-model"
                        spellCheck={false}
                        autoComplete="off"
                        disabled={!!busy}
                      />
                    </label>
                    <label className="is-wide">
                      <span>Label</span>
                      <input
                        value={m.label}
                        onChange={(e) => updateModel(i, { label: e.target.value })}
                        placeholder="Pretty name in the picker"
                        maxLength={60}
                        disabled={!!busy}
                      />
                    </label>
                    <label>
                      <span>Context</span>
                      <input
                        value={m.contextLength}
                        onChange={(e) => updateModel(i, { contextLength: e.target.value })}
                        placeholder="32768"
                        inputMode="numeric"
                        spellCheck={false}
                        autoComplete="off"
                        disabled={!!busy}
                      />
                    </label>
                    <label>
                      <span>Sees images</span>
                      <select value={m.vision} onChange={(e) => updateModel(i, { vision: e.target.value as ModelForm['vision'] })} disabled={!!busy}>
                        <option value="">Auto</option>
                        <option value="yes">Yes</option>
                        <option value="no">No</option>
                      </select>
                    </label>
                    <label>
                      <span>Thinks</span>
                      <select value={m.thinking} onChange={(e) => updateModel(i, { thinking: e.target.value as ModelForm['thinking'] })} disabled={!!busy}>
                        <option value="">Auto</option>
                        <option value="yes">Yes</option>
                        <option value="no">No</option>
                      </select>
                    </label>
                    <div className="agt-model-efforts" role="group" aria-label={`Thinking efforts ${m.id || 'the model'} takes`}>
                      <span>Thinking effort{m.thinking === 'no' ? ' (off while Thinks is No)' : ''}</span>
                      <div className="agt-effort-chips">
                        {CUSTOM_OPENAI_EFFORTS.map((x) => {
                          const on = m.efforts.includes(x)
                          return (
                            <button
                              key={x}
                              type="button"
                              className="agt-effort-chip"
                              aria-pressed={on}
                              disabled={!!busy}
                              onClick={() => updateModel(i, { efforts: on ? m.efforts.filter((e) => e !== x) : [...m.efforts, x] })}
                            >
                              {x === 'none' ? 'None' : EFFORT_NAMES[x]}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                    <button type="button" className="btn btn-small agt-model-remove" disabled={!!busy} onClick={() => removeModel(i)} aria-label={`Remove ${m.id || 'model'}`}>
                      Remove
                    </button>
                  </div>
                ))}
              </div>
              <div className="set-actions">
                <button type="submit" className="btn btn-small btn-primary" disabled={!!busy || !form.name.trim() || !form.url.trim()}>
                  {busy === 'save' ? 'Checking…' : editing === 'new' ? 'Add endpoint' : 'Save changes'}
                </button>
                <button type="button" className="btn btn-small" disabled={!!busy} onClick={cancel}>
                  Cancel
                </button>
              </div>
            </form>
  ) : null

  return (
    <>
      {heading && <h4 className="set-subhead">OpenAI-compatible APIs</h4>}
      {!endpoints ? (
        error ? (
          <p className="t-red copyable" role="alert">
            {error}
          </p>
        ) : (
          <p className="muted">Loading…</p>
        )
      ) : (
        <>
          <ul className="agt-provs">
            {endpoints.map((ep) => {
              const t = tested[ep.id]
              return (
                <ProviderCard
                  key={ep.id}
                  icon="local"
                  name={ep.name}
                  state={busy === `test:${ep.id}` ? 'busy' : t && !t.ok ? 'error' : 'connected'}
                  detail={`${t && !t.ok ? `${t.error || 'Could not reach it'} · ` : ''}${ep.url}${ep.hasKey ? ' · key set' : ''}${ep.customModels.length > 0 ? ` · ${ep.customModels.length} custom ${ep.customModels.length === 1 ? 'model' : 'models'}` : ''}`}
                  actions={
                    <>
                      <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => void test(ep)}>
                        Test
                      </button>
                      <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => (editing === ep.id ? cancel() : openEdit(ep))} aria-expanded={editing === ep.id}>
                        Edit
                      </button>
                      <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => void remove(ep)}>
                        Remove
                      </button>
                    </>
                  }
                >
                  {editing === ep.id && form_}
                </ProviderCard>
              )
            })}
            {!endpoints.length && editing !== 'new' && (
              <ProviderCard
                icon="local"
                name="Custom API"
                state="unset"
                detail="Strata API, vLLM, llama.cpp, LM Studio, LiteLLM, OpenRouter or any OpenAI-compatible server"
                actions={
                  <button type="button" className="btn btn-small" disabled={!!busy} onClick={openAdd}>
                    Add endpoint
                  </button>
                }
              />
            )}
            {editing === 'new' && (
              <ProviderCard icon="local" name={form.name.trim() || 'New endpoint'} state="unset" detail="Checked when you add it">
                {form_}
              </ProviderCard>
            )}
          </ul>

          {endpoints.length > 0 && !editing && endpoints.length < 8 && (
            <div className="set-actions agt-prov-add">
              <button type="button" className="btn btn-small" disabled={!!busy} onClick={openAdd}>
                Add endpoint
              </button>
            </div>
          )}

          {notice && (
            <p className="muted set-help" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="t-red copyable" role="alert">
              {error}
            </p>
          )}
          <p className="muted set-help">
            <code>/v1</code> is added when missing; keys are optional.
            {account.user?.admin ? ' Admins can use private, LAN and NetBird addresses.' : ' Only public web addresses are allowed.'}
          </p>
        </>
      )}
    </>
  )
}
