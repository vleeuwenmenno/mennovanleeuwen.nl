import { useState, type ComponentType } from 'react'
import type { ListRow, VItem, Visual } from './spec.ts'
import { useIsMobile } from '../../os/useIsMobile'
import './checklist.css'

type ListVisual = Extract<Visual, { type: 'list' }>

/** Draws the list's pictures (Visual.tsx passes VIcon, so all picture fallbacks match the rest). */
type Picture = ComponentType<{ it: VItem; size: number; always?: boolean; photo?: boolean }>

/**
 * A list with checkboxes or groups: a "4 of 9 done" header with a progress bar, optional group
 * headings with their own counts, a Hide/Show done toggle and struck-through done rows. Ticking a
 * box changes only what is shown here; the answer and the spec stay as written.
 */
export function ChecklistView({ v, Picture }: { v: ListVisual; Picture: Picture }) {
  const mobile = useIsMobile()
  const size = mobile ? 72 : 104
  const [ticked, setTicked] = useState<Record<number, boolean>>({})
  const [hidden, setHidden] = useState(!!v.hideDone)
  const isDone = (it: ListRow, i: number) => (ticked[i] ?? it.checked) === true
  const boxed = v.items.flatMap((it, i) => (it.checked !== undefined ? [i] : []))
  const doneCount = boxed.filter((i) => isDone(v.items[i], i)).length
  const total = boxed.length
  const anyPicture = v.items.some((it) => it.picture)

  // Rows come grouped already; keep the rendered headings in the same order.
  const groups: { title?: string; rows: { it: ListRow; i: number }[] }[] = []
  v.items.forEach((it, i) => {
    const last = groups[groups.length - 1]
    if (last && last.title === it.group) last.rows.push({ it, i })
    else groups.push({ title: it.group, rows: [{ it, i }] })
  })

  return (
    <div className="vis-checklist">
      {total > 0 && (
        <div className="vis-list-progress">
          <div className="vis-list-progress-head">
            <span className="vis-list-progress-label">
              {doneCount} of {total} done
            </span>
            {doneCount > 0 && (
              <button type="button" className="vis-list-toggle" aria-pressed={hidden} onClick={() => setHidden(!hidden)}>
                {hidden ? 'Show done' : 'Hide done'}
              </button>
            )}
          </div>
          <div className="vis-list-progress-bar" role="progressbar" aria-label={`${doneCount} of ${total} done`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={doneCount}>
            <span style={{ width: `${total ? (doneCount / total) * 100 : 0}%` }} />
          </div>
        </div>
      )}
      {groups.map((g, gi) => {
        const rows = hidden ? g.rows.filter(({ it, i }) => !isDone(it, i)) : g.rows
        if (!rows.length) return null
        const gBoxed = g.rows.filter(({ it }) => it.checked !== undefined)
        const gDone = gBoxed.filter(({ it, i }) => isDone(it, i)).length
        return (
          <div key={gi} className={`vis-list-group ${gi === 0 ? 'is-first' : ''}`}>
            {g.title && (
              <h5 className="vis-list-group-head">
                <span>{g.title}</span>
                {gBoxed.length > 0 && (
                  <span className="vis-list-group-count">
                    {gDone}/{gBoxed.length}
                  </span>
                )}
              </h5>
            )}
            <ol className={`vis-list ${anyPicture ? '' : 'no-pictures'}`}>
              {rows.map(({ it, i }) => {
                const done = isDone(it, i)
                return (
                  <li key={i} className={done ? 'is-done' : ''}>
                    {anyPicture && (
                      <span className="vis-list-pic" style={{ width: size, height: size }}>
                        {it.picture ? <Picture it={it.picture} size={size} photo always /> : null}
                      </span>
                    )}
                    <div className="vis-list-body">
                      <div className="vis-list-head">
                        {it.checked !== undefined && (
                          <input
                            type="checkbox"
                            className="vis-list-check"
                            checked={done}
                            onChange={(e) => setTicked({ ...ticked, [i]: e.currentTarget.checked })}
                            aria-label={`${it.title || `Item ${i + 1}`} done`}
                          />
                        )}
                        <strong className="vis-list-title">
                          {v.numbered ? `${i + 1}. ` : ''}
                          {it.title}
                        </strong>
                        {it.value && <span className="vis-badge">{it.value}</span>}
                      </div>
                      {it.text && <p className="vis-list-text">{it.text}</p>}
                      {it.fields.length > 0 && (
                        <dl className="vis-list-fields">
                          {it.fields.map(([l, val], j) => (
                            <div key={j}>
                              <dt>{l}:</dt>
                              <dd>{val}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                      {it.note && <p className="vis-list-note">{it.note}</p>}
                      {it.tags.length > 0 && (
                        <div className="vis-tags">
                          {it.tags.map((t) => (
                            <span key={t}>{t}</span>
                          ))}
                        </div>
                      )}
                    </div>
                  </li>
                )
              })}
            </ol>
          </div>
        )
      })}
    </div>
  )
}
