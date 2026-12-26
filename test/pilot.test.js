import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { apply, createPilot } from '../index.js'
import { isolatedHostOptions } from './host-options.js'
import { MAX_STEPS } from '../lib/protocol.js'

const FRAME = { width: 800, height: 600, cursor: { x: 12, y: 34 } }

function createFakeHelper(directory, handler) {
  const calls = []
  let sequence = 0
  return {
    calls,
    disposed: false,
    async request(cmd, args = {}) {
      calls.push({ cmd, args })
      if (handler) {
        const custom = await handler(cmd, args, calls)
        if (custom !== undefined) return custom
      }
      if (cmd === 'ping' || cmd === 'poll') return cmd === 'poll' ? { ok: true, pressed: false } : { ok: true, screen: { x: 0, y: 0, width: 800, height: 600 }, cursor: FRAME.cursor }
      if (cmd === 'capture') {
        const path = join(directory, `frame-${++sequence}.jpg`)
        writeFileSync(path, Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
        return { ok: true, path, mime: 'image/jpeg', ...FRAME }
      }
      return { ok: true }
    },
    status() { return { running: true, ready: true, lastError: null } },
    async dispose() { this.disposed = true },
  }
}

/** Queue of model replies: a string is streamed as text; {hang:true} waits for abort. */
function createModel(queue, { onStream } = {}) {
  const requests = []
  return {
    requests,
    stream(options) {
      requests.push(options)
      const reply = queue.shift() ?? '{"action":"finish","summary":"done"}'
      return (async function* generate() {
        if (onStream) onStream(options, requests.length)
        if (reply && typeof reply === 'object' && reply.hang) {
          await new Promise((resolve, reject) => {
            if (options.signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return }
            const onAbort = () => reject(new DOMException('Aborted', 'AbortError'))
            options.signal?.addEventListener('abort', onAbort, { once: true })
            reply.release = resolve
          })
          return
        }
        if (reply && typeof reply === 'object' && reply.throw) throw reply.throw
        const text = typeof reply === 'string' ? reply : reply.text ?? ''
        for (let i = 0; i < text.length; i += 17) yield { type: 'text-delta', text: text.slice(i, i + 17) }
        yield { type: 'finish', reason: reply?.finish ?? { kind: 'stop' } }
      })()
    },
  }
}

function createContext(queue, overrides = {}) {
  const images = []
  const model = createModel(queue, overrides.modelOptions)
  const ctx = {
    llm: model,
    attachments: {
      async saveImage(input) {
        images.push(input)
        return { attachmentId: `att-${images.length}`, mediaType: input.mediaType, bytes: input.data.byteLength, width: 800, height: 600, name: input.name }
      },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'fake-provider', model: 'fake-vision' }) },
    speechToText: undefined,
    get() { return undefined },
    ...overrides.ctx,
  }
  return { ctx, images, model }
}

function waitFor(predicate, { timeout = 4000, message = 'condition not met' } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      try {
        if (predicate()) { clearInterval(timer); resolve() } else if (Date.now() - started > timeout) { clearInterval(timer); reject(new Error(message)) }
      } catch (error) { clearInterval(timer); reject(error) }
    }, 10)
  })
}

async function withPilot(queue, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-test-'))
  const helper = createFakeHelper(directory, options.helperHandler)
  const { ctx, images, model } = createContext(queue, options)
  const logger = { warnings: [], warn(...args) { this.warnings.push(args.join(' ')) } }
  let runId = 0
  const pilot = createPilot(ctx, { helper, logger, runIdFactory: () => `run-${++runId}` })
  return {
    directory, helper, ctx, images, model, logger, pilot,
    async cleanup() {
      await pilot.dispose()
      rmSync(directory, { recursive: true, force: true })
    },
  }
}

test('a command runs screenshot -> click -> screenshot -> type -> finish using the default vision model', async () => {
  const env = await withPilot([
    '{"action":"click","x":120.4,"y":230.6,"say":"打开设置"}',
    '{"action":"type","text":"super-secret-密码"}',
    '{"thought":"完成"} {"action":"finish","summary":"已打开设置"}',
  ])
  try {
    assert.deepEqual(env.pilot.startCommand('  打开设置  '), { runId: 'run-1' })
    const run = env.pilot.activeRun
    await run.promise
    const status = env.pilot.status()
    assert.equal(status.state.phase, 'done')
    assert.equal(status.state.transcript, '打开设置')
    assert.equal(status.state.summary, '已打开设置')
    assert.equal(status.state.step, 3)
    assert.equal(status.state.actions.length, 2)
    assert.equal(status.state.actions[0].label, '点击 (120, 231)')
    assert.equal(status.state.actions[1].label, '输入 15 个字符')
    assert.ok(!JSON.stringify(status.state.actions).includes('super-secret'))
    assert.deepEqual(status.selection, { provider: 'fake-provider', model: 'fake-vision' })
    assert.equal(status.speechAvailable, false)
    assert.equal(env.helper.disposed, false)

    const commands = env.helper.calls.map(call => call.cmd).filter(cmd => cmd !== 'poll')
    assert.deepEqual(commands, ['ping', 'capture', 'click', 'capture', 'type', 'capture'])
    assert.deepEqual(env.helper.calls.find(call => call.cmd === 'click').args, { x: 120, y: 231, button: 'left', count: 1 })
    assert.deepEqual(env.helper.calls.find(call => call.cmd === 'type').args, { text: 'super-secret-密码' })
    assert.equal(env.images.length, 3)
    assert.equal(env.images[0].mediaType, 'image/jpeg')
    assert.equal(env.images[0].name, 'desktop-pilot-frame.jpg')
    assert.ok(env.images[0].data instanceof Uint8Array)
    assert.equal(env.images[0].data.byteLength, 4)
    assert.equal(existsSync(join(env.directory, 'frame-1.jpg')), false, 'captured temp frame is removed')
    assert.equal(env.model.requests.length, 3)
    const first = env.model.requests[0]
    assert.equal(first.provider, 'fake-provider')
    assert.equal(first.model, 'fake-vision')
    assert.equal(first.maxTokens, 4096)
    assert.equal(first.messages.length, 1)
    assert.equal(first.messages[0].role, 'user')
    assert.equal(first.messages[0].content[0].type, 'text')
    assert.match(first.messages[0].content[0].text, /用户目标：打开设置/)
    assert.deepEqual(first.messages[0].content[1], { type: 'image', attachment: { attachmentId: 'att-1', mediaType: 'image/jpeg', bytes: 4, width: 800, height: 600, name: 'desktop-pilot-frame.jpg' } })
    assert.match(env.model.requests[1].messages[0].content[0].text, /点击 \(120, 231\)/)
    assert.ok(first.signal instanceof AbortSignal)
    assert.equal(env.pilot.activeRun, null)
    assert.equal(env.pilot.status().state.finishedAt !== null, true)
  } finally { await env.cleanup() }
})

test('startCommand returns typed HTTP errors for invalid input and refuses a concurrent command', async () => {
  let releasePing
  const pingGate = new Promise(resolve => { releasePing = resolve })
  const env = await withPilot([], {
    helperHandler: async (cmd) => {
      if (cmd === 'ping') { await pingGate; return { ok: true, screen: { x: 0, y: 0, width: 800, height: 600 }, cursor: FRAME.cursor } }
    },
  })
  try {
    for (const value of ['', '   ', 42, null, 'x'.repeat(2001)]) {
      assert.throws(() => env.pilot.startCommand(value), error => error.statusCode === 400)
    }
    assert.deepEqual(env.pilot.startCommand('第一件事'), { runId: 'run-1' })
    assert.throws(() => env.pilot.startCommand('第二件事'), error => error.statusCode === 409)
    env.pilot.stop()
    assert.match(env.pilot.snapshot().message, /正在停止/)
    releasePing()
    await env.pilot.activeRun.promise
    const state = env.pilot.snapshot()
    assert.equal(state.phase, 'done')
    assert.match(state.message, /已停止当前任务/)
    assert.equal(state.transcript, '第一件事')
    assert.equal(state.actions.length, 0)
    assert.equal(env.pilot.activeRun, null)
  } finally { await env.cleanup() }
})

test('the global F9 watchdog aborts a pending model request and reports emergency stop', async () => {
  const env = await withPilot([{ hang: true }], {
    helperHandler: async (cmd) => {
      if (cmd === 'poll') return { ok: true, pressed: true }
    },
  })
  try {
    env.pilot.startCommand('打开设置')
    const run = env.pilot.activeRun
    await waitFor(() => env.model.requests.length === 1, { message: 'model was not called' })
    await run.promise
    const state = env.pilot.snapshot()
    assert.equal(state.phase, 'done')
    assert.match(state.message, /已急停（F9）/)
    assert.equal(run.controller.signal.aborted, true)
    assert.equal(env.model.requests[0].signal.aborted, true)
    assert.equal(env.helper.disposed, false)
  } finally { await env.cleanup() }
})

test('the stop button aborts a pending stream without calling it an emergency', async () => {
  const env = await withPilot([{ hang: true }])
  try {
    env.pilot.startCommand('打开设置')
    const run = env.pilot.activeRun
    await waitFor(() => env.model.requests.length === 1, { message: 'model was not called' })
    env.pilot.stop()
    await run.promise
    const state = env.pilot.snapshot()
    assert.equal(state.phase, 'done')
    assert.match(state.message, /已停止当前任务/)
    assert.equal(run.controller.signal.aborted, true)
  } finally { await env.cleanup() }
})

test('a STOP_PRESSED reply while typing is treated as an F9 emergency stop', async () => {
  const env = await withPilot(['{"action":"type","text":"a long piece of text"}', '{"action":"finish","summary":"should not run"}'], {
    helperHandler: async (cmd) => {
      if (cmd === 'type') return { ok: false, error: 'STOP_PRESSED' }
    },
  })
  try {
    env.pilot.startCommand('输入文字')
    const run = env.pilot.activeRun
    await run.promise
    const state = env.pilot.snapshot()
    assert.equal(state.phase, 'done')
    assert.match(state.message, /已急停（F9）/)
    assert.equal(state.actions.length, 0)
    assert.equal(env.model.requests.length, 1)
    assert.equal(env.model.requests[0].signal.aborted, true)
  } finally { await env.cleanup() }
})

test('invalid model output and helper failures end in an actionable error state', async () => {
  const env = await withPilot(['I cannot do that'])
  try {
    env.pilot.startCommand('打开设置')
    await env.pilot.activeRun.promise
    let state = env.pilot.snapshot()
    assert.equal(state.phase, 'error')
    assert.match(state.message, /模型没有返回带 action 的 JSON 动作/)
    assert.match(state.error, /模型返回的动作无效/)
    assert.equal(state.actions.length, 0)
    assert.equal(env.logger.warnings.length, 1)
  } finally { await env.cleanup() }

  const env2 = await withPilot(['{"action":"click","x":5,"y":6}'], {
    helperHandler: async (cmd) => {
      if (cmd === 'click') return { ok: false, error: '鼠标被占用' }
    },
  })
  try {
    env2.pilot.startCommand('点一下')
    await env2.pilot.activeRun.promise
    const state = env2.pilot.snapshot()
    assert.equal(state.phase, 'error')
    assert.match(state.message, /操作失败：鼠标被占用/)
    assert.equal(state.actions.length, 0)
  } finally { await env2.cleanup() }
})

test('model failure finish chunks expose a useful reason', async () => {
  const env = await withPilot([{ text: '', finish: { kind: 'error', failure: { message: 'quota exceeded', code: 'QUOTA' } } }])
  try {
    env.pilot.startCommand('打开设置')
    await env.pilot.activeRun.promise
    const state = env.pilot.snapshot()
    assert.equal(state.phase, 'error')
    assert.match(state.message, /模型请求失败：quota exceeded · QUOTA/)
  } finally { await env.cleanup() }
})

test('ask_user ends the run with the question and does not execute another action', async () => {
  const env = await withPilot(['{"action":"ask_user","question":"要现在发送吗？"}'])
  try {
    env.pilot.startCommand('发消息')
    await env.pilot.activeRun.promise
    const state = env.pilot.snapshot()
    assert.equal(state.phase, 'done')
    assert.equal(state.message, '需要你确认：要现在发送吗？')
    assert.equal(state.actions.length, 0)
    assert.deepEqual(env.helper.calls.map(call => call.cmd).filter(cmd => cmd !== 'poll'), ['ping', 'capture'])
  } finally { await env.cleanup() }
})

test('the per-command step limit stops a loop instead of running forever', async () => {
  const replies = Array.from({ length: MAX_STEPS }, () => '{"action":"move","x":1,"y":2}')
  const env = await withPilot(replies)
  try {
    env.pilot.startCommand('一直移动')
    await env.pilot.activeRun.promise
    const state = env.pilot.snapshot()
    assert.equal(state.phase, 'done')
    assert.match(state.message, new RegExp(`${MAX_STEPS} 步上限`))
    assert.equal(state.actions.length, MAX_STEPS)
    assert.equal(env.model.requests.length, MAX_STEPS)
  } finally { await env.cleanup() }
})

test('transcribe resolves the configured speech provider and trims the transcript', async () => {
  const calls = []
  const env = await withPilot([], {
    ctx: {
      speechToText: {
        resolve(request) { calls.push(['resolve', request]); return { provider: { id: 'fake-stt' }, ...request } },
        async transcribe(spec, signal) {
          calls.push(['transcribe', spec, signal])
          return { text: '  打开设置  ', audioSeconds: 1.5, inferenceSeconds: 0.4 }
        },
      },
    },
  })
  try {
    const audio = Buffer.alloc(64, 7).toString('base64')
    const result = await env.pilot.transcribe(audio, 'zh')
    assert.equal(result.text, '打开设置')
    assert.equal(result.inferenceSeconds, 0.4)
    assert.equal(calls[0][1].language, 'zh')
    assert.ok(calls[0][1].audio instanceof Uint8Array)
    assert.equal(calls[0][1].audio.byteLength, 64)
    assert.ok(calls[1][2] instanceof AbortSignal)
    await env.pilot.transcribe(audio, 'en')
    assert.equal(calls[2][1].language, 'en')
    await assert.rejects(() => env.pilot.transcribe('', 'zh'), error => error.statusCode === 400)
    await assert.rejects(() => env.pilot.transcribe('AAAA', 'zh'), error => error.statusCode === 400)
    const empty = { resolve() { return {} }, async transcribe() { return { text: '   ' } } }
    env.ctx.speechToText = empty
    await assert.rejects(() => env.pilot.transcribe(audio, 'zh'), error => error.statusCode === 422)
  } finally { await env.cleanup() }
})

test('typed commands still work when speech is unavailable and transcribe explains the workaround', async () => {
  const env = await withPilot(['{"action":"finish","summary":"ok"}'])
  try {
    await assert.rejects(() => env.pilot.transcribe(Buffer.alloc(64).toString('base64'), 'zh'), error => error.statusCode === 503 && /直接打字/.test(error.message))
    assert.equal(env.pilot.status().speechAvailable, false)
    env.pilot.startCommand('直接打字')
    await env.pilot.activeRun.promise
    assert.equal(env.pilot.snapshot().phase, 'done')
  } finally { await env.cleanup() }
})

test('dispose aborts an active run and disposes the helper', async () => {
  const env = await withPilot([{ hang: true }])
  try {
    env.pilot.startCommand('打开设置')
    const run = env.pilot.activeRun
    await waitFor(() => env.model.requests.length === 1)
    await env.pilot.dispose()
    await run.promise
    assert.equal(run.controller.signal.aborted, true)
    assert.equal(env.helper.disposed, true)
    assert.throws(() => env.pilot.startCommand('再来一次'), error => error.statusCode === 503)
    await assert.rejects(() => env.pilot.transcribe(Buffer.alloc(64).toString('base64'), 'zh'), error => error.statusCode === 503)
  } finally { rmSync(env.directory, { recursive: true, force: true }) }
})

test('apply registers authenticated exact routes, the event stream and method checks', async t => {
  const routes = new Map()
  const upgrades = new Map()
  const disposers = []
  const { ctx } = createContext([])
  ctx.webServer = {
    register(route) { routes.set(route.path, route); return () => { routes.delete(route.path) } },
    registerUpgrade(route) { upgrades.set(route.path, route); return () => { upgrades.delete(route.path) } },
  }
  ctx.effect = function effect(setup) { const disposer = setup(); if (typeof disposer === 'function') disposers.push(disposer) }
  apply(ctx, { ...isolatedHostOptions(t), realtimeConfig: { backend: 'off', available: false } })
  try {
    assert.deepEqual([...routes.keys()].sort(), [
      '/api/dsh-desktop-pilot/api-key', '/api/dsh-desktop-pilot/command',
      '/api/dsh-desktop-pilot/displays', '/api/dsh-desktop-pilot/models', '/api/dsh-desktop-pilot/pause',
      '/api/dsh-desktop-pilot/probe', '/api/dsh-desktop-pilot/resume',
      '/api/dsh-desktop-pilot/settings', '/api/dsh-desktop-pilot/status',
      '/api/dsh-desktop-pilot/stop', '/api/dsh-desktop-pilot/transcribe',
      '/api/dsh-desktop-pilot/usage',
    ])
    assert.deepEqual([...upgrades.keys()], ['/api/dsh-desktop-pilot/stream'])
    assert.equal(upgrades.get('/api/dsh-desktop-pilot/stream').auth, 'required')
    assert.equal(typeof upgrades.get('/api/dsh-desktop-pilot/stream').handler, 'function')
    for (const route of routes.values()) {
      assert.equal(route.kind, 'exact')
      assert.equal(route.auth, 'required')
      assert.equal(typeof route.handler, 'function')
    }
    const response = () => ({ status: 0, headers: {}, headersSent: false, body: '', setHeader(key, value) { this.headers[key.toLowerCase()] = value }, writeHead(status, headers) { this.status = status; this.headersSent = true; for (const [key, value] of Object.entries(headers)) this.headers[key.toLowerCase()] = value }, end(body = '') { this.body += body } })
    const statusRoute = routes.get('/api/dsh-desktop-pilot/status')
    let res = response()
    await statusRoute.handler({ method: 'GET' }, res)
    assert.equal(res.status, 200)
    assert.match(res.headers['content-type'], /application\/json/)
    assert.equal(res.headers['cache-control'], 'no-store')
    const payload = JSON.parse(res.body)
    assert.equal(payload.ok, true)
    assert.equal(payload.version, '2.4.11')
    assert.equal(payload.state.phase, 'idle')
    assert.equal(payload.emergencyKey, 'F9')
    assert.equal(payload.selection.model, 'fake-vision')
    assert.equal(payload.voice.available, false)
    assert.equal(payload.voice.provider, null)
    assert.equal(payload.voice.listening, false)
    assert.equal(payload.realtime.available, false)
    assert.equal(payload.realtime.backend, 'off')

    res = response()
    await statusRoute.handler({ method: 'POST' }, res)
    assert.equal(res.status, 405)
    assert.equal(res.headers.allow, 'GET')
    assert.equal(JSON.parse(res.body).ok, false)

    res = response()
    await routes.get('/api/dsh-desktop-pilot/command').handler({ method: 'POST', async *[Symbol.asyncIterator]() { yield Buffer.from('{"text":"   "}') } }, res)
    assert.equal(res.status, 400)
    assert.match(JSON.parse(res.body).error, /指令/)
    res = response()
    await routes.get('/api/dsh-desktop-pilot/command').handler({ method: 'POST', async *[Symbol.asyncIterator]() { yield Buffer.from('not json') } }, res)
    assert.equal(res.status, 400)
    assert.match(JSON.parse(res.body).error, /有效的 JSON/)
    res = response()
    await routes.get('/api/dsh-desktop-pilot/transcribe').handler({ method: 'POST', async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ audioBase64: Buffer.alloc(64).toString('base64') })) } }, res)
    assert.equal(res.status, 503)
    assert.match(JSON.parse(res.body).error, /直接打字/)
    res = response()
    await routes.get('/api/dsh-desktop-pilot/stop').handler({ method: 'POST', async *[Symbol.asyncIterator]() {} }, res)
    assert.equal(res.status, 200)
    assert.deepEqual(JSON.parse(res.body), { ok: true })
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
    assert.equal(routes.size, 0)
    assert.equal(upgrades.size, 0)
  }
})
