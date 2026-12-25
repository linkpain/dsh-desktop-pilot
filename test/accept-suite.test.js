import test from 'node:test'
import assert from 'node:assert/strict'
import { runSuite } from '../scripts/accept-journey.mjs'

const options = { scenario: 'files', runs: 5, limit: 8, report() {} }
const sample = async ({ llm }) => {
  for (let i = 0; i < 4; i++) for await (const _chunk of llm.stream({})) { /* consume */ }
  return { passed: true }
}
test('live batch debits each inference before delivery and enforces a hard cap', async () => {
  let calls = 0
  const ctx = { llm: { async *stream() { calls++ } } }
  const summary = await runSuite(ctx, {}, { ...options, limit: 7 }, sample)
  assert.deepEqual(summary, { planned: 5, attempted: 2, passed: 1, requests: 7 })
  assert.equal(calls, 7)
  await assert.rejects(runSuite(ctx, {}, { ...options, limit: 121 }, sample))
  await assert.rejects(runSuite(ctx, {}, { ...options, scenario: 'desktop' }, sample))
})
test('no credit for empty runs, stop on quota and two consecutive failures', async () => {
  const quota = { llm: { async *stream() { yield { reason: { failure: { code: 'QUOTA' } } } } } }
  assert.deepEqual(await runSuite(quota, {}, options, sample), { planned: 5, attempted: 1, passed: 0, requests: 1 })
  assert.deepEqual(await runSuite(quota, {}, options, async () => ({ passed: true })),
    { planned: 5, attempted: 1, passed: 0, requests: 0 })
  const down = { llm: { async *stream() { throw Error('offline') } } }
  assert.deepEqual(await runSuite(down, {}, options, sample), { planned: 5, attempted: 2, passed: 0, requests: 2 })
})
