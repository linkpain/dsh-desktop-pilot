import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { apply } from '../index.js'
import { isolatedHostOptions } from './host-options.js'
import { encodeMediaFrame } from '../lib/v2/audio.js'

function waitFor(predicate, { timeout = 3000, message = 'condition not met' } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      try {
        if (predicate()) { clearInterval(timer); resolve() }
        else if (Date.now() - started > timeout) { clearInterval(timer); reject(new Error(message)) }
      } catch (error) { clearInterval(timer); reject(error) }
    }, 10)
  })
}

test('voice events and binary audio flow through the real apply() WebSocket bridge', async t => {
  let transcript = '打开设置'
  let releaseLateAction
  const lateAction = new Promise(resolve => { releaseLateAction = resolve })
  const model = {
    requests: [],
    stream(options) {
      this.requests.push(options)
      const slow = this.requests.length === 2
      return (async function* generate() {
        if (slow) {
          await lateAction
          yield { type: 'text-delta', text: '{"action":"click","x":44,"y":55}' }
          return
        }
        yield { type: 'text-delta', text: '{"action":"finish","summary":"done"}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const frame = {
    generation: 1,
    width: 800,
    height: 600,
    cursor: { x: 1, y: 2 },
    mime: 'image/jpeg',
    bytes: Uint8Array.from([1, 2, 3, 4]),
  }
  const helperCalls = []
  const helper = {
    async request(cmd, args = {}) {
      helperCalls.push({ cmd, args })
      if (cmd === 'ping') return { ok: true, screen: { x: 0, y: 0, width: 800, height: 600 }, cursor: { x: 1, y: 2 } }
      if (cmd === 'poll') return { ok: true, pressed: false }
      return { ok: true }
    },
    status() { return { running: true, ready: true } },
    async dispose() {},
  }
  const perception = {
    async start() {},
    async stop() {},
    async latest() { return frame },
    async waitForChange() { return frame },
  }
  const stt = {
    id: 'mock-streaming-stt',
    streaming: true,
    supportsPartial: true,
    createSession({ onPartial }) {
      let chunks = 0
      return {
        push() { chunks += 1; onPartial?.(`partial-${chunks}`) },
        async finish() { return transcript },
        cancel() {},
      }
    },
  }
  const ctx = {
    llm: model,
    attachments: {
      async saveImage(input) {
        return {
          attachmentId: 'att-1',
          mediaType: input.mediaType,
          bytes: input.data.byteLength,
          width: 800,
          height: 600,
          name: input.name,
        }
      },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'fake-provider', model: 'fake-vision' }) },
    get() { return undefined },
  }
  const disposers = []
  let upgradeHandler = null
  const server = http.createServer((req, res) => { res.writeHead(404); res.end() })
  ctx.webServer = {
    register() { return () => {} },
    registerUpgrade(route) {
      upgradeHandler = (req, socket, head) => route.handler(req, socket, head)
      return () => { upgradeHandler = null }
    },
  }
  ctx.effect = (setup) => {
    const disposer = setup()
    if (typeof disposer === 'function') disposers.push(disposer)
  }
  server.on('upgrade', (req, socket, head) => {
    if (upgradeHandler) upgradeHandler(req, socket, head)
    else socket.destroy()
  })
  const quiet = { warn() {} }
  apply(ctx, {
    realtimeConfig: { backend: 'off', available: false },
    ...isolatedHostOptions(t),
    usageTracker: { snapshot: () => ({}) },
    engine: { helper, perception, waitForChangeMs: 10, logger: quiet, settings: { streamingConsent: true } },
    stt,
    voice: { logger: quiet },
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const client = new WebSocket(`ws://127.0.0.1:${port}/api/dsh-desktop-pilot/stream`)
  const events = []
  let observer
  client.addEventListener('message', (message) => {
    try { events.push(JSON.parse(String(message.data))) } catch { /* ignore */ }
  })
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebSocket open timeout')), 3000)
      client.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      client.addEventListener('error', () => { clearTimeout(timer); reject(new Error('WebSocket open failed')) }, { once: true })
    })
    await waitFor(() => events.some(event => event.type === 'session.created'), { message: 'session.created missing' })
    const created = events.find(event => event.type === 'session.created')
    assert.equal(created.data.voice.available, true)
    assert.equal(created.data.voice.supportsReview, true)
    assert.equal(created.data.voice.provider, 'mock-streaming-stt')

    client.send(JSON.stringify({
      type: 'voice.start',
      data: { mode: 'push-to-talk', sampleRate: 16000, channels: 1, language: 'zh', sessionSeq: 123 },
    }))
    for (let i = 0; i < 2; i++) {
      const pcm = Buffer.alloc(640, 0)
      client.send(encodeMediaFrame({ kind: 2, sessionSeq: 123, frameSeq: i, timestamp: i, payload: pcm }))
    }
    client.send(JSON.stringify({ type: 'voice.stop', data: { finalize: true } }))
    await waitFor(() => events.some(event => event.type === 'voice.state' && event.data.speech === true), { message: 'voice did not start' })
    await waitFor(() => events.some(event => event.type === 'transcript.final' && event.data.text === '打开设置'), { message: 'final transcript missing' })
    await waitFor(() => events.some(event => event.type === 'task.updated' && event.data.state?.phase === 'done' && event.data.state?.transcript === '打开设置'), { message: 'voice command did not run' })
    assert.equal(model.requests.length, 1)
    assert.equal(helperCalls.some(call => call.cmd === 'ping'), true)

    // Interrupt a real, in-flight Planner run before the STT result arrives.
    // The mocked model still produces a click. Only a draft should reach the HUD.
    client.send(JSON.stringify({ type: 'input.text', data: { text: '查看页面' } }))
    await waitFor(() => model.requests.length === 2)
    transcript = '改为：只看标题'
    client.send(JSON.stringify({ type: 'voice.start', data: { mode: 'push-to-talk', sessionSeq: 124 } }))
    await waitFor(() => events.some(e => e.type === 'voice.bargein' && e.data.sessionSeq === 124))
    releaseLateAction()
    await waitFor(() => events.some(e => e.type === 'task.updated' && e.data.state?.speechPaused))
    client.send(encodeMediaFrame({ kind: 2, sessionSeq: 124, frameSeq: 0, timestamp: 0, payload: Buffer.alloc(640) }))
    client.send(JSON.stringify({ type: 'voice.stop', data: { finalize: true, sessionSeq: 124 } }))
    await waitFor(() => events.some(e => e.type === 'voice.draft'), { message: 'speech pause lost the STT draft' })
    const draft = events.find(e => e.type === 'voice.draft').data
    assert.equal(draft.sessionSeq, 124)
    assert.equal(draft.revision, 'replace')
    assert.equal(draft.text, '只看标题')
    assert.equal(draft.runId, events.find(e => e.type === 'voice.bargein').data.runId)
    assert.equal(helperCalls.some(call => call.cmd === 'click'), false)
    assert.equal(model.requests.length, 2)

    transcript = '停止任务'
    client.send(JSON.stringify({ type: 'voice.start', data: { mode: 'continuous', sessionSeq: 125 } }))
    for (const [i, pcm] of [Buffer.alloc(3840, 32), Buffer.alloc(19200)].entries()) {
      client.send(encodeMediaFrame({ kind: 2, sessionSeq: 125, frameSeq: i, timestamp: i, payload: pcm }))
    }
    await waitFor(() => events.some(e => e.type === 'voice.stopped' && e.data.reason === 'voice'))
    assert.equal(events.filter(e => e.type === 'voice.state').at(-1).data.listening, false)
    assert.equal(model.requests.length, 2)

    // A second HUD may see the shared listening status, but never an unsent
    // transcript, even after the owner has released push-to-talk.
    const other = []
    observer = new WebSocket(client.url)
    observer.addEventListener('message', message => other.push(JSON.parse(String(message.data))))
    await waitFor(() => other.some(e => e.type === 'session.created'))
    const before = helperCalls.length
    for (const [sessionSeq, mode] of [[126, 'push-to-talk'], [127, 'continuous']]) {
      transcript = '只在本机核对草稿' + sessionSeq
      client.send(JSON.stringify({ type: 'voice.start', data: { mode, sessionSeq, reviewFirst: true } }))
      for (const [i, payload] of [Buffer.alloc(3840, 32), Buffer.alloc(19200)].entries()) {
        client.send(encodeMediaFrame({ kind: 2, sessionSeq, frameSeq: i, timestamp: i, payload }))
      }
      if (mode === 'push-to-talk') client.send(JSON.stringify({ type: 'voice.stop', data: { sessionSeq, finalize: true } }))
      await waitFor(() => events.some(e => e.type === 'voice.draft' && e.data.sessionSeq === sessionSeq))
      const draftIndex = events.findIndex(e => e.type === 'voice.draft' && e.data.sessionSeq === sessionSeq)
      const proposed = events[draftIndex].data
      const pending = events.slice(0, draftIndex).filter(e => e.type === 'voice.state').at(-1).data
      assert.equal(pending.sessionSeq, sessionSeq)
      assert.equal(pending.recognizing, true)
      await waitFor(() => events.slice(draftIndex + 1).some(e => e.type === 'voice.state' && e.data.recognizing === false))
      assert.deepEqual(proposed, { kind: 'draft', runId: null, revision: 'new', text: transcript, sessionSeq })
    }
    observer.send(JSON.stringify({ type: 'ping' }))
    await waitFor(() => other.some(e => e.type === 'pong'))
    assert.ok(other.some(e => e.type === 'voice.state' && e.data.sessionSeq === 127))
    assert.equal(other.some(e => ['voice.draft', 'transcript.partial', 'transcript.final'].includes(e.type)), false)
    assert.equal(model.requests.length, 2)
    assert.equal(helperCalls.slice(before).some(call => call.cmd === 'ping'), false)

    client.send(JSON.stringify({ type: 'voice.start', data: { mode: 'continuous' } }))
    client.send(JSON.stringify({ type: 'stop' }))
    await waitFor(() => events.some(event => event.type === 'ack' && event.data.type === 'stop'))
    assert.equal(events.some(event => event.type === 'voice.stopped'), true)
    assert.equal(events.filter(event => event.type === 'voice.state').at(-1).data.listening, false)
  } finally {
    releaseLateAction()
    try { observer?.close() } catch { /* ignore */ }
    try { client.close() } catch { /* ignore */ }
    await new Promise(resolve => server.close(resolve))
    for (const dispose of disposers.reverse()) await dispose()
  }
})
