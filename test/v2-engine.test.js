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
      if (scenario === 'written') assert.match(env.engine.snapshot().message, /未自动重试/)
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
