import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_COMMAND_CHARS,
  MAX_TYPE_CHARS,
  actionLabel,
  buildUserPrompt,
  extractJsonObjects,
  normalizeAction,
  normalizeCommand,
  normalizeKeyChord,
  parseModelAction,
} from '../lib/protocol.js'

const frame = { width: 2560, height: 1440, cursor: { x: 10, y: 20 } }

test('normalizeCommand trims, strips NUL, and rejects bad input', () => {
  assert.equal(normalizeCommand('  打开设置\u0000  '), '打开设置')
  for (const value of ['', '   ', '\u0000', null, 123, []]) {
    assert.throws(() => normalizeCommand(value))
  }
  assert.throws(() => normalizeCommand('a'.repeat(MAX_COMMAND_CHARS + 1)), /不能超过/)
  assert.equal(normalizeCommand('a'.repeat(MAX_COMMAND_CHARS)).length, MAX_COMMAND_CHARS)
})

test('normalizeKeyChord accepts safe chords only', () => {
  assert.equal(normalizeKeyChord(' CTRL + L '), 'ctrl+l')
  assert.equal(normalizeKeyChord('Shift+escape'), 'shift+esc')
  assert.equal(normalizeKeyChord('win+r'), 'win+r')
  assert.equal(normalizeKeyChord('F12'), 'f12')
  assert.equal(normalizeKeyChord('ctrl+ctrl+a'), 'ctrl+a')
  for (const value of ['', 'ctrl', 'ctrl+a+b', 'ctrl+;', 'ctrl++a', 'super+a', 'a+b+c', 5, null]) {
    assert.throws(() => normalizeKeyChord(value), undefined, String(value))
  }
})

test('pointer actions round coordinates and enforce screenshot bounds', () => {
  assert.deepEqual(normalizeAction({ action: 'click', x: 10.4, y: 20.6, say: '  打开   菜单  ' }, frame), {
    action: 'click', x: 10, y: 21, say: '打开 菜单',
  })
  assert.deepEqual(normalizeAction({ action: 'double_click', x: 2559, y: 1439 }, frame), { action: 'double_click', x: 2559, y: 1439 })
  assert.equal(normalizeAction({ action: 'right_click', x: 0, y: 0 }, frame).action, 'right_click')
  assert.deepEqual(normalizeAction({ action: 'move', x: 1, y: 2 }, frame), { action: 'move', x: 1, y: 2 })
  for (const action of [
    { action: 'click', x: 2560, y: 0 }, { action: 'click', x: -1, y: 0 }, { action: 'click', x: 1, y: 1440 },
    { action: 'click', x: null, y: 0 }, { action: 'click', x: '10', y: 0 }, { action: 'click', x: NaN, y: 0 },
  ]) assert.throws(() => normalizeAction(action, frame), undefined, JSON.stringify(action))
})

test('drag, scroll, wait, type, finish, ask_user validate and clamp', () => {
  assert.deepEqual(normalizeAction({ action: 'drag', x1: 1, y1: 2, x2: 3, y2: 4, duration: 99999 }, frame), {
    action: 'drag', x1: 1, y1: 2, x2: 3, y2: 4, duration: 2000,
  })
  assert.equal(normalizeAction({ action: 'drag', x1: 1, y1: 2, x2: 3, y2: 4, duration: 1 }, frame).duration, 50)
  assert.deepEqual(normalizeAction({ action: 'scroll', x: 500, y: 400, deltaY: -99 }, frame), {
    action: 'scroll', deltaY: -20, x: 500, y: 400,
  })
  assert.deepEqual(normalizeAction({ action: 'scroll', deltaY: 3 }, frame), { action: 'scroll', deltaY: 3 })
  assert.throws(() => normalizeAction({ action: 'scroll', deltaY: 0 }, frame))
  assert.throws(() => normalizeAction({ action: 'scroll', x: 1, deltaY: 1 }, frame))
})

test('scroll string numeric values are rejected', () => {
  assert.throws(() => normalizeAction({ action: 'scroll', deltaY: '1' }, frame), /必须是数字/)
})

test('wait is clamped, type rejects empty/NUL/oversize, text is kept in the action only', () => {
  assert.deepEqual(normalizeAction({ action: 'wait', ms: 1 }, frame), { action: 'wait', ms: 100 })
  assert.deepEqual(normalizeAction({ action: 'wait' }, frame), { action: 'wait', ms: 500 })
  assert.equal(normalizeAction({ action: 'wait', ms: 99999 }, frame).ms, 5000)
  assert.deepEqual(normalizeAction({ action: 'type', text: '  你好  ' }, frame), { action: 'type', text: '  你好  ' })
  assert.throws(() => normalizeAction({ action: 'type', text: '' }, frame))
  assert.throws(() => normalizeAction({ action: 'type', text: 'a\u0000b' }, frame))
  assert.throws(() => normalizeAction({ action: 'type', text: 'a'.repeat(MAX_TYPE_CHARS + 1) }, frame))
  const action = normalizeAction({ action: 'type', text: 'super-secret-密码' }, frame)
  assert.ok(!actionLabel(action).includes('super-secret'))
  assert.ok(!actionLabel(action).includes('密码'))
})

test('finish has a default summary and ask_user needs a question', () => {
  assert.deepEqual(normalizeAction({ action: 'finish' }, frame), { action: 'finish', summary: '任务已完成' })
  assert.equal(normalizeAction({ action: 'finish', summary: '  好了  ' }, frame).summary, '好了')
  assert.deepEqual(normalizeAction({ action: 'ask_user', question: ' 要发送吗？ ' }, frame), {
    action: 'ask_user', question: '要发送吗？',
  })
  assert.throws(() => normalizeAction({ action: 'ask_user', question: '   ' }, frame))
  assert.throws(() => normalizeAction({ action: 'launch', name: 'calc' }, frame), /不支持的动作/)
  for (const value of [null, [], 'click', 1]) assert.throws(() => normalizeAction(value, frame))
})

test('extractJsonObjects handles fences, prose, escaped quotes and braces inside strings', () => {
  const raw = 'Sure:\n```json\n{"say":"a } { \\"quoted\\"","action":"finish","summary":"done"}\n```'
  assert.deepEqual(extractJsonObjects(raw), [{ say: 'a } { "quoted"', action: 'finish', summary: 'done' }])
  assert.deepEqual(extractJsonObjects('prefix {"a":{"b":1}} suffix {"action":"wait","ms":200}'), [
    { a: { b: 1 } }, { action: 'wait', ms: 200 },
  ])
  assert.deepEqual(extractJsonObjects('{"broken": } {"action":"finish","summary":"ok"}'), [
    { action: 'finish', summary: 'ok' },
  ])
  assert.deepEqual(extractJsonObjects('no json here'), [])
  assert.deepEqual(extractJsonObjects(null), [])
})

test('parseModelAction skips helper objects and picks the first action object', () => {
  const text = '{"thought":"show {an} example"} then {"action":"key","keys":"CTRL+L"} trailing'
  assert.deepEqual(parseModelAction(text, frame), { action: 'key', keys: 'ctrl+l' })
  assert.throws(() => parseModelAction('only prose', frame), /没有返回/)
  assert.throws(() => parseModelAction('{"action":"click","x":9999,"y":1}', frame), /超出截图范围/)
})

test('buildUserPrompt includes goal, geometry, recent history only, and output contract', () => {
  const history = Array.from({ length: 8 }, (_, i) => ({ label: `动作${i + 1}`, ok: true }))
  const prompt = buildUserPrompt({ command: '打开设置', step: 4, maxSteps: 10, frame, history })
  assert.match(prompt, /用户目标：打开设置/)
  assert.match(prompt, /第 4 步，共最多 10 步/)
  assert.match(prompt, /剩余可用步数（包含本步）：7/)
  assert.match(prompt, /2560 × 1440/)
  assert.match(prompt, /\(10, 20\)/)
  assert.match(prompt, /动作3/)
  assert.match(prompt, /动作8/)
  assert.doesNotMatch(prompt, /动作1|动作2/)
  assert.match(prompt, /只输出下一步动作的 JSON 对象/)
  const fresh = buildUserPrompt({ command: 'x', step: 1, maxSteps: 10, frame: { width: 1, height: 1 }, history: [] })
  assert.match(fresh, /还没有执行过动作/)
})
