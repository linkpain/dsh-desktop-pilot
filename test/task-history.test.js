import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTaskHistory } from '../lib/v2/task-history.js'

const scope = 'MODEL_PRIVATE · DISPLAY_PRIVATE · guide'
const changed = 'MODEL_PRIVATE · DISPLAY_PRIVATE · drive'
const now = 1800000000000

function profile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-history-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const settingsPath = join(dir, 'settings.json')
  const path = settingsPath + '.history.json'
  writeFileSync(settingsPath, '{"mode":"guide","persistent":true}')
  return { dir, settingsPath, path, open: () => createTaskHistory({ settingsPath }) }
}

function task(transcript = '打开记事本') {
  return {
    phase: 'done', startedAt: now, finishedAt: now + 3000,
    transcript, runId: 'RUN_PRIVATE', summary: 'REPLY_PRIVATE', message: 'MESSAGE_PRIVATE',
    error: 'ERROR_PRIVATE', screenshot: 'PICTURE_PRIVATE', plan: { steps: ['PLAN_PRIVATE'] },
    step: 2, turn: 3, usage: { requests: 4, model: 'MODEL_PRIVATE' }, retries: 1, reviews: 2,
    actions: [
      { step: 1, action: 'open_app', label: 'WINDOW_PRIVATE', at: now + 200, ok: true, guided: true },
      { step: 2, action: 'click', target: 'TARGET_PRIVATE', say: 'SAY_PRIVATE', at: now + 900, ok: false },
    ],
  }
}

test('history defaults to memory and accepts only finished commands', t => {
  const { open, path } = profile(t)
  const h = open()
  for (const change of [
    { phase: 'starting' }, { phase: 'paused' }, { canResume: true }, { confirm: {} },
    { finishedAt: null }, { startedAt: null }, { finishedAt: now - 1 },
  ]) assert.equal(h.record(scope, { ...task(), ...change }), false)
  for (const bad of [null, undefined, '', ' ', {}]) assert.equal(h.record(bad, task()), false)
  assert.equal(h.record(scope, task(), { outcome: 'finish' }), true)
  const view = h.list(scope)
  assert.equal(view.persistent, false)
  assert.equal(view.total, 1)
  assert.equal(view.warning, '')
  assert.equal(view.items[0].outcome, 'finish')
  assert.equal(h.draft(scope, view.items[0].id), '打开记事本')
  assert.equal(existsSync(path), false)
  assert.equal(open().list(scope).total, 0)
  assert.equal(h.clear(), true)
  assert.equal(h.list(scope).total, 0)
  assert.equal(existsSync(path), false)
})

test('opt-in covers future entries only, settings and other scopes stay separate', t => {
  const { open, path, settingsPath, dir } = profile(t)
  const h = open()
  h.record(scope, task('打开计算器'))
  assert.equal(h.setPersistent('true'), false)
  assert.equal(existsSync(path), false)
  assert.equal(h.setPersistent(true), true)
  assert.equal(open().list(scope).persistent, true)
  h.record(scope, task(), { outcome: 'ask_user' })
  h.record(changed, { ...task('Open Calculator'), phase: 'error' }, { outcome: 'finish' })
  assert.equal(h.list(scope).total, 3)
  assert.equal(h.list(scope).items.length, 2)
  const next = open()
  const item = next.list(scope).items[0]
  assert.equal(next.list(scope).total, 2)
  assert.equal(next.list(scope).items.length, 1)
  assert.equal(next.list(changed).items[0].outcome, 'error')
  assert.equal(next.draft(changed, item.id), '')
  assert.equal(next.remove(changed, item.id), false)
  assert.equal(next.remove(scope, item.id), true)
  assert.equal(next.remove(scope, item.id), false)
  assert.equal(open().list(scope).items.length, 0)
  assert.equal(open().list(changed).items.length, 1)
  assert.equal(next.clear(), true)
  assert.equal(open().list(scope).total, 0)
  assert.equal(open().list(scope).persistent, true)
  next.record(scope, task())
  assert.equal(next.setPersistent(false), true)
  assert.equal(next.list(scope).total, 0)
  assert.equal(existsSync(path), false)
  assert.equal(open().list(scope).persistent, false)
  assert.deepEqual(readdirSync(dir), ['settings.json'])
  assert.equal(readFileSync(settingsPath, 'utf8'), '{"mode":"guide","persistent":true}')
})

test('review persists only whitelisted metadata, never raw engine fields or executable payloads', t => {
  const { open, path } = profile(t)
  const h = open()
  h.setPersistent(true)
  const state = task()
  h.record(scope, state, { outcome: 'finish' })
  const [item] = open().list(scope).items
  assert.deepEqual(item, {
    id: item.id, goal: '打开记事本', outcome: 'finish', startedAt: now, finishedAt: now + 3000,
    steps: 2, turns: 3, requests: 4, retries: 1, reviews: 2,
    timeline: [
      { step: 1, action: 'open_app', at: now + 200, ok: true, guided: true },
      { step: 2, action: 'click', at: now + 900, ok: false, guided: false },
    ],
  })
  state.actions[0].action = 'ACTION_PRIVATE'
  const view = h.list(scope)
  view.items[0].goal = 'INJECT_PRIVATE'
  view.items[0].timeline[0].action = 'INJECT_PRIVATE'
  assert.equal(h.draft(scope, item.id), '打开记事本')
  assert.deepEqual(h.list(scope).items[0], item)
  state.actions.push({ action: 'type', text: 'INPUT_PRIVATE', keys: 'KEYS_PRIVATE' })
  state.step = 'COUNT_PRIVATE'
  h.record(scope, state, { outcome: 'OUTCOME_PRIVATE' })
  const latest = open().list(scope).items[0]
  assert.equal(latest.goal, '')
  assert.equal(latest.steps, 0)
  assert.equal(latest.outcome, 'done')
  assert.equal(latest.timeline[0].action, 'other')
  assert.doesNotMatch(readFileSync(path, 'utf8'), /_PRIVATE/)
  assert.doesNotMatch(JSON.stringify(h.list(scope)), /_PRIVATE/)
})

test('only complete, low-risk goals can be reloaded as plain drafts', t => {
  const { open, path } = profile(t)
  const h = open()
  h.setPersistent(true)
  for (const goal of ['打开记事本', '查看当前页面', '打开记事本并切换到计算器', 'Open Calculator', 'Open Chrome and check the page']) {
    h.record(scope, task(goal))
    const item = h.list(scope).items[0]
    assert.equal(h.draft(scope, item.id), goal)
    assert.equal(open().draft(scope, item.id), goal)
  }
  for (const goal of [
    '输入 INPUT_PRIVATE', 'sk-FAKE_PRIVATE', '打开记事本，然后输入 NOTE_PRIVATE', '查看当前页面 SECRET_PRIVATE',
    '打开记事本并切换到 WINDOW_PRIVATE', '打开记事本\nTOKEN_PRIVATE', 'https://URL_PRIVATE/', 'C:\\PATH_PRIVATE',
    '查看密码', '粘贴 123456', '打开记事本\u202e', '打开记事本'.repeat(40),
  ]) {
    h.record(scope, task(goal))
    const item = h.list(scope).items[0]
    assert.equal(item.goal, '')
    assert.equal(h.draft(scope, item.id), '')
  }
  h.record(scope, task('打开画图'), { privateGoal: true })
  assert.equal(open().list(scope).items[0].goal, '')
  assert.doesNotMatch(readFileSync(path, 'utf8'), /_PRIVATE|打开画图|粘贴 123456/)
})

test('history and timelines have fixed global bounds, newest first', t => {
  const { open, path } = profile(t)
  const h = open()
  const { limit } = h.list(scope)
  assert.equal(limit, 30)
  h.setPersistent(true)
  h.record(changed, task())
  for (let i = 0; i <= limit; i++) {
    const state = task()
    state.turn = i
    state.actions = Array.from({ length: 60 }, (_, j) => ({ step: j + 1, action: 'double_click', at: now, ok: true }))
    state.actions[0].action = 'type'
    assert.equal(h.record(scope, state), true)
  }
  const view = open().list(scope)
  assert.equal(view.total, limit)
  assert.equal(view.items.length, limit)
  assert.equal(view.items[0].turns, limit)
  assert.equal(view.items.at(-1).turns, 1)
  assert.equal(view.items[0].timeline.length, 50)
  assert.equal(view.items[0].goal, '')
  assert.equal(view.items[0].timeline.at(-1).step, 60)
  assert.ok(readFileSync(path).length < 256 * 1024)
})

test('saved JSON is treated as untrusted, including IDs, drafts, status and events', t => {
  const { open, path } = profile(t)
  const h = open()
  h.setPersistent(true)
  h.record(scope, task())
  const data = JSON.parse(readFileSync(path, 'utf8'))
  const row = data.rows[0]
  row.item.goal = 'UNTRUSTED_PRIVATE'
  row.item.timeline[0] = { action: 'ACTION_PRIVATE', target: 'TARGET_PRIVATE' }
  row.item.outcome = 'STATUS_PRIVATE'
  row.item.actions = [{ action: 'key', keys: 'KEY_PRIVATE' }]
  data.rows.push(null, row, { ...row, item: { ...row.item, id: 'ID_PRIVATE' } })
  writeFileSync(path, JSON.stringify(data))
  const next = open()
  const view = next.list(scope)
  assert.equal(view.items.length, 1)
  assert.equal(next.draft(scope, row.item.id), '')
  assert.doesNotMatch(JSON.stringify(view), /_PRIVATE/)
  next.record(scope, task())
  assert.doesNotMatch(readFileSync(path, 'utf8'), /_PRIVATE/)
})

test('damaged, foreign and oversized files cannot silently enable writes', t => {
  const { open, path } = profile(t)
  for (const invalid of ['{', '{"persistent":true}', ' '.repeat(256 * 1024 + 1)]) {
    writeFileSync(path, invalid)
    const h = open()
    const view = h.list(scope)
    assert.equal(view.persistent, false)
    assert.equal(view.total, 0)
    assert.ok(view.warning)
    h.record(scope, task())
    assert.equal(h.setPersistent(true), false)
    assert.equal(readFileSync(path, 'utf8'), invalid)
    assert.equal(h.clear(), true)
    assert.equal(h.setPersistent(true), true)
    assert.equal(h.list(scope).warning, '')
    assert.equal(h.setPersistent(false), true)
  }
})

test('storage failures do not crash a run or report successful deletion', t => {
  const noPath = createTaskHistory()
  assert.equal(noPath.setPersistent(true), false)
  assert.ok(noPath.list(scope).warning)
  const { open, path } = profile(t)
  mkdirSync(path)
  const h = open()
  assert.equal(h.setPersistent(true), false)
  assert.equal(h.record(scope, task()), true)
  assert.equal(h.setPersistent(false), false)
  assert.equal(h.list(scope).total, 0)
  assert.ok(h.list(scope).warning)
  assert.ok(!h.list(scope).warning.includes(path))
})

test('a stale writer cannot silently recreate cleared disk history', t => {
  const { open, path } = profile(t)
  const first = open()
  first.setPersistent(true)
  first.record(scope, task())
  const stale = open()
  first.setPersistent(false)
  assert.equal(stale.record(scope, task('打开计算器')), false)
  assert.equal(existsSync(path), false)
  assert.ok(stale.list(scope).warning)
  assert.equal(stale.list(scope).total, 0)
  assert.equal(stale.list(scope).persistent, false)
})

test('readers cannot restore a stale draft after deletion in a different session', t => {
  const { open } = profile(t)
  const writer = open()
  assert.ok(writer.setPersistent(true))
  writer.record(scope, task('打开记事本'))
  const id = writer.list(scope).items[0].id
  const reader = open()
  const another = open()
  assert.equal(reader.draft(scope, id), '打开记事本')
  assert.ok(writer.remove(scope, id))
  assert.equal(reader.draft(scope, id), '')
  assert.equal(another.list(scope).total, 0)
  assert.ok(another.list(scope).warning)
})

test('templates respect opt-in time, scope and retention, and never pin redacted goals', t => {
  const { open } = profile(t)
  const h = open()
  h.record(scope, task())
  const first = h.list(scope).items[0]
  h.setPersistent(true)
  assert.equal(h.pin(scope, first.id, true), true)
  assert.equal(open().list(scope).total, 0)
  assert.equal(h.pin(scope, first.id, false), true)
  h.record(scope, task('PRIVATE_TEXT'))
  assert.equal(h.pin(scope, h.list(scope).items[0].id, true), false)
  for (let n = 0; n < 6; n++) {
    h.record(scope, task())
    const row = h.list(scope).items.find(item => !item.pinned)
    assert.equal(h.pin(changed, row.id, true), false)
    assert.equal(h.pin(scope, row.id, true), n < 5)
  }
  for (let i = 0; i < 35; i++) h.record(scope, task('打开计算器'))
  const fresh = open()
  const data = fresh.list(scope)
  assert.equal(data.total, 30)
  assert.equal(data.items.filter(x => x.pinned).length, 5)
  assert.equal(fresh.draft(scope, data.items[0].id), '打开记事本')
  assert.equal(fresh.pin(scope, data.items[0].id, false), true)
  assert.equal(open().list(scope).items.filter(x => x.pinned).length, 4)
  fresh.clear()
  assert.equal(open().list(scope).total, 0)
})
