import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { MenuItem } from '../os/ContextMenu'
import { Icon } from './agentsSidebar/bits'
import './AgentsSheet.css'

// Bottom sheets for Agents on a phone or a touch screen: the model picker's phone form
// (AgentsModelPicker.tsx) and the composer's "+" menu (Agents.tsx) use them. A sheet rises from the
// bottom with a drag handle and rounded top corners, above the home indicator (safe area); a tap
// on the backdrop, Esc, or dragging it down by its handle or top edge closes it. Colours come from
// the theme's variables (AgentsSheet.css).

type SheetProps = {
  onClose: () => void
  /** For screen readers (the sheet is a dialog) */
  label: string
  /** A heading row under the handle (a back button and a title, say) */
  head?: ReactNode
  /** Pinned under the scrolling body: the model picker's search pill */
  foot?: ReactNode
  className?: string
  onKeyDown?: (e: React.KeyboardEvent) => void
  children: ReactNode
}

export function BottomSheet({ onClose, label, head, foot, className = '', onKeyDown, children }: SheetProps) {
  const box = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState(0)
  const start = useRef<{ y: number; id: number } | null>(null)
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    box.current?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      // Back to what opened it, without the page jumping (a phone would also raise the keyboard for a field).
      if (prev && prev.tagName !== 'TEXTAREA' && prev.tagName !== 'INPUT') prev.focus?.({ preventScroll: true })
    }
  }, [onClose])
  // Drag down by the grip (the handle and the head): past a third of its height, or flicked, it closes.
  const grip = {
    onPointerDown: (e: React.PointerEvent) => {
      if ((e.target as Element).closest('button, input, a')) return
      start.current = { y: e.clientY, id: e.pointerId }
      ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (start.current?.id === e.pointerId) setDrag(Math.max(0, e.clientY - start.current.y))
    },
    onPointerUp: (e: React.PointerEvent) => {
      if (start.current?.id !== e.pointerId) return
      start.current = null
      const h = box.current?.getBoundingClientRect().height ?? 400
      if (drag > Math.min(140, h / 3)) onClose()
      else setDrag(0)
    },
    onPointerCancel: () => ((start.current = null), setDrag(0)),
  }
  return createPortal(
    <>
      <div className="ash-backdrop" onClick={onClose} aria-hidden />
      <div
        ref={box}
        className={`ash ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        style={drag ? { transform: `translateY(${drag}px)`, transition: 'none' } : undefined}
      >
        <div className="ash-grip" {...grip}>
          <span className="ash-handle" aria-hidden />
          {head}
        </div>
        <div className="ash-body">{children}</div>
        {foot && <div className="ash-foot">{foot}</div>}
      </div>
    </>,
    document.body,
  )
}

/** A menu item in a sheet: `stay` keeps the sheet open when it is picked (a tool switched on or off); `heading` names the group under a separator. */
export type SheetItem = MenuItem & { stay?: boolean; icon?: ReactNode; submenu?: SheetItem[]; heading?: string }

/**
 * A menu (the same items as openMenuAt's) as a bottom sheet: big rows with a hint line, a ✓ on the
 * checked one, the shortcut as a value on the right, and a submenu opening in place with a back
 * row. Picking an item closes the sheet, unless it says `stay`.
 */
export function MenuSheet({ title, items, onClose }: { title: string; items: SheetItem[] | (() => SheetItem[]); onClose: () => void }) {
  const [path, setPath] = useState<string[]>([])
  const all = typeof items === 'function' ? items() : items
  // Walked by label every render, so a submenu shows its items as they are now (a switch just flipped).
  let list = all
  const titles: string[] = []
  for (const p of path) {
    const next = list.find((i): i is Extract<SheetItem, { label: string }> => 'label' in i && i.label === p)
    if (!next?.submenu) break
    titles.push(next.label)
    list = next.submenu as SheetItem[]
  }
  // "Attach…" opens "Attach": the dots only promise that more follows.
  const here = titles.at(-1)?.replace(/…$/, '')
  return (
    <BottomSheet
      onClose={onClose}
      label={here ?? title}
      className="is-menu"
      head={
        <div className="ash-head">
          {here ? (
            <button type="button" className="ash-back" onClick={() => setPath((p) => p.slice(0, -1))} aria-label={`Back to ${titles.at(-2) ?? title}`}>
              <Icon name="back" size={18} />
            </button>
          ) : null}
          <span className="ash-title">{here ?? title}</span>
        </div>
      }
    >
      <ul className="ash-menu" role="menu">
        {list.map((item, i) => {
          if ('separator' in item && item.heading) return <li key={`s${i}`} className="ash-group" role="presentation">{item.heading}</li>
          if ('separator' in item) return <li key={`s${i}`} className="ash-sep" role="separator" />
          const sub = !!item.submenu?.length
          return (
            <li key={item.label} role="none">
              <button
                type="button"
                role={item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                aria-checked={item.checked}
                className={`ash-item ${item.danger ? 'is-danger' : ''} ${item.muted ? 'is-muted' : ''}`}
                disabled={item.disabled}
                onClick={() => {
                  if (sub) return setPath((p) => [...p, item.label])
                  item.onSelect?.()
                  if (!item.stay) onClose()
                }}
              >
                {item.icon && <span className="ash-icon">{item.icon}</span>}
                <span className="ash-text">
                  <span className="ash-label">{item.label}</span>
                  {item.hint && <span className="ash-hint">{item.hint}</span>}
                </span>
                {item.shortcut && <span className="ash-value">{item.shortcut}</span>}
                {item.checked !== undefined && <span className={`ash-check ${item.checked ? 'is-on' : ''}`} aria-hidden>{item.checked && <Icon name="check" size={16} />}</span>}
                {sub && <span className="ash-more" aria-hidden><Icon name="chevron" size={14} /></span>}
              </button>
            </li>
          )
        })}
      </ul>
    </BottomSheet>
  )
}
