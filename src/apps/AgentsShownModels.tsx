import { useEffect, useRef, useState } from 'react'
import { setHidden, SHOWN_MODELS_EVENT, takeShownModels, useHiddenNames } from '../data/agentHidden'
import { groupName, MODEL_GROUPS, modelMatch, type ModelGroup } from '../data/agentModelNames'
import type { ModelInfo } from '../data/agents'
import { namedModels } from './AgentsModelPicker'
import { ProviderIcon } from './ProviderIcon'
import './AgentsShownModels.css'

// Settings → Agents → Models → Shown models: which models the pickers list (src/data/agentHidden.ts).
// A group per provider, closed until asked for (there can be well over sixty models), each with how
// many are shown and Show all / Hide all; a search opens the groups it finds something in.

export function ShownModels({ models }: { models: ModelInfo[] }) {
  const hidden = new Set(useHiddenNames())
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<ModelGroup[]>([])
  const top = useRef<HTMLElement>(null)
  // "Manage models" in a picker lands here.
  const ready = models.length > 0
  const wanted = useRef(false)
  useEffect(() => {
    const go = () => {
      if (takeShownModels()) wanted.current = true
      if (!wanted.current || !ready) return
      wanted.current = false
      top.current?.scrollIntoView({ block: 'start' })
    }
    go()
    window.addEventListener(SHOWN_MODELS_EVENT, go)
    return () => window.removeEventListener(SHOWN_MODELS_EVENT, go)
  }, [ready])

  const rows = namedModels(models)
  const q = query.trim()
  const groups = MODEL_GROUPS.flatMap((g) => {
    const name = groupName(g, models)
    const all = rows.filter((r) => r.group === g)
    const found = q ? all.filter((r) => modelMatch(r.n, q, `${r.info.providerLabel ?? ''} ${name}`) > 0) : all
    return found.length ? [{ g, name, all, found }] : []
  })

  return (
    <section ref={top} className="agt-shown" aria-label="Shown models">
      <h4 className="set-subhead">Shown models</h4>
      <p className="muted set-help">What the model pickers list, here and on your other devices. A hidden model keeps its star, and stays where it is already chosen. New models are shown.</p>
      {!ready ? (
        <p className="muted set-help">No models yet: set up a provider in Providers.</p>
      ) : (
        <>
          <input className="agt-shown-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a model" aria-label="Find a model to show or hide" spellCheck={false} autoComplete="off" />
          <ul className="set-list">
            {groups.map(({ g, name, all, found }) => {
              const expanded = !!q || open.includes(g)
              const names = found.map((r) => r.info.name)
              const shown = all.filter((r) => !hidden.has(r.info.name)).length
              return (
                <li key={g} className="agt-shown-group">
                  <div className="set-row agt-shown-head">
                    <button type="button" className="agt-shown-toggle" aria-expanded={expanded} disabled={!!q} onClick={() => setOpen((o) => (o.includes(g) ? o.filter((x) => x !== g) : [...o, g]))}>
                      <svg className="agt-shown-chevron" viewBox="0 0 12 12" width="10" height="10" aria-hidden>
                        <path d="M4.5 2.5L8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                      <ProviderIcon group={g} size={16} />
                      <span className="agt-shown-name">
                        <strong>{name}</strong>
                        <span className="muted">
                          {shown} of {all.length} shown
                        </span>
                      </span>
                    </button>
                    <span className="agt-shown-all">
                      <button type="button" className="btn btn-small" disabled={names.every((n) => !hidden.has(n))} onClick={() => setHidden(names, false)} aria-label={`Show all ${name} models${q ? ' found' : ''}`}>
                        {q ? 'Show these' : 'Show all'}
                      </button>
                      <button type="button" className="btn btn-small" disabled={names.every((n) => hidden.has(n))} onClick={() => setHidden(names, true)} aria-label={`Hide all ${name} models${q ? ' found' : ''}`}>
                        {q ? 'Hide these' : 'Hide all'}
                      </button>
                    </span>
                  </div>
                  {expanded && (
                    <ul className="agt-shown-models">
                      {found.map((r) => {
                        const label = `${r.n.name}${r.n.variant ? ` ${r.n.variant}` : ''}`
                        const on = !hidden.has(r.info.name)
                        return (
                          <li key={r.info.name} className={`set-row ${on ? '' : 'is-hidden'}`}>
                            <span className="set-row-text">
                              <strong>{label}</strong>
                              <span className="muted">
                                {g === 'local' || g === 'openai' ? `${r.info.providerLabel || (r.n.provider === 'chatgpt' ? 'ChatGPT' : 'OpenAI API')} · ` : ''}
                                {r.info.name.replace(/^(chatgpt|openai|anthropic|custom\/[^/]+)\//, '')}
                              </span>
                            </span>
                            <button type="button" role="switch" aria-checked={on} aria-label={`Show ${label} (${r.info.name})`} className={`set-toggle ${on ? 'is-on' : ''}`} onClick={() => setHidden([r.info.name], on)} />
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
          {!groups.length && <p className="muted set-help">No model matches “{q}”.</p>}
        </>
      )}
    </section>
  )
}
