// Voice calls' settings (Settings → Agents → Calls), as the app saves them (src/data/calls.ts) and the
// server reads them (server/agentCall.ts). A synced key of their own, like the assistant's: a tab
// still running an older version would save the Agents settings without the keys it does not know.

export const CALLS_KEY = 'agents-calls'

/** Pocket TTS's voices for Dutch and English. All CC BY 4.0: README "Voice calls" says whose they are. */
export const CALL_VOICES = [
  { id: 'jane', name: 'Jane', kind: 'woman' },
  { id: 'anna', name: 'Anna', kind: 'woman' },
  { id: 'eve', name: 'Eve', kind: 'woman' },
  { id: 'daan', name: 'Daan', kind: 'man' },
  { id: 'george', name: 'George', kind: 'man' },
  { id: 'michael', name: 'Michael', kind: 'man' },
] as const
export type CallVoice = (typeof CALL_VOICES)[number]['id']

/** The languages the voices speak. */
export type CallLanguage = 'nl' | 'en' | 'ja'
export const CALL_LANGUAGES: Record<CallLanguage, string> = { nl: 'Dutch', en: 'English', ja: 'Japanese' }

/** How long a silence ends what you say, in seconds. A sentence that sounds unfinished gets longer. */
export const CALL_PAUSES = [
  { value: 0.35, label: 'Short (0.35 s)' },
  { value: 0.5, label: 'Normal (0.5 s)' },
  { value: 0.8, label: 'Long (0.8 s)' },
  { value: 1.2, label: 'Very long (1.2 s)' },
] as const
/** What an unfinished sentence gets at least. */
export const UNFINISHED_PAUSE = 1.3

export type CallPrefs = {
  voice: CallVoice
  pause: number
  /** Answers in the language of the chat so far, whatever language you speak (off: in the one you speak) */
  chatLanguage: boolean
}
export const CALL_DEFAULTS: CallPrefs = { voice: 'jane', pause: 0.5, chatLanguage: false }

export function callPrefsOf(v: unknown): CallPrefs {
  const p = (v && typeof v === 'object' ? v : {}) as Partial<CallPrefs>
  return {
    voice: CALL_VOICES.find((x) => x.id === p.voice)?.id ?? CALL_DEFAULTS.voice,
    pause: CALL_PAUSES.find((x) => x.value === p.pause)?.value ?? CALL_DEFAULTS.pause,
    chatLanguage: p.chatLanguage === true,
  }
}

/** What the voice says when you try it in Settings. */
export const CALL_SAMPLE: Record<CallLanguage, string> = {
  nl: 'Hoi! Zo klink ik als ik je antwoord geef.',
  en: 'Hi! This is what I sound like when I answer you.',
  ja: 'こんにちは。電話ではこの声で話します。',
}
