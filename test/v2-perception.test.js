import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PerceptionHub } from '../lib/v2/perception.js'

function createFrameHelper(directory) {
  const calls = []
  const state = { generation: 0, first: true, pendingChange: false, bytes: Uint8Array.from([1, 2, 3, 4]) }
  return {
    calls,
    state,
    async request(cmd, args = {}) {
      calls.push({ cmd, args })
      if (cmd === 'watch.start') return { ok: true, running: true, generation: state.generation, width: 800, height: 600 }
      if (cmd === 'watch.stop') return { ok: true, running: false }
      if (cmd === 'frame') {
        if (state.first || args.force || state.pendingChange) {
          if (state.first || state.pendingChange) {
            state.generation += 1
            state.first = false
            state.pendingChange = false
          }
          const path = join(directory, `frame-${state.generation}-${Math.random().toString(16).slice(2)}.jpg`)
          writeFileSync(path, Buffer.from(state.bytes))
          return {
            ok: true, changed: true, generation: state.generation, path,
            width: 800, height: 600, cursor: { x: 1, y: 2 }, mime: 'image/jpeg',
          }
        }
        return { ok: true, changed: false, generation: state.generation, width: 800, height: 600, cursor: { x: 1, y: 2 } }
      }
      return { ok: true }
    },
    async dispose() {},
  }
}

test('PerceptionHub starts the watcher, keeps the newest frame and deletes temp files', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-perception-'))
  const helper = createFrameHelper(directory)
  const hub = new PerceptionHub({ helper, fps: 4, pollIntervalMs: 15 })
  try {
    await hub.start()
    assert.equal(helper.calls[0].cmd, 'watch.start')
    assert.equal(helper.calls[0].args.fps, 4)
    assert.equal(hub.latestFrame.generation, 1)
    assert.deepEqual([...hub.latestFrame.bytes], [1, 2, 3, 4])
    assert.equal(readdirSync(directory).length, 0, 'the helper temp JPEG is consumed then deleted')
    const forced = await hub.latest({ force: true })
    assert.equal(forced.generation, 1)
    assert.equal(readdirSync(directory).length, 0)
  } finally {
    await hub.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('PerceptionHub waitForChange resolves when the helper generation advances', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-perception-'))
  const helper = createFrameHelper(directory)
  const hub = new PerceptionHub({ helper, fps: 4, pollIntervalMs: 10 })
  try {
    await hub.start()
    helper.state.pendingChange = true
    helper.state.bytes = Uint8Array.from([9, 9, 9, 9])
    const frame = await hub.waitForChange(1, 1500)
    assert.ok(frame.generation > 1)
    assert.deepEqual([...frame.bytes], [9, 9, 9, 9])
  } finally {
    await hub.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('PerceptionHub stop is idempotent and only sends watch.stop once', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-perception-'))
  const helper = createFrameHelper(directory)
  const hub = new PerceptionHub({ helper, fps: 4, pollIntervalMs: 10 })
  try {
    await hub.start()
    await hub.stop()
    await hub.stop()
    assert.equal(helper.calls.filter(call => call.cmd === 'watch.stop').length, 1)
    assert.equal(hub.latestFrame, null)
  } finally {
    await hub.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('PerceptionHub keeps capture alive while another consumer still holds it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-perception-'))
  const helper = createFrameHelper(directory)
  const hub = new PerceptionHub({ helper, fps: 4, pollIntervalMs: 10 })
  try {
    await hub.start()
    await hub.start()
    assert.equal(hub.latestFrame.generation, 1)
    await hub.stop()
    assert.equal(helper.calls.filter(call => call.cmd === 'watch.stop').length, 0)
    assert.equal(hub.latestFrame.generation, 1)
    await hub.stop()
    assert.equal(helper.calls.filter(call => call.cmd === 'watch.stop').length, 1)
    assert.equal(hub.latestFrame, null)
  } finally {
    await hub.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})
