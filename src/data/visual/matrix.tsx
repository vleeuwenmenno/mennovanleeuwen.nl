import { useLayoutEffect, useRef, useState } from 'react'
import type { MatrixCell, MatrixOption, Visual } from './spec.ts'
import './matrix.css'

// A decision matrix: options as columns (or cards in a narrow container), criteria as rows with
// optional weights, numeric scores as 1–5 dots, yes/no as green ticks and red crosses, short text
// as written. The pick gets the accent colour and a "Best pick" badge. A bare pros/cons list draws
// a two-column card instead.

type MatrixVisual = Extract<Visual, { type: 'matrix' }>

const numText = (n: number) => String(Math.round(n * 100) / 100)

/** The container's width, so a narrow panel switches to cards without asking the window. */
function useBoxWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setW(el.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

/** 1–5 whole numbers as five dots; anything else as the number itself. */
function DotScore({ value }: { value: number }) {
  if (!Number.isInteger(value) || value < 1 || value > 5) return <span className="vis-matrix-num">{numText(value)}</span>
  return (
    <span className="vis-matrix-dots" role="img" aria-label={`${value} out of 5`} title={`${value}/5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={i <= value ? 'is-on' : ''} aria-hidden />
      ))}
    </span>
  )
}

function CellView({ cell }: { cell: MatrixCell | null }) {
  if (!cell) return <span className="vis-muted" title="No score">–</span>
  if (cell.kind === 'num') return <DotScore value={cell.value} />
  if (cell.kind === 'bool')
    return (
      <span className={`vis-matrix-bool ${cell.value ? 'is-yes' : 'is-no'}`} title={cell.value ? 'Yes' : 'No'}>
        <span aria-hidden>{cell.value ? '✓' : '✗'}</span>
        <span className="vis-sr-only">{cell.value ? 'Yes' : 'No'}</span>
      </span>
    )
  return <span className="vis-matrix-text">{cell.text}</span>
}

function OptionName({ op }: { op: MatrixOption }) {
  return (
    <span className="vis-matrix-opt-name">
      {op.emoji && <span aria-hidden>{op.emoji} </span>}
      {op.label}
    </span>
  )
}

function ListBlock({ kind, items }: { kind: 'pros' | 'cons'; items: string[] }) {
  if (!items.length) return null
  return (
    <div className={`vis-matrix-mini is-${kind}`}>
      <h6>{kind === 'pros' ? 'Pros' : 'Cons'}</h6>
      <ul>
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  )
}

function MatrixTable({ v, best }: { v: MatrixVisual; best?: number }) {
  const hasPros = v.options.some((op) => op.pros.length > 0)
  const hasCons = v.options.some((op) => op.cons.length > 0)
  const cls = (oi: number, base: string) => `${base}${oi === best ? ' is-best' : ''}`
  return (
    <div className="vis-matrix-tablewrap">
      <table className="vis-matrix-table">
        <thead>
          <tr>
            <th scope="col" className="vis-matrix-corner" aria-label="Criterion" />
            {v.options.map((op, oi) => (
              <th key={oi} scope="col" className={cls(oi, 'vis-matrix-opt')}>
                <OptionName op={op} />
                {oi === best && <span className="vis-matrix-pick">Best pick</span>}
                {op.note && <span className="vis-matrix-note">{op.note}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {v.criteria.map((cr, ci) => (
            <tr key={ci}>
              <th scope="row" className="vis-matrix-crit">
                <span>{cr.label}</span>
                {cr.weight !== 1 && (
                  <span className="vis-matrix-weight" title={`Weight ${numText(cr.weight)}`}>
                    ×{numText(cr.weight)}
                  </span>
                )}
              </th>
              {v.options.map((_, oi) => (
                <td key={oi} className={cls(oi, 'vis-matrix-score')}>
                  <CellView cell={v.scores[ci]?.[oi] ?? null} />
                </td>
              ))}
            </tr>
          ))}
          {v.totals && (
            <tr className="vis-matrix-total">
              <th scope="row">Total</th>
              {v.options.map((_, oi) => (
                <td key={oi} className={cls(oi, 'vis-matrix-total-cell')}>
                  <strong>{numText(v.totals![oi])}</strong>
                </td>
              ))}
            </tr>
          )}
          {hasPros && (
            <tr className="vis-matrix-pc-row">
              <th scope="row">Pros</th>
              {v.options.map((op, oi) => (
                <td key={oi} className={cls(oi, '')}>
                  {op.pros.length ? (
                    <ul className="vis-matrix-pc-list is-pros">
                      {op.pros.map((x, i) => (
                        <li key={i}>{x}</li>
                      ))}
                    </ul>
                  ) : (
                    <span className="vis-muted">–</span>
                  )}
                </td>
              ))}
            </tr>
          )}
          {hasCons && (
            <tr className="vis-matrix-pc-row">
              <th scope="row">Cons</th>
              {v.options.map((op, oi) => (
                <td key={oi} className={cls(oi, '')}>
                  {op.cons.length ? (
                    <ul className="vis-matrix-pc-list is-cons">
                      {op.cons.map((x, i) => (
                        <li key={i}>{x}</li>
                      ))}
                    </ul>
                  ) : (
                    <span className="vis-muted">–</span>
                  )}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

function MatrixCards({ v, best }: { v: MatrixVisual; best?: number }) {
  const order = v.options.map((_, i) => i)
  // The winner's card comes first; the rest keep their order.
  if (best !== undefined && best >= 0 && best < v.options.length) order.sort((a, b) => (a === best ? -1 : b === best ? 1 : a - b))
  return (
    <div className="vis-matrix-cards">
      {order.map((oi) => {
        const op = v.options[oi]
        return (
          <div key={oi} className={`vis-matrix-card${oi === best ? ' is-best' : ''}`}>
            <div className="vis-matrix-card-head">
              <OptionName op={op} />
              {oi === best && <span className="vis-matrix-pick">Best pick</span>}
            </div>
            {op.note && <p className="vis-matrix-note">{op.note}</p>}
            {v.criteria.length > 0 && (
              <dl className="vis-matrix-list">
                {v.criteria.map((cr, ci) => (
                  <div key={ci}>
                    <dt>
                      {cr.label}
                      {cr.weight !== 1 && (
                        <span className="vis-matrix-weight" title={`Weight ${numText(cr.weight)}`}>
                          ×{numText(cr.weight)}
                        </span>
                      )}
                    </dt>
                    <dd>
                      <CellView cell={v.scores[ci]?.[oi] ?? null} />
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            {v.totals && (
              <p className="vis-matrix-card-total">
                Total: <strong>{numText(v.totals[oi])}</strong>
              </p>
            )}
            <ListBlock kind="pros" items={op.pros} />
            <ListBlock kind="cons" items={op.cons} />
          </div>
        )
      })}
    </div>
  )
}

function ProsCons({ v }: { v: MatrixVisual }) {
  const pros = v.pros ?? []
  const cons = v.cons ?? []
  return (
    <div className="vis-matrix-pc">
      <section className="is-pros">
        <h5>Pros</h5>
        {pros.length ? (
          <ul>
            {pros.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        ) : (
          <p className="vis-muted">None</p>
        )}
      </section>
      <section className="is-cons">
        <h5>Cons</h5>
        {cons.length ? (
          <ul>
            {cons.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        ) : (
          <p className="vis-muted">None</p>
        )}
      </section>
    </div>
  )
}

export function MatrixView({ v }: { v: MatrixVisual }) {
  const [box, width] = useBoxWidth<HTMLDivElement>()
  const best = v.best
  const narrow = width > 0 && width < 560
  return (
    <div className="vis-matrix" ref={box}>
      {v.note && <p className="vis-matrix-note-line">{v.note}</p>}
      {!v.options.length ? <ProsCons v={v} /> : v.criteria.length > 0 && !narrow ? <MatrixTable v={v} best={best} /> : <MatrixCards v={v} best={best} />}
      {best !== undefined && v.options[best] && (
        <p className="vis-matrix-best">
          Best pick: <strong>{v.options[best].label}</strong>
        </p>
      )}
    </div>
  )
}

export default MatrixView
