import test from 'node:test'
import assert from 'node:assert/strict'
import { inflateSync } from 'node:zlib'
import { runStages } from '../scripts/accept-stages.mjs'

// Read solid bars directly from the fixture's PNG scanline. This is a deterministic
// test double, not an inference call, and has no file, network or GUI access.
function mockBars(stale) {
  let first
  return {
    attachments: { async saveImage(input) { return input.data } },
    llm: {
      async resolveModelInfo() { return { inputModalities: ['image'] } },
      async *stream(input) {
        const png = input.messages[0].content[1].attachment
        const line = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))
        const names = { ff0000: 'red', '00ff00': 'green', '0000ff': 'blue', ffff00: 'yellow', '000000': 'black', ffffff: 'white' }
        const summary = [1, 289, 577, 865].map(i => names[line.toString('hex', i, i + 3)]).join(' ')
        first ??= summary
        yield { type: 'text-delta', text: JSON.stringify({ action: 'finish', summary: stale ? first : summary }) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
  }
}

test('five independent vision stages require fresh evidence, consent and cumulative accounting', async () => {
  const route = { provider: 'fixture', model: 'synthetic' }
  for (const count of [2, 3, 4, 5]) {
    const result = await runStages(mockBars(false), route, count)
    assert.deepEqual(result, { passed: true, checked: count, paused: true, freshConsent: true, readOnly: true })
  }
  const stale = await runStages(mockBars(true), route)
  assert.equal(stale.passed, false)
  assert.equal(stale.checked, 1)
  for (const n of [1, 6, '3']) await assert.rejects(runStages(mockBars(false), route, n))
})
