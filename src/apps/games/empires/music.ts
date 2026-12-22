import { TRACKS, type Beat, type Family, type Instrument, type Part, type Track } from './tracks'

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
const family = (s: Scene): Family => s === 'skirmishCombat' ? 'skirmish' : s === 'galaxyAlarm' ? 'galaxy' : s

type Piece = {
  stop: (fade: number) => void
  /** Sixteenth-note step on the audio clock. */
  step: (step: number, at: number) => void
  /** The tempo right now: it leans into the next track's over the last bar. */
  bpm: () => number
  track: () => Track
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
  /** Tracks still to come, per location, shuffled; and the one picked last. */
  private bags: Partial<Record<Family, Track[]>> = {}
  private latest: Track | null = null
  /** Told when another track starts (the settings show which is playing). */
  onTrack: () => void = () => {}
  /** Tracks the player switched off, by name. */
  off: () => readonly string[] = () => []
  /** Sound test: stay on the picked track instead of moving on after it. */
  private held = false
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
      choir: wave(1, .6, .9, .35, .15, .25, .1, .05),
      synth: wave(...Array.from({ length: 14 }, (_, i) => 1 / (i + 1))),
      pluck: wave(1, .7, .5, .35, .25, .2, .12, .1, .07),
      keys: wave(1, .24, .05, .14, .02, 0, .05),
      flute: wave(1, .2, .09, .03),
      bell: wave(1, 0, 0, .42, 0, 0, 0, 0, 0, .17),
    }
    const n = Math.ceil(ctx.sampleRate * 0.41)
    this.noise = ctx.createBuffer(1, n, ctx.sampleRate)
    const d = this.noise.getChannelData(0)
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1
  }

  get currentScene() {
    return this.scene
  }

  get currentTrack() {
    return this.piece?.track().name ?? ''
  }

  /** The next track of a location: every one once in a shuffled order, never the same twice running. */
  private nextTrack(name: Family): Track {
    // (With every one of a place's tracks switched off, they all play: that is what the music's own switch is for.)
    const wanted = TRACKS[name].filter((t) => !this.off().includes(t.name))
    const all = wanted.length ? wanted : TRACKS[name]
    let bag = this.bags[name]?.filter((t) => all.includes(t) && !(all.length > 1 && t === this.latest))
    this.bags[name] = bag
    if (!bag?.length) {
      bag = [...all]
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[bag[i], bag[j]] = [bag[j], bag[i]]
      }
      // Not the one just heard, here or in the place before (some play in both).
      if (bag.length > 1 && bag[bag.length - 1] === this.latest) bag.reverse()
      this.bags[name] = bag
    }
    return (this.latest = bag.pop()!)
  }

  /** On to another track now. */
  skip() {
    if (this.disposed || this.scene === 'none' || TRACKS[family(this.scene)].length < 2) return
    this.piece?.stop(.6)
    this.piece = null
    this.play(this.scene)
  }

  /**
   * Shell locations only. Combat and GC-alarm variants are chosen automatically
   * (heat / `galaxyThreat`), never passed here.
   */
  setScene(scene: 'menu' | 'lobby' | 'skirmish' | 'galaxy' | 'none') {
    if (this.disposed) return
    this.base = scene
    this.held = false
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

  /** Sound-test: play any piece directly, including combat / alarm variants, and stay on its track.
   * `track`: which of the location's (by name); otherwise the one playing, or the next. */
  preview(scene: MusicScene, track?: string) {
    if (this.disposed) return
    this.held = true
    if (scene !== 'none' && track && track !== this.currentTrack) {
      const name = family(scene)
      const pick = TRACKS[name].find((t) => t.name === track)
      if (pick) {
        this.piece?.stop(.6)
        this.piece = null
        this.bags[name] = [...TRACKS[name].filter((t) => t !== pick), pick]
      }
    }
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
    this.onTrack()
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
    const now = this.ctx.currentTime
    if (this.next < now - 0.05) {
      this.next = now + 0.02
    }
    const horizon = now + 0.3
    while (this.next < horizon) {
      this.piece.step(this.stepN, this.next)
      this.next += 15 / this.piece.bpm()
      this.stepN++
    }
  }

  /** A small ensemble. Each desk has a fixed seat and separate bow attacks.
   * Pitch settles before the filter opens, then the upper partials die first. */
  private note(bus: AudioNode, at: number, midi: number, len: number, voice: Instrument, level: number, detune = 0) {
    const ctx = this.ctx
    // Individual entrances lag the conductor by slightly different
    // amounts. Groove stays anchored because this never advances the clock.
    at += Math.random() * (voice === 'bow' ? .029 : .012)
    level *= .88 + Math.random() * .23
    const osc = ctx.createOscillator()
    osc.setPeriodicWave(this.waves[voice])
    const hz = 440 * semi(midi - 69)
    osc.frequency.value = hz
    const pluck = voice === 'felt' || voice === 'pluck' || voice === 'keys' || voice === 'bell'
    const attack = Math.min(len * .3, { felt: .005, horn: .068, bow: .42, bass: .046, choir: .55, synth: .008, pluck: .003, keys: .006, flute: .09, bell: .002 }[voice])
    // Delayed vibrato and slow pitch wander without a live LFO per desk.
    const curve = new Float32Array(Math.ceil(len * 48) + 1)
    const rate = 4.3 + Math.random() * 1.2
    const depth = { bow: 8, horn: 5, felt: 1, bass: 1, choir: 11, synth: 2, pluck: 1, keys: 2, flute: 10, bell: 0 }[voice]
    let drift = 0
    for (let i = 0; i < curve.length; i++) {
      const t = i * len / (curve.length - 1)
      drift = drift * .93 + (Math.random() - .5) * 1.7
      const onset = Math.max(0, 1 - t / attack)
      const vibrato = Math.min(1, Math.max(0, (t - attack) * 3)) * Math.sin(2 * Math.PI * rate * t)
      curve[i] = detune + drift + (pluck ? 6 : -13) * onset + vibrato * depth
    }
    osc.detune.setValueCurveAtTime(curve, at, len)
    const filter = ctx.createBiquadFilter()
    filter.Q.value = -3
    const bright = hz * { bow: 5, horn: 7, felt: 7, bass: 7, choir: 3.6, synth: 8, pluck: 9, keys: 5, flute: 4, bell: 14 }[voice] * (.82 + Math.random() * .37)
    filter.frequency.setValueAtTime(hz * 1.6, at)
    filter.frequency.exponentialRampToValueAtTime(bright, at + attack)
    filter.frequency.exponentialRampToValueAtTime(hz * 1.25, at + len)
    const amp = ctx.createGain()
    const g = amp.gain
    g.setValueAtTime(0, at)
    g.linearRampToValueAtTime(level, at + attack)
    if (!pluck) g.linearRampToValueAtTime(level * .78, at + len * .78)
    const end = at + len + { felt: .36, bow: .7, horn: .16, bass: .16, choir: .9, synth: .12, pluck: .2, keys: .5, flute: .2, bell: 1.7 }[voice]
    g.exponentialRampToValueAtTime(.0001, end)
    osc.connect(filter).connect(amp).connect(bus)
    osc.start(at)
    osc.stop(end + .01)
    // The second player shares a filter and amplitude envelope. The main
    // string desks already have partners seated on opposite sides.
    if (voice === 'horn' || voice === 'choir' || voice === 'synth' || (voice === 'bow' && level > .037)) {
      const partner = ctx.createOscillator()
      partner.setPeriodicWave(this.waves[voice])
      partner.frequency.value = hz * semi((detune > 0 ? -.079 : .083) + Math.random() * .021)
      const blend = ctx.createGain()
      blend.gain.value = .46
      partner.connect(blend).connect(filter)
      partner.start(at + .012 + Math.random() * .015)
      partner.stop(end)
    }
    if (voice !== 'bass' && voice !== 'synth' && voice !== 'bell') {
      // Bow contact, valve breath or hammer felt. A fresh section of
      // noise per note goes through its own moving body resonance.
      const breath = ctx.createBufferSource()
      breath.buffer = this.noise
      breath.playbackRate.value = .85 + Math.random() * .24
      const body = ctx.createBiquadFilter()
      body.type = 'bandpass'
      body.frequency.setValueAtTime(Math.min(3900, 1370 + hz * 2), at)
      body.frequency.exponentialRampToValueAtTime(640 + hz, at + .21)
      const levelNode = ctx.createGain()
      levelNode.gain.setValueAtTime(0, at)
      levelNode.gain.linearRampToValueAtTime(level * (pluck ? .52 : .29), at + (pluck ? .003 : .036))
      levelNode.gain.exponentialRampToValueAtTime(.00001, at + (pluck ? .09 : .25))
      breath.connect(body).connect(levelNode).connect(bus)
      breath.start(at, Math.random() * .09)
      breath.stop(at + .26)
    }
  }

  /** A hi-hat or a shaker: a breath of high noise. */
  private hat(bus: AudioNode, at: number, hz: number, level: number) {
    const ctx = this.ctx
    const src = ctx.createBufferSource()
    src.buffer = this.noise
    const tone = ctx.createBiquadFilter()
    tone.type = 'highpass'
    tone.frequency.value = hz * (.94 + Math.random() * .12)
    const g = ctx.createGain()
    const len = .045 + Math.random() * .03
    g.gain.setValueAtTime(0, at)
    g.gain.linearRampToValueAtTime(level * (.8 + Math.random() * .4), at + .002)
    g.gain.exponentialRampToValueAtTime(.0001, at + len)
    src.connect(tone).connect(g).connect(bus)
    src.start(at, Math.random() * .3)
    src.stop(at + len)
  }

  /** Two membrane modes and the filtered sound of the stick or snare wires. */
  private drum(bus: AudioNode, at: number, hz: number, level: number) {
    const ctx = this.ctx
    at += Math.random() * .008
    level *= .91 + Math.random() * .17
    hz *= .975 + Math.random() * .05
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
    let track = this.nextTrack(name)
    // Once the 32 bars are through, the location's next track. The last bar already belongs to it:
    // its closing chord leads into the new key, and the tempo leans over to the new one.
    let coming = track
    let bpm = track.bpm
    const out = this.ctx.createGain()
    out.connect(this.duck)
    const t = this.ctx.currentTime
    out.gain.setValueAtTime(0, t)
    out.gain.linearRampToValueAtTime(1.04, t + .75)
    const seats = [-.81, -.39, 0, .42, .84].map((pan) => {
      const seat = this.ctx.createStereoPanner()
      seat.pan.value = pan
      seat.connect(out)
      return seat
    })
    return {
      bpm: () => bpm,
      track: () => track,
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
        if (step && !bar && !s && track !== coming) {
          track = coming
          this.onTrack()
        }
        if (bar === 31 && !s) coming = this.held || TRACKS[name].length < 2 ? track : this.nextTrack(name)
        bpm = bar === 31 ? track.bpm + ((coming.bpm - track.bpm) * s) / 16 : track.bpm
        const unit = 15 / bpm
        const lead = bar === 31 ? coming : track
        const chord = (section === 2 ? track.bridge : lead.verse)[i]
        const [root, low, mid, top] = chord
        const combat = this.scene === 'skirmishCombat'
        const alarm = this.scene === 'galaxyAlarm'
        const style = track.style
        const level = style?.level[combat || alarm ? 1 : 0] ?? 1
        const strength = [.86, 1, .75, 1.08][section] * (i === 7 ? .8 : 1) * level
        if (style?.swing && s % 2) at += style.swing * unit
        const play = (seat: number, pitch: number, length: number, voice: Instrument, gain: number, cents = 0) =>
          this.note(seats[seat], at + seat * .003, pitch, length * unit, voice, gain * strength, cents)
        const beats = (list: Beat[]) => {
          for (const [start, hz, gain] of list) {
            if (s !== start) continue
            if (hz >= 1000) this.hat(seats[s % 4 ? 3 : 1], at, hz, gain * level)
            else this.drum(seats[hz > 140 ? 3 : 2], at, hz, gain * level)
          }
        }
        // A track with a band of its own: its held chords, its theme and who answers it.
        if (style) {
          const { pad, lead: [first, second], leadGain, answer } = style
          if (!s && pad && section >= (pad.from ?? 0)) {
            for (let k = 1; k <= 3; k++) {
              play(k - 1, chord[k], 16, pad.voice, pad.gain, -4 - k)
              play(k + 1, chord[k], 15, pad.voice, pad.gain * .9, 3 + k)
            }
          }
          if (section !== 2) {
            for (const [start, pitch, len] of lead.theme[i]) {
              if (s !== start) continue
              play(section === 1 ? 3 : 1, pitch, len, section === 1 ? second : first, leadGain[section === 1 ? 1 : 0], -4)
              if (section === 3) play(3, pitch - 12, len, second, leadGain[1] * .5, 6)
            }
          }
          if (answer && section > 1 && (s === 3 || s === 10)) play(4, (s === 3 ? mid : top) + 12, 6, answer, leadGain[answer === first ? 0 : 1] * .55, 4)
          if (!combat && !alarm && style.beat && bar > 3) beats(style.beat)
        }
        if (!s && !style) {
          play(2, root, 15, 'bass', .071)
          for (let k = 1; k <= 3; k++) {
            play(k - 1, chord[k], 16, 'bow', .034, -4 - k)
            play(k + 1, chord[k], 15, 'bow', .03, 3 + k)
          }
        }
        // In the bridge the inner voice takes over the melody. Bring the
        // main theme back with a high, displaced answer in the last eight.
        if (name === 'menu' && section !== 2) {
          for (const [start, pitch, len] of lead.theme[i]) {
            if (s !== start) continue
            play(1, pitch, len, 'horn', .084, -3)
            play(3, pitch - 12, len, 'horn', .058, 5)
          }
        }
        if (name !== 'menu' && !style && section !== 2) {
          for (const [start, pitch, len] of lead.theme[i]) {
            if (s !== start) continue
            const brass = combat || alarm || section === 1
            const seat = section === 1 ? 3 : 1
            play(seat, pitch, len, brass ? 'horn' : 'bow', brass ? .058 : .075, -4)
            if (section === 3 || (combat && len > 6)) {
              play(4 - seat, pitch - 12, len, 'bow', .041, 6)
            }
          }
        }
        if (!style && (section === 2 || section === 3) && (s === 3 || s === 10)) {
          play(4, (s === 3 ? mid : top) + 12, 6, 'bow', .04, 4)
        }
        if (name === 'lobby' || (name === 'menu' && section > 0)) {
          const index = [0, 3, 6, 8, 10, 14].indexOf(s)
          if (index >= 0 && (i !== 7 || s < 10)) {
            const line = i % 2 ? [mid, top, low + 12, mid, low, top] : [low, mid, top, mid + 12, low + 12, top]
            play(index % 2 ? 3 : 1, line[index], 5, 'felt', name === 'lobby' ? .105 : .051)
          }
        }
        const accompany = (parts: Part[]) => {
          for (const p of parts) {
            if (p.s === s && (!p.odd || i % 2) && section >= (p.from ?? 0)) play(p.seat, chord[p.v] + (p.up ?? 0), p.len, p.voice ?? 'felt', p.gain, p.cents)
          }
        }
        if (!combat || style) accompany(track.calm)
        if (combat || alarm) {
          accompany(track.intense.parts)
          beats(track.intense.drums)
          if (track.intense.fill && i % 4 === 3 && s >= 14) this.drum(seats[3], at, 178 + s, .045)
        }
        if (name === 'menu' && section !== 2) {
          if (s === 0 || s === 10) this.drum(seats[2], at, s ? 83 : 59, s ? .125 : .205)
          if (s === 12 || (i % 4 === 3 && s >= 14)) this.drum(seats[3], at, 178 + s, s >= 14 ? .045 : .077)
        }
      },
    }
  }
}
