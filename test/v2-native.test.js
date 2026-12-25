import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { apply } from '../index.js'
import { isolatedHostOptions } from './host-options.js'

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

async function startHost(t, { brainMode, realtimeConnected }) {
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
    generation: 1, width: 800, height: 600, cursor: { x: 1, y: 2 }, mime: 'image/jpeg', bytes: Uint8Array.from([1, 2, 3, 4]),
  }
  const helper = {
    async request(cmd) {
      if (cmd === 'ping') return { ok: true, screen: { x: 0, y: 0, width: 800, height: 600 }, cursor: { x: 1, y: 2 } }
      if (cmd === 'poll') return { ok: true, pressed: false }
      return { ok: true }
    },
    status() { return { running: true, ready: true } },
    async dispose() {},
  }
  const perception = {
    async start() {}, async stop() {}, async latest() { return frame }, async waitForChange() { return frame },
  }
  const sentTexts = []
  const realtime = {
    status() {
      return {
        available: true, connected: realtimeConnected, backend: 'fake', model: 'fake-live',
        outputAudioRate: 24000,
      }
    },
    async sendText(text) { sentTexts.push(text) },
    async start() {}, async stop() {},
  }
  const ctx = {
    llm: model,
    attachments: {
      async saveImage(input) {
        return { attachmentId: 'att-1', mediaType: input.mediaType, bytes: input.data.byteLength, width: 800, height: 600, name: input.name }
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
  apply(ctx, {
    ...isolatedHostOptions(t),
    engine: {
      helper, perception, waitForChangeMs: 10, logger: { warn() {} },
      settings: { brainMode, mode: 'background', streamingConsent: true, ttsEnabled: false },
    },
    stt: null,
    realtime,
    logger: { warn() {} },
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/api/dsh-desktop-pilot/stream`)
  const events = []
  client.addEventListener('message', (message) => {
    try { events.push(JSON.parse(String(message.data))) } catch { /* ignore */ }
  })
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket open timeout')), 3000)
    client.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
    client.addEventListener('error', () => { clearTimeout(timer); reject(new Error('WebSocket open failed')) }, { once: true })
  })
  await waitFor(() => events.some(event => event.type === 'session.created'), { message: 'session.created missing' })
  return {
    client, events, model, sentTexts,
    async close() {
      try { client.close() } catch { /* ignore */ }
      await new Promise(resolve => server.close(resolve))
      for (const dispose of disposers.reverse()) await dispose()
    },
  }
}

test('Native Live typed input goes straight to a connected Realtime model', async t => {
  const host = await startHost(t, { brainMode: 'native', realtimeConnected: true })
  try {
    host.client.send(JSON.stringify({ type: 'input.text', data: { text: '打开设置' } }))
    await waitFor(() => host.sentTexts.length === 1, { message: 'typed input did not reach Realtime' })
    assert.deepEqual(host.sentTexts, ['打开设置'])
    await waitFor(() => host.events.some(event => event.type === 'command.accepted' && event.data.engine === 'realtime'))
    assert.equal(host.model.requests.length, 0)
  } finally {
    await host.close()
  }
})

test('Planner brain mode keeps typed input on the DSH default model', async t => {
  const host = await startHost(t, { brainMode: 'planner', realtimeConnected: true })
  try {
    host.client.send(JSON.stringify({ type: 'input.text', data: { text: '打开设置' } }))
    await waitFor(() => host.events.some(event => event.type === 'task.updated' && event.data.state?.phase === 'done'), {
      message: 'planner command did not finish',
    })
    assert.equal(host.sentTexts.length, 0)
    assert.equal(host.model.requests.length, 1)
    assert.equal(host.events.some(event => event.type === 'command.accepted' && event.data.engine === 'planner'), true)
  } finally {
    await host.close()
  }
})
