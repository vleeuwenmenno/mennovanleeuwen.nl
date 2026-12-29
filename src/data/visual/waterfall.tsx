import { useState, type ComponentType } from 'react'
import { signedAmount, withUnit, type VItem, type Visual, type WaterfallRow } from './spec.ts'
import { TableToggle } from './TableToggle.tsx'

// Waterfall: what there was, what came in, what went out and what is left. One row per amount, so it
// also fits a phone: the label, a bar from the balance before to the balance after on one shared
// scale, the signed amount and the running balance. spec.ts has worked the balances out.

type W = Extract<Visual, { type: 'waterfall' }>
type Picture = ComponentType<{ it: VItem; size: number; letter?: boolean }>

const isChange = (r: WaterfallRow) => r.kind === 'change' || r.kind === 'gap'
const look = (r: WaterfallRow) => (r.kind === 'change' ? (r.value < 0 ? 'is-out' : 'is-in') : `is-${r.kind}`)

function WaterfallTable({ v }: { v: W }) {
  const right = { textAlign: 'right' as const }
  return (
    <div className="vis-table md-table">
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th style={right}>Amount</th>
            <th style={right}>Balance</th>
          </tr>
        </thead>
        <tbody>
          {v.rows.map((r, i) => (
            <tr key={i} className={r.kind === 'subtotal' || r.kind === 'end' ? 'is-total' : undefined}>
              <td>{r.label}</td>
              <td style={right}>{isChange(r) ? signedAmount(r.value, v.unit) : ''}</td>
              <td style={right}>{withUnit(r.balance, v.unit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function WaterfallView({ v, Picture }: { v: W; Picture: Picture }) {
  const [asTable, setAsTable] = useState(false)
  const lo = Math.min(0, ...v.rows.map((r) => r.balance))
  const span = Math.max(0, ...v.rows.map((r) => r.balance)) - lo || 1
  const at = (n: number) => ((n - lo) / span) * 100
  return (
    <div className="vis-wf">
      {asTable ? (
        <WaterfallTable v={v} />
      ) : (
        <ul className={`vis-wf-list ${lo < 0 ? 'has-zero' : ''}`} style={{ ['--zero' as string]: `${at(0)}%` }}>
          <li className="vis-wf-row vis-wf-head" aria-hidden>
            <span className="vis-wf-amount">Amount</span>
            <span className="vis-wf-balance">Balance</span>
          </li>
          {v.rows.map((r, i) => {
            const from = isChange(r) ? r.balance - r.value : 0
            const left = at(Math.min(from, r.balance))
            return (
              <li key={i} className={`vis-wf-row ${look(r)}`}>
                <span className="vis-wf-label">
                  <Picture it={r} size={18} letter={false} />
                  <span>
                    {r.label}
                    {r.note && <span className="vis-row-note">{r.note}</span>}
                  </span>
                </span>
                <span className="vis-wf-track" aria-hidden>
                  {r.balance !== from && <span className="vis-wf-fill" style={{ left: `${left}%`, width: `${at(Math.max(from, r.balance)) - left}%` }} />}
                </span>
                <span className="vis-wf-amount">{isChange(r) && signedAmount(r.value, v.unit)}</span>
                <span className="vis-wf-balance">
                  <span className="vis-sr-only">Balance: </span>
                  {withUnit(r.balance, v.unit)}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <TableToggle on={asTable} set={setAsTable} />
    </div>
  )
}
