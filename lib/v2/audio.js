/**
 * Desktop Pilot v2 — media/audio helpers.
 *
 * The WebSocket transport uses a 13-byte binary media header:
 *   1B kind (1=video, 2=audio) | 4B session seq | 4B frame seq | 4B timestamp ms
 * followed by the payload (video JPEG or audio PCM16 little-endian).
 */

export const MEDIA_HEADER_BYTES = 13
export const MEDIA_KIND_VIDEO = 1
export const MEDIA_KIND_AUDIO = 2

export function encodeMediaFrameHeader(kind, sessionSeq, frameSeq, timestamp) {
  const header = Buffer.alloc(MEDIA_HEADER_BYTES)
  header.writeUInt8(Number(kind) & 0xff, 0)
  header.writeUInt32BE(Number(sessionSeq) >>> 0, 1)
  header.writeUInt32BE(Number(frameSeq) >>> 0, 5)
  header.writeUInt32BE(Number(timestamp) >>> 0, 9)
  return header
}

export function encodeMediaFrame({ kind, sessionSeq, frameSeq, timestamp, payload }) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
  return Buffer.concat([encodeMediaFrameHeader(kind, sessionSeq, frameSeq, timestamp), body])
}

/** Returns null for a truncated or malformed frame. */
export function decodeMediaFrame(buffer) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (data.length < MEDIA_HEADER_BYTES) return null
  return {
    kind: data.readUInt8(0),
    sessionSeq: data.readUInt32BE(1),
    frameSeq: data.readUInt32BE(5),
    timestamp: data.readUInt32BE(9),
    payload: data.subarray(MEDIA_HEADER_BYTES),
  }
}

/** Root-mean-square of signed PCM16 samples, normalized to 0..1. */
export function rmsPcm16(buffer) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  const samples = Math.floor(data.length / 2)
  if (!samples) return 0
  let sum = 0
  for (let i = 0; i < samples; i++) {
    const value = data.readInt16LE(i * 2) / 32768
    sum += value * value
  }
  return Math.sqrt(sum / samples)
}

export function pcm16DurationMs(buffer, sampleRate = 16000, channels = 1) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  const frames = Math.floor(data.length / 2 / Math.max(1, channels))
  return (frames / Math.max(1, sampleRate)) * 1000
}

/** Wrap raw PCM16 little-endian samples in a canonical 44-byte WAV header. */
export function pcm16ToWav(pcm, { sampleRate = 16000, channels = 1 } = {}) {
  const data = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * channels * 2, 28)
  header.writeUInt16LE(channels * 2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

/** Linear-resample mono PCM16LE. Good enough for speech input to a Realtime provider. */
export function resamplePcm16(pcm, srcRate, dstRate) {
  const source = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm)
  if (!source.length || srcRate === dstRate) return source
  const sourceSamples = Math.floor(source.length / 2)
  if (!sourceSamples) return Buffer.alloc(0)
  const outSamples = Math.max(1, Math.floor(sourceSamples * dstRate / srcRate))
  const out = Buffer.allocUnsafe(outSamples * 2)
  const ratio = srcRate / dstRate
  for (let i = 0; i < outSamples; i++) {
    const x = i * ratio
    const j = Math.min(sourceSamples - 1, Math.floor(x))
    const f = x - Math.floor(x)
    const s0 = source.readInt16LE(j * 2)
    const s1 = source.readInt16LE(Math.min(sourceSamples - 1, j + 1) * 2)
    const value = Math.max(-32768, Math.min(32767, Math.round(s0 + (s1 - s0) * f)))
    out.writeInt16LE(value, i * 2)
  }
  return out
}
