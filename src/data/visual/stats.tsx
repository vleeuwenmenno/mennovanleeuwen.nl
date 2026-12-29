import type { Stat, Visual } from './spec.ts'

// Stats: a row of KPI tiles with a big value, an optional change (an arrow coloured by whether
// the direction is good), a tiny sparkline and a note. Drawn in HTML + a little inline SVG
// coloured through the theme's CSS variables (visual.css, "Stats" section).

/** A tiny line + area sparkline over the tile's trend numbers (viewBox 56 × 18 by default). */
export function Sparkline({ points, width = 56, height = 18, className = 'vis-stat-spark' }: { points: number[]; width?: number; height?: number; className?: string }) {
  const W = width
  const H = height
  const pad = 2
  const min = Math.min(...points)
  const max = Math.max(...points)
  const span = max - min
  const xy = points.map((p, i) => {
    const x = pad + (i / (points.length - 1)) * (W - pad * 2)
    const y = span === 0 ? H / 2 : H - pad - ((p - min) / span) * (H - pad * 2)
    return `${x.toFixed(1)} ${y.toFixed(1)}`
  })
  const line = xy.map((p, i) => `${i ? 'L' : 'M'}${p}`).join(' ')
  const area = `${line} L${(W - pad).toFixed(1)} ${H - pad} L${pad} ${H - pad} Z`
  return (
    <svg className={className} viewBox={`0 0 ${W} ${H}`} width={W} height={H} preserveAspectRatio="none" aria-hidden focusable="false">
      <path className="vis-stat-area" d={area} />
      <path className="vis-stat-line" d={line} />
    </svg>
  )
}

/**
 * How many columns `n` tiles go in at full width, so the last row is not nearly empty: up to four
 * in one row, then rows of three or four (6 as 3 + 3, 7 as 4 + 3).
 */
export const balancedCols = (n: number) => (n <= 4 ? Math.max(1, n) : n <= 6 || n === 9 ? 3 : 4)

/** One change's colour class: green when the direction is the good one, red when it is not. */
function tone(s: Stat): 'is-good' | 'is-bad' | 'is-neutral' {
  if (!s.dir || s.good === 'none') return 'is-neutral'
  return s.dir === s.good ? 'is-good' : 'is-bad'
}

export function StatsView({ v }: { v: Extract<Visual, { type: 'stats' }> }) {
  return (
    <div className="vis-stats" style={{ ['--stat-cols' as string]: balancedCols(v.stats.length) }}>
      {v.stats.map((s, i) => {
        const cls = tone(s)
        return (
          <div key={i} className="vis-stat">
            {s.label && <span className="vis-stat-label">{s.label}</span>}
            <div className="vis-stat-row">
              <span className="vis-stat-value">{s.value}</span>
              {s.change && (
                <span className={`vis-stat-change ${cls}`}>
                  {s.dir === 'up' && <span aria-hidden>▲</span>}
                  {s.dir === 'down' && <span aria-hidden>▼</span>}
                  {s.dir && <span className="vis-sr-only">{s.dir === 'up' ? 'up ' : 'down '}</span>}
                  {s.change}
                </span>
              )}
            </div>
            {s.trend && s.trend.length > 1 && <Sparkline points={s.trend} />}
            {s.note && <span className="vis-stat-note">{s.note}</span>}
          </div>
        )
      })}
    </div>
  )
}
