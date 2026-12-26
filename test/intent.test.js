import test from 'node:test'
import assert from 'node:assert/strict'
import { suggestIntent } from '../lib/v2/intent.js'

test('local suggestions separate fresh tasks, replies, questions, additions and exact cancellation', () => {
  for (const [text, expected] of [['刚才的编号呢','follow'], ['继续检查','supplement'],['Also check it','supplement'],
    ['新任务，打开上个文件','new'], ['打开记事本','new'], ['第二个','reply'],['停止当前任务！','cancel'],['STOP','cancel']]) {
    assert.equal(suggestIntent(text, true), expected)
  }
  for (const text of ['取消订单', '不要停止', 'click stop', '停止播放', '停止\n打开记事本']) assert.equal(suggestIntent(text), 'new')
})

import { readFileSync } from 'node:fs'
test('HUD uses the same offline rules without a network roundtrip', () => {
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.ok(client.replaceAll('\r','').includes(suggestIntent.toString().replaceAll('\r','').replaceAll('\n', '\n    ')))
})
