import test from 'node:test'
import assert from 'node:assert/strict'
import { RecoveryGuard } from '../lib/v2/recovery.js'

const scroll = { action: 'scroll', x: 80, y: 80, deltaY: -1 }
const click = { action: 'click', x: 30, y: 40 }
const type = { action: 'type', text: 'private-input' }
const wait = { action: 'wait', ms: 100 }
const field = { ok: true, background: true, method: 'text-target' }

function step(turn, action, digest = 'page', options = {}) {
  return {
    turn, digest, action, mode: 'background', frame: { foregroundHwnd: 11 },
    risk: { level: 2, requiresConfirmation: false }, result: { ok: true }, ...options,
  }
}

function accepted(guard, input) {
  assert.equal(guard.check(input), null)
  assert.equal(guard.observe(input), null)
}

test('a boundary prompts a different target or direction and blocks the original before dispatch', () => {
  const guard = new RecoveryGuard()
  const result = { ok: false, error: 'UIA_SCROLL_BOUNDARY' }
  const issue = guard.observe(step(1, scroll, 'page', { result }))
  assert.equal(issue.kind, 'replan')
  assert.match(issue.hint, /滚动边界.*反向.*ask_user/)
  assert.equal(guard.check(step(2, { ...scroll, deltaY: -4, say: 'other' })).kind, 'stop')
  assert.equal(guard.check(step(2, { ...scroll, deltaY: 1 })), null)
  assert.equal(guard.check(step(2, { ...scroll, x: 10 })), null)
  assert.equal(guard.check(step(2, scroll, 'new page')), null)
})

test('an unsupported click consumes a bounded alternative, never an automatic click replay', () => {
  const guard = new RecoveryGuard()
  const result = { ok: false, error: 'UIA_ACTION_UNSUPPORTED' }
  for (let turn = 1; turn <= 3; turn++) {
    const input = step(turn, { ...click, x: turn, say: 'private-text' }, 'page', { result })
    const issue = guard.observe(input)
    assert.equal(issue.kind, turn < 3 ? 'replan' : 'stop')
    assert.doesNotMatch(JSON.stringify(issue), /private-text/)
    if (turn < 3) {
      assert.match(issue.hint, /其他可见控件/)
      assert.equal(guard.check(input).kind, 'stop')
    } else assert.match(issue.message, /两次/)
  }
})

test('a failed edit requires selecting another background edit before sending text or keys', () => {
  const guard = new RecoveryGuard()
  accepted(guard, step(1, click, 'page', { result: field }))
  const result = { ok: false, error: 'UIA_VALUE_UNAVAILABLE' }
  const issue = guard.observe(step(2, type, 'page', { result }))
  assert.equal(issue.kind, 'replan')
  assert.match(issue.hint, /重新点击/)
  assert.doesNotMatch(JSON.stringify(issue), /private-input/)
  assert.equal(guard.check(step(3, type, 'other')).kind, 'stop')
  assert.equal(guard.check(step(3, { action: 'key', keys: 'enter' })).kind, 'stop')
  assert.equal(guard.check(step(3, click)).kind, 'stop')
  accepted(guard, step(3, { ...click, x: 230 }, 'page', { result: field }))
  accepted(guard, step(4, type))
})

test('native uncertainty and confirmation-required failures never request a new attempt', () => {
  const result = { ok: false, error: 'UIA_ACTION_UNSUPPORTED' }
  for (const options of [
    { result: { ...result, uncertain: true } },
    { result: { ...result, error: 'UIA_PROTECTED' } },
    { result: { ...result, error: 'UIA_TARGET_CHANGED' } },
    { result: { ...result, error: 'ETIMEDOUT' } },
    { result: { ...result, error: 'UIA_SCROLL_BOUNDARY' } },
    { result: { error: result.error } },
    { result, risk: null },
    { result, risk: { level: 2, requiresConfirmation: true } },
    { result, risk: { level: 3, requiresConfirmation: false } },
    { result, mode: 'drive' },
    { result, mode: 'guide' },
    { result, mode: 'dry-run' },
  ]) {
    const issue = new RecoveryGuard().observe(step(1, click, 'page', options))
    assert.notEqual(issue?.kind, 'replan')
  }
})

test('stalled waits ignore duration and narration, but not a changed window or dialog', () => {
  const guard = new RecoveryGuard()
  for (let i = 1; i <= 3; i++) accepted(guard, step(i, { ...wait, ms: 100 * i, say: String(i) }))
  assert.equal(guard.check(step(4, wait, 'page', { frame: { foregroundHwnd: 12 } })), null)
  assert.equal(guard.check(step(4, wait, 'page', { frame: { foregroundHwnd: 11, dialog: { id: 'modal' } } })), null)
  assert.equal(guard.check(step(4, click)), null)
  const issue = guard.check(step(4, wait))
  assert.equal(issue.kind, 'replan')
  assert.equal(issue.code, 'NO_PROGRESS')
  assert.equal(guard.check(step(5, wait)).kind, 'stop')
})

test('two repeated two- or three-scene cycles trigger a strategy change only at the next repetition', () => {
  for (const period of [2, 3]) {
    const guard = new RecoveryGuard()
    for (let i = 0; i < period * 2; i++) accepted(guard, step(i + 1, scroll, String(i % period)))
    assert.equal(guard.check(step(7, scroll, 'new page')), null)
    const issue = guard.check(step(7, scroll, '0'))
    assert.equal(issue.kind, 'replan')
    assert.equal(issue.code, 'ACTION_LOOP')
  }
})

test('a cycle containing writes stops, and a confirmed sensitive command is blocked on its first repeat', () => {
  const guard = new RecoveryGuard()
  for (let i = 1; i <= 4; i++) accepted(guard, step(i, i % 2 ? click : wait, String(i % 2)))
  assert.equal(guard.check(step(5, click, '1')).kind, 'stop')
  const sensitive = new RecoveryGuard()
  accepted(sensitive, step(1, click, 'page', { risk: { level: 3, requiresConfirmation: true } }))
  accepted(sensitive, step(2, wait))
  assert.equal(sensitive.check(step(3, click)).kind, 'stop')
})

test('new pages, streamed gestures in a single turn, and virtual UIA selections count as progress', () => {
  const guard = new RecoveryGuard()
  for (let i = 1; i <= 10; i++) accepted(guard, step(i, scroll, 'page-' + i))
  for (let i = 1; i <= 50; i++) accepted(guard, step(11, { action: 'move', x: i, y: 2 }))
  for (let i = 12; i <= 13; i++) accepted(guard, step(i, wait))
  accepted(guard, step(14, click, 'page', { result: field }))
  accepted(guard, step(15, type))
  assert.equal(JSON.stringify(guard), '{}')
})

test('confirmed actions stay protected beyond the short cycle buffer and virtual edit resets', () => {
  const guard = new RecoveryGuard()
  accepted(guard, step(1, click, 'invoice', { risk: { level: 3, requiresConfirmation: true } }))
  for (let i = 2; i <= 12; i++) accepted(guard, step(i, wait, 'page-' + i))
  accepted(guard, step(13, click, 'edit', { result: field }))
  assert.equal(guard.check(step(14, click, 'invoice')).code, 'REPEATED_SENSITIVE')
  assert.equal(guard.check(step(14, click, 'new-page')), null)
})

test('replanning preserves the completed prefix and cannot skip steps', async () => {
  const { advancePlan } = await import('../lib/v2/planning.js')
  const old = { steps: ['read', 'open', 'review'], current: 2 }
  const next = advancePlan(old, { planStep: 2, remainingPlan: ['switch', 'select', 'check'] })
  assert.deepEqual(next, { steps: ['read', 'switch', 'select', 'check'], current: 2 })
  assert.equal(advancePlan(next, { planStep: 4, remainingPlan: ['finish'] }), next)
  assert.equal(advancePlan(next, { planStep: 2, remainingPlan: Array(8).fill('overflow') }), next)
})
