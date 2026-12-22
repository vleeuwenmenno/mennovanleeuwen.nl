// The scores music.ts plays, as data. Every track is 32 bars: verse, verse, bridge, verse. Menu and
// lobby have one each; skirmish and the galaxy map have several, played in a shuffled order.

/** A bass note and three inner voices, in MIDI. */
export type Chord = number[]
/** Per bar, notes as [sixteenth, MIDI pitch, length in sixteenths]. */
export type Phrase = [start: number, midi: number, duration: number][][]
export type Instrument = 'bow' | 'horn' | 'felt' | 'bass'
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
}
/** The layer a fight (skirmish) or a threat (galaxy) adds, without restarting the phrase. */
export type Layer = {
  parts: Part[]
  /** Drums as [sixteenth, pitch in Hz, level]. */
  drums: [number, number, number][]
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

export const TRACKS: Record<Family, Track[]> = { menu: [menu], lobby: [lobby], skirmish, galaxy }
