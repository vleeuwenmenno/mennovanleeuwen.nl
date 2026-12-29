// The two sounds of a voice call (src/data/voiceCall.ts), made here rather than kept as files: two soft
// notes, going up when it is connected and listens, and down when it is over.

/** How long one lasts, with its end fading out (ms). */
export const CHIME_MS = 480

export function chime(ctx: AudioContext, way: 'up' | 'down', to: AudioNode = ctx.destination) {
  const notes = way === 'up' ? [523.25, 783.99] : [783.99, 523.25]
  notes.forEach((hz, i) => {
    const at = ctx.currentTime + 0.02 + i * 0.13
    const note = ctx.createOscillator()
    const level = ctx.createGain()
    note.type = 'sine'
    note.frequency.value = hz
    level.gain.setValueAtTime(0.0001, at)
    level.gain.exponentialRampToValueAtTime(0.12, at + 0.015)
    level.gain.exponentialRampToValueAtTime(0.0001, at + 0.3)
    note.connect(level).connect(to)
    note.start(at)
    note.stop(at + 0.31)
  })
}
