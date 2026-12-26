import { EnergyVad } from '../lib/v2/vad.js'
import { rmsPcm16 } from '../lib/v2/audio.js'
import { createInterface } from 'node:readline'

// Simulate 48 kHz browser callbacks on already downsampled 16 kHz mono PCM.
// Counts audio time, excluding device, network and transcription latency.
function measure(buffer, first, block, startMs) {
  const vad = new EnergyVad({ adaptive: true, startMs })
  let run = 0
  let start = null
  let count = 0
  for (let n = 0; ; n++) {
    const from = 2 * Math.floor(n * block / 3)
    const end = 2 * Math.floor((n + 1) * block / 3)
    if (end > buffer.length) break
    const piece = buffer.subarray(from, end)
    if (block === 4096) {
      // 2.5.1 checked the average level of each entire callback.
      run = rmsPcm16(piece) >= 0.02 ? run + piece.length / 32 : 0
      if (run < startMs) continue
    } else if (!vad.push(piece).includes('speech-start')) continue
    count++
    start ??= Math.round((end - first) / 32)
  }
  return { start, count }
}

const samples = []
for await (const line of createInterface({ input: process.stdin })) {
  const pcm = Buffer.from(line.trim(), 'base64')
  if (pcm.length < 512 || pcm.length % 2) throw Error('Invalid PCM sample')
  samples.push(pcm)
}
if (!samples.length) throw Error('No samples')

for (const volume of [1, 0.25]) {
  const rows = samples.map(pcm => {
    const buffer = Buffer.concat([Buffer.alloc(16000), pcm, Buffer.alloc(24000)])
    for (let j = 0; j < buffer.length; j += 2) {
      buffer.writeInt16LE(Math.round(buffer.readInt16LE(j) * volume), j)
    }
    // Reference onset = start of the first 10 ms frame above this floor.
    let first = 0
    while (first + 320 <= buffer.length && rmsPcm16(buffer.subarray(first, first + 320)) < 0.008) first += 320
    if (first + 320 > buffer.length) throw Error('No reference onset')
    return [measure(buffer, first, 4096, 120), measure(buffer, first, 1024, 60), measure(buffer, first, 1024, 80)]
  })
  for (const [n, target] of ['2.5.1', 'live', 'planner'].entries()) {
    const times = rows.map(r => r[n].start).filter(t => t != null).sort((a, b) => a - b)
    const half = times.length / 2
    const medianMs = times.length ? (times[Math.floor(half)] + times[Math.ceil(half) - 1]) / 2 : null
    const p90Ms = times[Math.ceil(0.9 * times.length) - 1] ?? null
    const duplicates = rows.filter(r => r[n].count > 1).length
    console.log(JSON.stringify({ target, volume, hits: times.length, total: rows.length, medianMs, p90Ms,
      ...(n ? { duplicates } : {}) }))
  }
}
