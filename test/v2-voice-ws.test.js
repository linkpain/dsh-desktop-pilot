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
  const model = {
    requests: [],
    stream(options) {
      this.requests.push(options)
      return (async function* generate() {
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
        async finish() { return '打开设置' },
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

    client.send(JSON.stringify({ type: 'voice.start', data: { mode: 'continuous' } }))
    client.send(JSON.stringify({ type: 'stop' }))
    await waitFor(() => events.some(event => event.type === 'ack' && event.data.type === 'stop'))
    assert.equal(events.some(event => event.type === 'voice.stopped'), true)
    assert.equal(events.filter(event => event.type === 'voice.state').at(-1).data.listening, false)
  } finally {
    try { client.close() } catch { /* ignore */ }
    await new Promise(resolve => server.close(resolve))
    for (const dispose of disposers.reverse()) await dispose()
  }
})
