import test from 'node:test'
import assert from 'node:assert/strict'
import { StreamingObjectParser, StreamGuard } from '../lib/v2/streaming.js'
import { buildV2UserPrompt, V2_SYSTEM_PROMPT } from '../lib/v2/prompt.js'
import { normalizeAction } from '../lib/protocol.js'

const FRAME = { width: 800, height: 600, cursor: { x: 12, y: 34 } }

test('streaming parser yields an action as soon as its JSON object is complete', () => {
  const parser = new StreamingObjectParser()
  assert.deepEqual(parser.push('```json\n{"action":"click","x":10'), [])
  assert.deepEqual(parser.push(',"y":20}\n'), [{ action: 'click', x: 10, y: 20 }])
  assert.deepEqual(parser.push('{"action":"finish","summary":"ok"}\n```'), [
    { action: 'finish', summary: 'ok' },
  ])
  assert.deepEqual(parser.push(' trailing prose'), [])
  assert.equal(parser.text.includes('trailing prose'), true)
})

test('streaming parser handles braces inside strings and ignores non-action objects', () => {
  const parser = new StreamingObjectParser()
  const objects = parser.push('{"note":"a } brace"} {"action":"type","text":"hi {there}"}')
  assert.equal(objects.length, 2)
  assert.equal(objects[1].text, 'hi {there}')
})

test('stream guard accepts each action once per turn and rejects stale epochs', () => {
  const guard = new StreamGuard()
  const click = normalizeAction({ action: 'click', x: 10, y: 20 }, FRAME)
  guard.beginTurn(7)
  assert.equal(guard.accept(click, 7), true)
  assert.equal(guard.accept({ ...click, say: '不同说明' }, 7), false, 'say does not change the action identity')
  assert.equal(guard.accept({ ...click, say: '不同说明' }, 6), false, 'stale epoch is rejected')
  assert.equal(guard.droppedDuplicate, 1)
  assert.equal(guard.droppedStale, 1)
  assert.equal(guard.accept(normalizeAction({ action: 'type', text: 'hello' }, FRAME), 7), true)
  assert.equal(guard.accept(normalizeAction({ action: 'type', text: 'hello' }, FRAME), 7), false)

  guard.beginTurn(7)
  assert.equal(guard.accept(click, 7), true, 'a new turn may repeat an action after seeing a new frame')
})

test('v2 prompt asks for JSON Lines and forbids operating the plugin HUD', () => {
  assert.match(V2_SYSTEM_PROMPT, /JSON Lines/)
  assert.match(V2_SYSTEM_PROMPT, /立刻执行/)
  assert.match(V2_SYSTEM_PROMPT, /绝不要点击、拖动或输入到.*可拖动的 Desktop Pilot.*任务浮窗/)
  const prompt = buildV2UserPrompt({
    command: '打开设置',
    turn: 2,
    maxTurns: 30,
    step: 1,
    maxSteps: 50,
    frame: FRAME,
    history: [{ label: '点击 (10, 20)', ok: true }],
  })
  assert.match(prompt, /用户目标：打开设置/)
  assert.match(prompt, /第 2\/30 轮/)
  assert.match(prompt, /已执行 1\/50 个动作/)
  assert.match(prompt, /点击 \(10, 20\)/)
  assert.match(prompt, /JSON Lines/)
})

test('application hints follow only allowlisted foreground profiles', () => {
  for (const [app, hint] of [['sheet', '公式栏'], ['editor', '工作区'], ['document', '修订模式'],
    ['slides', '缩略图'], ['edge', '活动标签'], ['chrome', '活动标签'], ['private-name', '']]) {
    const prompt = buildV2UserPrompt({ frame: { ...FRAME, app }, command: '检查', history: [] })
    assert.ok(prompt.includes(hint))
    assert.ok(!prompt.includes('private-name'))
  }
})
