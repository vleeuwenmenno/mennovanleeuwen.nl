import { useEffect, useRef, useState } from 'react'
import type { Thread } from '../data/agents'
import { ASSISTANT_DELETED, assistantPrefsNow, openAssistantThread, useAssistantPrefs } from '../data/assistant'
import { assistantName } from '../data/assistantPrefs'
import { getDraft } from '../data/agentDrafts'
import { tell } from '../os/Dialogs'
import { onSyncedHydration } from '../os/synced'

// Where the assistant sits in the Agents app's state (Agents.tsx): which thread it is, opening it
// (making it on first use), and letting it go when it is switched off or its history deleted.

type App = {
  threads: Thread[]
  /** The conversation shown: a thread id, a new one, or 'assistant' while it is being opened. */
  view: string
  selected: string | null
  setView: (view: string) => void
  setSelected: (id: string | null) => void
  open: (id: string | null) => void
  /** Brings the conversation to the front, from Settings, Tasks or a phone's list. */
  showChat: () => void
  refresh: () => void
  /** Opened with nothing asked for, so Settings may still choose the assistant. */
  bare: boolean
}

export function useAssistant({ threads, view, selected, setView, setSelected, open, showChat, refresh, bare }: App) {
  const prefs = useAssistantPrefs()
  const row = threads.find((t) => t.assistant) ?? null
  // Opened before the list has it.
  const [made, setMade] = useState<Thread | null>(null)
  const id = row?.id ?? made?.id ?? null
  const shown = prefs.on && (view === 'assistant' || (!!id && selected === id))
  const viewNow = useRef(view)
  viewNow.current = view
  const opening = useRef(false)

  const fetchIt = () => {
    if (opening.current) return
    opening.current = true
    openAssistantThread()
      .then(
        (t) => {
          setMade(t)
          refresh()
          if (viewNow.current !== 'assistant') return
          setSelected(t.id)
          setView(t.id)
        },
        (e: Error) => {
          if (viewNow.current === 'assistant') open(null)
          void tell({ title: `${assistantName(assistantPrefsNow())} did not open`, body: e.message })
        },
      )
      .finally(() => (opening.current = false))
  }
  const go = () => {
    if (!assistantPrefsNow().on) return open(null)
    if (id) return open(id)
    showChat()
    setSelected(null)
    setView('assistant')
    viewNow.current = 'assistant'
    fetchIt()
  }

  const goNow = useRef(go)
  goNow.current = go
  // Started on it (its address, or Settings says Agents opens on it): fetch it.
  useEffect(() => {
    if (view !== 'assistant') return
    if (assistantPrefsNow().on) fetchIt()
    else open(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // The settings can arrive a moment after the window (a first visit on this device): still on
  // the untouched new chat then, it lands on the assistant after all.
  useEffect(() => {
    if (!bare) return
    const until = Date.now() + 5000
    const first = viewNow.current
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = onSyncedHydration(() => {
      timer = setTimeout(() => {
        if (Date.now() < until && landsOnAssistant() && viewNow.current === first && first === 'new' && !getDraft('new')) goNow.current()
      })
    })
    return () => {
      stop()
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Gone from under the conversation: a new chat takes its place, and whatever else is on screen
  // (Settings, where it was switched off or deleted) stays.
  const letGo = () => {
    if (view !== 'assistant' && !(id && selected === id)) return
    setSelected(null)
    setView(`new-${Date.now()}`)
  }
  // Switched off while on screen.
  useEffect(() => {
    if (!prefs.on) letGo()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs.on])
  // Its history deleted (here or in Settings): the thread is gone.
  useEffect(() => {
    const gone = () => {
      setMade(null)
      letGo()
      refresh()
    }
    window.addEventListener(ASSISTANT_DELETED, gone)
    return () => window.removeEventListener(ASSISTANT_DELETED, gone)
  })

  return { on: prefs.on, name: assistantName(prefs), thread: prefs.on ? (row ?? made) : null, shown, go }
}

/** Whether a window or page with nothing else asked of it should open on the assistant. */
export const landsOnAssistant = () => assistantPrefsNow().on && assistantPrefsNow().open === 'assistant'
