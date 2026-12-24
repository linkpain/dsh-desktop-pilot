import test from 'node:test'
import assert from 'node:assert/strict'
import {
  EXECUTION_MODES,
  normalizeMode,
  executeDesktopAction,
  overlayForAction,
} from '../lib/v2/actions.js'

function fakeHelper() {
  const calls = []
  return {
    calls,
    async request(cmd, args) {
      calls.push({ cmd, args })
      return { ok: true }
    },
  }
}

test('v2 action modes normalize and reject unknown values', () => {
  assert.deepEqual(EXECUTION_MODES, ['background', 'drive', 'guide', 'dry-run'])
  assert.equal(normalizeMode('DRIVE'), 'drive')
  assert.equal(normalizeMode(' guide '), 'guide')
  assert.equal(normalizeMode('unknown'), 'background')
  assert.equal(normalizeMode(undefined), 'background')
})

test('v2 guide and dry-run skip input while background and drive reach the helper', async () => {
  for (const mode of ['guide', 'dry-run']) {
    const helper = fakeHelper()
    const result = await executeDesktopAction(helper, { action: 'click', x: 4, y: 5 }, { mode })
    assert.equal(result.skipped, true)
    assert.equal(helper.calls.length, 0)
  }
  for (const mode of ['background', 'drive']) {
    const helper = fakeHelper()
    await executeDesktopAction(helper, { action: 'click', x: 4, y: 5 }, { mode })
    assert.deepEqual(helper.calls[0], { cmd: 'click', args: { x: 4, y: 5, button: 'left', count: 1, mode } })
  }
})

test('v2 overlay projection covers pointer, drag and non-pointer actions', () => {
  const click = overlayForAction(
    { action: 'click', x: 10, y: 20 },
    { mode: 'background', step: 2, label: '点击按钮', result: { bounds: { x: 1, y: 2, width: 30, height: 40 }, method: 'uia' } },
  )
  assert.deepEqual(click, {
    kind: 'action',
    action: 'click',
    step: 2,
    label: '点击按钮',
    mode: 'background',
    x: 10,
    y: 20,
    target: { x: 1, y: 2, width: 30, height: 40 },
    method: 'uia',
  })
  const guide = overlayForAction({ action: 'click', x: 1, y: 2 }, { mode: 'guide' })
  assert.equal(guide.kind, 'guide')
  assert.equal(guide.mode, 'guide')
  const drag = overlayForAction({ action: 'drag', x1: 1, y1: 2, x2: 3, y2: 4 }, { mode: 'drive' })
  assert.equal(drag.action, 'drag')
  assert.equal(drag.x, 1)
  assert.equal(drag.y, 2)
  assert.equal(drag.toX, 3)
  assert.equal(drag.toY, 4)
  assert.equal(overlayForAction({ action: 'click', x: 1, y: 2 }, { mode: 'dry-run' }), null)
  assert.equal(overlayForAction({ action: 'wait', ms: 10 }, { mode: 'background' }), null)
})
