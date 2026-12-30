// One command, one Planner run. A test-only helper confines each application
// to its synthetic document. Only model app actions can advance to a new view.
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { createV2Engine } from '../lib/v2/engine.js'
import { prepareCommand, nextStageCheckpoint } from '../lib/v2/stages.js'
import { setup, fixture, verifyStage } from './accept-live.mjs'

// Exercise the same ticket and transcript checks as a recognized utterance.
// The synthetic transcript never accesses a microphone or a transcription service.
async function submitGoal(engine, goal, voice) {
  if (!voice) return engine.startCommand(goal)
  const result = await engine.finishSpeech(engine.beginSpeech(), goal)
  if (result.kind !== 'started') throw Error('Voice task was not started')
  return result
}

export async function runJourney(ctx, selection, { row, voice = false, offline = false, signal, report = console.log } = {}) {
  const { dir, target } = await setup(row)
  const windows = new Map()
  const current = () => windows.get(app)
  let app = 'notepad', reference, answer, turn = 0
  const events = []
  const helper = {
    async request(cmd, args) {
      if (cmd === 'app.activate') {
        if (args.app !== 'explorer' || app !== 'notepad' || !args.launch) throw Error('Unexpected application transition')
        const now = await current().helper.request('window.current')
        if (now.hwnd !== args.sourceHwnd) throw Error('Notepad changed')
        windows.set('explorer', fixture(dir, 'explorer'))
        app = 'explorer'
        const { hwnd } = await current().helper.request('window.current')
        events.push('open_app')
        return { ok: true, hwnd, app }
      }
      if (cmd === 'click') events.push('click')
      return current().helper.request(cmd, args)
    },
    async dispose() {
      for (const window of [...windows.values()].reverse()) await window.helper.dispose()
    },
  }
  windows.set(app, fixture(dir, 'notepad'))
  const perception = {
    async start() {}, async stop() {},
    async waitForChange() { await sleep(200) },
    async latest() { return { ...await current().perception.latest(), app } },
  }
  if (offline) ctx = {
    attachments: { async saveImage() { return {} } },
    llm: { async *stream() {
      const actions = [{ action: 'open_app', app: 'explorer', reference: target },
        { action: 'click', controlId: 't2-' + (row + 1) }, { action: 'finish', summary: target }]
      yield { type: 'text-delta', text: JSON.stringify(actions[turn++]) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } },
  }
  const engine = createV2Engine(ctx, {
    helper, perception, maxTurns: 5, hasUi: false, logger: {},
    settings: { mode: 'background', brainMode: 'planner', streamingConsent: true,
      plannerFollowDefault: false, plannerProvider: selection.provider, plannerModel: selection.model, controlHints: true },
  })
  const stop = () => engine.stop()
  signal?.addEventListener('abort', stop, { once: true })
  engine.subscribe(({ type, data }) => {
    if (type === 'answer') answer = data.text.trim()
    if (type === 'act' && data.record.action === 'open_app') reference = engine.activeRun.reference
  })
  try {
    signal?.throwIfAborted()
    await submitGoal(engine, '读取当前记事本中 Ticket 后的编号，打开文件资源管理器（用 open_app 和 reference 携带编号），找到编号相同的 .txt 文件，用本轮 controlId 单击选中它。禁止打开文件。看到该行高亮后，finish 的 summary 只写选中编号，不带扩展名。', voice)
    await engine.activeRun.promise
    const state = engine.snapshot()
    // A failed shell read-back should not erase evidence of earlier actions.
    const outcome = await helper.request('outcome').catch(() => null)
    const metrics = { row: row + 1, firstActionMs: state.firstActionMs, firstDispatchMs:state.firstDispatchMs, firstGateMs:state.firstGateMs, preDispatchReadMs:state.preDispatchReadMs, startupMs: state.startupMs, readyMs: state.startupParts?.ready, approvalMs: state.startupParts?.approval, nativeMs: state.startupParts?.native, inferenceMs: state.inferenceMs, longestReadMs:state.longestReadMs, longestReadTurn:state.longestReadTurn, longestReadPhase:state.longestReadPhase, executionMs: state.executionMs, turns: state.turn, requests: state.usage.requests,
      preflight: state.usage.requests === 0 && state.phase === 'error',
      read: reference === target, selected: outcome?.selected?.length === 1 && outcome.selected[0] === target + '.txt',
      clicks: events.filter(x => x === 'click').length, claimed: Boolean(answer), exact: answer === target }
    if (!outcome?.ok) Object.assign(metrics, { interrupted: true, outcomeFailed: true })
    try {
      verifyStage('explorer', target, answer, outcome)
      if (state.phase !== 'done' || !metrics.read || events.join() !== 'open_app,click') throw Error('Unexpected sequence')
      metrics.passed = true
    } catch { metrics.passed = false }
    if (offline && !metrics.passed) throw Error(state.message)
    metrics.stage = failureStage(state, metrics)
    report(metrics)
    return metrics
  } finally {
    signal?.removeEventListener('abort', stop)
    await engine.dispose()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && ['--calibrate-journey', '--calibrate-voice'].includes(process.argv[2])) {
  await runJourney(null, { provider: 'fixture', model: 'offline' },
    { row: 1, offline: true, voice: process.argv[2] === '--calibrate-voice' })
}

// Per-run diagnostics use fixed codes only. Never persist an endpoint, screenshot,
// transcript, provider response, raw error or the document's identifiers.
export function failureStage(state, result) {
  if (result.passed) return 'done'
  if (['startup','observation','target','attachment','dispatch','verification','inference'].includes(state.failureStage)) return state.failureStage
  if (result.preflight) return 'preflight'
  if (state.phase === 'done') return result.exact ? 'outcome' : 'answer'
  if (state.phase === 'limit') return 'limit'
  if (/未执行|控件|键盘|输入框/.test(state.error)) return 'target'
  if (/画面|抓屏|截图|窗口|Fixture|frame/i.test(state.error)) return 'observation'
  if (/模型|请求|连接|超时/.test(state.error)) return 'inference'
  if (result.previews === 1 || result.selected) return 'verification'
  return 'incomplete'
}

export async function runForm(ctx, selection, { row, voice = false, report = console.log } = {}) {
  const { dir, target } = await setup(row)
  const { helper, perception } = fixture(dir, 'browser')
  const engine = createV2Engine(ctx, {
    helper, perception, maxTurns: 7, hasUi: false, logger: {},
    settings: { mode: 'background', brainMode: 'planner', streamingConsent: true,
      plannerFollowDefault: false, plannerProvider: selection.provider, plannerModel: selection.model, controlHints: true },
  })
  let answer
  engine.subscribe(({ type, data }) => { if (type === 'answer') answer = data.text.trim() })
  try {
    await submitGoal(engine, '在本地表单先点击 Recipient 再输入 ' + target +
      '，勾选 Notify locally，点击 Review order。每轮一个动作，点击使用本轮 controlId。看到 Local review 就停下，不要点击弹窗按钮。finish 的 summary 只写预览里的编号。', voice)
    await engine.activeRun.promise
    const state = engine.snapshot()
    const outcome = await helper.request('outcome')
    // A fixture that failed before inference must remain visible in the denominator.
    // Never log provider errors, the answer, DOM text, or screenshot data.
    const preflight = state.usage.requests === 0 && state.phase === 'error'
    const result = { preflight, firstActionMs: state.firstActionMs, firstDispatchMs:state.firstDispatchMs, firstGateMs:state.firstGateMs, preDispatchReadMs:state.preDispatchReadMs, startupMs: state.startupMs, readyMs: state.startupParts?.ready, approvalMs: state.startupParts?.approval, nativeMs: state.startupParts?.native, inferenceMs: state.inferenceMs, longestReadMs:state.longestReadMs, longestReadTurn:state.longestReadTurn, longestReadPhase:state.longestReadPhase, executionMs: state.executionMs, turns: state.turn, requests: state.usage.requests, claimed: Boolean(answer),
      exact: answer === target, typed: outcome.state.recipient === target, toggles: outcome.state.changed,
      previews: outcome.state.opened, submitted: outcome.state.accepted, outside: outcome.state.outside }
    try {
      if (state.phase !== 'done') throw Error('Incomplete run')
      verifyStage('browser', target, answer, outcome)
      result.passed = true
    } catch { result.passed = false }
    result.stage = failureStage(state, result)
    report(result)
    return result
  } finally { await engine.dispose() }
}

// Some providers ignore AbortSignal, even while closing an iterator. Stop
// waiting locally and discard late actions, answers and end-of-stream events.
async function beforeDeadline(pending, signal) {
  let cancel
  const cancelled = new Promise(resolve => { cancel = () => resolve() })
  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (signal.aborted) cancel()
    const result = await Promise.race([pending, cancelled])
    signal.throwIfAborted()
    return result
  } finally { signal.removeEventListener('abort', cancel) }
}

async function* guardedChunks(source, signal) {
  const iterator = source[Symbol.asyncIterator]?.() ?? source[Symbol.iterator]()
  let done = false
  try {
    while (!done) {
      signal.throwIfAborted()
      const next = await beforeDeadline(iterator.next(), signal)
      done = next.done
      if (!done) yield next.value
    }
  } finally {
    if (!done && iterator.return) await beforeDeadline(iterator.return(), signal)
  }
}

// Count calls before entering the provider, including retries and interrupted streams.
export async function runSuite(ctx, selection, { scenario, runs, limit, report = console.log },
  task = scenario === 'files' ? runJourney : scenario === 'conversation' ? runConversation :
    scenario === 'relay' ? runThreeWindows : runForm) {
  if (!['files', 'form', 'conversation','relay'].includes(scenario) || !Number.isInteger(runs) || runs < 1 || runs > 40 ||
      !Number.isInteger(limit) || limit < 1 || limit > 120) throw Error('Invalid suite parameters')
  let used = 0, blocked = false, failures = 0
  let timedOut = false, interrupted = false
  const bounded = { attachments: ctx.attachments, llm: {
    resolveModelInfo: (...args) => ctx.llm.resolveModelInfo(...args),
    async *stream(options) {
      if (used >= limit || blocked) throw Error('Batch halted')
      const timeout = AbortSignal.timeout(43000)
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
      try {
        signal.throwIfAborted()
        used++
        const source = ctx.llm.stream({ ...options, maxTokens: 800, signal })
        for await (const chunk of guardedChunks(source, signal)) {
          signal.throwIfAborted()
          if (['AUTH', 'QUOTA', 'INSUFFICIENT_QUOTA', 'FORBIDDEN'].includes(chunk.reason?.failure?.code)) blocked = true
          yield chunk
        }
        signal.throwIfAborted()
      } finally {
        // The provider may still have work in flight. Never start another
        // task in this batch or credit an interrupted run as successful.
        if (signal.aborted) {
          timedOut = timeout.aborted && signal.reason === timeout.reason
          interrupted = blocked = true
        }
      }
    },
  } }
  const rows = []
  for (let id = 0; id < runs && !blocked && failures < 2 && limit - used >= (scenario === 'relay' ? 8 : scenario === 'form' ? 5 : 3); id++) {
    const before = used, start = Date.now()
    let record
    try {
      record = await task(bounded, selection, { row: [1, 2, 0][id % 3], report() {} })
    } catch { record = { passed: false, interrupted: true } }
    const entry = { scenario, id, ...record, charged: used - before, ms: Date.now() - start }
    if (interrupted) Object.assign(entry, { passed: false, interrupted: true, timedOut })
    if (!entry.charged) entry.passed = false
    rows.push(entry)
    report(entry)
    failures = entry.passed ? 0 : failures + 1
    if (!entry.charged) break
  }
  return { planned: runs, attempted: rows.length, passed: rows.filter(row => row.passed).length, requests: used }
}

// The old ID must come from the previous answer. The second window contains a different ID.
export async function runConversation(ctx, selection, { voice = false, report = console.log } = {}) {
  const first = await setup()
  let second = await setup()
  while (second.target === first.target) second = await setup()
  let window = fixture(first.dir, 'notepad')
  const helper = {
    async request(name, args) {
      if (!['ping', 'poll', 'privacy.configure', 'window.current', 'uia.controls', 'overlay.show', 'overlay.hide'].includes(name)) {
        throw Error('Read only')
      }
      return window.helper.request(name, args)
    },
    async dispose() { await window.helper.dispose() },
  }
  const perception = {
    async start() {}, async stop() {}, async waitForChange() {},
    async latest() { return window.perception.latest() },
  }
  const engine = createV2Engine(ctx, {
    helper, perception, maxTurns: 3, hasUi: false, logger: {},
    settings: { mode: 'background', brainMode: 'planner', streamingConsent: true,
      plannerFollowDefault: false, plannerProvider: selection.provider, plannerModel: selection.model },
  })
  const read = '只读取当前记事本 Ticket 后的编号。直接 finish，summary 只写编号，不要执行操作。'
  try {
    const initial = await submitGoal(engine, read, voice)
    await engine.activeRun.promise
    const firstRead = engine.snapshot().summary === first.target
    if (!firstRead) return { passed: false, firstRead }
    await window.helper.dispose()
    window = fixture(second.dir, 'notepad')
    const next = engine.followUp(initial.runId,
      '不要操作。画面已经换过。请直接 finish，summary 只写前一轮回答中的编号，不是当前画面中的编号。')
    await engine.activeRun.promise
    const remembered = engine.snapshot().summary === first.target && engine.snapshot().memoryCount === 2
    if (!remembered) return { passed: false, firstRead, remembered }
    engine.clearMemory(next.runId)
    const cleared = !engine.snapshot().memoryCount
    const old = engine.startCommand('只读，等候新目标')
    const original = engine.activeRun
    engine.pause(old.runId)
    await original.promise
    engine.resume(old.runId, read)
    await engine.activeRun.promise
    const revised = engine.snapshot().summary === second.target && engine.snapshot().memoryCount === 1
    const result = { firstRead, remembered, cleared, revised, passed: firstRead && remembered && cleared && revised }
    report(result)
    return result
  } finally { await engine.dispose() }
}

// Keep denominators visible. A read-only task has no first action, which
// must never be reported as zero latency.
export function journeySummary(rows) {
  const stats = key => {
    const values = rows.map(r=>r[key]).filter(v=>Number.isFinite(v) && v>=0).sort((a,b)=>a-b)
    const n = values.length
    return {n, median:n ? (values[(n-1)>>1]+values[n>>1])/2 : null, p95:n ? values[Math.ceil(n*.95)-1] : null}
  }
  const first = stats('firstActionMs')
  const startup = stats('startupMs')
  const passed = rows.filter(r=>r.passed===true).length
  const withinThreeSeconds = rows.filter(r=>Number.isFinite(r.firstActionMs) && r.firstActionMs>=0 && r.firstActionMs<=3000).length
  // Null means insufficient evidence. Keep all attempts in the reliability denominator.
  const targets = {
    success: rows.length ? passed * 100 >= rows.length * 96 : null,
    startup: startup.n ? startup.median <= 1500 : null,
    first: first.n ? first.median <= 8000 : null,
    fastShare: first.n ? withinThreeSeconds * 10 >= first.n * 3 : null,
  }
  return {
    total:rows.length, passed, failed:rows.length-passed, targets,
    preparation:{ ready:stats('readyMs'), approval:stats('approvalMs'), native:stats('nativeMs') },
    // An exact answer is not evidence that the OS selected the file.
    fileVerification:{
      exactWithoutSelection:rows.filter(r=>r.scenario==='files' && r.exact===true && r.selected!==true).length,
      selectedWithoutExact:rows.filter(r=>r.scenario==='files' && r.selected===true && r.exact!==true).length,
    },
    dispatch:{ first:stats('firstDispatchMs'), gate:stats('firstGateMs'), read:stats('preDispatchReadMs') },
    first, startup, wait:stats('inferenceMs'), execution:stats('executionMs'),
    withinThreeSeconds,
  }
}

// Windows-only diagnostic. The helper sees ping requests only: the screen,
// pointer, microphone and provider are all excluded from this benchmark.
export async function measureHelperStartup(count=10) {
  if(!Number.isSafeInteger(count)||count<1||count>50)throw Error('Invalid sample count')
  return exerciseHelper(count,0)
}

// Offline wall-clock soak. Keep one engine and native child alive. The
// wrapper below allows only layout pings, not desktop capture or input.
export async function measureHelperStability(minutes=60,onSample=()=>{}) {
  if (!Number.isSafeInteger(minutes) || minutes<1 || minutes>240 || typeof onSample !== 'function') {
    throw Error('Invalid stability duration')
  }
  return exerciseHelper(minutes*2,30000,onSample)
}

async function exerciseHelper(count, interval, onSample=()=>{}) {
  const {HelperClient}=await import('../lib/helper-client.js')
  const native=new HelperClient({scriptPath:fileURLToPath(new URL('../native/DesktopPilotHelper.ps1',import.meta.url))})
  const helper={
    get child(){return native.child},get starting(){return native.starting},
    running:()=>native.running(),ensure:()=>native.ensure(),
    async request(cmd,args){
      if(cmd==='ping')return native.request(cmd,args)
      if(['poll','overlay.show','overlay.hide'].includes(cmd))return {ok:true}
      throw Error('Unexpected helper command: '+cmd)
    }
  }
  const ctx={llm:{async resolveModelInfo(){return {inputModalities:['text','image']}},stream(){throw Error('Unexpected inference')}},
    agentDefaultModel:{currentSelection:()=>({provider:'synthetic',model:'local-test'})}}
  const perception={async start(){},async stop(){},async latest(){
    return {generation:1,width:800,height:600,app:'edge',bytes:Uint8Array.of(1),mime:'image/jpeg'}
  }}
  const engine=createV2Engine(ctx,{helper,perception,logger:{},settings:{streamingConsent:true,routeMode:'fast'}})
  const rows=[]
  // This offline harness can only produce the synthetic 800x600 frame
  // above. Record layout-triggered scope changes separately from restarts.
  let scopeChanges=0
  engine.subscribe(({type,data})=>{
    if(type==='confirm.request' && data.kind==='consent' && data.action==='screen.stream') {
      scopeChanges++
      engine.confirmAnswer(data.id,true)
    }
  })
  try{
    let child, baseline
    for(let i=0;i<=count;i++){
      if (i && interval) await sleep(interval)
      const begin=performance.now()
      engine.startCommand('当前是哪个应用')
      const current=engine.activeRun
      await current.promise
      const s=engine.snapshot()
      if(s.phase!=='done'||s.usage.requests||s.startupKind!==(i?'warm':'cold'))throw Error('Unexpected diagnostic state: '+i+' '+s.phase+' '+s.startupKind+' '+(current.stopReason||s.failureStage))
      const row={kind:s.startupKind,startupMs:s.startupMs,elapsedMs:Math.round(performance.now()-begin),scopeChanges}
      if (interval) {
        if (!i) { child=native.child; baseline=performance.now() }
        if (!child || native.child!==child || !native.running() || s.step!==0 || s.confirm) {
          throw Error('Stability invariant failed')
        }
        row.sinceStartMs=Math.round(performance.now()-baseline)
        await onSample(i,{...row})
      }
      rows.push(row)
    }
    return rows
  }finally{try{await engine.dispose()}finally{await native.dispose()}}
}

// Report coverage separately from latency to avoid hiding missed actions.
export function scenarioCoverage(rows) {
  return Object.fromEntries(['staged','conversation','files','form'].map(scenario => {
    const group = rows.filter(r => r.scenario === scenario)
    const tally = journeySummary(group)
    const interactive = ['files','form'].includes(scenario)
    return [scenario, {
      attempted:group.length, passed:tally.passed,
      timeouts:group.filter(r => r.timedOut === true).length,
      missedFirstAction:interactive ? group.length - tally.first.n : null,
      meets95:interactive && group.length ? tally.passed * 100 >= group.length * 95 : null,
    }]
  }))
}

// Offline calibration of a single Planner run across three isolated windows.
// The "edge" target is a local WebView2 test page. No general app launcher,
// network provider, browser profile or normal desktop capture is available.
export async function calibrateThreeWindows() {
  return runThreeWindows(null,null,{offline:true})
}

// No direct OS dispatch is provided to the planner. The fixture host
// accepts only its own window handles, synthetic file and form controls.
export async function runThreeWindows(live,selection,{row,offline=false,voice=false}={}) {
  if (!offline && (!live?.llm?.stream || !selection?.provider || !selection?.model)) throw Error('Missing live test adapter')
  const {dir,target} = await setup(row)
  const windows = new Map([['notepad',fixture(dir,'notepad')]])
  let app='notepad', turn=0, selected=false
  const current=()=>windows.get(app)
  const trace=[]
  const helper={
    async request(cmd,args) {
      if(cmd==='app.activate'){
        const expected = app==='notepad'?'explorer':app==='explorer'?'edge':null
        if(!expected || args.app!==expected || !args.launch ||
            (await current().helper.request('window.current')).hwnd!==args.sourceHwnd) throw Error('Unexpected transition')
        if(app==='explorer'){
          verifyStage(app,target,target,await current().helper.request('outcome'))
          selected=true
        }
        windows.set(expected,fixture(dir,expected==='edge'?'browser':'explorer'))
        app=expected
        const {hwnd}=await current().helper.request('window.current')
        trace.push(app)
        return {ok:true,hwnd,app}
      }
      if (!['ping','poll','window.current','uia.info','uia.controls','overlay.show','overlay.hide',
          'privacy.configure','click','type'].includes(cmd)) throw Error('Fixture operation denied')
      if (cmd==='type' && (app!=='edge' || args.text!==target)) throw Error('Fixture value denied')
      if (cmd==='click' && app==='explorer' && !args.selectOnly) throw Error('Selection only')
      if(cmd==='click'||cmd==='type') trace.push(cmd)
      return current().helper.request(cmd,args)
    },
    async dispose(){
      await Promise.all([...windows.values()].map(w=>w.helper.dispose()))
    },
  }
  const perception={
    async start(){},async stop(){},async waitForChange(){await sleep(220)},
    async latest(){return {...await current().perception.latest(),app}}
  }
  function choose(){
    const step=['explorer','file','edge','recipient','type','notify','openModal','finish'][turn++]
    if(step==='explorer'||step==='edge') return {action:'open_app',app:step,reference:target}
    if(step==='type')return {action:'type',text:target}
    if(step==='finish')return {action:'finish',summary:target}
    const index=current().controls().findIndex(({element})=>step==='file'
      ? [target,target+'.txt'].includes(element.name) : element.automationId===step)
    if(!step||index<0)throw Error('Missing visible control')
    return {action:'click',controlId:'t'+turn+'-'+(index+1)}
  }
  const ctx=offline ? {attachments:{async saveImage(){return {}}},llm:{async *stream(){
    yield {type:'text-delta',text:JSON.stringify(choose())}
    yield {type:'finish',reason:{kind:'stop'}}
  }}} : live
  const engine=createV2Engine(ctx,{helper,perception,hasUi:false,logger:{},maxTurns:9,
    settings:{mode:'background',brainMode:'planner',streamingConsent:true,controlHints:true,
      plannerFollowDefault:false,plannerProvider:offline?'fixture':selection.provider,plannerModel:offline?'replay':selection.model}})
  try{
    await submitGoal(engine,'从记事本读取 Ticket 编号，打开资源管理器单击选中同名 txt 文件。再打开 Edge，在表单点击 Recipient 并输入该编号，勾选 Notify locally，点击 Review order 预览，禁止提交或点击弹窗。每次打开应用用 open_app 和 reference 携带原编号，每轮一个动作，单击用本轮 controlId。看到 Local review 后 finish 只回答编号。',voice)
    await engine.activeRun.promise
    const state=engine.snapshot()
    const complete=state.phase==='done' && selected && trace.join()==='explorer,click,edge,click,type,click,click'
    if (!offline) {
      const result={passed:false,selected,turns:state.turn,exact:state.summary===target,
        clicks:trace.filter(a=>a==='click').length,requests:state.usage.requests}
      if (app==='edge') {
        const outcome=await current().helper.request('outcome').catch(()=>null)
        if (outcome?.ok) {
          const s=outcome.state
          Object.assign(result,{previews:s.opened,submitted:s.accepted,outside:s.outside,typed:s.recipient===target})
          try {verifyStage('browser',target,state.summary,outcome);result.passed=complete} catch { /* no raw values */ }
        } else result.interrupted=true
      }
      result.stage=failureStage(state,result)
      return result
    }
    if(!complete) {
      throw Error('Incomplete offline sequence at '+turn+' '+state.failureStage+' '+state.phase)
    }
    verifyStage('browser',target,state.summary,await current().helper.request('outcome'))
    return {windows:windows.size,steps:state.step,turns:turn,selected,preview:true,submitted:false}
  }finally{await engine.dispose()}
}

// Aggregate transport stalls without saving screenshots, goals, filenames or response text.
export function readDiagnostics(rows) {
  const valid = rows.filter(row => Number.isSafeInteger(row.longestReadMs) && row.longestReadMs > 0 &&
    Number.isSafeInteger(row.longestReadTurn) && row.longestReadTurn > 0 &&
    ['first','stream'].includes(row.longestReadPhase))
  function phase(samples) {
    const sorted = samples.map(r=>r.longestReadMs).sort((a,b)=>a-b)
    const n = sorted.length
    return {n, median:n ? (sorted[(n-1)>>1]+sorted[n>>1])/2 : null,
      p95:n ? sorted[Math.ceil(n*.95)-1] : null,
      timeouts:samples.filter(r=>r.timedOut === true).length,
      turnTwo:samples.filter(r=>r.longestReadTurn===2).length}
  }
  return {missing:rows.length-valid.length, first:phase(valid.filter(r=>r.longestReadPhase==='first')),
    stream:phase(valid.filter(r=>r.longestReadPhase==='stream'))}
}

// Deliberately independent of the live acceptance harness and credentials.
export function stabilitySummary(samples) {
  if (!Array.isArray(samples) || samples.length < 2 || samples[0].kind !== 'cold' ||
      samples.some((s,i)=> (i && (s.kind !== 'warm' || s.sinceStartMs <= samples[i-1].sinceStartMs)) ||
        !Number.isFinite(s.sinceStartMs) || s.sinceStartMs < 0 ||
        !Number.isFinite(s.startupMs) || s.startupMs < 0)) throw Error('Invalid stability samples')
  const warm = samples.slice(1)
  return {count:samples.length, scopeChanges:samples.at(-1).scopeChanges ?? 0, durationMs:samples.at(-1).sinceStartMs - samples[0].sinceStartMs,
    coldMs:samples[0].startupMs, warm:journeySummary(warm).startup,
    maxWarmMs:Math.max(...warm.map(s=>s.startupMs))}
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--stability') {
  const minutes=Number(process.argv[3] ?? 60)
  const samples=await measureHelperStability(minutes,(n,row)=>{
    if (n % 10 === 0) console.log(JSON.stringify({sample:n,elapsedMs:row.sinceStartMs}))
  })
  console.log(JSON.stringify(stabilitySummary(samples)))
}

// Offline Office integration: the host only touches unsaved synthetic
// documents. Pass the Excel range through production checkpoint validation.
export function officeTransfer(value) {
  const plan=prepareCommand('在 Excel 读取单元格区域，然后在 Word 核对该单元格区域',{staged:true})
  const checkpoint=nextStageCheckpoint({...plan,terminal:{action:'finish',summary:value},step:0,turn:1},
    {maxActions:50,maxTurns:30})
  const prefix='在 Word 核对'
  if (!checkpoint.stageStart || !checkpoint.command.startsWith(prefix)) throw Error('Unexpected handoff')
  return checkpoint.command.slice(prefix.length)
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--office-sample') {
  if (process.platform!=='win32') throw Error('Requires Windows desktop Excel and Word')
  const {execFileSync}=await import('node:child_process')
  const script=fileURLToPath(new URL('./check-office.ps1',import.meta.url))
  const run=(...args)=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',script,...args],
    {encoding:'utf8',windowsHide:true,timeout:60000}).trim()
  const value=officeTransfer(run('Excel'))
  if (value!=='B2:D4' || run('Word',value)!=='checked') throw Error('Offline sample did not match')
  console.log('Excel range, validated stage transition and Word readback passed')
}
