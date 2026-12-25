import { randomInt } from 'node:crypto'
import { deflateSync } from 'node:zlib'

// PNG with four different random bars. A blind guess succeeds only 1/360
// of the time. The order is never included in the text or attachment name.
const palette = {
  red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255],
  yellow: [255, 255, 0], black: [0, 0, 0], white: [255, 255, 255],
}
function chunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12)
  bytes.writeUInt32BE(data.length)
  bytes.write(type, 4, 4, 'ascii')
  data.copy(bytes, 8)
  // Node 20 lacks zlib.crc32.
  let crc = 0xffffffff
  for (const b of bytes.subarray(4, -4)) {
    crc ^= b
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  bytes.writeUInt32BE((~crc) >>> 0, bytes.length - 4)
  return bytes
}

export function visionChallenge() {
  const choices = Object.keys(palette)
  const expected = Array.from({ length: 4 }, () => choices.splice(randomInt(choices.length), 1)[0])
  const header = Buffer.alloc(13)
  header.writeUInt32BE(384, 0)
  header.writeUInt32BE(128, 4)
  header[8] = 8
  header[9] = 2
  const row = Buffer.alloc(1 + 384 * 3)
  for (let x = 0; x < 384; x++) row.set(palette[expected[Math.floor(x / 96)]], 1 + x * 3)
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array(128).fill(row)))), chunk('IEND', Buffer.alloc(0))])
  return {
    frame: { mime: 'image/png', bytes },
    system: 'Identify the four colored vertical bars from left to right. Reply only with JSON.',
    prompt: 'Return {"colors":["...","...","...","..."]}. Use only red, green, blue, yellow, black or white.',
    check(answer) {
      let json = false, image = null
      try {
        const list = JSON.parse(answer)?.colors
        json = Array.isArray(list) && list.length === 4 && list.every(c => typeof c === 'string')
        if (json) image = list.every((c, i) => c.trim().toLowerCase() === expected[i])
      } catch { /* Wrong format cannot establish image support. */ }
      return { matched: json && image, json, image }
    },
  }
}
