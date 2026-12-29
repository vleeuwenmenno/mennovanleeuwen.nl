// The microphone's sound for a voice call (src/data/voiceCall.ts), in the audio thread: brought down to
// 16 kHz and handed over in pieces of 512 samples (32 ms), as 16-bit numbers. Plain JavaScript: a
// worklet is loaded as it is.
registerProcessor(
  'voice-capture',
  class extends AudioWorkletProcessor {
    constructor() {
      super()
      this.step = sampleRate / 16000
      this.held = []
      this.at = 0
      this.out = []
    }
    process(inputs) {
      const channel = inputs[0][0]
      if (!channel) return true
      for (const x of channel) this.held.push(x)
      while (this.at + this.step < this.held.length) {
        const from = Math.floor(this.at)
        const to = Math.max(from + 1, Math.floor(this.at + this.step))
        let sum = 0
        for (let i = from; i < to; i++) sum += this.held[i]
        this.out.push(Math.max(-1, Math.min(1, sum / (to - from))) * 32767)
        this.at += this.step
      }
      const used = Math.floor(this.at)
      this.held.splice(0, used)
      this.at -= used
      while (this.out.length >= 512) {
        const piece = Int16Array.from(this.out.splice(0, 512))
        this.port.postMessage(piece.buffer, [piece.buffer])
      }
      return true
    }
  },
)
