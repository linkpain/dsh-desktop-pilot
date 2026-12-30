import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareCommand, nextStageCheckpoint, stageProgress } from '../lib/v2/stages.js'

const limits = { maxTurns: 30, maxActions: 50 }
const staged = { staged: true }
function finished() {
  return {
    ...prepareCommand('检查浏览器\n打开记事本\n核实文件', staged),
    id: 'stage-1', mode: 'background', selection: { provider: 'dsh', model: 'vision' },
    monitor: 1, displayKey: 'screen-A', step: 17, turn: 9, terminal: { action: 'finish' },
    history: [{ target: 'private' }], context: ['private'], reference: 'private',
    activated: { hwnd: 12 }, plan: {}, beforeAction: 'private', lastWrite: { virtual: true },
    recovery: {}, revised: true, verifyOnly: true, approved: true, consent: true,
  }
}

test('only explicit selection opts in, and only the current command is serializable', () => {
  const text = '  检查浏览器\r\n\r\n 打开记事本 \n 核实文件 '
  assert.deepEqual(prepareCommand(text), { command: text.trim(), stages: null })
  const first = prepareCommand(text, staged)
  assert.equal(first.command, '检查浏览器')
  assert.deepEqual(stageProgress(first.stages), { current: 1, total: 3 })
  assert.doesNotMatch(JSON.stringify(first), /记事本|文件/)
  const view = stageProgress(first.stages)
  view.current = 5
  assert.equal(first.stages.current, 1)
  assert.throws(() => first.stages.remaining.push('extra'))
  assert.equal(stageProgress(null), null)
})

test('reject invalid stage counts, implicit booleans, oversized input and cancellation lines', () => {
  for (const input of ['one', 'one\n  ', '1\n2\n3\n4\n5\n6\n7\n8\n9', '1\n停止', '1\ncancel', 'a'.repeat(1999) + '\nb']) {
    assert.throws(() => prepareCommand(input, staged))
  }
  assert.throws(() => prepareCommand('one\ntwo', { staged: 'true' }))
  assert.equal(prepareCommand('1\r2\n3\u20284\u20295', staged).stages.total, 5)
})

test('finish creates a fresh, isolated checkpoint without refreshing either budget', () => {
  const run = finished()
  const next = nextStageCheckpoint(run, limits)
  assert.deepEqual(next, {
    id: run.id, mode: run.mode, selection: run.selection, monitor: 1, displayKey: 'screen-A',
    step: 17, turn: 9, command: '打开记事本', stages: { current: 2, total: 3 },
    stageStart: true, retarget: true, context: [], history: [],
  })
  assert.doesNotMatch(JSON.stringify(next), /private|检查浏览器|核实文件/)
  assert.equal(nextStageCheckpoint({ ...run, terminal: { action: 'ask_user' } }, limits), null)
  assert.equal(nextStageCheckpoint({ ...run, stages: null }, limits), null)
  assert.equal(nextStageCheckpoint({ ...run, terminal: null }, limits), null)
})

test('revising exactly one phase preserves the remaining queue and the last phase ends normally', () => {
  const previous = nextStageCheckpoint(finished(), limits)
  assert.throws(() => prepareCommand('追加阶段\n另一个阶段', { previous }), /一行/)
  const edited = prepareCommand('改为查看计算器', { previous })
  assert.equal(edited.command, '改为查看计算器')
  const final = nextStageCheckpoint({ ...previous, ...edited, terminal: { action: 'finish' }, step: 49, turn: 29 }, limits)
  assert.equal(final.command, '核实文件')
  assert.deepEqual(stageProgress(final.stages), { current: 3, total: 3 })
  assert.equal(nextStageCheckpoint({ ...final, turn: 30, terminal: { action: 'finish' } }, limits), null)
})

test('no checkpoint at an exhausted budget or while an interrupted write may still be pending', () => {
  for (const patch of [{ step: 50 }, { turn: 30 }, { step: 51 }, { turn: 31 }, { invalidated: true },
    { stopReason: 'hotkey' }, { inFlight: true }, { controller: { signal: { aborted: true } } }]) {
    assert.throws(() => nextStageCheckpoint({ ...finished(), ...patch }, limits))
  }
})

test('explicit sequence connectors split only opted-in, unambiguous goals', () => {
  const text = '检查记事本，然后打开计算器，最后核对结果'
  assert.equal(prepareCommand(text).stages, null)
  const plan = prepareCommand(text, staged)
  assert.equal(plan.command, '检查记事本')
  assert.deepEqual(plan.stages.remaining, ['打开计算器', '核对结果'])
  assert.equal(prepareCommand('Read, then check', staged).stages.total, 2)
  for (const input of ['如果窗口存在，然后打开画图', '输入“你好，然后再见”', '检查，然后', '检查，然后停止']) {
    assert.throws(() => prepareCommand(input, staged))
  }
  assert.equal(prepareCommand('查看，然后核实\n打开记事本', staged).command, '查看，然后核实')
})

test('natural dependencies compile into validated, private stage references', () => {
  for (const [kind, value] of [['编号','AB-42'],['日期','2028-02-29'],['文件名','demo.txt']]) {
    const text = '先从记事本读取' + kind + '，再打开文件管理器查找刚才的' + kind
    const task = prepareCommand(text, staged)
    assert.match(task.command, /只回答/)
    assert.doesNotMatch(JSON.stringify(task), /文件管理器/)
    const run = { ...finished(), ...task, terminal:{action:'finish',summary:value} }
    assert.equal(nextStageCheckpoint(run,limits).command, '打开文件管理器查找' + value)
    assert.throws(() => nextStageCheckpoint({...run, terminal:{action:'finish',summary:'../bad'}},limits))
    assert.equal(prepareCommand(text).command,text)
  }
})

test('ambiguous, sensitive and missing predecessors cannot bind', () => {
  for (const text of ['查看标题，再查找该日期','读取编号，然后查看这个编号与该日期',
    '读取验证码编号，再查找该编号','查看该编号，然后打开文件','读取编号，先别打开，再查找该编号']) {
    assert.throws(() => prepareCommand(text,staged))
  }
  assert.equal(prepareCommand('读取编号\n查找该编号',staged).stages.remaining[0],'查找该编号')
})

test('cross-app versions and spreadsheet addresses remain typed and separately authorized',()=>{
  for(const [kind,to,good,bad] of [
    ['版本号','打开记事本记录',['v3.9.7','0.0.1'],['1','v01.2.3','v1.2.3;open','1.0.0\n删除文件']],
    ['单元格地址','打开 Excel 核对',['A1','XFD1048576','AA20'],['A0','XFE1','A1048577','A1:B2','=X2','A1.xls']]
  ]){
    const command='在 Edge 读取'+kind+'，然后'+to+'这个'+kind
    const plan=prepareCommand(command,staged)
    assert.doesNotMatch(JSON.stringify(plan),/记事本|Excel/)
    const next=summary=>nextStageCheckpoint({...finished(),...plan,terminal:{action:'finish',summary}},limits)
    for(const value of good){
      const n=next(value)
      assert.equal(n.command,to+value)
      assert.equal(n.stageStart,true)
      assert.deepEqual(n.history,[])
    }
    for(const value of bad) assert.throws(()=>next(value))
  }
})

test('a verified app-only stage can relay a ticket without disclosing it to the intermediate planner',()=>{
  const plan=prepareCommand('在记事本读取编号，然后切换到资源管理器，最后查找该编号',staged)
  const start=summary=>nextStageCheckpoint({...finished(),...plan,terminal:{action:'finish',summary}},limits)
  const middle=start('DP-1234')
  assert.equal(middle.command,'切换到资源管理器')
  assert.doesNotMatch(JSON.stringify(middle),/DP-1234|查找/)
  const finish=changes=>nextStageCheckpoint({...middle,terminal:{action:'finish',summary:'DP-9999'},
    lastWrite:{workflow:'explorer',activatedHwnd:12},lastView:{app:'explorer',window:12},...changes},limits)
  assert.equal(finish({}).command,'查找DP-1234')
  for(const value of ['OTP-1234','DP-1234;run','../DP-1234'])assert.throws(()=>start(value))
  for(const changes of [{lastWrite:null},{lastWrite:{workflow:'edge'}},{revised:true},{command:'打开记事本'}])assert.throws(()=>finish(changes))
  assert.throws(()=>prepareCommand('查看编号，然后删除数据，最后查找该编号',staged))
  assert.throws(()=>prepareCommand('读取密码编号，然后打开记事本，最后核对该编号',staged))
})

test('three applications only share a ticket after the same middle window echoes the exact identifier',()=>{
  const plan=prepareCommand('在记事本读取编号，然后切换到资源管理器，然后核对该编号，然后切换到 Edge，最后查找该编号',staged)
  const next=(prev,summary,extra={})=>nextStageCheckpoint({...finished(),revised:false,...prev,terminal:{action:'finish',summary},...extra},limits)
  const bridge=next(plan,'DP-1234')
  const proof=(app,window)=>({lastWrite:{workflow:app,activatedHwnd:window},lastView:{app,window}})
  const check=next(bridge,'ok',proof('explorer',32))
  const seen={lastView:{app:'explorer',window:32},lastWrite:null}
  assert.match(check.command,/核对DP-1234/)
  for(const change of [{revised:true},{handoff:true},{lastView:{app:'explorer',window:31}},{lastWrite:{}}])
    assert.throws(()=>next(check,'DP-1234',{...seen,...change}))
  assert.throws(()=>next(check,'DP-4321',seen))
  const last=next(check,'DP-1234',seen)
  assert.doesNotMatch(JSON.stringify(last),/DP-1234/)
  assert.equal(next(last,'ok',proof('edge',46)).command,'查找DP-1234')
})

test('office range handoff accepts a bounded rectangle without workbook paths or extra commands',()=>{
  const plan=prepareCommand('在 Excel 读取单元格区域，然后在 Word 核对该单元格区域',staged)
  const next=summary=>nextStageCheckpoint({...finished(),revised:false,...plan,terminal:{action:'finish',summary}},limits)
  for(const value of ['A1:B2','XFD1048576:XFD1048576','Z1:AA20'])
    assert.equal(next(value).command,'在 Word 核对'+value)
  for(const value of ['XFE1:XFE2','A1:A1048577','B1:A1','A2:A1','A1:A10001','A1:B2, C3:D4','[a]S!A1:B2','A1:B2\n打开计算器','=A1:B2'])
    assert.throws(()=>next(value))
})

test('eight manual goals retain counters, isolate remaining work and reject automatic overflow',()=>{
  const goals=['读取标题','检查日期','核对工作表','检查表头','核对金额','查看图表','查看预览','核实输出']
  assert.throws(()=>prepareCommand(goals.join('，然后'),staged))
  let next={...finished(),...prepareCommand(goals.join('\n'),staged)}
  for(let i=1;i<8;i++){
    next=nextStageCheckpoint({...next,terminal:{action:'finish',summary:'OK'}},limits)
    assert.equal(next.command,goals[i])
    assert.equal(next.turn,9)
    assert.equal(next.step,17)
    assert.deepEqual(stageProgress(next.stages),{current:i+1,total:8})
    if(i<7)assert.ok(!JSON.stringify(next).includes(goals[i+1]))
    if(i<7)assert.throws(()=>nextStageCheckpoint({...next,turn:30,terminal:{action:'finish'}},limits))
  }
})

test('office handoff transfers bounded row numbers or percentages without executable text',()=>{
  for(const [kind,yes,no] of [
    ['百分比',['0%','99.98%','100.00%'],['01%','100.01%','12.123%','-2%','=1%','1% 打开 Word']],
    ['行号',['1','1048576'],['0','01','1048577','+42','1:5','1\n关闭窗口']]
  ]){
    const start=prepareCommand('在 Excel 读取'+kind+'，然后在 Word 核对该'+kind,staged)
    const advance=(summary,extra={})=>nextStageCheckpoint({...finished(),...start,revised:false,terminal:{action:'finish',summary},...extra},limits)
    for(const value of yes)assert.equal(advance(value).command,'在 Word 核对'+value)
    for(const value of no)assert.throws(()=>advance(value))
    assert.throws(()=>advance(yes[0],{handoff:true}))
    assert.throws(()=>advance(yes[0],{revised:true}))
  }
})
