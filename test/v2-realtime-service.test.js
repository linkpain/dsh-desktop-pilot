import test from 'node:test'
import assert from 'node:assert/strict'
import { createRealtimeService } from '../lib/v2/realtime/service.js'
import { NATIVE_REALTIME_TOOLS } from '../lib/v2/realtime/tools.js'

function waitFor(predicate, { timeout = 2000, message = 'condition not met' } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      try {
        if (predicate()) { clearInterval(timer); resolve() }
        else if (Date.now() - started > timeout) { clearInterval(timer); reject(new Error(message)) }
      } catch (error) { clearInterval(timer); reject(error) }
    }, 5)
  })
}

class FakeProvider {
  constructor() {
    this.name = 'fake-realtime:test'
    this.connected = false
    this.closed = false
    this.audio = []
    this.frames = []
    this.texts = []
    this.toolResults = []
    this.listeners = new Set()
  }
  onEvent(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  emit(event) { for (const listener of [...this.listeners]) listener(event) }
  async connect() { this.connected = true }
  async close() { this.closed = true; this.connected = false; this.emit({ type: 'closed', manual: true }) }
  async sendAudio(pcm, rate) { this.audio.push({ pcm: Buffer.from(pcm), rate }) }
  async sendFrame(frame) { this.frames.push(frame); return true }
  async sendText(text) { this.texts.push(text) }
  async sendToolResult(id, name, result) { this.toolResults.push({ id, name, result }) }
}

function createFakeEngine({ pollPressed = false, pollUserInput = false } = {}) {
  const published = []
  const commands = []
  const helperCalls = []
  const actions = []
  let activeRun = null
  let transcript = ''
  let poll = pollPressed
  let frameGeneration = 0
  const helper = {
    async request(cmd, args = {}) {
      helperCalls.push({ cmd, args })
      if (cmd === 'poll') {
        const pressed = typeof poll === 'function' ? poll() : poll
        const userInput = typeof pollUserInput === 'function' ? pollUserInput() : pollUserInput
        return { ok: true, pressed, userInput }
      }
      return { ok: true }
    },
  }
  const perception = {
    starts: 0,
    stops: 0,
    async start() { this.starts += 1 },
    async stop() { this.stops += 1 },
    async latest() {
      frameGeneration += 1
      return {
        generation: frameGeneration,
        width: 800,
        height: 600,
        cursor: { x: 1, y: 2 },
        mime: 'image/jpeg',
        bytes: Uint8Array.from([1, 2, 3, 4]),
      }
    },
  }
  const engine = {
    helper,
    perception,
    mode: 'background',
    published,
    commands,
    helperCalls,
    actions,
    get activeRun() { return activeRun },
    set activeRun(value) { activeRun = value },
    get transcript() { return transcript },
    publish(type, data) { published.push({ type, data }) },
    stop(reason) { if (activeRun) activeRun.stopReason = reason; this.lastStopReason = reason },
    startCommand(goal) { commands.push(goal); return { runId: 'planner-1' } },
    recordRealtimeAction(record) { actions.push(record); return { step: actions.length, ...record } },
    recordRealtimeTranscript(text) { transcript = text },
    events(type) { return published.filter(event => event.type === type) },
  }
  return engine
}

function makeService({ engine = createFakeEngine(), provider = new FakeProvider(), config = {}, tools } = {}) {
  const fullConfig = {
    backend: 'gemini',
    available: true,
    apiKey: 'test-key',
    model: 'gemini-live-1',
    audioRate: 16000,
    maxFps: 10,
    speak: false,
    silenceMs: 300,
    streaming: true,
    supportsPartial: true,
    ...config,
  }
  const service = createRealtimeService({
    engine,
    config: fullConfig,
    tools,
    providerFactory: () => provider,
    logger: { warn() {} },
    watchdogIntervalMs: 10,
  })
  return { engine, provider, service }
}

test('RealtimeService starts the provider, shares perception, pumps frames and audio, then stops', async () => {
  const { engine, provider, service } = makeService()
  try {
    assert.equal(service.available, true)
    assert.equal(service.status().connected, false)
    await service.start()
    assert.equal(provider.connected, true)
    assert.equal(engine.perception.starts, 1)
    await waitFor(() => provider.frames.length >= 1, { message: 'initial frame was not sent' })
    await service.sendAudio(Buffer.from([1, 2, 3, 4]), 16000)
    assert.equal(provider.audio.length, 1)
    assert.equal(provider.audio[0].rate, 16000)
    provider.emit({ type: 'audio-output', data: Buffer.from([1, 2, 3, 4]), mimeType: 'audio/pcm;rate=24000' })
    await waitFor(() => engine.events('realtime.audio').length > 0, { message: 'realtime audio was not published' })
    const audioEvent = engine.events('realtime.audio')[0].data
    assert.equal(audioEvent.sampleRate, 24000)
    assert.equal(audioEvent.dataBase64, Buffer.from([1, 2, 3, 4]).toString('base64'))
    assert.equal(engine.events('realtime.state').length > 0, true)
    assert.equal(service.status().connected, true)
  } finally {
    await service.stop()
  }
  assert.equal(provider.closed, true)
  assert.equal(engine.perception.stops, 1)
  assert.equal(service.status().connected, false)
})

test('stop while awaiting screen consent prevents capture and provider startup', async () => {
  const { engine, provider, service } = makeService()
  let approve
  engine.ensureStreamingConsent = () => new Promise(resolve => { approve = resolve })
  const starting = service.start()
  assert.equal(service.status().active, true)
  await service.stop()
  approve(true)
  await starting
  assert.equal(engine.perception.starts, 0)
  assert.equal(provider.frames.length, 0)
  assert.equal(service.status().active, false)
})

test('barge-in cancels pending approvals and silences late audio and actions until a fresh turn', async () => {
  for (const backend of ['gemini', 'openai']) {
    const { engine, provider, service } = makeService({ config: { backend } })
    let approval
    engine.confirmAction = (_, { signal }) => new Promise(resolve => {
      approval = signal
      signal.addEventListener('abort', () => resolve({ approved: false }), { once: true })
    })
    const audio = () => provider.emit({ type: 'audio-output', data: Buffer.from('pcm') })
    const task = id => provider.emit({ type: 'tool-call', id, name: 'task', args: { goal: id } })
    try {
      await service.start(13)
      audio()
      provider.emit({ type: 'tool-call', name: 'act', id: 'gate', args: { action: 'click', x: 3, y: 4 } })
      await waitFor(() => approval)
      task('queued')
      service.interruptForVoice()
      assert.equal(approval.aborted, true)
      assert.deepEqual(engine.events('voice.bargein')[0].data, { mode: 'realtime', sessionSeq: 13 })
      provider.emit({ type: backend === 'openai' ? 'speech-start' : 'interrupted' })
      provider.emit({ type: 'output-transcript', text: 'obsolete' })
      audio()
      task('late')
      provider.emit({ type: 'tool-cancel', ids: ['cancelled'] })
      provider.emit({ type: 'turn-complete' })
      if (backend === 'openai') {
        audio()
        task('after-done')
        provider.emit({ type: 'turn-start' })
      }
      task('late')
      task('cancelled')
      audio()
      task('fresh')
      await waitFor(() => provider.toolResults.length > 0)
      assert.deepEqual(engine.commands, ['fresh'])
      assert.deepEqual(engine.actions, [])
      assert.deepEqual(provider.toolResults.map(reply => reply.id), ['fresh'])
      assert.equal(engine.events('realtime.audio').length, 2)
      assert.equal(engine.events('realtime.output').length, 0)
    } finally { await service.stop() }
  }
})

test('local speech stops playback and cancels just the active OpenAI response before server VAD', async () => {
  const { service, provider, engine } = makeService({ config: { backend: 'openai' } })
  let cancels = 0
  provider.interruptResponse = () => { cancels++ }
  try {
    await service.start(14)
    provider.emit({ type: 'turn-start' })
    provider.emit({ type: 'audio-output', data: Buffer.from('old') })
    service.interruptForVoice()
    assert.equal(engine.events('voice.bargein').length, 1)
    assert.equal(cancels, 1)
    provider.emit({ type: 'speech-start' })
    provider.emit({ type: 'turn-complete' })
    provider.emit({ type: 'turn-start' })
    provider.emit({ type: 'audio-output', data: Buffer.from('new') })
    assert.equal(engine.events('realtime.audio').length, 2)
    assert.equal(cancels, 1)
  } finally { await service.stop() }
})

test('Gemini cancellation is scoped to matching tool IDs even when an old turn is replayed', async () => {
  const { service, provider, engine } = makeService()
  let approval
  engine.confirmAction = (_, { signal }) => new Promise(resolve => {
    approval = signal
    signal.addEventListener('abort', () => resolve({ approved: false }), { once: true })
  })
  const task = id => provider.emit({ type: 'tool-call', name: 'task', id, args: { goal: id } })
  try {
    await service.start()
    provider.emit({ type: 'tool-call', name: 'act', id: 'pending', args: { action: 'click', x: 5, y: 2 } })
    await waitFor(() => approval)
    task('stale')
    task('fresh')
    provider.emit({ type: 'tool-cancel', ids: ['obsolete', 'stale'] })
    assert.equal(approval.aborted, false)
    provider.emit({ type: 'tool-cancel', ids: ['pending'] })
    assert.equal(approval.aborted, true)
    await waitFor(() => provider.toolResults.length > 0)
    assert.deepEqual(provider.toolResults.map(e => e.id), ['fresh'])
    assert.deepEqual(engine.commands, ['fresh'])
    assert.deepEqual(engine.actions, [])
  } finally { await service.stop() }
})

test('speech stops playback after the turn ends, never resumes paused controls or a pending resume', async () => {
  const { service, provider, engine } = makeService()
  try {
    await service.start()
    provider.emit({ type: 'audio-output', data: Buffer.from('pcm') })
    provider.emit({ type: 'turn-complete' })
    service.interruptForVoice()
    assert.equal(engine.events('voice.bargein').length, 1)
    assert.equal(service.pauseActions(service.status().controlId), true)
    const resume = service.resumeActions(service.status().controlId)
    provider.emit({ type: 'speech-start' })
    provider.emit({ type: 'turn-complete' })
    assert.equal(await resume, false)
    provider.emit({ type: 'tool-call', name: 'task', id: 'resume', args: { goal: 'go' } })
    await waitFor(() => provider.toolResults.length === 1)
    assert.equal(provider.toolResults[0].result.ok, false)
    assert.equal(service.status().actionsPaused, true)
    assert.deepEqual(engine.commands, [])
  } finally { await service.stop() }
})

test('stale provider callbacks, audio errors and guide denials cannot stop the replacement session', async () => {
  const { service, provider, engine } = makeService()
  engine.mode = 'guide'
  let deny, fail
  engine.waitForGuide = () => new Promise(resolve => { deny = () => resolve({ approved: false }) })
  provider.sendAudio = () => new Promise((_, reject) => { fail = reject })
  try {
    await service.start(21)
    const [obsolete] = provider.listeners
    const sending = service.sendAudio(Buffer.from('old'))
    provider.emit({ type: 'tool-call', name: 'act', id: 'g', args: { action: 'click', x: 3, y: 4 } })
    await waitFor(() => deny)
    await service.stop()
    await service.start(22)
    obsolete({ type: 'audio-output', data: Buffer.from('old') })
    obsolete({ type: 'tool-call', id: 'old', name: 'task', args: { goal: 'old' } })
    obsolete({ type: 'closed' })
    deny()
    fail(new Error('late audio error'))
    await sending
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(service.status().connected, true)
    assert.equal(service.status().lastError, null)
    assert.deepEqual(engine.commands, [])
    assert.deepEqual(engine.events('realtime.audio'), [])
    assert.equal(engine.events('realtime.stopped').length, 1)
    assert.equal(engine.events('realtime.stopped')[0].data.sessionSeq, 21)
  } finally { await service.stop() }
})

test('interruption cannot hide an uncertain in-flight click in the current session', async () => {
  const { engine, service, provider } = makeService()
  const request = engine.helper.request
  let finish
  engine.helper.request = (cmd, args) => cmd === 'click'
    ? new Promise(resolve => { finish = resolve }) : request(cmd, args)
  try {
    await service.start()
    provider.emit({ type: 'tool-call', name: 'act', id: 'a', args: { action: 'click', x: 3, y: 4 } })
    await waitFor(() => finish)
    service.interruptForVoice()
    finish({ ok: false, uncertain: true })
    await waitFor(() => provider.closed)
    assert.equal(engine.events('voice.error').at(-1).data.code, 'ACTION_UNVERIFIED')
  } finally { await service.stop() }
})

test('a busy frame pump must send a post-click observation before the tool reply', async () => {
  const { engine, provider, service } = makeService({ config: { maxFps: 0.1 } })
  const events = []
  let release
  const pending = new Promise(resolve => { release = resolve })
  provider.sendFrame = async frame => {
    events.push('frame-' + frame.generation)
    if (events.length === 1) await pending
    return true
  }
  provider.sendToolResult = async () => { events.push('reply') }
  try {
    await service.start()
    await waitFor(() => events.length === 1)
    provider.emit({ type: 'tool-call', id: 'click1', name: 'act', args: { action: 'click', x: 10, y: 10 } })
    await waitFor(() => engine.actions.length === 1)
    release()
    await waitFor(() => events.includes('reply'))
    assert.deepEqual(events, ['frame-1', 'frame-3', 'reply'])
  } finally {
    release()
    await service.stop()
  }
})

test('missing post-action frame stops the session before a stale reply or second click', async () => {
  const { engine, provider, service } = makeService()
  const latest = engine.perception.latest
  engine.perception.latest = options => options.afterAction ? null : latest()
  try {
    await service.start()
    for (const id of ['first', 'second']) {
      provider.emit({ type: 'tool-call', id, name: 'act', args: { action: 'click', x: 10, y: 10 } })
    }
    await waitFor(() => provider.closed)
    assert.equal(engine.actions.length, 1)
    assert.deepEqual(provider.toolResults, [])
    assert.equal(engine.events('voice.error').at(-1).data.code, 'OBSERVATION_FAILED')
  } finally {
    await service.stop()
  }
})

test('RealtimeService executes act/task/say tool calls and records HUD state', async () => {
  const { engine, provider, service } = makeService()
  try {
    await service.start()
    provider.emit({ type: 'tool-call', id: 'c1', name: 'act', args: { action: 'click', x: 10, y: 20 } })
    await waitFor(() => provider.toolResults.length === 1, { message: 'act tool result missing' })
    assert.equal(provider.toolResults[0].id, 'c1')
    assert.equal(provider.toolResults[0].name, 'act')
    assert.equal(provider.toolResults[0].result.ok, true)
    assert.equal(engine.helperCalls.some(call => call.cmd === 'click' && call.args.x === 10 && call.args.mode === 'background'), true)
    assert.equal(engine.events('overlay').some(event => event.data.kind === 'action' && event.data.step === 1), true)
    assert.equal(engine.actions.length, 1)
    assert.equal(engine.actions[0].label, '点击 (10, 20)')

    provider.emit({ type: 'tool-call', id: 'c2', name: 'say', args: { text: '你好' } })
    provider.emit({ type: 'tool-call', id: 'c3', name: 'task', args: { goal: '打开设置并检查蓝牙' } })
    await waitFor(() => provider.toolResults.length === 3, { message: 'say/task tool results missing' })
    assert.deepEqual(engine.commands, ['打开设置并检查蓝牙'])
    assert.equal(engine.events('say').some(event => event.data.text === '你好'), true)
    assert.equal(engine.events('realtime.output').some(event => event.data.text === '你好'), true)
    assert.equal(engine.events('overlay').some(event => event.data.kind === 'answer' && event.data.text === '你好'), true)
    assert.equal(provider.toolResults.find(item => item.id === 'c3').result.ok, true)

    for (const text of [' 把音量 ', '把音量', 'a'.repeat(2001)]) {
      provider.emit({ type: 'input-transcript', text, final: false })
    }
    assert.equal(engine.events('transcript.partial').length, 1)
    provider.emit({ type: 'input-transcript', text: '', final: true })
    assert.equal(engine.transcript, '')
    provider.emit({ type: 'input-transcript', text: '把音量', final: false })
    assert.equal(engine.events('transcript.partial').length, 2)
    provider.emit({ type: 'input-transcript', text: '把音量调大', final: true })
    assert.equal(engine.transcript, '把音量调大')
    assert.equal(engine.events('transcript.final').some(event => event.data.text === '把音量调大'), true)

    provider.emit({ type: 'usage', usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14, inputAudioTokens: 6, inputImageTokens: 2 } })
    assert.equal(service.status().usage.totalTokens, 14)
  } finally {
    await service.stop()
  }
})

test('RealtimeService barge-in stops an active Planner run and tool cancellation drops old work', async () => {
  const { engine, provider, service } = makeService()
  const activeRun = { id: 'planner-run', finished: false, promise: Promise.resolve(), stopReason: null }
  engine.activeRun = activeRun
  try {
    await service.start()
    provider.emit({ type: 'speech-start' })
    assert.equal(engine.lastStopReason, 'voice')
    assert.equal(activeRun.stopReason, 'voice')
    assert.equal(engine.events('voice.bargein').length, 1)
    provider.emit({ type: 'tool-cancel', ids: ['old-call'] })
    assert.equal(engine.events('realtime.toolcancelled').length, 1)
    provider.emit({ type: 'interrupted' })
    assert.equal(engine.events('voice.bargein').length, 2)
  } finally {
    engine.activeRun = null
    await service.stop()
  }
})

test('F9 watchdog stops a Realtime session and reports an emergency stop', async () => {
  let polls = 0
  const engine = createFakeEngine({ pollPressed: () => { polls += 1; return polls > 1 } })
  const provider = new FakeProvider()
  const service = createRealtimeService({
    engine,
    config: { backend: 'gemini', available: true, apiKey: 'test', model: 'gemini-live-1', audioRate: 16000, maxFps: 10, speak: false },
    providerFactory: () => provider,
    logger: { warn() {} },
    watchdogIntervalMs: 5,
  })
  await service.start()
  await waitFor(() => provider.closed, { message: 'F9 did not stop the realtime provider' })
  assert.equal(engine.events('voice.error').some(event => event.data.code === 'HOTKEY'), true)
  assert.equal(engine.events('realtime.stopped').some(event => event.data.reason === 'hotkey'), true)
  assert.equal(engine.perception.stops, 1)
  await service.stop()
})

test('RealtimeService guide mode skips input and emits a guide overlay', async () => {
  const { engine, provider, service } = makeService()
  engine.mode = 'guide'
  try {
    await service.start()
    assert.equal(service.status().mode, 'guide')
    provider.emit({ type: 'tool-call', id: 'g1', name: 'act', args: { action: 'click', x: 100, y: 120 } })
    await waitFor(() => provider.toolResults.length === 1, { message: 'guide act tool result missing' })
    assert.equal(provider.toolResults[0].result.ok, true)
    assert.equal(provider.toolResults[0].result.skipped, true)
    assert.equal(engine.helperCalls.some(call => call.cmd === 'click'), false)
    assert.equal(engine.events('overlay').some(event => event.data.kind === 'guide' && event.data.mode === 'guide'), true)
  } finally {
    await service.stop()
  }
})

test('RealtimeService waits for confirmation and blocks a denied high-risk action', async () => {
  const { engine, provider, service } = makeService()
  const asked = []
  engine.confirmAction = async action => {
    asked.push(action)
    return { approved: false, cancelled: true, risk: { level: 3, label: '不可逆/对外', reason: 'test' } }
  }
  try {
    await service.start()
    provider.emit({ type: 'tool-call', id: 'c1', name: 'act', args: { action: 'type', text: 'please send email now' } })
    await waitFor(() => provider.toolResults.length === 1, { message: 'confirmation failure result missing' })
    assert.equal(asked.length, 1)
    assert.equal(asked[0].action, 'type')
    assert.equal(provider.toolResults[0].result.ok, false)
    assert.match(provider.toolResults[0].result.error, /确认.*未执行|拒绝/)
    assert.equal(engine.helperCalls.some(call => call.cmd === 'type'), false)
    assert.equal(engine.actions.length, 0)
  } finally {
    await service.stop()
  }
})

test('RealtimeService records the approved risk level in the action log', async () => {
  const { engine, provider, service } = makeService()
  engine.confirmAction = async () => ({ approved: true, risk: { level: 2, label: '有副作用', reason: 'test' } })
  try {
    await service.start()
    provider.emit({ type: 'tool-call', id: 'c2', name: 'act', args: { action: 'click', x: 10, y: 20 } })
    await waitFor(() => provider.toolResults.length === 1, { message: 'approved action result missing' })
    assert.equal(engine.actions.length, 1)
    assert.equal(engine.actions[0].risk, 2)
    assert.equal(engine.actions[0].target, '10,20')
  } finally {
    await service.stop()
  }
})

test('Realtime keeps confirmation pending across physical mouse input', async () => {
  let polls = 0
  const engine = createFakeEngine({ pollUserInput: () => ++polls > 1 })
  const { service, provider } = makeService({ engine })
  let answer
  engine.confirmAction = () => new Promise(resolve => {
    engine.confirming = true
    answer = () => { engine.confirming = false; resolve({ approved: true }) }
  })
  try {
    await service.start()
    provider.emit({ type: 'tool-call', id: 'approve', name: 'act', args: { action: 'click', x: 10, y: 10 } })
    await waitFor(() => engine.confirming && polls > 2)
    assert.equal(engine.actions.length, 0)
    assert.equal(engine.events('voice.bargein').length, 0)
    answer()
    await waitFor(() => provider.toolResults.length > 0)
    assert.equal(engine.actions.length, 1)
  } finally { await service.stop() }
})

test('physical user input interrupts a Realtime action without dropping the session', async () => {
  let polls = 0
  const engine = createFakeEngine({ pollUserInput: () => { polls += 1; return polls > 1 } })
  engine.activeRun = { id: 'planner-run', finished: false, promise: Promise.resolve(), stopReason: null }
  const provider = new FakeProvider()
  const service = createRealtimeService({
    engine,
    config: { backend: 'gemini', available: true, apiKey: 'test', model: 'gemini-live-1', audioRate: 16000, maxFps: 10, speak: false },
    providerFactory: () => provider,
    logger: { warn() {} },
    watchdogIntervalMs: 5,
  })
  try {
    await service.start()
    await waitFor(() => engine.events('voice.bargein').some(event => event.data.reason === 'user-input'), {
      message: 'user input did not interrupt the Realtime action',
    })
    assert.equal(engine.lastStopReason, 'user-input')
    assert.equal(provider.closed, false, 'the Realtime session should stay connected for the next voice turn')
    assert.equal(service.status().connected, true)
  } finally {
    await service.stop()
  }
})

test('an unavailable RealtimeService refuses to start', async () => {
  const engine = createFakeEngine()
  const service = createRealtimeService({
    engine,
    config: { backend: 'off', available: false, reason: '未配置' },
    providerFactory: () => { throw new Error('should not be called') },
  })
  assert.equal(service.available, false)
  await assert.rejects(() => service.start(), /Realtime 未配置/)
  assert.equal(engine.perception.starts, 0)
})

test('RealtimeService disconnects an idle session and reports the reason', async () => {
  const engine = createFakeEngine()
  engine.getSettings = () => ({ sessionLimitMinutes: 0, idleDisconnectSeconds: 1 })
  const provider = new FakeProvider()
  const service = createRealtimeService({
    engine,
    config: { backend: 'gemini', available: true, apiKey: 'test', model: 'gemini-live-1', audioRate: 16000, maxFps: 10, speak: false },
    providerFactory: () => provider,
    logger: { warn() {} },
  })
  try {
    await service.start()
    await waitFor(() => provider.closed, { timeout: 2500, message: 'idle session did not disconnect' })
    assert.equal(engine.events('voice.error').some(event => event.data.code === 'IDLE_DISCONNECT'), true)
  } finally {
    await service.stop()
  }
})

test('RealtimeService enforces the per-session time limit', async () => {
  const engine = createFakeEngine()
  let clock = Date.now()
  engine.getSettings = () => ({ sessionLimitMinutes: 1, idleDisconnectSeconds: 0 })
  const provider = new FakeProvider()
  const service = createRealtimeService({
    engine,
    config: { backend: 'gemini', available: true, apiKey: 'test', model: 'gemini-live-1', audioRate: 16000, maxFps: 10, speak: false },
    providerFactory: () => provider,
    logger: { warn() {} },
    now: () => clock,
  })
  try {
    await service.start()
    clock += 61_000
    await waitFor(() => provider.closed, { timeout: 2500, message: 'session limit did not disconnect' })
    assert.equal(engine.events('voice.error').some(event => event.data.code === 'SESSION_LIMIT'), true)
  } finally {
    await service.stop()
  }
})


test('Realtime takeover stays paused until explicit resume with new frame and valid control ID', async () => {
  let polls = 0
  const engine = createFakeEngine({ pollUserInput: () => ++polls === 2 })
  const { service, provider } = makeService({ engine })
  try {
    await service.start()
    const first = service.status().controlId
    await waitFor(() => service.status().actionsPaused)
    const id = service.status().controlId
    assert.notEqual(first, id)
    assert.equal(await service.resumeActions(first), false)
    provider.emit({ type: 'tool-call', id: 'queued', name: 'act', args: { action: 'click', x: 5, y: 5 } })
    provider.emit({ type: 'tool-call', id: 'planner', name: 'task', args: { goal: 'click' } })
    await waitFor(() => provider.toolResults.length === 2)
    assert.ok(provider.toolResults.every(reply => reply.result.ok === false))
    assert.equal(engine.actions.length, 0)
    const frames = provider.frames.length
    const read = engine.perception.latest
    engine.perception.latest = async () => null
    assert.equal(await service.resumeActions(id), false)
    assert.equal(service.status().actionsPaused, true)
    engine.perception.latest = read
    assert.equal(await service.resumeActions(id), true)
    assert.ok(provider.frames.length > frames)
    assert.equal(service.status().actionsPaused, false)
    assert.equal(service.pauseActions(id), false)
    provider.emit({ type: 'tool-call', id: 'new', name: 'act', args: { action: 'click', x: 7, y: 5 } })
    await waitFor(() => engine.actions.length === 1)
  } finally { await service.stop() }
})

test('Realtime drops duplicate call IDs and actions queued before the preceding result', async () => {
  const { service, provider, engine } = makeService()
  try {
    await service.start()
    const click = id => provider.emit({ type: 'tool-call', name: 'act', id, args: { action: 'click', x: 11, y: 7 } })
    click('first')
    click('queued')
    await waitFor(() => provider.toolResults.length === 2)
    assert.equal(provider.toolResults[1].result.ok, false)
    click('first')
    click('fresh')
    await waitFor(() => provider.toolResults.length === 3)
    assert.equal(provider.toolResults.at(-1).id, 'fresh')
    assert.equal(engine.actions.length, 2)
  } finally { await service.stop() }
})


test('Realtime guide waits for user acknowledgment before refreshing and returning tool result', async () => {
  const { engine, provider, service } = makeService()
  engine.mode = 'guide'
  let finish
  engine.waitForGuide = () => new Promise(resolve => { finish = resolve })
  try {
    await service.start()
    provider.emit({ type: 'tool-call', id: 'guide', name: 'act', args: { action: 'click', x: 10, y: 5 } })
    await waitFor(() => finish)
    assert.equal(provider.toolResults.length, 0)
    const frames = provider.frames.length
    finish({ approved: true })
    await waitFor(() => provider.toolResults.length === 1)
    assert.equal(provider.toolResults[0].result.guided, true)
    assert.ok(provider.frames.length > frames)
    assert.equal(engine.helperCalls.some(c => c.cmd === 'click'), false)
  } finally { await service.stop() }
})

test('uncertain native result stops Realtime and discards the queued write', async () => {
  for (const failure of ['unverified', 'timeout']) {
    const { engine, provider, service } = makeService()
    const original = engine.helper.request
    const writes = []
    engine.confirmAction = async () => ({ approved: true, uiInfo: { targetRef: 'local-ref' } })
    engine.helper.request = async (cmd, args) => {
      if (cmd !== 'click') return original(cmd, args)
      writes.push(args.targetRef)
      if (failure === 'timeout') throw new Error('timeout')
      return { ok: false, uncertain: true, error: 'UIA_RESULT_UNVERIFIED' }
    }
    try {
      await service.start()
      for (const id of ['a', 'b']) {
        provider.emit({ type: 'tool-call', id, name: 'act', args: { action: 'click', x: 10, y: 10 } })
      }
      await waitFor(() => provider.closed)
      assert.deepEqual(writes, ['local-ref'])
      assert.equal(engine.actions.length, 0)
      assert.deepEqual(provider.toolResults, [])
      assert.equal(engine.events('voice.error').at(-1).data.code, 'ACTION_UNVERIFIED')
    } finally { await service.stop() }
  }
})

test('Native Live cannot start a Planner task through an unadvertised tool', async () => {
  const { engine, service, provider } = makeService({ tools: NATIVE_REALTIME_TOOLS })
  try {
    await service.start()
    provider.emit({ type: 'tool-call', id: 'unknown', name: 'task', args: { goal: 'open settings' } })
    await waitFor(() => provider.toolResults.length > 0)
    assert.deepEqual(engine.commands, [])
    assert.equal(provider.toolResults[0].result.ok, false)
    provider.emit({ type: 'tool-call', id: 'allowed', name: 'say', args: { text: 'one' } })
    await waitFor(() => provider.toolResults.length === 2)
    assert.equal(provider.toolResults[1].result.ok, true)
  } finally { await service.stop() }
})

test('resuming after takeover cannot revive the old reply, audio or late tool IDs', async () => {
  for (const backend of ['openai', 'gemini']) {
    const { engine, service, provider } = makeService({ config: { backend } })
    const audio = () => provider.emit({ type: 'audio-output', data: Buffer.from('speech') })
    const task = id => provider.emit({ type: 'tool-call', id, name: 'task', args: { goal: id } })
    try {
      await service.start()
      audio()
      assert.equal(service.pauseActions(service.status().controlId), true)
      audio()
      assert.equal(await service.resumeActions(service.status().controlId), true)
      audio()
      task('late')
      provider.emit({ type: 'turn-complete' })
      if (backend === 'openai') provider.emit({ type: 'turn-start' })
      audio()
      task('late')
      task('fresh')
      await waitFor(() => provider.toolResults.some(r => r.id === 'fresh'))
      assert.deepEqual(engine.commands, ['fresh'])
      assert.equal(engine.events('realtime.audio').length, 2)
    } finally { await service.stop() }
  }
})

test('an interruption during or just after dispatch still checks the result before accepting another click', async () => {
  for (const hold of ['click', 'review']) {
    const { engine, service, provider } = makeService({ config: { maxFps: 0.1 } })
    const request = engine.helper.request
    const read = engine.perception.latest
    let clicks = 0, reviewed = 0, release
    const pending = () => new Promise(resolve => { release = resolve })
    engine.helper.request = async (cmd, args) => {
      if (cmd === 'click' && ++clicks === 1 && hold === 'click') await pending()
      return request(cmd, args)
    }
    engine.perception.latest = async options => {
      if (options.afterAction && ++reviewed === 1 && hold === 'review') await pending()
      return read()
    }
    const click = id => provider.emit({ type: 'tool-call', name: 'act', id, args: { action: 'click', x: 11, y: 7 } })
    try {
      await service.start()
      await waitFor(() => provider.frames.length === 1)
      click('original')
      await waitFor(() => release)
      service.interruptForVoice()
      provider.emit({ type: 'turn-complete' })
      click('stale')
      release()
      await waitFor(() => provider.toolResults.length > 0)
      assert.equal(clicks, 1)
      assert.equal(engine.actions.length, 1)
      assert.ok(reviewed > 0)
      assert.equal(provider.frames.length, 2)
      assert.equal(provider.toolResults[0].id, 'stale')
      assert.equal(provider.toolResults[0].result.ok, false)
      click('fresh')
      await waitFor(() => provider.toolResults.length === 2)
      assert.equal(clicks, 2)
      assert.equal(provider.toolResults[1].result.ok, true)
    } finally { release?.(); await service.stop() }
  }
})

test('a congested realtime session stops screen capture and refuses further audio', async () => {
  const { engine, provider, service } = makeService()
  let attempts = 0
  provider.sendAudio = async () => {
    attempts++
    throw Object.assign(new Error('backlog'), { code:'AUDIO_BACKLOG' })
  }
  try {
    await service.start()
    for (let i = 0; i < 2; i++) await service.sendAudio(Buffer.alloc(1600))
    assert.equal(attempts, 1)
    assert.equal(service.status().connected,false)
    assert.equal(engine.perception.stops,1)
    assert.equal(engine.events('realtime.stopped').at(-1).data.reason,'audio-backlog')
  } finally { await service.stop() }
})

test('stable spoken control cue only annotates, correction and late tab switch invalidate it',async()=>{
  const {engine,service,provider}=makeService()
  const cues=[], commands=[]
  let tab='a'
  engine.showOverlay=o=>cues.push(o)
  engine.perception.latest=async()=>({foregroundHwnd:8,width:800,height:600,generation:1,browserView:'a'})
  engine.helper.request=async cmd=>{
    commands.push(cmd)
    if(cmd==='uia.controls')return {ok:true,origin:{x:0,y:0},hwnd:8,browserView:'a',controls:[
      {ok:true,window:{hwnd:8},element:{role:'Button',password:false,processId:3,runtimeId:'c',bounds:{x:10,y:20,width:50,height:10}}}]}
    return {ok:true,hwnd:8,browserView:tab}
  }
  const partial=text=>provider.emit({type:'input-transcript',text,final:false})
  try{
    await service.start()
    partial('指出最左按钮')
    partial('不对')
    await new Promise(r=>setTimeout(r,255))
    assert.equal(cues.length,0)
    partial('指出最右按钮')
    await waitFor(()=>cues.length===1)
    assert.equal(cues[0].x,35)
    partial('统计可见按钮')
    await waitFor(()=>cues.length===2)
    assert.match(cues.pop().text,/1 个按钮/)
    partial('点击最右按钮')
    await waitFor(()=>cues.length===2)
    assert.equal(cues.pop().kind,'guide')
    const before=commands.filter(c=>c==='uia.controls').length
    partial('先指出最左按钮，然后')
    partial('先指出最左按钮，然后看标题')
    await waitFor(()=>cues.length===2)
    assert.equal(cues.pop().label,'最左按钮')
    assert.equal(commands.filter(c=>c==='uia.controls').length,before+1)
    partial('先指出最左按钮，不对，改成指出最右按钮')
    await waitFor(()=>cues.length===2)
    assert.equal(cues.pop().label,'最右按钮')
    partial('先指出最左按钮，然后不要点击')
    tab='b'
    partial('标出最左侧的按钮')
    await new Promise(r=>setTimeout(r,270))
    assert.equal(cues.length,1)
    assert.equal(commands.some(c=>['click','type','move'].includes(c)),false)
  }finally{await service.stop()}
})

test('static JPEGs with new generations stay local until the window changes',async()=>{
  const {engine,provider,service}=makeService()
  let reads=0, hwnd=40
  const capture=engine.perception.latest
  engine.perception.latest=async()=>({...await capture(),foregroundHwnd:hwnd,generation:++reads})
  try{
    await service.start()
    await waitFor(()=>reads>=3)
    assert.equal(provider.frames.length,1)
    hwnd=41
    await waitFor(()=>provider.frames.length===2)
    assert.equal(provider.frames[1].foregroundHwnd,41)
  }finally{await service.stop()}
})

test('exact spoken emergency command ends the live session before any tool dispatch',async()=>{
  const {engine,service,provider}=makeService()
  try{
    await service.start()
    provider.emit({type:'input-transcript',text:'不要停止共享',final:false})
    assert.equal(service.connected,true)
    engine.activeRun = {id:1}
    provider.emit({type:'input-transcript',text:'紧急停止',final:true})
    assert.equal(engine.lastStopReason,'user')
    await waitFor(()=>engine.events('realtime.stopped').some(e=>e.data.reason==='voice-stop'))
    assert.equal(engine.actions.length,0)
    assert.equal(service.connected,false)
  }finally{await service.stop()}
})

test('spoken pause revokes pending actions and a spoken continue cannot grant control',async()=>{
  const {engine,provider,service}=makeService()
  try{
    await service.start()
    const speak=text=>provider.emit({type:'input-transcript',text,final:true})
    speak('不要暂停操作')
    assert.equal(service.status().actionsPaused,false)
    provider.emit({type:'tool-call',id:'queued',name:'act',args:{action:'click',x:7,y:5}})
    speak('等一下，先别点')
    assert.equal(service.status().actionsPaused,true)
    speak('继续')
    assert.equal(service.status().actionsPaused,true)
    await new Promise(r=>setImmediate(r))
    assert.equal(engine.actions.length,0)
    assert.equal(engine.helperCalls.some(c=>c.cmd==='click'),false)
  }finally{await service.stop()}
})
test('correction with no preceding speech-start cancels queued tools',async()=>{
  const {engine,provider,service}=makeService()
  try{
    await service.start()
    provider.emit({type:'tool-call',id:'old',name:'act',args:{action:'click',x:7,y:5}})
    provider.emit({type:'input-transcript',text:'不对，改成只看',final:false})
    await new Promise(r=>setImmediate(r))
    assert.equal(engine.actions.length,0)
    assert.ok(engine.events('voice.bargein').length)
  }finally{await service.stop()}
})

test('live window inspection detects modal changes even with identical image bytes',async()=>{
  const {engine,provider,service}=makeService()
  let gen=1
  engine.perception.latest=async({force})=>({foregroundHwnd:7,generation:gen,width:400,height:300,
    bytes:Buffer.from('same'),dialog:force&&gen===2?{id:'private',x:4,y:4,width:80,height:80}:null})
  try{
    await service.start()
    await waitFor(()=>provider.frames.length===1)
    gen=2
    await waitFor(()=>provider.frames.length===2)
    assert.equal(provider.frames[1].dialog.id,'private')
    assert.equal(engine.events('realtime.notice').length,1)
    assert.doesNotMatch(JSON.stringify(engine.events('realtime.notice')),/private/)
    assert.equal(engine.actions.length,0)
  }finally{await service.stop()}
})

test('live cursor bursts coalesce identical pixels without blocking new content',async()=>{
  const {engine,provider,service}=makeService()
  const capture=engine.perception.latest
  let x=0, changed=false
  engine.perception.latest=async()=>({...await capture(),foregroundHwnd:40,generation:++x,
    cursor:{x,y:1},bytes:Buffer.from([changed?2:1])})
  try{
    await service.start()
    await waitFor(()=>x>=2)
    assert.equal(provider.frames.length,1)
    changed=true
    await waitFor(()=>provider.frames.length>=2)
    assert.equal(provider.frames[1].bytes[0],2)
  }finally{await service.stop()}
})

test('spoken withdrawal cancels pending confirmation before a delayed click',async()=>{
  const {engine,service,provider}=makeService()
  let approved, cancelled=0
  engine.confirmAction=()=>new Promise(resolve=>{
    engine.confirming=true
    approved=()=>{engine.confirming=false;resolve({approved:true})}
  })
  engine.cancelConfirmation=()=>{cancelled++;approved()}
  try{
    await service.start()
    const draft=text=>provider.emit({type:'input-transcript',text,final:false})
    for(const text of ['不要暂停操作','输入「等等」','念出，等一下']) draft(text)
    assert.equal(service.status().actionsPaused,false)
    // Settle the previous drafts before the next fully spoken instruction.
    provider.emit({type:'input-transcript',text:'点击这个按钮',final:true})
    provider.emit({type:'tool-call',id:'waiting',name:'act',args:{action:'click',x:7,y:5}})
    await waitFor(()=>engine.confirming)
    draft('点这个，先别点')
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(service.status().actionsPaused,true)
    assert.equal(cancelled,1)
    assert.equal(engine.actions.length,0)
    assert.equal(engine.helperCalls.some(c=>c.cmd==='click'),false)
  }finally{approved?.();await service.stop()}
})

test('spaced Chinese withdrawal drafts pause once without interpreting dictated or negated text',async()=>{
  for(const phrase of ['先 别 点 击','请先 别提交！','好的，别 按 回车','撤销 确认','先别 发 送']){
    const {engine,service,provider}=makeService()
    try{
      await service.start()
      const say=(text,final=false)=>provider.emit({type:'input-transcript',text,final})
      for(const text of ['不要 暂停操作','输入「先 别 点」','听写，先别提交','翻译，先别发 送','记录，别 按回车'])say(text)
      assert.equal(service.status().actionsPaused,false)
      say(phrase)
      const id=service.status().controlId
      assert.equal(service.status().actionsPaused,true,phrase)
      say(phrase,true)
      assert.equal(service.status().controlId,id)
      assert.equal(engine.actions.length,0)
    }finally{await service.stop()}
  }
})

test('watcher change wakes a backed-off live view and sends the freshly verified frame',async()=>{
  const {engine,provider,service}=makeService()
  let calls=0,change=false,checked=false
  const p=engine.perception
  p.latestFrame={generation:1,bytes:Buffer.from([99])}
  p.latest=async({force})=>{
    calls++
    if(change&&force)checked=true
    return {foregroundHwnd:91,generation:change?2:1,width:800,height:600,
      mime:'image/jpeg',bytes:Buffer.from([change?8:1])}
  }
  try{
    await service.start()
    await waitFor(()=>calls>=4,{message:'did not sample',timeout:5000})
    assert.equal(provider.frames.length,1)
    change=true
    p.latestFrame={generation:2,bytes:Buffer.from([99])}
    await waitFor(()=>provider.frames.length===2,{message:'new frame missing',timeout:3000})
    assert.equal(checked,true)
    assert.equal(provider.frames[1].bytes[0],8)
  }finally{await service.stop()}
})

test('partial outline does not execute or replay queued clicks after revision',async()=>{
  const {provider,engine,service}=makeService()
  try{
    await service.start()
    const say=(text,final=false)=>provider.emit({type:'input-transcript',text,final})
    const click=id=>provider.emit({type:'tool-call',id,name:'act',args:{action:'click',x:7,y:5}})
    say('打开记事本再读取标题')
    const cue=engine.events('transcript.partial').at(-1).data.cue
    assert.match(cue,/定位指定应用 → 读取所需信息/)
    assert.doesNotMatch(cue,/记事本/)
    click('early')
    say('查看状态',true)
    await waitFor(()=>provider.toolResults.length===1)
    assert.equal(provider.toolResults[0].result.ok,false)
    assert.equal(engine.helperCalls.some(c=>c.cmd==='click'),false)
    click('new')
    await waitFor(()=>provider.toolResults.length===2)
    assert.equal(provider.toolResults[1].result.ok,true)
  }finally{await service.stop()}
})

test('a changed transcript invalidates a click waiting on confirmation',async()=>{
  const {provider,engine,service}=makeService()
  let allow
  engine.confirmAction=()=>new Promise(resolve=>{allow=()=>resolve({approved:true})})
  try{
    await service.start()
    provider.emit({type:'tool-call',id:'pending-preview',name:'act',args:{action:'click',x:7,y:5}})
    await waitFor(()=>allow)
    provider.emit({type:'input-transcript',text:'查看网页标题',final:false})
    provider.emit({type:'input-transcript',text:'查看网页标题',final:true})
    allow()
    await waitFor(()=>provider.toolResults.length===1)
    assert.equal(provider.toolResults[0].result.ok,false)
    assert.equal(engine.helperCalls.some(c=>c.cmd==='click'),false)
  }finally{allow?.();await service.stop()}
})

test('same-generation foreground switch forces inspection before live upload',async()=>{
  const {engine,provider,service}=makeService()
  let calls=0,change=false,checked=false
  const p=engine.perception
  p.latestFrame={generation:1,bytes:Buffer.from([99])}
  p.latest=async({force})=>{
    calls++
    if(change&&force)checked=true
    return {foregroundHwnd:change?92:91,generation:1,width:800,height:600,
      mime:'image/jpeg',bytes:Buffer.from([1])}
  }
  try{
    await service.start()
    await waitFor(()=>calls>=4,{message:'did not sample',timeout:5000})
    assert.equal(provider.frames.length,1)
    change=true
    p.latestFrame={foregroundHwnd:92,generation:1,bytes:Buffer.from([99])}
    await waitFor(()=>provider.frames.length===2,{message:'new frame missing',timeout:3000})
    assert.equal(checked,true)
    assert.equal(provider.frames[1].foregroundHwnd,92)
  }finally{await service.stop()}
})

test('a spoken stop and revision interrupts even in a partial without punctuation',async()=>{
  const {service,provider,engine}=makeService()
  try{
    await service.start()
    const say=text=>provider.emit({type:'input-transcript',text,final:false})
    say('输入「先别删除」')
    assert.equal(service.status().actionsPaused,false)
    say('先 别 删 除 改成核对名称')
    assert.equal(service.status().actionsPaused,true)
    assert.equal(engine.actions.length,0)
  }finally{await service.stop()}
})
