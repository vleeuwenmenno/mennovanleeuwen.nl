// Compare: this period vs last (or A vs B) per category. Each row has two thin bars on one
// shared scale (a muted, b accent) and the change written out, coloured by the "good" direction.
// A table toggle shows the same rows as numbers.

import { useState } from 'react'
import { compareChange, fmtCompare, type CompareRow, type Visual } from './spec.ts'

type CompareVisual = Extract<Visual, { type: 'compare' }>

const empty = (n: number | null) => n === null || n === 0

function CompareRowView({ row, max, nameA, nameB, unit, good }: { row: CompareRow; max: number; nameA: string; nameB: string; unit?: string; good?: 'up' | 'down' }) {
  const change = compareChange(row, unit, good)
  const width = (n: number | null) => (empty(n) ? 0 : Math.max(1, (Math.abs(n!) / max) * 100))
  return (
    <li className="vis-cmp-row">
      <span className="vis-cmp-label">{row.label}</span>
      <span className="vis-cmp-bars" aria-hidden>
        <span className="vis-cmp-track">
          <span className={`vis-cmp-fill is-a ${empty(row.a) ? 'is-empty' : ''}`} style={{ width: `${width(row.a)}%` }} title={`${nameA}: ${row.a === null ? '–' : fmtCompare(row.a, unit)}`} />
        </span>
        <span className="vis-cmp-track">
          <span className={`vis-cmp-fill is-b ${empty(row.b) ? 'is-empty' : ''}`} style={{ width: `${width(row.b)}%` }} title={`${nameB}: ${row.b === null ? '–' : fmtCompare(row.b, unit)}`} />
        </span>
      </span>
      <span className={`vis-cmp-change is-${change.tone}`}>{change.text}</span>
    </li>
  )
}

function CompareTable({ v }: { v: CompareVisual }) {
  const nameA = v.a || 'Before'
  const nameB = v.b || 'After'
  return (
    <div className="vis-table md-table">
      <table>
        <thead>
          <tr>
            <th>{v.title ?? ''}</th>
            <th style={{ textAlign: 'right' }}>{nameA}</th>
            <th style={{ textAlign: 'right' }}>{nameB}</th>
            <th style={{ textAlign: 'right' }}>Change</th>
          </tr>
        </thead>
        <tbody>
          {v.items.map((r, i) => {
            const change = compareChange(r, v.unit, v.good)
            return (
              <tr key={i}>
                <td>{r.label}</td>
                <td style={{ textAlign: 'right' }}>{r.a === null ? '–' : fmtCompare(r.a, v.unit)}</td>
                <td style={{ textAlign: 'right' }}>{r.b === null ? '–' : fmtCompare(r.b, v.unit)}</td>
                <td style={{ textAlign: 'right' }} className={`vis-cmp-change is-${change.tone}`}>
                  {change.text}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function CompareView({ v }: { v: CompareVisual }) {
  const [asTable, setAsTable] = useState(false)
  const nameA = v.a || 'Before'
  const nameB = v.b || 'After'
  const values = v.items.flatMap((r) => [r.a, r.b]).filter((n): n is number => n !== null && n !== 0)
  const max = Math.max(0, ...values.map((n) => Math.abs(n))) || 1
  return (
    <div className="vis-cmp">
      {asTable ? (
        <CompareTable v={v} />
      ) : (
        <>
          <ul className="vis-legend vis-cmp-legend">
            <li>
              <span className="vis-swatch is-a" />
              {nameA}
            </li>
            <li>
              <span className="vis-swatch is-b" />
              {nameB}
            </li>
          </ul>
          <ul className="vis-cmp-list">
            {v.items.map((r, i) => (
              <CompareRowView key={i} row={r} max={max} nameA={nameA} nameB={nameB} unit={v.unit} good={v.good} />
            ))}
          </ul>
        </>
      )}
      <button type="button" className="vis-chart-toggle" onClick={() => setAsTable(!asTable)} aria-pressed={asTable}>
        {asTable ? 'Compare' : 'Table'}
      </button>
    </div>
  )
}
