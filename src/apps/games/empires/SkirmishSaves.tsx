import { useState } from 'react'
import { FACTIONS } from './data'
import type { EmpiresSound } from './sound'
import { LOAD_FAIL, QUICK, SAVE_SLOTS, battleClock, deleteSkirmish, listSkirmishes, loadSkirmishGame, type SkirmishInfo, type SkirmishSave } from './skirmishSaves'
import type { Setup } from './Menus'
import './skirmish-saves.css'

// The saved skirmishes, as a list to load from (the skirmish lobby and the battle menu) or to save
// into (the battle menu): the body of a dialog, which whoever shows it wraps in a Modal. Storage is
// in skirmishSaves.ts.

function ago(t: number) {
  const s = (Date.now() - t) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 172800) return 'yesterday'
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/** Who fought whom: our side first ("Republic, Swarm v Confederacy"). */
function sidesOf(s: SkirmishInfo) {
  const mine = s.sides.find((x) => x.you)?.team ?? 0
  const names = (team: boolean) => s.sides.filter((x) => (x.team === mine) === team).map((x) => FACTIONS[x.faction]?.name ?? '?').join(', ')
  return `${names(true)} v ${names(false)}`
}

/**
 * `onSave`: the list is for saving the battle being played. A name and Save make a new slot; every
 * row offers to save over it instead. It answers with what went wrong, or null.
 * `onLoad`: the list is for loading. `inBattle` asks once more first, as the battle being played is
 * given up for the one loaded.
 */
export function SkirmishSaves({ sound, onSave, suggest = '', onLoad, inBattle = false }: {
  sound: EmpiresSound
  onSave?: (name: string, id?: string) => Promise<string | null>
  /** The name a new save starts with. */
  suggest?: string
  onLoad?: (save: SkirmishSave<Setup>) => void
  inBattle?: boolean
}) {
  const [saves, setSaves] = useState(() => listSkirmishes())
  const [name, setName] = useState(suggest)
  const [asking, setAsking] = useState<{ id: string; what: 'delete' | 'over' | 'load' } | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)
  const refresh = () => setSaves(listSkirmishes())
  const named = saves.filter((s) => s.id !== QUICK).length
  const full = named >= SAVE_SLOTS

  const save = async (id?: string) => {
    if (!onSave || busy) return
    setBusy(true)
    const target = saves.find((s) => s.id === id)
    // Saving over a slot keeps its name, unless a new one was typed.
    const failed = await onSave(name.trim() && name.trim() !== suggest ? name : (target?.name ?? name), id)
    setBusy(false)
    setAsking(null)
    refresh()
    if (failed) {
      sound.error()
      setNote({ text: failed, bad: true })
    } else {
      sound.click()
      setNote({ text: id ? `Saved over "${target?.name ?? 'the slot'}".` : 'Saved.', bad: false })
    }
  }
  const load = async (id: string) => {
    if (!onLoad || busy) return
    setBusy(true)
    const r = await loadSkirmishGame<Setup>(id)
    setBusy(false)
    setAsking(null)
    if (!r.ok) {
      sound.error()
      setNote({ text: LOAD_FAIL[r.why], bad: true })
      if (r.why === 'missing') {
        deleteSkirmish(id)
        refresh()
      }
      return
    }
    sound.click()
    onLoad(r.save)
  }

  return (
    <div className="ew-sksaves">
      {onSave && (
        <form className="ew-saveas ew-sksave-new" onSubmit={(e) => (e.preventDefault(), void save())}>
          <label className="ew-row">
            <span>Name</span>
            <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} aria-label="Save name" enterKeyHint="done" />
          </label>
          <button type="submit" className="ew-menu-btn is-primary" disabled={busy || full || !name.trim()}>Save as a new save</button>
          {full && <p className="ew-muted ew-small">All {SAVE_SLOTS} slots are in use: save over one below, or delete one.</p>}
        </form>
      )}
      {note && <p className={`ew-sksave-note ${note.bad ? 'is-bad' : 'is-good'}`} role="status">{note.text}</p>}
      {saves.length ? (
        <div className="ew-saves">
          {saves.map((s) => {
            const you = s.sides.find((x) => x.you) ?? s.sides[0]
            const ask = asking?.id === s.id ? asking.what : null
            return (
              <div key={s.id} className="ew-save ew-sksave">
                <img src={FACTIONS[you?.faction]?.emblem} alt="" />
                <span className="ew-save-info">
                  <b>{s.name}</b>
                  <small className="ew-muted">{s.map} · {sidesOf(s)} · {battleClock(s.time)} played · saved {ago(s.savedAt)}</small>
                </span>
                {ask ? (
                  <span className="ew-save-btns" role="alertdialog" aria-label="Are you sure?">
                    <span className="ew-small">{ask === 'delete' ? 'Delete it for good?' : ask === 'over' ? 'Replace this save?' : 'Load it? The battle being played is lost, unless it was saved.'}</span>
                    {ask === 'delete' ? (
                      <button className="ew-bm-mini is-x" onClick={() => {
                        deleteSkirmish(s.id)
                        setAsking(null)
                        setNote(null)
                        refresh()
                        sound.click()
                      }}>Delete</button>
                    ) : ask === 'over' ? (
                      <button className="ew-bm-mini is-primary" disabled={busy} onClick={() => void save(s.id)}>Replace</button>
                    ) : (
                      <button className="ew-bm-mini is-primary" disabled={busy} onClick={() => void load(s.id)}>Load</button>
                    )}
                    <button className="ew-bm-mini" onClick={() => setAsking(null)}>Cancel</button>
                  </span>
                ) : (
                  <span className="ew-save-btns">
                    {onSave && <button className="ew-bm-mini is-primary" disabled={busy} onClick={() => setAsking({ id: s.id, what: 'over' })}>Save over</button>}
                    {onLoad && <button className="ew-bm-mini is-primary" disabled={busy} onClick={() => (inBattle ? setAsking({ id: s.id, what: 'load' }) : void load(s.id))}>Load</button>}
                    <button className="ew-bm-mini is-x" onClick={() => setAsking({ id: s.id, what: 'delete' })} aria-label={`Delete ${s.name}`} data-tip="Delete this save">×</button>
                  </span>
                )}
              </div>
            )
          })}
        </div>
      ) : (
        <p className="ew-muted">No saved battles yet.{onLoad && !inBattle ? ' Save one from the battle menu.' : ''}</p>
      )}
      <p className="ew-muted ew-small ew-sksave-foot">{named} of {SAVE_SLOTS} slots used. Saved battles are kept in this browser, on this device.</p>
    </div>
  )
}
