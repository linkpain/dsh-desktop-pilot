import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { GeminiLiveProvider } from '../lib/v2/realtime/gemini-live.js'
import { OpenAIRealtimeProvider } from '../lib/v2/realtime/openai-realtime.js'
import { NATIVE_REALTIME_TOOLS, REALTIME_TOOLS } from '../lib/v2/realtime/tools.js'
import { resolveRealtimeConfig } from '../lib/v2/realtime/config.js'

class FakeSocket extends EventEmitter {
  constructor() {
    super()
    this.sent = []
    this.open = false
    this.closed = false
  }
  async connect() { this.open = true }
  sendJson(payload) { this.sent.push(payload) }
  close(code = 1000, reason = '') {
    this.open = false
    this.closed = true
    this.emit('close', code, reason)
  }
  message(payload) { this.emit('message', JSON.stringify(payload), false) }
}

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

function listen(provider) {
  const events = []
  provider.onEvent(event => events.push(event))
  return events
}

test('closing during socket handshake cancels readiness and prevents a late setup', async () => {
  const socket = new FakeSocket()
  let release
  socket.connect = () => new Promise(resolve => { release = resolve })
  const provider = new OpenAIRealtimeProvider({ apiKey: 'test', createSocket: () => socket })
  const connecting = provider.connect()
  await provider.close()
  await assert.rejects(connecting, /已关闭/)
  release()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(socket.sent, [])
  assert.equal(provider.connected, false)
})

test('Gemini Live provider builds setup/audio/frame/tool messages and normalizes server events', async () => {
  const fake = new FakeSocket()
  let captured
  const provider = new GeminiLiveProvider({
    apiKey: 'test-gemini-key',
    model: 'gemini-live-1',
    systemPrompt: 'system prompt',
    tools: REALTIME_TOOLS,
    createSocket: (url, options) => { captured = { url, options }; return fake },
  })
  const events = listen(provider)
  try {
    const connecting = provider.connect()
    await waitFor(() => fake.sent.length === 1, { message: 'Gemini setup was not sent' })
    const setup = fake.sent[0].setup
    assert.equal(captured.url.includes('key=test-gemini-key'), true)
    assert.equal(captured.options.headers.Authorization, undefined)
    assert.equal(setup.model, 'models/gemini-live-1')
    assert.equal(setup.systemInstruction.parts[0].text, 'system prompt')
    assert.equal(setup.tools[0].functionDeclarations[0].name, 'act')
    assert.deepEqual(setup.contextWindowCompression, { slidingWindow: {} })
    assert.deepEqual(setup.inputAudioTranscription, {})
    assert.equal(setup.generationConfig.responseModalities[0], 'TEXT')
    fake.message({ setupComplete: {} })
    await connecting
    assert.equal(provider.connected, true)

    await provider.sendAudio(Buffer.from([1, 2, 3, 4]))
    const audio = fake.sent.at(-1).realtimeInput.audio
    assert.equal(audio.mimeType, 'audio/pcm;rate=16000')
    assert.equal(Buffer.from(audio.data, 'base64').length, 4)

    await provider.sendFrame({ bytes: Buffer.from([9, 8, 7]), mime: 'image/jpeg' })
    const frame = fake.sent.at(-1).realtimeInput.video
    assert.equal(frame.mimeType, 'image/jpeg')
    assert.equal(Buffer.from(frame.data, 'base64').length, 3)

    await provider.sendToolResult('call-1', 'act', { ok: true })
    assert.deepEqual(fake.sent.at(-1), {
      toolResponse: { functionResponses: [{ id: 'call-1', name: 'act', response: { ok: true } }] },
    })

    fake.message({ toolCall: { functionCalls: [{ id: 'c1', name: 'act', args: { action: 'click', x: 2, y: 3 } }] } })
    fake.message({ serverContent: { inputTranscription: { text: '你好', finished: false } } })
    fake.message({ serverContent: { outputTranscription: { text: '好的' }, turnComplete: true } })
    fake.message({ usageMetadata: { promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 12 }, { modality: 'IMAGE', tokenCount: 5 }], responseTokensDetails: [{ modality: 'TEXT', tokenCount: 4 }] } })
    assert.equal(events.some(event => event.type === 'tool-call' && event.id === 'c1' && event.args.action === 'click'), true)
    assert.equal(events.some(event => event.type === 'input-transcript' && event.text === '你好' && event.final === false), true)
    assert.equal(events.some(event => event.type === 'output-transcript' && event.final === true), true)
    const usage = events.find(event => event.type === 'usage')
    assert.equal(usage.usage.inputTokens, 17)
    assert.equal(usage.usage.inputAudioTokens, 12)
    assert.equal(usage.usage.inputImageTokens, 5)
    assert.equal(usage.usage.outputTokens, 4)
  } finally {
    await provider.close()
  }
})

test('Gemini Live provider reconnects with its latest session resumption handle', async () => {
  const sockets = []
  const provider = new GeminiLiveProvider({
    apiKey: 'test-key',
    systemPrompt: 'system',
    tools: [],
    reconnect: { reconnectDelayMs: 5, maxReconnects: 2 },
    createSocket: () => {
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket
    },
  })
  const events = listen(provider)
  try {
    const connecting = provider.connect()
    await waitFor(() => sockets.length === 1 && sockets[0].sent.length === 1)
    sockets[0].message({ setupComplete: {} })
    await connecting
    assert.equal(provider.connected, true)
    sockets[0].message({ sessionResumptionUpdate: { newHandle: 'resume-handle-1', resumable: true } })
    sockets[0].emit('close', 1006, '')
    await waitFor(() => sockets.length === 2, { message: 'provider did not reconnect' })
    await waitFor(() => sockets[1].sent.length === 1, { message: 'reconnect setup missing' })
    assert.equal(sockets[1].sent[0].setup.sessionResumption.handle, 'resume-handle-1')
    sockets[1].message({ setupComplete: {} })
    await waitFor(() => provider.connected === true)
    assert.equal(events.some(event => event.type === 'reconnecting'), true)
    assert.equal(events.some(event => event.type === 'ready' && event.reconnected === true), true)
    sockets[0].message({ toolCall: { functionCalls: [{ id: 'old', name: 'act' }] } })
    sockets[0].emit('error', new Error('old socket'))
    sockets[0].emit('close', 1006, '')
    assert.equal(events.some(event => event.type === 'tool-call' || event.type === 'error'), false)
    assert.equal(provider.connected, true)
  } finally {
    await provider.close()
  }
})

test('Gemini interruption drops residual PCM, transcript and tool calls in the same packet', () => {
  const provider = new GeminiLiveProvider({ apiKey: 'test-key' })
  const events = listen(provider)
  provider._handleServerMessage({
    toolCall: { functionCalls: [{ name: 'act', id: 'old' }] },
    serverContent: {
      interrupted: true, turnComplete: true, outputTranscription: { text: 'old' },
      modelTurn: { parts: [{ inlineData: { data: 'YWJj', mimeType: 'audio/pcm' } }] },
    },
  })
  assert.deepEqual(events.map(e => e.type), ['interrupted', 'turn-complete'])
})

test('OpenAI ignores cancelled and out-of-order response payloads but still counts usage', () => {
  const provider = new OpenAIRealtimeProvider({ apiKey: 'test-key' })
  const events = listen(provider)
  const emit = (type, fields = {}) => provider._handleServerMessage({ type, ...fields })
  const call = id => ({ type: 'function_call', call_id: id, name: 'task', arguments: '{}' })
  emit('response.created', { response: { id: 'A' } })
  emit('input_audio_buffer.speech_started')
  emit('response.output_item.done', { response_id: 'A', item: call('stale') })
  emit('response.created', { response: { id: 'B' } })
  emit('response.output_audio_transcript.delta', { response_id: 'B', delta: 'new' })
  emit('response.output_audio.delta', { response_id: 'A', delta: 'YWJj' })
  emit('response.done', { response: { id: 'A', output: [call('old')], usage: { input_tokens: 5 } } })
  emit('response.done', { response: { id: 'B', status: 'completed', output: [call('fresh')] } })
  emit('response.created', { response: { id: 'C' } })
  emit('response.done', { response: { id: 'C', status: 'cancelled', output: [call('cancelled')] } })
  assert.deepEqual(events.filter(e => e.type === 'tool-call').map(e => e.id), ['fresh'])
  assert.equal(events.filter(e => e.type === 'audio-output').length, 0)
  assert.equal(events.find(e => e.type === 'usage').usage.inputTokens, 5)
  assert.equal(events.find(e => e.type === 'output-transcript' && e.final).text, 'new')
})

test('OpenAI streams audio immediately but dispatches tools only from a successful final response', () => {
  const provider = new OpenAIRealtimeProvider({ apiKey: 'test' })
  const events = listen(provider)
  const emit = message => provider._handleServerMessage(message)
  for (const status of ['cancelled', 'incomplete', 'failed', 'completed']) {
    const call = { type: 'function_call', status: 'completed', call_id: status, name: 'act', arguments: '{"action":"click"}' }
    emit({ type: 'response.created', response: { id: status } })
    emit({ type: 'response.output_audio.delta', response_id: status, delta: 'YWJj' })
    assert.equal(events.at(-1).type, 'audio-output')
    emit({ type: 'response.function_call_arguments.done', response_id: status, call_id: status, name: call.name, arguments: call.arguments })
    emit({ type: 'response.output_item.done', response_id: status, item: call })
    assert.equal(events.some(e => e.type === 'tool-call'), false)
    emit({ type: 'response.done', response: { id: status, status, output: [call] } })
  }
  assert.deepEqual(events.filter(e => e.type === 'tool-call').map(e => e.id), ['completed'])
})

test('OpenAI deduplicates delayed speech events and ignores stale response starts after local barge-in', async () => {
  const socket = new FakeSocket()
  const provider = new OpenAIRealtimeProvider({ apiKey: 'test', createSocket: () => socket })
  const events = listen(provider)
  try {
    const connecting = provider.connect()
    await waitFor(() => socket.sent.length === 1)
    socket.message({ type: 'session.updated' })
    await connecting
    const speech = item_id => socket.message({ type: 'input_audio_buffer.speech_started', item_id })
    const begin = id => socket.message({ type: 'response.created', response: { id } })
    const audio = response_id => socket.message({ type: 'response.output_audio.delta', response_id, delta: 'YWJj' })
    begin('old')
    provider.interruptResponse()
    provider.interruptResponse()
    audio('old')
    assert.deepEqual(socket.sent.slice(1), [{ type: 'response.cancel', response_id: 'old' }])
    speech('one')
    const done = { type: 'response.done', response: { id: 'old', status: 'cancelled', usage: { input_tokens: 3 } } }
    socket.message(done)
    begin('current')
    speech('one')
    begin('old')
    socket.message(done)
    audio('old')
    audio('current')
    assert.deepEqual(events.filter(e => e.type === 'speech-start').length, 1)
    assert.equal(events.filter(e => e.type === 'turn-start').length, 2)
    assert.equal(events.filter(e => e.type === 'usage').length, 1)
    assert.equal(events.at(-1).type, 'audio-output')
    assert.equal(events.filter(e => e.type === 'audio-output').length, 1)
  } finally { await provider.close() }
})

test('OpenAI drops missing and unconfirmed tool results after an idle timeout and accepts the next turn', async () => {
  const socket = new FakeSocket()
  const provider = new OpenAIRealtimeProvider({ apiKey: 'test', createSocket: () => socket, toolFinalTimeoutMs: 15 })
  const events = listen(provider)
  const item = { type: 'function_call', call_id: 'click', name: 'act', arguments: '{}' }
  try {
    const connecting = provider.connect()
    await waitFor(() => socket.sent.length === 1)
    socket.message({ type: 'session.updated' })
    await connecting
    socket.message({ type: 'response.output_item.done', item })
    socket.message({ type: 'response.done', response: { status: 'completed', output: [item] } })
    socket.message({ type: 'response.created', response: { id: 'unknown' } })
    socket.message({ type: 'response.done', response: { id: 'unknown', output: [item] } })
    socket.message({ type: 'response.created', response: { id: 'timeout' } })
    socket.message({ type: 'response.output_item.done', response_id: 'timeout', item })
    await waitFor(() => events.some(e => e.type === 'tool-timeout'))
    assert.deepEqual(socket.sent.at(-1), { type: 'response.cancel', response_id: 'timeout' })
    socket.message({ type: 'response.done', response: { id: 'timeout', status: 'completed', output: [item] } })
    socket.message({ type: 'response.created', response: { id: 'fresh' } })
    socket.message({ type: 'response.done', response: {
      id: 'fresh', status: 'completed', output: [{ ...item, call_id: 'fresh' }] } })
    assert.deepEqual(events.filter(e => e.type === 'tool-call').map(e => e.id), ['fresh'])
  } finally { await provider.close() }
})

test('OpenAI partial transcriptions accumulate without stale or duplicate finals replacing a newer utterance', () => {
  const provider = new OpenAIRealtimeProvider({ apiKey: 'test' })
  const events = listen(provider)
  const start = item_id => provider._handleServerMessage({ type: 'input_audio_buffer.speech_started', item_id })
  const delta = (item_id, delta) => provider._handleServerMessage({
    type: 'conversation.item.input_audio_transcription.delta', item_id, delta })
  const end = (item_id, transcript) => provider._handleServerMessage({
    type: 'conversation.item.input_audio_transcription.completed', item_id, transcript })
  start('a')
  delta('a', '先')
  start('b')
  delta('b', '暂停')
  end('a', '先别点')
  delta('b', '操作')
  end('b', '暂停操作。')
  end('b', '重复')
  delta('b', '迟到')
  assert.deepEqual(events.filter(e => e.type === 'input-transcript').map(e => e.text),
    ['先', '暂停', '暂停操作', '暂停操作。'])
})

test('OpenAI Realtime provider builds session/audio/image/tool messages and normalizes events', async () => {
  const fake = new FakeSocket()
  let captured
  const provider = new OpenAIRealtimeProvider({
    apiKey: 'test-openai-key',
    model: 'gpt-realtime-2.1',
    systemPrompt: 'system prompt',
    tools: REALTIME_TOOLS,
    createSocket: (url, options) => { captured = { url, options }; return fake },
  })
  const events = listen(provider)
  try {
    const connecting = provider.connect()
    await waitFor(() => fake.sent.length === 1, { message: 'OpenAI session.update was not sent' })
    assert.equal(captured.options.headers.Authorization, 'Bearer test-openai-key')
    assert.equal(captured.url.includes('model=gpt-realtime-2.1'), true)
    assert.equal(fake.sent[0].type, 'session.update')
    const session = fake.sent[0].session
    assert.equal(session.audio.input.format.rate, 24_000)
    assert.equal(session.tool_choice, 'auto')
    assert.equal(session.tools[0].name, 'act')
    assert.deepEqual(session.output_modalities, ['text'])
    fake.message({ type: 'session.updated' })
    await connecting
    assert.equal(provider.connected, true)

    await provider.sendAudio(Buffer.alloc(32, 1))
    const append = fake.sent.at(-1)
    assert.equal(append.type, 'input_audio_buffer.append')
    assert.ok(Buffer.from(append.audio, 'base64').length > 32, '16 kHz audio is resampled to 24 kHz')

    await provider.sendFrame({ bytes: Buffer.from([1, 2, 3]), mime: 'image/jpeg' })
    const frameMessage = fake.sent.at(-1)
    assert.equal(frameMessage.type, 'conversation.item.create')
    assert.equal(frameMessage.item.content[0].type, 'input_image')
    assert.match(frameMessage.item.content[0].image_url, /^data:image\/jpeg;base64,/)

    await provider.sendToolResult('call-9', 'act', { ok: true })
    assert.equal(fake.sent.at(-2).type, 'conversation.item.create')
    assert.equal(fake.sent.at(-2).item.type, 'function_call_output')
    assert.equal(fake.sent.at(-1).type, 'response.create')

    fake.message({ type: 'input_audio_buffer.speech_started' })
    fake.message({ type: 'conversation.item.input_audio_transcription.delta', delta: '你' })
    fake.message({ type: 'conversation.item.input_audio_transcription.completed', transcript: '你好' })
    fake.message({ type: 'response.created', response: { id: 'r' } })
    fake.message({ type: 'response.output_text.delta', response_id: 'r', delta: '好' })
    fake.message({ type: 'response.output_text.done', response_id: 'r', text: '好的' })
    const item = { type: 'function_call', call_id: 'call-dup', name: 'say', arguments: '{"text":"hello"}' }
    fake.message({ type: 'response.output_item.done', response_id: 'r', item })
    fake.message({ type: 'response.function_call_arguments.done', response_id: 'r', call_id: item.call_id, name: item.name, arguments: item.arguments })
    fake.message({ type: 'response.done', response: { id: 'r', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 4, input_token_details: { audio_tokens: 6, image_tokens: 2 }, output_token_details: { text_tokens: 4 } } } })
    fake.message({ type: 'conversation.item.created', item: { id: 'img-1', content: [{ type: 'input_image' }] } })
    fake.message({ type: 'conversation.item.created', item: { id: 'img-2', content: [{ type: 'input_image' }] } })
    fake.message({ type: 'conversation.item.created', item: { id: 'img-3', content: [{ type: 'input_image' }] } })

    assert.equal(events.some(event => event.type === 'speech-start'), true)
    assert.equal(events.some(event => event.type === 'input-transcript' && event.final === true && event.text === '你好'), true)
    assert.equal(events.some(event => event.type === 'output-transcript' && event.final === true), true)
    assert.equal(events.filter(event => event.type === 'tool-call' && event.id === 'call-dup').length, 1)
    assert.equal(events.some(event => event.type === 'tool-call' && event.args.text === 'hello'), true)
    const usage = events.find(event => event.type === 'usage')
    assert.equal(usage.usage.inputTokens, 10)
    assert.equal(usage.usage.inputAudioTokens, 6)
    assert.equal(usage.usage.inputImageTokens, 2)
    assert.equal(usage.usage.outputTokens, 4)
    assert.equal(fake.sent.some(item => item.type === 'conversation.item.delete' && item.item_id === 'img-1'), true)
  } finally {
    await provider.close()
  }
})

test('resolveRealtimeConfig chooses Gemini, OpenAI, or off from keys/options', () => {
  const gemini = resolveRealtimeConfig({ env: { GEMINI_API_KEY: 'g' }, options: {} })
  assert.equal(gemini.backend, 'gemini')
  assert.equal(gemini.available, true)
  assert.equal(gemini.model, 'gemini-live-1')
  const openai = resolveRealtimeConfig({ env: { OPENAI_API_KEY: 'o' }, options: {} })
  assert.equal(openai.backend, 'openai')
  assert.equal(openai.available, true)
  assert.equal(openai.model, 'gpt-realtime-2.1')
  assert.equal(resolveRealtimeConfig({ env: {}, options: {} }).available, false)
  assert.equal(resolveRealtimeConfig({ env: { GEMINI_API_KEY: 'g' }, options: { backend: 'off' } }).backend, 'off')
  assert.equal(resolveRealtimeConfig({ env: { OPENAI_API_KEY: 'o' }, options: { backend: 'gemini' } }).available, false)
  assert.equal(resolveRealtimeConfig({ env: { GEMINI_API_KEY: 'g' }, options: { speak: true } }).speak, true)
  assert.equal(resolveRealtimeConfig({ env: { GEMINI_API_KEY: 'g' }, options: {} }).outputAudioRate, 24000)
})

test('Native Live tool list excludes the Planner handoff', () => {
  assert.equal(REALTIME_TOOLS.some(tool => tool.name === 'task'), true)
  assert.equal(NATIVE_REALTIME_TOOLS.some(tool => tool.name === 'task'), false)
  assert.deepEqual(NATIVE_REALTIME_TOOLS.map(tool => tool.name), ['act', 'say'])
})

test('Gemini draft joins deltas, accepts snapshots and clears on interruption', () => {
  const provider = new GeminiLiveProvider({ apiKey: 'test-key' })
  const events = listen(provider)
  const push = (text, finished = false) => provider._handleServerMessage({ serverContent: { inputTranscription: { text, finished } } })
  push('请')
  push('打开')
  push('请打开表格')
  push('', true)
  push('旧句')
  provider._handleServerMessage({ serverContent: { interrupted: true } })
  push('新句')
  provider._handleServerMessage({ serverContent: { turnComplete: true } })
  assert.deepEqual(events.filter(e => e.type === 'input-transcript' && e.final).map(e => e.text), ['请打开表格', '新句'])
})

test('duplicate transcript and response completion speak only once per turn', () => {
  const p = new OpenAIRealtimeProvider({ apiKey: 'test' })
  const events = listen(p)
  for (const id of ['one', 'two']) {
    p._handleServerMessage({ type: 'response.created', response: { id } })
    p._handleServerMessage({ type: 'response.output_text.delta', response_id: id, delta: '确认' })
    for (let i = 0; i < 2; i++) p._handleServerMessage({ type: 'response.output_text.done', response_id: id, text: '确认' })
    p._handleServerMessage({ type: 'response.done', response: { id, status: 'completed' } })
  }
  assert.equal(events.filter(e => e.type === 'output-transcript' && e.final).length, 2)
})

test('a backed up realtime socket stops accepting new microphone audio', async () => {
  const provider = new OpenAIRealtimeProvider({ apiKey: 'test' })
  let sent = 0
  provider.socket = { bufferedBytes: 4*1024*1024, sendJson() { sent++ } }
  provider.connected = true
  await assert.rejects(provider.sendAudio(Buffer.alloc(1600)),/积压/)
  assert.equal(sent,0)
  provider.socket.bufferedBytes = 0
  await provider.sendAudio(Buffer.alloc(1600))
  assert.equal(sent,1)
  await provider.close()
})

test('OpenAI pending replies cannot speak after cancellation or barge-in', () => {
  const p = new OpenAIRealtimeProvider({apiKey:'test'})
  const finals=[]
  p.onEvent(e=>{if(e.type==='output-transcript' && e.final) finals.push(e.text)})
  for (const id of ['cancelled','interrupted','completed']) {
    p._handleServerMessage({type:'response.created',response:{id}})
    p._handleServerMessage({type:'response.output_text.done',response_id:id,text:id})
    assert.deepEqual(finals,[])
    if(id==='interrupted') p._handleServerMessage({type:'input_audio_buffer.speech_started',item_id:'s'})
    p._handleServerMessage({type:'response.done',response:{id,status:id==='cancelled'?id:'completed'}})
  }
  assert.deepEqual(finals,['completed'])
})
