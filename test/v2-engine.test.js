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
    async latest({ force, afterAction } = {}) {
      calls.push({ cmd: 'latest', force, afterAction })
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
    frames: [makeFrame(1), makeFrame(2, [5, 6, 7])],
    scripts: [async function* () {
      yield { type: 'text-delta', text: '{"action":"click","x":10,"y":20}\n' }
      await gate.promise
      yield { type: 'text-delta', text: '{"action":"finish","summary":"已点击"}\n' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }, '{"action":"finish","summary":"新画面显示已点击"}'],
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
    assert.equal(end.summary, '新画面显示已点击')
    assert.equal(env.model.requests.length, 2)
    assert.match(env.model.requests[1].messages[0].content[0].text, /只读复核/)
    assert.equal(env.perception.calls.filter(c => c.cmd === 'latest').at(-1).afterAction, true)
    assert.deepEqual(env.events.filter(e => e.type === 'answer').map(e => e.data.text), ['新画面显示已点击'])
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

test('unchanged screen cannot substantiate a same-turn click and finish', async () => {
  const env = makeEnv({ scripts: ['{"action":"click","x":2,"y":3}\n{"action":"finish","summary":"sent"}'] })
  try {
    env.engine.startCommand('点按钮')
    await env.engine.activeRun.promise
    assert.match(env.engine.snapshot().message, /无法确认/)
    assert.equal(env.events.some(e => e.type === 'answer'), false)
    assert.equal(env.helper.calls.filter(c => c.cmd === 'click').length, 1)
  } finally { await env.engine.dispose() }
})

test('verification rejects a second write even if the model tries to repeat it', async () => {
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [7, 8])],
    scripts: ['{"action":"type","text":"abc"}\n{"action":"finish","summary":"ok"}', '{"action":"type","text":"abc"}'],
  })
  try {
    env.engine.startCommand('输入 abc')
    await env.engine.activeRun.promise
    assert.equal(env.model.requests.length, 2)
    assert.equal(env.helper.calls.filter(c => c.cmd === 'type').length, 1)
    assert.equal(env.events.some(e => e.type === 'answer'), false)
    assert.match(env.engine.snapshot().message, /复核/)
  } finally { await env.engine.dispose() }
})

test('v2 guide mode annotates without injecting input', async () => {
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [8])],
    scripts: ['{"action":"click","x":10,"y":20}\n{"action":"finish","summary":"已标注"}\n'],
    options: { mode: 'guide' },
  })
  try {
    assert.equal(env.engine.mode, 'guide')
    env.engine.startCommand('标出按钮')
    await waitFor(() => env.engine.snapshot().confirm?.kind === 'guide')
    assert.equal(env.model.requests.length, 1)
    assert.equal(env.engine.confirmAnswer(env.engine.snapshot().confirm.id, true), true)
    await env.engine.activeRun.promise
    assert.equal(env.model.requests.length, 2)
    assert.match(env.model.requests[1].messages[0].content[0].text, /用户表示已操作/)
    assert.equal(env.engine.snapshot().summary, 'done')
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
    assert.equal(env.engine.snapshot().phase, 'paused')
    assert.equal(env.engine.snapshot().canResume, true)
  } finally { await env.engine.dispose() }
})

test('StreamGuard drops a duplicate action in the same turn', async () => {
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [5, 6, 7])],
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
    assert.equal(env.model.requests.length, 2, 'the second request verifies without repeating the click')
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

test('a task pins the DSH model across turns, then picks up a new default', async () => {
  const route = { provider: 'one', model: 'first', credential: 'omit' }
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [7, 8])],
    scripts: ['{"action":"click","x":3,"y":8}', '{"action":"finish","summary":"ok"}'],
    overrides: { ctx: { agentDefaultModel: { currentSelection: () => route } } },
  })
  try {
    env.engine.startCommand('first task')
    Object.assign(route, { provider: 'two', model: 'next' })
    assert.deepEqual(env.engine.status().selection, { provider: 'one', model: 'first' })
    await env.engine.activeRun.promise
    assert.deepEqual(env.model.requests.map(r => [r.provider, r.model]), [['one', 'first'], ['one', 'first']])
    assert.deepEqual(env.engine.status().selection, { provider: 'two', model: 'next' })
  } finally { await env.engine.dispose() }
})

test('fixed Planner routes work without enumeration and report the actual selected model', async () => {
  const settings = { streamingConsent: true, plannerFollowDefault: false, plannerProvider: 'gateway', plannerModel: 'org/custom-id' }
  const env = makeEnv({ options: { settings } })
  try {
    env.engine.startCommand('只读')
    await env.engine.activeRun.promise
    assert.equal(env.model.requests[0].provider, 'gateway')
    assert.equal(env.model.requests[0].model, 'org/custom-id')
    assert.deepEqual(env.engine.status().selection, { provider: 'gateway', model: 'org/custom-id' })
  } finally { await env.engine.dispose() }
})

test('an incomplete fixed model or explicit text-only route fails before screen capture', async () => {
  for (const model of ['', 'text-only']) {
    const settings = { streamingConsent: true, plannerFollowDefault: false, plannerProvider: 'manual', plannerModel: model }
    const env = makeEnv({ options: { settings } })
    env.model.resolveModelInfo = async () => ({ inputModalities: ['text'] })
    try {
      env.engine.startCommand('看看窗口')
      await env.engine.activeRun.promise
      assert.match(env.engine.snapshot().error, /选择支持看图|不支持图片/)
      assert.deepEqual(env.perception.calls, [])
      assert.equal(env.images.length, 0)
      assert.equal(env.model.requests.length, 0)
    } finally { await env.engine.dispose() }
  }
})

test('a successfully tested proxy still needs screen consent and cannot grant the next model access', async () => {
  const settings = { streamingConsent: false, plannerFollowDefault: false, plannerProvider: 'a', plannerModel: 'shared' }
  const env = makeEnv({ options: { settings, verifiedVision: () => ({ provider: 'a', model: 'shared' }) } })
  env.model.resolveModelInfo = async () => ({ inputModalities: ['text'] })
  try {
    env.engine.startCommand('检查窗口')
    const first = env.engine.activeRun.promise
    await waitFor(() => env.engine.snapshot().confirm?.id)
    assert.equal(env.images.length, 0)
    assert.equal(env.engine.confirmAnswer(env.engine.snapshot().confirm.id, false), true)
    await first
    assert.deepEqual(env.perception.calls, [])
    env.engine.applySettings({ ...settings, plannerProvider: 'b' })
    env.engine.startCommand('检查另一个窗口')
    await env.engine.activeRun.promise
    assert.match(env.engine.snapshot().error, /不支持图片/)
    assert.equal(env.images.length, 0)
    assert.equal(env.model.requests.length, 0)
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

function confirmationEnv({ changed = false, hotkey = false } = {}) {
  let polls = 0
  let reads = 0
  return makeEnv({
    frames: [makeFrame(1), makeFrame(2, [5, 6, 7])],
    scripts: ['{"action":"click","x":10,"y":20}', '{"action":"finish","summary":"ok"}'],
    helperHandler(cmd) {
      if (cmd === 'poll') {
        polls++
        return { ok: true, userInput: polls === 2, pressed: hotkey && polls === 2 }
      }
      if (cmd === 'uia.info') {
        reads++
        return {
          ok: true, window: { hwnd: 17, process: 'Demo' },
          element: { name: '发送', role: 'Button', runtimeId: changed && reads > 1 ? '4.2' : '4.1', processId: 12 },
        }
      }
    },
  })
}

test('moving to the confirm button keeps the action paused and approval rechecks the target', async () => {
  const env = confirmationEnv()
  try {
    env.engine.startCommand('点发送')
    const run = env.engine.activeRun
    await waitFor(() => env.helper.calls.filter(c => c.cmd === 'poll').length >= 2)
    assert.equal(env.helper.calls.some(c => c.cmd === 'click'), false)
    const id = env.engine.snapshot().confirm?.id
    assert.ok(id)
    assert.equal(env.engine.confirmAnswer(id, true), true)
    await run.promise
    assert.equal(env.helper.calls.filter(c => c.cmd === 'uia.info').length, 2)
    assert.equal(env.helper.calls.filter(c => c.cmd === 'click').length, 1)
    assert.equal(env.engine.snapshot().summary, 'ok')
  } finally { await env.engine.dispose() }
})

test('an approval cannot be applied to a replacement control at the same point', async () => {
  const env = confirmationEnv({ changed: true })
  try {
    env.engine.startCommand('点发送')
    const run = env.engine.activeRun
    await waitFor(() => env.engine.snapshot().confirm)
    env.engine.confirmAnswer(env.engine.snapshot().confirm.id, true)
    await run.promise
    assert.equal(env.helper.calls.some(c => c.cmd === 'click'), false)
    assert.match(env.engine.snapshot().message, /目标/)
  } finally { await env.engine.dispose() }
})

test('F9 still cancels a pending approval', async () => {
  const env = confirmationEnv({ hotkey: true })
  try {
    env.engine.startCommand('点发送')
    const run = env.engine.activeRun
    await waitFor(() => !env.engine.activeRun)
    assert.equal(run.stopReason, 'hotkey')
    assert.equal(env.engine.snapshot().confirm, null)
    assert.equal(env.helper.calls.some(c => c.cmd === 'click'), false)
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
    assert.deepEqual(env.helper.calls.find(call => call.cmd === 'uia.info').args, { backgroundText: true })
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
    assert.equal(env.perception.calls.some(call => call.cmd === 'start'), false)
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


test('a write invalidates the remainder of the plan, next turn observes again', async () => {
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [2])],
    scripts: ['{"action":"click","x":30,"y":10}\n{"action":"type","text":"stale"}',
      '{"action":"finish","summary":"observed"}'],
  })
  try {
    env.engine.startCommand('open')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().summary, 'observed')
    assert.equal(env.engine.snapshot().dropped, 1)
    assert.equal(env.helper.calls.some(c => c.cmd === 'type'), false)
    assert.equal(env.perception.calls.filter(c => c.afterAction).length, 1)
  } finally { await env.engine.dispose() }
})

test('identical frame and write across turns cannot double-submit', async () => {
  const click = '{"action":"click","x":30,"y":10}'
  const env = makeEnv({ scripts: [click, click] })
  try {
    env.engine.startCommand('open')
    await env.engine.activeRun.promise
    assert.equal(env.helper.calls.filter(c => c.cmd === 'click').length, 1)
    assert.match(env.engine.snapshot().message, /阻止重复操作/)
  } finally { await env.engine.dispose() }
})

test('planner recovers from malformed JSON or a transient failure with a fresh request', async () => {
  for (const script of ['{"act', async function* () { throw Object.assign(new Error('busy'), { status: 503 }) },
    { finish: { kind: 'error', failure: { code: '429' } } }]) {
    const env = makeEnv({ scripts: [script, '{"action":"finish","summary":"ok"}'], options: { retryDelayMs: 1 } })
    try {
      env.engine.startCommand('observe')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().retries, 1)
      assert.equal(env.engine.snapshot().usage.requests, 2)
      assert.equal(env.engine.snapshot().summary, 'ok')
      assert.match(env.model.requests[1].messages[0].content[0].text, /上次/)
      assert.equal(env.perception.calls.filter(c => c.cmd === 'latest').length, 2)
    } finally { await env.engine.dispose() }
  }
})

test('transient retry is bounded, cancellable and never repeats a native write', async () => {
  const fail = { finish: { kind: 'error', failure: { code: '503' } } }
  for (const scenario of ['exhaust', 'cancel', 'written', 'helper', 'denied']) {
    const script = scenario === 'written' || scenario === 'helper'
      ? { ...fail, text: '{"action":"click","x":5,"y":4}' }
      : scenario === 'denied' ? { finish: { kind: 'error', failure: { code: '401' } } } : fail
    const env = makeEnv({
      scripts: [script, fail, fail], options: { retryDelayMs: scenario === 'cancel' ? 5000 : 1 },
      helperHandler(cmd) {
        if (cmd === 'click' && scenario === 'helper') throw Object.assign(new Error('unknown result'), { code: 'ETIMEDOUT' })
      },
    })
    try {
      env.engine.startCommand('observe')
      const run = env.engine.activeRun
      if (scenario === 'cancel') {
        await waitFor(() => env.engine.snapshot().retries > 0)
        env.engine.stop()
      }
      await run.promise
      assert.equal(env.model.requests.length, scenario === 'exhaust' ? 3 : 1)
      assert.equal(env.engine.snapshot().phase, scenario === 'cancel' ? 'done' : 'error')
      if (scenario === 'written' || scenario === 'helper') {
        assert.match(env.engine.snapshot().message, /未自动重试/)
        assert.equal(env.helper.calls.filter(c => c.cmd === 'click').length, 1)
      }
    } finally { await env.engine.dispose() }
  }
})

test('pause tears down capture; resume retains progress and invalidates stale run IDs', async () => {
  const env = makeEnv({
    scripts: ['{"action":"move","x":12,"y":20}', { hang: true }, '{"action":"finish","summary":"resumed"}'],
  })
  try {
    const { runId } = env.engine.startCommand('continue')
    const original = env.engine.activeRun
    await waitFor(() => env.model.requests.length === 2)
    assert.throws(() => env.engine.pause('stale'), { statusCode: 409 })
    env.engine.pause(runId)
    await original.promise
    assert.equal(env.engine.snapshot().canResume, true)
    assert.equal(env.perception.calls.at(-1).cmd, 'stop')
    assert.throws(() => env.engine.resume('stale'), { statusCode: 409 })
    const next = env.engine.resume(runId)
    assert.notEqual(next.runId, runId)
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().summary, 'resumed')
    assert.equal(env.engine.snapshot().step, 1)
    assert.equal(env.engine.snapshot().turn, 3)
    assert.equal(env.engine.snapshot().usage.requests, 3)
    assert.match(env.model.requests[2].messages[0].content[0].text, /重新规划/)
    assert.throws(() => env.engine.resume(runId), { statusCode: 409 })
  } finally { await env.engine.dispose() }
})

test('resume rejects changed execution context; stopping clears suspended work', async () => {
  const env = makeEnv({ scripts: [{ hang: true }] })
  try {
    const { runId } = env.engine.startCommand('hold')
    await waitFor(() => env.model.requests.length === 1)
    env.engine.pause(runId)
    await env.engine.activeRun.promise
    env.engine.applySettings({ mode: 'drive' })
    assert.throws(() => env.engine.resume(runId), /重新下达指令/)
    env.engine.stop()
    assert.equal(env.engine.snapshot().canResume, false)
    assert.throws(() => env.engine.resume(runId), /没有可以继续/)
  } finally { await env.engine.dispose() }
})

test('unacknowledged native click cannot be resumed automatically', async () => {
  const gate = deferred()
  const env = makeEnv({
    scripts: ['{"action":"click","x":8,"y":11}'],
    helperHandler(cmd) { if (cmd === 'click') return gate.promise },
  })
  try {
    const { runId } = env.engine.startCommand('click')
    await waitFor(() => env.helper.calls.some(c => c.cmd === 'click'))
    env.engine.pause(runId)
    gate.resolve({ ok: true })
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().canResume, false)
    assert.match(env.engine.snapshot().message, /可能已生效/)
  } finally { await env.engine.dispose() }
})


test('compatible route requires separate consent per run, skips DSH attachments and honors cancellation', async () => {
  const requests = []
  const env = makeEnv({ options: {
    settings: { streamingConsent: true, plannerFollowDefault: false, plannerCompatible: true,
      plannerEndpoint: 'http://localhost:1234/v1', plannerModel: 'vision-test', plannerStream: false },
    fetchImpl: async (url, init) => {
      requests.push({ url, init })
      return Response.json({ choices: [{ message: { content: '{"action":"finish","summary":"test ok"}' } }],
        usage: { prompt_tokens: 9, completion_tokens: 2 } })
    },
  } })
  try {
    for (const approved of [true, false]) {
      env.engine.startCommand('查看')
      await waitFor(() => env.engine.snapshot().confirm)
      const { id, question } = env.engine.snapshot().confirm
      assert.match(question, /localhost:1234\/v1\/chat\/completions/)
      assert.equal(env.engine.confirmAnswer(id, approved), true)
      await env.engine.activeRun.promise
      if (approved) {
        assert.equal(env.engine.snapshot().summary, 'test ok')
        assert.equal(env.engine.snapshot().usage.totalTokens, 11)
      }
    }
    assert.equal(requests.length, 1)
    assert.equal(JSON.parse(requests[0].init.body).stream, false)
    assert.equal(env.images.length, 0)
    assert.equal(env.model.requests.length, 0)
    assert.equal(env.perception.calls.filter(c => c.cmd === 'start').length, 1)
  } finally { await env.engine.dispose() }
})


const demoControl = {
  ok: true, window: { hwnd: 81, title: 'PRIVATE-TITLE', process: 'PRIVATE-APP' },
  element: {
    runtimeId: 'PRIVATE-ID', processId: 42, role: 'ControlType.Button', password: false,
    name: 'PRIVATE-LABEL', automationId: 'PRIVATE-AUTOMATION',
    bounds: { x: -785, y: -395, width: 30, height: 20 },
  },
}

test('UIA exposes only safe geometry and resolves local monitor coordinates after hit testing', async () => {
  const env = makeEnv({
    options: { settings: { controlHints: true, streamingConsent: true } },
    frames: [makeFrame(1), makeFrame(2, [5])],
    scripts: ['{"action":"click","controlId":"t1-1","x":99,"y":99}'],
    helperHandler(cmd) {
      if (cmd === 'uia.controls') return { ok: true, origin: { x: -800, y: -400 }, controls: [
        { ...demoControl, element: { ...demoControl.element, password: true } },
        { ...demoControl, window: { hwnd: 81, title: 'Bitwarden' } },
        demoControl,
      ] }
      if (cmd === 'uia.info') return demoControl
    },
  })
  try {
    env.engine.startCommand('test')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().summary, 'done')
    const text = env.model.requests[0].messages[0].content[0].text
    assert.match(text, /"id":"t1-1","role":"Button","box":\[15,5,30,20\]/)
    assert.doesNotMatch(text, /PRIVATE-|t1-2/)
    assert.doesNotMatch(JSON.stringify(env.events), /PRIVATE-/)
    const click = env.helper.calls.find(c => c.cmd === 'click')
    assert.deepEqual([click.args.x, click.args.y], [30, 15])
  } finally { await env.engine.dispose() }
})

test('moved UIA target is replanned on a fresh observation; old reference never falls back to coordinates', async () => {
  let hit = 0
  const env = makeEnv({
    options: { settings: { controlHints: true, streamingConsent: true } },
    frames: [1, 2, 3, 4].map(i => makeFrame(i, [i])),
    scripts: ['t1-1', 't1-1', 't3-1'].map(controlId => JSON.stringify({ action: 'click', controlId, x: 3, y: 4 })),
    helperHandler(cmd) {
      if (cmd === 'uia.controls') return { ok: true, origin: { x: -800, y: -400 }, controls: [demoControl] }
      if (cmd === 'uia.info') return ++hit === 1 ? { ...demoControl, element: { ...demoControl.element, runtimeId: 'changed' } } : demoControl
    },
  })
  try {
    env.engine.startCommand('test')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().summary, 'done')
    assert.equal(env.engine.snapshot().retries, 2)
    assert.equal(env.helper.calls.filter(c => c.cmd === 'click').length, 1)
    assert.match(env.model.requests[1].messages[0].content[0].text, /重新定位/)
  } finally { await env.engine.dispose() }
})

test('default settings do not request UIA hints, unknown references stop after two repairs', async () => {
  const env = makeEnv({ scripts: Array(4).fill('{"action":"click","controlId":"fake","x":1,"y":3}') })
  try {
    env.engine.startCommand('test')
    await env.engine.activeRun.promise
    assert.equal(env.model.requests.length, 3)
    assert.equal(env.helper.calls.some(c => ['uia.controls', 'click'].includes(c.cmd)), false)
    assert.match(env.engine.snapshot().error, /目标控件/)
  } finally { await env.engine.dispose() }
})

test('guidance never treats physical input as a new task or executes a queued step on cancellation', async () => {
  const env = makeEnv({
    scripts: ['{"action":"type","text":"secret"}\n{"action":"click","x":43,"y":22}'],
    options: { mode: 'guide' },
    helperHandler(cmd) { if (cmd === 'poll') return { ok: true, userInput: true } },
  })
  try {
    env.engine.startCommand('teach')
    await waitFor(() => env.engine.snapshot().confirm)
    await new Promise(r => setTimeout(r, 190))
    const confirm = env.engine.snapshot().confirm
    assert.equal(confirm.kind, 'guide')
    assert.doesNotMatch(confirm.question, /secret/)
    env.engine.confirmAnswer(confirm.id, false)
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().canResume, false)
    assert.equal(env.model.requests.length, 1)
    assert.equal(env.helper.calls.some(c => ['type', 'click'].includes(c.cmd)), false)
    assert.ok(env.helper.calls.some(c => c.cmd === 'overlay.hide'))
  } finally { await env.engine.dispose() }
})

test('advisory plan survives manual takeover, cannot skip steps and never becomes an action', async () => {
  const env = makeEnv({ scripts: [
    '{"action":"move","x":1,"y":2,"plan":["start","inspect","verify"],"planStep":1}',
    { hang: true }, '{"action":"move","x":2,"y":2,"planStep":3}',
    '{"action":"move","x":3,"y":2,"planStep":2}',
  ] })
  try {
    const { runId } = env.engine.startCommand('test')
    await waitFor(() => env.model.requests.length === 2)
    env.engine.pause(runId)
    await env.engine.activeRun.promise
    env.engine.snapshot().plan.steps[0] = 'not allowed'
    env.engine.resume(runId)
    await env.engine.activeRun.promise
    assert.match(env.model.requests[3].messages[0].content[0].text, /"current":1/)
    assert.deepEqual(env.engine.snapshot().plan, { steps: ['start', 'inspect', 'verify'], current: 2 })
    assert.equal(env.engine.snapshot().step, 3)
    env.engine.startCommand('new')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().plan, null)
  } finally { await env.engine.dispose() }
})


test('foreground change during model inference discards the proposed click and replans', async () => {
  const env = makeEnv({
    frames: [{ ...makeFrame(1), foregroundHwnd: 9 }, { ...makeFrame(2, [3]), foregroundHwnd: 10 }],
    scripts: ['{"action":"click","x":2,"y":7}', '{"action":"ask_user","question":"出现了新窗口，请检查"}'],
    helperHandler(cmd) { if (cmd === 'window.current') return { ok: true, hwnd: 10 } },
  })
  try {
    env.engine.startCommand('open')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().step, 0)
    assert.equal(env.helper.calls.some(c => c.cmd === 'click'), false)
    assert.match(env.model.requests[1].messages[0].content[0].text, /弹窗/)
    assert.match(env.engine.snapshot().message, /新窗口/)
  } finally { await env.engine.dispose() }
})

test('slow window update waits locally before verification, with no duplicate clicks or image uploads', async () => {
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2), makeFrame(3), makeFrame(4, [6])],
    scripts: ['{"action":"click","x":17,"y":10}\n{"action":"finish","summary":"early"}', '{"action":"finish","summary":"verified"}'],
  })
  try {
    env.engine.startCommand('open')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().summary, 'verified')
    assert.equal(env.images.length, 2)
    assert.equal(env.model.requests.length, 2)
    assert.equal(env.helper.calls.filter(c => c.cmd === 'click').length, 1)
    assert.equal(env.perception.calls.filter(c => c.cmd === 'latest').length, 4)
  } finally { await env.engine.dispose() }
})

const indexedSettings = { settings: { controlHints: true, streamingConsent: true } }
const indexedControls = (...controls) => ({ ok: true, origin: { x: -800, y: -400 }, controls })
const withControl = (element = {}, window = {}) => ({
  ok: true, element: { ...demoControl.element, ...element }, window: { ...demoControl.window, ...window },
})
const clicked = env => env.helper.calls.filter(c => c.cmd === 'click')
const turnPrompt = (env, i) => env.model.requests[i].messages[0].content[0].text

test('coordinate clicks recheck a unique UIA hit without snapping or exposing private identifiers', async () => {
  let hit = 0
  const env = makeEnv({
    options: indexedSettings,
    frames: [1, 2, 3].map(i => ({ ...makeFrame(i, [i]), foregroundHwnd: 81 })),
    scripts: ['{"action":"click","x":14.7,"y":5}', '{"action":"click","x":19,"y":8}'],
    helperHandler(cmd) {
      if (cmd === 'uia.controls') return indexedControls(
        withControl({ enabled: false }), withControl({ offscreen: true }),
        withControl({}, { hwnd: 44 }), demoControl, demoControl,
      )
      if (cmd === 'window.current') return { ok: true, hwnd: 81 }
      if (cmd === 'uia.info') return ++hit === 1 ? withControl({ runtimeId: 'changed' }) : demoControl
    },
  })
  try {
    env.engine.startCommand('select')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().summary, 'done')
    assert.equal(env.engine.snapshot().retries, 1)
    assert.match(turnPrompt(env, 0), /"id":"t1-1"/)
    assert.doesNotMatch(turnPrompt(env, 0), /t1-2|PRIVATE-/)
    assert.doesNotMatch(JSON.stringify(env.events), /PRIVATE-/)
    assert.deepEqual(clicked(env).map(c => [c.args.x, c.args.y]), [[19, 8]])
  } finally { await env.engine.dispose() }
})

test('ambiguous coordinate needs a fresh explicit control ID, never an arbitrary first hit', async () => {
  const other = withControl({ runtimeId: 'second' })
  const env = makeEnv({
    options: indexedSettings, frames: [1, 2, 3].map(i => makeFrame(i, [i])),
    scripts: ['{"action":"click","x":16,"y":7}', '{"action":"click","controlId":"t2-2"}'],
    helperHandler(cmd) {
      if (cmd === 'uia.controls') return indexedControls(demoControl, other)
      if (cmd === 'uia.info') return other
    },
  })
  try {
    env.engine.startCommand('select')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().retries, 1)
    assert.deepEqual(clicked(env).map(c => [c.args.x, c.args.y]), [[30, 15]])
    assert.equal(env.engine.snapshot().summary, 'done')
  } finally { await env.engine.dispose() }
})

test('out-of-box coordinate keeps its exact point when UIA has no matching candidate', async () => {
  const env = makeEnv({
    options: indexedSettings, frames: [makeFrame(1), makeFrame(2, [2])],
    scripts: ['{"action":"click","x":45,"y":15}'],
    helperHandler(cmd) { if (cmd === 'uia.controls') return indexedControls(demoControl) },
  })
  try {
    env.engine.startCommand('select')
    await env.engine.activeRun.promise
    assert.deepEqual(clicked(env).map(c => [c.args.x, c.args.y]), [[45, 15]])
  } finally { await env.engine.dispose() }
})

test('same screen blocks nearby clicks and double clicks even if the model nudges the coordinates', async () => {
  const env = makeEnv({ scripts: ['{"action":"click","x":23,"y":42}', '{"action":"double_click","x":26,"y":46}'] })
  try {
    env.engine.startCommand('select')
    await env.engine.activeRun.promise
    assert.match(env.engine.snapshot().error, /阻止重复/)
    assert.equal(clicked(env).length, 1)
  } finally { await env.engine.dispose() }
})

test('unrelated screen changes do not authorize repeating a click or input on one control', async () => {
  for (const kind of ['click', 'type']) {
    const action = n => JSON.stringify(kind === 'type' ? { action: kind, text: 'hello' } : { action: kind, x: 16 + n, y: 10 })
    const env = makeEnv({
      frames: [1, 2, 3].map(i => makeFrame(i, [i])),
      scripts: [action(0), action(10), '{"action":"finish","summary":"checked"}'],
      helperHandler(cmd) {
        if (cmd === 'uia.info') return kind === 'type' ? withControl({ role: 'ControlType.Edit' }) : demoControl
      },
    })
    try {
      env.engine.startCommand('select')
      await env.engine.activeRun.promise
      assert.equal(env.helper.calls.filter(c => c.cmd === kind).length, 1)
      assert.equal(env.engine.snapshot().dropped, 1)
      assert.equal(env.engine.snapshot().summary, 'checked')
      assert.equal(env.engine.snapshot().reviews, 1)
      assert.match(turnPrompt(env, 2), /已拦截同一控件/)
      assert.match(turnPrompt(env, 2), /只读复核/)
      assert.doesNotMatch(JSON.stringify(env.engine.snapshot()), /PRIVATE-|identity|fingerprint/)
    } finally { await env.engine.dispose() }
  }
})

test('two distinct UIA buttons at the same position may each be used on their own frame', async () => {
  let hit = 0
  const env = makeEnv({
    frames: [1, 2, 3].map(i => makeFrame(i, [i])),
    scripts: Array(2).fill('{"action":"click","x":22,"y":12}'),
    helperHandler(cmd) { if (cmd === 'uia.info') return withControl({ runtimeId: 'id-' + ++hit }) },
  })
  try {
    env.engine.startCommand('next')
    await env.engine.activeRun.promise
    assert.equal(clicked(env).length, 2)
    assert.equal(env.engine.snapshot().summary, 'done')
  } finally { await env.engine.dispose() }
})

test('after a successful click a dropped stream can only verify the result on a new screen', async () => {
  for (const outcome of ['finish', 'click']) {
    const env = makeEnv({
      frames: [makeFrame(1), makeFrame(2, [2])],
      scripts: [async function* () {
        yield { type: 'text-delta', text: '{"action":"click","x":8,"y":7}\n' }
        throw Object.assign(new Error('disconnected'), { code: 'ECONNRESET' })
      }, outcome === 'finish' ? '{"action":"finish","summary":"verified"}' : '{"action":"click","x":14,"y":13}'],
    })
    try {
      env.engine.startCommand('open')
      await env.engine.activeRun.promise
      assert.equal(clicked(env).length, 1)
      assert.equal(env.model.requests.length, 2)
      assert.match(turnPrompt(env, 1), /连接中断/)
      assert.match(turnPrompt(env, 1), /只读复核/)
      if (outcome === 'finish') assert.equal(env.engine.snapshot().summary, 'verified')
      else assert.match(env.engine.snapshot().error, /只读复核/)
    } finally { await env.engine.dispose() }
  }
})

test('an old completion is discarded when focus changes during inference, verification stays read-only', async () => {
  const env = makeEnv({
    frames: [1, 2].map(i => ({ ...makeFrame(i, [i]), foregroundHwnd: i })),
    scripts: ['{"action":"finish","summary":"obsolete"}', '{"action":"ask_user","question":"please check"}'],
    helperHandler(cmd) { if (cmd === 'window.current') return { ok: true, hwnd: 2 } },
  })
  try {
    env.engine.startCommand('verify')
    await env.engine.activeRun.promise
    assert.equal(env.events.some(e => e.type === 'answer'), false)
    assert.match(turnPrompt(env, 1), /丢弃旧结论/)
    assert.match(turnPrompt(env, 1), /只读复核/)
    assert.equal(env.engine.snapshot().dropped, 1)
    assert.match(env.engine.snapshot().summary, /please check/)
  } finally { await env.engine.dispose() }
})

test('rapid focus changes stop the review after two new observations', async () => {
  const env = makeEnv({
    frames: [{ ...makeFrame(1), foregroundHwnd: 2 }],
    helperHandler(cmd) { if (cmd === 'window.current') return { ok: true, hwnd: 3 } },
  })
  try {
    env.engine.startCommand('verify')
    await env.engine.activeRun.promise
    assert.equal(env.model.requests.length, 3)
    assert.equal(env.events.some(e => e.type === 'answer'), false)
    assert.match(env.engine.snapshot().error, /窗口持续变化/)
  } finally { await env.engine.dispose() }
})

test('approval expires when the same UIA target becomes disabled or hidden or changes window title', async () => {
  for (const replaced of [withControl({ enabled: false }), withControl({ offscreen: true }), withControl({}, { title: 'different' })]) {
    let reads = 0
    const env = makeEnv({
      options: { settings: { streamingConsent: true, confirmSideEffects: true } },
      scripts: ['{"action":"click","x":23,"y":12}'],
      helperHandler(cmd) { if (cmd === 'uia.info') return ++reads === 1 ? demoControl : replaced },
    })
    try {
      env.engine.startCommand('select')
      const run = env.engine.activeRun
      await waitFor(() => env.engine.snapshot().confirm)
      assert.equal(env.engine.confirmAnswer(env.engine.snapshot().confirm.id, true), true)
      await run.promise
      assert.equal(clicked(env).length, 0)
      assert.match(env.engine.snapshot().error, /目标控件已变化/)
    } finally { await env.engine.dispose() }
  }
})

test('pausing a post-write recovery cannot turn read-only verification back into a write', async () => {
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [5])],
    scripts: [{ text: '{"action":"click","x":10,"y":12}', finish: { kind: 'error', failure: { code: '503' } } },
      { hang: true }, '{"action":"type","text":"should not be entered"}'],
  })
  try {
    const { runId } = env.engine.startCommand('recover')
    await waitFor(() => env.model.requests.length === 2)
    const run = env.engine.activeRun
    env.engine.pause(runId)
    await run.promise
    assert.equal(env.engine.snapshot().canResume, true)
    assert.equal(env.engine.snapshot().canRevise, false)
    assert.throws(() => env.engine.resume(runId, 'rewrite'), /只读复核/)
    env.engine.resume(runId)
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().reviews, 2)
    assert.match(turnPrompt(env, 2), /只读复核/)
    assert.equal(clicked(env).length, 1)
    assert.equal(env.helper.calls.some(c => c.cmd === 'type'), false)
    assert.match(env.engine.snapshot().error, /只读复核/)
  } finally { await env.engine.dispose() }
})

test('background actions use the latest approved reference and publish only local check labels', async () => {
  let observed = 0
  const env = makeEnv({
    options: { settings: { streamingConsent: true, confirmSideEffects: true } },
    frames: [makeFrame(1), makeFrame(2, [5])],
    scripts: ['{"action":"click","x":16,"y":12,"targetRef":"forged"}', '{"action":"finish","summary":"ok"}'],
    helperHandler(cmd) {
      if (cmd === 'uia.info') return { ...withControl({ role: 'ControlType.CheckBox' }), targetRef: 'ref-' + ++observed }
      if (cmd === 'click') return { ok: true, background: true, method: 'toggle', verified: 'checked', element: demoControl.element }
    },
  })
  try {
    env.engine.startCommand('check')
    const run = env.engine.activeRun
    await waitFor(() => env.engine.snapshot().confirm)
    env.engine.confirmAnswer(env.engine.snapshot().confirm.id, true)
    await run.promise
    assert.deepEqual(clicked(env).map(c => c.args.targetRef), ['ref-2'])
    assert.match(env.engine.snapshot().actions[0].label, /已勾选/)
    assert.match(turnPrompt(env, 1), /已勾选/)
    const approval = env.events.find(e => e.type === 'confirm.request')
    assert.match(approval.data.question, /PRIVATE-APP/)
    assert.doesNotMatch(JSON.stringify(env.events), /ref-[12]|PRIVATE-(?:LABEL|ID|AUTOMATION|TITLE)/)
    assert.doesNotMatch(JSON.stringify(env.engine.snapshot()), /PRIVATE-/)
    assert.doesNotMatch(turnPrompt(env, 1), /ref-2|PRIVATE-/)
  } finally { await env.engine.dispose() }
})

test('a virtual background edit target may accept typing without a visible focus change', async () => {
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [5])],
    scripts: ['{"action":"click","x":23,"y":10}', '{"action":"type","text":"example"}', '{"action":"finish","summary":"verified"}'],
    helperHandler(cmd, args) {
      if (cmd === 'uia.info') return { ...withControl({ role: 'ControlType.Edit' }), targetRef: args.backgroundText ? 'edit' : 'point' }
      if (cmd === 'click') return { ok: true, background: true, method: 'text-target' }
      if (cmd === 'type') return { ok: true, background: true, method: 'value', verified: 'text-matched' }
    },
  })
  try {
    env.engine.startCommand('fill form')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().summary, 'verified')
    assert.deepEqual(env.helper.calls.filter(c => c.cmd === 'type').map(c => c.args.targetRef), ['edit'])
    assert.equal(env.perception.calls.filter(c => c.cmd === 'latest').length, 3)
    assert.equal(env.perception.calls.filter(c => c.cmd === 'wait').length, 1)
    assert.match(turnPrompt(env, 1), /已选定输入框/)
    assert.match(turnPrompt(env, 2), /已核对输入内容/)
    assert.doesNotMatch(turnPrompt(env, 2), /example/)
    assert.doesNotMatch(JSON.stringify(env.engine.snapshot().actions), /example/)
  } finally { await env.engine.dispose() }
})

test('a native pre-dispatch target mismatch replans without recording a phantom click', async () => {
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [3])],
    scripts: ['{"action":"click","x":9,"y":10}', '{"action":"ask_user","question":"check target"}'],
    helperHandler(cmd) {
      if (cmd === 'click') return { ok: false, error: 'UIA_TARGET_CHANGED' }
    },
  })
  try {
    env.engine.startCommand('open')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().step, 0)
    assert.equal(env.engine.snapshot().retries, 1)
    assert.match(turnPrompt(env, 1), /重新定位/)
    assert.equal(clicked(env).length, 1)
  } finally { await env.engine.dispose() }
})

test('native state mismatch or uncertain write stops before finish and never replays', async () => {
  for (const error of ['UIA_RESULT_UNVERIFIED', 'UIA_DISPATCH_UNCERTAIN']) {
    const env = makeEnv({
      scripts: ['{"action":"type","text":"demo"}\n{"action":"finish","summary":"early"}'],
      helperHandler(cmd) { if (cmd === 'type') return { ok: false, uncertain: true, error } },
    })
    try {
      env.engine.startCommand('fill form')
      await env.engine.activeRun.promise
      assert.match(env.engine.snapshot().error, /无法核实控件结果/)
      assert.equal(env.model.requests.length, 1)
      assert.equal(env.engine.snapshot().step, 0)
      assert.equal(env.engine.snapshot().canResume, false)
      assert.equal(env.events.some(e => e.type === 'answer'), false)
      assert.equal(env.helper.calls.filter(c => c.cmd === 'type').length, 1)
    } finally { await env.engine.dispose() }
  }
})

test('an identified password field never receives automated text, even with an approval UI', async () => {
  for (const mode of ['background', 'drive']) {
    const env = makeEnv({
      options: { mode, confirmTimeoutMs: 1000 },
      scripts: ['{"action":"type","text":"demo"}'],
      helperHandler(cmd) { if (cmd === 'uia.info') return withControl({ password: true }) },
    })
    try {
      env.engine.startCommand('fill form')
      await env.engine.activeRun.promise
      assert.match(env.engine.snapshot().error, /受保护/)
      assert.equal(env.events.some(e => e.type === 'confirm.request'), false)
      assert.equal(env.helper.calls.some(c => c.cmd === 'type'), false)
    } finally { await env.engine.dispose() }
  }
})

const modalBox = { id: 'LOCAL-DIALOG-ID', x: 10, y: 10, width: 200, height: 140 }
const modalFrame = (i, dialog) => ({ ...makeFrame(i, [i]), foregroundHwnd: 81, dialog })

test('dialog appearing under the same HWND invalidates clicks and stale conclusions', async () => {
  for (const finish of [false, true]) {
    const env = makeEnv({
      frames: [modalFrame(1), modalFrame(2, modalBox)],
      scripts: [finish ? '{"action":"finish","summary":"obsolete"}' : '{"action":"click","x":16,"y":12}',
        '{"action":"ask_user","question":"review please"}'],
      helperHandler(cmd) {
        if (cmd === 'window.current') return { ok: true, hwnd: 81, dialog: modalBox }
        if (cmd === 'uia.info') return demoControl
      },
    })
    try {
      env.engine.startCommand('verify')
      await env.engine.activeRun.promise
      assert.equal(clicked(env).length, 0)
      assert.match(turnPrompt(env, 1), finish ? /只读复核/ : /重新定位/)
      assert.match(turnPrompt(env, 1), /当前有弹窗.*\[10,10,200,140\]/)
      assert.doesNotMatch(turnPrompt(env, 1) + JSON.stringify(env.events), /LOCAL-DIALOG-ID|PRIVATE-LABEL/)
      assert.match(env.engine.snapshot().summary, /review please/)
    } finally { await env.engine.dispose() }
  }
})

test('dialog blocks background focus, off-dialog clicks, drag endpoints and unanchored scroll', async () => {
  const env = makeEnv({
    helperHandler(cmd) {
      if (cmd === 'window.current') return { ok: true, hwnd: 81, dialog: modalBox }
      if (cmd === 'uia.info') return { ...demoControl, inDialog: false }
    },
  })
  try {
    for (const action of [{ action: 'click', x: 210, y: 30 }, { action: 'drag', x1: 13, y1: 25, x2: 80, y2: 150 },
      { action: 'scroll', deltaY: -3 }, { action: 'type', text: 'demo' }, { action: 'key', keys: 'enter' },
      { action: 'click', x: 16, y: 12 }]) {
      const gate = await env.engine.confirmAction(action, { foregroundHwnd: 81, dialog: modalBox })
      assert.equal(gate.stale, true)
    }
    assert.equal(env.events.some(e => e.type === 'confirm.request'), false)
  } finally { await env.engine.dispose() }
})

test('a dialog action needs approval even at low risk and approval is bound to that modal', async () => {
  for (const changed of [null, { id: 'REPLACED' }, { x: 11 }]) {
    let approved = false
    const env = makeEnv({
      options: { settings: { streamingConsent: true, confirmSideEffects: false } },
      frames: [modalFrame(1, modalBox), modalFrame(2)],
      scripts: ['{"action":"click","x":16,"y":12}', '{"action":"finish","summary":"done"}'],
      helperHandler(cmd, args) {
        if (cmd === 'window.current') return { ok: true, hwnd: 81,
          dialog: approved ? (changed ? { ...modalBox, ...changed } : null) : modalBox }
        if (cmd === 'uia.info') return { ...demoControl, inDialog: args.dialogId === modalBox.id }
        if (cmd === 'click') approved = true
      },
    })
    try {
      env.engine.startCommand('check dialog')
      const run = env.engine.activeRun
      await waitFor(() => env.engine.snapshot().confirm)
      assert.match(env.engine.snapshot().confirm.question, /弹窗/)
      if (changed) approved = true
      env.engine.confirmAnswer(env.engine.snapshot().confirm.id, true)
      await run.promise
      assert.equal(clicked(env).length, changed ? 0 : 1)
      if (changed) assert.match(env.engine.snapshot().error, /目标控件已变化/)
    } finally { await env.engine.dispose() }
  }
})

test('focus-based actions never target another display', async () => {
  const env = makeEnv({
    helperHandler(cmd) {
      if (cmd === 'uia.info') return { ...demoControl, onMonitor: false }
    },
  })
  try {
    for (const action of [{ action: 'scroll', deltaY: -3 }, { action: 'type', text: 'demo' }, { action: 'key', keys: 'enter' }]) {
      await assert.rejects(env.engine.confirmAction(action), /所选屏幕之外/)
    }
    assert.equal(env.events.some(e => e.type === 'confirm.request'), false)
  } finally { await env.engine.dispose() }
})

test('DSH auth and billing failures do not retry or echo upstream account details', async () => {
  for (const [code, expected] of [['AUTH', /认证失败/], ['INSUFFICIENT_QUOTA', /额度不足/]]) {
    const failure = { code, status: 429, message: 'private upstream message' }
    const env = makeEnv({ scripts: [{ finish: { kind: 'error', failure } }], options: { retryDelayMs: 1 } })
    try {
      env.engine.startCommand('check screen')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().phase, 'error')
      assert.equal(env.model.requests.length, 1)
      assert.match(env.engine.snapshot().error, expected)
      assert.doesNotMatch(JSON.stringify([env.events, env.logger.warnings]), /private upstream message/)
    } finally { await env.engine.dispose() }
  }
})

test('DSH PNG frames keep the correct attachment extension', async () => {
  const env = makeEnv({ frames: [{ ...makeFrame(1), mime: 'image/png' }] })
  try {
    env.engine.startCommand('read screen')
    await env.engine.activeRun.promise
    assert.equal(env.images[0].name, 'desktop-pilot-frame.png')
    assert.equal(env.images[0].mediaType, 'image/png')
  } finally { await env.engine.dispose() }
})

test('one run passes an observed reference between apps, without exposing it in UI actions', async () => {
  let hwnd = 30
  const env = makeEnv({
    frames: [{ ...makeFrame(1), foregroundHwnd: 30, app: 'notepad' },
      { ...makeFrame(2, [8]), foregroundHwnd: 40, app: 'explorer' }],
    scripts: ['{"action":"open_app","app":"explorer","reference":"REF-812"}', '{"action":"finish","summary":"matched"}'],
    helperHandler(cmd, args) {
      if (cmd === 'window.current') return { ok: true, hwnd }
      if (cmd === 'app.activate') {
        assert.deepEqual(args, { app: 'explorer', launch: true, sourceHwnd: 30 })
        hwnd = 40
        return { ok: true, hwnd, app: 'explorer' }
      }
    },
  })
  try {
    env.engine.startCommand('记事本编号，在资源管理器核对')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().summary, 'matched')
    assert.match(turnPrompt(env, 1), /REF-812/)
    assert.doesNotMatch(JSON.stringify(env.engine.snapshot().actions), /REF-812/)
  } finally { await env.engine.dispose() }
})

test('app actions never switch through dialogs, unidentified apps, wrong windows or extra arguments', async () => {
  for (const scenario of ['modal', 'unrequested', 'args', 'unexpected', 'resampled', 'bad id', 'switch-only']) {
    const env = makeEnv({
      frames: [{ ...makeFrame(1), foregroundHwnd: 30, dialog: scenario === 'modal' ? { id: 'd' } : null },
        ...(scenario === 'resampled' ? [{ ...makeFrame(1), foregroundHwnd: 42, app: 'edge' }] : []),
        { ...makeFrame(2, [7]), foregroundHwnd: 43, app: 'chrome' }],
      scripts: [JSON.stringify({ action: 'switch_app', app: scenario === 'bad id' ? 'cmd' : 'edge',
        ...(scenario === 'args' ? { path: 'bad' } : {}) })],
      helperHandler(cmd, args) {
        if (cmd === 'window.current') return { ok: true, hwnd: 30 }
        if (cmd === 'app.activate') {
          assert.equal(args.launch, false)
          if (scenario === 'switch-only') return { ok: false, error: 'APP_MISSING' }
          return { ok: true, hwnd: 42, app: 'edge' }
        }
      },
    })
    try {
      env.engine.startCommand(scenario === 'unrequested' ? 'read text' : '切到 Edge')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().phase, 'error', scenario)
      assert.equal(env.helper.calls.filter(x => x.cmd === 'app.activate').length, ['unexpected', 'resampled', 'switch-only'].includes(scenario) ? 1 : 0)
      assert.equal(env.images.length, 1)
    } finally { await env.engine.dispose() }
  }
})

test('follow-up is explicit, bounded to three text turns, never inherited by a new task', async () => {
  const env = makeEnv({ scripts: ['{"action":"ask_user","question":"哪个编号？"}',
    ...[2, 3, 4, 5, 6].map(n => JSON.stringify({ action: 'finish', summary: 'answer-' + n }))] })
  const engine = env.engine
  try {
    let { runId } = engine.startCommand('old-goal-1')
    await engine.activeRun.promise
    assert.equal(engine.snapshot().memoryCount, 1)
    assert.throws(() => engine.followUp('stale', 'wrong'), { statusCode: 409 })
    assert.throws(() => engine.clearMemory('stale'), { statusCode: 409 })
    for (let n = 2; n <= 5; n++) {
      const next = engine.followUp(runId, 'new-goal-' + n)
      assert.throws(() => engine.followUp(runId, 'duplicate'), { statusCode: 409 })
      runId = next.runId
      await engine.activeRun.promise
      assert.equal(engine.snapshot().memoryCount, Math.min(n, 3))
      assert.equal(engine.snapshot().step, 0)
      assert.equal(engine.snapshot().turn, 1)
    }
    assert.match(turnPrompt(env, 1), /哪个编号/)
    assert.doesNotMatch(turnPrompt(env, 4), /old-goal-1|哪个编号/)
    assert.match(turnPrompt(env, 4), /answer-2.*answer-4/)
    assert.doesNotMatch(JSON.stringify(engine.snapshot()), /new-goal-4|answer-4/)
    const fresh = engine.startCommand('independent')
    await engine.activeRun.promise
    assert.doesNotMatch(turnPrompt(env, 5), /new-goal|answer-/)
    assert.equal(engine.snapshot().memoryCount, 1)
    engine.clearMemory(fresh.runId)
    assert.equal(engine.snapshot().transcript, '')
    assert.equal(engine.snapshot().summary, '')
    assert.equal(engine.snapshot().memoryCount, 0)
    assert.throws(() => engine.followUp(fresh.runId, 'after clear'), { statusCode: 409 })
  } finally { await engine.dispose() }
})

test('model, monitor, display layout, stop and credential-like text cannot carry memory over', async () => {
  for (const scenario of ['endpoint', 'monitor', 'layout', 'stop', 'private', 'mode']) {
    let key = 'first'
    const env = makeEnv({ scripts: ['{"action":"finish","summary":"ref-8490"}'], options: {
      settings: { streamingConsent: true }, displayKey: () => key,
    } })
    const e = env.engine
    try {
      const { runId } = e.startCommand(scenario === 'private' ? '验证码 54321' : 'read reference')
      await e.activeRun.promise
      if (scenario !== 'private') assert.equal(e.snapshot().memoryCount, 1)
      if (scenario === 'endpoint') e.applySettings({ plannerFollowDefault: false, plannerProvider: 'other', plannerModel: 'other' })
      if (scenario === 'monitor') await e.updateSettings({ monitor: 2 })
      if (scenario === 'mode') e.applySettings({ mode: 'drive' })
      if (scenario === 'layout') key = 'second'
      if (scenario === 'stop') e.stop()
      assert.throws(() => e.followUp(runId, 'again'), { statusCode: 409 })
      assert.equal(e.snapshot().memoryCount, 0)
      assert.equal(env.images.length, 1)
    } finally { await e.dispose() }
  }
})

test('revising a paused task cancels old intent, preserves usage and steps, and requires a new target', async () => {
  const env = makeEnv({ scripts: ['{"action":"move","x":12,"y":20,"plan":["旧步骤","旧复核"],"planStep":1}',
    { hang: true }, '{"action":"type","text":"not allowed"}'] })
  const e = env.engine
  try {
    const { runId } = e.startCommand('旧目标 记事本')
    const run = e.activeRun
    await waitFor(() => env.model.requests.length === 2)
    e.pause(runId)
    await run.promise
    assert.equal(e.snapshot().canRevise, true)
    assert.throws(() => e.resume(runId, '  '), { statusCode: 400 })
    assert.throws(() => e.resume('stale', 'new'), { statusCode: 409 })
    const next = e.resume(runId, '只查看预览')
    assert.notEqual(next.runId, runId)
    await e.activeRun.promise
    assert.match(turnPrompt(env, 2), /只查看预览/)
    assert.doesNotMatch(turnPrompt(env, 2), /旧步骤|旧目标|notepad/)
    assert.equal(e.snapshot().step, 1)
    assert.equal(e.snapshot().usage.requests, 3)
    assert.match(e.snapshot().error, /重新点击/)
    assert.equal(env.helper.calls.some(c => c.cmd === 'type'), false)
    assert.equal(e.snapshot().memoryCount, 0)
  } finally { await e.dispose() }
})

test('remembered app mentions never authorize an app launch on a follow-up', async () => {
  const env = makeEnv({ scripts: ['{"action":"finish","summary":"ready"}', '{"action":"open_app","app":"edge"}'] })
  const e = env.engine
  try {
    const { runId } = e.startCommand('查看 Edge')
    await e.activeRun.promise
    e.followUp(runId, '查看编号')
    await e.activeRun.promise
    assert.match(e.snapshot().error, /明确要打开/)
    assert.equal(env.helper.calls.some(c => c.cmd === 'app.activate'), false)
  } finally { await e.dispose() }
})

test('answer a clarification, retry an interrupted follow-up with a fresh ID and never replay the failed turn', async () => {
  const env = makeEnv({ scripts: ['{"action":"ask_user","question":"选择哪一项？"}',
    { text: '', finish: { kind: 'error', failure: { code: 'AUTH' } } },
    '{"action":"finish","summary":"已读到第二项"}'] })
  const e = env.engine
  try {
    const first = e.startCommand('查看列表')
    await e.activeRun.promise
    assert.equal(e.snapshot().awaitingReply, true)
    const failed = e.followUp(first.runId, '错误草稿')
    await e.activeRun.promise
    assert.equal(e.snapshot().phase, 'error')
    assert.equal(e.snapshot().retryFollowUp, true)
    assert.equal(e.snapshot().memoryCount, 1)
    assert.throws(() => e.followUp(first.runId, 'late'), { statusCode: 409 })
    e.followUp(failed.runId, '第二项')
    await e.activeRun.promise
    assert.match(turnPrompt(env, 2), /选择哪一项/)
    assert.match(turnPrompt(env, 2), /等待澄清/)
    assert.doesNotMatch(turnPrompt(env, 2), /错误草稿/)
    assert.equal(e.snapshot().awaitingReply, false)
    assert.equal(e.snapshot().memoryCount, 2)
  } finally { await e.dispose() }
})

test('memory inspection is an explicit read of three bounded text pairs and cannot mutate later prompts', async () => {
  const answer = '文字'.repeat(130)
  const env = makeEnv({ scripts: [JSON.stringify({ action: 'finish', summary: answer }), '{"action":"finish","summary":"ok"}'] })
  const e = env.engine
  try {
    const a = e.startCommand('回忆' + 'x'.repeat(800))
    await e.activeRun.promise
    const view = e.inspectMemory(a.runId)
    assert.equal(view.turns.length, 1)
    assert.equal(view.turns[0].goal.length, 360)
    assert.equal(view.turns[0].reply, answer)
    assert.equal(view.turns[0].goal.at(-1), '…')
    view.turns[0].reply = 'Tampered'
    assert.throws(() => e.inspectMemory('stale'), { statusCode: 409 })
    const b = e.followUp(a.runId, '继续')
    assert.throws(() => e.clearMemory(a.runId), { statusCode: 409 })
    await e.activeRun.promise
    assert.doesNotMatch(turnPrompt(env, 1), /Tampered/)
    assert.equal(e.inspectMemory(b.runId).turns.length, 2)
    assert.doesNotMatch(JSON.stringify(e.status()), /文字文字/)
    e.clearMemory(b.runId)
    assert.throws(() => e.inspectMemory(b.runId), { statusCode: 409 })
    assert.equal(e.snapshot().finishedAt, null)
    assert.equal(e.snapshot().canClearResult, false)
  } finally { await e.dispose() }
})

test('sensitive and failed results can be erased without first storing them as memory', async () => {
  for (const response of ['{"action":"finish","summary":"验证码 123456"}', { finish: { kind: 'error', failure: { code: 'AUTH' } } }]) {
    const env = makeEnv({ scripts: [response] })
    try {
      const e = env.engine
      const a = e.startCommand('PIN 123456')
      await e.activeRun.promise
      assert.equal(e.snapshot().memoryCount, 0)
      assert.equal(e.snapshot().canClearResult, true)
      assert.throws(() => e.inspectMemory(a.runId), { statusCode: 409 })
      e.clearMemory(a.runId)
      assert.doesNotMatch(JSON.stringify(e.snapshot()), /123456|AUTH/)
      assert.equal(e.snapshot().phase, 'idle')
      assert.equal(e.snapshot().usage.requests, 0)
    } finally { await env.engine.dispose() }
  }
})

function revisionEditFixture(afterPause) {
  let selected = false
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [7])],
    scripts: ['{"action":"click","x":23,"y":10,"plan":["old-field","old-submit"],"planStep":1}',
      { hang: true }, ...afterPause],
    helperHandler(cmd, args) {
      if (cmd === 'uia.info') return {
        ...withControl({ role: 'ControlType.Edit' }),
        targetRef: args.backgroundText ? (selected ? 'current-field' : 'unrelated-focus') : 'point',
      }
      if (cmd === 'click') {
        selected = true
        return { ok: true, background: true, method: 'text-target' }
      }
      if (cmd === 'type') return { ok: true, background: true, method: 'value', verified: 'text-matched' }
    },
  })
  // The native watcher forgets its virtual edit target on watch.stop.
  const stop = env.perception.stop
  env.perception.stop = async () => { selected = false; await stop() }
  return env
}

async function pauseForRevision(env) {
  const { runId } = env.engine.startCommand('old-intent')
  const run = env.engine.activeRun
  await waitFor(() => env.model.requests.length === 2)
  env.engine.pause(runId)
  await run.promise
  assert.equal(env.engine.snapshot().canResume, true)
  return runId
}

test('revision reacquires a virtual field on the same screen and writes only the revised value', async () => {
  const env = revisionEditFixture([
    '{"action":"click","x":23,"y":10,"plan":["new-field","verify"],"planStep":1}',
    '{"action":"type","text":"revised-value"}', '{"action":"finish","summary":"checked"}',
  ])
  const e = env.engine
  try {
    const id = await pauseForRevision(env)
    assert.equal(e.snapshot().canRevise, true)
    assert.throws(() => e.startCommand('stale-input'), { statusCode: 409 })
    const next = e.resume(id, 'new-intent')
    assert.notEqual(next.runId, id)
    await e.activeRun.promise
    const state = e.snapshot()
    assert.equal(state.summary, 'checked')
    assert.equal(state.step, 3)
    assert.equal(state.usage.requests, 5)
    assert.deepEqual(state.plan.steps, ['new-field', 'verify'])
    assert.match(turnPrompt(env, 2), /new-intent/)
    assert.doesNotMatch(turnPrompt(env, 2), /old-intent|old-field|old-submit|后台已选定输入框/)
    assert.equal(clicked(env).length, 2)
    assert.deepEqual(env.helper.calls.filter(c => c.cmd === 'type').map(c => [c.args.targetRef, c.args.text]),
      [['current-field', 'revised-value']])
    assert.throws(() => e.resume(id, 'obsolete'), { statusCode: 409 })
  } finally { await e.dispose() }
})

test('even a plain resume cannot type into fallback focus after the virtual target was lost', async () => {
  const env = revisionEditFixture(['{"action":"type","text":"stale-value"}'])
  try {
    const id = await pauseForRevision(env)
    env.engine.resume(id)
    await env.engine.activeRun.promise
    assert.equal(env.helper.calls.some(c => c.cmd === 'type'), false)
    assert.doesNotMatch(turnPrompt(env, 2), /后台已选定输入框/)
  } finally { await env.engine.dispose() }
})

test('revision preserves duplicate suppression for a real click', async () => {
  const click = '{"action":"click","x":23,"y":10}'
  const env = makeEnv({
    scripts: [click, { hang: true }, click],
    helperHandler(cmd) {
      if (cmd === 'uia.info') return demoControl
      if (cmd === 'click') return { ok: true, background: true, method: 'invoke' }
    },
  })
  try {
    const id = await pauseForRevision(env)
    env.engine.resume(id, 'new-intent')
    await env.engine.activeRun.promise
    assert.equal(clicked(env).length, 1)
    assert.equal(env.engine.snapshot().step, 1)
    assert.equal(env.model.requests.length >= 3, true)
  } finally { await env.engine.dispose() }
})

test('a rejected revision leaves a post-action review available for verification only', async () => {
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [2]), makeFrame(3, [3])],
    scripts: ['{"action":"click","x":23,"y":10}\n{"action":"finish","summary":"premature"}',
      { hang: true }, '{"action":"finish","summary":"observed"}'],
  })
  const e = env.engine
  try {
    const id = await pauseForRevision(env)
    assert.equal(e.snapshot().canRevise, false)
    assert.throws(() => e.resume(id, 'new-intent'), { statusCode: 409 })
    assert.equal(e.snapshot().canResume, true)
    assert.equal(env.model.requests.length, 2)
    e.resume(id)
    await e.activeRun.promise
    assert.equal(e.snapshot().summary, 'observed')
    assert.match(turnPrompt(env, 2), /只读复核/)
    assert.doesNotMatch(turnPrompt(env, 2), /new-intent/)
    assert.equal(clicked(env).length, 1)
  } finally { await e.dispose() }
})

test('changing mode, display or model routing permanently retires a checkpoint even after switching back', async () => {
  for (const kind of ['mode', 'layout', 'route', 'default']) {
    const route = { provider: 'acme', model: 'v1' }
    let layout = 'screen-one'
    const env = makeEnv({ scripts: [{ hang: true }], options: { settings: { streamingConsent: true }, displayKey: () => layout },
      overrides: { ctx: { agentDefaultModel: { currentSelection: () => route } } } })
    const e = env.engine
    try {
      const { runId } = e.startCommand('old-document')
      await waitFor(() => env.model.requests.length === 1)
      const run = e.activeRun
      assert.throws(() => e.applySettings({ mode: 'drive' }), { statusCode: 409 })
      await assert.rejects(e.updateSettings({ monitor: 1 }), { statusCode: 409 })
      e.pause(runId)
      await run.promise
      if (kind === 'mode') e.applySettings({ mode: 'guide' })
      if (kind === 'route') e.applySettings({ plannerFollowDefault: false, plannerProvider: 'acme', plannerModel: 'v1' })
      if (kind === 'layout') layout = 'screen-two'
      if (kind === 'default') route.model = 'v2'
      assert.equal(e.status().state.canResume, false)
      layout = 'screen-one'
      route.model = 'v1'
      e.applySettings({ mode: 'background', plannerFollowDefault: true })
      assert.throws(() => e.resume(runId, 'replace'), { statusCode: 409 })
      assert.equal(e.snapshot().canRevise, false)
      assert.equal(e.snapshot().transcript, '')
      assert.equal(e.getSettings().streamingConsent, false)
      assert.equal(env.model.requests.length, 1)
    } finally { await e.dispose() }
  }
})

test('changing DSH default invalidates memory and asks permission before sending another frame', async () => {
  const route = { provider: 'acme', model: 'first' }
  const env = makeEnv({ overrides: { ctx: { agentDefaultModel: { currentSelection: () => route } } } })
  const e = env.engine
  try {
    const { runId } = e.startCommand('old-context')
    await e.activeRun.promise
    route.model = 'second'
    assert.throws(() => e.followUp(runId, 'reuse'), { statusCode: 409 })
    assert.equal(e.snapshot().memoryCount, 0)
    assert.equal(e.snapshot().transcript, '')
    e.startCommand('fresh')
    const next = e.activeRun
    await waitFor(() => e.snapshot().confirm)
    assert.match(e.snapshot().confirm.question, /second/)
    assert.equal(env.images.length, 1)
    e.confirmAnswer(e.snapshot().confirm.id, true)
    await next.promise
    assert.equal(env.model.requests[1].model, 'second')
    assert.doesNotMatch(turnPrompt(env, 1), /old-context/)
  } finally { await e.dispose() }
})

test('layout changes with the same screen index block follow-ups before capture and require new consent', async () => {
  let key = 'layout-private-one'
  const env = makeEnv({ helperHandler(cmd) {
    if (cmd === 'ping') return { ok: true, screens: [{ width: 800, height: 600, displayKey: key }] }
  } })
  const e = env.engine
  try {
    const a = e.startCommand('first')
    await e.activeRun.promise
    key = 'layout-private-two'
    e.followUp(a.runId, 'old')
    await e.activeRun.promise
    assert.match(e.snapshot().error, /屏幕布局/)
    assert.equal(e.snapshot().memoryCount, 0)
    assert.equal(env.perception.calls.filter(x => x.cmd === 'start').length, 1)
    assert.doesNotMatch(JSON.stringify(e.status()), /layout-private/)
    e.startCommand('fresh')
    const run = e.activeRun
    await waitFor(() => e.snapshot().confirm)
    e.confirmAnswer(e.snapshot().confirm.id, false)
    await run.promise
    assert.equal(env.images.length, 1)
  } finally { await e.dispose() }
})

test('credential changes block commands until the update completes and remove the old context', async () => {
  const env = makeEnv()
  const e = env.engine
  const gate = deferred()
  try {
    const a = e.startCommand('previous')
    await e.activeRun.promise
    const saving = e.changeCredentials(() => gate.promise)
    assert.throws(() => e.followUp(a.runId, 'stale'), { statusCode: 409 })
    assert.throws(() => e.startCommand('during save'), { statusCode: 409 })
    await assert.rejects(e.changeCredentials(() => {}), { statusCode: 409 })
    gate.resolve()
    await saving
    assert.equal(e.snapshot().memoryCount, 0)
    assert.throws(() => e.inspectMemory(a.runId), { statusCode: 409 })
    assert.equal(env.images.length, 1)
  } finally { gate.resolve(); await e.dispose() }
})

test('cancel command requires matching paused task and never reaches the model', async () => {
  const env = makeEnv({ scripts: [{ hang: true }] })
  const e = env.engine
  try {
    assert.throws(() => e.startCommand('停止任务'), { statusCode: 409 })
    const { runId } = e.startCommand('检查预览')
    const run = e.activeRun
    await waitFor(() => env.model.requests.length === 1)
    e.pause(runId)
    await run.promise
    assert.throws(() => e.resume('wrong', '取消'), { statusCode: 409 })
    assert.ok(e.resume(runId, '取消').cancelled)
    assert.equal(e.snapshot().canResume, false)
    assert.equal(env.model.requests.length, 1)
  } finally { await e.dispose() }
})

test('add a requirement at a checkpoint without replaying the completed action or losing the budget', async () => {
  const env = makeEnv({ scripts: ['{"action":"move","x":12,"y":20,"plan":["过期步骤","旧复核"],"planStep":1}',
    { hang: true }, '{"action":"finish","summary":"复查完成"}'] })
  const e = env.engine
  try {
    const { runId } = e.startCommand('检查预览')
    const run = e.activeRun
    await waitFor(() => env.model.requests.length === 2)
    e.pause(runId)
    await run.promise
    for (const [text, kind] of [['','append'], ['X'.repeat(2000),'append'], ['内容','merge']]) {
      assert.throws(() => e.resume(runId, text, kind), { statusCode: 400 })
      assert.ok(e.snapshot().canRevise)
    }
    e.resume(runId, '只看标题', 'append')
    await e.activeRun.promise
    assert.match(turnPrompt(env, 2), /检查预览[\s\S]+只看标题/)
    assert.doesNotMatch(turnPrompt(env, 2), /过期步骤/)
    assert.equal(e.snapshot().step, 1)
  } finally { await e.dispose() }
})

test('a pre-dispatch failure discards the rest of the stream and replans on a fresh frame', async () => {
  const env = makeEnv({
    frames: [makeFrame(1, [1]), makeFrame(2, [2]), makeFrame(3, [3])],
    scripts: [
      '{"action":"click","x":3,"y":4}\n{"action":"type","text":"discard"}\n{"action":"finish","summary":"early"}',
      '{"action":"click","x":120,"y":40}',
      '{"action":"finish","summary":"verified"}',
    ],
    helperHandler(cmd, args) {
      if (cmd === 'click' && args.x === 3) return { ok: false, error: 'UIA_ACTION_UNSUPPORTED' }
    },
  })
  try {
    env.engine.startCommand('open the menu')
    await env.engine.activeRun.promise
    const state = env.engine.snapshot()
    assert.equal(state.summary, 'verified')
    assert.equal(state.retries, 1)
    assert.equal(state.step, 1)
    assert.equal(env.helper.calls.some(c => c.cmd === 'type'), false)
    assert.deepEqual(clicked(env).map(c => c.args.x), [3, 120])
    assert.match(turnPrompt(env, 1), /其他可见控件/)
    assert.deepEqual([...env.images[1].data], [2])
  } finally { await env.engine.dispose() }
})

test('proposing the blocked scroll again is stopped before the helper receives a second request', async () => {
  const env = makeEnv({
    scripts: ['{"action":"scroll","deltaY":-2}', '{"action":"scroll","deltaY":-10}'],
    helperHandler(cmd) {
      if (cmd === 'scroll') return { ok: false, error: 'UIA_SCROLL_BOUNDARY' }
    },
  })
  try {
    env.engine.startCommand('find the title')
    await env.engine.activeRun.promise
    assert.equal(env.model.requests.length, 2)
    assert.equal(env.helper.calls.filter(c => c.cmd === 'scroll').length, 1)
    assert.match(turnPrompt(env, 1), /滚动边界/)
    assert.match(env.engine.snapshot().error, /重复的失败操作/)
    assert.equal(env.engine.snapshot().step, 0)
  } finally { await env.engine.dispose() }
})

test('after a read-only field the model can choose another UIA input on an unchanged screen', async () => {
  let attempts = 0
  const env = makeEnv({
    frames: [makeFrame(1, [1]), makeFrame(2, [1]), makeFrame(3, [2])],
    scripts: [
      '{"action":"click","x":20,"y":40}', '{"action":"type","text":"example"}',
      '{"action":"click","x":150,"y":40}', '{"action":"type","text":"example"}',
      '{"action":"finish","summary":"verified"}',
    ],
    helperHandler(cmd) {
      if (cmd === 'click') return { ok: true, background: true, method: 'text-target' }
      if (cmd === 'type') return ++attempts === 1
        ? { ok: false, error: 'UIA_VALUE_UNAVAILABLE' }
        : { ok: true, background: true, method: 'value', verified: 'text-matched' }
    },
  })
  try {
    env.engine.startCommand('fill the editable field')
    await env.engine.activeRun.promise
    assert.match(turnPrompt(env, 2), /重新点击/)
    assert.doesNotMatch(turnPrompt(env, 2), /example/)
    assert.equal(env.engine.snapshot().step, 3)
    assert.equal(env.engine.snapshot().summary, 'verified')
    assert.equal(attempts, 2)
    assert.deepEqual(clicked(env).map(c => c.args.x), [20, 150])
  } finally { await env.engine.dispose() }
})

test('unsupported control cannot be reported as successful on the same frame', async () => {
  const env = makeEnv({
    scripts: ['{"action":"click","x":3,"y":4}', '{"action":"finish","summary":"done"}'],
    helperHandler(cmd) {
      if (cmd === 'click') return { ok: false, error: 'UIA_ACTION_UNSUPPORTED' }
    },
  })
  try {
    env.engine.startCommand('open the menu')
    await env.engine.activeRun.promise
    assert.match(env.engine.snapshot().error, /未成功执行/)
    assert.equal(clicked(env).length, 1)
  } finally { await env.engine.dispose() }
})

test('staged commands stop between goals, require separate consent and share their total budget', async () => {
  const env = makeEnv({ scripts: [
    '{"action":"move","x":3,"y":4}\n{"action":"finish","summary":"PRIVATE-RESULT"}',
    '{"action":"finish","summary":"final"}',
  ] })
  const consents = () => env.events.filter(e => e.type === 'confirm.request' && e.data.kind === 'consent')
  try {
    env.engine.startCommand('FIRST-GOAL\nSECOND-GOAL', { staged: true })
    const first = env.engine.activeRun
    await waitFor(() => consents().length === 1)
    assert.equal(env.model.requests.length, 0)
    env.engine.confirmAnswer(consents()[0].data.id, true)
    await first.promise
    const paused = env.engine.snapshot()
    assert.equal(paused.phase, 'paused')
    assert.equal(paused.canResume, true)
    assert.equal(paused.betweenStages, true)
    assert.deepEqual(paused.stage, { current: 2, total: 2 })
    assert.equal(env.model.requests.length, 1)
    assert.doesNotMatch(turnPrompt(env, 0), /SECOND-GOAL/)
    assert.equal(paused.memoryCount, 0)
    assert.throws(() => env.engine.resume(first.id, 'new\nextra'), /一行/)
    env.engine.resume(first.id, 'REVISED-GOAL')
    const second = env.engine.activeRun
    await waitFor(() => consents().length === 2)
    assert.equal(env.model.requests.length, 1)
    assert.equal(second.step, 1)
    assert.equal(second.turn, 1)
    assert.deepEqual(second.history, [])
    assert.deepEqual(second.context, [])
    assert.equal(second.retarget, true)
    env.engine.confirmAnswer(consents()[1].data.id, true)
    await second.promise
    const log = env.engine.taskHistory({ history: 'list' })
    assert.equal(log.items.length, 1)
    assert.deepEqual(log.items[0].timeline.map(item => item.action), ['move'])
    assert.equal(log.items[0].turns, 2)
    assert.doesNotMatch(JSON.stringify(log), /PRIVATE-RESULT|GOAL/)
    assert.match(turnPrompt(env, 1), /REVISED-GOAL/)
    assert.doesNotMatch(turnPrompt(env, 1), /FIRST-GOAL|SECOND-GOAL|PRIVATE-RESULT/)
    assert.equal(env.engine.snapshot().summary, 'final')
    assert.equal(env.engine.snapshot().turn, 2)
    assert.equal(env.engine.snapshot().canResume, false)
  } finally { await env.engine.dispose() }
})

test('staged tasks cannot create a fresh quota after the final allowed turn', async () => {
  const env = makeEnv({ options: { maxTurns: 1 } })
  try {
    env.engine.startCommand('First\nSecond', { staged: true })
    const run = env.engine.activeRun
    await waitFor(() => env.events.some(e => e.type === 'confirm.request'))
    const consent = env.events.find(e => e.type === 'confirm.request')
    env.engine.confirmAnswer(consent.data.id, true)
    await run.promise
    assert.equal(env.engine.snapshot().canResume, false)
    assert.equal(env.model.requests.length, 1)
    assert.match(env.engine.snapshot().error, /总轮次或动作上限/)
  } finally { await env.engine.dispose() }
})

test('a changed route, execution mode or display invalidates a staged handoff before the next model call', async () => {
  for (const change of ['route', 'mode', 'layout']) {
    const route = { provider: 'acme', model: 'v1' }
    let layout = 'one'
    const env = makeEnv({
      options: { displayKey: () => layout },
      overrides: { ctx: { agentDefaultModel: { currentSelection: () => route } } },
    })
    try {
      env.engine.startCommand('first\nsecond', { staged: true })
      const run = env.engine.activeRun
      await waitFor(() => env.events.some(e => e.type === 'confirm.request'))
      env.engine.confirmAnswer(env.events.find(e => e.type === 'confirm.request').data.id, true)
      await run.promise
      assert.equal(env.engine.snapshot().canResume, true)
      if (change === 'mode') env.engine.applySettings({ mode: 'guide' })
      if (change === 'route') route.model = 'v2'
      if (change === 'layout') layout = 'two'
      assert.throws(() => env.engine.resume(run.id), { statusCode: 409 })
      assert.equal(env.engine.snapshot().canResume, false)
      assert.equal(env.model.requests.length, 1)
    } finally { await env.engine.dispose() }
  }
})

test('an app named in a prior stage grants no app launch permission in the next one', async () => {
  const env = makeEnv({ scripts: [
    '{"action":"finish","summary":"first done"}',
    '{"action":"open_app","app":"notepad"}',
  ] })
  try {
    const { runId } = env.engine.startCommand('查看记事本\n检查当前窗口', { staged: true })
    for (let i = 0; i < 2; i++) {
      if (i) env.engine.resume(runId)
      const run = env.engine.activeRun
      const consent = () => env.events.filter(e => e.type === 'confirm.request')[i]
      await waitFor(consent)
      env.engine.confirmAnswer(consent().data.id, true)
      await run.promise
    }
    assert.match(env.engine.snapshot().error, /明确要打开或切换的应用/)
    assert.equal(env.helper.calls.some(c => c.cmd === 'app.activate'), false)
    assert.equal(env.engine.snapshot().canResume, false)
  } finally { await env.engine.dispose() }
})

test('manual handoff requires new consent, compares the foreground and keeps notes outside the goal', async () => {
  for (const change of ['same', 'picture', 'window']) {
    const frames = [makeFrame(1), { ...makeFrame(2, change === 'picture' ? [9] : undefined),
      ...(change === 'window' ? { foregroundHwnd: 555 } : {}) }]
    const env = makeEnv({ frames,
      helperHandler(cmd) { if (cmd === 'window.current') return { ok: true, hwnd: 555 } },
      scripts: [{ hang: true }, '{"action":"finish","summary":"已复核"}'] })
    const e = env.engine
    try {
      const { runId } = e.startCommand('检查预览')
      const first = e.activeRun
      await waitFor(() => env.model.requests.length === 1)
      e.pause(runId)
      await first.promise
      frames.shift() // start() reads the first available frame on each capture session.
      assert.ok(e.snapshot().canHandoff)
      assert.throws(() => e.resume(runId, 'x'.repeat(361), 'handoff'), { statusCode: 400 })
      const next = e.resume(runId, '我已经切换到记事本', 'handoff')
      const active = e.activeRun
      await waitFor(() => env.events.some(ev => ev.type === 'confirm.request'))
      assert.equal(env.model.requests.length, 1)
      e.confirmAnswer(env.events.find(ev => ev.type === 'confirm.request').data.id, true)
      await active.promise
      assert.match(turnPrompt(env, 1), /我已经切换到记事本/)
      assert.match(turnPrompt(env, 1), change === 'window' ? /前台窗口已切换/ : change === 'same' ? /画面未变化/ : /当前窗口画面已变化/)
      assert.equal(e.inspectMemory(next.runId).turns[0].goal, '检查预览')
      assert.equal(e.snapshot().transcript, '检查预览')
    } finally { await e.dispose() }
  }
})

test('task archive returns an inert draft, strips content, and supports deletion', async () => {
  const env = makeEnv({ scripts: ['{"action":"finish","summary":"PRIVATE-RESULT"}','{"action":"finish","summary":"PRIVATE-REPLY"}'] })
  const e = env.engine
  try {
    const { runId } = e.startCommand('打开记事本')
    assert.throws(() => e.taskHistory({ history: 'list' }), { statusCode: 409 })
    await e.activeRun.promise
    const rows = e.taskHistory({ history: 'list' })
    assert.equal(rows.items.length, 1)
    const id = rows.items[0].id
    assert.equal(e.taskHistory({ history: 'draft', id }).draft, '打开记事本')
    assert.equal(env.model.requests.length, 1)
    e.followUp(runId, '打开记事本')
    await e.activeRun.promise
    const again = e.taskHistory({ history: 'list' })
    assert.equal(again.items[0].goal, '')
    assert.doesNotMatch(JSON.stringify(again), /PRIVATE/)
    assert.equal(e.taskHistory({ history: 'remove', id }).total, 1)
    assert.equal(e.taskHistory({ history: 'clear' }).total, 0)
    assert.throws(() => e.taskHistory({ history: 'persistent', enabled: 'true' }), { statusCode: 400 })
  } finally { await e.dispose() }
})

test('an attachment abort outside the task signal is a first-turn error, not a normal stop', async () => {
  const env = makeEnv({ overrides: { ctx: { attachments: { async saveImage() {
    throw new DOMException('interrupted', 'AbortError')
  } } } } })
  try {
    env.engine.startCommand('inspect the page')
    const run = env.engine.activeRun
    await run.promise
    const s = env.engine.snapshot()
    assert.deepEqual([run.controller.signal.aborted, s.usage.requests, s.turn, s.phase, s.memoryCount],
      [false, 0, 1, 'error', 0])
  } finally { await env.engine.dispose() }
})

test('a foreground check aborted independently must not put an unverified finish into memory', async () => {
  const env = makeEnv({
    frames: [{ ...makeFrame(1), foregroundHwnd: 42 }],
    helperHandler(cmd) {
      if (cmd === 'window.current') throw new DOMException('check interrupted', 'AbortError')
    },
    scripts: ['{"action":"finish","summary":"unverified"}']
  })
  try {
    env.engine.startCommand('inspect the page')
    const run = env.engine.activeRun
    await run.promise
    const s = env.engine.snapshot()
    assert.deepEqual([run.controller.signal.aborted, s.usage.requests, s.phase, s.memoryCount, env.events.some(x=>x.type==='answer')],
      [false, 1, 'error', 0, false])
  } finally { await env.engine.dispose() }
})

test('a first-turn pause prevents even a late provider response from executing a click', async () => {
  const gate = deferred(), entered = deferred()
  const env = makeEnv({ scripts: [async function* () {
    entered.resolve()
    await gate.promise
    yield { type: 'text-delta', text: '{"action":"click","x":10,"y":20}' }
  }] })
  try {
    env.engine.startCommand('click it')
    const run = env.engine.activeRun
    await entered.promise
    env.engine.pause(run.id)
    gate.resolve()
    await run.promise
    assert.equal(env.engine.snapshot().phase, 'paused')
    assert.equal(env.helper.calls.filter(c=>c.cmd==='click').length, 0)
    env.engine.stop()
    assert.equal(env.engine.snapshot().canResume, false)
  } finally { gate.resolve(); await env.engine.dispose() }
})

test('a timeout while reviewing a previous click never confirms or repeats it', async () => {
  for (const interrupted of [ {finish:{kind:'aborted'}}, async function* () { throw new DOMException('timeout', 'TimeoutError') } ]) {
    const env = makeEnv({
      frames: [makeFrame(1), makeFrame(2, [5,6])],
      scripts: ['{"action":"click","x":10,"y":20}\n{"action":"finish","summary":"old"}', interrupted],
      options: { maxTurns: 2, retryDelayMs: 1 }
    })
    try {
      env.engine.startCommand('click and verify')
      await env.engine.activeRun.promise
      const s = env.engine.snapshot()
      assert.deepEqual([s.usage.requests,s.phase,s.memoryCount,s.reviews,env.events.some(x=>x.type==='answer'),env.helper.calls.filter(c=>c.cmd==='click').length],
        [2, 'error', 0, 1, false, 1])
    } finally { await env.engine.dispose() }
  }
})

test('speech onset interrupts before transcription and a reviewed correction resumes exactly once', async () => {
  const started = deferred(), late = deferred()
  const { engine, helper, model } = makeEnv({ scripts: [async function* () {
    started.resolve()
    await late.promise
    yield { type: 'text-delta', text: '{"action":"click","x":33,"y":14}' }
  }] })
  try {
    const { runId } = engine.startCommand('查看页面')
    await started.promise
    const run = engine.activeRun
    const token = engine.beginSpeech()
    assert.equal(token.interrupted, true)
    assert.equal(run.controller.signal.aborted, true)
    const final = engine.finishSpeech(token, '补充要求，只看标题')
    late.resolve()
    const draft = await final
    assert.deepEqual(draft, { kind: 'draft', revision: 'append', text: '只看标题', runId })
    assert.equal((await engine.finishSpeech(token, '停止')).kind, 'ignored')
    assert.equal(engine.snapshot().canRevise, true)
    assert.equal(engine.snapshot().speechPaused, true)
    assert.equal(model.requests.length, 1)
    assert.equal(helper.calls.some(c => c.cmd === 'click'), false)
    for (const input of ['暂停一下', '继续。', 'resume']) {
      assert.equal((await engine.finishSpeech(engine.beginSpeech(), input)).kind, 'notice')
      assert.equal(engine.activeRun, null)
    }
    for (const [input, revision, text] of [['改为：看菜单', 'replace', '看菜单'], ['交接，我已点击', 'handoff', '我已点击'],
      ['不会停止工作', 'append', '不会停止工作']]) {
      assert.deepEqual(await engine.finishSpeech(engine.beginSpeech(), input), { kind: 'draft', revision, text, runId })
    }
    const stale = engine.beginSpeech()
    engine.resume(runId, draft.text, draft.revision)
    const resumed = engine.activeRun
    assert.match(resumed.command, /查看页面[\s\S]*只看标题/)
    assert.equal((await engine.finishSpeech(stale, '急停')).kind, 'ignored')
    await resumed.promise
    assert.equal(engine.snapshot().speechPaused, false)
    assert.equal(model.requests.length, 2)
  } finally { late.resolve(); await engine.dispose() }
})

test('speech cannot approve consent or be replayed as an unrelated new task', async () => {
  const { engine, perception, events } = makeEnv({ options: { settings: { streamingConsent: false } } })
  try {
    engine.startCommand('查看页面')
    const run = engine.activeRun
    await waitFor(() => engine.snapshot().confirm?.id)
    for (const input of ['同意', '继续', 'yes']) {
      assert.equal((await engine.finishSpeech(engine.beginSpeech(), input)).kind, 'ignored')
      assert.ok(engine.snapshot().confirm)
      assert.equal(run.controller.signal.aborted, false)
    }
    assert.equal((await engine.finishSpeech(engine.beginSpeech(), '停止任务！')).kind, 'stop')
    await run.promise
    assert.equal(perception.calls.length, 0)
    assert.equal(events.filter(e => e.type === 'voice.shutdown').length, 1)
    assert.equal(engine.snapshot().canResume, false)
  } finally { await engine.dispose() }
})

test('speech discards superseded, cancelled, stopped and reconfigured turns before any capture', async () => {
  const { engine, model } = makeEnv()
  try {
    const old = engine.beginSpeech()
    const fresh = engine.beginSpeech()
    assert.equal((await engine.finishSpeech(old, 'do not run')).kind, 'ignored')
    const controller = new AbortController()
    controller.abort()
    assert.equal((await engine.finishSpeech(fresh, 'not now', controller.signal)).kind, 'ignored')
    const delayed = engine.beginSpeech()
    engine.stop()
    assert.equal((await engine.finishSpeech(delayed, 'start')).kind, 'ignored')
    const switched = engine.beginSpeech()
    engine.applySettings({ ...engine.getSettings(), monitor: 1 })
    assert.equal((await engine.finishSpeech(switched, 'start')).kind, 'ignored')
    assert.equal((await engine.finishSpeech(engine.beginSpeech(), '继续')).kind, 'notice')
    assert.equal(model.requests.length, 0)
    engine.applySettings({ ...engine.getSettings(), monitor: 0 })
    const next = await engine.finishSpeech(engine.beginSpeech(), '查看标题')
    assert.equal(next.kind, 'started')
    await waitFor(() => engine.snapshot().confirm?.id)
    assert.equal(model.requests.length, 0)
    engine.confirmAnswer(engine.snapshot().confirm.id, true)
    await engine.activeRun.promise
    assert.equal(model.requests.length, 1)
  } finally { await engine.dispose() }
})

test('idle speech review never launches a model or drops the start of the dictated goal', async () => {
  const { engine, model, perception, events } = makeEnv()
  try {
    const token = engine.beginSpeech({ reviewFirst: true })
    assert.deepEqual(await engine.finishSpeech(token, '补充表格的备注栏'),
      { kind: 'draft', runId: null, revision: 'new', text: '补充表格的备注栏' })
    assert.deepEqual(await engine.finishSpeech(token, 'repeat'), { kind: 'ignored' })
    for (const phrase of ['请暂停一下', 'yes', '确认', '不允许', '继续', '停止任务']) {
      assert.equal((await engine.finishSpeech(engine.beginSpeech(), phrase)).kind, 'notice')
    }
    const stale = engine.beginSpeech()
    const controller = new AbortController()
    controller.abort()
    assert.equal((await engine.finishSpeech(stale, '取消后不能重发', controller.signal)).kind, 'ignored')
    assert.equal((await engine.finishSpeech(stale, '取消后不能重发')).kind, 'ignored')
    assert.equal(engine.activeRun, null)
    assert.equal(model.requests.length + perception.calls.length, 0)
    assert.doesNotMatch(JSON.stringify(events), /备注栏|取消后不能重发/)
  } finally { await engine.dispose() }
})

test('duplicate recognition cannot cancel an interrupted run while its first correction is pending', async () => {
  const gate = deferred(), entered = deferred()
  const { engine } = makeEnv({ scripts: [async function* () {
    entered.resolve()
    await gate.promise
    yield { type: 'text-delta', text: '{"action":"finish","summary":"late"}' }
  }] })
  try {
    const { runId } = engine.startCommand('查看标题')
    await entered.promise
    const ticket = engine.beginSpeech()
    const accepted = engine.finishSpeech(ticket, '改为，核对折扣')
    assert.deepEqual(await engine.finishSpeech(ticket, '停止任务'), { kind: 'ignored' })
    gate.resolve()
    assert.deepEqual(await accepted, { kind: 'draft', runId, revision: 'replace', text: '核对折扣' })
    assert.equal(engine.snapshot().canResume, true)
  } finally { gate.resolve(); await engine.dispose() }
})

async function approveTeam(env, command = '检查窗口') {
  env.engine.startCommand(command)
  const run = env.engine.activeRun
  await waitFor(() => env.events.some(e => e.type === 'confirm.request'))
  const consent = env.events.find(e => e.type === 'confirm.request').data
  assert.equal(consent.kind, 'consent')
  assert.equal(env.model.requests.length, 0)
  env.engine.confirmAnswer(consent.id, true)
  await run.promise
  return consent
}

test('review role uses its own model only for the read-only post-action frame', async () => {
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [5, 6, 7])],
    options: { settings: { streamingConsent: true, reviewModel: 'review-A' } },
    scripts: ['{"action":"click","x":10,"y":20}\n{"action":"finish","summary":"first"}', '{"action":"finish","summary":"checked"}'],
  })
  try {
    const consent = await approveTeam(env)
    assert.match(consent.question, /review-A/)
    assert.deepEqual(env.model.requests.map(r => r.model), ['fake-vision', 'review-A'])
    assert.equal(env.engine.snapshot().summary, 'checked')
    env.engine.applySettings({ reviewModel: 'review-B' })
    assert.equal(env.engine.snapshot().memoryCount, 0)
  } finally { await env.engine.dispose() }
})

test('fast routing distinguishes short queries from multi-step goals without changing providers', async () => {
  for (const [routeMode, command, expected] of [
    ['auto', '读取标题', 'small'], ['auto', '读取标题然后打开记事本', 'fake-vision'],
    ['auto', 'Read this and type it', 'fake-vision'], ['fast', '打开表单', 'small'],
    ['economy', '查看窗口', 'small'], ['auto', 'Show Title', 'small'],
  ]) {
    const env = makeEnv({ options: { settings: { routeMode, fastModel: 'small' } } })
    try {
      await approveTeam(env, command)
      assert.equal(env.model.requests[0].model, expected, command)
      assert.equal(env.model.requests[0].provider, 'fake-provider')
    } finally { await env.engine.dispose() }
  }
})

test('local lock rejects DSH before capture even with historical approval', async () => {
  const env = makeEnv({ options: { settings: { localOnly: true, streamingConsent: true } } })
  try {
    env.engine.startCommand('read')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().phase, 'error')
    assert.equal(env.model.requests.length + env.perception.calls.length, 0)
  } finally { await env.engine.dispose() }
})

test('same-provider failover only handles transient errors before action delivery', async () => {
  for (const [failure, retry] of [[{ status: 503 }, true], [{ code: 'AUTH' }, false],
    [{ code: 'QUOTA', status: 429 }, false], [{ status: 403 }, false]]) {
    const env = makeEnv({ options: { settings: { backupModel: 'spare' }, retryDelayMs: 1 },
      scripts: [{ finish: { kind: 'error', failure } }, '{"action":"finish","summary":"ok"}'] })
    try {
      await approveTeam(env)
      assert.deepEqual(env.model.requests.map(r => r.model), retry ? ['fake-vision', 'spare'] : ['fake-vision'])
      assert.equal(env.engine.snapshot().phase, retry ? 'done' : 'error')
    } finally { await env.engine.dispose() }
  }
})

test('economy reuses a static wait attachment and stops before a third idle request', async () => {
  const env = makeEnv({ options: { settings: { routeMode: 'economy', streamingConsent: true } },
    scripts: Array(4).fill('{"action":"wait","ms":10}') })
  try {
    env.engine.startCommand('wait')
    await env.engine.activeRun.promise
    assert.equal(env.model.requests.length, 2)
    assert.equal(env.images.length, 1)
    assert.match(env.engine.snapshot().message, /连续等待/)
  } finally { await env.engine.dispose() }
})

test('economy observes changed content during a wait and supplies a fresh attachment', async () => {
  const env = makeEnv({ options: { settings: { routeMode: 'economy', streamingConsent: true } },
    frames: [makeFrame(1), makeFrame(2, [7, 8, 9])],
    scripts: ['{"action":"wait","ms":10}', '{"action":"finish","summary":"changed"}'] })
  try {
    env.engine.startCommand('wait')
    await env.engine.activeRun.promise
    assert.equal(env.images.length, 2)
    assert.equal(env.engine.snapshot().summary, 'changed')
  } finally { await env.engine.dispose() }
})

test('request and cost budgets stop before the next inference even without a usage report', async () => {
  const reported = async function* () {
    yield { type: 'text-delta', text: '{"action":"wait","ms":30}' }
    yield { type: 'usage', usage: { inputTokens: 950, outputTokens: 50 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  for (const [settings, script, msg] of [
    [{ callLimit: 1 }, reported, /请求上限/],
    [{ costLimit: 1, priceRate: 1000 }, reported, /费用阈值/],
    [{ tokenLimit: 999 }, reported, /Token 阈值/],
    [{ tokenLimit: 999 }, '{"action":"wait","ms":20}', /未报告完整用量/],
  ]) {
    const env = makeEnv({ options: { settings: { streamingConsent: true, ...settings } }, scripts: [script] })
    try {
      env.engine.startCommand('wait')
      await env.engine.activeRun.promise
      assert.equal(env.model.requests.length, 1)
      assert.match(env.engine.snapshot().message, msg)
    } finally { await env.engine.dispose() }
  }
})

test('first nonempty delta is timed per model request', async () => {
  const env = makeEnv({ scripts: [async function* () {
    yield { type: 'text-delta', text: ' ' }
    yield { type: 'text-delta', text: '{"action":"finish","summary":"ok"}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }] })
  try {
    env.engine.startCommand('check')
    await env.engine.activeRun.promise
    assert.ok(Number.isInteger(env.engine.snapshot().firstDeltaMs))
    assert.equal(env.engine.snapshot().summary, 'ok')
  } finally { await env.engine.dispose() }
})

test('precise routing withholds the primary answer and the reviewer cannot issue writes', async () => {
  for (const write of [false, true]) {
    const env = makeEnv({ options: { settings: { routeMode: 'precise', reviewModel: 'peer' } },
      scripts: ['{"action":"finish","summary":"untrusted-primary"}',
        write ? '{"action":"click","x":10,"y":20}' : '{"action":"finish","summary":"corrected"}'] })
    try {
      await approveTeam(env)
      assert.deepEqual(env.model.requests.map(r => r.model), ['fake-vision', 'peer'])
      assert.doesNotMatch(turnPrompt(env, 1), /untrusted-primary/)
      assert.equal(env.helper.calls.some(c => c.cmd === 'click'), false)
      assert.equal(env.engine.snapshot().phase, write ? 'error' : 'done')
      if (!write) assert.equal(env.engine.snapshot().summary, 'corrected')
    } finally { await env.engine.dispose() }
  }
})

test('precise strategy fails closed on duplicate reviewer IDs before screen capture', async () => {
  const env = makeEnv({ options: { settings: { routeMode: 'precise', reviewModel: 'fake-vision' } } })
  try {
    env.engine.startCommand('read')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().phase, 'error')
    assert.equal(env.perception.calls.length, 0)
  } finally { await env.engine.dispose() }
})

test('fifty independent mixed routing runs do not reuse budgets or execute unapproved writes', async () => {
  for (let i = 0; i < 50; i++) {
    const routeMode = ['precise', 'standard', 'auto', 'fast', 'economy'][i % 5]
    const settings = { routeMode, callLimit: 2, fastModel: 'small', reviewModel: 'reviewer' }
    const env = makeEnv({ options: { settings } })
    try {
      await approveTeam(env, '查看窗口')
      const result = env.engine.snapshot()
      assert.equal(result.phase, 'done')
      assert.equal(result.usage.requests, routeMode === 'precise' ? 2 : 1)
      assert.equal(result.activeModel, routeMode === 'precise' ? 'reviewer' : routeMode === 'standard' ? 'fake-vision' : 'small')
      assert.equal(result.step, 0)
    } finally { await env.engine.dispose() }
  }
})

test('a transient error consumes the request budget before failover', async () => {
  const env = makeEnv({ options: { retryDelayMs: 1, settings: { callLimit: 1, backupModel: 'spare' } },
    scripts: [{ finish: { kind: 'error', failure: { status: 503 } } }] })
  try {
    await approveTeam(env)
    assert.equal(env.model.requests.length, 1)
    assert.match(env.engine.snapshot().message, /请求上限/)
  } finally { await env.engine.dispose() }
})

test('fast background typing pairs only a virtual edit with its exact current UIA identity', async () => {
  for (const swapped of [false, true]) {
    const env = makeEnv({
      options: { settings: { streamingConsent: true, routeMode: 'fast', mode: 'background' } },
      frames: [{ ...makeFrame(1), foregroundHwnd: 81 }, makeFrame(2, [5])],
      scripts: ['{"action":"click","x":23,"y":10}\n{"action":"type","text":"demo"}\n{"action":"click","x":44,"y":12}', '{"action":"ask_user","question":"check"}'],
      helperHandler(cmd, args) {
        if (cmd === 'window.current') return { ok: true, hwnd: 81 }
        if (cmd === 'uia.info') return { ...withControl({ role: 'ControlType.Edit', runtimeId: swapped && args.backgroundText ? 'other' : 'id' }), targetRef: args.backgroundText ? 'edit' : 'point' }
        if (cmd === 'click') return { ok: true, background: true, method: 'text-target' }
        if (cmd === 'type') return { ok: true, background: true, method: 'value', verified: 'text-matched' }
      },
    })
    try {
      env.engine.startCommand('填写 demo')
      await env.engine.activeRun.promise
      assert.equal(clicked(env).length, 1)
      assert.deepEqual(env.helper.calls.filter(c => c.cmd === 'type').map(c => c.args.targetRef), swapped ? [] : ['edit'])
      if (swapped) assert.match(env.engine.snapshot().error, /控件已变化/)
      assert.equal(env.model.requests.length, swapped ? 1 : 2)
    } finally { await env.engine.dispose() }
  }
})

test('partial speech can mark a screen region but cannot click or confirm', async () => {
  const env = makeEnv()
  const { engine, perception, helper } = env
  try {
    perception.frameSize = [1200, 800]
    assert.equal(engine.speechMarker('点击右上角'), false)
    assert.equal(engine.speechMarker('先标出右上角，然后'), true)
    assert.equal(engine.speechMarker('标出中央', engine.beginSpeech()), false)
    assert.deepEqual(helper.calls.filter(c => c.cmd === 'overlay.show').map(c => [c.args.x, c.args.y]), [[1080, 80]])
    assert.equal(clicked(env).length, 0)
    assert.equal(env.model.requests.length, 0)
  } finally { await engine.dispose() }
})

test('a speech edit settles before an uncooperative gateway returns its next delta', { timeout: 3000 }, async () => {
  const ready = deferred(), late = deferred(), closed = deferred()
  const env = makeEnv({ scripts: [async function* () {
    ready.resolve()
    try {
      await late.promise
      yield { type: 'text-delta', text: '{"action":"click","x":33,"y":14}' }
    } finally { closed.resolve() }
  }] })
  try {
    const { runId } = env.engine.startCommand('查看页面')
    await ready.promise
    const token = env.engine.beginSpeech()
    const edit = await env.engine.finishSpeech(token, '先停一下，把任务改成核对金额')
    assert.deepEqual(edit, { kind: 'draft', revision: 'replace', text: '核对金额', runId })
    assert.equal(env.engine.snapshot().canResume, true)
    late.resolve()
    await closed.promise
    assert.equal(clicked(env).length, 0)
  } finally { late.resolve(); await env.engine.dispose() }
})

test('a popup during enumeration discards the old screen and only the clipped row is targeted', async () => {
  let scans = 0
  const env = makeEnv({
    options: { settings: { streamingConsent: true, controlHints: true } },
    frames: [1, 2, 3].map(i => ({ ...makeFrame(i, [i]), foregroundHwnd: 81 })),
    scripts: ['{"action":"click","controlId":"t2-1"}', '{"action":"finish","summary":"ok"}'],
    helperHandler(cmd) {
      if (cmd === 'uia.controls') return { ok: true, origin: { x: -800, y: -400 }, hwnd: 81,
        dialog: ++scans === 1 ? { id: 'new' } : null,
        controls: [{ ...demoControl, visibleBox: { x: -785, y: -395, width: 10, height: 8 } }] }
      if (cmd === 'window.current') return { ok: true, hwnd: 81 }
      if (cmd === 'uia.info') return demoControl
    },
  })
  try {
    env.engine.startCommand('检查表格')
    await env.engine.activeRun.promise
    assert.deepEqual(clicked(env).map(c => [c.args.x, c.args.y]), [[20, 9]])
    assert.equal(env.images.length, 2)
    assert.doesNotMatch(turnPrompt(env, 0), /PRIVATE-/)
  } finally { await env.engine.dispose() }
})

test('guide follows a moving control without clicking or exposing its identity', async () => {
  let scans = 0
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [8])],
    scripts: ['{"action":"click","controlId":"t1-1"}'],
    options: { mode: 'guide', settings: { streamingConsent: true, mode: 'guide', controlHints: true } },
    helperHandler(cmd) {
      if (cmd === 'uia.info') return demoControl
      if (cmd === 'uia.controls') return { ok: true, hwnd: 81, origin: { x: -800, y: -400 },
        controls: [withControl({ bounds: { ...demoControl.element.bounds, x: ++scans === 1 ? -785 : -765 } })] }
    },
  })
  try {
    env.engine.startCommand('标出按钮')
    await waitFor(() => env.helper.calls.some(c => c.cmd === 'overlay.show' && c.args.x === 50), { timeoutMs: 4000 })
    const markers = () => env.helper.calls.filter(c => c.cmd === 'overlay.show' && c.args.x === 50)
    assert.equal(markers()[0].args.toX, 30)
    assert.match(markers()[0].args.label,/目标已向右移动/)
    await waitFor(() => markers().length > 1, { timeoutMs: 4000 })
    assert.equal(markers().at(-1).args.toX, undefined)
    assert.doesNotMatch(markers().at(-1).args.label,/目标已向/)
    assert.equal(clicked(env).length, 0)
    assert.equal(env.model.requests.length, 1)
    assert.doesNotMatch(JSON.stringify(env.events), /PRIVATE-ID/)
    env.engine.confirmAnswer(env.engine.snapshot().confirm.id, true)
    await env.engine.activeRun.promise
  } finally { await env.engine.dispose() }
})

test('first action excludes virtual selections and resets on a new task', async () => {
  const env = makeEnv({
    frames: [makeFrame(1), makeFrame(2, [3]), makeFrame(3, [4])],
    scripts: ['{"action":"click","x":23,"y":10}', '{"action":"type","text":"example"}',
      '{"action":"finish","summary":"verified"}', '{"action":"finish","summary":"read"}'],
    helperHandler(cmd, args) {
      if (cmd === 'uia.info') return { ...withControl({ role: 'ControlType.Edit' }), targetRef: args.backgroundText ? 'edit' : 'point' }
      if (cmd === 'click') return { ok: true, background: true, method: 'text-target' }
      if (cmd === 'type') {
        assert.equal(env.engine.snapshot().firstActionMs, null)
        return { ok: true, background: true, method: 'value', verified: 'text-matched' }
      }
    },
  })
  try {
    env.engine.startCommand('fill')
    await env.engine.activeRun.promise
    assert.ok(Number.isInteger(env.engine.snapshot().firstActionMs))
    env.engine.startCommand('read')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().firstActionMs, null)
  } finally { await env.engine.dispose() }
})

test('simulated takeover pauses a slow stream before any stale click', { timeout: 20000 }, async t => {
  const samples = []
  const count = process.env.PILOT_TAKEOVER_BENCH === '1' ? 40 : 3
  for (let i = 0; i < count; i++) {
    let input = false
    const ready = deferred(), pending = deferred(), complete = deferred()
    const env = makeEnv({
      options: { settings: { streamingConsent: true, physicalInputInterrupt: true } },
      helperHandler(cmd) {
        if (cmd === 'poll') return { ok: true, pressed: false, userInput: input }
      },
      scripts: [async function* () {
        ready.resolve()
        try {
          await pending.promise
          yield { type: 'text-delta', text: '{"action":"click","x":1,"y":1}' }
        } finally { complete.resolve() }
      }],
    })
    try {
      env.engine.startCommand('检查任务状态')
      const run = env.engine.activeRun
      await ready.promise
      await new Promise(resolve => setTimeout(resolve, (i * 17) % 75))
      const start = performance.now()
      input = true
      await run.promise
      samples.push(Math.round(performance.now() - start))
      assert.equal(env.engine.snapshot().canResume, true)
      pending.resolve()
      await complete.promise
      assert.equal(clicked(env).length, 0)
      assert.equal(env.images.length, 1)
      assert.equal(env.model.requests.length, 1)
    } finally { pending.resolve(); await env.engine.dispose() }
  }
  samples.sort((a, b) => a - b)
  const percentile = n => samples[Math.ceil(n * count) - 1]
  t.diagnostic('Simulated input to pause in ms, n=' + count + ', p50=' + percentile(.5) + ', p95=' + percentile(.95))
})

test('voice and typing share guide handoff cues without authorizing input', async () => {
  for (const voice of [true, false]) {
    const env = makeEnv({ frames: [makeFrame(1), makeFrame(2, [8])],
      scripts: ['{"action":"click","x":10,"y":20}\n'], options: { mode: 'guide' } })
    const e = env.engine
    try {
      assert.equal(e.snapshot().nextCue, '')
      if (voice) await e.finishSpeech(e.beginSpeech(), '标出按钮')
      else e.startCommand('标出按钮')
      await waitFor(() => e.snapshot().confirm?.kind === 'guide')
      assert.match(e.snapshot().nextCue, /手动确认复查/)
      const id = e.snapshot().confirm.id
      await e.finishSpeech(e.beginSpeech(), '同意')
      assert.equal(e.snapshot().confirm.id, id)
      e.confirmAnswer(id, true)
      await e.activeRun.promise
      assert.equal(e.snapshot().nextCue, '')
      assert.equal(env.helper.calls.some(c => c.cmd === 'click'), false)
    } finally { await e.dispose() }
  }
})

test('local reviewer requires separate approval and only receives the read-only frame without credentials', async () => {
  for (const service of ['ollama', 'lmstudio', 'deny']) {
    const calls = []
    const env = makeEnv({ scripts: ['{"action":"finish","summary":"initial"}'], options: {
      settings: { streamingConsent: true, reviewModel: 'peer', reviewService: service === 'deny' ? 'ollama' : service, routeMode: 'precise' },
      fetchImpl: async (url, init) => {
        calls.push([String(url), new Headers(init.headers), JSON.parse(init.body)])
        return Response.json({ choices: [{ message: { content: '{"action":"finish","summary":"checked"}' } }] })
      },
    } })
    const e = env.engine
    try {
      e.startCommand('检查窗口')
      const run = e.activeRun
      await waitFor(() => e.snapshot().confirm)
      const first = e.snapshot().confirm
      e.confirmAnswer(first.id, true)
      await waitFor(() => e.snapshot().confirm && e.snapshot().confirm.id !== first.id)
      assert.match(e.snapshot().confirm.question, /127\.0\.0\.1/)
      assert.equal(env.model.requests.length, 0)
      e.confirmAnswer(e.snapshot().confirm.id, service !== 'deny')
      await run.promise
      assert.equal(calls.length, service === 'deny' ? 0 : 1)
      assert.equal(env.model.requests.length, calls.length)
      if (calls.length) {
        const [url, headers, body] = calls[0]
        assert.equal(url, 'http://127.0.0.1:' + (service === 'ollama' ? 11434 : 1234) + '/v1/chat/completions')
        assert.equal(headers.has('authorization'), false)
        assert.equal(body.model, 'peer')
        assert.equal(e.snapshot().summary, 'checked')
        e.applySettings({ reviewService: 'primary' })
        assert.equal(e.snapshot().memoryCount, 0)
      }
    } finally { await e.dispose() }
  }
})

test('a layout fault during inference invalidates the queued click and screen consent', async () => {
  const env = makeEnv({ scripts: [async function* () {
    env.perception.layoutError = new Error('changed')
    yield { type: 'text-delta', text: '{"action":"click","x":10,"y":20}\n' }
  }] })
  try {
    env.engine.startCommand('检查窗口')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().phase, 'error')
    assert.equal(env.engine.getSettings().streamingConsent, false)
    assert.equal(env.engine.snapshot().canResume, false)
    assert.equal(env.helper.calls.some(c => c.cmd === 'click'), false)
  } finally { await env.engine.dispose() }
})

test('direct capture layout failures revoke session consent before any model call', async () => {
  const env = makeEnv({})
  try {
    env.perception.latest = async () => {
      env.perception.layoutError = new Error('布局变化')
      throw env.perception.layoutError
    }
    env.engine.startCommand('检查窗口')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().phase, 'error')
    assert.equal(env.engine.getSettings().streamingConsent, false)
    assert.equal(env.model.requests.length, 0)
    assert.equal(env.engine.snapshot().canResume, false)
  } finally { await env.engine.dispose() }
})

test('fast mode measures preparation and bounds identical wait requests per run', async () => {
  const env = makeEnv({ options: { settings: { routeMode: 'fast', streamingConsent: true } },
    scripts: Array(4).fill('{"action":"wait","ms":10}') })
  try {
    env.engine.startCommand('等待应用')
    await env.engine.activeRun.promise
    const s = env.engine.snapshot()
    assert.equal(env.model.requests.length, 2)
    assert.equal(env.images.length, 1)
    assert.equal(s.reusedAttachment, true)
    for (const ms of [s.captureMs, s.locateMs, s.attachmentMs]) assert.ok(Number.isInteger(ms) && ms >= 0)
  } finally { await env.engine.dispose() }
})

test('visual geometry hints track motion without exposing identity or accepting old targets', async () => {
  const { controlIndex } = await import('../lib/v2/planning.js')
  const scan = (x, prior, turn, hwnd = 81) => controlIndex({ ok: true, origin: { x: -800, y: -400 },
    controls: [{ ...demoControl, window: { ...demoControl.window, hwnd }, element: { ...demoControl.element,
      bounds: { ...demoControl.element.bounds, x } } }] }, { width: 800, height: 600, foregroundHwnd: hwnd }, turn, [], prior)
  const first = scan(-780, null, 1)
  const next = scan(-700, first.geometry, 2)
  assert.equal(next.items[0].moved, true)
  assert.equal(next.resolve({ action: 'click', controlId: 't1-1' }), null)
  assert.equal(next.resolve({ action: 'click', controlId: 't2-1' }).input.x, 115)
  assert.equal(scan(-700, next.geometry, 3).items[0].moved, undefined)
  assert.equal(scan(-650, next.geometry, 3, 88).items[0].moved, undefined)
  assert.doesNotMatch(JSON.stringify([next.items, ...next.geometry]), /PRIVATE/)
})

test('partial speech previews a revision only for the interrupted task and expires at final', async () => {
  const env = makeEnv({ scripts: [{ hang: true }] })
  const e = env.engine
  try {
    e.startCommand('检查窗口')
    await waitFor(() => env.model.requests.length === 1)
    const run = e.activeRun
    const token = e.beginSpeech()
    await run.promise
    assert.equal(e.speechPreview(token, '重新改为只读'), '准备替换目标')
    assert.equal(e.speechPreview(token, '同意'), '需手动确认')
    assert.match(e.speechPreview(token,'打开记事本再读取标题'),/定位指定应用 → 读取所需信息/)
    assert.equal(e.speechPreview({}, '交接'), '')
    assert.equal(e.snapshot().transcript, '检查窗口')
    const draft = await e.finishSpeech(token, '还要核对标题')
    assert.equal(draft.revision, 'append')
    assert.equal(draft.text, '核对标题')
    assert.equal(e.speechPreview(token, '交接'), '')
    assert.equal(env.model.requests.length, 1)
    assert.equal(e.snapshot().canResume, true)
  } finally { await e.dispose() }
})

test('new Office and editor IDs require explicit consent and ambiguous choices pause', async () => {
  const { requestedApps } = await import('../lib/protocol.js')
  assert.deepEqual(requestedApps('打开 Excel、Word、PPT、VS Code'), ['sheet', 'document', 'slides', 'vscode'])
  assert.deepEqual(requestedApps('password excellent'), [])
  for (const yes of [true, false]) {
    const env = makeEnv({ frames: [{ ...makeFrame(1), foregroundHwnd: 30 }],
      scripts: ['{"action":"switch_app","app":"sheet"}'],
      helperHandler(cmd) {
        if (cmd === 'window.current') return { ok: true, hwnd: 30 }
        if (cmd === 'app.activate') return { ok: false, error: 'APP_AMBIGUOUS' }
      } })
    try {
      env.engine.startCommand('切换到 Excel')
      const run = env.engine.activeRun
      await waitFor(() => env.engine.snapshot().confirm?.kind === 'confirm')
      assert.match(env.engine.snapshot().confirm.question, /Excel/)
      env.engine.confirmAnswer(env.engine.snapshot().confirm.id, yes)
      await run.promise
      assert.equal(env.engine.snapshot().canResume, yes)
      assert.equal(env.helper.calls.filter(c => c.cmd === 'app.activate').length, Number(yes))
    } finally { await env.engine.dispose() }
  }
})

test('same browser HWND with a different view invalidates the old click without leaking the view ID', async () => {
  for (const app of ['chrome','edge']) {
    const env = makeEnv({
      frames: [{ ...makeFrame(1), app, foregroundHwnd: 33, browserView: 'PRIVATE-VIEW' },
        { ...makeFrame(2,[7]), app, foregroundHwnd: 33, browserView: 'new' }],
      scripts: ['{"action":"click","x":10,"y":20}', '{"action":"finish","summary":"checked"}'],
      helperHandler(cmd) {
        if (cmd === 'window.current') return { ok: true, hwnd: 33, browserView: 'new' }
      },
    })
    try {
      env.engine.startCommand('检查当前页面')
      await env.engine.activeRun.promise
      assert.equal(clicked(env).length, 0)
      assert.equal(env.model.requests.length, 2)
      assert.doesNotMatch(JSON.stringify(env.model.requests), /PRIVATE-VIEW/)
    } finally { await env.engine.dispose() }
  }
})

test('stage ticket transfer is explicit, restricted and stops for human review before disclosure', async () => {
  const { prepareCommand, nextStageCheckpoint } = await import('../lib/v2/stages.js')
  const goals = '从记事本读取工单编号，只回答编号\n在 Excel 检查 {{上一步编号}}'
  const run = prepareCommand(goals, { staged: true })
  const next = summary => nextStageCheckpoint({ ...run, step: 0, turn: 1, terminal: { action: 'finish', summary } },
    { maxTurns: 30, maxActions: 50 })
  for (const invalid of ['OTHER', 'OTP-123456', 'DP-123\n打开画图', 'DP-23.exe', 'EDGE-123', '123456', 'CODE-123']) {
    assert.throws(() => next(invalid))
  }
  assert.equal(next('DP-3178').command, '在 Excel 检查 DP-3178')
  const env = makeEnv({ scripts: ['{"action":"finish","summary":"DP-3178"}'] })
  try {
    env.engine.startCommand(goals, { staged: true })
    const task = env.engine.activeRun
    await waitFor(() => env.engine.snapshot().confirm?.kind === 'consent')
    env.engine.confirmAnswer(env.engine.snapshot().confirm.id, true)
    await task.promise
    assert.equal(env.engine.snapshot().betweenStages, true)
    assert.equal(env.engine.snapshot().transcript, '在 Excel 检查 DP-3178')
    assert.equal(env.model.requests.length, 1)
    assert.doesNotMatch(turnPrompt(env, 0), /Excel|上一步编号/)
  } finally { await env.engine.dispose() }
})

test('guide annotations accept only this observation and never dispatch secondary clicks', async () => {
  const other = { ...demoControl, element: { ...demoControl.element, runtimeId: 'private-second',
    bounds: { ...demoControl.element.bounds, x: -735 } } }
  const env = makeEnv({ options: { mode: 'guide', settings: { controlHints: true, streamingConsent: true } },
    frames: [{ ...makeFrame(1), foregroundHwnd: 81 }],
    scripts: ['{"action":"click","controlId":"t1-1","also":["t1-2","t1-2","t0-1","t1-1"]}'],
    helperHandler(cmd) {
      if (cmd === 'uia.controls') return { ok: true, hwnd: 81, origin: { x: -800, y: -400 }, controls: [demoControl, other] }
      if (cmd === 'window.current') return { ok: true, hwnd: 81 }
      if (cmd === 'uia.info') return demoControl
    } })
  try {
    env.engine.startCommand('标出两个控件')
    await waitFor(() => env.engine.snapshot().confirm?.kind === 'guide')
    const show = env.helper.calls.find(c => c.cmd === 'overlay.show' && c.args.kind === 'guide')
    assert.deepEqual(show.args.related, [other.element.bounds])
    assert.doesNotMatch(JSON.stringify(show.args), /private-second/)
    assert.equal(clicked(env).length, 0)
  } finally { await env.engine.dispose() }
})

test('repeated stale targets pause with no dispatch instead of retrying indefinitely', async () => {
  const env = makeEnv({ options: { settings: { controlHints: true, streamingConsent: true } }, scripts: Array(4).fill('{"action":"click","controlId":"old-view"}') })
  try {
    env.engine.startCommand('检查窗口')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().canResume, true)
    assert.match(env.engine.snapshot().message, /目标连续变化/)
    assert.equal(env.model.requests.length, 3)
    assert.equal(clicked(env).length, 0)
  } finally { await env.engine.dispose() }
})

test('release matrix: no extra dispatch after moving browser targets or view changes across strategies', async () => {
  for (const app of ['chrome', 'edge']) for (const routeMode of ['standard', 'auto', 'fast', 'economy']) {
    for (const issue of ['tab', 'window', 'dialog']) {
      const current = { ok: true, hwnd: 31, browserView: 'start' }
      if (issue === 'tab') current.browserView = 'new'
      if (issue === 'window') current.hwnd++
      if (issue === 'dialog') current.dialog = { id: 'x', x: 0, y: 0, width: 80, height: 60 }
      const env = makeEnv({
        frames: [{ ...makeFrame(1), app, foregroundHwnd: 31, browserView: 'start' },
          { ...makeFrame(2,[5]), app, foregroundHwnd: current.hwnd, browserView: current.browserView, dialog: current.dialog }],
        scripts: ['{"action":"click","x":10,"y":20}', '{"action":"finish","summary":"checked"}'],
        options: { settings: { routeMode, streamingConsent: true } },
        helperHandler(cmd) { if (cmd === 'window.current') return current },
      })
      try {
        env.engine.startCommand('检查页面')
        await env.engine.activeRun.promise
        assert.equal(clicked(env).length, 0)
        assert.equal(env.model.requests.length, 2)
        assert.equal(env.engine.snapshot().summary, 'checked')
      } finally { await env.engine.dispose() }
    }
  }
})

test('warmup overlaps lookup only with prior consent and cannot capture before verification', async () => {
  for (const granted of [true, false]) {
    const env = makeEnv({ options: { settings: { streamingConsent: granted } } })
    const lookup = deferred()
    let warm = 0
    env.helper.ensure = async () => { warm++ }
    env.model.resolveModelInfo = () => lookup.promise
    try {
      env.engine.startCommand('检查界面')
      const finished = env.engine.activeRun.promise
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(warm, Number(granted))
      assert.deepEqual(env.perception.calls, [])
      lookup.resolve({ inputModalities: ['text'] })
      await finished
      assert.equal(env.images.length, 0)
    } finally { lookup.resolve({}); await env.engine.dispose() }
  }
})
test('native process replacement invalidates the cached privacy configuration', async () => {
  const env = makeEnv()
  try {
    for (const child of [1, 1, 2]) {
      env.helper.child = child
      await env.engine.syncPrivacy()
    }
    assert.equal(env.helper.calls.filter(c => c.cmd === 'privacy.configure').length, 2)
  } finally { await env.engine.dispose() }
})

test('control change envelope includes old, new and disappeared bounds without identifiers', async () => {
  const { changedArea } = await import('../lib/v2/planning.js')
  const a = new Map([['private', [5, 6, 8, 8]], ['gone', [0, 4, 4, 4]], ['same', [50, 60, 10, 10]]])
  const b = new Map([['private', [11, 12, 8, 9]], ['same', [50, 60, 10, 10]], ['new', [20, 20, 3, 4]]])
  assert.deepEqual(changedArea(a, b), [0, 4, 23, 20])
  assert.equal(changedArea(a, a), null)
  assert.equal(changedArea(null, b), null)
})
test('matching pixels cannot reuse an attachment across tabs', async () => {
  const env = makeEnv({
    frames: [{ ...makeFrame(1), browserView: 'first' }, { ...makeFrame(2), browserView: 'second' }],
    scripts: ['{"action":"wait","ms":100}', '{"action":"finish","summary":"done"}'],
    options: { settings: { streamingConsent: true, routeMode: 'economy' } },
  })
  try {
    env.engine.startCommand('检查页面')
    await env.engine.activeRun.promise
    assert.equal(env.images.length, 2)
  } finally { await env.engine.dispose() }
})

test('a local count does not create an attachment or call a model', async () => {
  const env = makeEnv({ options: { settings: { ...indexedSettings.settings, routeMode: 'auto' } },
    helperHandler(cmd) { if (cmd === 'uia.controls') return indexedControls(demoControl) } })
  try {
    env.engine.startCommand('统计可见按钮')
    await env.engine.activeRun.promise
    assert.match(env.engine.snapshot().summary, /1 个按钮/)
    assert.deepEqual([env.images.length, env.model.requests.length, clicked(env).length], [0, 0, 0])
  } finally { await env.engine.dispose() }
})
test('local guide grammar never dispatches in input mode or with trailing commands', async () => {
  const { localControlQuery } = await import('../lib/v2/planning.js')
  const items = [{ id: 'a', role: 'Button' }, { id: 'b', role: 'Button' }]
  assert.equal(localControlQuery('标出按钮', items, 'background'), null)
  assert.equal(localControlQuery('标出按钮然后点击', items, 'guide'), null)
  assert.deepEqual(localControlQuery('标出按钮', items, 'guide').also, ['b'])
})

test('speech preheats at most once and never observes the screen', async () => {
  for (const granted of [true,false]) {
    const env = makeEnv({ options: { settings: { streamingConsent: granted } } })
    let starts = 0
    env.helper.ensure = async () => { starts++ }
    try {
      const token = env.engine.beginSpeech()
      for (const t of ['打开', '打开浏览器']) env.engine.speechMarker(t, token)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(starts, Number(granted))
      assert.equal(env.perception.calls.length, 0)
      assert.equal(env.model.requests.length, 0)
    } finally { await env.engine.dispose() }
  }
})
test('spoken regional sequence advances only a transient overlay', async () => {
  const env = makeEnv()
  env.perception.frameSize = [1000, 500]
  try {
    for (const text of ['指出左侧', '指出左侧，然后标出正下方']) assert.ok(env.engine.speechMarker(text))
    assert.deepEqual(env.helper.calls.filter(c => c.cmd === 'overlay.show').map(c => [c.args.x,c.args.y]), [[100,250],[500,450]])
    assert.equal(clicked(env).length, 0)
  } finally { await env.engine.dispose() }
})

test('local outline is ready before inference and the first valid plan may refine it', async () => {
  const env = makeEnv({ scripts: ['{"action":"move","x":2,"y":2,"planStep":1,"plan":["找资料","核对结果"]}', '{"action":"finish","summary":"ok"}'],
    frames: [makeFrame(1), makeFrame(2,[7])] })
  try {
    env.engine.startCommand('查找 R-8976 并整理报告')
    const plan = env.engine.snapshot().plan
    assert.deepEqual(plan.steps, ['查找目标内容','整理信息','核实最终结果'])
    assert.doesNotMatch(JSON.stringify(plan), /R-8976/)
    await env.engine.activeRun.promise
    assert.deepEqual(env.engine.snapshot().plan.steps, ['找资料','核对结果'])
    assert.match(env.model.requests[0].messages[0].content[0].text, /本机拟定/)
  } finally { await env.engine.dispose() }
})
test('outline respects verb order and stays off for conditional, quoted or negative goals', async () => {
  const { taskOutline } = await import('../lib/v2/planning.js')
  for (const text of ['如果打开就输入','不要保存报告','读取「打开并保存」']) assert.equal(taskOutline(text),null)
  assert.deepEqual(taskOutline('读取订单再打开表格填写').steps.slice(0,2), ['读取所需信息','定位指定应用'])
})

test('stage transfer accepts dates and plain filenames but not executable paths or new grants', async () => {
  const { prepareCommand, nextStageCheckpoint } = await import('../lib/v2/stages.js')
  function transfer(value, slot = '文件名') {
    const task = prepareCommand('在 Chrome 读取' + slot + '\n在 VS Code 核对 {{上一步' + slot + '}}', { staged: true })
    return nextStageCheckpoint({ ...task, turn: 1, step: 0, terminal: { action: 'finish', summary: value } },
      { maxTurns: 10, maxActions: 10 }).command
  }
  assert.equal(transfer('review-42.xlsx'), '在 VS Code 核对 review-42.xlsx')
  assert.equal(transfer('2028-02-29','日期'), '在 VS Code 核对 2028-02-29')
  assert.throws(() => transfer('2027-02-29','日期'))
  for (const value of ['edge.txt','../file.csv','A.cmd','CON.txt','private.token.txt','report.txt.exe','secrets.csv']) assert.throws(() => transfer(value))
})
test('a reference remains bound to the destination after the initial focus check', async () => {
  let hwnd = 30
  const env = makeEnv({
    frames: [30,40,41].map((n,i) => ({ ...makeFrame(i+1,[n]), foregroundHwnd:n, app: i ? 'explorer':'notepad' })),
    scripts: ['{"action":"open_app","app":"explorer","reference":"REF-230"}','{"action":"wait","ms":100}'],
    helperHandler(cmd) {
      if (cmd === 'window.current') return { ok: true, hwnd }
      if (cmd === 'app.activate') { hwnd = 40; return { ok:true, hwnd, app:'explorer' } }
    },
  })
  try {
    env.engine.startCommand('读取记事本编号，在资源管理器核对')
    await env.engine.activeRun.promise
    assert.match(env.engine.snapshot().error, /目标窗口已切换/)
    assert.equal(env.images.length,2)
  } finally { await env.engine.dispose() }
})

test('lesson overlays filter sensitive notes and vanish after a tab change', async () => {
  for (const note of ['检查主目标与 A', '验证码 928376']) {
    let view = 'first'
    const env = makeEnv({
      options: { mode: 'guide', settings: { controlHints: true, streamingConsent: true } },
      frames: [{ ...makeFrame(1), foregroundHwnd: 81, browserView: 'first' }],
      scripts: [JSON.stringify({action:'click',controlId:'t1-1',say:note})],
      helperHandler(cmd) {
        if (cmd === 'uia.controls') return { ...indexedControls(demoControl), hwnd:81, browserView:view }
        if (cmd === 'window.current') return { ok:true, hwnd:81, browserView:view }
        if (cmd === 'uia.info') return demoControl
      },
    })
    try {
      env.engine.startCommand('指引')
      await waitFor(() => env.engine.snapshot().confirm?.kind === 'guide')
      const show = env.helper.calls.find(c => c.cmd === 'overlay.show' && c.args.kind === 'guide')
      assert.equal(show.args.label.includes(note), note.includes('主目标'))
      const prior = env.helper.calls.length
      view = 'other'
      await waitFor(() => env.helper.calls.slice(prior).some(c => c.cmd === 'overlay.hide'), {timeout: 2000})
      assert.equal(clicked(env).length, 0)
    } finally { await env.engine.dispose() }
  }
})

test('a stuck model read cancels only its attempt and ignores late actions', async () => {
  const late = deferred()
  const env = makeEnv({ scripts: [async function* () {
    await late.promise
    yield { type: 'text-delta', text: '{"action":"click","x":10,"y":20}\n' }
  }, '{"action":"finish","summary":"recovered"}'], options: {streamIdleMs: 60, retryDelayMs: 1} })
  try {
    env.engine.startCommand('检查状态')
    await env.engine.activeRun.promise
    assert.equal(env.model.requests[0].signal.aborted, true)
    assert.equal(env.engine.snapshot().summary, 'recovered')
    const snap = env.engine.snapshot()
    assert.equal(snap.longestReadPhase, 'first')
    assert.equal(snap.longestReadTurn, 1)
    assert.ok(snap.longestReadMs >= 40)
    late.resolve()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(clicked(env).length, 0)
  } finally { late.resolve(); await env.engine.dispose() }
})
test('a timeout after a click enters read-only review and never repeats input', async () => {
  const env = makeEnv({ frames:[makeFrame(1),makeFrame(2,[10])], scripts: [async function* (options) {
    yield { type: 'text-delta', text: '{"action":"click","x":10,"y":20}\n' }
    await new Promise(resolve => options.signal.addEventListener('abort',resolve,{once:true}))
  }, '{"action":"click","x":12,"y":25}'], options:{streamIdleMs: 60, retryDelayMs:1} })
  try {
    env.engine.startCommand('点一次')
    await env.engine.activeRun.promise
    assert.equal(clicked(env).length,1)
    assert.match(env.engine.snapshot().error,/只读/)
    assert.equal(env.engine.snapshot().reviews,1)
    assert.equal(env.engine.snapshot().longestReadPhase,'stream')
    assert.equal(env.engine.snapshot().longestReadTurn,1)
  } finally { await env.engine.dispose() }
})

test('36 local counts across execution modes count only permitted controls with no inference or input', async () => {
  for (const routeMode of ['fast','economy','auto']) for (const mode of ['background','drive','guide','dry-run']) {
    for (const [role,label] of [['Button','按钮'],['Edit','输入框'],['CheckBox','复选框']]) {
      const env = makeEnv({ options:{ mode, settings:{ ...indexedSettings.settings, mode, routeMode } },
        helperHandler(cmd) {
          if (cmd === 'uia.controls') return indexedControls(withControl({role:'ControlType.' + role}),
            withControl({role:'ControlType.' + role, runtimeId:'private',password:true}))
        } })
      try {
        env.engine.startCommand('统计可见' + label)
        await env.engine.activeRun.promise
        const state = env.engine.snapshot()
        assert.equal(state.summary,'本轮控件列表中识别到 1 个' + label + '。')
        assert.ok(state.startupMs >= 0)
        assert.deepEqual([state.usage.requests,env.images.length,clicked(env).length],[0,0,0])
      } finally { await env.engine.dispose() }
    }
  }
})

test('journey diagnostics expose fixed stages only', async () => {
  const {failureStage} = await import('../scripts/accept-journey.mjs')
  assert.equal(failureStage({phase:'error',error:'private-value'},{previews:1}), 'verification')
  assert.equal(failureStage({phase:'error',error:'private-value'},{preflight:true}), 'preflight')
  assert.equal(failureStage({phase:'done'},{exact:false}), 'answer')
  assert.equal(failureStage({phase:'done'},{passed:true}), 'done')
})

test('diagnostic phases distinguish native dispatch from missing observations without retaining raw data', async () => {
  for (const expected of ['dispatch', 'observation', 'attachment']) {
    const env = makeEnv({scripts:['{"action":"click","x":22,"y":23}'],
      helperHandler(cmd) { if (cmd === 'click') throw Error('fixture fault') } })
    try {
      const fail = async () => { throw Error('fixture fault') }
      if (expected === 'attachment') env.ctx.attachments.saveImage = fail
      if (expected === 'observation') env.perception.latest = fail
      env.engine.startCommand('观察')
      await env.engine.activeRun.promise
      const snapshot = env.engine.snapshot()
      assert.equal(snapshot.failureStage, expected)
      assert.ok(snapshot.executionMs >= 0 && snapshot.inferenceMs >= 0)
    } finally { await env.engine.dispose() }
  }
})

test('layout query can acknowledge the exact privacy mask, older helpers still configure explicitly', async () => {
  for (const applied of [true,false]) {
    const env = makeEnv({helperHandler(cmd,args){
      if (cmd === 'ping') {
        assert.ok(args.privacy.apps.length)
        return { ok:true, screen:{width:800,height:600}, privacyApplied:applied }
      }
    }})
    try {
      env.engine.startCommand('观察')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().phase,'done')
      assert.equal(env.helper.calls.filter(c=>c.cmd==='privacy.configure').length, applied ? 0 : 1)
    } finally { await env.engine.dispose() }
  }
})

test('fast app route uses no model or attachments and checks the actual foreground', async () => {
  const {localAppIntent} = await import('../lib/v2/planning.js')
  for (const text of ['不要打开记事本','启动 Word 并写字','打开 Chrome.exe','切换到 Edge https://example.org','打开记事本或计算器']) assert.equal(localAppIntent(text),null)
  for (const mismatch of [false,true]) {
    let hwnd = 30
    const env = makeEnv({ options:{settings:{streamingConsent:true,routeMode:'fast',mode:'background'}},
      frames:[{...makeFrame(1),foregroundHwnd:30},{...makeFrame(2,[9]),foregroundHwnd:40,app:mismatch?'chrome':'edge'}],
      helperHandler(cmd,args) {
        if(cmd==='window.current') return {ok:true,hwnd}
        if(cmd==='app.activate') {
          assert.equal(args.launch,false)
          hwnd=40
          return {ok:true,hwnd,app:'edge'}
        }
      }
    })
    try {
      env.engine.startCommand('切换到 Edge')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().phase,mismatch?'error':'done')
      assert.equal(env.images.length,0)
      assert.equal(env.helper.calls.filter(c=>c.cmd==='app.activate').length,1)
    } finally { await env.engine.dispose() }
  }
})

test('partial corrections move or withdraw only the spoken overlay',async()=>{
  const env=makeEnv()
  env.perception.frameSize=[1000,500]
  try {
    for(const text of ['标出左上角','标出左上角，不对，改成右下','标出左上角，不对，改成右下角','取消标记'])
      assert.equal(env.engine.speechMarker(text),true)
    const calls=env.helper.calls
    assert.deepEqual(calls.map(c=>c.cmd),['overlay.show','overlay.hide','overlay.show','overlay.hide'])
    assert.equal(calls[2].args.x,900)
    assert.equal(calls[2].args.y,450)
    assert.equal(env.engine.speechMarker('点击左上角改成右上角'),false)
    assert.equal(env.images.length,0)
  }finally{await env.engine.dispose()}
})

test('each stage plans only the active instruction, including repeated steps after app switches', async () => {
  const {taskOutline}=await import('../lib/v2/planning.js')
  assert.equal(taskOutline('打开记事本，读取内容，打开浏览器，读取内容，打开计算器，读取内容，打开表格，输入内容'),null)
  assert.equal(taskOutline('查看‘打开记事本’'),null)
  const env=makeEnv()
  try {
    const engine=env.engine
    engine.startCommand('打开记事本，读取内容，打开浏览器，读取内容\n查找明细并汇总',{staged:true})
    const first=engine.activeRun
    assert.deepEqual(first.plan.steps,['定位指定应用','读取所需信息','定位指定应用','读取所需信息','核实最终结果'])
    await waitFor(()=>engine.snapshot().confirm?.kind==='consent')
    engine.confirmAnswer(engine.snapshot().confirm.id,true)
    await first.promise
    assert.doesNotMatch(turnPrompt(env,0),/明细|整理信息/)
    engine.resume(first.id,'打开计算器后输入')
    const next=engine.activeRun
    assert.deepEqual(next.plan.steps,['定位指定应用','核对输入位置与内容','核实最终结果'])
    await waitFor(()=>engine.snapshot().confirm?.kind==='consent')
    engine.confirmAnswer(engine.snapshot().confirm.id,false)
    await next.promise
    assert.equal(env.model.requests.length,1)
  } finally { await env.engine.dispose() }
})

test('workflow change after a click pauses before attaching another app and can resume at source',async()=>{
  for(const app of ['chrome','edge','explorer','document','sheet','slides','vscode','notepad']){
    let hwnd=30
    const env=makeEnv({
      frames:[{...makeFrame(1),app,foregroundHwnd:30},{...makeFrame(2,[8]),app:'paint',foregroundHwnd:45},
        {...makeFrame(3,[9]),app,foregroundHwnd:30}],
      scripts:['{"action":"click","x":42,"y":43}','{"action":"finish","summary":"核对完成"}'],
      helperHandler(cmd){if(cmd==='window.current')return {ok:true,hwnd}}
    })
    try{
      const e=env.engine
      const {runId}=e.startCommand('定位并检查')
      await e.activeRun.promise
      assert.equal(e.snapshot().phase,'paused',app)
      assert.match(e.snapshot().message,/前台应用/)
      assert.equal(env.images.length,1)
      env.perception.latest=async()=>({...makeFrame(3,[9]),app,foregroundHwnd:30})
      e.resume(runId)
      await e.activeRun.promise
      assert.equal(e.snapshot().summary,'核对完成')
      assert.equal(clicked(env).length,1)
    } finally { await env.engine.dispose() }
  }
})

test('a changing background cannot turn a virtual target or failed click into proof of completion',async()=>{
  for(const virtual of [true,false]){
    const env=makeEnv({
      frames:[makeFrame(1),makeFrame(2,[8])],
      scripts:['{"action":"click","x":20,"y":40}','{"action":"finish","summary":"已填好"}','{"action":"finish","summary":"已填好"}'],
      helperHandler(cmd){if(cmd==='click')return virtual?{ok:true,background:true,method:'text-target'}:{ok:false,error:'UIA_ACTION_UNSUPPORTED'}}
    })
    try{
      env.engine.startCommand('填写表单')
      await env.engine.activeRun.promise
      const s=env.engine.snapshot()
      assert.equal(s.phase,'error')
      assert.equal(s.failureStage,'verification')
      assert.equal(clicked(env).length,1)
      assert.equal(env.model.requests.length,3)
      assert.match(turnPrompt(env,2),/尚未写入|动作执行失败/)
      assert.doesNotMatch(s.summary,/已填好/)
    }finally{await env.engine.dispose()}
  }
})

test('journey summaries exclude missing timing samples and never retain task text',async()=>{
  const {journeySummary}=await import('../scripts/accept-journey.mjs')
  const summary=journeySummary([{passed:true,firstActionMs:null,goal:'private'}, {passed:false,firstActionMs:3001},
    {passed:true,firstActionMs:2999,executionMs:0}])
  assert.deepEqual(summary.first,{n:2,median:3000,p95:3001})
  assert.equal(summary.withinThreeSeconds,1)
  assert.equal(summary.execution.median,0)
  assert.equal(summary.wait.median,null)
  assert.doesNotMatch(JSON.stringify(summary),/private/)
})

test('local launch and switch matrix keeps approvals, model budget and foreground verification intact', async () => {
  const {desktopApps} = await import('../lib/protocol.js')
  for (const [app, [name]] of Object.entries(desktopApps)) {
    for (const routeMode of ['fast','economy']) for (const launch of [true,false]) {
      let hwnd = 30
      const calls = []
      const env = makeEnv({
        options:{settings:{streamingConsent:true,routeMode,mode:'background'}},
        frames:[{...makeFrame(1),foregroundHwnd:30},{...makeFrame(2,[7]),foregroundHwnd:40,app}],
        helperHandler(cmd,args){
          if(cmd==='window.current')return {ok:true,hwnd}
          if(cmd==='app.activate'){
            calls.push(args)
            hwnd=40
            return {ok:true,hwnd,app}
          }
        }
      })
      try {
        const e=env.engine
        let asked=0
        e.subscribe(({type,data})=>{
          if(type==='confirm.request' && data.kind==='confirm'){
            asked++
            queueMicrotask(()=>e.confirmAnswer(data.id,true))
          }
        })
        e.startCommand((launch?'打开':'切换到')+name)
        await e.activeRun.promise
        assert.equal(e.snapshot().phase,'done',name)
        assert.deepEqual(calls,[{app,launch,sourceHwnd:30}],name)
        assert.equal(env.images.length,0)
        assert.equal(env.model.requests.length,0)
        if(['sheet','document','slides','vscode'].includes(app)) assert.equal(asked,1)
      } finally {await env.engine.dispose()}
    }
  }
})

test('one unsupported completion can be corrected by an observed write without replaying selection',async()=>{
  const env=makeEnv({frames:[makeFrame(1),makeFrame(2,[8]),makeFrame(3,[9])],
    scripts:['{"action":"click","x":20,"y":40}','{"action":"finish","summary":"premature"}',
      '{"action":"type","text":"abc"}','{"action":"finish","summary":"verified"}'],
    helperHandler(cmd){
      if(cmd==='click')return {ok:true,background:true,method:'text-target'}
      if(cmd==='type')return {ok:true,background:true,method:'value',verified:'text-matched'}
    }})
  try{
    env.engine.startCommand('填写 abc')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().summary,'verified')
    assert.equal(clicked(env).length,1)
    assert.equal(env.helper.calls.filter(c=>c.cmd==='type').length,1)
    assert.equal(env.model.requests.length,4)
  }finally{await env.engine.dispose()}
})

test('cold capture retries once for a busy frame, never for a privacy or layout refusal', async () => {
  for (const failure of ['EBUSY','DISPLAY_CHANGED','sensitive-window','persistent']) {
    const env=makeEnv()
    let attempts=0
    try {
      env.perception.latest=async()=>{
        if (++attempts===1 || failure==='persistent')
          throw Object.assign(Error('not available'),{code:failure==='persistent'?'EBUSY':failure})
        return makeFrame(1)
      }
      env.engine.startCommand('查看页面')
      await env.engine.activeRun.promise
      assert.equal(env.model.requests.length,Number(failure==='EBUSY'))
      assert.equal(attempts,['persistent','EBUSY'].includes(failure)?2:1)
    } finally { await env.engine.dispose() }
  }
})

test('local inventory and spatial guide are read-only and never resolve ties as a physical click',async()=>{
  const {localControlQuery:q}=await import('../lib/v2/planning.js')
  const items=[{id:'a',role:'Button',box:[8,20,10,10]},{id:'b',role:'Button',box:[64,20,8,10]},{id:'c',role:'TabItem',box:[20,4,2,2]}]
  assert.match(q('列出当前可见控件',items,'background').summary,/2 个按钮、1 个标签页/)
  assert.equal(q('指出最右侧的按钮',items,'guide').controlId,'b')
  for(const cmd of ['标出最上方的按钮','标出最左按钮再点击','点击最左按钮'])assert.equal(q(cmd,items,'guide'),null)
  assert.equal(q('指出最右侧的按钮',items,'drive'),null)
  const env=makeEnv({options:{settings:{...indexedSettings.settings,routeMode:'auto'}},
    helperHandler(cmd){if(cmd==='uia.controls')return indexedControls(demoControl)}})
  try{
    env.engine.startCommand('统计控件')
    await env.engine.activeRun.promise
    assert.match(env.engine.snapshot().summary,/1 个按钮/)
    assert.deepEqual([env.images.length,env.model.requests.length,clicked(env).length],[0,0,0])
  }finally{await env.engine.dispose()}
})

test('fast lookup overlaps UIA and falls back to the approved primary without a second paid call',async()=>{
  for(const available of [true,false]){
    const lookup=deferred()
    let started=false, parallel=false
    const env=makeEnv({ options:{settings:{routeMode:'fast',fastModel:'small',controlHints:true}},
      helperHandler(cmd){if(cmd==='uia.controls'){parallel=started;lookup.resolve()}} })
    env.ctx.llm.resolveModelInfo=async(provider,model)=>{
      if(model==='small'){started=true;await lookup.promise}
      return {inputModalities:available || model!=='small'?['image']:['text']}
    }
    try{
      await approveTeam(env,'选择阅读区域')
      assert.ok(parallel)
      assert.equal(env.model.requests.length,1)
      assert.equal(env.model.requests[0].model,available?'small':'fake-vision')
      assert.equal(env.images.length,1)
    }finally{await env.engine.dispose()}
  }
})

test('guide takeover only reopens consent for the unchanged window and never after stop',async()=>{
  for (const outcome of ['same','tab','stop']) {
    let polls=0
    const env=makeEnv({frames:[{...makeFrame(1),foregroundHwnd:4,browserView:'a'}],
      scripts:['{"action":"wait","ms":800}'],
      options:{guideQuietMs:20,settings:{mode:'guide',streamingConsent:true,guideAutoReview:true}},
      helperHandler(cmd){
        if(cmd==='poll')return {ok:true,userInput:++polls===2}
        if(cmd==='window.current')return {ok:true,hwnd:4,browserView:outcome==='tab'?'b':'a'}
      }})
    try{
      const e=env.engine
      e.startCommand('指引')
      await e.activeRun.promise
      assert.equal(e.snapshot().phase,'paused')
      if(outcome==='stop')e.stop()
      if(outcome==='same'){
        await waitFor(()=>e.snapshot().confirm?.kind==='consent')
        const resumed=e.activeRun
        e.confirmAnswer(e.snapshot().confirm.id,false)
        await resumed.promise
      }else{
        await new Promise(resolve=>setTimeout(resolve,310))
        assert.ok(!e.activeRun)
        assert.equal(e.snapshot().canResume,outcome==='tab')
      }
      assert.equal(env.images.length,1)
      assert.equal(clicked(env).length,0)
    }finally{await env.engine.dispose()}
  }
})

test('a new view or window after a click requires a fresh target before typing',async()=>{
  for (const app of ['chrome','edge','document','sheet','slides','vscode']) {
    for (const change of ['view','window']) {
      const first = { app, foregroundHwnd:33, browserView:'PRIVATE-VIEW' }
      const next = change === 'view' ? {...first,browserView:'other'} : {...first,foregroundHwnd:34}
      let scope = first
      const env = makeEnv({
        frames:[{...makeFrame(1),...first},{...makeFrame(2,[7]),...next}],
        scripts:['{"action":"click","x":42,"y":43}','{"action":"type","text":"test"}'],
        helperHandler(cmd){
          if(cmd==='window.current') return {ok:true,hwnd:scope.foregroundHwnd,browserView:scope.browserView}
          if(cmd==='click') scope = next
        },
      })
      try {
        env.engine.startCommand('选择输入框填写测试内容')
        await env.engine.activeRun.promise
        assert.equal(clicked(env).length,1)
        assert.equal(env.model.requests.length,2)
        assert.equal(env.helper.calls.some(c=>c.cmd==='type'),false)
        assert.doesNotMatch(JSON.stringify(env.model.requests),/PRIVATE-VIEW/)
        assert.match(env.engine.snapshot().message,/旧焦点输入/)
      } finally {await env.engine.dispose()}
    }
  }
})

test('journey targets distinguish missing samples, boundary values and failures',async()=>{
  const {journeySummary}=await import('../scripts/accept-journey.mjs')
  assert.deepEqual(journeySummary([]).targets,{success:null,startup:null,first:null,fastShare:null})
  const rows = Array.from({length:50},(_,i)=>({passed:i>1,firstActionMs:[3000,13000,-1,Infinity][i],startupMs:1500}))
  const atLimit = journeySummary(rows)
  assert.equal(atLimit.failed,2)
  assert.deepEqual(atLimit.targets,{success:true,startup:true,first:true,fastShare:true})
  rows.push({passed:false,firstActionMs:13000,startupMs:1501},{passed:false,firstActionMs:13500})
  assert.deepEqual(journeySummary(rows).targets,{success:false,startup:true,first:false,fastShare:false})
  assert.equal(journeySummary([{startupMs:1501}]).targets.startup,false)
})

test('startup timing separates readiness, permission and native work on both cold and warm runs', async () => {
  const env = makeEnv({scripts:['{"action":"finish","summary":"ok"}','{"action":"finish","summary":"ok"}']})
  try {
    for(const label of ['第一次检查','再次检查']){
      env.engine.startCommand(label)
      await env.engine.activeRun.promise
      const { startupParts, startupMs } = env.engine.snapshot()
      assert.deepEqual(Object.keys(startupParts),['ready','approval','native'])
      assert.ok(Object.values(startupParts).every(n=>Number.isInteger(n)&&n>=0))
      assert.ok(Math.abs(Object.values(startupParts).reduce((a,b)=>a+b,0)-startupMs)<=1)
    }
  } finally { await env.engine.dispose() }
})

test('short scroll checks native direction and window without attachments or replay',async()=>{
  const {localScrollIntent,localAppIntent}=await import('../lib/v2/planning.js')
  for (const text of ['别向下滚动','向上滚动9格','向上滚动再提交']) assert.equal(localScrollIntent(text),null)
  assert.equal(localAppIntent('切换到谷歌浏览器').app,'chrome')
  for(const outcome of ['ok','unverified','window']){
    const env=makeEnv({options:{settings:{streamingConsent:true,mode:'background',routeMode:'fast'}},
      frames:[{...makeFrame(1),foregroundHwnd:33},{...makeFrame(2,[7]),foregroundHwnd:outcome==='window'?40:33}],
      helperHandler(cmd,args){
        if(cmd==='window.current')return {ok:true,hwnd:33}
        if(cmd==='scroll')return {ok:true,background:true,method:'scroll',verified:outcome==='unverified'?null:'scrolled'}
      }})
    try{
      env.engine.startCommand('请向下滚动2格')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().phase,outcome==='ok'?'done':'error',env.engine.snapshot().message)
      assert.deepEqual(env.helper.calls.filter(c=>c.cmd==='scroll').map(c=>c.args.deltaY),[-2])
      assert.equal(env.model.requests.length+env.images.length,0)
    }finally{await env.engine.dispose()}
  }
})

test('a short first-content deadline only applies before the first delta and honors the approved backup',async()=>{
  const env=makeEnv({options:{settings:{routeMode:'fast',backupModel:'spare'},firstContentMs:40,streamIdleMs:1500,retryDelayMs:1},
    scripts:[async function*(){
      yield {type:'text-delta',text:' '}
      await new Promise(r=>setTimeout(r,160))
      yield {type:'text-delta',text:'{"action":"click","x":23,"y":24}'}
    },'{"action":"finish","summary":"backup ok"}']})
  try{
    await approveTeam(env)
    assert.deepEqual(env.model.requests.map(r=>r.model),['fake-vision','spare'])
    assert.equal(env.model.requests[0].signal.aborted,true)
    assert.equal(env.engine.snapshot().summary,'backup ok')
    assert.equal(clicked(env).length,0)
  }finally{await env.engine.dispose()}
})

test('literal input proof needs exact native readback and the original document',async()=>{
  for(const result of ['ok','missing','window','compound']){
    const env=makeEnv({options:{settings:{streamingConsent:true,routeMode:'fast',mode:'background'}},
      frames:[{...makeFrame(1),foregroundHwnd:81},{...makeFrame(2,[8]),foregroundHwnd:result==='window'?82:81}],
      scripts:['{"action":"type","text":"abc"}','{"action":"finish","summary":"remote"}'],
      helperHandler(cmd,args){
        if(cmd==='window.current')return {ok:true,hwnd:81}
        if(cmd==='uia.info')return {...withControl({role:'ControlType.Edit'}),targetRef:'edit'}
        if(cmd==='type')return {ok:true,background:true,method:'value',verified:result==='missing'?null:'text-matched'}
      }})
    try{
      env.engine.startCommand('输入「abc」'+(result==='compound'?'然后查看':''))
      await env.engine.activeRun.promise
      const state=env.engine.snapshot()
      assert.equal(env.helper.calls.filter(c=>c.cmd==='type').length,1,state.message)
      assert.equal(env.model.requests.length,['ok','window'].includes(result)?1:2,state.message)
      if(result==='ok')assert.match(state.summary,/本机回读/)
      if(result==='window')assert.equal(state.phase,'error')
    }finally{await env.engine.dispose()}
  }
})

test('exhausted transport retries after a click offer window-bound read-only recovery',async()=>{
  for(const changed of [false,true]){
    const failed={finish:{kind:'error',failure:{status:503}}}
    const env=makeEnv({options:{retryDelayMs:1,maxTurns:10},
      frames:[{...makeFrame(1),foregroundHwnd:81},{...makeFrame(2,[6]),foregroundHwnd:81}],
      scripts:['{"action":"click","x":23,"y":25}',failed,failed,failed,'{"action":"finish","summary":"checked"}'],
      helperHandler(cmd){if(cmd==='window.current')return {ok:true,hwnd:81}}})
    try{
      const e=env.engine
      const {runId}=e.startCommand('检查窗口按钮')
      await e.activeRun.promise
      assert.equal(e.snapshot().phase,'paused',e.snapshot().message)
      assert.throws(()=>e.resume(runId,'重新点击'),{statusCode:409})
      const count=env.images.length
      env.perception.latest=async()=>({...makeFrame(3,[8]),foregroundHwnd:changed?82:81})
      e.resume(runId)
      await e.activeRun.promise
      assert.equal(e.snapshot().phase,changed?'error':'done',e.snapshot().message)
      assert.equal(env.images.length,count+Number(!changed))
      assert.equal(clicked(env).length,1)
    }finally{await env.engine.dispose()}
  }
})

test('corner requests reject full frames and prevent writes across document applications',async()=>{
  for(const app of ['chrome','edge','document','sheet','slides','vscode','explorer']){
    for(const mode of ['ok','full','write']){
      const env=makeEnv({scripts:[mode==='write'?'{"action":"click","x":12,"y":32}':'{"action":"finish","summary":"read"}'],
        helperHandler(cmd){if(cmd==='window.current')return {ok:true,hwnd:91}}})
      env.perception.latest=async opts=>({...makeFrame(1),app,foregroundHwnd:91,readCorner:mode==='full'?null:opts.readCorner})
      try {
        env.engine.startCommand('只看右上角：显示了什么？')
        await env.engine.activeRun.promise
        assert.equal(env.engine.snapshot().phase,mode==='ok'?'done':'error',env.engine.snapshot().message)
        assert.equal(env.images.length,mode==='full'?0:1)
        assert.equal(clicked(env).length,0)
      }finally{await env.engine.dispose()}
    }
  }
})

test('preparation durations are reported independently and the 30 percent fast boundary is inclusive',async()=>{
  const {journeySummary}=await import('../scripts/accept-journey.mjs')
  const rows=Array.from({length:10},(_,i)=>({firstActionMs:i<3?3000:8000,nativeMs:i,approvalMs:0,readyMs:i?null:141}))
  const s=journeySummary(rows)
  assert.equal(s.preparation.ready.n,1)
  assert.equal(s.preparation.approval.median,0)
  assert.equal(s.preparation.native.median,4.5)
  assert.equal(s.targets.fastShare,true)
  assert.equal(s.targets.first,true)
})

test('warm helper skips duplicate ensure but still validates display layout each task',async()=>{
  const env=makeEnv({scripts:Array(2).fill('{"action":"finish","summary":"done"}')})
  let starts=0
  env.helper.running=()=>Boolean(env.helper.child)
  env.helper.ensure=async()=>{starts++;env.helper.child={}}
  try {
    for(const kind of ['cold','warm']){
      env.engine.startCommand('查看标题')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().startupKind,kind)
    }
    assert.equal(starts,1)
    assert.equal(env.helper.calls.filter(c=>c.cmd==='ping').length,2)
  }finally{await env.engine.dispose()}
})

test('local screen questions never upload, infer or leak unknown foreground identities',async()=>{
  const {localAppIntent,localScreenQuery}=await import('../lib/v2/planning.js')
  assert.equal(localAppIntent('切回 Chrome').action,'switch_app')
  assert.equal(localScreenQuery('有没有弹窗然后关闭',{}),null)
  for (const [cmd,app,re] of [['当前是哪个应用','edge',/Edge/],['当前屏幕分辨率是多少？','chrome',/800 × 600/],['有弹窗吗','chrome',/未检测到/],['现在是什么软件','private',/未能/]]){
    const env=makeEnv({options:{settings:{streamingConsent:true,routeMode:'fast',controlHints:true}},frames:[{...makeFrame(1),app}]})
    try{
      env.engine.startCommand(cmd)
      await env.engine.activeRun.promise
      assert.match(env.engine.snapshot().summary,re)
      assert.equal(env.images.length+env.model.requests.length,0)
      assert.equal(env.helper.calls.some(c=>c.cmd==='uia.controls'),false)
    }finally{await env.engine.dispose()}
  }
})

test('local selection checks require a matching name, role, window and unambiguous native state',async()=>{
  for(const file of [true,false])for(const value of [true,false,'unknown','ambiguous']){
    const role=file?'ListItem':'CheckBox'
    const item=withControl({role:'ControlType.'+role,name:'demo',checkedState:value==='ambiguous'?true:value})
    const env=makeEnv({options:{settings:{routeMode:'fast',streamingConsent:true}},
      frames:[{...makeFrame(1),foregroundHwnd:81,app:file?'explorer':'edge'}],
      helperHandler(cmd,args){
        if(cmd==='window.current')return {ok:true,hwnd:81}
        if(cmd==='uia.controls'){
          assert.equal(args.inspectState,true)
          return {ok:true,hwnd:81,origin:{x:-800,y:-400},controls:value==='ambiguous'?
            [item,{...item,element:{...item.element,runtimeId:'other'}}]:[item]}
        }
      }})
    try{
      env.engine.startCommand(file?'文件「demo」选中了吗？':'复选框「demo」勾选了吗？')
      await env.engine.activeRun.promise
      const s=env.engine.snapshot()
      assert.match(s.summary,typeof value==='boolean'?(value?/已选中|已勾选/:/未选中|未勾选/):/未能唯一/)
      assert.equal(env.images.length+env.model.requests.length+clicked(env).length,0)
    }finally{await env.engine.dispose()}
  }
})

test('latency routing trials the approved fallback once per task after consecutive slow starts',async()=>{
  for(const mode of ['auto','fast']){
    const env=makeEnv({options:{slowResponseMs:0,settings:{routeMode:mode,backupModel:'spare'}},
      frames:[makeFrame(1),makeFrame(2,[4]),makeFrame(3,[5]),makeFrame(4,[6])],
      scripts:[...Array(3).fill('{"action":"wait","ms":10}'),'{"action":"finish","summary":"ok"}']})
    try{
      await approveTeam(env)
      assert.deepEqual(env.model.requests.map(r=>r.model),['fake-vision','fake-vision','spare','fake-vision'])
      assert.equal(env.engine.snapshot().summary,'ok')
    }finally{await env.engine.dispose()}
  }
})

test('busy post-action observation retries only the read in the same document',async()=>{
  for(const issue of ['busy','document','blocked']){
    let reads=0
    const env=makeEnv({scripts:['{"action":"click","x":7,"y":13}','{"action":"finish","summary":"ok"}'],
      helperHandler(cmd){if(cmd==='window.current')return {ok:true,hwnd:88,browserView:'same'}}})
    env.perception.latest=async()=>{
      if(++reads===2){
        if(issue==='blocked')env.perception.privacyBlocked=true
        throw Object.assign(Error('busy'),{code:'EBUSY'})
      }
      return {...makeFrame(reads,[reads]),foregroundHwnd:88,app:'edge',browserView:issue==='document'&&reads>2?'changed':'same'}
    }
    try{
      env.engine.startCommand('点击一次后检查页面')
      await env.engine.activeRun.promise
      assert.equal(clicked(env).length,1)
      assert.equal(reads,issue==='blocked'?2:3)
      assert.equal(env.images.length,issue==='busy'?2:1)
      assert.equal(env.engine.snapshot().phase,issue==='busy'?'done':'error')
    }finally{await env.engine.dispose()}
  }
})

test('helper startup measurement rejects out of bounds sample sizes before spawning',async()=>{
  const {measureHelperStartup}=await import('../scripts/accept-journey.mjs')
  for(const n of [0,51,1.1,NaN])await assert.rejects(measureHelperStartup(n),/Invalid sample/)
})

test('named window selection keeps the literal title local and forbids launch',async()=>{
  let hwnd=30
  const env=makeEnv({options:{settings:{streamingConsent:true,mode:'background'}},
    frames:[{...makeFrame(1),foregroundHwnd:30},{...makeFrame(2,[9]),foregroundHwnd:40,app:'edge'}],
    helperHandler(cmd,args){
      if(cmd==='window.current') return {ok:true,hwnd}
      if(cmd==='app.activate'){
        assert.deepEqual(args,{app:'edge',launch:false,sourceHwnd:30,exactTitle:'Demo [1] - Edge'})
        hwnd=40
        return {ok:true,hwnd,app:'edge'}
      }
    }})
  try{
    env.engine.startCommand('切换到 Edge 窗口「Demo [1] - Edge」')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().phase,'done')
    assert.equal(env.images.length,0)
    assert.equal(hwnd,40)
  }finally{await env.engine.dispose()}
})

test('tab selection requires the same browser view and a unique visible tab',async()=>{
  for(const app of ['chrome','edge','notepad']){
    const item=withControl({role:'ControlType.TabItem',name:'demo',checkedState:true})
    const scope={hwnd:81,browserView:'view'}
    const env=makeEnv({options:{settings:{routeMode:'auto',streamingConsent:true}},
      frames:[{...makeFrame(1),foregroundHwnd:81,app,browserView:'view'}],
      helperHandler(cmd){
        if(cmd==='window.current')return {ok:true,...scope}
        if(cmd==='uia.controls')return {ok:true,...scope,origin:{x:-800,y:-400},controls:[item]}
      }})
    try{
      env.engine.startCommand('标签页「demo」选中了吗？')
      await env.engine.activeRun.promise
      assert.match(env.engine.snapshot().summary,app==='notepad'?/未能唯一/:/标签页已选中/)
      assert.equal(env.images.length+env.model.requests.length+clicked(env).length,0)
    }finally{await env.engine.dispose()}
  }
})

test('form inspection distinguishes expansion and selection without model calls',async()=>{
  for(const [kind,role,verb] of [['下拉框','ComboBox','展开'],['单选框','RadioButton','选中']]){
    const item=withControl({role:'ControlType.'+role,name:'demo',checkedState:false})
    const env=makeEnv({options:{settings:{routeMode:'fast',streamingConsent:true}},
      frames:[{...makeFrame(1),foregroundHwnd:81,app:'edge'}],
      helperHandler(cmd){
        if(cmd==='window.current')return {ok:true,hwnd:81}
        if(cmd==='uia.controls')return {ok:true,hwnd:81,origin:{x:-800,y:-400},controls:[item]}
      }})
    try{
      env.engine.startCommand(kind+'「demo」'+verb+'了吗？')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().summary,kind+'未'+verb+'。')
      assert.equal(env.model.requests.length,0)
    }finally{await env.engine.dispose()}
  }
})

test('form date rejects impossible days and model substitutions before typing',async()=>{
  const env=makeEnv({options:{settings:{mode:'background',streamingConsent:true}},scripts:['{"action":"type","text":"2028-03-01"}']})
  try{
    assert.throws(()=>env.engine.startCommand('输入日期「2027-02-29」'),/不存在/)
    env.engine.startCommand('填写日期「2028-02-29」')
    await env.engine.activeRun.promise
    assert.match(env.engine.snapshot().error,/日期不一致/)
    assert.equal(env.helper.calls.some(c=>c.cmd==='type'),false)
  }finally{await env.engine.dispose()}
})

test('file filter counts visible names without model requests or file changes',async()=>{
  const item=withControl({role:'ControlType.ListItem',name:'Report.TXT'})
  for(const [text,count] of [['筛选扩展名「.txt」',1],['查找文件「report.txt」',1],['查找文件「report」',0]]){
    const env=makeEnv({options:{settings:{routeMode:'fast',streamingConsent:true}},
      frames:[{...makeFrame(1),foregroundHwnd:81,app:'explorer'}],
      helperHandler(cmd){
        if(cmd==='window.current')return {ok:true,hwnd:81}
        if(cmd==='uia.controls')return {ok:true,hwnd:81,origin:{x:-800,y:-400},controls:[item]}
      }})
    try{
      env.engine.startCommand(text)
      await env.engine.activeRun.promise
      assert.ok(env.engine.snapshot().summary.includes('匹配 '+count+' 项'))
      assert.equal(env.images.length+env.model.requests.length+clicked(env).length,0)
    }finally{await env.engine.dispose()}
  }
})
test('Explorer clipboard, rename and drag actions require explicit review',async()=>{
  const {riskForAction}=await import('../lib/v2/safety.js')
  for(const action of [{action:'drag'},...['ctrl+c','ctrl+x','ctrl+v','f2'].map(keys=>({action:'key',keys}))]){
    assert.equal(riskForAction(action,{uiInfo:{window:{process:'Explorer.exe'}}}).level,3)
  }
})

test('strict read-only extraction refuses Office writes including WPS',async()=>{
  for(const app of ['sheet','document','wps','wpsSheet','wpsSlides']){
    const env=makeEnv({options:{settings:{streamingConsent:true,mode:'background'}},
      frames:[{...makeFrame(1),foregroundHwnd:81,app,browserView:'doc'}],
      scripts:['{"action":"click","x":12,"y":22}'],
      helperHandler(cmd){if(cmd==='window.current')return {ok:true,hwnd:81,browserView:'doc'}}})
    try{
      env.engine.startCommand('只读提取当前可见内容')
      await env.engine.activeRun.promise
      assert.match(env.engine.snapshot().error,/只读提取/)
      assert.equal(clicked(env).length,0)
    }finally{await env.engine.dispose()}
  }
})
test('WPS formula text and macros require approval',async()=>{
  const {riskForAction}=await import('../lib/v2/safety.js')
  for(const process of ['wps.exe','et','excel']){
    for(const action of [{action:'type',text:'=A1'},{action:'key',keys:'alt+f8'}])
      assert.equal(riskForAction(action,{uiInfo:{window:{process}}}).level,3)
  }
})

test('editor tabs stay bound to a recognized workspace and guide refuses ambiguous tree nodes',async()=>{
  for(const guide of [true,false]){
    const item=withControl({role:guide?'ControlType.TreeItem':'ControlType.TabItem',name:'demo',checkedState:true})
    const scope={hwnd:81,browserView:'workspace'}
    const env=makeEnv({options:{settings:{mode:guide?'guide':'background',routeMode:'fast',streamingConsent:true}},
      frames:[{...makeFrame(1),foregroundHwnd:81,app:'vscode',browserView:'workspace'}],
      helperHandler(cmd){
        if(cmd==='window.current')return {ok:true,...scope}
        if(cmd==='uia.controls')return {ok:true,...scope,origin:{x:-800,y:-400},
          controls:guide?[item,{...item,element:{...item.element,runtimeId:'other'}}]:[item]}
      }})
    try{
      env.engine.startCommand(guide?'标出编辑器树节点「demo」':'编辑器标签「demo」选中了吗？')
      await env.engine.activeRun.promise
      assert.match(env.engine.snapshot().summary,guide?/唯一定位/:/已选中/)
      assert.equal(env.images.length+env.model.requests.length+clicked(env).length,0)
    }finally{await env.engine.dispose()}
  }
})
test('command palette invocation in an editor is reviewed',async()=>{
  const {riskForAction}=await import('../lib/v2/safety.js')
  for(const process of ['Code','devenv','Cursor'])
    assert.equal(riskForAction({action:'key',keys:'ctrl+shift+p'},{uiInfo:{window:{process}}}).level,3)
})

test('extended redraw recovery retries only the observation and stops on view drift',async()=>{
  for(const drift of [false,true]){
    let reads=0, changed=false
    const env=makeEnv({scripts:['{"action":"click","x":7,"y":13}','{"action":"finish","summary":"ok"}'],
      helperHandler(cmd){if(cmd==='window.current')return {ok:true,hwnd:88,browserView:changed?'other':'same'}}})
    env.perception.latest=async()=>{
      reads++
      if(reads===2 || reads===3){
        changed=drift && reads===3
        throw Object.assign(Error('busy'),{code:'EBUSY'})
      }
      return {...makeFrame(reads,[reads]),foregroundHwnd:88,app:'edge',browserView:'same'}
    }
    try{
      env.engine.startCommand('点击一次后检查页面')
      await env.engine.activeRun.promise
      assert.equal(clicked(env).length,1)
      assert.equal(reads,drift?3:4)
      assert.equal(env.engine.snapshot().phase,drift?'error':'done')
      assert.equal(env.model.requests.length,drift?1:2)
    }finally{await env.engine.dispose()}
  }
})

test('first app fast path sends only the post-switch frame and still completes via planner',async()=>{
  const {firstAppStep}=await import('../lib/v2/planning.js')
  for(const command of ['不要打开记事本，再读取内容','打开记事本，然后查看标题，不要真的打开',
    '打开记事本，然后查看标题？','打开记事本，再查看「abc」','打开记事本，再输入内容','打开未知程序，再查看标题']){
    assert.equal(firstAppStep(command),null)
  }
  let hwnd=30
  const env=makeEnv({options:{settings:{streamingConsent:true,routeMode:'fast',mode:'background'}},
    frames:[{...makeFrame(1),foregroundHwnd:30},{...makeFrame(2,[9]),foregroundHwnd:40,app:'edge'}],
    scripts:['{"action":"finish","summary":"verified"}'],
    helperHandler(cmd,args){
      if(cmd==='window.current')return {ok:true,hwnd}
      if(cmd==='app.activate'){
        assert.equal(args.app,'edge')
        assert.equal(args.launch,false)
        hwnd=40
        return {ok:true,hwnd,app:'edge'}
      }
    }})
  try{
    env.engine.startCommand('切换到 Edge，然后查看标题')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().summary,'verified')
    assert.equal(env.model.requests.length,1)
    assert.equal(env.images.length,1)
    assert.equal(hwnd,40)
  }finally{await env.engine.dispose()}
})

test('scenario coverage retains failed tasks with no first action and drops arbitrary fields',async()=>{
  const {scenarioCoverage}=await import('../scripts/accept-journey.mjs')
  const groups=scenarioCoverage([{scenario:'files',passed:false,timedOut:true,goal:'private'},
    {scenario:'files',passed:true,firstActionMs:10},{scenario:'unknown',passed:true}])
  assert.deepEqual(groups.files,{attempted:2,passed:1,timeouts:1,missedFirstAction:1,meets95:false})
  assert.equal(groups.form.meets95,null)
  assert.equal(groups.staged.missedFirstAction,null)
  assert.doesNotMatch(JSON.stringify(groups),/private|unknown/)
})

test('timing summary aggregates preparation and snapshots do not alias it',async()=>{
  const env=makeEnv({scripts:['{"action":"move","x":1,"y":1}','{"action":"finish","summary":"ok"}']})
  try{
    const latest=env.perception.latest.bind(env.perception)
    env.perception.latest=async(...args)=>{await new Promise(r=>setTimeout(r,15));return latest(...args)}
    env.engine.startCommand('检查进度')
    await env.engine.activeRun.promise
    const s=env.engine.snapshot()
    assert.ok(s.totalCaptureMs>s.captureMs)
    assert.ok(s.slowest.ms>=s.totalCaptureMs)
    s.slowest.stage='changed'
    assert.notEqual(env.engine.snapshot().slowest.stage,'changed')
  }finally{await env.engine.dispose()}
})

test('local checkbox intent checks state and never replays a failed toggle',async()=>{
  for(const condition of ['on','off','failed']){
    let checked=condition==='on'
    const item=()=>withControl({role:'ControlType.CheckBox',name:'演示',checkedState:checked})
    const env=makeEnv({options:{settings:{mode:'background',routeMode:'fast',streamingConsent:true}},
      frames:[1,2].map(i=>({...makeFrame(i,[i]),foregroundHwnd:81})),
      helperHandler(cmd,args){
        if(cmd==='window.current')return {ok:true,hwnd:81}
        if(cmd==='uia.controls')return {...indexedControls(item()),hwnd:81}
        if(cmd==='uia.info')return {...item(),targetRef:'check'}
        if(cmd==='click'){
          assert.equal(args.expectedToggle,'Off')
          checked=condition!=='failed'
          return {ok:true,background:true,method:'toggle',verified:'checked'}
        }
      }})
    try{
      env.engine.startCommand('勾选复选框「演示」')
      await env.engine.activeRun.promise
      const s=env.engine.snapshot()
      assert.equal(s.phase,condition==='failed'?'error':'done',s.message)
      assert.equal(clicked(env).length,condition==='on'?0:1)
      assert.equal(env.images.length+env.model.requests.length,0)
    }finally{await env.engine.dispose()}
  }
})

test('conditional and cross-app goals stay on primary even in fast mode',async()=>{
  for(const text of ['如果看到提交就停下','查看记事本并打开 Excel','读取编号，再核对表单','批量修改数据']){
    const env=makeEnv({options:{settings:{routeMode:'fast',fastModel:'small'}}})
    try{
      await approveTeam(env,text)
      assert.deepEqual(env.model.requests.map(r=>r.model),['fake-vision'])
    }finally{await env.engine.dispose()}
  }
})
test('slow optional metadata falls back without duplicate inference',async()=>{
  const env=makeEnv({options:{fastMetadataMs:10,settings:{routeMode:'auto',fastModel:'small'}}})
  try{
    env.ctx.llm.resolveModelInfo=async(p,m)=>m==='small'?new Promise(()=>{}):{inputModalities:['image']}
    await approveTeam(env,'查看标题')
    assert.deepEqual(env.model.requests.map(r=>r.model),['fake-vision'])
  }finally{await env.engine.dispose()}
})

test('staged network recovery never replays the click or reveals the next goal',async()=>{
  for(const changed of [true,false]){
    const failure={finish:{kind:'error',failure:{status:503}}}
    const env=makeEnv({options:{retryDelayMs:1,maxTurns:12},
      scripts:['{"action":"click","x":23,"y":25}',failure,failure,failure,'{"action":"finish","summary":"checked"}'],
      helperHandler(cmd){if(cmd==='window.current')return {ok:true,hwnd:81,browserView:'same'}}})
    try{
      const e=env.engine
      let reads=0
      env.perception.latest=async()=>({...makeFrame(++reads,[reads]),foregroundHwnd:81,app:'edge',
        browserView:changed&&reads>2?'other':'same'})
      const {runId}=e.startCommand('检查窗口按钮\n下一项保密任务',{staged:true})
      const accept=async()=>{
        const run=e.activeRun
        await waitFor(()=>e.snapshot().confirm?.kind==='consent')
        e.confirmAnswer(e.snapshot().confirm.id,true)
        await run.promise
      }
      await accept()
      if(changed){
        assert.equal(e.snapshot().phase,'error')
        assert.equal(env.model.requests.length,2)
      }else{
        assert.equal(e.snapshot().phase,'paused',e.snapshot().message)
        assert.throws(()=>e.resume(runId,'再点一次'),{statusCode:409})
        e.resume(runId)
        await accept()
        assert.equal(e.snapshot().betweenStages,true,e.snapshot().message)
        assert.equal(e.snapshot().stage.current,2)
      }
      assert.equal(clicked(env).length,1)
      assert.doesNotMatch(JSON.stringify(env.model.requests),/下一项保密任务/)
    }finally{await env.engine.dispose()}
  }
})

test('sensitive confirmation messages omit private names and clipboard shortcuts require review',async()=>{
  const {riskForAction,confirmationQuestion}=await import('../lib/v2/safety.js')
  const action={action:'click',x:12,y:16}
  const risk=riskForAction(action,{uiInfo:{window:{title:'ＰＡＳＳＷＯＲＤ client-name'},element:{name:'private-field'}}})
  assert.equal(risk.level,3)
  assert.doesNotMatch(JSON.stringify([risk,confirmationQuestion(action,risk)]),/client-name|private-field/)
  assert.equal(riskForAction({action:'type',text:'删\u200b除'}).level,3)
  for(const keys of ['ctrl+v','CTRL+SHIFT+V','shift+insert','win+v']){
    assert.equal(riskForAction({action:'key',keys}).requiresConfirmation,true)
  }
})

test('wall clock diagnostic validates duration before touching the desktop',async()=>{
  const {measureHelperStability}=await import('../scripts/accept-journey.mjs')
  for(const n of [0,-1,241,1.1,NaN,'60'])await assert.rejects(measureHelperStability(n),/Invalid stability/)
  await assert.rejects(measureHelperStability(1,null),/Invalid stability/)
})

test('background Explorer list selection requests selection without Invoke',async()=>{
  const item=withControl({role:'ControlType.ListItem',name:'A.txt'})
  const env=makeEnv({options:{settings:{mode:'background',controlHints:true,streamingConsent:true}},
    frames:[1,2].map(i=>({...makeFrame(i,[i]),foregroundHwnd:81,app:'explorer'})),
    scripts:['{"action":"click","controlId":"t1-1"}','{"action":"finish","summary":"ok"}'],
    helperHandler(cmd,args){
      if(cmd==='window.current')return {ok:true,hwnd:81}
      if(cmd==='uia.controls')return {...indexedControls(item),hwnd:81}
      if(cmd==='uia.info')return {...item,targetRef:'item'}
      if(cmd==='click')return {ok:true,background:true,method:'select',verified:'selected'}
    }})
  try{
    env.engine.startCommand('单击这个列表项')
    await env.engine.activeRun.promise
    assert.equal(clicked(env).length,1,env.engine.snapshot().message)
    assert.equal(clicked(env)[0].args.selectOnly,true)
  }finally{await env.engine.dispose()}
})

test('a trickle of incomplete text cannot indefinitely delay the approved backup',async()=>{
  const env=makeEnv({options:{settings:{routeMode:'fast',backupModel:'spare'},firstActionBudgetMs:50,
    firstContentMs:500,streamIdleMs:1000,retryDelayMs:1},
    scripts:[async function*(){
      yield {type:'text-delta',text:'{"action":"click",'}
      for(let i=0;i<12;i++){
        await new Promise(r=>setTimeout(r,12))
        yield {type:'text-delta',text:'  '}
      }
      yield {type:'text-delta',text:'"x":12,"y":22}'}
    },'{"action":"finish","summary":"fallback"}']})
  try{
    await approveTeam(env)
    assert.deepEqual(env.model.requests.map(r=>r.model),['fake-vision','spare'])
    assert.equal(env.model.requests[0].signal.aborted,true)
    assert.equal(clicked(env).length,0)
    assert.equal(env.engine.snapshot().summary,'fallback')
  }finally{await env.engine.dispose()}
})

test('local Explorer exact file selection reads back the same row and fails closed',async()=>{
  for(const kind of ['ok','already','moved','missing','duplicate']){
    let selected=kind==='already'
    const item=()=>withControl({role:'ControlType.ListItem',name:'demo.txt',
      runtimeId:kind==='moved'&&selected?'2.6':'2.5',checkedState:selected})
    const env=makeEnv({options:{settings:{mode:'background',routeMode:'auto',streamingConsent:true}},
      frames:[1,2].map(i=>({...makeFrame(i,[i]),foregroundHwnd:81,app:'explorer'})),
      helperHandler(cmd,args){
        if(cmd==='window.current')return {ok:true,hwnd:81}
        if(cmd==='uia.controls')return {...indexedControls(...(kind==='missing'?[]:kind==='duplicate'?
          [item(),withControl({...item().element,runtimeId:'3.8'})]:[item()])),hwnd:81}
        if(cmd==='uia.info')return {...item(),targetRef:'file'}
        if(cmd==='click'){selected=true;return {ok:true,background:true,method:'select',verified:'selected'}}
      }})
    try{
      env.engine.startCommand('选中文件「demo.txt」')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().phase,['ok','already'].includes(kind)?'done':'error',kind+' '+env.engine.snapshot().message)
      assert.equal(clicked(env).length,['ok','moved'].includes(kind)?1:0)
      assert.equal(env.model.requests.length+env.images.length,0)
    }finally{await env.engine.dispose()}
  }
})

test('unique file hint shares only the match flag and no unrelated names',async()=>{
  let hwnd=30
  const env=makeEnv({options:indexedSettings,
    frames:[{...makeFrame(1),foregroundHwnd:30,app:'notepad'},{...makeFrame(2,[8]),foregroundHwnd:81,app:'explorer'}],
    scripts:['{"action":"open_app","app":"explorer","reference":"REF-812"}','{"action":"finish","summary":"ok"}'],
    helperHandler(cmd){
      if(cmd==='window.current')return {ok:true,hwnd}
      if(cmd==='app.activate'){hwnd=81;return {ok:true,hwnd,app:'explorer'}}
      if(cmd==='uia.controls'&&hwnd===81)return {...indexedControls(
        withControl({role:'ControlType.ListItem',name:'REF-812.txt'}),
        withControl({role:'ControlType.ListItem',name:'secret.doc',runtimeId:'5.2'})),hwnd}
    }})
  try{
    env.engine.startCommand('记事本编号，在资源管理器核对')
    await env.engine.activeRun.promise
    assert.match(turnPrompt(env,1),/"matchesReference":true/)
    assert.doesNotMatch(turnPrompt(env,1),/secret.doc|REF-812.txt/)
  }finally{await env.engine.dispose()}
})

test('Chrome and Edge discard a stale UIA scan before attaching a frame after a popup opens', async()=>{
  for(const app of ['chrome','edge']){
    const dialog={id:'modal',x:1,y:1,width:60,height:32}
    const scope={app,foregroundHwnd:81,browserView:'page'}
    const env=makeEnv({options:indexedSettings,frames:[{...makeFrame(1),...scope},{...makeFrame(2,[8]),...scope,dialog}],
      scripts:['{"action":"finish","summary":"fresh"}'],helperHandler(cmd){
        if(cmd==='uia.controls')return null
        if(cmd==='window.current')return {ok:true,hwnd:81,browserView:'page',dialog}
      }})
    try{
      env.engine.startCommand('查看当前网页')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().summary,'fresh',env.engine.snapshot().message)
      assert.equal(env.model.requests.length,1)
      assert.equal(env.images.length,1)
      assert.match(turnPrompt(env,0),/弹窗在控件定位后变化/)
    }finally{await env.engine.dispose()}
  }
})

test('auto mode separates application activation from a locked read-only follow-up',async()=>{
  for(const write of [true,false]){
    let hwnd=30
    const env=makeEnv({options:{settings:{streamingConsent:true,routeMode:'auto',mode:'background'}},
      frames:[{...makeFrame(1),foregroundHwnd:30},{...makeFrame(2,[9]),foregroundHwnd:40,app:'edge'}],
      scripts:[write?'{"action":"click","x":12,"y":10}':'{"action":"finish","summary":"ok"}'],
      helperHandler(cmd){
        if(cmd==='window.current')return {ok:true,hwnd}
        if(cmd==='app.activate'){hwnd=40;return {ok:true,hwnd,app:'edge'}}
      }})
    try{
      env.engine.startCommand('切换到 Edge，然后查看标题')
      await env.engine.activeRun.promise
      const s=env.engine.snapshot()
      assert.equal(s.phase,write?'error':'done',s.message)
      assert.equal(hwnd,40)
      assert.equal(clicked(env).length,0)
      assert.equal(env.images.length,1)
      assert.match(turnPrompt(env,0),/仅根据当前画面回答/)
    }finally{await env.engine.dispose()}
  }
})

test('ordinary transport and malformed retries cannot leak a different window, tab or popup',async()=>{
  for(const changed of ['tab','popup','window','same']){
    for(const failed of ['{"action":',{finish:{kind:'error',failure:{status:503}}}]){
      const env=makeEnv({options:{retryDelayMs:1},scripts:[failed,'{"action":"finish","summary":"ok"}'],
        helperHandler(cmd){if(cmd==='window.current')return {ok:true,hwnd:81,browserView:'a'}}})
      try{
        let reads=0
        env.perception.latest=async()=>({...makeFrame(++reads,[reads]),app:'edge',
          foregroundHwnd:reads>1&&changed==='window'?83:81,browserView:reads>1&&changed==='tab'?'b':'a',
          dialog:reads>1&&changed==='popup'?{id:'popup',x:0,y:0,width:70,height:50}:null})
        env.engine.startCommand('查看网页')
        await env.engine.activeRun.promise
        assert.equal(env.model.requests.length,changed==='same'?2:1)
        assert.equal(env.images.length,changed==='same'?2:1)
        assert.equal(env.engine.snapshot().phase,changed==='same'?'done':'error')
      }finally{await env.engine.dispose()}
    }
  }
})

test('Office and VS Code checks remain local, require view identity and reject ambiguous labels', async()=>{
  for(const [app,command,role,expected] of [
    ['slides','PowerPoint 按钮「demo」可见吗？','Button','可见。'],
    ['slides','PPT 复选框「demo」勾选了吗？','CheckBox','已勾选'],
    ['document','Word 下拉框「demo」展开了吗？','ComboBox','已展开'],
    ['wpsSheet','WPS 单选框「demo」选中了吗？','RadioButton','已选中'],
    ['sheet','Excel 复选框「demo」展开了吗？','CheckBox','无法唯一'],
    ['sheet','Excel 工作表「demo」选中了吗？','TabItem','已选中'],
    ['wpsSheet','WPS 工作表「demo」选中了吗？','TabItem','已选中'],
    ['document','Word 按钮「demo」可见吗？','Button','可见。'],
    ['vscode','VS Code 树节点「demo」可见吗？','TreeItem','可见。'],
    ['editor','VS Code 树节点「demo」可见吗？','TreeItem','无法唯一'],
    ['sheet','Word 按钮「demo」可见吗？','Button','无法唯一']]){
    for(const duplicate of [true,false]){
      const scope={hwnd:81,browserView:'doc'}
      const item=withControl({role:'ControlType.'+role,name:'demo',checkedState:true})
      const env=makeEnv({options:{settings:{routeMode:'auto',streamingConsent:true}},
        frames:[{...makeFrame(1),foregroundHwnd:81,app,browserView:'doc'}],
        helperHandler(cmd){
          if(cmd==='window.current')return {ok:true,...scope}
          if(cmd==='uia.controls')return {...indexedControls(...(duplicate?
            [item,withControl({...item.element,runtimeId:'2.9'})]:[item])),...scope}
        }})
      try{
        env.engine.startCommand(command)
        await env.engine.activeRun.promise
        assert.match(env.engine.snapshot().summary,new RegExp(duplicate?'无法唯一':expected))
        assert.equal(env.images.length+env.model.requests.length+clicked(env).length,0)
      }finally{await env.engine.dispose()}
    }
  }
})

test('read latency report keeps missing attempts separate and excludes free text',async()=>{
  const {readDiagnostics}=await import('../scripts/accept-journey.mjs')
  const result=readDiagnostics([
    {longestReadMs:12,longestReadTurn:2,longestReadPhase:'first',timedOut:true,goal:'private'},
    {longestReadMs:20,longestReadTurn:1,longestReadPhase:'first'},
    {longestReadMs:-1,longestReadTurn:3,longestReadPhase:'stream'},
    {longestReadMs:16,longestReadTurn:1,longestReadPhase:'private'},{}])
  assert.deepEqual(result.first,{n:2,median:16,p95:20,timeouts:1,turnTwo:1})
  assert.equal(result.stream.median,null)
  assert.equal(result.missing,3)
  assert.doesNotMatch(JSON.stringify(result),/private/)
})

test('first dispatch separates early model reads from native execution and late answer reads', async()=>{
  const env=makeEnv({frames:[makeFrame(1),makeFrame(2,[19])], scripts:[
    '{"action":"click","x":20,"y":21}',async function*(){
      await new Promise(r=>setTimeout(r,30))
      yield {type:'text-delta',text:'{"action":"finish","summary":"ok"}'}
      yield {type:'finish',reason:{kind:'stop'}}
    }],async helperHandler(cmd){if(cmd==='click')await new Promise(r=>setTimeout(r,25))}})
  try{
    env.engine.startCommand('点击目标')
    await env.engine.activeRun.promise
    const s=env.engine.snapshot()
    assert.ok(s.firstGateMs>=0 && s.firstDispatchMs!==null)
    assert.ok(s.firstActionMs-s.firstDispatchMs>=15)
    assert.ok(s.inferenceMs-s.preDispatchReadMs>=20)
    env.engine.startCommand('查看状态')
    await env.engine.activeRun.promise
    assert.equal(env.engine.snapshot().firstDispatchMs,null)
  }finally{await env.engine.dispose()}
})

test('visible control queries stay local even on a miss, duplicate or stale scope',async()=>{
  for(const mode of ['miss','two','one','stale']){
    const env=makeEnv({options:{settings:{routeMode:'auto',streamingConsent:true}},
      frames:[{...makeFrame(1),foregroundHwnd:81,app:'edge',browserView:'a'}],
      helperHandler(cmd){
        if(cmd==='window.current')return {ok:true,hwnd:81,browserView:mode==='stale'?'b':'a'}
        if(cmd==='uia.controls')return {...indexedControls(...['1','2'].map(id=>withControl({
          role:'ControlType.Button',runtimeId:id,name:mode==='two'||mode!=='miss'&&id==='1'?'提交':'其他'
        }))),hwnd:81,browserView:'a'}
      }})
    try{
      env.engine.startCommand('当前页面有没有「提交」按钮？')
      await env.engine.activeRun.promise
      assert.match(env.engine.snapshot().summary || env.engine.snapshot().error,({miss:/没有找到/,one:/1 个/,two:/2 个/,stale:/无法核对/})[mode])
      assert.equal(env.images.length+env.model.requests.length+clicked(env).length,0)
    }finally{await env.engine.dispose()}
  }
  const {visibleQuery}=await import('../lib/v2/planning.js')
  assert.equal(visibleQuery('有没有「提交」按钮，有就点击'),null)
})

test('only a final withdrawal for the pending Planner prompt can deny consent',async()=>{
  const env=makeEnv({options:{settings:{streamingConsent:false}}})
  const e=env.engine
  try{
    e.startCommand('查看页面')
    const run=e.activeRun
    await waitFor(()=>e.snapshot().confirm?.id)
    const id=e.snapshot().confirm.id
    for(const phrase of ['输入「先别点击」','同意','不要暂停操作']){
      assert.equal((await e.finishSpeech(e.beginSpeech(),phrase)).kind,'ignored')
      assert.equal(e.snapshot().confirm.id,id)
    }
    const old=e.beginSpeech()
    const token=e.beginSpeech()
    assert.equal((await e.finishSpeech(old,'先别点')).kind,'ignored')
    assert.equal(e.snapshot().confirm.id,id)
    assert.equal((await e.finishSpeech(token,'请先 别 点 击。')).kind,'notice')
    await run.promise
    assert.equal(e.confirmAnswer(id,true),false)
    assert.equal(env.images.length+env.model.requests.length+clicked(env).length,0)
    assert.equal((await e.finishSpeech(token,'先别点')).kind,'ignored')
  }finally{await e.dispose()}
})

test('ticket crosses one real activation in three separately authorized stages',async()=>{
  let hwnd=30
  const env=makeEnv({scripts:['{"action":"finish","summary":"DP-1234"}',
    '{"action":"switch_app","app":"explorer"}','{"action":"finish","summary":"ok"}',
    '{"action":"finish","summary":"matched"}'],helperHandler(cmd){
      if(cmd==='window.current')return {ok:true,hwnd}
      if(cmd==='app.activate'){hwnd=40;return {ok:true,app:'explorer',hwnd}}
    }})
  const e=env.engine
  env.perception.latest=async()=>({...makeFrame(hwnd,[hwnd]),foregroundHwnd:hwnd,app:hwnd===30?'notepad':'explorer'})
  try{
    e.startCommand('在记事本读取编号，然后切换到资源管理器，最后查找该编号',{staged:true})
    for(let i=0;i<3;i++){
      if(i)e.resume(e.snapshot().runId)
      const run=e.activeRun
      await waitFor(()=>e.snapshot().confirm?.kind==='consent')
      e.confirmAnswer(e.snapshot().confirm.id,true)
      await run.promise
      const s=e.snapshot()
      assert.equal(s.phase,i===2?'done':'paused',s.message)
    }
    assert.doesNotMatch(turnPrompt(env,1)+turnPrompt(env,2),/DP-1234/)
    assert.match(turnPrompt(env,3),/查找DP-1234/)
  }finally{await e.dispose()}
})

test('a moved unsupported control stays blocked while a distinct visible alternative can succeed',async()=>{
  for(const alternative of [true,false]){
    let count=0
    const row=()=>withControl({role:'ControlType.Button',runtimeId:count&&alternative?'2.4':'1.2',
      name:'PRIVATE-BUTTON',bounds:{...demoControl.element.bounds,x:count?-710:-785}})
    const env=makeEnv({options:{settings:{controlHints:true,mode:'background',streamingConsent:true}},
      frames:[1,2,3].map(i=>({...makeFrame(i,[i]),foregroundHwnd:81})),
      scripts:['{"action":"click","controlId":"t1-1"}','{"action":"click","controlId":"t2-1"}','{"action":"finish","summary":"done"}'],
      helperHandler(cmd){
        if(cmd==='window.current')return {ok:true,hwnd:81}
        if(cmd==='uia.controls')return {...indexedControls(row()),hwnd:81}
        if(cmd==='uia.info')return {...row(),targetRef:'fresh'}
        if(cmd==='click')return count++?{ok:true,background:true}:{ok:false,error:'UIA_ACTION_UNSUPPORTED'}
      }})
    try{
      env.engine.startCommand('查看可用入口')
      await env.engine.activeRun.promise
      const s=env.engine.snapshot()
      assert.equal(count,alternative?2:1,s.message)
      assert.equal(s.phase,alternative?'done':'error',s.message)
      assert.equal(turnPrompt(env,1).includes('unsupportedClick'),!alternative)
      assert.doesNotMatch(turnPrompt(env,1),/PRIVATE-BUTTON/)
    }finally{await env.engine.dispose()}
  }
})

test('model wait updates count transport time without text and reset on pause',async()=>{
  const env=makeEnv({scripts:[{hang:true}], options:{progressPulseMs:15}})
  const e=env.engine
  try{
    const {runId}=e.startCommand('PRIVATE-GOAL')
    await waitFor(()=>e.snapshot().modelWait?.ms>0)
    const s=e.snapshot()
    assert.match(s.nextCue,/等待模型首段/)
    assert.deepEqual(Object.keys(s.modelWait).sort(),['ms','phase','turn'])
    const run=e.activeRun
    e.pause(runId)
    await run.promise
    await new Promise(resolve=>setTimeout(resolve,40))
    assert.equal(e.snapshot().modelWait,null)
    assert.doesNotMatch(e.snapshot().nextCue,/等待模型首段/)
  }finally{await e.dispose()}
})

test('dispatch diagnostics preserve zeroes and exclude invalid times and raw data',async()=>{
  const {journeySummary}=await import('../scripts/accept-journey.mjs')
  const summary=journeySummary([
    {firstDispatchMs:30,firstGateMs:0,preDispatchReadMs:20,goal:'PRIVATE-GOAL'},
    {firstDispatchMs:10,firstGateMs:4,preDispatchReadMs:Infinity},
    {firstDispatchMs:null,firstGateMs:-1,preDispatchReadMs:'2'},
    {firstDispatchMs:NaN}
  ])
  assert.deepEqual(summary.dispatch,{
    first:{n:2,median:20,p95:30},gate:{n:2,median:2,p95:4},read:{n:1,median:20,p95:20}
  })
  assert.equal(journeySummary([]).dispatch.first.median,null)
  assert.doesNotMatch(JSON.stringify(summary),/PRIVATE-GOAL/)
})

test('file verification counts disagreeing answers and missing read-back separately from passed tasks',async()=>{
  const {journeySummary}=await import('../scripts/accept-journey.mjs')
  const s=journeySummary([
    {scenario:'files',exact:true,selected:false},
    {scenario:'files',exact:true},
    {scenario:'files',exact:false,selected:true,timedOut:true},
    {scenario:'files',exact:true,selected:true,passed:true},
    {scenario:'form',exact:true,selected:false}
  ])
  assert.deepEqual(s.fileVerification,{exactWithoutSelection:2,selectedWithoutExact:1})
  assert.equal(s.passed,1)
})

test('native helper shares one compilation and reuses its child for fresh layout queries', {skip:process.platform!=='win32'}, async()=>{
  const {HelperClient}=await import('../lib/helper-client.js')
  const {fileURLToPath}=await import('node:url')
  const helper=new HelperClient({scriptPath:fileURLToPath(new URL('../native/DesktopPilotHelper.ps1',import.meta.url))})
  try{
    const first=await helper.request('ping')
    const child=helper.child
    assert.ok(first.ok && child && first.screens.length)
    const next=await helper.request('ping',{privacy:{apps:[],redactPasswords:true}})
    assert.equal(helper.child,child)
    assert.equal(next.privacyApplied,true)
    assert.notEqual(next,first)
  }finally{await helper.dispose()}
})

test('local radio intent only selects and verifies the same row',async()=>{
  for(const condition of ['on','off','failed']){
    let checked=condition==='on'
    const item=()=>withControl({role:'ControlType.RadioButton',name:'演示',checkedState:checked})
    const env=makeEnv({options:{settings:{mode:'background',routeMode:'fast',streamingConsent:true}},
      frames:[1,2].map(i=>({...makeFrame(i,[i]),foregroundHwnd:81})),
      helperHandler(cmd,args){
        if(cmd==='window.current')return {ok:true,hwnd:81}
        if(cmd==='uia.controls')return {...indexedControls(item()),hwnd:81}
        if(cmd==='uia.info')return {...item(),targetRef:'check'}
        if(cmd==='click'){
          assert.equal(args.expectedToggle,'RadioOff')
          checked=condition!=='failed'
          return {ok:true,background:true,method:'select',verified:'selected'}
        }
      }})
    try{
      env.engine.startCommand('选中单选框「演示」')
      await env.engine.activeRun.promise
      const s=env.engine.snapshot()
      assert.equal(s.phase,condition==='failed'?'error':'done',s.message)
      assert.equal(clicked(env).length,condition==='on'?0:1)
      assert.equal(env.images.length+env.model.requests.length,0)
    }finally{await env.engine.dispose()}
  }
})

test('stop and change in one utterance only prepares a replacement for review',async()=>{
  const env=makeEnv({scripts:[{hang:true}]})
  try{
    const {runId}=env.engine.startCommand('查看窗口')
    await waitFor(()=>env.model.requests.length===1)
    const ticket=env.engine.beginSpeech()
    const draft=await env.engine.finishSpeech(ticket,'先别保存，改为核对 Test A.docx')
    assert.deepEqual(draft,{kind:'draft',revision:'replace',text:'核对 Test A.docx',runId})
    assert.equal(env.engine.snapshot().canResume,true)
    assert.equal(env.model.requests.length,1)
  }finally{await env.engine.dispose()}
})

test('ticket crosses two verified switches with a read-only middle stage',async()=>{
  let hwnd=30
  const env=makeEnv({scripts:['{"action":"finish","summary":"DP-1234"}',
    '{"action":"switch_app","app":"explorer"}','{"action":"finish","summary":"ok"}',
    '{"action":"finish","summary":"DP-1234"}',
    '{"action":"switch_app","app":"edge"}','{"action":"finish","summary":"ok"}',
    '{"action":"finish","summary":"matched"}'],helperHandler(cmd){
      if(cmd==='window.current')return {ok:true,hwnd}
      if(cmd==='app.activate'){hwnd+=10;return {ok:true,app:hwnd===40?'explorer':'edge',hwnd}}
    }})
  const e=env.engine
  env.perception.latest=async()=>({...makeFrame(hwnd,[hwnd]),foregroundHwnd:hwnd,app:hwnd===30?'notepad':hwnd===40?'explorer':'edge'})
  try{
    e.startCommand('在记事本读取编号，然后切换到资源管理器，然后核对该编号，然后切换到 Edge，最后查找该编号',{staged:true})
    for(let i=0;i<5;i++){
      if(i)e.resume(e.snapshot().runId)
      const run=e.activeRun
      await waitFor(()=>e.snapshot().confirm?.kind==='consent')
      e.confirmAnswer(e.snapshot().confirm.id,true)
      await run.promise
      const s=e.snapshot()
      assert.equal(s.phase,i===4?'done':'paused',s.message)
    }
    assert.doesNotMatch(turnPrompt(env,1)+turnPrompt(env,2),/DP-1234/)
    assert.match(turnPrompt(env,3),/核对DP-1234/)
    assert.doesNotMatch(turnPrompt(env,4)+turnPrompt(env,5),/DP-1234/)
    assert.match(turnPrompt(env,6),/查找DP-1234/)
  }finally{await e.dispose()}
})

test('explicit field IDs block mismatched typing and require native readback',async()=>{
  for (const wrong of [true,false]){
    const env=makeEnv({options:{settings:{streamingConsent:true,mode:'background'}},
      frames:[{...makeFrame(1),foregroundHwnd:81}],
      scripts:[JSON.stringify({action:'type',text:wrong?'DP-4321':'DP-1234'})],
      helperHandler(cmd){
        if(cmd==='window.current')return {ok:true,hwnd:81}
        if(cmd==='uia.info')return {...withControl({role:'ControlType.Edit'}),targetRef:'edit'}
        if(cmd==='type')return {ok:true,background:true,method:'value'}
      }})
    try{
      env.engine.startCommand('输入 DP-1234，然后预览')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().phase,'error')
      assert.equal(env.helper.calls.filter(c=>c.cmd==='type').length,wrong?0:1)
      assert.equal(env.model.requests.length,1)
    }finally{await env.engine.dispose()}
  }
})

test('ticket selection requires a matching target and a fresh selected row before accepting finish',async()=>{
  for(const outcome of ['wrong','lost','ok']){
    let hwnd=30,clickedOnce=false
    const item=()=>withControl({role:'ControlType.ListItem',name:outcome==='wrong'?'REF-999.txt':'REF-812.txt',
      runtimeId:'3.4',checkedState:clickedOnce&&outcome==='ok'})
    const env=makeEnv({options:indexedSettings,
      frames:[{...makeFrame(1),foregroundHwnd:30,app:'notepad'},...([2,3].map(n=>({...makeFrame(n,[n]),foregroundHwnd:81,app:'explorer'})))],
      scripts:['{"action":"open_app","app":"explorer","reference":"REF-812"}','{"action":"click","controlId":"t2-1"}','{"action":"finish","summary":"REF-812"}'],
      helperHandler(cmd){
        if(cmd==='window.current')return {ok:true,hwnd}
        if(cmd==='app.activate'){hwnd=81;return {ok:true,hwnd,app:'explorer'}}
        if(cmd==='uia.controls'&&hwnd===81)return {...indexedControls(item()),hwnd}
        if(cmd==='uia.info')return {...item(),targetRef:'file'}
        if(cmd==='click'){clickedOnce=true;return {ok:true,background:true,method:'select',verified:'selected'}}
      }})
    try{
      env.engine.startCommand('读取记事本编号，在资源管理器选中同名文件')
      await env.engine.activeRun.promise
      const s=env.engine.snapshot()
      assert.equal(s.phase,outcome==='ok'?'done':'error',outcome+s.message)
      assert.equal(clicked(env).length,outcome==='wrong'?0:1)
    }finally{await env.engine.dispose()}
  }
})

test('selection recovery only rereads and stops when the window drifts',async()=>{
  for(const outcome of ['drift','ok']){
    let hwnd=30,clickedOnce=false,reads=0
    const item=()=>withControl({role:'ControlType.ListItem',name:outcome==='wrong'?'REF-999.txt':'REF-812.txt',
      runtimeId:'3.4',checkedState:clickedOnce&&reads>1})
    const env=makeEnv({options:indexedSettings,
      frames:[{...makeFrame(1),foregroundHwnd:30,app:'notepad'},...([2,3].map(n=>({...makeFrame(n,[n]),foregroundHwnd:81,app:'explorer'})))],
      scripts:['{"action":"open_app","app":"explorer","reference":"REF-812"}','{"action":"click","controlId":"t2-1"}','{"action":"finish","summary":"REF-812"}'],
      helperHandler(cmd){
        if(cmd==='window.current')return {ok:true,hwnd:outcome==='drift'&&reads?92:hwnd}
        if(cmd==='app.activate'){hwnd=81;return {ok:true,hwnd,app:'explorer'}}
        if(cmd==='uia.controls'&&hwnd===81){if(clickedOnce)reads++;return {...indexedControls(item()),hwnd}}
        if(cmd==='uia.info')return {...item(),targetRef:'file'}
        if(cmd==='click'){clickedOnce=true;return {ok:true,background:true,method:'select',verified:'selected'}}
      }})
    try{
      env.engine.startCommand('读取记事本编号，在资源管理器选中同名文件')
      await env.engine.activeRun.promise
      const s=env.engine.snapshot()
      assert.equal(s.phase,outcome==='ok'?'done':'error',outcome+s.message)
      assert.equal(clicked(env).length,1)
      assert.equal(reads,outcome==='ok'?2:1)
    }finally{await env.engine.dispose()}
  }
})

test('stage trail reports completed stages separately from remaining budget without goal text',async()=>{
  const env=makeEnv({scripts:['{"action":"finish","summary":"observed"}']})
  try{
    const e=env.engine
    assert.equal(e.snapshot().stageTrail,null)
    e.startCommand('查看标题\n查看菜单\n查看第一行',{staged:true})
    const run=e.activeRun
    await waitFor(()=>e.snapshot().confirm?.kind==='consent')
    e.confirmAnswer(e.snapshot().confirm.id,true)
    await run.promise
    assert.deepEqual(e.snapshot().stageTrail,{current:2,total:3,completed:1,awaiting:true,marks:'● ◆ ○'})
    e.stop()
    assert.equal(e.snapshot().stageTrail,null)
  }finally{await env.engine.dispose()}
})

test('stability report separates cold launch and rejects a restart or time reversal',async()=>{
  const {stabilitySummary}=await import('../scripts/accept-journey.mjs')
  const rows=[20,1,3].map((startupMs,i)=>({startupMs,kind:i?'warm':'cold',sinceStartMs:i*30000,secret:'PRIVATE'}))
  assert.deepEqual(stabilitySummary(rows),{count:3,scopeChanges:0,durationMs:60000,coldMs:20,warm:{n:2,median:2,p95:3},maxWarmMs:3})
  assert.throws(()=>stabilitySummary([...rows,rows[0]]))
  assert.throws(()=>stabilitySummary(rows.reverse()))
})

test('Office guidance refuses a duplicate, a different host and a worksheet in a presentation',async()=>{
  for(const [name,app,dup] of [['Excel','sheet',true],['Excel','document',false],['PPT','slides',false]]){
    const scope={hwnd:81,browserView:'doc'}
    const item=withControl({role:'ControlType.TabItem',name:'demo'})
    const env=makeEnv({options:{settings:{mode:'guide',streamingConsent:true}},
      frames:[{...makeFrame(1),foregroundHwnd:81,app,browserView:'doc'}],
      helperHandler(cmd){
        if(cmd==='window.current')return {ok:true,...scope}
        if(cmd==='uia.controls')return {...indexedControls(...(dup?[item,withControl({...item.element,runtimeId:'2.4'})]:[item])),...scope}
      }})
    try{
      env.engine.startCommand('标出'+name+' 工作表「demo」')
      await env.engine.activeRun.promise
      assert.match(env.engine.snapshot().summary,/唯一定位/)
      assert.equal(env.model.requests.length+env.images.length+clicked(env).length,0)
    }finally{await env.engine.dispose()}
  }
})

test('workbook tab requires the named host, one Select and the same document on readback',async()=>{
  for(const app of ['sheet','wpsSheet','document']){
    let selected=false
    const scope={hwnd:81,browserView:'book'}
    const item=()=>withControl({role:'ControlType.TabItem',name:'合计',checkedState:selected})
    const env=makeEnv({options:{settings:{mode:'background',routeMode:'auto',streamingConsent:true}},
      frames:[1,2].map(i=>({...makeFrame(i,[i]),foregroundHwnd:81,app,browserView:'book'})),
      helperHandler(cmd,args){
        if(cmd==='window.current')return {ok:true,...scope}
        if(cmd==='uia.controls')return {...indexedControls(item()),...scope}
        if(cmd==='uia.info')return {...item(),targetRef:'tab'}
        if(cmd==='click'){
          assert.equal(args.expectedToggle,'TabOff')
          selected=true
          return {ok:true,background:true,method:'select',verified:'selected'}
        }
      }})
    try{
      env.engine.startCommand(app==='wpsSheet'?'选中 WPS 标签「合计」':'选中 Excel 标签「合计」')
      await env.engine.activeRun.promise
      assert.equal(env.engine.snapshot().phase,app==='document'?'error':'done',env.engine.snapshot().message)
      assert.equal(clicked(env).length,app==='document'?0:1)
      assert.equal(env.model.requests.length+env.images.length,0)
    }finally{await env.engine.dispose()}
  }
})

test('table paste review counts uneven rows, flags formula-like cells and omits field values',async()=>{
  const {riskForAction}=await import('../lib/v2/safety.js')
  for(const process of ['excel.exe','et','wps']){
    const risk=riskForAction({action:'type',text:'PRIVATE\t42\r\n\u200b＝A2'},{uiInfo:{window:{process}}})
    assert.equal(risk.level,3)
    assert.match(risk.reason,/2 行、最多 2 列.*不一致.*公式/)
    assert.doesNotMatch(risk.reason,/PRIVATE|A2/)
    const plain=riskForAction({action:'type',text:'abc\tdef'},{uiInfo:{window:{process}}})
    assert.equal(plain.level,3)
    assert.match(plain.reason,/1 行、最多 2 列/)
    assert.doesNotMatch(plain.reason,/公式/)
  }
})

test('named read-only workspaces reject another document before image upload',async()=>{
  for(const [goal,app,view,ok] of [
    ['只读核对 Excel 表头','sheet','doc',true],
    ['在 Word 中只读提取日期','sheet','doc',false],
    ['只读查看 PowerPoint 标题','slides','other',false],
    ['在 VS Code 只读总结代码','vscode','doc',true],
    ['在 WPS 中只读查看表头','wpsSheet',undefined,false]
  ]){
    const env=makeEnv({options:{settings:{streamingConsent:true}},
      frames:[{...makeFrame(1),foregroundHwnd:81,app,browserView:'doc'}],
      scripts:['{"action":"click","x":12,"y":22}'],
      helperHandler(cmd){if(cmd==='window.current')return {ok:true,hwnd:81,browserView:view}}})
    try{
      env.engine.startCommand(goal)
      await env.engine.activeRun.promise
      assert.equal(env.model.requests.length,ok?1:0,goal)
      assert.equal(env.images.length,ok?1:0)
      assert.equal(clicked(env).length,0)
      assert.equal(env.engine.snapshot().phase,'error')
    }finally{await env.engine.dispose()}
  }
})

test('live three-window suite needs a provider and reserves eight turns before starting',async()=>{
  const {runThreeWindows,runSuite}=await import('../scripts/accept-journey.mjs')
  await assert.rejects(runThreeWindows(null,null),/adapter/)
  let entered=false
  const short=await runSuite({llm:{}},{},{scenario:'relay',runs:1,limit:7},async()=>{entered=true})
  assert.equal(short.attempted,0)
  assert.equal(entered,false)
})

test('Office sample runs the actual stage validator before handing off a rectangle',async()=>{
  const {officeTransfer}=await import('../scripts/accept-journey.mjs')
  assert.equal(officeTransfer('B2:D4'),'B2:D4')
  for(const v of ['=B2:D4','C2:B2','B2:D4\nstart','XFE1:XFE2'])assert.throws(()=>officeTransfer(v))
})
