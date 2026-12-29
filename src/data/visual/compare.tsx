// Compare: this period vs last (or A vs B) per category, or up to eight named periods. Two sides are
// two thin bars per row on one shared scale (a muted, b accent), the numbers and the change. More
// periods are columns of numbers with a thin bar under each, and the last change at the end. The
// change is coloured by the "good" direction. A table toggle shows the same rows as numbers.

import { useState } from 'react'
import { compareChange, compareStep, fmtCompare, type CompareRow, type Visual } from './spec.ts'
import { TableToggle } from './TableToggle.tsx'

type CompareVisual = Extract<Visual, { type: 'compare' }>

const show = (n: number | null, unit?: string) => (n === null ? '–' : fmtCompare(n, unit))

function Bar({ n, max, side, title }: { n: number | null; max: number; side: 'a' | 'b'; title?: string }) {
  return (
    <span className="vis-cmp-track">
      <span className={`vis-cmp-fill is-${side} ${n ? '' : 'is-empty'}`} style={{ width: `${n ? Math.max(1, (Math.abs(n) / max) * 100) : 0}%` }} title={title} />
    </span>
  )
}

function CompareRowView({ row, max, nameA, nameB, v }: { row: CompareRow; max: number; nameA: string; nameB: string; v: CompareVisual }) {
  const change = compareChange(row, v.unit, v.good)
  return (
    <li className={`vis-cmp-row ${row.total ? 'is-total' : ''}`}>
      <span className="vis-cmp-label">{row.label}</span>
      <span className="vis-cmp-bars" aria-hidden>
        <Bar n={row.a} max={max} side="a" title={`${nameA}: ${show(row.a, v.unit)}`} />
        <Bar n={row.b} max={max} side="b" title={`${nameB}: ${show(row.b, v.unit)}`} />
      </span>
      <span className="vis-cmp-values">{change.values}</span>
      <span className={`vis-cmp-change is-${change.tone}`}>{change.change}</span>
    </li>
  )
}

function CompareTable({ v, columns }: { v: CompareVisual; columns: string[] }) {
  const right = { textAlign: 'right' as const }
  return (
    <div className="vis-table md-table">
      <table>
        <thead>
          <tr>
            <th>{v.title ?? ''}</th>
            {columns.map((c, i) => (
              <th key={i} style={right}>
                {c}
              </th>
            ))}
            <th style={right}>Change</th>
          </tr>
        </thead>
        <tbody>
          {v.items.map((r, i) => {
            const step = compareStep(r, v.unit, v.good)
            const change = v.columns ? { tone: step.tone, change: [step.diff, step.pct].filter(Boolean).join(', ') } : compareChange(r, v.unit, v.good)
            return (
              <tr key={i} className={r.total ? 'is-total' : undefined}>
                <td>{r.label}</td>
                {(r.values ?? [r.a, r.b]).map((n, j) => (
                  <td key={j} style={right}>
                    {show(n, v.unit)}
                  </td>
                ))}
                <td style={right} className={`vis-cmp-change is-${change.tone}`}>
                  {change.change}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** Three or more periods: a grid that keeps its columns aligned, and scrolls sideways past the width. */
function Periods({ v, columns, max }: { v: CompareVisual; columns: string[]; max: number }) {
  return (
    <div className="vis-cmp-scroll">
      <div className="vis-cmp-periods" role="table" aria-label={v.title ?? 'Comparison'} style={{ ['--n' as string]: columns.length }}>
        <div className="vis-cmp-line is-head" role="row">
          <span className="vis-cmp-label" role="columnheader">
            <span className="vis-sr-only">Item</span>
          </span>
          {columns.map((c, i) => (
            <span key={i} className="vis-cmp-cell" role="columnheader">
              {c}
            </span>
          ))}
          <span className="vis-cmp-step" role="columnheader" title={`${columns[columns.length - 1]} against ${columns[columns.length - 2]}`}>
            Change
          </span>
        </div>
        {v.items.map((r, i) => {
          const step = compareStep(r, v.unit, v.good)
          return (
            <div key={i} className={`vis-cmp-line ${r.total ? 'is-total' : ''}`} role="row">
              <span className="vis-cmp-label" role="rowheader">
                {r.label}
              </span>
              {r.values!.map((n, j) => (
                <span key={j} className="vis-cmp-cell" role="cell">
                  {show(n, v.unit)}
                  <Bar n={n} max={max} side={j === columns.length - 1 ? 'b' : 'a'} />
                </span>
              ))}
              <span className={`vis-cmp-step is-${step.tone}`} role="cell">
                {step.diff}
                {step.pct && <small>{step.pct}</small>}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function CompareView({ v }: { v: CompareVisual }) {
  const [asTable, setAsTable] = useState(false)
  const nameA = v.a || 'Before'
  const nameB = v.b || 'After'
  const max = Math.max(0, ...v.items.flatMap((r) => r.values ?? [r.a, r.b]).map((n) => Math.abs(n ?? 0))) || 1
  return (
    <div className="vis-cmp">
      {asTable ? (
        <CompareTable v={v} columns={v.columns ?? [nameA, nameB]} />
      ) : v.columns ? (
        <Periods v={v} columns={v.columns} max={max} />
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
              <CompareRowView key={i} row={r} max={max} nameA={nameA} nameB={nameB} v={v} />
            ))}
          </ul>
        </>
      )}
      <TableToggle on={asTable} set={setAsTable} picture="Compare" />
    </div>
  )
}
