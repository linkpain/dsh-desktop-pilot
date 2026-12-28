/** DSH Desktop Pilot: a Host-side voice/screenshot/action controller for Windows. */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { HelperClient } from './lib/helper-client.js'
import { acceptWebSocketUpgrade } from './lib/v2/ws-server.js'
import { createV2Engine } from './lib/v2/engine.js'
import { currentModel, listProviders, listModels, listModelGroups, plannerModel, probeDsh } from './lib/v2/dsh-models.js'
import { loopback, credentialName, endpointOf, probeCompatible } from './lib/v2/compatible.js'
import { listCompatibleModels, providerPresets } from './lib/v2/model-catalog.js'
import { PROTOCOLS, validGeminiModel } from './lib/v2/model-protocols.js'
import { resolveSttProvider } from './lib/v2/stt.js'
import { createVoiceBus } from './lib/v2/voice.js'
import { resolveRealtimeConfig } from './lib/v2/realtime/config.js'
import { createRealtimeService } from './lib/v2/realtime/service.js'
import { NATIVE_REALTIME_TOOLS } from './lib/v2/realtime/tools.js'
import {
  BRAIN_MODES,
  MODES,
  REALTIME_BACKENDS,
  EMERGENCY_KEYS,
  normalizeSettings,
  createSettingsStore,
  resolveCredential,
  credentialInfo,
  setCredential,
  clearCredential,
} from './lib/v2/settings.js'
import { createUsageTracker, hourlyEstimate } from './lib/v2/usage.js'
import {
  MAX_STEPS,
  SYSTEM_PROMPT,
  actionLabel,
  buildUserPrompt,
  normalizeCommand,
  parseModelAction,
} from './lib/protocol.js'

const here = dirname(fileURLToPath(import.meta.url))
const VERSION = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')).version
const HELPER_SCRIPT = join(here, 'native', 'DesktopPilotHelper.ps1')
const MAX_BODY_BYTES = 4_500_000
const EMERGENCY_KEY = 'F9'

export const inject = ['webServer', 'llm', 'attachments', 'agentDefaultModel', 'credentials']

class StopRequested extends Error {
  constructor(reason = 'user') {
    super('Desktop Pilot run stopped')
    this.name = 'StopRequested'
    this.reason = reason
  }
}

function httpError(statusCode, message) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

function isStop(run, error) {
  return run.controller.signal.aborted || error instanceof StopRequested || error?.name === 'AbortError'
}

function assertAlive(run) {
  if (run.controller.signal.aborted) throw new StopRequested(run.stopReason ?? 'user')
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new StopRequested()); return }
    const timer = setTimeout(() => { cleanup(); resolve() }, Math.max(0, ms))
    const onAbort = () => { clearTimeout(timer); cleanup(); reject(new StopRequested()) }
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function errorText(error) {
  if (!error) return '未知错误'
  const message = typeof error === 'string' ? error : error.message || String(error)
  return String(message).replace(/\s+/g, ' ').trim().slice(0, 500) || '未知错误'
}

/** Speech is optional: the plugin must load and accept typed commands without a speech provider. */
function speechService(ctx) {
  try { return (typeof ctx.get === 'function' ? ctx.get('speechToText') : null) ?? ctx.speechToText ?? null } catch { return null }
}

function readFailure(reason) {
  const failure = reason?.failure
  if (!failure) return '模型没有返回错误详情'
  const pieces = [failure.message, failure.reason, failure.description, failure.code]
    .filter(item => typeof item === 'string' && item.trim())
  if (pieces.length) return pieces.join(' · ').slice(0, 500)
  try { return JSON.stringify(failure).slice(0, 500) } catch { return '模型请求失败' }
}

async function readJsonBody(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.byteLength
    if (bytes > MAX_BODY_BYTES) throw httpError(413, '录音或请求太大。请缩短录音后再试。')
    chunks.push(chunk)
  }
  if (bytes === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw httpError(400, '请求内容不是有效的 JSON')
  }
}

function sendJson(res, status, payload) {
  if (res.headersSent) { res.end(); return }
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

/**
 * Build the controller separately from Cordis registration so tests can
 * inject a fake helper and exercise the state machine with plain Node.
 */
export function createPilot(ctx, options = {}) {
  const helper = options.helper ?? new HelperClient({ scriptPath: HELPER_SCRIPT })
  const makeRunId = options.runIdFactory ?? (() => randomUUID())
  const logger = options.logger ?? console

  const state = {
    phase: 'idle',
    message: '待命',
    transcript: '',
    summary: '',
    error: '',
    step: 0,
    maxSteps: MAX_STEPS,
    actions: [],
    runId: null,
    startedAt: null,
    finishedAt: null,
    updatedAt: Date.now(),
  }
  let activeRun = null
  let disposed = false

  function patch(patchObject) {
    Object.assign(state, patchObject)
    state.updatedAt = Date.now()
  }

  function snapshot() {
    return { ...state, actions: state.actions.map(action => ({ ...action })) }
  }

  function selectionSnapshot() {
    try { return ctx.agentDefaultModel?.currentSelection?.() ?? null } catch { return null }
  }

  function abortRun(run, reason) {
    if (!run || run.finished || run.controller.signal.aborted) return
    run.stopReason = reason
    patch({ message: reason === 'hotkey' ? `收到 ${EMERGENCY_KEY} 急停，正在停止…` : '正在停止…' })
    run.controller.abort(new StopRequested(reason))
  }

  async function saveFrame(run, frame) {
    const bytes = await readFile(frame.path)
    await unlink(frame.path).catch(() => {})
    assertAlive(run)
    if (!bytes.byteLength) throw new Error('截图文件是空的')
    const ref = await ctx.attachments.saveImage({
      data: bytes,
      mediaType: frame.mime || 'image/jpeg',
      name: 'desktop-pilot-frame.jpg',
    })
    assertAlive(run)
    return ref
  }

  async function askModel(run, prompt, imageRef) {
    const selection = ctx.agentDefaultModel.currentSelection()
    if (!selection?.provider || !selection?.model) throw new Error('没有可用的 DSH 默认模型，请先在模型设置里选择一个支持看图的模型')
    let text = ''
    let finishKind = null
    let failure = null
    const stream = ctx.llm.stream({
      provider: selection.provider,
      model: selection.model,
      system: SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image', attachment: imageRef },
        ],
      }],
      maxTokens: 4096,
      signal: run.controller.signal,
    })
    for await (const chunk of stream) {
      assertAlive(run)
      if (chunk.type === 'text-delta') text += chunk.text
      else if (chunk.type === 'finish') {
        finishKind = chunk.reason?.kind ?? null
        failure = chunk.reason?.failure ?? null
      }
    }
    assertAlive(run)
    if (finishKind === 'error') throw new Error(`模型请求失败：${readFailure({ failure })}`)
    if (finishKind === 'aborted') throw new Error('模型生成被中止')
    if (!text.trim()) throw new Error('模型没有返回文字动作（可能是当前模型不支持图片输入）')
    return text
  }

  async function executeAction(run, action) {
    assertAlive(run)
    switch (action.action) {
      case 'move':
        return await helper.request('move', { x: action.x, y: action.y })
      case 'click':
      case 'double_click':
      case 'right_click':
        return await helper.request('click', {
          x: action.x, y: action.y,
          button: action.action === 'right_click' ? 'right' : 'left',
          count: action.action === 'double_click' ? 2 : 1,
        })
      case 'drag':
        return await helper.request('drag', {
          x1: action.x1, y1: action.y1, x2: action.x2, y2: action.y2, duration: action.duration,
        })
      case 'scroll':
        return await helper.request('scroll', {
          deltaY: action.deltaY,
          ...(action.x !== undefined ? { x: action.x, y: action.y } : {}),
        })
      case 'type':
        return await helper.request('type', { text: action.text })
      case 'key':
        return await helper.request('key', { keys: action.keys })
      case 'wait':
        await sleepAbortable(action.ms, run.controller.signal)
        return { ok: true }
      default:
        throw new Error(`不支持的动作：${action.action}`)
    }
  }

  async function executeRun(run) {
    patch({ phase: 'starting', message: '正在准备桌面控制助手…' })
    assertAlive(run)
    const ping = await helper.request('ping')
    if (!ping?.ok || !ping.screen?.width || !ping.screen?.height) throw new Error('桌面控制助手没有返回有效的屏幕信息')
    // Consume any F9 press from before this run started, then arm the watchdog.
    // Otherwise a stale key state could immediately cancel a fresh command.
    await helper.request('poll')
    run.allowHotkey = true
    assertAlive(run)

    for (let step = 1; step <= MAX_STEPS; step++) {
      run.step = step
      assertAlive(run)
      patch({ step, phase: 'thinking', message: `第 ${step}/${MAX_STEPS} 步：正在看屏幕…` })
      const frameShot = await helper.request('capture', {})
      if (!frameShot?.ok || !frameShot.path) throw new Error(`截屏失败：${errorText(frameShot?.error)}`)
      const frame = {
        path: frameShot.path,
        mime: frameShot.mime || 'image/jpeg',
        width: frameShot.width,
        height: frameShot.height,
        cursor: frameShot.cursor,
      }
      assertAlive(run)
      const imageRef = await saveFrame(run, frame)
      assertAlive(run)
      patch({ message: `第 ${step}/${MAX_STEPS} 步：正在思考下一步…` })
      const raw = await askModel(
        run,
        buildUserPrompt({ command: run.command, step, maxSteps: MAX_STEPS, frame, history: run.history }),
        imageRef,
      )
      let action
      try {
        action = parseModelAction(raw, frame)
      } catch (error) {
        throw new Error(`模型返回的动作无效：${errorText(error)}`)
      }
      assertAlive(run)

      if (action.action === 'finish') {
        patch({ phase: 'done', message: action.summary, summary: action.summary, step })
        run.finished = true
        return
      }
      if (action.action === 'ask_user') {
        const message = `需要你确认：${action.question}`
        patch({ phase: 'done', message, summary: message, step })
        run.finished = true
        return
      }

      const label = actionLabel(action)
      patch({ phase: 'acting', message: `第 ${step}/${MAX_STEPS} 步：${action.say || label}` })
      const result = await executeAction(run, action)
      if (result?.error === 'STOP_PRESSED') {
        abortRun(run, 'hotkey')
        throw new StopRequested('hotkey')
      }
      assertAlive(run)
      if (!result?.ok) throw new Error(`操作失败：${errorText(result?.error)}`)
      const record = { step, action: action.action, label, ok: true, ...(action.say ? { say: action.say } : {}) }
      run.history.push(record)
      state.actions.push(record)
      if (state.actions.length > 20) state.actions.splice(0, state.actions.length - 20)
      patch({ phase: 'waiting', message: `已执行：${label}。等待界面响应…` })
      if (action.action !== 'move' && action.action !== 'wait') {
        await sleepAbortable(450, run.controller.signal)
      }
      assertAlive(run)
    }

    const limitMessage = `已达到单次指令的 ${MAX_STEPS} 步上限并停止。任务可能还没完成，可以继续发一条更具体的指令。`
    patch({ phase: 'done', message: limitMessage, summary: limitMessage })
    run.finished = true
  }

  function startCommand(input) {
    if (disposed) throw httpError(503, '插件已停用')
    let command
    try { command = normalizeCommand(input) } catch (error) { throw httpError(400, errorText(error)) }
    if (activeRun) throw httpError(409, '有一个指令正在执行。先点「停止」或按 F9，再试下一条。')
    const controller = new AbortController()
    const run = {
      id: makeRunId(),
      command,
      controller,
      step: 0,
      history: [],
      stopReason: null,
      finished: false,
      allowHotkey: false,
      polling: false,
      watchdog: null,
      promise: null,
    }
    activeRun = run
    patch({
      phase: 'starting',
      message: '已收到指令，正在准备…',
      transcript: command,
      summary: '',
      error: '',
      step: 0,
      actions: [],
      runId: run.id,
      startedAt: Date.now(),
      finishedAt: null,
    })
    const watchdog = setInterval(async () => {
      if (!run.allowHotkey || run.finished || run.controller.signal.aborted || run.polling) return
      run.polling = true
      try {
        const reply = await helper.request('poll')
        if (reply?.ok && reply.pressed) abortRun(run, 'hotkey')
      } catch { /* helper failures surface through the main request path */ }
      finally { run.polling = false }
    }, 150)
    watchdog.unref?.()
    run.watchdog = watchdog
    run.promise = (async () => {
      try {
        await executeRun(run)
      } catch (error) {
        if (isStop(run, error)) {
          const message = run.stopReason === 'hotkey'
            ? `已急停（${EMERGENCY_KEY}）。已经执行的操作不会撤回。`
            : '已停止当前任务。已经执行的操作不会撤回。'
          patch({ phase: 'done', message, summary: message, error: '' })
        } else {
          const message = errorText(error)
          patch({ phase: 'error', message, error: message })
          logger.warn?.('[dsh-desktop-pilot] run failed:', message)
        }
      } finally {
        run.finished = true
        clearInterval(watchdog)
        patch({ finishedAt: Date.now() })
        if (activeRun === run) activeRun = null
      }
    })()
    return { runId: run.id }
  }

  function stop(reason = 'user') {
    if (activeRun) abortRun(activeRun, reason)
  }

  async function transcribe(audioBase64, language) {
    if (typeof audioBase64 !== 'string' || audioBase64.length === 0) throw httpError(400, '缺少录音数据')
    if (audioBase64.length > 3_800_000) throw httpError(413, '录音太长了，请控制在约 30 秒以内')
    const audio = Buffer.from(audioBase64, 'base64')
    if (audio.byteLength < 44) throw httpError(400, '录音内容为空，请重录')
    const speech = speechService(ctx)
    if (!speech?.resolve || !speech?.transcribe) {
      throw httpError(503, '当前 DSH 没有可用的语音识别服务，请直接打字下指令')
    }
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(new Error('timeout')), 45_000)
    try {
      const spec = await speech.resolve({
        audio: new Uint8Array(audio), language: language === 'en' ? 'en' : 'zh',
      })
      assertNotDisposed()
      const transcript = await speech.transcribe(spec, abort.signal)
      const text = typeof transcript?.text === 'string' ? transcript.text.trim() : ''
      if (!text) throw httpError(422, '没有识别到语音。请靠近麦克风再说一次，或者直接打字。')
      return { ...transcript, text }
    } catch (error) {
      if (error?.statusCode) throw error
      if (abort.signal.aborted) throw httpError(504, '语音识别超时。请检查网络后重试，或者直接打字。')
      throw httpError(502, `语音识别失败：${errorText(error)}。可以检查 DSH 的语音设置，或直接打字。`)
    } finally {
      clearTimeout(timer)
      abort.abort()
    }
  }

  function assertNotDisposed() {
    if (disposed) throw httpError(503, '插件已停用')
  }

  function status() {
    return {
      ok: true,
      version: VERSION,
      state: snapshot(),
      selection: selectionSnapshot(),
      helper: helper.status?.() ?? { running: false },
      emergencyKey: EMERGENCY_KEY,
      speechAvailable: Boolean(speechService(ctx)?.transcribe),
    }
  }

  async function dispose() {
    disposed = true
    if (activeRun) {
      activeRun.finished = true
      clearInterval(activeRun.watchdog)
      activeRun.controller.abort(new StopRequested('dispose'))
      activeRun = null
    }
    await helper.dispose?.()
  }

  return {
    startCommand,
    stop,
    transcribe,
    status,
    dispose,
    snapshot,
    get activeRun() { return activeRun },
  }
}

/** Cordis entry: same-origin HTTP routes plus the authenticated event stream. */
export function apply(ctx, options = {}) {
  const logger = options.logger ?? console
  const env = options.env ?? process.env
  const settingsStore = options.settingsStore ?? createSettingsStore({
    ...(options.settingsPath ? { filePath: options.settingsPath } : {}),
    logger,
  })
  const usageTracker = options.usageTracker ?? createUsageTracker({
    ...(options.usagePath ? { filePath: options.usagePath } : {}),
    logger,
  })
  const clients = new Set()
  // Only the most recently tested DSH route can supersede a negative
  // capability hint. Never persist it or change the host's model settings.
  let visionTest = null
  const engine = createV2Engine(ctx, {
    historyPath: settingsStore.filePath,
    ...(options.engine ?? {}),
    verifiedVision: () => visionTest?.passed ? visionTest.selection : null,
    logger,
    // A persisted boolean has no binding to the current DSH account or physical
    // display. Ask once per host session before sharing an actual screen.
    settings: options.engine?.settings ?? { ...settingsStore.get(), streamingConsent: false },
    usage: options.engine?.usage ?? usageTracker,
    updateSettings: options.engine?.updateSettings ?? (async patch => settingsStore.update(patch)),
    hasUi: options.engine?.hasUi ?? (() => clients.size > 0),
  })
  const realtimeConfig = options.realtimeConfig ?? resolveRealtimeConfig({ env })
  const realtime = options.realtime ?? createRealtimeService({
    engine,
    config: realtimeConfig,
    logger,
    usageTracker,
    tools: NATIVE_REALTIME_TOOLS,
    ...(options.realtimeOptions ?? {}),
  })
  const voice = createVoiceBus({
    engine,
    sendPrivate: (connection, type, data) => connection.sendJson(makeEvent(type, data)),
    stt: options.stt ?? resolveSttProvider(ctx),
    realtime,
    ...(options.voice ?? {}),
  })
  const manageRealtime = !options.realtime
  let refreshChain = Promise.resolve()

  async function realtimeConfigFromSettings() {
    const current = settingsStore.get()
    const geminiApiKey = await resolveCredential(ctx, 'GEMINI_API_KEY', env)
    const openaiApiKey = await resolveCredential(ctx, 'OPENAI_API_KEY', env)
    return resolveRealtimeConfig({
      env,
      options: {
        backend: current.brainMode === 'planner' ? 'off' : current.realtimeBackend,
        geminiApiKey,
        openaiApiKey,
        geminiModel: current.geminiModel,
        openaiModel: current.openaiModel,
        speak: current.ttsEnabled,
      },
    })
  }

  function refreshRealtime() {
    if (!manageRealtime || typeof realtime.reconfigure !== 'function') return Promise.resolve()
    refreshChain = refreshChain.then(async () => {
      const next = await realtimeConfigFromSettings()
      await realtime.reconfigure(next)
    }).catch(error => {
      logger.warn?.('[dsh-desktop-pilot] realtime refresh failed:', errorText(error))
    })
    return refreshChain
  }

  async function credentialsPayload() {
    const selection = plannerModel(ctx, settingsStore.get())
    return {
      ...(selection?.endpoint ? { compatible: await credentialInfo(ctx, credentialName(selection.endpoint, selection.protocol), {}) } : {}),
      gemini: await credentialInfo(ctx, 'GEMINI_API_KEY', env),
      openai: await credentialInfo(ctx, 'OPENAI_API_KEY', env),
    }
  }

  // A draft can be tested before a model or key is saved. Stored credentials
  // are accessible only on explicit request for the exact active route.
  function draftRoute(body, needsModel) {
    const protocol = body.protocol ?? 'chat'
    let endpoint
    try { endpoint = endpointOf(body.endpoint, protocol) }
    catch (error) { throw httpError(400, error.message) }
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    if (needsModel && (!model || model.length > 256 || /[\x00-\x1f]/.test(model) ||
        (protocol === 'gemini' && !validGeminiModel(model)))) throw httpError(400, '请填写有效的视觉模型 ID')
    const selection = { protocol, endpoint, model, stream: body.stream === true }
    if (body.useSaved === true) {
      const current = plannerModel(ctx, settingsStore.get())
      if (body.apiKey || current?.endpoint !== endpoint || current.protocol !== protocol) {
        throw httpError(409, '当前接口已更改，请刷新后重试')
      }
      return { context: ctx, selection }
    }
    const key = body.apiKey ?? ''
    if (typeof key !== 'string' || !/^[\x21-\x7e]{0,4096}$/.test(key)) throw httpError(400, '请检查密钥格式')
    return { context: { credentials: { resolve: () => key } }, selection }
  }

  async function settingsPayload() {
    const current = engine.getSettings()
    return {
      ok: true,
      settings: current,
      defaultPlanner: currentModel(ctx),
      plannerProviders: await listProviders(ctx.llm),
      providerPresets,
      defaults: settingsStore.defaults,
      schema: { displays: true, modes: MODES, brainModes: BRAIN_MODES, realtimeBackends: REALTIME_BACKENDS, emergencyKeys: EMERGENCY_KEYS },
      credentials: await credentialsPayload(),
      hourly: hourlyEstimate(current),
      usage: usageTracker.snapshot(),
      realtime: realtime.status(),
    }
  }

  void refreshRealtime()
  const currentStatus = () => ({ ...engine.status(), voice: voice.status(), realtime: realtime.status() })
  const broadcast = event => {
    for (const client of clients) {
      try { client.sendJson(event) } catch { /* the close handler removes dead clients */ }
    }
  }
  const unsubscribe = engine.subscribe(event => {
    broadcast(event)
    if (event.type === 'voice.shutdown') {
      void voice.stopAll(event.data.reason).catch(() => logger.warn?.('[dsh-desktop-pilot] voice shutdown failed'))
    }
    if (event.type === 'task.updated' && event.data.state.phase === 'paused' &&
        !event.data.state.speechPaused && !event.data.state.finishedAt) {
      void voice.stopAll('pause').catch(() => logger.warn?.('[dsh-desktop-pilot] pause: voice shutdown failed'))
    }
  })
  const makeEvent = (type, data = {}) => ({
    type,
    id: randomUUID(),
    session: engine.sessionId,
    ts: Date.now(),
    epoch: engine.snapshot().epoch,
    data,
  })

  function stopAll() {
    engine.stop('user')
    return voice.stopAll('user')
  }

  function handleClientEvent(connection, raw) {
    let message
    try {
      message = JSON.parse(raw)
    } catch {
      connection.sendJson(makeEvent('error', { message: '事件不是有效的 JSON' }))
      return
    }
    if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.type !== 'string') {
      connection.sendJson(makeEvent('error', { message: '事件缺少 type' }))
      return
    }
    const allowed = new Set(['type', 'id', 'session', 'ts', 'epoch', 'data'])
    const unknown = Object.keys(message).find(key => !allowed.has(key))
    if (unknown) {
      connection.sendJson(makeEvent('error', { message: `事件包含未知字段：${unknown.slice(0, 40)}` }))
      return
    }
    const data = message.data && typeof message.data === 'object' && !Array.isArray(message.data) ? message.data : {}
    try {
      switch (message.type) {
        case 'session.create':
          connection.sendJson(makeEvent('session.created', currentStatus()))
          break
        case 'input.text': {
          const text = typeof data.text === 'string' ? data.text.trim() : ''
          if (!text) throw httpError(400, '指令不能为空')
          const rt = realtime.status()
          const native = engine.getSettings?.()?.brainMode !== 'planner'
          if (native && rt.connected) {
            void realtime.sendText(text)
            connection.sendJson(makeEvent('command.accepted', { runId: null, engine: 'realtime' }))
          } else if (rt.active) {
            throw httpError(409, '实时会话正在连接，请等待或先停止会话')
          } else {
            const result = engine.startCommand(text)
            connection.sendJson(makeEvent('command.accepted', { runId: result.runId, engine: 'planner' }))
          }
          break
        }
        case 'input.cancel':
        case 'stop':
          void stopAll().then(() => connection.sendJson(makeEvent('ack', { type: message.type })))
            .catch(error => logger.warn?.('[dsh-desktop-pilot] stop failed:', errorText(error)))
          break
        case 'ping':
          connection.sendJson(makeEvent('pong', {}))
          break
        case 'confirm.answer':
          connection.sendJson(makeEvent('ack', {
            type: message.type,
            id: typeof data.id === 'string' ? data.id : '',
            accepted: engine.confirmAnswer(data.id, data.approved, data.note),
          }))
          break
        case 'voice.start':
        case 'voice.interrupt':
        case 'voice.mute':
        case 'voice.stop':
        case 'voice.cancel':
          void voice.handleClientEvent(connection, message).catch(error => {
            connection.sendJson(makeEvent('voice.error', { message: errorText(error), code: 'VOICE_INTERNAL' }))
          })
          break
        default:
          connection.sendJson(makeEvent('error', { message: `未知事件：${String(message.type).slice(0, 60)}` }))
      }
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500
      connection.sendJson(makeEvent('error', { message: errorText(error), statusCode }))
    }
  }

  const routes = [
    {
      path: '/api/dsh-desktop-pilot/status',
      method: 'GET',
      async handle(req, res) {
        sendJson(res, 200, currentStatus())
      },
    },
    {
      path: '/api/dsh-desktop-pilot/transcribe',
      method: 'POST',
      async handle(req, res) {
        const body = await readJsonBody(req)
        const transcript = await engine.transcribe(body.audioBase64, body.language)
        sendJson(res, 200, { ok: true, ...transcript })
      },
    },
    {
      path: '/api/dsh-desktop-pilot/settings',
      method: null,
      async handle(req, res) {
        if (req.method === 'GET') {
          sendJson(res, 200, await settingsPayload())
          return
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req)
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, '设置内容必须是 JSON 对象')
          const patch = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : body
          for (const key of ['apiKey', 'plannerApiKey', 'geminiApiKey', 'openaiApiKey', 'GEMINI_API_KEY', 'OPENAI_API_KEY']) {
            if (Object.prototype.hasOwnProperty.call(patch, key)) {
              throw httpError(400, 'API Key 请通过 /api/dsh-desktop-pilot/api-key 单独保存')
            }
          }
          if (engine.changingCredentials) throw httpError(409, '请等待密钥更新完成')
          const previous = engine.getSettings()
          const proposed = normalizeSettings(patch, previous)
          for (const key of ['plannerProvider', 'plannerModel', 'reviewModel', 'fastModel', 'backupModel']) {
            if (key in patch && (typeof patch[key] !== 'string' || patch[key].trim().length > 256)) {
              throw httpError(400, '服务商和模型 ID 必须为不超过 256 个字符的文本')
            }
          }
          const custom = !proposed.plannerFollowDefault && proposed.plannerCompatible
          if ('plannerProtocol' in patch && !PROTOCOLS.includes(patch.plannerProtocol)) throw httpError(400, '不支持的模型协议')
          if (custom && proposed.plannerProtocol === 'gemini' && !validGeminiModel(proposed.plannerModel)) {
            throw httpError(400, '请填写 Gemini 模型 ID，不要添加地址或参数')
          }
          if (proposed.plannerEndpoint || custom) {
            try { proposed.plannerEndpoint = endpointOf(patch.plannerEndpoint ?? proposed.plannerEndpoint, proposed.plannerProtocol) }
            catch (error) { throw httpError(400, error.message) }
          }
          if (proposed.costLimit && !proposed.priceRate) throw httpError(400, '请填写每百万 Token 估价')
          if (proposed.routeMode === 'precise' && (!proposed.reviewModel ||
              [proposed.backupModel, plannerModel(ctx, proposed)?.model].includes(proposed.reviewModel))) {
            throw httpError(400, '精准策略需要与主模型、备用模型不同的复核模型')
          }
          if (proposed.localOnly && (!custom || !loopback(proposed.plannerEndpoint) || proposed.brainMode !== 'planner'))
            throw httpError(400, '本机模式需要 Planner 和本机自定义接口，例如 http://127.0.0.1:11434/v1')
          if (proposed.localOnly !== previous.localOnly && (voice.status().sessionSeq != null || realtime.status().active))
            throw httpError(409, '请先结束语音会话再切换本机模式')
          if (!proposed.plannerFollowDefault && ((!custom && !proposed.plannerProvider) || !proposed.plannerModel)) {
            throw httpError(400, '请填写服务商和模型 ID，或选择跟随 DSH 默认模型')
          }
          if ((engine.activeRun || realtime.status().active) && (proposed.mode !== previous.mode || proposed.monitor !== previous.monitor ||
              proposed.controlHints !== previous.controlHints ||
              proposed.streamingConsent !== previous.streamingConsent || proposed.physicalInputInterrupt !== previous.physicalInputInterrupt)) {
            throw httpError(409, '请先停止当前任务，再更改执行、安全或显示器设置')
          }
          const modelChanged = proposed.brainMode !== previous.brainMode ||
            proposed.reviewService !== previous.reviewService ||
            proposed.reviewModel !== previous.reviewModel ||
            proposed.fastModel !== previous.fastModel ||
            proposed.routeMode !== previous.routeMode ||
            proposed.localOnly !== previous.localOnly ||
            proposed.backupModel !== previous.backupModel ||
            proposed.callLimit !== previous.callLimit ||
            proposed.tokenLimit !== previous.tokenLimit ||
            proposed.priceRate !== previous.priceRate ||
            proposed.costLimit !== previous.costLimit ||
            proposed.plannerStream !== previous.plannerStream ||
            proposed.plannerFollowDefault !== previous.plannerFollowDefault ||
            proposed.plannerProtocol !== previous.plannerProtocol ||
            proposed.plannerCompatible !== previous.plannerCompatible || proposed.plannerEndpoint !== previous.plannerEndpoint ||
            (!proposed.plannerFollowDefault && (proposed.plannerProvider !== previous.plannerProvider ||
              proposed.plannerModel !== previous.plannerModel))
          if (modelChanged && (engine.confirming || engine.activeRun)) throw httpError(409, '请先处理当前任务，再切换模型')
          if (modelChanged || proposed.mode !== previous.mode || proposed.monitor !== previous.monitor) proposed.streamingConsent = false
          if (modelChanged && visionTest) {
            const nextRoute = plannerModel(ctx, proposed)
            if (nextRoute?.endpoint || nextRoute?.provider !== visionTest.selection.provider ||
                nextRoute?.model !== visionTest.selection.model) visionTest = null
          }
          const next = settingsStore.update(proposed)
          engine.applySettings(next)
          await refreshRealtime()
          sendJson(res, 200, await settingsPayload())
          return
        }
        res.setHeader?.('Allow', 'GET, POST')
        sendJson(res, 405, { ok: false, error: '此接口不支持这个请求方法' })
      },
    },
    {
      path: '/api/dsh-desktop-pilot/displays',
      method: 'GET',
      async handle(req, res) {
        const info = await engine.helper.request('ping')
        const screens = Array.isArray(info?.screens) ? info.screens.slice(0, 8) : []
        sendJson(res, 200, { ok: true, displays: screens.map(({ width, height, dpi }, index) => ({
          index, width, height, scale: Math.round((dpi || 96) * 100 / 96),
        })) })
      },
    },
    {
      path: '/api/dsh-desktop-pilot/models',
      method: null,
      async handle(req, res) {
        if (req.method === 'GET') {
          const providers = await listModelGroups(ctx.llm)
          sendJson(res, 200, { ok: true, providers, current: currentModel(ctx) })
          return
        }
        if (req.method !== 'POST') {
          res.setHeader?.('Allow', 'GET, POST')
          throw httpError(405, '此接口不支持这个请求方法')
        }
        const body = await readJsonBody(req)
        // Keep already-open settings pages working during a hot reload.
        if (body?.all === true) {
          const groups = await listModelGroups(ctx.llm)
          sendJson(res, 200, { ok: true, groups, current: currentModel(ctx) })
          return
        }
        if (body?.draft === true) {
          const { context, selection } = draftRoute(body, false)
          try {
            const catalog = await listCompatibleModels(context, selection, options.engine?.fetchImpl)
            sendJson(res, 200, { ok: true, ...catalog })
          } catch (error) { throw httpError(502, errorText(error)) }
          return
        }
        const provider = body?.provider
        const providers = await listProviders(ctx.llm)
        if (!providers.some(item => item.id === provider)) throw httpError(400, '请先选择已注册的 DSH 服务商')
        let models
        try { models = await listModels(ctx.llm, provider) }
        catch { throw httpError(502, '无法读取模型目录，可手动填写模型 ID') }
        sendJson(res, 200, { ok: true, provider, models })
      },
    },
    {
      path: '/api/dsh-desktop-pilot/probe',
      method: 'POST',
      async handle(req, res) {
        const body = await readJsonBody(req)
        if (body?.dsh === true) {
          const { provider, model } = body
          if (![provider, model].every(s => typeof s === 'string' && s.trim() && s.length <= 256)) {
            throw httpError(400, '请先选择 DSH 服务商和模型')
          }
          if (body.followDefault === true) {
            const active = currentModel(ctx)
            if (active?.provider !== provider || active?.model !== model) throw httpError(409, 'DSH 默认模型已切换，请刷新')
          } else {
            if (!(await listProviders(ctx.llm)).some(p => p.id === provider)) throw httpError(400, '请选择 DSH 服务商')
            let models
            try { models = await listModels(ctx.llm, provider) }
            catch { throw httpError(502, '无法读取 DSH 模型列表') }
            const found = models.find(m => m.id === model)
            if (!found) throw httpError(400, '模型已不在 DSH 目录中，请刷新列表')
          }
          const test = { selection: { provider, model }, passed: false }
          visionTest = test
          try {
            const result = await probeDsh(ctx, test.selection)
            test.passed = result.matched
            sendJson(res, 200, { ok: true, ...result })
          } catch (error) { throw httpError(502, errorText(error)) }
          return
        }
        const { context, selection } = body?.draft === true ? draftRoute(body, true)
          : { context: ctx, selection: plannerModel(ctx, settingsStore.get()) }
        if (body?.draft !== true && (!selection?.endpoint || selection.endpoint !== body?.endpoint || selection.model !== body?.model ||
            (body?.protocol ?? 'chat') !== selection.protocol)) {
          throw httpError(409, '请先保存并核对兼容接口地址和模型')
        }
        try {
          const result = await probeCompatible(context, selection, options.engine?.fetchImpl)
          sendJson(res, 200, { ok: true, ...result })
        } catch (error) { throw httpError(502, errorText(error)) }
      },
    },
    {
      path: '/api/dsh-desktop-pilot/api-key',
      method: 'POST',
      async handle(req, res) {
        const body = await readJsonBody(req)
        const provider = body?.provider
        if (!['gemini', 'openai', 'compatible'].includes(provider)) throw httpError(400, '未知的密钥服务商')
        const selection = plannerModel(ctx, settingsStore.get())
        if (provider === 'compatible' && (!selection?.endpoint || body.endpoint !== selection.endpoint ||
            (body.protocol ?? 'chat') !== selection.protocol || engine.activeRun || engine.snapshot().canResume)) {
          throw httpError(409, '请结束任务并保存兼容接口设置后再配置密钥')
        }
        const name = provider === 'compatible' ? credentialName(selection.endpoint, selection.protocol)
          : provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY'
        const save = async () => {
          try {
            if (body.clear === true) await clearCredential(ctx, name)
            else await setCredential(ctx, name, body.apiKey)
          } catch (error) {
            throw httpError(400, '无法更新 API Key，请检查 DSH 凭据服务和密钥内容')
          }
        }
        if (provider === 'compatible') await engine.changeCredentials(save)
        else { await save(); await refreshRealtime() }
        sendJson(res, 200, { ok: true, credentials: await credentialsPayload(), realtime: realtime.status() })
      },
    },
    {
      path: '/api/dsh-desktop-pilot/usage',
      method: 'GET',
      async handle(req, res) {
        const current = settingsStore.get()
        sendJson(res, 200, {
          ok: true,
          usage: usageTracker.snapshot(),
          hourly: hourlyEstimate(current),
          realtime: realtime.status(),
        })
      },
    },
    {
      path: '/api/dsh-desktop-pilot/command',
      method: 'POST',
      async handle(req, res) {
        const body = await readJsonBody(req)
        if (realtime.status().active) throw httpError(409, '请先结束实时会话，再启动 Planner')
        const result = body.history !== undefined ? engine.taskHistory(body)
          : body.inspectMemory === true ? engine.inspectMemory(body.runId)
          : body.clearMemory === true ? engine.clearMemory(body.runId)
          : body.followUpTo !== undefined ? engine.followUp(body.followUpTo, body.text)
          : engine.startCommand(body.text, { staged: body.staged })
        sendJson(res, 200, { ok: true, ...result })
      },
    },
    {
      path: '/api/dsh-desktop-pilot/pause',
      method: 'POST',
      async handle(req, res) {
        const body = await readJsonBody(req)
        if (body?.realtimeId) {
          if (!realtime.pauseActions?.(body.realtimeId)) throw httpError(409, '实时会话已变化，请刷新状态')
        } else engine.pause(body?.runId)
        sendJson(res, 200, { ok: true })
      },
    },
    {
      path: '/api/dsh-desktop-pilot/resume',
      method: 'POST',
      async handle(req, res) {
        const body = await readJsonBody(req)
        if (body?.realtimeId) {
          if (!await realtime.resumeActions?.(body.realtimeId)) throw httpError(409, '无法恢复实时操作，请检查会话和屏幕状态')
          sendJson(res, 200, { ok: true })
          return
        }
        if (realtime.status().active) throw httpError(409, '请先结束实时会话')
        sendJson(res, 200, { ok: true, ...engine.resume(body?.runId, body?.replacement, body?.revision) })
      },
    },
    {
      path: '/api/dsh-desktop-pilot/stop',
      method: 'POST',
      async handle(req, res) {
        await readJsonBody(req).catch(() => ({}))
        await stopAll()
        sendJson(res, 200, { ok: true })
      },
    },
  ]

  for (const route of routes) {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path: route.path,
      auth: 'required',
      handler: async (req, res) => {
        try {
          if (route.method && req.method !== route.method) {
            res.setHeader?.('Allow', route.method)
            sendJson(res, 405, { ok: false, error: '此接口不支持这个请求方法' })
            return
          }
          await route.handle(req, res)
        } catch (error) {
          const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500
          sendJson(res, statusCode, { ok: false, error: errorText(error) })
        }
      },
    }))
  }

  ctx.effect(() => ctx.webServer.registerUpgrade({
    path: '/api/dsh-desktop-pilot/stream',
    auth: 'required',
    handler(req, socket, head) {
      const connection = acceptWebSocketUpgrade(req, socket, head)
      if (!connection) return
      clients.add(connection)
      connection.on('close', () => {
        clients.delete(connection)
        voice.disconnect(connection)
      })
      connection.on('error', () => {
        clients.delete(connection)
        voice.disconnect(connection)
      })
      connection.on('message', (raw, isBinary) => {
        if (isBinary) {
          voice.handleAudio(connection, raw)
          return
        }
        handleClientEvent(connection, raw)
      })
      connection.sendJson(makeEvent('session.created', currentStatus()))
    },
  }))

  ctx.effect(() => async () => {
    unsubscribe()
    await voice.dispose()
    for (const client of clients) {
      try { client.close(1001, 'plugin disposed') } catch { /* ignore */ }
    }
    clients.clear()
    await engine.dispose()
  })
}
