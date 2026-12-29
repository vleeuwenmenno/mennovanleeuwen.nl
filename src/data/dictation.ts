import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, type TouchEvent as ReactTouchEvent } from 'react'
import { api } from '../os/account'
import { notify } from '../os/notify'
import { agentSettings, useAgentSettings } from './agents'
import type { Correction } from './vocabulary'

// Speaking into the Agents message box (the window, the Agents page and Xed's Agents pane).
//
// Which way it is written down, asked of the server once a page (GET /api/agents/transcribe):
// - The site's own speech-to-text (the speech service of voice calls, server/speech.ts, or Whisper,
//   server/stt.ts): every browser records the microphone and the server writes it down, corrected
//   with the account's vocabulary (src/data/vocabulary.ts). The audio stays on our servers.
// - Otherwise, where the browser recognises speech itself (Chrome, Edge, Safari: the Web Speech
//   API), words appear in the box as they are heard, in the browser's language.
// - Otherwise (Firefox), with an OpenAI API key for Agents, the server has OpenAI write it down.
// - With none of these, there is no microphone button.
//
// Recording is push-to-talk: hold the button (or Ctrl/⌘+Shift+Space in the box's window) and let go
// to write it down; a quick tap (or press) keeps it recording until the next. Cancel with the ✕,
// Esc, or by letting go away from the button: a cancelled recording is never sent. The text goes
// into the box for review; nothing is ever sent by itself.

/** The browser's speech recognition, as far as it is used here (not in every lib.dom). */
type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  start: () => void
  stop: () => void
  abort: () => void
  onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}
type RecognitionCtor = new () => Recognition

/** The browser's own speech recognition, if it has one. */
export function speechRecognition(): RecognitionCtor | null {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** The longest recording sent to the server, and its size: the server refuses more (agentTranscribe.ts). */
export const MAX_SECONDS = 120
export const MAX_BYTES = 10 * 1024 * 1024
/** A press shorter than this is a tap: it keeps recording until the next one. */
export const TAP_MS = 300

/** Why this browser can't record here, or null when it can. */
export function recordProblem(): string | null {
  if (typeof window !== 'undefined' && !window.isSecureContext) return 'The microphone only works on a secure (https) address.'
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) return 'This browser cannot record the microphone.'
  return null
}

export type ServerBackend = 'speech' | 'self-hosted' | 'openai'
/** What the server offers this account for a language ('' detected; null signed out or unreachable), asked once a page. */
const answers = new Map<string, Promise<ServerBackend | null>>()
export function serverBackend(language = agentSettings().dictationLanguage): Promise<ServerBackend | null> {
  let answer = answers.get(language)
  if (!answer) {
    answer = api<{ available: boolean; backend?: ServerBackend | null }>(`/api/agents/transcribe?language=${encodeURIComponent(language)}`).then(
      (r) => (r.available ? (r.backend ?? 'openai') : null),
      () => (answers.delete(language), null),
    )
    answers.set(language, answer)
  }
  return answer
}

/** Which way dictation works here: the browser's, the server's, unusable (with why), or not at all. */
export type Dictation = 'browser' | 'server' | 'blocked' | 'none'
function useDictationKind(): { kind: Dictation | null; backend: ServerBackend | null; why: string | null } {
  const [state, setState] = useState<{ kind: Dictation | null; backend: ServerBackend | null; why: string | null }>({ kind: null, backend: null, why: null })
  const language = useAgentSettings().dictationLanguage
  useEffect(() => {
    let alive = true
    void serverBackend(language).then((backend) => {
      if (!alive) return
      const problem = recordProblem()
      const browser = !!speechRecognition()
      // The site's own speech-to-text wins everywhere it can record: the vocabulary applies and the audio stays here.
      if ((backend === 'speech' || backend === 'self-hosted') && !problem) return setState({ kind: 'server', backend, why: null })
      if (browser) return setState({ kind: 'browser', backend: null, why: null })
      if (backend && !problem) return setState({ kind: 'server', backend, why: null })
      setState({ kind: backend ? 'blocked' : 'none', backend, why: backend ? problem : null })
    })
    return () => {
      alive = false
    }
  }, [language])
  return state
}

const blocked = () =>
  notify({ title: 'Microphone blocked', body: 'Allow this site to use the microphone in the browser (the icon in the address bar), then try again.', transient: true })

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''))
    r.onerror = () => reject(r.error ?? new Error('Could not read the recording'))
    r.readAsDataURL(blob)
  })

/** The recording format: what the server knows and the browser makes (Safari on iOS: mp4; Firefox: ogg or webm). */
function recordingType(): string | undefined {
  const all = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg']
  return all.find((t) => MediaRecorder.isTypeSupported?.(t))
}

export type DictationState = 'idle' | 'starting' | 'recording' | 'transcribing'
export type Heard = { text: string; final: boolean; corrections?: Correction[] }

/** What a recording in progress holds; dropped when it ends. */
type Take = {
  stream: MediaStream | null
  rec: MediaRecorder | null
  chunks: Blob[]
  size: number
  cancelled: boolean
  /** Set when the press ended before the microphone was ready: stop (true) or keep (false) once it is. */
  release: null | 'stop' | 'keep'
  audio: AudioContext | null
  timer: number
  raf: number
}

/**
 * Dictation for a message box. `onHeard` gets what was heard: in the browser's recognition, the
 * whole of this go so far (interim words too); from the server, the final, corrected text once.
 * `scope`: an element in the box, whose window the keyboard shortcut is bound to.
 */
export function useDictation(onHeard: (h: Heard) => void, onStart: () => void, scope?: RefObject<HTMLElement | null>) {
  const { kind, backend, why } = useDictationKind()
  const [state, setState] = useState<DictationState>('idle')
  const [latched, setLatched] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [level, setLevel] = useState(0)
  const heard = useRef(onHeard)
  heard.current = onHeard
  const started = useRef(onStart)
  started.current = onStart
  const take = useRef<Take | null>(null)
  const browserStop = useRef<(() => void) | null>(null)
  const pressAt = useRef(0)
  /** Where the button was when pressed: it can move once the recording shows. */
  const pressRect = useRef<DOMRect | null>(null)

  const cleanup = useCallback((t: Take) => {
    clearInterval(t.timer)
    cancelAnimationFrame(t.raf)
    t.stream?.getTracks().forEach((x) => x.stop())
    void t.audio?.close().catch(() => {})
    if (take.current === t) take.current = null
    setLatched(false)
    setLevel(0)
  }, [])

  /** Ends the recording: written down, or (cancel) thrown away unsent. */
  const finish = useCallback(
    (cancel: boolean) => {
      const t = take.current
      if (!t) return
      t.cancelled ||= cancel
      if (!t.rec) {
        // The microphone isn't open yet: decide once it is.
        t.release = 'stop'
        if (cancel) {
          cleanup(t)
          setState('idle')
        }
        return
      }
      if (t.rec.state === 'recording') t.rec.stop()
    },
    [cleanup],
  )

  const startServer = useCallback(async () => {
    const t: Take = { stream: null, rec: null, chunks: [], size: 0, cancelled: false, release: null, audio: null, timer: 0, raf: 0 }
    take.current = t
    setState('starting')
    setElapsed(0)
    started.current()
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch (e) {
      cleanup(t)
      setState('idle')
      const name = (e as Error).name
      if (name === 'NotAllowedError' || name === 'SecurityError') blocked()
      else if (name === 'NotFoundError' || name === 'OverconstrainedError') notify({ title: 'No microphone', body: 'No microphone was found to record from.', transient: true })
      else notify({ title: 'Could not record', body: (e as Error).message || 'The microphone could not be opened.', transient: true })
      return
    }
    if (take.current !== t || t.cancelled) {
      stream.getTracks().forEach((x) => x.stop())
      return
    }
    t.stream = stream
    const type = recordingType()
    const rec = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream)
    t.rec = rec
    // The level meter: loudness of the last frame, 0 to 1.
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (Ctx) {
        const audio = new Ctx()
        t.audio = audio
        const analyser = audio.createAnalyser()
        analyser.fftSize = 512
        audio.createMediaStreamSource(stream).connect(analyser)
        const buf = new Uint8Array(analyser.fftSize)
        let last = 0
        const tick = (now: number) => {
          if (now - last > 66) {
            last = now
            analyser.getByteTimeDomainData(buf)
            let sum = 0
            for (const v of buf) sum += ((v - 128) / 128) ** 2
            setLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4))
          }
          t.raf = requestAnimationFrame(tick)
        }
        t.raf = requestAnimationFrame(tick)
      }
    } catch {
      /* no meter: recording works all the same */
    }
    const began = Date.now()
    t.timer = window.setInterval(() => {
      const s = (Date.now() - began) / 1000
      setElapsed(s)
      if (s >= MAX_SECONDS && rec.state === 'recording') rec.stop()
    }, 250)
    rec.ondataavailable = (e) => {
      if (!e.data.size) return
      t.chunks.push(e.data)
      t.size += e.data.size
      if (t.size > MAX_BYTES && rec.state === 'recording') rec.stop()
    }
    rec.onstop = async () => {
      cleanup(t)
      if (t.cancelled) return setState('idle')
      const blob = new Blob(t.chunks, { type: rec.mimeType || type || 'audio/webm' })
      if (!blob.size) return setState('idle')
      if (blob.size > MAX_BYTES) {
        notify({ title: 'Recording too long', body: `Dictation takes up to ${MAX_SECONDS / 60} minutes at a time.`, transient: true })
        return setState('idle')
      }
      setState('transcribing')
      try {
        const r = await api<{ text: string; corrections?: Correction[] }>('/api/agents/transcribe', { method: 'POST', json: { audio: await toBase64(blob), mime: blob.type } })
        heard.current({ text: (r.text ?? '').trim(), final: true, corrections: r.corrections ?? [] })
      } catch (e) {
        notify({ title: 'Could not write it down', body: (e as Error).message, transient: true })
      } finally {
        setState('idle')
      }
    }
    rec.start(1000)
    setState('recording')
    // The press ended while the microphone was opening.
    if (t.release === 'stop') rec.stop()
    else if (t.release === 'keep') setLatched(true)
  }, [cleanup])

  const startBrowser = useCallback(() => {
    const Ctor = speechRecognition()
    if (!Ctor) return
    const rec = new Ctor()
    rec.lang = navigator.language || 'en-US'
    rec.continuous = true
    rec.interimResults = true
    let finalText = ''
    rec.onresult = (e) => {
      let done = ''
      let interim = ''
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i]
        if (r.isFinal) done += r[0].transcript
        else interim += r[0].transcript
      }
      finalText = done
      heard.current({ text: `${done}${interim}`.trim(), final: false })
    }
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') blocked()
      else if (e.error === 'network') notify({ title: 'Dictation needs a connection', body: 'The browser could not reach its speech service. Try again when online.', transient: true })
      else if (e.error !== 'no-speech' && e.error !== 'aborted') notify({ title: 'Dictation stopped', body: e.error, transient: true })
    }
    rec.onend = () => {
      browserStop.current = null
      setState('idle')
      heard.current({ text: finalText.trim(), final: true })
    }
    browserStop.current = () => rec.stop()
    started.current()
    try {
      rec.start()
      setState('recording')
    } catch {
      browserStop.current = null
    }
  }, [])

  // Stop everything when the box goes away (nothing is sent).
  useEffect(
    () => () => {
      browserStop.current?.()
      const t = take.current
      if (t) {
        t.cancelled = true
        if (t.rec?.state === 'recording') t.rec.stop()
        else cleanup(t)
      }
    },
    [cleanup],
  )

  /** A press begins (pointer down, or the shortcut's key down). */
  const press = useCallback(() => {
    if (state === 'transcribing') return
    if (kind === 'blocked') return void notify({ title: 'Dictation unavailable', body: why ?? 'This browser cannot record here.', transient: true })
    if (kind === 'browser') {
      if (state === 'recording') browserStop.current?.()
      else startBrowser()
      return
    }
    if (kind !== 'server') return
    // A second tap while latched (or a press while recording): stop and write it down.
    if (take.current) return finish(false)
    pressAt.current = Date.now()
    void startServer()
  }, [state, kind, why, startBrowser, startServer, finish])

  /** The press ends: `away` when let go off the button (cancels). */
  const release = useCallback(
    (away = false) => {
      if (kind !== 'server' || !pressAt.current) return
      const held = Date.now() - pressAt.current
      pressAt.current = 0
      const t = take.current
      if (!t) return
      if (away) return finish(true)
      if (held < TAP_MS) {
        // A tap: keep recording until the next one.
        if (t.rec) setLatched(true)
        else t.release = 'keep'
        return
      }
      finish(false)
    },
    [kind, finish],
  )

  const cancel = useCallback(() => {
    pressAt.current = 0
    if (kind === 'browser') {
      const stop = browserStop.current
      browserStop.current = null
      // The browser's: what was heard is dropped.
      heard.current({ text: '', final: true })
      stop?.()
      return
    }
    finish(true)
  }, [kind, finish])

  // Esc cancels while recording.
  const active = state === 'starting' || state === 'recording'
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, cancel])

  // Ctrl/⌘+Shift+Space: hold to record, let go to write it down; a quick press latches. Only while
  // focus is in the box's own window (or on the Agents page), never in other apps or windows.
  const pressRef = useRef(press)
  pressRef.current = press
  const releaseRef = useRef(release)
  releaseRef.current = release
  useEffect(() => {
    if (kind !== 'server' && kind !== 'browser') return
    const holding = { on: false }
    const inScope = () => {
      const el = scope?.current
      if (!el) return false
      const win = el.closest('.window')
      if (!win) return true
      return win.classList.contains('is-focused') && win.contains(document.activeElement)
    }
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !e.shiftKey || !(e.ctrlKey || e.metaKey) || e.altKey) return
      if (!inScope()) return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat || holding.on) return
      holding.on = true
      pressRef.current()
    }
    const up = (e: KeyboardEvent) => {
      if (!holding.on || (e.code !== 'Space' && e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Meta')) return
      holding.on = false
      e.preventDefault()
      releaseRef.current()
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
    }
  }, [kind, scope])

  /** Let go at (x, y): away from where the button was when pressed cancels. Once per press (release ignores a second). */
  const letGo = (button: HTMLElement, x: number, y: number) => {
    const r = pressRect.current ?? button.getBoundingClientRect()
    const pad = 32
    release(x < r.left - pad || x > r.right + pad || y < r.top - pad || y > r.bottom + pad)
  }
  /** The microphone button's handlers: hold to talk, with the pointer captured (touch too). */
  const buttonProps = {
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return
      e.preventDefault()
      pressRect.current = e.currentTarget.getBoundingClientRect()
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        /* not capturable: release still comes to the button */
      }
      press()
    },
    onPointerUp: (e: ReactPointerEvent<HTMLButtonElement>) => letGo(e.currentTarget, e.clientX, e.clientY),
    // A long touch is cancelled as a pointer by the browser's long-press gesture (Chrome): the
    // finger lifting still ends the touch, so that ends the press. A mouse or pen cancelled: cancel.
    onPointerCancel: (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (e.pointerType !== 'touch') release(true)
    },
    onTouchEnd: (e: ReactTouchEvent<HTMLButtonElement>) => {
      const t = e.changedTouches[0]
      if (t) letGo(e.currentTarget, t.clientX, t.clientY)
    },
    onTouchCancel: () => release(true),
    // Keyboard users: Enter or Space on the focused button taps it.
    onKeyDown: (e: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      if (e.repeat) return
      press()
      release()
    },
    onContextMenu: (e: ReactMouseEvent) => e.preventDefault(),
  }

  return {
    available: kind === 'browser' || kind === 'server' || kind === 'blocked',
    kind,
    backend,
    why,
    state,
    latched,
    elapsed,
    level,
    buttonProps,
    cancel,
    /** For the browser's recognition: a plain toggle. */
    toggle: press,
  }
}
