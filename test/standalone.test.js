import { test } from 'node:test'
import assert from 'node:assert/strict'
import { configuration, makeSession } from '../standalone/worker.mjs'
import { setTimeout as sleep } from 'node:timers/promises'

const task = { type: 'start', command: '填写演示表格', key: 'test-key-only', mode: 'guide',
  protocol: 'chat', endpoint: 'http://127.0.0.1:8888/v1', model: 'demo-vision', stream: false }

test('standalone can list with no model, then test without capturing or reusing the previous key', async () => {
  const events = [], calls = []
  const worker = makeSession(event => events.push(event), {
    helper: { running: () => false, request() { throw Error('no helper expected') } },
    fetchImpl: async (url, init) => {
      calls.push([url, init.headers.Authorization])
      return init.method === 'GET' ? Response.json({ data: [{ id: 'local-vl', input_modalities: ['image'] }] })
        : Response.json({ choices: [{ message: { content: 'no JSON here' } }] })
    },
  })
  try {
    await worker.receive({ ...task, type: 'models', model: '' })
    assert.equal(events[0].models[0].image, true)
    await worker.receive({ ...task, type: 'probe', key: '', model: 'local-vl' })
    assert.equal(events[1].json, false)
    assert.equal(events[1].image, null)
    assert.ok(!JSON.stringify(events).includes(task.key))
    assert.deepEqual(calls, [[task.endpoint + '/models', 'Bearer ' + task.key],
      [task.endpoint + '/chat/completions', undefined]])
  } finally { await worker.close() }
})

test('standalone validates protocol, destination, mode, and locks safety settings', () => {
  for (const protocol of ['chat','responses','messages','gemini']) {
    const config = configuration({ ...task, protocol, streamingConsent: true, confirmSideEffects: false })
    assert.equal(config.plannerProtocol, protocol)
    assert.equal(config.confirmSideEffects, true)
    assert.equal(config.streamingConsent, false)
    assert.equal(config.plannerFollowDefault, false)
    assert.equal(config.realtimeBackend, 'off')
    assert.ok(!JSON.stringify(config).includes(task.key))
  }
  assert.equal(configuration({ ...task, monitor: 3 }).monitor, 3)
  for (const bad of [{ monitor: -1 }, { monitor: 1.5 }, { monitor: 8 }, { monitor: '1' }, { model: ' ' },{ mode: 'unknown' },{ endpoint: 'http://example.org' },
    { endpoint: 'https://example.org/?token=abc' },{ protocol: 'unknown' }]) {
    assert.throws(() => configuration({ ...task, ...bad }))
  }
})

function fixture(t, responses = []) {
  const calls = [], events = [], bodies = []
  const helper = {
    async request(cmd) {
      calls.push(cmd)
      if (cmd === 'ping') return { ok:true, screen:{ width:800, height:600 } }
      if (cmd === 'uia.info') return { ok:true,window:{hwnd:1},element:{runtimeId:'12',processId:2,role:'Edit',password:false} }
      return { ok:true }
    },
  }
  let frame=0
  const session = makeSession(event => events.push(event), { helper,
    perception: {
      async start(){calls.push('capture')}, async stop(){}, async waitForChange(){},
      async latest(){return {generation:++frame,width:800,height:600,cursor:{x:22,y:44},mime:'image/png',bytes:Buffer.from([frame])}},
    },
    async fetchImpl(url, init) {
      calls.push('fetch')
      bodies.push(JSON.parse(init.body))
      assert.equal(url,task.endpoint + '/chat/completions')
      assert.equal(init.headers.Authorization,'Bearer ' + task.key)
      assert.ok(responses.length)
      return Response.json({choices:[{message:{content:JSON.stringify(responses.shift())}}]})
    },
  })
  t.after(async () => {
    await session.close()
    assert.equal(JSON.stringify(events).includes(task.key), false)
  })
  async function wait(match) {
    for (let i=0;i<150;i++) {
      const found=events.find(match)
      if (found)return found
      await sleep(10)
    }
    assert.fail(JSON.stringify(events.slice(-3)))
  }
  return {
    calls, events, bodies, send:session.receive,
    async answer(kind, approved=true) {
      const event=await wait(m=>m.type==='ask'&&m.kind===kind)
      await session.receive({type:'answer',id:event.id,approved})
      return event
    },
    done:()=>wait(m=>m.type==='status'&&m.ended),
  }
}

test('standalone denied consent never starts capture or calls a model', async t => {
  const f=fixture(t)
  await f.send(task)
  const ask=await f.answer('consent',false)
  assert.ok(ask.question.includes('127.0.0.1:8888'))
  assert.match((await f.done()).message,/未授权/)
  assert.deepEqual(f.calls,[])
})

test('standalone preview returns one proposed action without any input', async t => {
  const f=fixture(t,[{action:'click',x:44,y:24}])
  await f.send({...task,mode:'dry-run'})
  await f.answer('consent')
  const result=await f.done()
  assert.match(result.message,/预览下一步/)
  assert.equal(result.step,1)
  assert.equal(f.calls.includes('click'),false)
  assert.equal(f.calls.filter(c=>c==='fetch').length,1)
})

test('standalone guide waits for the user then checks a fresh frame', async t => {
  const f=fixture(t,[{action:'click',x:22,y:25,say:'请点这里'},{action:'finish',summary:'已核实'}])
  await f.send(task)
  await f.answer('consent')
  assert.match((await f.answer('guide')).question,/请点这里/)
  assert.equal((await f.done()).message,'已核实')
  assert.equal(f.calls.includes('click'),false)
  assert.equal(f.calls.filter(c=>c==='fetch').length,2)
})

test('standalone automatic input needs its own approval and denial prevents typing', async t => {
  const f=fixture(t,[{action:'type',text:'示例文字'}])
  await f.send({...task,mode:'background'})
  await f.answer('consent')
  assert.match((await f.answer('confirm',false)).question,/示例文字/)
  await f.done()
  assert.equal(f.calls.includes('type'),false)
})

test('standalone approved action executes exactly once then checks the result', async t => {
  const f=fixture(t,[{action:'click',x:22,y:25},{action:'finish',summary:'完成'}])
  await f.send({...task,mode:'drive'})
  await f.answer('consent')
  await f.answer('confirm')
  assert.equal((await f.done()).message,'完成')
  assert.equal(f.calls.filter(c=>c==='click').length,1)
  assert.equal(f.calls.filter(c=>c==='fetch').length,2)
})

test('standalone blocks repeat input before prompting again and reports a read-only review', async t => {
  const input = { action: 'type', text: 'example' }
  const f = fixture(t, [input, input, { action: 'finish', summary: 'checked' }])
  await f.send({ ...task, mode: 'background' })
  await f.answer('consent')
  await f.answer('confirm')
  const result = await f.done()
  assert.equal(result.message, 'checked')
  assert.equal(result.reviews, 1)
  assert.equal(f.events.filter(e => e.type === 'ask' && e.kind === 'confirm').length, 1)
  assert.equal(f.calls.filter(c => c === 'type').length, 1)
})

test('selected monitor is named before capture and its private key stays local', async t => {
  const f = fixture(t)
  await f.send({ ...task, monitor: 2, displayKey: 'LOCAL-ONLY' })
  const consent = await f.answer('consent', false)
  assert.match(consent.question, /显示器 2/)
  await f.done()
  assert.ok(!JSON.stringify(f.events).includes('LOCAL-ONLY'))
  assert.ok(!f.calls.includes('capture'))
})

test('worker requires consent again for linked text and rejects cleared task IDs', async t => {
  const f = fixture(t, [{ action: 'finish', summary: 'case-126' }, { action: 'finish', summary: 'case-127' }])
  await f.send(task)
  await f.answer('consent')
  const first = await f.done()
  assert.equal(first.memoryCount, 1)
  f.events.length = 0
  await f.send({ ...task, command: 'next', followUpTo: first.runId })
  assert.equal(f.bodies.length, 1)
  assert.match((await f.answer('consent')).question, /追问.*1 轮/)
  const second = await f.done()
  assert.equal(second.memoryCount, 2)
  assert.match(JSON.stringify(f.bodies[1]), /case-126/)
  await f.send({ type: 'memory', runId: second.runId })
  assert.equal(f.events.at(-1).type, 'memory')
  assert.match(f.events.at(-1).text, /case-126[\s\S]*case-127/)
  await f.send({ type: 'forget', runId: second.runId })
  assert.equal(f.events.at(-1).memoryCount, 0)
  await f.send({ ...task, command: 'late', followUpTo: second.runId })
  assert.equal(f.events.at(-1).type, 'problem')
  assert.equal(f.bodies.length, 2)
})

test('changing an endpoint key blocks linked text before asking for consent or fetching', async t => {
  const f = fixture(t, [{ action: 'finish', summary: 'first-account' }])
  await f.send(task)
  await f.answer('consent')
  const first = await f.done()
  assert.equal(first.memoryCount, 1)
  f.events.length = 0
  await f.send({ ...task, key: 'other-fake-test-key', followUpTo: first.runId })
  assert.equal(f.events.at(-1).type, 'problem')
  assert.equal(f.events.some(e => e.type === 'ask'), false)
  assert.doesNotMatch(JSON.stringify(f.events), /other-fake-test-key|first-account/)
  await f.send({ ...task, followUpTo: first.runId })
  assert.equal(f.events.at(-1).type, 'problem')
  assert.equal(f.bodies.length, 1)
})

test('desktop worker isolates stages and exposes review and redacted timeline only on request', async t => {
  const f = fixture(t, [{ action: 'finish', summary: 'result-A' }, { action: 'finish', summary: 'result-B' }])
  await f.send({ ...task, command: 'first-goal\nnext-goal', staged: true })
  await f.answer('consent')
  const first = await f.done()
  assert.equal(first.paused, true)
  assert.match(first.stageReview, /result-A[\s\S]+next-goal/)
  assert.doesNotMatch(JSON.stringify(f.bodies), /next-goal/)
  f.events.length = 0
  await f.send({ type: 'resume', runId: first.runId })
  await f.answer('consent')
  const second = await f.done()
  assert.equal(second.message, 'result-B')
  assert.doesNotMatch(JSON.stringify(f.bodies[1]), /first-goal|result-A/)
  assert.equal(f.events.some(e => e.type === 'history'), false)
  await f.send({ type: 'history', history: 'list' })
  const view = f.events.at(-1)
  assert.equal(view.type, 'history')
  assert.equal(view.items.length, 1)
  assert.equal(view.items[0].reusable, false)
  assert.doesNotMatch(JSON.stringify(view), /goal|result-A|result-B/)
  await f.send({ type: 'history', history: 'clear' })
  assert.deepEqual(f.events.at(-1).items, [])
})

test('a staged dry run previews one proposal per approval and never dispatches it', async t => {
  const f = fixture(t, [{ action: 'click', x: 44, y: 24 }, { action: 'click', x: 36, y: 20 }])
  await f.send({ ...task, mode: 'dry-run', staged: true, command: 'first view\nsecond view' })
  await f.answer('consent')
  const first = await f.done()
  assert.equal(first.paused, true)
  assert.match(first.stageReview, /未执行/)
  assert.equal(f.bodies.length, 1)
  f.events.length = 0
  await f.send({ type: 'resume', runId: first.runId })
  await f.answer('consent')
  const final = await f.done()
  assert.equal(final.paused, false)
  assert.equal(final.step, 2)
  assert.match(final.message, /未执行/)
  assert.equal(f.bodies.length, 2)
  assert.equal(f.calls.includes('click'), false)
})

test('desktop speech stays bound to the current paused task and never submits a draft', async t => {
  const f = fixture(t, [{ action: 'finish', summary: 'first result' }])
  await f.send({ ...task, command: 'first\nsecond', staged: true })
  await f.answer('consent')
  const { runId, paused } = await f.done()
  assert.equal(paused, true)
  const begin = (serial, id = runId) => f.send({ type: 'speech.begin', runId: id, serial })
  const finish = (serial, text) => f.send({ type: 'speech.final', runId, serial, text })
  await begin(1, 'other')
  await finish(1, '停止')
  await begin(2)
  await begin(3)
  await finish(2, '停止')
  await finish(3, '改为，只看标题')
  assert.deepEqual(f.events.at(-1), { type: 'dictation', runId, serial: 3, revision: 'replace', text: '只看标题' })
  await finish(3, '停止')
  await begin(4)
  await f.send({ type: 'speech.cancel', runId })
  await finish(4, '停止')
  await begin(5)
  await finish(5, '继续')
  assert.equal(f.events.at(-1).type, 'speech.notice')
  await begin(6)
  await finish(6, '停止')
  assert.equal(f.events.at(-1).paused, false)
  assert.equal(f.events.filter(e => e.type === 'dictation').length, 1)
  assert.equal(f.events.filter(e => e.type === 'ask').length, 1)
  assert.equal(f.bodies.length, 1)
  assert.doesNotMatch(JSON.stringify(f.bodies), /只看标题/)
})

test('optional cloud dictation needs consent, relays PCM only to active session and ignores late transcripts', async () => {
  let stream
  class Fake {
    constructor(config) { this.config = config; stream = this }
    onEvent(cb) { this.cb = cb }
    async connect() {}
    async close() { this.closed = true }
    async sendAudio(pcm) { this.n = pcm.length }
  }
  const seen = []
  const worker = makeSession(m => seen.push(m), { voiceProvider: Fake })
  const start = { type: 'cloud.open', consent: true, serial: 73, localOnly: false, key: 'secret-fixture', model: 'demo' }
  try {
    await worker.receive({ ...start, consent: false })
    await worker.receive({ ...start, localOnly: true })
    assert.equal(stream, undefined)
    await worker.receive(start)
    assert.deepEqual(stream.config.tools, [])
    const mic = { type: 'cloud.audio', serial: 73, pcm: Buffer.alloc(1600).toString('base64') }
    await worker.receive({ ...mic, serial: 74 })
    assert.equal(stream.n, undefined)
    await worker.receive(mic)
    assert.equal(stream.n, 1600)
    stream.cb({type:'output-transcript',text:'旧'})
    assert.equal(seen.at(-1).kind,'preview')
    stream.cb({type:'interrupted'})
    assert.equal(seen.at(-1).kind,'interrupt')
    stream.cb({type:'output-transcript',text:'新'})
    assert.equal(seen.at(-1).text,'新')
    stream.cb({ type: 'input-transcript', text: '草稿', final: true })
    assert.equal(seen.at(-1).kind, 'draft')
    await worker.receive({ type: 'cloud.stop', serial: 73 })
    stream.cb({ type: 'input-transcript', text: '迟到', final: true })
    assert.equal(stream.closed, true)
    assert.doesNotMatch(JSON.stringify(seen), /secret-fixture|迟到/)
  } finally { await worker.close() }
})

test('stop during connection cannot enable the microphone after a delayed handshake', async () => {
  let resolve
  const events = []
  class Slow {
    onEvent(cb) { this.cb = cb }
    connect() { return new Promise(r => {resolve = r}) }
    async close() {}
  }
  const worker = makeSession(m => events.push(m), {voiceProvider: Slow})
  try {
    const open = worker.receive({type:'cloud.open', serial: 8, key:'temporary', model:'demo', consent:true, localOnly:false})
    await worker.receive({type:'cloud.stop', serial:8})
    resolve()
    await open
    assert.deepEqual(events.map(e => e.kind), ['off'])
  } finally { await worker.close() }
})

test('packaged self check runs an isolated consent, action and readback through the worker',async()=>{
  const {offlineWorkerCheck}=await import('../standalone/worker.mjs')
  await offlineWorkerCheck()
})

test('live desktop requires distinct consent and a spoken turn, binds display, cancels stale calls on close',async()=>{
  let provider, key, captures=0
  const seen=[],calls=[]
  class Fake {
    constructor(config){this.config=config; provider=this}
    onEvent(fn){this.fire=fn;return ()=>{}}
    async connect(){this.connected=true}
    async close(){this.connected=false}
    async sendAudio(){}
    async sendFrame(){captures++;return true}
    async sendToolResult(){}
  }
  const session=makeSession(m=>seen.push(m),{voiceProvider:Fake,
    helper:{async request(cmd){calls.push(cmd)
      if(cmd==='window.current')return {ok:true,hwnd:18,browserView:'a'}
      if(cmd==='uia.info')return {ok:true,window:{hwnd:18},element:{role:'Button',password:false,runtimeId:'9',processId:8}}
      return {ok:true}
    }},
    perception:{setMonitor(){},async start(o){key=o.displayKey},async stop(){},
      async latest(){return {width:320,height:200,foregroundHwnd:18,browserView:'a',generation:1,bytes:Buffer.from([7])}}}})
  const request={type:'cloud.open',serial:25,model:'demo',key:'fixture',consent:true,desktop:true,localOnly:false,monitor:0,displayKey:'display'}
  try{
    await session.receive(request)
    assert.equal(provider,undefined)
    await session.receive({...request,desktopConsent:true,minutes:60})
    assert.equal(provider,undefined)
    await session.receive({...request,desktopConsent:true,minutes:5})
    assert.equal(key,'display')
    assert.deepEqual(provider.config.tools.map(t=>t.name),['act','say'])
    assert.equal(captures,1)
    const act=id=>provider.fire({type:'tool-call',id,name:'act',args:{action:'click',x:30,y:44}})
    act('early')
    await sleep(20)
    assert.equal(calls.includes('click'),false)
    provider.fire({type:'input-transcript',final:true,text:'点击按钮'})
    act('spoken')
    await sleep(30)
    const ask=seen.find(m=>m.type==='ask')
    if(ask)await session.receive({type:'answer',id:ask.id,approved:true})
    await sleep(40)
    assert.equal(calls.filter(c=>c==='click').length,1)
    await session.receive({type:'cloud.stop',serial:25})
    act('late')
    await sleep(20)
    assert.equal(calls.filter(c=>c==='click').length,1)
    assert.equal(provider.connected,false)
  }finally{await session.close()}
})
