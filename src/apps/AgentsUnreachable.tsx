import './AgentsUnreachable.css'
import { useRef, useState } from 'react'
import { modelName } from '../data/agentModelNames'
import type { ModelInfo } from '../data/agents'
import { ModelPicker } from './AgentsModelPicker'

// What a turn says when its model can't be reached: Retry, "Answer with <your backup> this time",
// or another model for this once. Nothing is switched unless you press it, and the thread keeps its
// model either way.

export function UnreachableCut({ what, error, models, goesOn, onRetry }: { /** It carries on after the turn's last step */ goesOn: boolean; what: { model: string; backup?: string; barred?: boolean }; error?: string; models: ModelInfo[]; /** With a model: that one, this turn only */ onRetry: (model?: string) => void }) {
  const [picking, setPicking] = useState(false)
  const other = useRef<HTMLButtonElement>(null)
  const name = (raw: string) => {
    const n = modelName(raw, models.find((m) => m.name === raw)?.label)
    return n.variant ? `${n.name} ${n.variant}` : n.name
  }
  return (
    <div className="agt-unreach" role="alert">
      <p>
        <strong>{name(what.model)} can’t be reached.</strong>
        {error && <span className="muted copyable"> {error}</span>}
      </p>
      <div className="agt-unreach-actions">
        <button type="button" className="btn btn-small" onClick={() => onRetry()} title={goesOn ? 'Try the same model again, after the last step; everything it did stays' : 'Try the same model again'}>
          {goesOn ? 'Continue' : '↻ Retry'}
        </button>
        {what.backup && (
          <button type="button" className="btn btn-small btn-primary" onClick={() => onRetry(what.backup)} title={`This turn only: the thread stays on ${name(what.model)}`}>
            Answer with {name(what.backup)} this time
          </button>
        )}
        <button ref={other} type="button" className="btn btn-small" aria-haspopup="dialog" aria-expanded={picking} disabled={!models.length} onClick={() => setPicking((p) => !p)}>
          Another model…
        </button>
      </div>
      {what.barred ? <p className="muted">Your backup model may not see the bank data in this thread.</p> : !what.backup && <p className="muted">A backup model for times like this can be set in Settings → Agents → Models.</p>}
      {picking && (
        <ModelPicker
          models={models.filter((m) => m.name !== what.model)}
          value=""
          usual={null}
          onPick={(m) => {
            setPicking(false)
            if (m) onRetry(m)
          }}
          onClose={() => (setPicking(false), other.current?.focus())}
          anchor={other.current}
          maxHeight={400}
          defaultName={null}
        />
      )}
    </div>
  )
}
