/**
 * Analyze PCM16 mono in short windows regardless of the capture buffer size.
 * Hold less than one window between packets. No utterance is stored here.
 */
import { rmsPcm16 } from './audio.js'

export class EnergyVad {
  constructor({ threshold = 0.02, startMs = 80, endMs = 600, shortEndMs = endMs, sampleRate = 16000, adaptive = false } = {}) {
    this.threshold = threshold
    this.startMs = startMs
    this.endMs = endMs
    this.shortEndMs = Math.min(endMs, shortEndMs)
    this.sampleRate = sampleRate
    this.adaptive = adaptive
    this.reset()
  }

  reset() {
    this.speaking = false
    this.speechMs = 0
    this.silenceMs = 0
    this.gaps = 0
    this.noise = 0
    this.learnedMs = 0
    this.tail = null
  }

  detect(level, ms) {
    // Quiet rooms can use a lower onset gate after a short noise estimate.
    // Keep a floor, and do not train on the current utterance.
    const gate = this.adaptive && this.learnedMs >= 200
      ? Math.max(this.threshold * 0.4, Math.min(this.threshold * 1.8, this.noise * 2.15))
      : this.threshold
    if (!this.speaking) {
      if (level >= gate) {
        if (!this.speechMs) {
          this.gaps = 0
          this.low = this.high = level
        }
        this.low = Math.min(this.low, level)
        this.high = Math.max(this.high, level)
        this.speechMs += ms
        this.silenceMs = 0
        if (this.speechMs + 1e-6 >= this.startMs) {
          // An abruptly starting steady fan or hum can cross a learned
          // quiet-room gate. Require variation before accepting such soft input.
          if (this.adaptive && this.high < this.threshold && this.high < this.low * 1.3) {
            // Give a quiet vowel enough time to change before learning it.
            if (this.speechMs < 100) return null
            this.speechMs = 0
            this.noise = level
            return null
          }
          this.speaking = true
          this.hadPause = false
          this.speechMs = 0
          return 'speech-start'
        }
      } else {
        this.silenceMs += ms
        // Bridge one short gap between syllables, never add it as speech.
        this.gaps += ms
        if (!this.adaptive || this.gaps > 20) this.speechMs = 0
        if (!this.speechMs && this.adaptive) {
          this.noise += (level - this.noise) * (this.learnedMs ? 0.08 : 1)
          this.learnedMs += ms
        }
      }
    } else if (level >= (this.adaptive ? Math.max(this.noise * 1.6, gate * 0.65) : gate)) {
      if (this.silenceMs >= 100) this.hadPause = true
      this.silenceMs = 0
      this.speechMs += ms
    } else {
      this.silenceMs += ms
      const short = !this.hadPause && this.startMs + this.speechMs <= 800
      if (this.silenceMs + 1e-6 >= (short ? this.shortEndMs : this.endMs)) {
        this.speaking = false
        this.speechMs = 0
        this.silenceMs = 0
        return 'speech-end'
      }
    }
    return null
  }

  // The optional callback preserves boundary order even when a large packet
  // contains multiple utterances. Frames passed to it are sample-aligned.
  push(pcm, sampleRate = this.sampleRate, visit) {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new RangeError('Invalid sample rate')
    if (sampleRate !== this.sampleRate) {
      this.reset()
      this.sampleRate = sampleRate
    }
    const width = Math.max(1, Math.round(sampleRate / 100)) * 2
    const ms = width * 500 / sampleRate
    const input = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm)
    const data = this.tail ? Buffer.concat([this.tail, input]) : input
    const events = []
    let pos = 0
    for (; pos + width <= data.length; pos += width) {
      const frame = data.subarray(pos, pos + width)
      const event = this.detect(rmsPcm16(frame), ms)
      if (event) events.push(event)
      visit?.(frame, event)
    }
    this.tail = pos < data.length ? Buffer.from(data.subarray(pos)) : null
    return events
  }
}
