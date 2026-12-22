// Where the answering model changes in a thread, for the divider the window, the Agents page, the
// terminal's agents command and shared pages draw. It is worked out from what actually answered
// (each reply's saved stats), never from what a thread is set to, so it stays right after a reload,
// Retry, Rewind or a compaction. A reply saved without that (from before stats were kept, or cut
// short by a restart) says nothing: a change seen across one names the new model only.

export type AnsweredBy = { model: string; effort?: string; /** It stood in for this one, which could not be reached */ insteadOf?: string }
export type SwitchRow = { id: number; role: string; content?: string; thinking?: string; answeredBy?: AnsweredBy | null }
/**
 * `from`: the model before, or null when a reply in between does not say what wrote it. `pending`:
 * the new model is on it, and nothing of its reply is in yet.
 */
export type ModelSwitch = { to: AnsweredBy; from: AnsweredBy | null; pending?: boolean; /** The change is a backup taking over */ backup?: boolean }

/**
 * The switches, by the id of the message the divider goes before: your message when the model
 * changed between two turns, else the reply itself. `before`: the model of the last reply ahead of
 * `rows` (a thread read from its end). `running`: the model of the turn going now, which counts for
 * your last message while nothing it wrote is saved yet; `writing`: its text is coming in.
 */
export function modelSwitches(rows: SwitchRow[], o: { before?: AnsweredBy | null; running?: AnsweredBy | null; writing?: boolean } = {}): Map<number, ModelSwitch> {
  const out = new Map<number, ModelSwitch>()
  let last = o.before ?? null
  let unknown = false
  // Your message that no reply has followed yet: a change at the start of a turn goes above it.
  let turn: number | null = null
  const saw = (by: AnsweredBy, at: number, pending = false) => {
    // A backup standing in is said where it takes over, also as the first reply there is.
    if (by.insteadOf && !(last?.insteadOf && last.model === by.model)) out.set(at, { to: by, from: { model: by.insteadOf }, backup: true })
    else if (last && by.model !== last.model) out.set(at, { to: by, from: unknown ? null : last, ...(pending ? { pending } : {}) })
    last = by
    unknown = false
  }
  for (const m of rows) {
    if (m.role === 'user') turn = m.id
    else if (m.role === 'assistant') {
      if (m.answeredBy) saw(m.answeredBy, turn ?? m.id)
      // A picture job run from a button is saved as a reply with only its call: no model wrote it.
      else if (m.content?.trim() || m.thinking?.trim()) unknown = true
      else continue
      turn = null
    }
  }
  if (o.running && turn !== null) saw(o.running, turn, !o.writing)
  return out
}

/** The last reply that says what wrote it. */
export function lastAnswered(rows: SwitchRow[], before: AnsweredBy | null = null): AnsweredBy | null {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].role === 'assistant' && rows[i].answeredBy) return rows[i].answeredBy!
  return before
}

/**
 * The model the next message will use, when that is news: something is running or waiting to be
 * sent, and the thread is set to another model than what is answering (or answered last).
 */
export function pendingModel(o: { set: string; busy: boolean; answering: string | null; last: AnsweredBy | null }): { next: string; current: string } | null {
  const current = o.answering ?? o.last?.model ?? null
  return o.busy && current && o.set && current !== o.set ? { next: o.set, current } : null
}
