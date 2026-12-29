// What a tool call was given and what came back, in rows and tables, for every tool without a view
// of its own. Everything here comes from outside: it is only ever text (and web links), never markup,
// and nothing loads by itself. The reading is in src/data/toolCard.ts; Raw has it all as it was.

import { useId, useMemo, useState } from 'react'
import { accountZone, deviceZone } from '../os/accountZone'
import type { ToolCall } from '../data/agents'
import { clip, columnsOf, compact, fieldsOf, HARD_COLUMNS, HARD_ROWS, isBlock, isEmpty, isLink, isRecord, isTable, leftOut, moreText, nameWords, readAnswer, valueText, type Field } from '../data/toolCard'
import './AgentsToolCall.css'

const FIRST_ROWS = 20
const MAX_TEXT = 20_000

/** One value in a line: a web address as a link, a date in words (as given in its tooltip), the rest as text. */
function Inline({ value, zone, max = 1000 }: { value: unknown; zone: string; max?: number }) {
  if (typeof value === 'string' && isLink(value))
    return (
      <a href={value} target="_blank" rel="noopener noreferrer">
        {value}
      </a>
    )
  const { text, time } = valueText(value, zone)
  return time ? <time dateTime={time} title={time}>{text}</time> : clip(text, max)
}

function Rows({ fields, zone, depth }: { fields: Field[]; zone: string; depth: number }) {
  return (
    <dl className="agt-data">
      {fields.map((f) => (
        <div key={f.key} className={isBlock(f.value) ? 'is-block' : undefined}>
          <dt title={f.key}>{f.label}</dt>
          <dd>
            <Value value={f.value} zone={zone} depth={depth + 1} name={f.label} />
          </dd>
        </div>
      ))}
    </dl>
  )
}

function Fields({ of, zone, depth = 0, tuckAll }: { of: Record<string, unknown>; zone: string; depth?: number; tuckAll?: boolean }) {
  const { main, more, left } = fieldsOf(of, tuckAll)
  if (!main.length && !more.length) return <p className="muted">Nothing in it.</p>
  return (
    <>
      {main.length > 0 && <Rows fields={main} zone={zone} depth={depth} />}
      {more.length > 0 && (
        <details className="agt-data-more">
          <summary>{moreText(more)}</summary>
          <Rows fields={more} zone={zone} depth={depth} />
          {left > 0 && <p className="muted">{leftOut(left, 0, 'field')} in Raw.</p>}
        </details>
      )}
    </>
  )
}

/** The button for the rest of a list or table, and what even that leaves out. */
function Rest({ text, all, onAll }: { text: string; all: boolean; onAll: () => void }) {
  if (!text) return null
  if (all) return <p className="muted">{text} in Raw.</p>
  return (
    <button type="button" className="btn btn-small" onClick={onAll}>
      Show {text}
    </button>
  )
}

function Table({ rows, zone, name }: { rows: Record<string, unknown>[]; zone: string; name: string }) {
  const [all, setAll] = useState(false)
  const { columns, shown } = useMemo(() => columnsOf(rows), [rows])
  const cols = columns.slice(0, all ? HARD_COLUMNS : shown)
  const some = rows.slice(0, all ? HARD_ROWS : FIRST_ROWS)
  if (!cols.length) return <p className="muted">{rows.length} with nothing in {rows.length === 1 ? 'it' : 'them'}.</p>
  return (
    <>
      {/* Focusable, so the keyboard can scroll it sideways. */}
      <div className="agt-data-table" role="region" aria-label={name} tabIndex={0}>
        <table>
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c.key} scope="col" title={c.key}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {some.map((row, i) => (
              <tr key={i}>
                {cols.map((c) => (
                  <td key={c.key}>{Object.hasOwn(row, c.key) && !isEmpty(row[c.key]) && <Inline value={row[c.key]} zone={zone} max={200} />}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Rest text={leftOut(rows.length - some.length, columns.length - cols.length)} all={all} onAll={() => setAll(true)} />
    </>
  )
}

function List({ items, zone }: { items: unknown[]; zone: string }) {
  const [all, setAll] = useState(false)
  const some = items.slice(0, all ? HARD_ROWS : FIRST_ROWS)
  return (
    <>
      <ul className="agt-data-list">
        {some.map((v, i) => (
          <li key={i}>{isEmpty(v) ? '—' : <Inline value={v} zone={zone} />}</li>
        ))}
      </ul>
      <Rest text={leftOut(items.length - some.length, 0, 'item')} all={all} onAll={() => setAll(true)} />
    </>
  )
}

function Value({ value, zone, depth, name }: { value: unknown; zone: string; depth: number; name: string }) {
  if (depth < 3 && isTable(value)) return <Table rows={value} zone={zone} name={name} />
  if (depth < 3 && isRecord(value)) return <Fields of={value} zone={zone} depth={depth} />
  if (Array.isArray(value) && (depth < 3 || !value.some((v) => v && typeof v === 'object'))) return <List items={value} zone={zone} />
  if (typeof value === 'object') return <code className="agt-data-json">{clip(compact(value), 2000)}</code>
  if (typeof value === 'string' && isBlock(value)) return <pre className="agt-tool-body">{clip(value, MAX_TEXT)}</pre>
  return <Inline value={value} zone={zone} />
}

/** `none`: what to say while there is no result. `errorSaid`: the step's own line says what went wrong already. */
export function ToolCallView({ call, result, none, errorSaid }: { call: ToolCall; result?: string; none: string; errorSaid?: boolean }) {
  const zone = accountZone.use().zone ?? deviceZone()
  const answer = useMemo(() => (result === undefined ? null : readAnswer(call.name, result)), [call.name, result])
  const sent = isRecord(call.arguments) && Object.keys(call.arguments).length > 0 ? call.arguments : null
  const [raw, setRaw] = useState(false)
  const id = useId()
  return (
    <div className="agt-toolview copyable">
      {!answer ? (
        <p className="muted">{none}</p>
      ) : (
        <>
          {answer.error !== undefined && !errorSaid && <p className="t-red">{clip(answer.error, MAX_TEXT)}</p>}
          {isEmpty(answer.value) ? !answer.error && !answer.notes.length && <p className="muted">{isRecord(answer.value) && Object.keys(answer.value).length ? `Empty: ${clip(Object.keys(answer.value).map(nameWords).join(', '), 300)}` : 'Nothing came back.'}</p> : <Value value={answer.value} zone={zone} depth={0} name="Result" />}
          {answer.notes.map((n, i) => (
            <p key={i} className="muted">
              {clip(n, 1000)}
            </p>
          ))}
        </>
      )}
      {sent && (
        <section className="agt-toolview-sent" aria-labelledby={id}>
          <h4 id={id}>Sent</h4>
          <Fields of={sent} zone={zone} tuckAll />
        </section>
      )}
      <details className="agt-data-more" onToggle={(e) => e.currentTarget.open && setRaw(true)}>
        <summary>Raw</summary>
        {raw && <pre className="agt-tool-body">{`${call.name}(${compact(call.arguments)})\n\n${result ?? none}`}</pre>}
      </details>
    </div>
  )
}
