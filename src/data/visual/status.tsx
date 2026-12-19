import type { ReactNode } from 'react'
import type { StatusRow, StatusState, VItem, Visual } from './spec.ts'
import './status.css'

// Draws a status board (spec.ts readStatus): rows with a coloured state dot and a visible state
// word, an optional picture, a label and a wrapping note, under a coloured summary that puts the
// worst state first. Sections come from the spec's groups. The state word and glyph mean the
// state is never colour alone.

/** Worst state first. */
const STATE_ORDER: StatusState[] = ['down', 'warn', 'pending', 'info', 'ok', 'off']
const STATE_GLYPH: Record<StatusState, string> = { ok: '✓', warn: '!', down: '✗', info: 'i', off: '–', pending: '…' }
const STATE_WORD: Record<StatusState, string> = { ok: 'ok', warn: 'warning', down: 'down', info: 'info', off: 'off', pending: 'pending' }

type Icon = (props: { it: VItem; size: number }) => ReactNode
const hasPicture = (it: VItem) => !!(it.icon || it.image || it.app || it.emoji)

function summary(items: StatusRow[]) {
  const counts = new Map<StatusState, number>()
  for (const it of items) counts.set(it.state, (counts.get(it.state) ?? 0) + 1)
  return STATE_ORDER.filter((s) => counts.has(s)).map((s) => {
    const n = counts.get(s)!
    const word = s === 'warn' ? (n === 1 ? 'warning' : 'warnings') : STATE_WORD[s]
    return { state: s, text: `${n} ${word}` }
  })
}

function Row({ it, Icon }: { it: StatusRow; Icon: Icon }) {
  return (
    <li className={`vis-status-row is-${it.state}`}>
      <span className="vis-status-dot" aria-hidden />
      {hasPicture(it) && (
        <span className="vis-status-icon">
          <Icon it={it} size={20} />
        </span>
      )}
      <span className="vis-status-body">
        <span className="vis-status-label">
          {it.count !== undefined && it.count !== 1 ? `${it.count}× ` : ''}
          {it.label}
        </span>
        {it.note && <span className="vis-status-note">{it.note}</span>}
      </span>
      <span className="vis-status-state">
        <span className="vis-status-glyph" aria-hidden>
          {STATE_GLYPH[it.state]}
        </span>
        {STATE_WORD[it.state]}
      </span>
    </li>
  )
}

export function StatusView({ v, Icon }: { v: Extract<Visual, { type: 'status' }>; Icon: Icon }) {
  const parts = summary(v.items)
  // Sections in the order the spec's groups list them, ungrouped rows first.
  const sections: { id: string; label?: string; rows: StatusRow[] }[] = []
  const ungrouped = v.items.filter((r) => !r.group)
  if (ungrouped.length) sections.push({ id: '', rows: ungrouped })
  for (const g of v.groups) {
    const rows = v.items.filter((r) => r.group === g.id)
    if (rows.length) sections.push({ id: g.id, label: g.label, rows })
  }
  const known = new Set(v.groups.map((g) => g.id))
  const rest = v.items.filter((r) => r.group && !known.has(r.group))
  if (rest.length) sections.push({ id: '__rest', rows: rest })
  return (
    <div className="vis-status">
      <p className="vis-status-summary">
        {parts.map((p, i) => (
          <span key={p.state}>
            {i > 0 && (
              <span className="vis-status-sep" aria-hidden>
                {' · '}
              </span>
            )}
            <span className={`vis-status-count is-${p.state}`}>{p.text}</span>
          </span>
        ))}
      </p>
      {sections.map((s) => (
        <section key={s.id} className="vis-status-section">
          {s.label && <h5 className="vis-status-group">{s.label}</h5>}
          <ul className="vis-status-rows">
            {s.rows.map((r, i) => (
              <Row key={i} it={r} Icon={Icon} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
