import './AgentsQueued.css'
import { isCompact, type Attachment, type QueuedMessage } from '../data/agents'
import { openContextMenu } from '../os/ContextMenu'
import { MarkdownPreview } from '../data/markdown/MarkdownPreview'
import { ACTION } from './AgentsActions'
import { AttachedFiles, memoryPicture } from './AgentsImages'

// Messages waiting to be sent, in the conversation where they will be: at its end, after the answer
// being written, as your own bubbles drawn not sent yet. Each can be edited (in the message box,
// while the queue waits), sent now or removed. One to steer with is read by the agent at its next step
// instead (server/agentSteer.ts); each can be switched to the other while it works. One that is on its way (off the queue, not yet saved:
// `sending`) looks like any message of yours, in the same place, until the saved one takes over.

type Props = {
  queue: QueuedMessage[]
  sending: QueuedMessage | null
  /** An answer is being written: the queue goes by itself after it. */
  answering: boolean
  /** The id of the one being edited in the message box here. */
  editing: string | null
  /** The files of messages queued in this window, for their pictures (the server keeps them to itself). */
  localFiles: Map<string, Attachment[]>
  onEdit: (q: QueuedMessage) => void
  onSend: (q: QueuedMessage) => void
  onRemove: (q: QueuedMessage) => void
  /** Read at the agent's next step (true), or sent when it is done. */
  onSteer: (q: QueuedMessage, steer: boolean) => void
}

function Bubble({ q, localFiles }: { q: QueuedMessage; localFiles: Props['localFiles'] }) {
  return (
    <div className="agt-user">
      {q.text && (
        <div className="zed-preview agt-user-text">
          <MarkdownPreview text={q.text} breaks />
        </div>
      )}
      {!!q.attachments.length && <AttachedFiles files={q.attachments} pictureOf={(_, i) => (q.attachments[i].kind === 'image' && localFiles.get(q.id)?.[i] ? memoryPicture(localFiles.get(q.id)![i]) : null)} sent />}
    </div>
  )
}

export function QueuedMessages({ queue, sending, answering, editing, localFiles, onEdit, onSend, onRemove, onSteer }: Props) {
  if (!queue.length && !sending) return null
  const n = queue.length
  const later = queue.filter((q) => !q.steer)
  const sendTitle = answering ? 'Stop the agent and send this now, ahead of the rest' : 'Send this now'
  return (
    <div className="agt-queued" data-answering={answering || undefined}>
      {sending && (
        <div className="agt-user-wrap agt-queued-msg is-sending" data-sending="">
          <Bubble q={sending} localFiles={localFiles} />
          {/* The room a saved message's actions take, so nothing moves when it becomes one. */}
          <div className="agt-queued-foot" />
        </div>
      )}
      {!answering && !sending && n > 0 && (
        <div className="agt-queued-head">
          <span>Waiting to be sent ({n})</span>
          <button type="button" className="btn btn-small agt-queued-send-all" onClick={() => onSend(queue[0])} title="Send the first queued message now; the rest follow">
            Send queued
          </button>
        </div>
      )}
      {n > 0 && (
        <ol className="agt-queued-list" aria-label={answering ? `Waiting for the agent (${n})` : `Waiting to be sent (${n})`}>
          {queue.map((q, i) => {
            // (/compact is nothing to read: it waits.)
            const canSwitch = answering && !isCompact(q.text)
            const switchTo = q.steer ? 'Queue instead' : 'Steer instead'
            const switchHint = q.steer ? 'Send it when the agent is done' : 'The agent reads it at its next step, and keeps working'
            const place = later.indexOf(q) + 1
            const mine = editing === q.id
            const state = mine ? 'editing' : q.editing ? 'editing elsewhere' : ''
            return (
              <li key={q.id}>
                <div
                  className={`agt-user-wrap agt-queued-msg ${mine ? 'is-editing' : ''}`}
                  data-queued={q.id}
                  data-steer={q.steer || undefined}
                  onContextMenu={(e) => {
                    if (e.shiftKey) return
                    e.stopPropagation()
                    openContextMenu(e, [
                      { label: 'Edit', disabled: !!editing, onSelect: () => onEdit(q) },
                      ...(canSwitch ? [{ label: switchTo, hint: switchHint, onSelect: () => onSteer(q, !q.steer) }] : []),
                      { label: 'Send now', hint: sendTitle, onSelect: () => onSend(q) },
                      { label: 'Copy', disabled: !q.text, onSelect: () => void navigator.clipboard?.writeText(q.text).catch(() => {}) },
                      { separator: true },
                      { label: 'Remove from the queue', danger: true, onSelect: () => onRemove(q) },
                    ])
                  }}
                >
                  <Bubble q={q} localFiles={localFiles} />
                  <div className="agt-queued-foot">
                    <div className="agt-actions agt-queued-acts" role="toolbar" aria-label={`Queued message ${i + 1} actions`}>
                      <button type="button" className={ACTION} onClick={() => onEdit(q)} disabled={!!editing} title="Edit it in the message box (↑ in an empty box edits the last one)">
                        Edit
                      </button>
                      {canSwitch && (
                        <button type="button" className={ACTION} onClick={() => onSteer(q, !q.steer)} title={switchHint} aria-label={`${switchTo}: ${switchHint}`}>
                          {q.steer ? 'Queue' : 'Steer'}
                        </button>
                      )}
                      <button type="button" className={ACTION} onClick={() => onSend(q)} title={sendTitle}>
                        Send now
                      </button>
                      <button type="button" className={`${ACTION} agt-queued-remove`} onClick={() => onRemove(q)} aria-label="Remove from the queue" title="Remove from the queue">
                        Remove
                      </button>
                    </div>
                    <span className="agt-queued-label">
                      {q.steer ? 'Steering · read at its next step' : `Queued${later.length > 1 ? ` · ${place} of ${later.length}` : ''}`}
                      {state && <span className="agt-queued-state"> · {state}</span>}
                    </span>
                  </div>
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
