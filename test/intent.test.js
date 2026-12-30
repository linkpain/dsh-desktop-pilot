import test from 'node:test'
import assert from 'node:assert/strict'
import { suggestIntent, speechDirective } from '../lib/v2/intent.js'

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

test('speech controls match whole utterances and leave ordinary work and names intact', () => {
  for (const [phrase, kind] of [['请，暂 停 一下。','pause'], ['Please pause the task!', 'pause'],
    ['continue task', 'resume'], ['请继续执行。','resume'], ['stop now!', 'stop'], ['停止 任务！', 'stop'],
    ['确认。', 'confirmation'], ['yes', 'confirmation'], ['不允许','confirmation']]) {
    assert.deepEqual(speechDirective(phrase), { kind })
  }
  for (const phrase of ['不要停止任务', '停止播放音乐', '暂停下载', 'stop by the store', 'do not stop',
    'click continue', 'continue on the next page', '停止\n打开浏览器', '确认订单状态']) {
    assert.deepEqual(speechDirective(phrase), { kind: 'draft', revision: 'append', text: phrase })
  }
  assert.deepEqual(speechDirective('Please replace the goal with: Check Order-A_24.docx'), {
    kind: 'draft', revision: 'replace', text: 'Check Order-A_24.docx' })
  assert.deepEqual(speechDirective('请交接，我已选择 ２ 号'), {
    kind: 'draft', revision: 'handoff', text: '我已选择 ２ 号' })
})

test('conversational changes produce reviewable edits, never authorize a step', () => {
  for (const [input, revision, text] of [
    ['等一下，改成查看 A_０1.txt', 'replace', '查看 A_０1.txt'],
    ['请把目标改成：读标题', 'replace', '读标题'],
    ['Actually, instead check ID-X', 'replace', 'check ID-X'],
    ['再加一条，保留原文件', 'append', '保留原文件'],
    ['我已手动完成：选择店铺', 'handoff', '选择店铺'],
    ['不要改成删除', 'append', '不要改成删除'],
    ['改成确认', 'replace', '确认'],
    ['also, check B', 'append', 'check B'],
  ]) assert.deepEqual(speechDirective(input), { kind: 'draft', revision, text })
})

test('spoken withdrawals are pauses rather than additions to a paused goal',()=>{
  for(const text of ['请先 别 点击。','别按回车','先别发送','先别提交','撤销确认','先停一下']){
    assert.equal(speechDirective(text).kind,'pause')
  }
  for(const text of ['输入「先别发送」','别按回车的英文怎么写'])assert.equal(speechDirective(text).kind,'draft')
})
