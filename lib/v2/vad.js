/**
 * Desktop Pilot v2 — small energy-based voice activity detector.
 *
 * The caller supplies fixed-length PCM16 chunks. The detector reports only
 * speech-start / speech-end boundaries; it never keeps a full utterance in
 * memory — VoiceBus owns the utterance and its pre-roll.
 */
import { pcm16DurationMs, rmsPcm16 } from './audio.js'

export class EnergyVad {
  constructor({ threshold = 0.02, startMs = 120, endMs = 600, sampleRate = 16000 } = {}) {
    this.threshold = threshold
    this.startMs = startMs
    this.endMs = endMs
    this.sampleRate = sampleRate
    this.speaking = false
    this.speechMs = 0
    this.silenceMs = 0
  }

  reset() {
    this.speaking = false
    this.speechMs = 0
    this.silenceMs = 0
  }

  /**
   * Feed one PCM16 chunk. Returns zero or more of:
   *   'speech-start', 'speech-end'
   */
  push(pcm, sampleRate = this.sampleRate) {
    const duration = pcm16DurationMs(pcm, sampleRate)
    const rms = rmsPcm16(pcm)
    const events = []
    if (!this.speaking) {
      if (rms >= this.threshold) {
        this.speechMs += duration
        if (this.speechMs >= this.startMs) {
          this.speaking = true
          this.speechMs = 0
          this.silenceMs = 0
          events.push('speech-start')
        }
      } else {
        this.speechMs = 0
      }
    } else if (rms >= this.threshold) {
      this.silenceMs = 0
      this.speechMs += duration
    } else {
      this.silenceMs += duration
      if (this.silenceMs >= this.endMs) {
        this.speaking = false
        this.speechMs = 0
        this.silenceMs = 0
        events.push('speech-end')
      }
    }
    return events
  }
}
