// The `heatmap` kind of visual block (spec.ts): a number per row × column, drawn as a
// colour-coded grid. Backgrounds are color-mix()d from the theme's accent (or green/red for
// diverging) and the panel colour; the value text picks the more readable of the theme's bg and
// fg-bright for the mixed colour, so it holds in light and dark themes.

import { useLayoutEffect, useState } from 'react'
import type { Visual } from './spec.ts'
import { useTheme } from '../../os/theme'
import './heatmap.css'

type V = Extract<Visual, { type: 'heatmap' }>
type RGB = [number, number, number]
type Colours = { accent: RGB; green: RGB; red: RGB; panel: RGB; bg: RGB; fg: RGB }

function parseColour(raw: string): RGB | null {
  const s = raw.trim()
  let m = /^#([0-9a-f]{3,8})$/i.exec(s)
  if (m) {
    let h = m[1]
    if (h.length === 3 || h.length === 4) h = [...h.slice(0, 3)].map((ch) => ch + ch).join('')
    if (h.length < 6) return null
    const n = parseInt(h.slice(0, 6), 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(s)
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])]
  return null
}

function luminance(c: RGB) {
  const ch = c.map((v) => {
    const x = v / 255
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
}

function contrast(a: number, b: number) {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [0, 1, 2].map((i) => a[i] * t + b[i] * (1 - t)) as RGB
}

/** The theme's colours, re-read whenever the theme or the accent changes. */
function useHeatColours(): Colours | null {
  const theme = useTheme()
  const key = `${theme.mode}${theme.name}${theme.accent}`
  const [colours, setColours] = useState<Colours | null>(null)
  useLayoutEffect(() => {
    const s = getComputedStyle(document.documentElement)
    const get = (name: string) => parseColour(s.getPropertyValue(name))
    const accent = get('--accent')
    const green = get('--green')
    const red = get('--red')
    const panel = get('--bg-light')
    const bg = get('--bg')
    const fg = get('--fg-bright')
    setColours(accent && green && red && panel && bg && fg ? { accent, green, red, panel, bg, fg } : null)
  }, [key])
  return colours
}

const CURRENCY = /^[€$£¥₹]$/

/** "€12" for a currency symbol, "12 kg" for other units. */
function withUnit(n: number, unit?: string) {
  const num = n.toLocaleString(undefined, { maximumFractionDigits: 2 })
  const u = unit?.trim()
  if (!u) return num
  return CURRENCY.test(u) ? `${u}${num}` : `${num} ${u}`
}

function HeatmapTable({ v }: { v: V }) {
  return (
    <div className="vis-table md-table">
      <table>
        <thead>
          <tr>
            <th />
            {v.columns.map((c, j) => (
              <th key={j} style={{ textAlign: 'right' }}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {v.rows.map((r, i) => (
            <tr key={i}>
              <th scope="row">{r}</th>
              {v.columns.map((_, j) => {
                const val = v.values[i]?.[j] ?? null
                return (
                  <td key={j} style={{ textAlign: 'right' }}>
                    {val === null ? '–' : withUnit(val, v.unit)}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function HeatmapView({ v }: { v: V }) {
  const colours = useHeatColours()
  const [asTable, setAsTable] = useState(false)
  const [picked, setPicked] = useState<{ r: number; c: number } | null>(null)
  const nums = v.values.flat().filter((x): x is number => x !== null)
  const lo = Math.min(...nums)
  const hi = Math.max(...nums)
  const diverging = v.scale === 'diverging'
  const mid = v.mid ?? 0
  const extent = Math.max(Math.abs(lo - mid), Math.abs(hi - mid)) || 1
  const pickedValue = picked ? (v.values[picked.r]?.[picked.c] ?? null) : null

  const cellStyle = (val: number, r: number, c: number) => {
    // 0..1 from the scale's low end to its high end.
    let tone: number
    let baseVar: string
    let base: RGB | null = null
    let pct: number
    if (diverging) {
      const signed = (val - mid) / extent
      const negative = signed < 0
      tone = Math.min(1, Math.abs(signed))
      pct = Math.round(tone * 72)
      baseVar = negative ? 'red' : 'green'
      if (colours) base = negative ? colours.red : colours.green
      if (val === mid) {
        baseVar = ''
        pct = 0
      }
    } else {
      tone = hi === lo ? 0.5 : (val - lo) / (hi - lo)
      pct = Math.round(tone * 72)
      baseVar = 'accent'
      if (colours) base = colours.accent
    }
    const background = pct <= 0 || !baseVar ? 'var(--bg-light)' : `color-mix(in srgb, var(--${baseVar}) ${pct}%, var(--bg-light))`
    let color = 'var(--fg-bright)'
    if (colours && pct > 0 && base) {
      const mixed = mixRgb(base, colours.panel, pct / 100)
      const l = luminance(mixed)
      color = contrast(l, luminance(colours.bg)) >= contrast(l, luminance(colours.fg)) ? 'var(--bg)' : 'var(--fg-bright)'
    } else if (pct >= 55) color = 'var(--on-accent)'
    const label = `${v.rows[r]} · ${v.columns[c]}: ${withUnit(val, v.unit)}`
    return { background, color, label }
  }

  return (
    <div className="vis-heat">
      {asTable ? (
        <HeatmapTable v={v} />
      ) : (
        <>
          <div className="vis-heat-scroll">
            <table className="vis-heat-grid">
              <thead>
                <tr>
                  <th className="vis-heat-corner" />
                  {v.columns.map((c, j) => (
                    <th key={j} scope="col" className="vis-heat-col" title={c}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {v.rows.map((r, i) => (
                  <tr key={i}>
                    <th scope="row" className="vis-heat-row" title={r}>
                      {r}
                    </th>
                    {v.columns.map((col, j) => {
                      const val = v.values[i]?.[j] ?? null
                      if (val === null)
                        return (
                          <td key={j} className="vis-heat-td">
                            <span className="vis-heat-null" title={`${r} · ${col}: no data`} aria-label={`${r}, ${col}: no data`} />
                          </td>
                        )
                      const { background, color, label } = cellStyle(val, i, j)
                      const selected = picked?.r === i && picked?.c === j
                      return (
                        <td key={j} className="vis-heat-td">
                          <button
                            type="button"
                            className={`vis-heat-cell ${selected ? 'is-selected' : ''}`}
                            style={{ background, color }}
                            onClick={() => setPicked({ r: i, c: j })}
                            title={label}
                            aria-label={label}
                            aria-pressed={selected}
                          >
                            {withUnit(val, v.unit)}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {picked && (
            <p className="vis-heat-pick" role="status" aria-live="polite">
              <strong>
                {v.rows[picked.r]} · {v.columns[picked.c]}:
              </strong>{' '}
              {pickedValue === null ? 'no data' : withUnit(pickedValue, v.unit)}
            </p>
          )}
          <div className="vis-heat-legend">
            <span>{withUnit(lo, v.unit)}</span>
            <span
              className={`vis-heat-ramp ${diverging ? 'is-diverging' : ''}`}
              title={diverging ? `${withUnit(lo, v.unit)} → ${withUnit(hi, v.unit)} (centred on ${withUnit(mid, v.unit)})` : `${withUnit(lo, v.unit)} → ${withUnit(hi, v.unit)}`}
              aria-hidden
            />
            <span>{withUnit(hi, v.unit)}</span>
          </div>
        </>
      )}
      <button type="button" className="vis-chart-toggle" onClick={() => setAsTable(!asTable)} aria-pressed={asTable}>
        {asTable ? 'Heatmap' : 'Table'}
      </button>
    </div>
  )
}

export default HeatmapView
