import { useState, type ComponentType } from 'react'
import { sharePct, withUnit, type VItem, type Visual } from './spec.ts'
import { hueAt } from './hues.ts'
import { TableToggle } from './TableToggle.tsx'

// Breakdown: the parts of one whole. One stacked bar, then a row per part with its colour, name,
// amount and share, in the order given. What the parts leave of the total is a muted last part;
// parts past the total scale the bar to their sum, with a line where the total sits.

type B = Extract<Visual, { type: 'breakdown' }>
type Picture = ComponentType<{ it: VItem; size: number; letter?: boolean }>

function BreakdownTable({ v }: { v: B }) {
  const right = { textAlign: 'right' as const }
  const row = (key: string | number, label: string, value: number, cls?: string) => (
    <tr key={key} className={cls}>
      <td>{label}</td>
      <td style={right}>{withUnit(value, v.unit)}</td>
      <td style={right}>{sharePct(value, v.total)}</td>
    </tr>
  )
  return (
    <div className="vis-table md-table">
      <table>
        <thead>
          <tr>
            <th>Part</th>
            <th style={right}>Amount</th>
            <th style={right}>Share</th>
          </tr>
        </thead>
        <tbody>
          {v.items.map((it, i) => row(i, it.label, it.value))}
          {v.rest && row('rest', v.rest.label, v.rest.value)}
          {v.over && row('over', 'Over the total', v.over)}
          {row('total', 'Total', v.total, 'is-total')}
        </tbody>
      </table>
    </div>
  )
}

export function BreakdownView({ v, Picture }: { v: B; Picture: Picture }) {
  const [asTable, setAsTable] = useState(false)
  const row = (key: string | number, it: VItem, value: number, cls = '', colour?: string) => (
    <li key={key} className={`vis-bd-row ${cls}`}>
      <span className="vis-swatch" style={{ background: colour }} aria-hidden />
      <span className="vis-bd-label">
        <Picture it={it} size={18} letter={false} />
        <span>
          {it.label}
          {it.note && <span className="vis-row-note">{it.note}</span>}
        </span>
      </span>
      <span className="vis-bd-amount">{withUnit(value, v.unit)}</span>
      <span className="vis-bd-pct">{sharePct(value, v.total)}</span>
    </li>
  )
  return (
    <div className="vis-bd">
      {asTable ? (
        <BreakdownTable v={v} />
      ) : (
        <>
          <div className="vis-bd-bar" aria-hidden>
            {v.items.map((it, i) => it.value > 0 && <span key={i} className="vis-bd-part" style={{ flexGrow: it.value, background: hueAt(i) }} title={`${it.label}: ${withUnit(it.value, v.unit)} (${sharePct(it.value, v.total)})`} />)}
            {v.rest && <span className="vis-bd-part is-rest" style={{ flexGrow: v.rest.value }} title={`${v.rest.label}: ${withUnit(v.rest.value, v.unit)} (${sharePct(v.rest.value, v.total)})`} />}
            {v.over && <span className="vis-bd-limit" style={{ left: `${(v.total / v.sum) * 100}%` }} />}
          </div>
          <ul className="vis-bd-list">
            {v.items.map((it, i) => row(i, it, it.value, '', hueAt(i)))}
            {v.rest && row('rest', { label: v.rest.label }, v.rest.value, 'is-rest')}
            {v.over && row('over', { label: 'Over the total' }, v.over, 'is-over')}
            {row('total', { label: 'Total' }, v.total, 'is-total')}
          </ul>
        </>
      )}
      <TableToggle on={asTable} set={setAsTable} />
    </div>
  )
}
