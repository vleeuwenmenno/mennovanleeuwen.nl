import { useEffect, useState } from 'react'
import type { ProgressRow, Visual } from './spec.ts'

// Progress: values measured against a limit or goal (budgets, quotas, savings, storage, habits).
// Each row is a label with an optional picture, a bar filled value/max and the numbers. The bar
// turns yellow near the limit and red past it; the limit line sits inside the bar when it overflows.

type P = Extract<Visual, { type: 'progress' }>

/** Pictures that came back missing, so they are not asked for again on every render. */
const missing = new Set<string>()
const pictureUrl = (key: string) => (key.startsWith('image:') ? `/api/agents/images/${encodeURIComponent(key.slice(6))}` : `/api/agents/icons/${encodeURIComponent(key)}`)

function PIcon({ it, size = 18 }: { it: ProgressRow; size?: number }) {
  const keys = [it.image && `image:${it.image}`, it.icon].filter((k): k is string => !!k)
  const first = () => keys.find((k) => !missing.has(k))
  const [key, setKey] = useState(first)
  useEffect(() => setKey(first()), [it.image, it.icon])
  if (key)
    return (
      <img
        className="vis-img"
        src={pictureUrl(key)}
        width={size}
        height={size}
        alt={it.label}
        loading="lazy"
        draggable={false}
        onError={() => {
          missing.add(key)
          setKey(first())
        }}
      />
    )
  if (it.emoji)
    return (
      <span className="vis-emoji" style={{ fontSize: Math.round(size * 0.82), width: size, height: size }} aria-hidden>
        {it.emoji}
      </span>
    )
  if (!it.icon && !it.image) return null
  const letter = [...it.label.trim()][0]?.toUpperCase() ?? '?'
  return (
    <span className="vis-letter" style={{ width: size, height: size, fontSize: Math.round(size * 0.55), ['--hue' as string]: 'var(--accent)' }} aria-hidden>
      {letter}
    </span>
  )
}

const nf = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 })
const suffixUnit = (u: string) => u === '%' || /^\p{L}/u.test(u)
/** "€81.99", "75%", "12 GB", "10 h"; no unit is the bare number. */
function withUnit(n: number, unit?: string) {
  if (!unit) return nf(n)
  if (unit === '%') return `${nf(n)}%`
  return suffixUnit(unit) ? `${nf(n)} ${unit}` : `${unit}${nf(n)}`
}
const toneOf = (value: number, max: number) => (value > max ? 'over' : value / max >= 0.75 ? 'near' : 'ok')

function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  const scale = Math.max(max, value) || 1
  const fill = Math.min(100, (value / scale) * 100)
  const goal = (max / scale) * 100
  const over = value > max
  return (
    <div className={`vis-prog-track is-${toneOf(value, max)}`} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <span className={`vis-prog-fill is-${toneOf(value, max)}`} style={{ width: `${fill}%` }} />
      {over && <span className="vis-prog-goal" style={{ left: `${goal}%` }} aria-hidden />}
    </div>
  )
}

function ProgressTable({ v, total }: { v: P; total: { value: number; max: number } | null }) {
  return (
    <div className="vis-table md-table">
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th style={{ textAlign: 'right' }}>Value</th>
            <th style={{ textAlign: 'right' }}>Limit</th>
            <th style={{ textAlign: 'right' }}>Left</th>
          </tr>
        </thead>
        <tbody>
          {v.items.map((it, i) => {
            const left = it.max - it.value
            return (
              <tr key={i}>
                <td>{it.label}</td>
                <td style={{ textAlign: 'right' }}>{withUnit(it.value, v.unit)}</td>
                <td style={{ textAlign: 'right' }}>{withUnit(it.max, v.unit)}</td>
                <td style={{ textAlign: 'right' }}>{left >= 0 ? withUnit(left, v.unit) : `${withUnit(-left, v.unit)} over`}</td>
              </tr>
            )
          })}
          {total && (
            <tr>
              <th>Total</th>
              <th style={{ textAlign: 'right' }}>{withUnit(total.value, v.unit)}</th>
              <th style={{ textAlign: 'right' }}>{withUnit(total.max, v.unit)}</th>
              <th style={{ textAlign: 'right' }}>{total.max >= total.value ? withUnit(total.max - total.value, v.unit) : `${withUnit(total.value - total.max, v.unit)} over`}</th>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

export function ProgressView({ v }: { v: P }) {
  const [asTable, setAsTable] = useState(false)
  const total = v.total && v.items.length > 1 ? { value: v.items.reduce((a, it) => a + it.value, 0), max: v.items.reduce((a, it) => a + it.max, 0) } : null
  return (
    <div className="vis-progress">
      {asTable ? (
        <ProgressTable v={v} total={total} />
      ) : (
        <ul className="vis-prog-list">
          {v.items.map((it, i) => {
            const left = it.max - it.value
            const detail = left >= 0 ? `${withUnit(left, v.unit)} left` : `${withUnit(-left, v.unit)} over`
            return (
              <li key={i} className={`vis-prog-row is-${toneOf(it.value, it.max)}`}>
                <div className="vis-prog-head">
                  <span className="vis-prog-name">
                    <PIcon it={it} />
                    <span>{it.label}</span>
                  </span>
                  <span className="vis-prog-text">
                    {withUnit(it.value, v.unit)} / {withUnit(it.max, v.unit)} · {detail}
                  </span>
                </div>
                <Bar value={it.value} max={it.max} label={`${it.label}: ${withUnit(it.value, v.unit)} of ${withUnit(it.max, v.unit)}`} />
              </li>
            )
          })}
          {total && (
            <li className={`vis-prog-row is-total is-${toneOf(total.value, total.max)}`}>
              <div className="vis-prog-head">
                <span className="vis-prog-name">Total</span>
                <span className="vis-prog-text">
                  {withUnit(total.value, v.unit)} / {withUnit(total.max, v.unit)} ·{' '}
                  {total.max >= total.value ? `${withUnit(total.max - total.value, v.unit)} left` : `${withUnit(total.value - total.max, v.unit)} over`}
                </span>
              </div>
              <Bar value={total.value} max={total.max} label={`Total: ${withUnit(total.value, v.unit)} of ${withUnit(total.max, v.unit)}`} />
            </li>
          )}
        </ul>
      )}
      <button type="button" className="vis-chart-toggle" onClick={() => setAsTable(!asTable)} aria-pressed={asTable}>
        {asTable ? 'Chart' : 'Table'}
      </button>
    </div>
  )
}
