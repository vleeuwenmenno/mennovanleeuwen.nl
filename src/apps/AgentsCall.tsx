import './AgentsCall.css'
import { useEffect, useRef, useState } from 'react'
import { callSample, setCallPrefs, useCallPrefs, useCallsAvailable } from '../data/calls'
import { CALL_LANGUAGES, CALL_PAUSES, CALL_VOICES, type CallLanguage, type CallVoice } from '../data/callPrefs'
import { callControls, inCall, setCall, useCall, type CallPhase, type CallView } from '../data/callState'
import { answerLine, callLines, type VoiceStats } from '../data/callStats'
import type { AgentMessage } from '../data/agents'
import { api, useAccount } from '../os/account'
import { Select } from '../os/Select'
import { Icon } from './agentsSidebar/bits'

// Voice calls in Agents (README "Voice calls"): the button in a conversation's top bar, the bar while a
// call lasts, how spoken messages and interrupted answers look, the numbers in the thread's stats, and
// Settings → Agents → Calls. The call itself is src/data/voiceCall.ts.

/** Shown when calls are offered to this account: starts one here. `start` makes the thread first when there is none yet. */
export function CallButton({ thread, disabled, start }: { thread: string | null; disabled?: boolean; start: () => void }) {
  const available = useCallsAvailable()
  const call = useCall()
  if (!available) return null
  const here = inCall(call) && call!.thread === thread
  const elsewhere = inCall(call) && !here
  const label = here ? 'Hang up' : elsewhere ? 'You are in a call in another chat' : 'Call: talk with it by voice'
  return (
    <button type="button" className={`agt-icon agt-call-btn ${here ? 'is-on' : ''}`} onClick={here ? callControls.hangUp : start} disabled={disabled || elsewhere} aria-label={label} title={label} data-call={here ? 'on' : 'off'}>
      <Icon name={here ? 'hangup' : 'phone'} size={16} />
    </button>
  )
}

const PHASES: Record<CallPhase, string> = { connecting: 'Connecting…', listening: 'Listening', hearing: 'I hear you', thinking: 'Thinking…', speaking: 'Speaking', card: 'Waiting for your answer below', ended: 'Call ended' }
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

/** While a call lasts (and why one ended): over the conversation's message box, or anywhere else in the app with a way back to it. */
export function CallBar({ thread, onOpen, again }: { /** The conversation on screen, if one is */ thread: string | null; onOpen?: (id: string) => void; again?: () => void }) {
  const call = useCall()
  const [, tick] = useState(0)
  const running = inCall(call)
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [running])
  if (!call) return null
  const here = call.thread === thread
  // What came of a call that ended is only of use where it was.
  if (!running && !here) return null
  const state = call.muted && running && call.phase !== 'connecting' && call.phase !== 'speaking' && call.phase !== 'thinking' ? 'muted' : call.phase
  const says = state === 'muted' ? 'Muted' : PHASES[call.phase]
  return (
    <section className={`agt-call is-${state}`} aria-label={running ? 'Voice call' : 'The call ended'}>
      <span className="agt-call-orb" aria-hidden>
        <i />
        <i />
        <i />
      </span>
      <div className="agt-call-text">
        <span className="agt-call-state">
          {/* Said to a screen reader when it is something to act on, not at every turn of the conversation: the voice is there for that. */}
          <strong>{says}</strong>
          {call.since !== null && running && <span className="muted agt-call-time">{clock((Date.now() - call.since) / 1000)}</span>}
          {!here && running && (
            <button type="button" className="agt-call-go" onClick={() => onOpen?.(call.thread)}>
              {call.title || 'Go to the chat'}
            </button>
          )}
        </span>
        {call.warn !== null && running ? <span className="agt-call-words is-warn">Still there? The call ends in half a minute.</span> : call.note ? <span className={`agt-call-words ${running ? 'is-warn' : ''}`}>{call.note}</span> : <Words call={call} />}
      </div>
      <span className="agt-call-buttons">
        {running && call.warn !== null && (
          <button type="button" className="btn btn-small" onClick={callControls.stay}>
            I’m here
          </button>
        )}
        {running ? (
          <>
            <button type="button" className={`agt-icon agt-call-mute ${call.muted ? 'is-on' : ''}`} aria-pressed={call.muted} onClick={() => callControls.mute(!call.muted)} aria-label={call.muted ? 'Unmute the microphone' : 'Mute the microphone'} title={call.muted ? 'Unmute' : 'Mute'}>
              <Icon name={call.muted ? 'micoff' : 'mic'} size={16} />
            </button>
            <button type="button" className="agt-call-end" onClick={callControls.hangUp} aria-label="Hang up" title="Hang up">
              <Icon name="hangup" size={16} />
            </button>
          </>
        ) : (
          <>
            {again && (
              <button type="button" className="btn btn-small" onClick={again}>
                Call again
              </button>
            )}
            <button type="button" className="agt-icon" onClick={() => setCall(null)} aria-label="Close" title="Close">
              <Icon name="close" size={14} />
            </button>
          </>
        )}
      </span>
      <span className="agt-call-live" role="status">
        {!running ? `${says}. ${call.note ?? ''}` : call.warn !== null ? 'Still there? The call ends in half a minute.' : call.note ?? (call.phase === 'connecting' ? 'Connecting' : call.phase === 'card' ? 'Something waits for your answer' : call.muted ? 'Muted' : 'In a call')}
      </span>
    </section>
  )
}

const Words = ({ call }: { call: CallView }) =>
  call.phase === 'connecting' ? (
    <span className="agt-call-words muted">The voice is being made ready. The first call after a while takes a few seconds.</span>
  ) : call.words ? (
    <span className={`agt-call-words ${call.words.by === 'you' ? 'is-you' : ''}`}>{call.words.text}</span>
  ) : (
    <span className="agt-call-words muted">Just talk. Interrupt it whenever you like.</span>
  )

/** Hangs up when no part of the app that shows the call is left (the window is closed). */
export function useCallHost() {
  useEffect(() => {
    hosts++
    return () => {
      hosts--
      // Another one often takes over in the same moment (a thread opened, the settings).
      setTimeout(() => !hosts && inCall() && callControls.hangUp(), 300)
    }
  }, [])
}
let hosts = 0

/** On a message of yours that was said, not typed. */
export const SpokenMark = () => (
  <span className="agt-spoken" title="Said in a call" role="img" aria-label="Said in a call">
    <Icon name="mic" size={11} />
  </span>
)

/** Under an answer you talked over in a call. */
export function HeardMark({ m }: { m: AgentMessage }) {
  if (m.voice?.heard === undefined) return null
  const end = m.voice.heard.split(' ').slice(-6).join(' ')
  return <p className="agt-heard muted">{end ? `You interrupted this after “${end}”` : 'You spoke before this was read aloud'}</p>
}

/** The calls in the thread's stats: this thread's latest, and all of the account's. */
export function CallStatsView({ voice }: { voice: VoiceStats }) {
  const [which, setWhich] = useState<'last' | 'thread' | 'all'>('last')
  const last = voice.calls[0]
  const calls = which === 'last' ? [last] : which === 'thread' ? voice.calls : voice.all
  const when = (at: number) => new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  return (
    <details className="agt-call-stats" open>
      <summary>
        Voice calls <span className="muted">{voice.calls.length} here</span>
      </summary>
      <div className="agt-seg" role="radiogroup" aria-label="Which calls">
        {([['last', `Last (${when(last.at)})`], ['thread', 'This chat'], ['all', `All (${voice.all.length})`]] as const).map(([id, label]) => (
          <button key={id} type="button" role="radio" aria-checked={which === id} className={which === id ? 'is-on' : ''} onClick={() => setWhich(id)}>
            {label}
          </button>
        ))}
      </div>
      <dl className="agt-stats-sum">
        {callLines(calls).map(([k, v]) => (
          <div key={k}>
            <dt className="muted">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {which === 'last' && (
        <ol className="agt-call-answers">
          {last.answers.map((a, i) => (
            <li key={i}>{answerLine(a)}</li>
          ))}
        </ol>
      )}
      <p className="muted agt-ctx-note agt-stats-note">
        From your last word to the first sound, measured in the page. The parts are measured on one clock each; the network is what is left. A slow connection’s way there is part of the pause, so that shows shorter.
      </p>
    </details>
  )
}

// --- settings ------------------------------------------------------------------------------------------

type Health = { configured: boolean; ok?: boolean; missing?: number; error?: string }
const SAMPLES: CallLanguage[] = ['nl', 'en', 'ja']

export function CallsSettings({ toggle }: { toggle: (on: boolean, onChange: (on: boolean) => void, label: string) => React.ReactNode }) {
  const admin = !!useAccount().user?.admin
  const prefs = useCallPrefs()
  const [health, setHealth] = useState<Health | null>(null)
  const [playing, setPlaying] = useState<CallLanguage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const sound = useRef<{ audio: HTMLAudioElement; url: string } | null>(null)
  useEffect(() => {
    if (admin) api<Health>('/api/agents/call/health').then(setHealth, () => setHealth(null))
  }, [admin])
  const stop = () => {
    const s = sound.current
    sound.current = null
    if (s) (s.audio.pause(), URL.revokeObjectURL(s.url))
    setPlaying(null)
  }
  useEffect(() => stop, [])
  const play = async (voice: CallVoice, language: CallLanguage) => {
    stop()
    setError(null)
    setPlaying(language)
    try {
      const url = URL.createObjectURL(await callSample(voice, language))
      const audio = new Audio(url)
      sound.current = { audio, url }
      audio.onended = stop
      await audio.play()
    } catch (e) {
      stop()
      setError((e as Error).message)
    }
  }
  if (!admin) return <p className="muted">Calls are for the site’s admins.</p>
  return (
    <>
      {health && !health.configured && <p className="set-help t-yellow">Not set up on this server: it needs the speech service (README, “Voice calls”). Until then there is no call button.</p>}
      {health?.configured && !health.ok && <p className="set-help t-yellow">{health.error}</p>}
      {!!health?.missing && <p className="set-help t-yellow">The speech models are still being downloaded ({health.missing} files to go).</p>}
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Voice</strong>
            <span className="muted">For Dutch and English. Japanese has a voice of its own</span>
          </span>
          <Select<CallVoice> className="set-select" value={prefs.voice} onChange={(voice) => (stop(), setCallPrefs({ voice }))} aria-label="Voice for calls" options={CALL_VOICES.map((v) => ({ value: v.id, label: v.name }))} />
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Listen to the voice</strong>
            <span className="muted">A few words in each language. The first one takes a moment</span>
          </span>
          <span className="agt-call-samples">
            {SAMPLES.map((l) => (
              <button key={l} type="button" className="btn btn-small" disabled={!health?.ok || !!health.missing} aria-pressed={playing === l} onClick={() => (playing === l ? stop() : void play(prefs.voice, l))}>
                {playing === l ? '■' : '▶'} {CALL_LANGUAGES[l]}
              </button>
            ))}
          </span>
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Pause before it answers</strong>
            <span className="muted">Silence that ends your turn. An unfinished sentence gets longer</span>
          </span>
          <Select<string> className="set-select" value={String(prefs.pause)} onChange={(v) => setCallPrefs({ pause: Number(v) })} aria-label="Pause before it answers" options={CALL_PAUSES.map((p) => ({ value: String(p.value), label: p.label }))} />
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Answer in the chat’s language</strong>
            <span className="muted">Off: it answers in the language you speak</span>
          </span>
          {toggle(prefs.chatLanguage, (chatLanguage) => setCallPrefs({ chatLanguage }), 'Answer in the chat’s language')}
        </li>
      </ul>
      {error && <p className="t-red copyable">{error}</p>}
      <p className="muted set-help">
        The voices are made for Dutch and English; Japanese is read by another one, a woman’s with Jane, Anna and Eve and a man’s with Daan, George and Michael. The phone button in a chat’s top bar starts a call: you talk, the chat’s own model answers with everything it can do there, and its answer is read aloud. Interrupt it whenever you like. What was said is in the chat afterwards; the sound is never kept. What needs your okay always asks for a tap or a key, never for a spoken yes.
      </p>
      <p className="muted set-help">
        Speech models: Parakeet TDT 0.6b v3 by NVIDIA (CC BY 4.0), SenseVoice small by FunASR, Alibaba (FunASR model licence), Pocket TTS by Kyutai (CC BY 4.0) with voices from VCTK, University of Edinburgh, and for Daan from CML-TTS (both CC BY 4.0), Kokoro v1.0 by hexgrad with misaki (Apache 2.0), UniDic (BSD) and Silero VAD (MIT).
      </p>
    </>
  )
}
