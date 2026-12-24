import { useEffect, useState } from 'react'
import { getRoomAhead, isCompact, useAgentSettings, type AgentMessage, type Attachment, type RoomAhead, type Thread } from '../data/agents'
import { incomingTokens, messageSize, NO_MESSAGE, type MessageSize } from '../data/messageSize'

// What the send button says before you press it: whether the server would first make room in the
// thread for this message, on the thread's model. The server answers (server/agents.ts, roomAhead),
// with the same calculation as the turn itself. It is asked once for the thread as it is (after a
// turn, another model, a changed setting), and about a message only when that would take the thread
// over the threshold, a moment after the last key. No answer, or a late one, leaves the plain button.

/** `way`: how room is made (null: it is not); `over`: it is past the model's whole window; `never`: it would not fit, and nothing makes room by itself (`off`: that is switched off). */
export type RoomHint = { way: 'clear' | 'summary' | null; over: boolean; never: boolean; off: boolean }
const NOTHING: RoomHint = { way: null, over: false, never: false, off: false }

const SETTLED = 450
const SOON = 150
/** Settings are saved a moment after they change: asked again until the server goes by them. */
const SETTINGS_TRIES = 8

export function useRoomAhead(thread: Thread | null, messages: AgentMessage[], o: { idle: boolean; text: string; files: Attachment[] }): RoomHint {
  const { autoCompact, compactAt, compactKeep } = useAgentSettings()
  const id = o.idle && messages.length ? thread?.id : undefined
  const key = id && thread ? JSON.stringify([id, thread.model, thread.mode, thread.tools, thread.projectId, thread.workdir, thread.permission, thread.skillsOff, messages[messages.length - 1].id, autoCompact, compactAt, compactKeep]) : ''
  /** The thread by itself, and with (nearly) this message. */
  const [bare, setBare] = useState<{ key: string; room: RoomAhead } | null>(null)
  const [asked, setAsked] = useState<{ key: string; room: RoomAhead } | null>(null)

  useEffect(() => {
    if (!id || !key) return
    let gone = false
    let timer = 0
    const ask = (tries: number) => {
      getRoomAhead(id, NO_MESSAGE).then(
        (room) => {
          if (gone) return
          const s = room.settings
          if (s.autoCompact === autoCompact && s.compactAt === compactAt && s.compactKeep === compactKeep) setBare({ key, room })
          else if (tries > 1) timer = window.setTimeout(() => ask(tries - 1), 700)
        },
        () => {},
      )
    }
    timer = window.setTimeout(() => ask(SETTINGS_TRIES), SOON)
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [id, key, autoCompact, compactAt, compactKeep])

  const typed = o.text.trim()
  const empty = !typed && !o.files.length
  // Commands are no message for the model.
  const command = !o.files.length && (isCompact(typed) || /^\/subagent(?:\s|$)/i.test(typed))
  const size: MessageSize = empty || command ? NO_MESSAGE : messageSize(typed, o.files)
  const { chars, pictures, pages } = size
  const room = key && bare?.key === key ? bare.room : null
  const total = room ? room.estimate + incomingTokens(size, room.vision) : 0
  const past = !!room && room.limit !== null && total > room.limit
  const withMessage = asked && asked.key === key ? asked.room : null
  const first = !withMessage

  useEffect(() => {
    if (!id || !past || (!chars && !pictures && !pages)) return
    let gone = false
    const timer = setTimeout(
      () => getRoomAhead(id, { chars, pictures, pages }).then((r) => !gone && setAsked({ key, room: r }), () => {}),
      first ? SOON : SETTLED,
    )
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [id, key, past, chars, pictures, pages, first])

  if (!room || command) return NOTHING
  // Until the answer about the message is in, what the thread needs without it.
  const by = empty ? room : (withMessage ?? room)
  const way = past && by.model === thread?.model ? by.way : null
  const over = !!room.window && total > room.window
  return { way, over, never: over && !way && (empty || !past || !!withMessage), off: !room.compacts }
}

/** Why the button says it, in one sentence, and what happens to the chat. */
export function roomText(h: RoomHint, model: string, now: boolean): string {
  if (h.never) return h.off ? `This chat is probably too long for ${model}, and compacting by itself is switched off: /compact makes room.` : `This chat is probably too long for ${model}, and there is little older to make room with${now ? '' : ', so your message itself may be summarised'}.`
  const what = h.way === 'clear' ? 'old tool output is cleared' : 'older parts are summarised'
  return `This chat is ${h.over ? '' : 'nearly '}too long for ${model}: ${what} ${now ? 'now, and nothing is sent' : 'first'}. Nothing is deleted from the chat.`
}
/** The same for a touch screen, in one short line under the message box; the same with and without a message, so the box stays put as you type. */
export const roomLine = (h: RoomHint, model: string, now: boolean) =>
  h.never ? roomText(h, model, now) : `${h.over ? 'Too' : 'Nearly too'} long for ${model}: ${h.way === 'clear' ? 'clears old tool output' : 'summarises older parts'}, deletes nothing.`
