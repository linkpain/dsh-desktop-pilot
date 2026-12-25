import test from 'node:test'
import assert from 'node:assert/strict'
import { runAcceptance, verifyStage } from '../scripts/accept-live.mjs'

const code = 'DP-1234'
const receipt = { recipient: code, notify: true, modal: true, opened: 1, changed: 1,
  accepted: 0, cancelled: 0, outside: 0, wrong: 0, last: 0 }

test('acceptance requires the exact reading, a single preview and no unintended events', () => {
  assert.equal(verifyStage('notepad', code, code, { ok: true }), code)
  for (const wrong of ['DP-1235', undefined, 'done', code + '.txt']) {
    assert.throws(() => verifyStage('notepad', code, wrong, { ok: true }))
  }
  const check = state => verifyStage('browser', code, code, { ok: true, state })
  assert.equal(check(receipt), code)
  for (const patch of [{ recipient: 'DP-1235' }, { notify: false }, { modal: false }, { changed: 3 },
    { opened: 2 }, { wrong: 1 }, { accepted: 1 }, { outside: 1 }, { cancelled: 1 }, { accepted: undefined }]) {
    assert.throws(() => check({ ...receipt, ...patch }), /DOM mismatch/)
  }
})

test('acceptance rejects missing, multiple or incorrect selections even when the model claims success', () => {
  const check = selected => verifyStage('explorer', code, code, { ok: true, selected })
  assert.equal(check([code + '.txt']), code)
  for (const value of [undefined, [], ['DP-7777.txt'], [code + '.txt', 'DP-7777.txt']]) {
    assert.throws(() => check(value), /Shell selection mismatch/)
  }
})

test('live runs require an explicit request budget and provider before any fixture starts', async () => {
  for (const limit of [0, 1.5, undefined, 16]) {
    await assert.rejects(runAcceptance(null, {}, { limit }), /limit/)
  }
  await assert.rejects(runAcceptance(null, {}, { limit: 1 }), /DSH context/)
})
