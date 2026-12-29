import { useState, type ComponentType } from 'react'
import { progressState, progressTotal, withUnit, type ProgressRow, type VItem, type Visual } from './spec.ts'
import { TableToggle } from './TableToggle.tsx'

// Progress: values measured against a limit or goal (budgets, quotas, savings, storage, habits).
// Each row is a label with an optional picture, a bar filled value/max and the numbers. Against a
// limit the bar turns yellow near it and red past it; towards a goal it is the accent colour, and
// green once there. The line for the max sits inside the bar when it overflows.

type P = Extract<Visual, { type: 'progress' }>

/** Draws a row's picture (Visual.tsx passes VIcon, so the fallbacks match the other visuals). */
type Picture = ComponentType<{ it: VItem; size: number; letter?: boolean }>

function Row({ it, unit, total = false, Picture }: { it: ProgressRow; unit?: string; total?: boolean; Picture: Picture }) {
  const { value, max } = it
  const { tone, detail } = progressState(value, max, unit, it.goal)
  const scale = Math.max(max, value) || 1
  return (
    <li className={`vis-prog-row is-${tone} ${total ? 'is-total' : ''}`}>
      <div className="vis-prog-head">
        <span className="vis-prog-name">
          <Picture it={it} size={18} letter={false} />
          <span>{it.label}</span>
        </span>
        <span className="vis-prog-text">
          {withUnit(value, unit)} / {withUnit(max, unit)} · {detail}
        </span>
      </div>
      <div className={`vis-prog-track is-${tone}`} role="progressbar" aria-label={`${it.label}: ${withUnit(value, unit)} of ${withUnit(max, unit)}`} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
        <span className={`vis-prog-fill is-${tone}`} style={{ width: `${Math.min(100, (value / scale) * 100)}%` }} />
        {value > max && <span className="vis-prog-goal" style={{ left: `${(max / scale) * 100}%` }} aria-hidden />}
      </div>
    </li>
  )
}

function ProgressTable({ v, rows }: { v: P; rows: ProgressRow[] }) {
  const right = { textAlign: 'right' as const }
  const goals = v.items.filter((it) => it.goal).length
  return (
    <div className="vis-table md-table">
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th style={right}>Value</th>
            <th style={right}>{!goals ? 'Limit' : goals === v.items.length ? 'Goal' : 'Limit or goal'}</th>
            <th style={right}>{goals ? 'Status' : 'Left'}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((it, i) => {
            const state = progressState(it.value, it.max, v.unit, it.goal)
            return (
              <tr key={i} className={i === v.items.length ? 'is-total' : undefined}>
                <td>{it.label}</td>
                <td style={right}>{withUnit(it.value, v.unit)}</td>
                <td style={right}>{withUnit(it.max, v.unit)}</td>
                <td style={right}>{goals ? state.detail : state.cell}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function ProgressView({ v, Picture }: { v: P; Picture: Picture }) {
  const [asTable, setAsTable] = useState(false)
  const total = progressTotal(v)
  const rows: ProgressRow[] = total ? [...v.items, { label: 'Total', ...total }] : v.items
  return (
    <div className="vis-progress">
      {asTable ? (
        <ProgressTable v={v} rows={rows} />
      ) : (
        <ul className="vis-prog-list">
          {rows.map((it, i) => (
            <Row key={i} it={it} unit={v.unit} total={i === v.items.length} Picture={Picture} />
          ))}
        </ul>
      )}
      <TableToggle on={asTable} set={setAsTable} />
    </div>
  )
}
