import { useZoneQuestion } from './accountZone'
import { dismiss, openNotice, useNotices } from './notify'
import { TimeZoneNotice } from './TimeZoneNotice'

/**
 * The notification stack. Clicking one runs its action, if it has one, and dismisses it; the ×
 * that shows on hover, or a right-click, just dismisses it. The question about the time zone (src/os/accountZone.ts) stands on top while it is asked.
 */
export function Notifications() {
  const notices = useNotices()
  const zones = useZoneQuestion()
  if (!notices.length && !zones) return null
  return (
    <div className="notices" role="status" aria-live="polite">
      {zones && <TimeZoneNotice key={`${zones.device}|${zones.account}`} q={zones} />}
      {notices.map((n) => (
        <div
          key={n.id}
          className="notice"
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            dismiss(n.id)
          }}
        >
          <button
            className="notice-main"
            onClick={() => openNotice(n)}
          >
            {n.icon && <img src={n.icon} alt="" width={32} height={32} className="notice-icon" />}
            <span className="notice-text">
              <strong>{n.title}</strong>
              {n.body && <span className="muted">{n.body}</span>}
            </span>
          </button>
          {n.buttons?.length ? (
            <div className="notice-buttons">
              {n.buttons.map((b) => (
                <button key={b.label} className={`btn btn-small ${b.primary ? 'btn-primary' : ''}`} onClick={() => { b.onClick(); dismiss(n.id) }}>
                  {b.label}
                </button>
              ))}
            </div>
          ) : null}
          <button className="notice-close" onClick={() => dismiss(n.id)} aria-label="Dismiss notification" title="Dismiss">
            <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden stroke="currentColor" strokeWidth="1.6" strokeLinecap="square">
              <path d="M2 2l8 8M10 2l-8 8" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  )
}
