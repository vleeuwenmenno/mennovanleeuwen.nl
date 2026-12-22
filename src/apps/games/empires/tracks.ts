// The scores music.ts plays, as data. Every track is 32 bars: verse, verse, bridge, verse. Menu and
// lobby have one each; skirmish and the galaxy map have several, played in a shuffled order.

/** A bass note and three inner voices, in MIDI. */
export type Chord = number[]
/** Per bar, notes as [sixteenth, MIDI pitch, length in sixteenths]. */
export type Phrase = [start: number, midi: number, duration: number][][]
export type Instrument = 'bow' | 'horn' | 'felt' | 'bass' | 'choir' | 'synth' | 'pluck' | 'keys' | 'flute' | 'bell'
/** An accompaniment note, played in every bar (or every odd one) off whatever chord is sounding. */
export type Part = {
  s: number
  /** Which voice of the chord (0 the bass), and how many semitones above it. */
  v: 0 | 1 | 2 | 3
  up?: number
  len: number
  gain: number
  /** 0 to 4, left to right. */
  seat: number
  voice?: Instrument
  cents?: number
  odd?: boolean
  /** Only from this eight-bar section on (0 to 3): a part that joins later. */
  from?: number
}
export type Beat = [start: number, hz: number, level: number]
/** A track with a band of its own, instead of the orchestra's strings, bass and horns. */
export type Style = {
  /** The chords held under everything, or null for none. */
  pad: { voice: Instrument; gain: number; from?: number } | null
  /** Who has the theme: the first and last time, and the second. */
  lead: [Instrument, Instrument]
  /** How loud each of the two plays it. */
  leadGain: [number, number]
  /** Who answers in the bridge and after. */
  answer: Instrument | null
  /** Percussion while things are calm (a fight's or an alarm's takes its place). */
  beat?: Beat[]
  /** How far every second sixteenth is late, in sixteenths. */
  swing?: number
  /** The whole track's level, calm and in a fight or alarm, to sit with the others. */
  level: [number, number]
}
/** The layer a fight (skirmish) or a threat (galaxy) adds, without restarting the phrase. */
export type Layer = {
  parts: Part[]
  /** Drums as [sixteenth, pitch in Hz, level]. From 1000 Hz up it is a hi-hat or a shaker. */
  drums: Beat[]
  /** A snare pick-up into every fourth bar. */
  fill?: boolean
}
export type Track = {
  name: string
  bpm: number
  verse: Chord[]
  bridge: Chord[]
  theme: Phrase
  /** Played while things are calm. The galaxy's go on under its alarm, a skirmish's give way to the fight. */
  calm: Part[]
  intense: Layer
  style?: Style
}
export type Family = 'menu' | 'lobby' | 'skirmish' | 'galaxy'

// Bass and three inner voices in MIDI, one bar per voicing. Keep common
// tones in place over moving bass lines. The bridge opens into a new key.
const chords = {
  d: [38, 53, 57, 64], bFlat: [34, 53, 57, 62], c: [36, 52, 55, 62], g: [43, 53, 58, 62],
  f: [41, 52, 57, 60], a: [33, 52, 55, 61], e: [40, 55, 59, 62], b: [35, 54, 57, 62],
  G: [43, 55, 59, 64], C: [36, 55, 59, 64], am: [33, 55, 60, 64], B: [35, 54, 57, 63],
  ef: [39, 55, 58, 62], dmA: [33, 53, 57, 62], sus: [33, 52, 55, 62], D: [38, 54, 57, 64],
}
const { d, bFlat, c, g, f, a, e, b, G, C, am, B, ef, dmA, sus, D } = chords

const silent: Layer = { parts: [], drums: [] }
const horn = (s: number, v: Part['v'], up: number, len: number, gain = .084): Part => ({ s, v, up, len, gain, seat: 1, voice: 'horn' })
const pulse = (s: number, len = 2, gain = .055): Part => ({ s, v: 0, len, gain, seat: 2, voice: 'bass' })
/** The galaxy's alarm: a low horn figure on the given sixteenths, over two drum strokes a bar. */
const alarm = (steps: number[]): Layer => ({
  parts: steps.map((s) => horn(s, s % 8 === 3 || s % 8 === 4 || s % 8 === 2 ? 2 : 1, -12, 2, .09)),
  drums: [[0, 92, .125], [8, 92, .125]],
})

// Leave room after the syncopated call. Its answer contracts and climbs before the cadence.
const menu: Track = {
  name: 'Main theme', bpm: 96, verse: [d, bFlat, f, c, g, d, sus, a], bridge: [ef, g, d, dmA, bFlat, c, sus, D],
  theme: [
    [[2, 57, 3], [5, 64, 2], [8, 65, 7]], [[3, 62, 4], [9, 57, 5]],
    [[0, 60, 6], [7, 64, 2], [10, 69, 5]], [[0, 67, 9]],
    [[2, 58, 3], [5, 65, 2], [8, 67, 4], [13, 65, 2]], [[0, 64, 4], [5, 62, 8]],
    [[0, 57, 3], [4, 64, 3], [8, 67, 7]], [[0, 64, 5], [6, 61, 7]],
  ],
  calm: [], intense: silent,
}

// The other themes use different phrase lengths and registers. The second statement changes
// hands. In the bridge the inner parts answer instead, leaving the theme's full return for the
// final section.
const lobby: Track = {
  name: 'Lobby', bpm: 82, verse: [G, b, C, D, e, C, am, D], bridge: [am, e, G, D, C, am, b, B],
  theme: [
    [[1, 71, 4], [6, 69, 2], [9, 67, 6]], [[0, 66, 6], [8, 62, 4]],
    [[2, 64, 3], [6, 67, 3], [10, 71, 5]], [[0, 69, 11]],
    [[1, 71, 4], [6, 74, 3], [10, 76, 5]], [[0, 71, 5], [7, 67, 7]],
    [[3, 64, 4], [8, 60, 3], [12, 64, 3]], [[0, 66, 9]],
  ],
  calm: [], intense: silent,
}

const skirmish: Track[] = [
  {
    name: 'Opening moves', bpm: 88, verse: [d, dmA, bFlat, g, ef, c, sus, a], bridge: [g, ef, bFlat, c, d, f, g, a],
    theme: [
      [[4, 65, 9]], [[0, 64, 3], [4, 62, 8]],
      [[6, 57, 4], [11, 62, 4]], [[1, 58, 8]],
      [[4, 67, 9]], [[0, 64, 3], [4, 62, 5], [10, 60, 4]],
      [[2, 57, 5], [8, 55, 6]], [[2, 61, 8]],
    ],
    calm: [{ s: 6, v: 3, len: 10, gain: .064, seat: 0 }, { s: 12, v: 2, len: 10, gain: .064, seat: 4, odd: true }],
    intense: {
      parts: [horn(0, 0, 12, 3), horn(3, 0, 12, 2), horn(6, 2, -12, 2), horn(10, 0, 12, 2)],
      drums: [[0, 59, .205], [3, 83, .125], [6, 83, .125], [10, 83, .125], [4, 182, .077], [12, 190, .077]],
      fill: true,
    },
  },
  {
    // C minor, pressing forward: one rising call, moved up a step at a time over an eighth-note bass.
    name: 'The long burn', bpm: 100,
    verse: [[36, 55, 60, 63], [32, 56, 60, 63], [39, 55, 58, 63], [34, 53, 58, 62], [41, 53, 56, 60], [43, 55, 60, 63], [43, 55, 60, 62], [43, 55, 59, 62]],
    bridge: [[41, 56, 60, 63], [34, 56, 58, 62], [39, 55, 58, 62], [32, 55, 60, 63], [37, 53, 56, 60], [41, 53, 56, 60], [43, 55, 60, 62], [43, 53, 59, 62]],
    theme: [
      [[0, 60, 3], [3, 63, 3], [6, 67, 8]], [[2, 68, 4], [6, 67, 2], [8, 63, 7]],
      [[0, 58, 3], [3, 63, 3], [6, 70, 8]], [[2, 68, 2], [4, 65, 9]],
      [[0, 60, 3], [3, 65, 3], [6, 68, 8]], [[2, 67, 4], [6, 65, 2], [8, 63, 6]],
      [[0, 62, 6], [8, 60, 6]], [[0, 59, 10]],
    ],
    calm: [
      { s: 2, v: 1, len: 6, gain: .05, seat: 0 }, { s: 6, v: 2, len: 6, gain: .056, seat: 1 },
      { s: 10, v: 3, len: 6, gain: .056, seat: 3 }, { s: 14, v: 2, up: 12, len: 6, gain: .034, seat: 4, odd: true },
    ],
    intense: {
      parts: [horn(0, 0, 12, 3), horn(6, 0, 12, 2), horn(8, 2, -12, 4), pulse(4), pulse(6), pulse(12), pulse(14)],
      drums: [[0, 59, .205], [6, 83, .125], [8, 66, .15], [14, 83, .11], [4, 182, .077], [12, 190, .077]],
      fill: true,
    },
  },
  {
    // F sharp minor, half-time: long held notes, and a cold G major that shouldn't be there.
    name: 'Running silent', bpm: 76,
    verse: [[42, 54, 57, 61], [40, 54, 57, 61], [38, 54, 57, 62], [35, 54, 59, 62], [43, 55, 59, 62], [38, 54, 57, 62], [37, 54, 56, 61], [37, 53, 56, 61]],
    bridge: [[35, 54, 57, 62], [40, 52, 56, 59], [33, 52, 57, 61], [38, 54, 57, 61], [43, 54, 59, 62], [35, 54, 59, 62], [37, 54, 56, 61], [37, 53, 56, 59]],
    theme: [
      [[4, 61, 10]], [[2, 64, 3], [6, 61, 8]],
      [[4, 66, 5], [10, 62, 5]], [[0, 59, 12]],
      [[4, 62, 4], [9, 67, 6]], [[0, 66, 6], [8, 69, 6]],
      [[2, 68, 5], [8, 66, 6]], [[0, 65, 10]],
    ],
    calm: [
      { s: 0, v: 3, up: 12, len: 12, gain: .058, seat: 4 }, { s: 3, v: 3, up: 12, len: 8, gain: .02, seat: 0, cents: 7 },
      { s: 7, v: 1, up: 12, len: 9, gain: .046, seat: 0, odd: true }, { s: 10, v: 2, len: 6, gain: .046, seat: 3 },
    ],
    intense: {
      parts: [horn(0, 0, 12, 5), horn(7, 0, 12, 2), horn(10, 2, -12, 4), pulse(3), pulse(6), pulse(11), pulse(14)],
      drums: [[0, 55, .215], [7, 78, .125], [10, 78, .14], [13, 83, .07], [8, 180, .088]],
      fill: true,
    },
  },
  {
    // A minor, a fleet on the march: brass thirds and fourths over a 3+3+3+3+2+2 beat.
    name: 'Grand fleet', bpm: 92,
    verse: [[33, 57, 60, 64], [40, 55, 59, 64], [41, 57, 60, 65], [36, 55, 60, 64], [38, 53, 57, 62], [43, 55, 59, 62], [40, 57, 59, 64], [40, 56, 59, 64]],
    bridge: [[41, 57, 60, 64], [43, 55, 59, 62], [40, 55, 59, 62], [33, 55, 60, 64], [34, 53, 58, 62], [41, 53, 57, 60], [40, 57, 59, 64], [40, 56, 59, 62]],
    theme: [
      [[0, 64, 3], [3, 69, 9], [12, 71, 3]], [[0, 71, 6], [6, 67, 6]],
      [[0, 65, 3], [3, 69, 6], [9, 72, 6]], [[0, 67, 12]],
      [[0, 65, 3], [3, 69, 5], [8, 74, 6]], [[0, 71, 6], [6, 74, 3], [9, 67, 6]],
      [[0, 69, 6], [8, 71, 6]], [[0, 68, 11]],
    ],
    calm: [
      { s: 0, v: 1, len: 6, gain: .05, seat: 0 }, { s: 3, v: 2, len: 5, gain: .042, seat: 1 },
      { s: 6, v: 3, len: 6, gain: .05, seat: 3 }, { s: 9, v: 2, len: 5, gain: .042, seat: 1, odd: true },
      { s: 12, v: 1, up: 12, len: 6, gain: .042, seat: 4 },
    ],
    intense: {
      parts: [horn(0, 0, 12, 3), horn(6, 0, 12, 2), horn(9, 2, -12, 2), horn(12, 3, -12, 3), pulse(3), pulse(14)],
      drums: [[0, 59, .205], [3, 83, .1], [6, 83, .125], [9, 83, .125], [12, 66, .14], [4, 182, .06], [14, 190, .077]],
      fill: true,
    },
  },
]

const galaxy: Track[] = [
  {
    name: 'Star charts', bpm: 70, verse: [e, C, b, am, G, D, C, B], bridge: [am, c, G, b, C, am, e, B],
    theme: [
      [[1, 59, 5], [7, 66, 8]], [[1, 64, 9], [11, 59, 4]],
      [[3, 62, 5], [10, 57, 5]], [[0, 60, 10]],
      [[1, 59, 5], [7, 67, 6]], [[0, 66, 6], [8, 62, 7]],
      [[2, 64, 5], [8, 67, 3], [12, 71, 3]], [[1, 63, 10]],
    ],
    calm: [
      { s: 0, v: 3, up: 12, len: 11, gain: .09, seat: 4 }, { s: 0, v: 3, up: 31, len: 4, gain: .015, seat: 0, cents: 11 },
      { s: 9, v: 1, up: 12, len: 11, gain: .055, seat: 0 }, { s: 9, v: 1, up: 31, len: 4, gain: .015, seat: 4, cents: 11 },
      { s: 12, v: 2, up: 12, len: 11, gain: .055, seat: 0, odd: true }, { s: 12, v: 2, up: 31, len: 4, gain: .015, seat: 4, cents: 11, odd: true },
    ],
    intense: alarm([0, 3, 6, 8, 11, 14]),
  },
  {
    // D flat major, the warm one: a broad tune that keeps climbing and settling a little lower.
    name: 'Homeworlds', bpm: 64,
    verse: [[37, 53, 56, 60], [36, 56, 60, 63], [34, 53, 58, 61], [42, 54, 58, 61], [41, 53, 56, 61], [39, 54, 58, 61], [32, 56, 61, 63], [32, 56, 60, 63]],
    bridge: [[42, 53, 58, 61], [41, 53, 56, 60], [34, 53, 56, 61], [39, 54, 58, 61], [42, 54, 58, 61], [40, 56, 59, 64], [32, 56, 61, 63], [32, 54, 60, 63]],
    theme: [
      [[2, 65, 5], [8, 68, 7]], [[2, 68, 4], [8, 63, 7]],
      [[2, 61, 4], [7, 65, 8]], [[1, 66, 4], [6, 70, 9]],
      [[2, 68, 5], [8, 65, 7]], [[1, 66, 5], [8, 63, 7]],
      [[2, 61, 6], [10, 63, 5]], [[0, 60, 12]],
    ],
    calm: [
      { s: 0, v: 1, up: 12, len: 9, gain: .07, seat: 4 }, { s: 4, v: 2, up: 12, len: 8, gain: .046, seat: 1 },
      { s: 8, v: 3, up: 12, len: 10, gain: .062, seat: 0 }, { s: 12, v: 2, up: 12, len: 7, gain: .04, seat: 3, odd: true },
      { s: 8, v: 3, up: 31, len: 4, gain: .012, seat: 4, cents: 11 },
    ],
    intense: alarm([0, 4, 6, 8, 12, 14]),
  },
  {
    // G dorian, on the move: a plucked 3+3+4 figure, and an E natural that lights the second bar.
    name: 'Trade winds', bpm: 78,
    verse: [[43, 55, 58, 62], [43, 55, 60, 64], [41, 53, 57, 60], [43, 55, 58, 62], [34, 53, 58, 62], [36, 55, 60, 64], [38, 55, 57, 62], [38, 54, 57, 62]],
    bridge: [[39, 55, 58, 62], [41, 53, 57, 60], [38, 53, 57, 62], [43, 53, 58, 62], [39, 55, 58, 63], [36, 55, 60, 63], [38, 55, 57, 62], [38, 54, 57, 60]],
    theme: [
      [[0, 62, 3], [3, 67, 6], [10, 70, 5]], [[0, 72, 4], [5, 67, 3], [9, 64, 6]],
      [[1, 65, 5], [8, 69, 6]], [[0, 67, 12]],
      [[0, 65, 3], [3, 70, 6], [10, 74, 5]], [[0, 72, 5], [6, 67, 3], [10, 64, 5]],
      [[1, 67, 5], [8, 69, 6]], [[0, 66, 11]],
    ],
    calm: [
      { s: 0, v: 1, up: 12, len: 6, gain: .068, seat: 4 }, { s: 3, v: 3, len: 5, gain: .05, seat: 1 },
      { s: 6, v: 2, up: 12, len: 7, gain: .056, seat: 0 }, { s: 10, v: 3, len: 6, gain: .05, seat: 3 },
      { s: 13, v: 2, len: 5, gain: .044, seat: 1, odd: true },
    ],
    intense: alarm([0, 3, 6, 8, 11, 14]),
  },
  {
    // B minor, almost nothing: single notes a long way apart, with the space between them left empty.
    name: 'Deep quiet', bpm: 60,
    verse: [[35, 54, 59, 62], [43, 54, 59, 62], [38, 54, 57, 62], [33, 52, 57, 61], [40, 55, 59, 64], [43, 55, 59, 62], [42, 54, 59, 61], [42, 54, 58, 61]],
    bridge: [[40, 55, 59, 62], [33, 52, 57, 61], [38, 54, 57, 61], [43, 54, 59, 62], [36, 55, 59, 64], [40, 55, 59, 64], [42, 54, 59, 61], [42, 52, 58, 61]],
    theme: [
      [[3, 66, 11]], [[2, 62, 5], [9, 59, 6]],
      [[3, 69, 11]], [[2, 64, 10]],
      [[3, 67, 6], [10, 71, 5]], [[2, 62, 10]],
      [[1, 59, 5], [8, 61, 7]], [[0, 58, 12]],
    ],
    calm: [
      { s: 0, v: 3, up: 12, len: 14, gain: .08, seat: 4 }, { s: 3, v: 3, up: 12, len: 10, gain: .024, seat: 0, cents: 9 },
      { s: 6, v: 1, up: 24, len: 8, gain: .02, seat: 1 }, { s: 10, v: 2, up: 12, len: 12, gain: .05, seat: 0, odd: true },
    ],
    intense: alarm([0, 2, 6, 8, 10, 14]),
  },
]

const part = (voice: Instrument, s: number, v: Part['v'], up: number, len: number, gain: number, seat: number, more: Partial<Part> = {}): Part => ({ voice, s, v, up, len, gain, seat, ...more })
const every = (steps: number[], f: (s: number, i: number) => Part) => steps.map(f)
const EIGHTHS = [0, 2, 4, 6, 8, 10, 12, 14]

/** For variety: tracks of no place in particular, each with a sound of its own, that come by in a
 * skirmish and on the galaxy map alike. */
const anywhere: Track[] = [
  {
    // Synthwave in A minor: a pumping bass, a glittering arpeggio and a drum machine.
    name: 'Neon drift', bpm: 108,
    verse: [[33, 57, 60, 64], [41, 57, 60, 65], [36, 55, 60, 64], [43, 55, 59, 62], [33, 57, 60, 64], [38, 57, 60, 65], [41, 57, 60, 65], [40, 56, 59, 64]],
    bridge: [[38, 57, 60, 65], [43, 55, 59, 62], [33, 57, 60, 64], [40, 55, 59, 64], [41, 57, 60, 65], [38, 57, 62, 65], [40, 57, 59, 64], [40, 56, 59, 64]],
    theme: [
      [[0, 72, 6], [6, 71, 3], [9, 69, 7]], [[0, 69, 10]],
      [[0, 67, 6], [6, 69, 3], [9, 72, 6]], [[0, 71, 6], [6, 67, 3], [9, 62, 6]],
      [[0, 64, 3], [3, 69, 3], [6, 72, 9]], [[0, 74, 6], [6, 72, 3], [9, 69, 6]],
      [[0, 69, 6], [6, 67, 3], [9, 65, 6]], [[0, 68, 6], [6, 71, 8]],
    ],
    calm: [
      ...every(EIGHTHS, (s) => part('bass', s, 0, 0, 1.7, s % 8 ? .06 : .08, 2)),
      ...every([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], (s) => part('synth', s, ([1, 2, 3, 2] as const)[s % 4], s % 8 > 3 ? 24 : 12, 1.4, s % 4 ? .017 : .024, s % 2 ? 4 : 0)),
    ],
    intense: {
      parts: [...every([0, 3, 6, 8, 11, 14], (s) => part('synth', s, 0, 12, 1.8, .05, 1)), part('synth', 0, 3, 0, 5, .034, 3), part('synth', 8, 2, 0, 5, .034, 3)],
      drums: [[0, 56, .2], [4, 56, .17], [8, 56, .2], [12, 56, .17], [4, 190, .08], [12, 190, .08], [2, 7000, .05], [6, 7000, .05], [10, 7000, .05], [14, 7000, .06]],
      fill: true,
    },
    style: { pad: { voice: 'synth', gain: .013 }, lead: ['synth', 'flute'], leadGain: [.05, .046], answer: 'bell', beat: [[0, 56, .13], [8, 56, .13], [4, 185, .035], [12, 185, .035], [2, 7000, .025], [6, 7000, .025], [10, 7000, .025], [14, 7000, .032]], level: [1.13, .93] },
  },
  {
    // A choir with no words in D phrygian, a bell now and then, nothing else for a long time.
    name: 'Choir of the void', bpm: 56,
    verse: [[38, 53, 57, 62], [39, 55, 58, 63], [38, 53, 57, 62], [43, 55, 58, 62], [34, 53, 58, 62], [41, 53, 57, 60], [33, 52, 57, 62], [33, 52, 57, 61]],
    bridge: [[43, 55, 58, 62], [36, 55, 58, 63], [41, 53, 57, 60], [34, 53, 58, 62], [39, 55, 58, 63], [43, 55, 58, 62], [33, 52, 57, 62], [33, 52, 57, 61]],
    theme: [
      [[2, 69, 12]], [[2, 70, 6], [9, 67, 6]], [[2, 65, 12]], [[1, 67, 6], [8, 70, 7]],
      [[2, 74, 6], [9, 70, 6]], [[1, 69, 6], [8, 72, 7]], [[2, 69, 5], [8, 67, 6]], [[0, 69, 12]],
    ],
    calm: [
      part('bass', 0, 0, 0, 15, .06, 2), part('bell', 0, 3, 12, 14, .05, 4), part('bell', 6, 1, 24, 10, .02, 0),
      part('bell', 11, 2, 12, 10, .032, 1, { odd: true }), part('choir', 0, 0, 24, 15, .028, 2, { from: 1 }),
    ],
    intense: { parts: [part('horn', 0, 0, 12, 7, .07, 1), part('horn', 8, 1, -12, 6, .07, 3)], drums: [[0, 52, .2], [6, 66, .1], [8, 60, .15], [14, 74, .08]] },
    style: { pad: { voice: 'choir', gain: .03 }, lead: ['choir', 'flute'], leadGain: [.06, .06], answer: 'choir', level: [1.23, 1.11] },
  },
  {
    // Machinery in E minor: plucked strings and mallets locked together, never quite repeating.
    name: 'Clockwork', bpm: 112,
    verse: [[40, 55, 59, 64], [40, 57, 59, 64], [33, 57, 61, 64], [40, 55, 59, 64], [36, 55, 60, 64], [43, 55, 59, 62], [33, 57, 60, 64], [35, 54, 59, 63]],
    bridge: [[36, 55, 60, 64], [38, 54, 57, 62], [43, 55, 59, 62], [40, 55, 59, 64], [33, 57, 60, 64], [36, 55, 60, 64], [35, 54, 59, 64], [35, 54, 59, 63]],
    theme: [
      [[0, 71, 8], [8, 67, 6]], [[0, 64, 12]], [[0, 69, 6], [6, 73, 8]], [[0, 71, 12]],
      [[0, 72, 6], [6, 67, 8]], [[0, 71, 6], [6, 74, 8]], [[0, 72, 6], [6, 69, 8]], [[0, 71, 6], [6, 66, 8]],
    ],
    calm: [
      ...every([0, 3, 6, 8, 11, 14], (s) => part('pluck', s, 1, 12, 3, s ? .058 : .08, 0)),
      ...every([2, 5, 10, 13], (s) => part('pluck', s, 3, 0, 3, .058, 4)),
      ...every([4, 7, 12, 15], (s) => part('bell', s, 2, 12, 3, .021, 3, { from: 1 })),
      part('bass', 0, 0, 0, 5, .07, 2), part('bass', 6, 0, 0, 3, .05, 2), part('bass', 11, 0, 0, 3, .05, 2),
    ],
    intense: {
      parts: [...every([0, 3, 6, 8, 11, 14], (s) => part('horn', s, 0, 12, 1.6, .062, 1))],
      drums: [[0, 62, .18], [3, 96, .08], [6, 96, .1], [8, 62, .15], [11, 96, .08], [14, 96, .1], [4, 5200, .05], [12, 5200, .05], [2, 5200, .03], [10, 5200, .03]],
      fill: true,
    },
    style: { pad: { voice: 'bow', gain: .012, from: 1 }, lead: ['flute', 'bow'], leadGain: [.066, .06], answer: 'pluck', beat: [[4, 5200, .022], [12, 5200, .022], [7, 5200, .012], [15, 5200, .012]], level: [1.33, 1.08] },
  },
  {
    // G major, a piano by itself, and later a flute: the only track that sounds like home.
    name: 'Last light', bpm: 70,
    verse: [[43, 55, 59, 62], [42, 54, 57, 62], [40, 55, 59, 64], [36, 55, 60, 64], [33, 57, 60, 64], [35, 55, 59, 62], [38, 55, 57, 62], [38, 54, 57, 62]],
    bridge: [[40, 55, 59, 64], [35, 54, 59, 62], [36, 55, 60, 64], [43, 55, 59, 62], [33, 57, 60, 64], [36, 55, 60, 63], [38, 55, 57, 62], [38, 54, 57, 60]],
    theme: [
      [[0, 71, 6], [6, 74, 3], [9, 71, 6]], [[0, 69, 10]], [[0, 67, 6], [6, 71, 3], [9, 76, 6]], [[0, 74, 5], [6, 72, 8]],
      [[0, 72, 6], [6, 71, 3], [9, 69, 6]], [[0, 67, 6], [6, 62, 8]], [[0, 67, 6], [6, 69, 8]], [[0, 66, 12]],
    ],
    calm: [
      part('felt', 0, 0, 12, 12, .085, 1), part('felt', 2, 1, 0, 8, .05, 1), part('felt', 4, 2, 0, 8, .05, 2), part('felt', 6, 3, 0, 8, .055, 3),
      part('felt', 8, 1, 12, 7, .05, 3), part('felt', 10, 3, 0, 6, .045, 3), part('felt', 12, 2, 0, 6, .045, 2, { odd: true }),
    ],
    intense: { parts: [part('horn', 0, 0, 12, 7, .055, 1), part('horn', 8, 1, 0, 6, .05, 3), part('bass', 0, 0, 0, 14, .07, 2)], drums: [[0, 58, .17], [6, 74, .08], [8, 62, .12], [12, 180, .045]], fill: true },
    style: { pad: { voice: 'bow', gain: .014, from: 1 }, lead: ['felt', 'flute'], leadGain: [.19, .075], answer: 'flute', level: [1.2, .97] },
  },
  {
    // Drums first, in D phrygian, with low horns calling over them.
    name: 'Drums of the rim', bpm: 98,
    verse: [[38, 53, 57, 62], [38, 53, 57, 62], [39, 55, 58, 63], [38, 53, 57, 62], [43, 55, 58, 62], [41, 53, 57, 60], [39, 55, 58, 63], [33, 52, 57, 61]],
    bridge: [[34, 53, 58, 62], [41, 53, 57, 60], [43, 55, 58, 62], [38, 53, 57, 62], [39, 55, 58, 63], [36, 55, 60, 63], [33, 52, 57, 62], [33, 52, 57, 61]],
    theme: [
      [[0, 62, 3], [3, 63, 3], [6, 62, 8]], [[0, 57, 6], [8, 60, 6]], [[0, 63, 3], [3, 65, 3], [6, 67, 8]], [[0, 65, 6], [6, 62, 8]],
      [[0, 67, 3], [3, 70, 3], [6, 67, 8]], [[0, 69, 6], [6, 65, 8]], [[0, 67, 6], [6, 63, 8]], [[0, 64, 10]],
    ],
    calm: [part('bass', 0, 0, 0, 6, .075, 2), part('bass', 8, 0, 0, 6, .06, 2), part('pluck', 6, 3, 0, 4, .04, 4), part('pluck', 7, 2, 0, 4, .032, 4), part('pluck', 14, 1, 0, 4, .04, 0, { odd: true })],
    intense: {
      parts: [horn(0, 0, 12, 3), horn(6, 0, 12, 2), horn(11, 2, -12, 3)],
      drums: [[0, 58, .22], [2, 92, .07], [3, 92, .11], [6, 74, .15], [8, 58, .18], [10, 92, .08], [11, 92, .12], [14, 118, .1], [15, 118, .07], [4, 182, .06], [12, 190, .07]],
      fill: true,
    },
    style: { pad: { voice: 'bow', gain: .016, from: 1 }, lead: ['horn', 'horn'], leadGain: [.062, .062], answer: 'choir', beat: [[0, 66, .13], [3, 92, .06], [6, 92, .075], [8, 74, .1], [11, 92, .06], [14, 118, .055], [15, 118, .035], [4, 4200, .016], [12, 4200, .016]], level: [1.36, 1] },
  },
  {
    // F minor after hours: electric piano, a round bass and brushed hats, all a little behind the beat.
    name: 'Slipstream', bpm: 82,
    verse: [[41, 56, 60, 63], [37, 56, 60, 65], [34, 53, 56, 61], [39, 55, 58, 61], [32, 55, 60, 63], [37, 53, 56, 60], [36, 53, 55, 60], [36, 52, 58, 60]],
    bridge: [[34, 53, 56, 61], [39, 55, 58, 61], [32, 56, 60, 63], [37, 56, 60, 65], [43, 53, 58, 61], [41, 53, 56, 60], [36, 53, 55, 60], [36, 52, 58, 60]],
    theme: [
      [[2, 72, 5], [8, 68, 6]], [[2, 65, 10]], [[0, 65, 6], [6, 68, 3], [9, 70, 6]], [[0, 67, 10]],
      [[2, 72, 5], [8, 70, 6]], [[0, 68, 6], [6, 65, 8]], [[0, 67, 6], [6, 65, 8]], [[0, 64, 10]],
    ],
    calm: [
      part('bass', 0, 0, 0, 5, .095, 2), part('bass', 7, 0, 0, 2, .06, 2), part('bass', 10, 0, 0, 4, .08, 2),
      part('keys', 0, 1, 0, 9, .042, 1), part('keys', 0, 2, 0, 9, .042, 2), part('keys', 0, 3, 0, 9, .046, 3),
      part('keys', 10, 2, 0, 5, .036, 2), part('keys', 10, 3, 0, 5, .038, 3), part('keys', 13, 1, 12, 4, .028, 4, { odd: true }),
    ],
    intense: {
      parts: [part('synth', 0, 0, 12, 4, .045, 1), part('synth', 7, 0, 12, 2, .04, 1), part('synth', 10, 0, 12, 4, .045, 1)],
      drums: [[0, 54, .21], [7, 54, .1], [10, 54, .17], [4, 185, .085], [12, 185, .085], [2, 6500, .045], [6, 6500, .045], [8, 6500, .04], [11, 6500, .035], [14, 6500, .05]],
      fill: true,
    },
    style: { pad: null, lead: ['keys', 'flute'], leadGain: [.11, .066], answer: 'keys', beat: [[0, 54, .12], [10, 54, .09], [8, 185, .04], [2, 6500, .02], [4, 6500, .026], [6, 6500, .02], [11, 6500, .016], [12, 6500, .026], [14, 6500, .02]], swing: .28, level: [1.22, 1.16] },
  },
]

export const TRACKS: Record<Family, Track[]> = { menu: [menu], lobby: [lobby], skirmish: [...skirmish, ...anywhere], galaxy: [...galaxy, ...anywhere] }
/** The same tracks, each once, as the settings list them. */
export const PLAYLIST: { label: string; tracks: Track[] }[] = [
  { label: 'Anywhere', tracks: anywhere },
  { label: 'Skirmish', tracks: skirmish },
  { label: 'Galaxy map', tracks: galaxy },
]
