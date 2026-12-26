import test from 'node:test'
import assert from 'node:assert/strict'
import { runSuite } from '../scripts/accept-journey.mjs'

function mockDeadline(t) {
  const clock = new AbortController()
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 43000)
    return clock.signal
  })
  return () => clock.abort(new DOMException('deadline', 'TimeoutError'))
}

async function exercise(stream, signal) {
  const rows = [], chunks = []
  const result = await runSuite({ llm: { stream } }, {}, {
    scenario: 'files', runs: 3, limit: 9, report: row => rows.push(row),
  }, async ({ llm }) => {
    // Simulate the engine handling provider failures internally. A late
    // terminal result must never convert a timed-out sample into a pass.
    try {
      for await (const part of llm.stream({ signal })) chunks.push(part)
    } catch {}
    return { passed: true, clicks: 1 }
  })
  assert.equal(result.attempted, 1)
  assert.equal(result.passed, 0)
  assert.equal(rows[0].interrupted, true)
  assert.equal(rows[0].clicks, 1)
  assert.equal(rows[0].charged, result.requests)
  return { row: rows[0], chunks }
}

test('a pre-cancelled request never enters the provider or spends a request', async () => {
  let calls = 0
  const { row } = await exercise(async function* () { calls++ }, AbortSignal.abort())
  assert.equal(calls, 0)
  assert.equal(row.charged, 0)
  assert.equal(row.timedOut, false)
})

test('a deadline discards a late click before it can reach the engine', async t => {
  const expire = mockDeadline(t)
  const { row, chunks } = await exercise(async function* () {
    expire()
    yield { type: 'text-delta', text: '{"action":"click","x":10,"y":20}' }
  })
  assert.equal(row.charged, 1)
  assert.equal(row.timedOut, true)
  assert.deepEqual(chunks, [])
})

test('a partial answer followed by a silent timeout is not accepted', async t => {
  const expire = mockDeadline(t)
  const { row, chunks } = await exercise(async function* () {
    yield { type: 'text-delta', text: '{"action":"finish","summary":"unchecked"}' }
    expire()
  })
  assert.equal(row.timedOut, true)
  assert.equal(chunks.length, 1)
})

test('the deadline bounds both an unresponsive read and a hung close', { timeout: 2000 }, async t => {
  const expire = mockDeadline(t)
  let closed = false
  const { row, chunks } = await exercise(() => ({
    [Symbol.asyncIterator]() { return this },
    next() { queueMicrotask(expire); return new Promise(() => {}) },
    return() { closed = true; return new Promise(() => {}) },
  }))
  assert.equal(closed, true)
  assert.equal(row.timedOut, true)
  assert.equal(row.charged, 1)
  assert.deepEqual(chunks, [])
})

test('user cancellation discards a stale response without reporting a timeout', async () => {
  const user = new AbortController()
  const { row, chunks } = await exercise(async function* () {
    user.abort()
    yield { type: 'text-delta', text: '{"action":"finish","summary":"late"}' }
  }, user.signal)
  assert.equal(row.charged, 1)
  assert.equal(row.timedOut, false)
  assert.deepEqual(chunks, [])
})
