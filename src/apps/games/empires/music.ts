export type MusicScene =
  | 'menu'
  | 'lobby'
  | 'skirmish'
  | 'skirmishCombat'
  | 'galaxy'
  | 'galaxyAlarm'
  | 'none'

const semi = (n: number) => Math.pow(2, n / 12)

type Scene = Exclude<MusicScene, 'none'>
type Instrument = 'bow' | 'horn' | 'felt' | 'bass'
const family = (s: Scene) => s === 'skirmishCombat' ? 'skirmish' : s === 'galaxyAlarm' ? 'galaxy' : s

// Bass and three inner voices in MIDI, one bar per voicing. Keep common
// tones in place over moving bass lines. The bridge opens into a new key.
const chords = {
  d: [38, 53, 57, 64], bFlat: [34, 53, 57, 62], c: [36, 52, 55, 62], g: [43, 53, 58, 62],
  f: [41, 52, 57, 60], a: [33, 52, 55, 61], e: [40, 55, 59, 62], b: [35, 54, 57, 62],
  G: [43, 55, 59, 64], C: [36, 55, 59, 64], am: [33, 55, 60, 64], B: [35, 54, 57, 63],
  ef: [39, 55, 58, 62], dmA: [33, 53, 57, 62], sus: [33, 52, 55, 62], D: [38, 54, 57, 64],
}
const { d, bFlat, c, g, f, a, e, b, G, C, am, B, ef, dmA, sus, D } = chords
const scores = {
  menu: { bpm: 96, verse: [d,bFlat,f,c,g,d,sus,a], bridge: [ef,g,d,dmA,bFlat,c,sus,D] },
  lobby: { bpm: 82, verse: [G,b,C,D,e,C,am,D], bridge: [am,e,G,D,C,am,b,B] },
  skirmish: { bpm: 88, verse: [d,dmA,bFlat,g,ef,c,sus,a], bridge: [g,ef,bFlat,c,d,f,g,a] },
  galaxy: { bpm: 70, verse: [e,C,b,am,G,D,C,B], bridge: [am,c,G,b,C,am,e,B] },
}

// [sixteenth, MIDI pitch, length in sixteenths]. Leave room after the
// syncopated call. Its answer contracts and climbs before the cadence.
const title: [number, number, number][][] = [
  [[2,57,3],[5,64,2],[8,65,7]], [[3,62,4],[9,57,5]],
  [[0,60,6],[7,64,2],[10,69,5]], [[0,67,9]],
  [[2,58,3],[5,65,2],[8,67,4],[13,65,2]], [[0,64,4],[5,62,8]],
  [[0,57,3],[4,64,3],[8,67,7]], [[0,64,5],[6,61,7]],
]

type Piece = {
  stop: (fade: number) => void
  /** Sixteenth-note step on the audio clock. */
  step: (step: number, at: number) => void
  bpm: number
}

/** Adaptive score on the music bus — one live piece at a time. */
export class MusicDirector {
  private ctx: AudioContext
  private master: GainNode
  private duck: GainNode
  private scene: MusicScene = 'none'
  /** Location the shell asked for (menu/lobby/skirmish/galaxy), before combat/alarm flips. */
  private base: 'menu' | 'lobby' | 'skirmish' | 'galaxy' | 'none' = 'none'
  private piece: Piece | null = null
  private combat = false
  private alarmUntil = 0
  private raf = 0
  private next = 0
  private stepN = 0
  private disposed = false
  private noise: AudioBuffer
  private waves: Record<Instrument, PeriodicWave>

  constructor(ctx: AudioContext, musicBus: GainNode) {
    this.ctx = ctx
    this.duck = ctx.createGain()
    this.duck.gain.value = 1
    this.master = ctx.createGain()
    this.master.gain.value = 1
    this.duck.connect(this.master).connect(musicBus)
    // Two dark reflections, shared across scene changes. The dry ensemble
    // already spans the stereo field so keep the returns well below it.
    for (const [time, pan] of [[0.119, -0.75], [0.193, 0.75]]) {
      const delay = ctx.createDelay()
      delay.delayTime.value = time
      const filter = ctx.createBiquadFilter()
      filter.frequency.value = 2300
      const side = ctx.createStereoPanner()
      side.pan.value = pan
      const level = ctx.createGain()
      level.gain.value = 0.16
      this.duck.connect(delay).connect(filter).connect(side).connect(level).connect(this.master)
    }
    const wave = (...partials: number[]) =>
      ctx.createPeriodicWave(new Float32Array(partials.length + 1), Float32Array.of(0, ...partials))
    this.waves = {
      bow: wave(1, .53, .34, .18, .24, .08, .11, .13, .04, .06, .04),
      horn: wave(.68, 1, .68, .47, .28, .22, .08, .04),
      felt: wave(1, .44, .12, .18, .035, .08),
      bass: wave(1, .49, .19, .12, .04),
    }
    const n = Math.ceil(ctx.sampleRate * 0.38)
    this.noise = ctx.createBuffer(1, n, ctx.sampleRate)
    const d = this.noise.getChannelData(0)
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1
  }

  get currentScene() {
    return this.scene
  }

  /**
   * Shell locations only. Combat and GC-alarm variants are chosen automatically
   * (heat / `galaxyThreat`), never passed here.
   */
  setScene(scene: 'menu' | 'lobby' | 'skirmish' | 'galaxy' | 'none') {
    if (this.disposed) return
    this.base = scene
    if (scene !== 'skirmish') this.combat = false
    if (scene === 'none') {
      this.play('none')
      return
    }
    if (scene === 'skirmish') this.play(this.combat ? 'skirmishCombat' : 'skirmish')
    else if (scene === 'galaxy') this.play(performance.now() < this.alarmUntil ? 'galaxyAlarm' : 'galaxy')
    else this.play(scene)
  }

  /** Combat heat 0..~6 from the battle loop. Flips skirmish ↔ skirmishCombat with hysteresis. */
  setHeat(heat: number) {
    if (this.base !== 'skirmish') return
    // Enter on the first real volley; leave only after the fight has gone quiet.
    if (!this.combat && heat > 0.45) {
      this.combat = true
      this.play('skirmishCombat')
    } else if (this.combat && heat < 0.12) {
      this.combat = false
      this.play('skirmish')
    }
  }

  /** Galactic conquest: something hostile just happened. Holds alarm music for a while. */
  galaxyThreat(seconds = 16) {
    this.alarmUntil = performance.now() + seconds * 1000
    if (this.base === 'galaxy') this.play('galaxyAlarm')
  }

  /** Sound-test: play any piece directly, including combat / alarm variants. */
  preview(scene: MusicScene) {
    if (this.disposed) return
    if (scene === 'none') {
      this.base = 'none'
      this.combat = false
      this.alarmUntil = 0
      this.play('none')
      return
    }
    if (scene === 'skirmishCombat') {
      this.base = 'skirmish'
      this.combat = true
      this.play('skirmishCombat')
      return
    }
    if (scene === 'galaxyAlarm') {
      this.base = 'galaxy'
      this.alarmUntil = performance.now() + 60_000
      this.play('galaxyAlarm')
      return
    }
    if (scene === 'skirmish') {
      this.base = 'skirmish'
      this.combat = false
      this.play('skirmish')
      return
    }
    if (scene === 'galaxy') {
      this.base = 'galaxy'
      this.alarmUntil = 0
      this.play('galaxy')
      return
    }
    this.base = scene
    this.combat = false
    this.play(scene)
  }

  duckFor(seconds: number) {
    if (this.disposed) return
    const t = this.ctx.currentTime
    const g = this.duck.gain
    g.cancelScheduledValues(t)
    g.setValueAtTime(g.value, t)
    g.linearRampToValueAtTime(0.1, t + 0.12)
    g.linearRampToValueAtTime(0.1, t + Math.max(0.5, seconds - 0.5))
    g.linearRampToValueAtTime(1, t + seconds)
  }

  kick() {
    if (this.disposed || this.scene === 'none') return
    if (this.next < this.ctx.currentTime) this.next = this.ctx.currentTime + 0.04
    this.startLoop()
    this.scheduleAhead()
  }

  tick(dt: number) {
    if (this.disposed || this.scene === 'none') return
    if (this.base === 'galaxy' && this.scene === 'galaxyAlarm' && performance.now() >= this.alarmUntil) {
      this.play('galaxy')
    }
    this.scheduleAhead()
    void dt
  }

  dispose() {
    this.disposed = true
    this.stopLoop()
    this.piece?.stop(0.05)
    this.piece = null
    try {
      this.duck.disconnect()
      this.master.disconnect()
    } catch {
      /* ignore */
    }
  }

  // --- Piece switching ------------------------------------------------------------------------------------

  private play(scene: MusicScene) {
    if (this.disposed) return
    if (scene === this.scene && this.piece) {
      this.kick()
      return
    }
    const prev = this.piece
    // Battle and map variations share tempo, harmony and sustained parts.
    // Change the orchestration at the next unscheduled subdivision. Notes
    // already sounding finish naturally, even on a mid-phrase reversal.
    if (prev && scene !== 'none' && this.scene !== 'none' && family(scene) === family(this.scene)) {
      this.scene = scene
      this.kick()
      return
    }
    this.piece = null
    const fade = scene === 'none' ? 0.9 : 1.4
    // Crossfade: old piece keeps playing while it dies; new piece fades in under it.
    prev?.stop(fade)
    this.scene = scene
    this.stepN = 0
    this.next = this.ctx.currentTime + 0.08
    if (scene === 'none') {
      this.stopLoop()
      return
    }
    this.piece = this.build(scene)
    this.startLoop()
    this.scheduleAhead()
  }

  private startLoop() {
    if (this.raf || this.disposed) return
    const loop = (now: number) => {
      this.raf = 0
      if (this.disposed || this.scene === 'none') return
      if (this.base === 'galaxy' && this.scene === 'galaxyAlarm' && now >= this.alarmUntil) this.play('galaxy')
      this.scheduleAhead()
      if (!this.raf) this.raf = requestAnimationFrame(loop)
    }
    this.raf = requestAnimationFrame(loop)
  }

  private stopLoop() {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  private scheduleAhead() {
    if (!this.piece || this.disposed) return
    if (this.ctx.state !== 'running') return
    const stepDur = 60 / this.piece.bpm / 4
    const now = this.ctx.currentTime
    if (this.next < now - 0.05) {
      this.next = now + 0.02
    }
    const horizon = now + 0.3
    while (this.next < horizon) {
      this.piece.step(this.stepN, this.next)
      this.next += stepDur
      this.stepN++
    }
  }

  /** A small ensemble. Each desk has a fixed seat and separate bow attacks.
   * Pitch settles before the filter opens, then the upper partials die first. */
  private note(bus: AudioNode, at: number, midi: number, len: number, voice: Instrument, level: number, detune = 0) {
    const ctx = this.ctx
    const osc = ctx.createOscillator()
    osc.setPeriodicWave(this.waves[voice])
    const hz = 440 * semi(midi - 69)
    osc.frequency.value = hz
    const pluck = voice === 'felt'
    const attack = Math.min(len * .3, { felt: .005, horn: .068, bow: .42, bass: .046 }[voice])
    osc.detune.setValueAtTime(detune - (pluck ? -6 : 13), at)
    osc.detune.linearRampToValueAtTime(detune, at + attack)
    osc.detune.linearRampToValueAtTime(detune * .45, at + len)
    const filter = ctx.createBiquadFilter()
    filter.Q.value = -3
    const bright = hz * (voice === 'bow' ? 4 : 7)
    filter.frequency.setValueAtTime(hz * 1.6, at)
    filter.frequency.exponentialRampToValueAtTime(bright, at + attack)
    filter.frequency.exponentialRampToValueAtTime(hz * 1.25, at + len)
    const amp = ctx.createGain()
    const g = amp.gain
    g.setValueAtTime(0, at)
    g.linearRampToValueAtTime(level, at + attack)
    if (!pluck) g.linearRampToValueAtTime(level * .78, at + len * .78)
    const end = at + len + (pluck ? .36 : voice === 'bow' ? .7 : .16)
    g.exponentialRampToValueAtTime(.0001, end)
    osc.connect(filter).connect(amp).connect(bus)
    osc.start(at)
    osc.stop(end + .01)
  }

  /** Two membrane modes and the filtered sound of the stick or snare wires. */
  private drum(bus: AudioNode, at: number, hz: number, level: number) {
    const ctx = this.ctx
    const snare = hz > 140
    const len = snare ? .26 : .73
    for (const ratio of [1, 1.59]) {
      const osc = ctx.createOscillator()
      osc.frequency.setValueAtTime(hz * ratio * 2.3, at)
      osc.frequency.exponentialRampToValueAtTime(hz * ratio, at + .036)
      osc.frequency.linearRampToValueAtTime(hz * ratio * .93, at + len)
      const g = ctx.createGain()
      g.gain.setValueAtTime(0, at)
      g.gain.linearRampToValueAtTime(level / (ratio * ratio), at + .002)
      g.gain.exponentialRampToValueAtTime(.0001, at + len / ratio)
      osc.connect(g).connect(bus)
      osc.start(at)
      osc.stop(at + len / ratio)
    }
    const stick = ctx.createBufferSource()
    stick.buffer = this.noise
    const skin = ctx.createBiquadFilter()
    skin.type = 'bandpass'
    skin.frequency.value = snare ? 2450 : 930
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, at)
    g.gain.linearRampToValueAtTime(level * (snare ? 2 : .8), at + .001)
    g.gain.exponentialRampToValueAtTime(.0001, at + (snare ? .27 : .08))
    stick.connect(skin).connect(g).connect(bus)
    stick.start(at, Math.random() * .08)
  }

  private build(scene: Scene): Piece {
    const name = family(scene)
    const { bpm, verse, bridge } = scores[name]
    const unit = 15 / bpm
    const out = this.ctx.createGain()
    out.connect(this.duck)
    const t = this.ctx.currentTime
    out.gain.setValueAtTime(0, t)
    out.gain.linearRampToValueAtTime(1.15, t + .75)
    const seats = [-.63, -.26, 0, .31, .68].map((pan) => {
      const seat = this.ctx.createStereoPanner()
      seat.pan.value = pan
      seat.connect(out)
      return seat
    })
    return {
      bpm,
      stop: (fade) => {
        const now = this.ctx.currentTime
        const level = out.gain.value
        out.gain.cancelScheduledValues(now)
        out.gain.setValueAtTime(level, now)
        out.gain.linearRampToValueAtTime(0, now + fade)
        setTimeout(() => out.disconnect(), fade * 1000 + 80)
      },
      step: (step, at) => {
        const bar = Math.floor(step / 16) % 32
        const section = Math.floor(bar / 8)
        const i = bar % 8
        const s = step % 16
        const chord = (section === 2 ? bridge : verse)[i]
        const [root, low, mid, top] = chord
        const combat = this.scene === 'skirmishCombat'
        const alarm = this.scene === 'galaxyAlarm'
        const strength = [.86, 1, .75, 1.08][section] * (i === 7 ? .8 : 1)
        const play = (seat: number, pitch: number, length: number, voice: Instrument, gain: number, cents = 0) =>
          this.note(seats[seat], at + seat * .003, pitch, length * unit, voice, gain * strength, cents)
        if (!s) {
          play(2, root, 15, 'bass', .071)
          for (let k = 1; k <= 3; k++) {
            play(k - 1, chord[k], 16, 'bow', .034, -4 - k)
            play(k + 1, chord[k], 15, 'bow', .03, 3 + k)
          }
        }
        // In the bridge the inner voice takes over the melody. Bring the
        // main theme back with a high, displaced answer in the last eight.
        if (name === 'menu' && section !== 2) {
          for (const [start, pitch, len] of title[i]) {
            if (s !== start) continue
            play(1, pitch, len, 'horn', .084, -3)
            play(3, pitch - 12, len, 'horn', .058, 5)
          }
        }
        if ((section === 2 || section === 3) && (s === 3 || s === 10)) {
          play(4, (s === 3 ? mid : top) + 12, 6, 'bow', .04, 4)
        }
        if (name === 'lobby' || (name === 'menu' && section > 0)) {
          const index = [0, 3, 6, 8, 10, 14].indexOf(s)
          if (index >= 0 && (i !== 7 || s < 10)) {
            const line = i % 2 ? [mid, top, low + 12, mid, low, top] : [low, mid, top, mid + 12, low + 12, top]
            play(index % 2 ? 3 : 1, line[index], 5, 'felt', name === 'lobby' ? .105 : .051)
          }
        }
        if (name === 'galaxy' && (s === 0 || s === 9 || (i % 2 && s === 12))) {
          const pitch = (s === 0 ? top : s === 9 ? low : mid) + 12
          play(s ? 0 : 4, pitch, 11, 'felt', s ? .055 : .09)
          play(s ? 4 : 0, pitch + 19, 4, 'felt', .015, 11)
        }
        if (alarm && [0, 3, 6, 8, 11, 14].includes(s)) {
          play(1, (s % 8 === 3 ? mid : low) - 12, 2, 'horn', .09)
          if (s % 8 === 0) this.drum(seats[2], at, 92, .125)
        }
        if (name === 'skirmish' && !combat && (s === 6 || (i % 2 && s === 12))) {
          play(s === 6 ? 0 : 4, s === 6 ? top : mid, 10, 'felt', .064)
        }
        if (combat || (name === 'menu' && section !== 2)) {
          if (s === 0 || s === 10 || (combat && (s === 3 || s === 6))) {
            this.drum(seats[2], at, s ? 83 : 59, s ? .125 : .205)
            if (combat) play(1, s === 6 ? mid - 12 : root + 12, s ? 2 : 3, 'horn', .084)
          }
          if (s === 12 || (combat && s === 4) || (i % 4 === 3 && s >= 14)) {
            this.drum(seats[3], at, 178 + s, s >= 14 ? .045 : .077)
          }
          if (combat && s === 8 && i % 2 === 0) play(3, top, 7, 'horn', .065)
        }
      },
    }
  }
}
