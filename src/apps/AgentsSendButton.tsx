import './AgentsSendButton.css'
import type { MouseEvent } from 'react'
import type { WhileWorking } from '../data/agents'
import { openMenuAt } from '../os/ContextMenu'
import { Icon } from './agentsSidebar/bits'

// Send, while the agent works: one button that says what it does (Queue or Steer), with a chevron in
// it that opens the choice. On a touch screen the whole button sends, a small chevron on it hints at
// the choice, and a long press opens it (src/os/ContextMenu.tsx sends a contextmenu event for one,
// buzzes, and drops the lift's tap); a screen reader or a keyboard there gets a button of its own.
// Opening and choosing leave the focus, and so a phone's keyboard and the caret, in the message box.

/** What each choice is called, and what it does. */
export const WHILE_WORKING: { id: WhileWorking; label: string; hint: string }[] = [
  { id: 'queue', label: 'Queue', hint: 'Sent when it is done' },
  { id: 'steer', label: 'Steer', hint: 'Read at its next step, it keeps working' },
]
export const otherWay = (how: WhileWorking): WhileWorking => (how === 'steer' ? 'queue' : 'steer')

type Props = {
  how: WhileWorking
  touch: boolean
  disabled: boolean
  /** Sets what sending does from now on; nothing is sent. */
  onHow: (how: WhileWorking) => void
  /** Stops the agent and sends the message now, this once. */
  onNow: () => void
}

const keepFocus = (e: MouseEvent) => e.preventDefault()

/**
 * Send, when the server would first make room in the thread (agentsRoom.ts): Compact and send, or
 * with nothing to send Compact now, which only does that. Both labels take the same room, so typing
 * the first letter moves nothing. The box and a phone's keyboard stay as they are.
 */
export function CompactSendButton({ now, short, disabled, hint, describedBy, onNow }: { /** The box is empty */ now: boolean; short: boolean; disabled: boolean; hint: string; describedBy?: string; /** `keyboard`: pressed with it */ onNow: (keyboard: boolean) => void }) {
  return (
    <button
      type={now ? 'button' : 'submit'}
      className="agt-send has-label agt-compact-send"
      disabled={disabled}
      aria-label={now ? 'Compact now' : 'Compact and send'}
      aria-describedby={describedBy}
      title={now ? hint : `${hint} (Enter)`}
      onMouseDown={keepFocus}
      onClick={now ? (e) => (e.preventDefault(), onNow(e.detail === 0)) : undefined}
    >
      <Icon name={now ? 'compact' : 'send'} size={14} />
      <span className="agt-compact-words" aria-hidden>
        <span data-on={now || undefined}>Compact now</span>
        <span data-on={!now || undefined}>{short ? 'Compact & send' : 'Compact and send'}</span>
      </span>
    </button>
  )
}

export function WorkingSendButton({ how, touch, disabled, onHow, onNow }: Props) {
  const now = WHILE_WORKING.find((w) => w.id === how)!
  const choose = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const button = e.currentTarget.closest('.agt-working-send') ?? e.currentTarget
    openMenuAt(
      button,
      [
        ...WHILE_WORKING.map((w) => ({ label: w.label, hint: w.hint, checked: w.id === how, radio: true, onSelect: () => onHow(w.id) })),
        { separator: true as const },
        { label: 'Stop and send now', hint: 'Interrupts what it is doing', checked: false, disabled, onSelect: onNow },
      ],
      'above',
      // Asked for with the keyboard: the menu takes the focus.
      e.type === 'click' && e.detail === 0,
      { end: true, keepFocus: true },
    )
  }
  const says = `What sending does while it works (now: ${now.label}, ${now.hint.toLowerCase()})`
  return (
    <span className={`agt-working-send ${touch ? 'is-touch' : ''}`} data-how={how} onMouseDown={keepFocus} onContextMenu={choose}>
      <button className="agt-send has-label" disabled={disabled} title={`${now.label} (Enter): ${now.hint.toLowerCase()}. Ctrl+Enter: ${otherWay(how)}`}>
        <Icon name="send" size={14} /> {now.label}
        {touch && <Icon name="chevron" size={10} />}
      </button>
      <button type="button" className={touch ? 'agt-working-choose is-reader' : 'agt-send agt-working-choose'} onClick={choose} aria-haspopup="menu" aria-label={says} title={touch ? undefined : says}>
        <Icon name="chevron" size={12} />
      </button>
    </span>
  )
}
