import { useMemo, useState } from 'react'
import type { CalendarDay, CalendarHue, CalendarMonth, Visual } from './spec.ts'
import './calendar.css'

// A month grid with marked days: spending per day, habit streaks, bills due, a workout log.
// Numeric values tint the cell on a sequential scale of the accent (or the day's named theme
// colour); marks sit centred; labels are the tooltip and, once tapped, a line under the grid.
// Colours come from the theme's variables only, through color-mix, so themes and accents follow.

const HUE_VARS: Record<CalendarHue, string> = {
  accent: '--accent',
  red: '--red',
  orange: '--orange',
  yellow: '--yellow',
  green: '--green',
  cyan: '--cyan',
  blue: '--blue',
  magenta: '--magenta',
}

const MONTH_LABELS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS_SUN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEKDAYS_MON = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const pad2 = (n: number) => String(n).padStart(2, '0')
const isoOf = (y: number, m: number, d: number) => `${y}-${pad2(m + 1)}-${pad2(d)}`

/** A number that fits a small day cell: 42.5, 3, 1.2k. */
function cellValue(n: number): string {
  const a = Math.abs(n)
  if (a >= 1e6) return `${+(n / 1e6).toFixed(1)}M`
  if (a >= 1e4) return `${+(n / 1e3).toFixed(1)}k`
  return String(+n.toFixed(2))
}

/** The full value for the tooltip and the detail line. */
const fullValue = (n: number, unit?: string) => `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ''}`

function MonthGrid({
  m,
  weekStart,
  unit,
  picked,
  onPick,
}: {
  m: CalendarMonth
  weekStart: 0 | 1
  unit?: string
  picked: string | null
  onPick: (date: string) => void
}) {
  const byDate = useMemo(() => new Map(m.days.map((d) => [d.date, d])), [m])
  const maxAbs = useMemo(() => Math.max(0, ...m.days.map((d) => (d.value !== undefined ? Math.abs(d.value) : 0))), [m])
  const now = new Date()
  const today = isoOf(now.getFullYear(), now.getMonth(), now.getDate())
  const monthName = `${MONTH_LABELS[m.month]} ${m.year}`
  const first = new Date(m.year, m.month, 1).getDay()
  const offset = weekStart === 1 ? (first + 6) % 7 : first
  const total = new Date(m.year, m.month + 1, 0).getDate()
  const weekdays = weekStart === 1 ? WEEKDAYS_MON : WEEKDAYS_SUN
  const chosen = picked ? byDate.get(picked) : undefined
  const chosenDay = picked ? Number(picked.slice(8, 10)) : 0

  const cell = (d: number) => {
    const iso = isoOf(m.year, m.month, d)
    return { d, iso, day: byDate.get(iso) as CalendarDay | undefined }
  }

  const tip = (d: number, day?: CalendarDay) =>
    [`${d} ${MONTH_LABELS[m.month]}`, day?.label, day?.value !== undefined ? fullValue(day.value, unit) : undefined, day?.mark]
      .filter(Boolean)
      .join(' · ')

  return (
    <div className="vis-cal-month">
      <div className="vis-cal-head">
        <strong>{m.title ?? monthName}</strong>
        {m.title && <span className="vis-cal-monthname">{monthName}</span>}
        {unit && <span className="vis-cal-unit">{unit}</span>}
      </div>
      <div className="vis-cal-grid" role="grid" aria-label={m.title ? `${m.title} — ${monthName}` : monthName}>
        {weekdays.map((w) => (
          <span key={w} className="vis-cal-wd" aria-hidden>
            {w}
          </span>
        ))}
        {Array.from({ length: offset }, (_, i) => (
          <span key={`b${i}`} className="vis-cal-cell is-empty" aria-hidden />
        ))}
        {Array.from({ length: total }, (_, i) => {
          const { d, iso, day } = cell(i + 1)
          const isToday = iso === today
          const isPicked = picked === iso
          const hue = HUE_VARS[day?.color ?? 'accent']
          const t = day?.value !== undefined && maxAbs > 0 ? Math.min(1, Math.abs(day.value) / maxAbs) : 0
          const style = day
            ? {
                ['--cal-hue' as string]: `var(${hue})`,
                ...(day.value !== undefined
                  ? { background: `color-mix(in srgb, var(${hue}) ${Math.round(14 + t * 58)}%, var(--bg-light))` }
                  : day.color
                    ? { background: `color-mix(in srgb, var(${hue}) 16%, var(--bg-light))` }
                    : {}),
              }
            : undefined
          const cls = `vis-cal-cell${isToday ? ' is-today' : ''}${isPicked ? ' is-picked' : ''}${day ? ' has-day' : ''}`
          const inner = (
            <>
              <span className="vis-cal-daynum">{d}</span>
              {day && (
                <span className="vis-cal-body">
                  {day.mark && <span className="vis-cal-mark">{day.mark}</span>}
                  {day.value !== undefined && <span className="vis-cal-val">{cellValue(day.value)}</span>}
                  {!day.mark && day.value === undefined && <span className="vis-cal-dot" />}
                </span>
              )}
            </>
          )
          return day ? (
            <button
              key={iso}
              type="button"
              className={cls}
              style={style}
              title={tip(d, day)}
              aria-label={tip(d, day)}
              aria-pressed={isPicked}
              onClick={() => onPick(iso)}
            >
              {inner}
            </button>
          ) : (
            <span key={iso} className={cls} style={style} title={isToday ? `${d} ${MONTH_LABELS[m.month]} — today` : undefined}>
              {inner}
            </span>
          )
        })}
      </div>
      {chosen && (
        <p className="vis-cal-detail" role="status">
          <strong>
            {chosenDay} {MONTH_LABELS[m.month]}
          </strong>
          {chosen.mark && <span className="vis-cal-detail-mark">{chosen.mark}</span>}
          {chosen.value !== undefined && <span>{fullValue(chosen.value, unit)}</span>}
          {chosen.label && <span>{chosen.label}</span>}
        </p>
      )}
    </div>
  )
}

export function CalendarView({ v }: { v: Extract<Visual, { type: 'calendar' }> }) {
  const [picked, setPicked] = useState<{ mi: number; date: string } | null>(null)
  return (
    <div className="vis-calendars">
      {v.months.map((m, mi) => (
        <MonthGrid
          key={`${m.year}-${m.month}`}
          m={m}
          weekStart={v.weekStart}
          unit={v.unit}
          picked={picked?.mi === mi ? picked.date : null}
          onPick={(date) => setPicked((p) => (p && p.mi === mi && p.date === date ? null : { mi, date }))}
        />
      ))}
    </div>
  )
}
