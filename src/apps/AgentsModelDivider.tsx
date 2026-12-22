import './AgentsModelDivider.css'
import { effortPhrase, groupOfModel, modelName, shortModelName } from '../data/agentModelNames'
import type { AnsweredBy, ModelSwitch } from '../data/modelSwitch'
import { ProviderIcon } from './ProviderIcon'

// The line across a conversation where the answering model changes, and, at its end, where a model
// picked while something is answering or waiting will take over (src/data/modelSwitch.ts): a swap
// mark, a few words, the old model, an arrow and the new one.

type Models = { name: string; label?: string }[]

const PENDING = 'Model switch pending'
const DONE = 'Switched model'
const BACKUP = 'Couldn’t reach'

const labelOf = (raw: string, models: Models) => models.find((m) => m.name === raw)?.label

/** "Claude Opus 5.5", "GPT-OSS 120B": for words read aloud and tooltips. */
export function fullModelName(raw: string, models: Models = []): string {
  const n = modelName(raw, labelOf(raw, models))
  return n.variant ? `${n.name} ${n.variant}` : n.name
}

const effortText = (by: AnsweredBy) => (by.effort ? effortPhrase(by.effort) : '')

function Model({ raw, models, to }: { raw: string; models: Models; to?: boolean }) {
  return (
    <span className={`agt-switch-model ${to ? 'is-to' : 'is-from'}`}>
      <ProviderIcon group={groupOfModel(raw)} size={13} />
      <span>{shortModelName(raw, labelOf(raw, models))}</span>
    </span>
  )
}

const Mark = ({ d, className }: { d: string; className: string }) => (
  <svg className={className} viewBox="0 0 24 24" width={13} height={13} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
    <path d={d} />
  </svg>
)

function Divider({ from, to, pending, backup, models, says, title }: { from: string | null; to: string; pending: boolean; /** A backup standing in for a model that could not be reached */ backup?: boolean; models: Models; says: string; title: string }) {
  return (
    <div className={`agt-switch ${pending ? 'is-pending' : ''} ${backup ? 'is-backup' : ''}`} role="separator" aria-label={says} title={title}>
      <span className="agt-switch-line">
        <Mark className="agt-switch-mark" d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4" />
        <span className="agt-switch-what">{backup ? BACKUP : pending ? PENDING : DONE}</span>
        {from && (
          <>
            <Model raw={from} models={models} />
            <Mark className="agt-switch-arrow" d="M4 12h15M13 6l6 6-6 6" />
          </>
        )}
        <Model raw={to} models={models} to />
      </span>
    </div>
  )
}

export function ModelDivider({ change, models }: { change: ModelSwitch; models: Models }) {
  const { to, from, pending = false, backup = false } = change
  const name = (by: AnsweredBy) => `${fullModelName(by.model, models)}${effortText(by) ? ` (${effortText(by)})` : ''}`
  const says = `${pending ? PENDING : DONE}${from ? ` from ${fullModelName(from.model, models)}` : ''} to ${fullModelName(to.model, models)}${effortText(to) ? `, ${effortText(to)}` : ''}`
  const title = [pending ? `${fullModelName(to.model, models)} is answering from here` : `Answered by ${name(to)} from here`, from ? `Before: ${name(from)}` : ''].filter(Boolean).join('\n')
  if (backup && from) {
    const why = `Ran on ${fullModelName(to.model, models)} because ${fullModelName(from.model, models)} could not be reached`
    return <Divider from={from.model} to={to.model} pending={false} backup models={models} says={why} title={why} />
  }
  return <Divider from={from?.model ?? null} to={to.model} pending={pending} models={models} says={says} title={title} />
}

/** `answering`: a reply is being written now (on `current`); else the messages waiting are meant. */
export function PendingModelDivider({ next, current, answering, subagents, models }: { next: string; current: string; answering: boolean; subagents: boolean; models: Models }) {
  const now = fullModelName(current, models)
  const says = `${PENDING} from ${now} to ${fullModelName(next, models)}, ${answering ? 'after the answer being written' : 'for the messages waiting'}`
  const title = [
    answering ? `The answer being written stays on ${now}. ${fullModelName(next, models)} takes over with the next message.` : `The messages waiting will go to ${fullModelName(next, models)}.`,
    subagents ? 'Subagents started from now on use it too, unless given a model of their own.' : '',
  ].filter(Boolean).join('\n')
  return <Divider from={current} to={next} pending models={models} says={says} title={title} />
}
