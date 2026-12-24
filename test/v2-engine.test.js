import test from 'node:test'
import assert from 'node:assert/strict'
import { createV2Engine } from '../lib/v2/engine.js'

const FRAME = { width: 800, height: 600, cursor: { x: 1, y: 2 } }

function makeFrame(generation, bytes = [1, 2, 3, 4]) {
  return {
    generation,
    width: FRAME.width,
    height: FRAME.height,
    cursor: FRAME.cursor,
    mime: 'image/jpeg',
    bytes: Uint8Array.from(bytes),
  }
}

function createFakePerception(frames) {
  const calls = []
  let index = 0
  let current = null
  return {
    calls,
    async start() { calls.push({ cmd: 'start' }); current = frames[0] },
    async stop() { calls.push({ cmd: 'stop' }); current = null },
    async latest({ force } = {}) {
      calls.push({ cmd: 'latest', force })
      if (!current) current = frames[Math.min(index, frames.length - 1)]
      return current
    },
    async waitForChange(since, timeoutMs) {
      calls.push({ cmd: 'wait', since, timeoutMs })
      index = Math.min(index + 1, frames.length - 1)
      current = frames[index]
      return current
    },
  }
}

function createFakeHelper(handler) {
  const calls = []
  return {
    calls,
    disposed: false,
    async request(cmd, args = {}) {
      calls.push({ cmd, args })
      if (handler) {
        const custom = await handler(cmd, args, calls)
        if (custom !== undefined) return custom
      }
      if (cmd === 'ping') return { ok: true, screen: { x: 0, y: 0, width: 800, height: 600 }, cursor: FRAME.cursor }
      if (cmd === 'poll') return { ok: true, pressed: false }
      return { ok: true }
    },
    status() { return { running: true, ready: true, lastError: null } },
    async dispose() { this.disposed = true },
  }
}

function splitChunks(text, size = 11) {
  const chunks = []
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size))
  return chunks
}

function createModel(scripts) {
  const requests = []
  return {
    requests,
    stream(options) {
      requests.push(options)
      const script = scripts.shift()
      return (async function* generate() {
        if (!script) {
          yield { type: 'text-delta', text: '{"action":"finish","summary":"done"}' }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        if (typeof script === 'function') {
          for await (const chunk of script(options)) yield chunk
          return
        }
        if (script && typeof script === 'object' && script.hang) {
          await new Promise((resolve, reject) => {
            if (options.signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return }
            options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
          })
          return
        }
        for (const part of splitChunks(typeof script === 'string' ? script : script.text ?? '')) {
          yield { type: 'text-delta', text: part }
        }
        yield { type: 'finish', reason: script?.finish ?? { kind: 'stop' } }
      })()
    },
  }
}

function createContext(model, overrides = {}) {
  const images = []
  const ctx = {
    llm: model,
    attachments: {
      async saveImage(input) {
        images.push(input)
        return {
          attachmentId: `att-${images.length}`,
          mediaType: input.mediaType,
          bytes: input.data.byteLength,
          width: FRAME.width,
          height: FRAME.height,
          name: input.name,
        }
      },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'fake-provider', model: 'fake-vision' }) },
    speechToText: undefined,
    get() { return undefined },
    ...overrides.ctx,
  }
  return { ctx, images }
}

function waitFor(predicate, { timeout = 4000, message = 'condition not met' } = {}) {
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

function deferred() {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

function makeEnv({ scripts = [], frames = [makeFrame(1)], helperHandler, model, options = {}, overrides = {} } = {}) {
  const modelObject = model ?? createModel(scripts)
  const { ctx, images } = createContext(modelObject, overrides)
  const helper = createFakeHelper(helperHandler)
  const perception = createFakePerception(frames)
  const events = []
  const logger = { warnings: [], warn(...args) { this.warnings.push(args.join(' ')) } }
  let runSequence = 0
  const engine = createV2Engine(ctx, {
    helper,
    perception,
    logger,
    runIdFactory: () => `run-${++runSequence}`,
    waitForChangeMs: 20,
    settings: { streamingConsent: true },
    ...options,
  })
  engine.subscribe(event => events.push(event))
  return { engine, helper, perception, model: modelObject, ctx, images, events, logger }
}

test('v2 executes a streamed action before the model finishes writing', async () => {
  const gate = deferred()
  const env = makeEnv({
    scripts: [async function* () {
      yield { type: 'text-delta', text: '{"action":"click","x":10,"y":20}\n' }
      await gate.promise
      yield { type: 'text-delta', text: '{"action":"finish","summary":"已点击"}\n' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }],
  })
  try {
    assert.deepEqual(env.engine.startCommand('点击按钮'), { runId: 'run-1' })
    const run = env.engine.activeRun
    await waitFor(() => env.helper.calls.some(call => call.cmd === 'click'), { message: 'streamed click did not execute' })
    const mid = env.engine.snapshot()
    assert.equal(mid.phase, 'acting')
    assert.equal(mid.actions.length, 1)
    assert.equal(mid.step, 1)
    assert.equal(env.model.requests.length, 1)
    assert.equal(run.finished, false, 'the model stream is still open')
    gate.resolve()
    await run.promise
    const end = env.engine.snapshot()
    assert.equal(end.phase, 'done')
    assert.equal(end.summary, '已点击')
    assert.equal(end.actions.length, 1)
    assert.deepEqual(env.helper.calls.find(call => call.cmd === 'click').args, { x: 10, y: 20, button: 'left', count: 1, mode: 'background' })
    const types = env.events.map(event => event.type)
    assert.ok(types.includes('plan.delta'))
    assert.ok(types.includes('act'))
    assert.ok(types.includes('answer'))
    assert.ok(types.includes('task.updated'))
    for (const event of env.events) {
      assert.equal(typeof event.id, 'string')
      assert.equal(typeof event.session, 'string')
      assert.equal(typeof event.ts, 'number')
      assert.equal(typeof event.epoch, 'number')
    }
  } finally { await env.engine.dispose() }
})

test('v2 guide mode annotates without injecting input', async () => {
  const env = makeEnv({
    scripts: ['{"action":"click","x":10,"y":20}\n{"action":"finish","summary":"已标注"}\n'],
    options: { mode: 'guide' },
  })
  try {
    assert.equal(env.engine.mode, 'guide')
    env.engine.startCommand('标出按钮')
    await env.engine.activeRun.promise
    assert.equal(env.helper.calls.some(call => call.cmd === 'click'), false)
    const overlay = env.events.find(event => event.type === 'overlay' && event.data.kind === 'guide')
    assert.ok(overlay, 'guide overlay event missing')
    assert.equal(overlay.data.mode, 'guide')
    assert.equal(overlay.data.x, 10)
    assert.equal(overlay.data.y, 20)
    assert.equal(env.helper.calls.some(call => call.cmd === 'overlay.show' && call.args.kind === 'guide'), true)
  } finally { await env.engine.dispose() }
})

test('v2 dry-run mode does not inject input or draw action overlays', async () => {
  const env = makeEnv({
    scripts: ['{"action":"click","x":10,"y":20}\n{"action":"finish","summary":"已计划"}\n'],
    options: { mode: 'dry-run' },
  })
  try {
    assert.equal(env.engine.mode, 'dry-run')
    env.engine.startCommand('只规划')
    await env.engine.activeRun.promise
    assert.equal(env.helper.calls.some(call => call.cmd === 'click'), false)
    assert.equal(env.events.some(event => event.type === 'overlay' && event.data.kind === 'action'), false)
    assert.equal(env.helper.calls.some(call => call.cmd === 'overlay.show' && call.args.kind === 'action'), false)
  } finally { await env.engine.dispose() }
})

test('v2 physical keyboard or mouse input aborts an active run', async () => {
  const env = makeEnv({
    scripts: ['{"action":"wait","ms":500}\n'],
    helperHandler(cmd) {
      if (cmd === 'poll') return { ok: true, pressed: false, userInput: true }
      return undefined
    },
  })
  try {
    env.engine.startCommand('等一会儿')
    const run = env.engine.activeRun
    await run.promise
    assert.equal(run.stopReason, 'user-input')
    assert.match(env.engine.snapshot().message, /检测到物理键鼠输入/)
    assert.equal(env.engine.snapshot().phase, 'done')
  } finally { await env.engine.dispose() }
})

test('StreamGuard drops a duplicate action in the same turn', async () => {
  const env = makeEnv({
    scripts: ['{"action":"click","x":10,"y":20}\n{"action":"click","x":10,"y":20}\n{"action":"finish","summary":"完成"}\n'],
  })
  try {
    env.engine.startCommand('点一次')
    await env.engine.activeRun.promise
    const state = env.engine.snapshot()
    assert.equal(state.phase, 'done')
    assert.equal(state.actions.length, 1)
    assert.equal(state.dropped, 1)
    assert.equal(env.helper.calls.filter(call => call.cmd === 'click').length, 1)
    assert.equal(env.model.requests.length, 1)
  } finally { await env.engine.dispose() }
})

test('50 streamed actions execute exactly once each (M1 acceptance)', async () => {
  const lines = Array.from({ length: 50 }, (_, index) =>
    `{"action":"move","x":${index + 1},"y":2}`).join('\n')
  const env = makeEnv({ scripts: [`${lines}\n{"action":"finish","summary":"done"}\n`] })
  try {
    env.engine.startCommand('连续移动 50 次')
    await env.engine.activeRun.promise
    const state = env.engine.snapshot()
    const moves = env.helper.calls.filter(call => call.cmd === 'move')
    assert.equal(moves.length, 50)
    assert.equal(new Set(moves.map(call => call.args.x)).size, 50, 'no action was executed twice')
    assert.deepEqual(moves.map(call => call.args.x), Array.from({ length: 50 }, (_, index) => index + 1))
    assert.equal(state.actions.length, 50)
    assert.equal(state.step, 50)
    assert.equal(state.dropped, 0)
  } finally { await env.engine.dispose() }
})

test('v2 re-plans with a fresh frame after the first turn completes', async () => {
  const env = makeEnv({
    frames: [makeFrame(1, [1, 2, 3, 4]), makeFrame(2, [5, 6, 7, 8])],
    scripts: ['{"action":"click","x":10,"y":20}\n', '{"action":"finish","summary":"两轮完成"}\n'],
  })
  try {
    env.engine.startCommand('点开设置')
    await env.engine.activeRun.promise
    const state = env.engine.snapshot()
    assert.equal(state.phase, 'done')
    assert.equal(state.turn, 2)
    assert.equal(state.actions.length, 1)
    assert.equal(env.model.requests.length, 2)
    assert.equal(env.images.length, 2)
    assert.deepEqual([...env.images[0].data], [1, 2, 3, 4])
    assert.deepEqual([...env.images[1].data], [5, 6, 7, 8])
    assert.match(env.model.requests[0].messages[0].content[0].text, /第 1\/30 轮/)
    assert.match(env.model.requests[1].messages[0].content[0].text, /第 2\/30 轮/)
    assert.match(env.model.requests[1].messages[0].content[0].text, /已执行 1\/50 个动作/)
    assert.equal(env.perception.calls.some(call => call.cmd === 'wait'), true)
    assert.equal(state.summary, '两轮完成')
  } finally { await env.engine.dispose() }
})

test('F9 watchdog aborts a pending model request', async () => {
  const env = makeEnv({
    scripts: [{ hang: true }],
    helperHandler: async (cmd) => { if (cmd === 'poll') return { ok: true, pressed: true } },
  })
  try {
    env.engine.startCommand('打开设置')
    const run = env.engine.activeRun
    await waitFor(() => env.model.requests.length === 1, { message: 'model was not called' })
    await run.promise
    const state = env.engine.snapshot()
    assert.equal(state.phase, 'done')
    assert.match(state.message, /已急停（F9）/)
    assert.equal(run.controller.signal.aborted, true)
    assert.equal(env.model.requests[0].signal.aborted, true)
    assert.equal(env.helper.disposed, false)
  } finally { await env.engine.dispose() }
})

test('stopping during a stream prevents later streamed actions from executing', async () => {
  const gate = deferred()
  const env = makeEnv({
    scripts: [async function* () {
      yield { type: 'text-delta', text: '{"action":"click","x":10,"y":20}\n' }
      await gate.promise
      yield { type: 'text-delta', text: '{"action":"click","x":30,"y":40}\n' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }],
  })
  try {
    env.engine.startCommand('点两次')
    const run = env.engine.activeRun
    await waitFor(() => env.helper.calls.some(call => call.cmd === 'click'))
    env.engine.stop()
    gate.resolve()
    await run.promise
    const state = env.engine.snapshot()
    assert.equal(state.phase, 'done')
    assert.match(state.message, /已停止当前任务/)
    assert.equal(state.actions.length, 1)
    assert.equal(env.helper.calls.filter(call => call.cmd === 'click').length, 1)
    assert.equal(run.controller.signal.aborted, true)
  } finally { await env.engine.dispose() }
})

test('a STOP_PRESSED reply while typing is reported as an F9 emergency', async () => {
  const env = makeEnv({
    scripts: ['{"action":"type","text":"hello world"}\n', '{"action":"finish","summary":"should not run"}\n'],
    helperHandler: async (cmd) => { if (cmd === 'type') return { ok: false, error: 'STOP_PRESSED' } },
  })
  try {
    env.engine.startCommand('输入文字')
    const run = env.engine.activeRun
    await run.promise
    const state = env.engine.snapshot()
    assert.equal(state.phase, 'done')
    assert.match(state.message, /已急停（F9）/)
    assert.equal(state.actions.length, 0)
    assert.equal(env.model.requests.length, 1)
    assert.equal(env.model.requests[0].signal.aborted, true)
  } finally { await env.engine.dispose() }
})

test('invalid action, no action and model failure all end in actionable errors', async () => {
  const env = makeEnv({ scripts: ['{"action":"click","x":9999,"y":20}\n'] })
  try {
    env.engine.startCommand('点一下')
    await env.engine.activeRun.promise
    let state = env.engine.snapshot()
    assert.equal(state.phase, 'error')
    assert.match(state.message, /模型返回的动作无效/)
    assert.equal(env.engine.activeRun, null)
  } finally { await env.engine.dispose() }

  const env2 = makeEnv({ scripts: ['I cannot do that'] })
  try {
    env2.engine.startCommand('打开设置')
    await env2.engine.activeRun.promise
    const state = env2.engine.snapshot()
    assert.equal(state.phase, 'error')
    assert.match(state.message, /模型没有返回带 action 的 JSON 动作/)
    assert.equal(env2.logger.warnings.length, 1)
  } finally { await env2.engine.dispose() }

  const env3 = makeEnv({
    scripts: [async function* () {
      yield { type: 'text-delta', text: '{"action":"click","x":10,"y":20}\n' }
      yield { type: 'finish', reason: { kind: 'error', failure: { message: 'quota exceeded', code: 'QUOTA' } } }
    }],
    helperHandler: async (cmd) => { if (cmd === 'click') return { ok: false, error: '鼠标被占用' } },
  })
  try {
    env3.engine.startCommand('点一下')
    await env3.engine.activeRun.promise
    const state = env3.engine.snapshot()
    assert.equal(state.phase, 'error')
    assert.match(state.message, /操作失败：鼠标被占用/)
  } finally { await env3.engine.dispose() }
})

test('ask_user ends the run and emits confirm.request without executing anything', async () => {
  const env = makeEnv({ scripts: ['{"action":"ask_user","question":"要现在发送吗？"}\n'] })
  try {
    env.engine.startCommand('发消息')
    await env.engine.activeRun.promise
    const state = env.engine.snapshot()
    assert.equal(state.phase, 'done')
    assert.equal(state.message, '需要你确认：要现在发送吗？')
    assert.equal(state.actions.length, 0)
    assert.equal(env.helper.calls.some(call => ['click', 'type', 'key'].includes(call.cmd)), false)
    const confirm = env.events.find(event => event.type === 'confirm.request')
    assert.equal(confirm.data.question, '要现在发送吗？')
  } finally { await env.engine.dispose() }
})

test('the action limit stops a single response instead of running forever', async () => {
  const env = makeEnv({
    scripts: ['{"action":"move","x":1,"y":2}\n{"action":"move","x":3,"y":4}\n{"action":"move","x":5,"y":6}\n{"action":"finish","summary":"done"}\n'],
    options: { maxActions: 2 },
  })
  try {
    env.engine.startCommand('一直移动')
    await env.engine.activeRun.promise
    const state = env.engine.snapshot()
    assert.equal(state.phase, 'done')
    assert.match(state.message, /2 个动作上限/)
    assert.equal(state.actions.length, 2)
    assert.equal(env.helper.calls.filter(call => call.cmd === 'move').length, 2)
    assert.equal(env.model.requests.length, 1)
  } finally { await env.engine.dispose() }
})

test('usage chunks accumulate per-run token totals', async () => {
  const env = makeEnv({
    scripts: [async function* () {
      yield { type: 'text-delta', text: '{"action":"finish","summary":"ok"}\n' }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }],
  })
  try {
    env.engine.startCommand('统计')
    await env.engine.activeRun.promise
    const state = env.engine.snapshot()
    assert.deepEqual(state.usage, { requests: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15 })
    const usage = env.events.find(event => event.type === 'usage')
    assert.equal(usage.data.usage.totalTokens, 15)
    assert.equal(usage.data.provider, 'fake-provider')
    assert.equal(usage.data.model, 'fake-vision')
  } finally { await env.engine.dispose() }
})

test('first streaming use waits for consent and remembers approval', async () => {
  const env = makeEnv({ options: { settings: { streamingConsent: false } } })
  try {
    env.engine.startCommand('看看当前屏幕')
    const run = env.engine.activeRun
    await waitFor(() => env.events.some(event => event.type === 'confirm.request' && event.data.kind === 'consent'))
    assert.equal(env.perception.calls.length, 0, 'capture must not start before consent')
    assert.equal(env.model.requests.length, 0)
    const request = env.events.find(event => event.type === 'confirm.request' && event.data.kind === 'consent').data
    assert.equal(env.engine.confirmAnswer(request.id, true), true)
    await run.promise
    assert.equal(env.engine.snapshot().phase, 'done')
    assert.equal(env.engine.getSettings().streamingConsent, true)
    assert.equal(env.perception.calls[0].cmd, 'start')
  } finally { await env.engine.dispose() }
})

test('a denied confirmation stops before the action executes', async () => {
  const env = makeEnv({
    helperHandler(cmd) {
      if (cmd === 'uia.info') return { ok: true, window: { title: 'Bitwarden Vault', process: 'Bitwarden.exe' } }
      return undefined
    },
    scripts: [async function* () {
      yield { type: 'text-delta', text: '{"action":"type","text":"hello"}\n' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }],
  })
  try {
    env.engine.startCommand('发送邮件')
    const run = env.engine.activeRun
    await waitFor(() => env.events.some(event => event.type === 'confirm.request' && event.data.kind === 'confirm'))
    const request = env.events.find(event => event.type === 'confirm.request' && event.data.kind === 'confirm').data
    assert.equal(request.level, 3)
    assert.deepEqual(env.helper.calls.find(call => call.cmd === 'uia.info').args, {})
    assert.equal(env.engine.confirmAnswer(request.id, false, '不要发送'), true)
    await run.promise
    assert.equal(env.helper.calls.some(call => call.cmd === 'type'), false)
    assert.match(env.engine.snapshot().message, /拒绝了该操作/)
  } finally { await env.engine.dispose() }
})

test('privacy configuration failure stops before any frame reaches the model', async () => {
  const env = makeEnv({
    helperHandler(cmd) {
      if (cmd === 'privacy.configure') return { ok: false, error: 'mask unavailable' }
      return undefined
    },
    scripts: ['{"action":"finish","summary":"done"}\n'],
  })
  try {
    env.engine.startCommand('看看屏幕')
    await env.engine.activeRun.promise
    assert.equal(env.perception.calls.some(call => call.cmd === 'start'), true)
    assert.equal(env.perception.calls.some(call => call.cmd === 'latest'), false)
    assert.equal(env.model.requests.length, 0)
    assert.equal(env.engine.snapshot().phase, 'error')
    assert.match(env.engine.snapshot().message, /隐私遮罩未生效/)
  } finally { await env.engine.dispose() }
})

test('dispose aborts the active run and rejects new commands', async () => {
  const env = makeEnv({ scripts: [{ hang: true }] })
  try {
    env.engine.startCommand('打开设置')
    const run = env.engine.activeRun
    await waitFor(() => env.model.requests.length === 1)
    await env.engine.dispose()
    await run.promise
    assert.equal(run.controller.signal.aborted, true)
    assert.equal(env.helper.disposed, true)
    assert.throws(() => env.engine.startCommand('再来一次'), error => error.statusCode === 503)
  } finally {
    // dispose already ran
  }
})
