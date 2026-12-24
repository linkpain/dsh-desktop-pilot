/**
 * Realtime backend session service (M3).
 *
 * Lifecycle: connect the configured provider, share the engine's continuous
 * perception, pump changed screen frames to the provider, forward mic PCM,
 * execute provider tool calls through the native helper, and relay provider
 * events (transcripts, tool results, usage, reconnect) to the HUD. Reconnects
 * and Gemini session resumption live in the provider base.
 *
 * No real API credentials are required for unit tests: providerFactory and
 * engine helper/perception can be injected.
 */
import { REALTIME_SYSTEM_PROMPT } from './prompt.js'
import { REALTIME_TOOLS, executeDesktopAction, normalizeAction, toolLabel } from './tools.js'
import { overlayForAction } from '../actions.js'
import { createGeminiLiveProvider } from './gemini-live.js'
import { createOpenAIRealtimeProvider } from './openai-realtime.js'

function errorText(error) {
  if (!error) return '未知错误'
  const message = typeof error === 'string' ? error : error.message || String(error)
  return String(message).replace(/\s+/g, ' ').trim().slice(0, 400) || '未知错误'
}

function defaultProviderFactory({ config, systemPrompt, tools, logger }) {
  const common = {
    apiKey: config.apiKey,
    model: config.model,
    url: config.url,
    systemPrompt,
    tools,
    speak: Boolean(config.speak),
    silenceMs: config.silenceMs,
    logger,
  }
  if (config.backend === 'gemini') return createGeminiLiveProvider(common)
  if (config.backend === 'openai') {
    return createOpenAIRealtimeProvider({
      ...common,
      transcribeModel: config.transcribeModel,
    })
  }
  throw new Error(`不支持的 Realtime 后端：${config.backend}`)
}

function targetOf(action) {
  if (!action || typeof action !== 'object') return ''
  if (Number.isFinite(action.x1) && Number.isFinite(action.y1) && Number.isFinite(action.x2) && Number.isFinite(action.y2)) {
    return `${Math.round(action.x1)},${Math.round(action.y1)} → ${Math.round(action.x2)},${Math.round(action.y2)}`
  }
  if (Number.isFinite(action.x) && Number.isFinite(action.y)) return `${Math.round(action.x)},${Math.round(action.y)}`
  if (typeof action.keys === 'string') return action.keys.slice(0, 80)
  if (typeof action.text === 'string') return `文本 ${action.text.length} 字符`
  return ''
}

export function createRealtimeService({
  engine,
  config,
  providerFactory = defaultProviderFactory,
  systemPrompt = REALTIME_SYSTEM_PROMPT,
  tools = REALTIME_TOOLS,
  logger = console,
  now = () => Date.now(),
  watchdogIntervalMs = 150,
  usageTracker = null,
} = {}) {
  if (!engine) throw new TypeError('RealtimeService 需要一个引擎')
  let available = Boolean(config?.available && config.backend && config.backend !== 'off' && config.apiKey)
  let provider = null
  let unsubscribe = null
  let starting = null
  let stopped = true
  let connected = false
  let epoch = 0
  let toolChain = Promise.resolve()
  let frameTimer = null
  let watchdogTimer = null
  let lifecycleTimer = null
  let framePumpBusy = false
  let polling = false
  let perceptionHeld = false
  let activeAction = false
  let takeoverUntil = 0
  let lastFrameGeneration = -1
  let lastError = ''
  let sessionStartedAt = null
  let lastUserActivityAt = now()
  const usage = {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    inputAudioTokens: 0,
    inputImageTokens: 0,
    outputAudioTokens: 0,
  }

  function status() {
    return {
      available,
      backend: config?.backend ?? 'off',
      model: config?.model ?? null,
      mode: executionMode(),
      provider: provider?.name ?? null,
      connected: Boolean(connected && provider),
      active: Boolean(provider),
      speak: Boolean(config?.speak),
      audioRate: config?.audioRate ?? null,
      outputAudioRate: config?.outputAudioRate ?? null,
      maxFps: config?.maxFps ?? null,
      supported: available,
      reason: config?.reason ?? null,
      lastError: lastError || null,
      startedAt: sessionStartedAt,
      usage: { ...usage },
    }
  }

  function publish(type, data = {}) {
    try {
      engine.publish(type, data)
    } catch (error) {
      logger?.warn?.('[dsh-desktop-pilot] realtime publish failed:', errorText(error))
    }
  }

  function publishState() {
    publish('realtime.state', status())
  }

  function startFrameLoop() {
    if (frameTimer) clearInterval(frameTimer)
    const fps = Number(config?.maxFps) > 0 ? Number(config.maxFps) : 1
    frameTimer = setInterval(() => { void pumpFrame(false) }, Math.max(200, Math.round(1000 / fps)))
    frameTimer.unref?.()
  }

  function stopFrameLoop() {
    if (frameTimer) {
      clearInterval(frameTimer)
      frameTimer = null
    }
  }

  function startWatchdog() {
    if (watchdogTimer) clearInterval(watchdogTimer)
    watchdogTimer = setInterval(async () => {
      if (polling || !provider || stopped) return
      polling = true
      try {
        const reply = await engine.helper?.request?.('poll')
        if (reply?.ok && reply.pressed) await emergencyStop()
        else if (reply?.ok && reply.userInput) handleUserInput()
      } catch { /* helper failures surface through the action path */ }
      finally { polling = false }
    }, watchdogIntervalMs)
    watchdogTimer.unref?.()
  }

  function stopWatchdog() {
    if (watchdogTimer) {
      clearInterval(watchdogTimer)
      watchdogTimer = null
    }
  }

  function touchActivity() {
    lastUserActivityAt = now()
  }

  function stopLifecycle() {
    if (lifecycleTimer) {
      clearInterval(lifecycleTimer)
      lifecycleTimer = null
    }
  }

  function startLifecycle() {
    stopLifecycle()
    lastUserActivityAt = now()
    lifecycleTimer = setInterval(() => {
      if (stopped || !provider) return
      const limits = engine.getSettings?.() || {}
      const limitMinutes = Number(limits.sessionLimitMinutes) || 0
      if (limitMinutes > 0 && sessionStartedAt && now() - sessionStartedAt >= limitMinutes * 60_000) {
        publish('voice.error', {
          message: `已达到单次 Realtime 会话 ${limitMinutes} 分钟上限，已断开；可以重新开始。`,
          code: 'SESSION_LIMIT',
        })
        void stop('session-limit')
        return
      }
      const idleSeconds = Number(limits.idleDisconnectSeconds) || 0
      if (idleSeconds > 0 && !activeAction && !engine.activeRun && now() - lastUserActivityAt >= idleSeconds * 1000) {
        publish('voice.error', {
          message: `Realtime 已空闲 ${idleSeconds} 秒，自动断开以节省费用；可以重新开始。`,
          code: 'IDLE_DISCONNECT',
        })
        void stop('idle')
      }
    }, 1000)
    lifecycleTimer.unref?.()
  }

  async function pumpFrame(force) {
    if (!provider || stopped || !connected || framePumpBusy) return
    framePumpBusy = true
    try {
      if (!engine.perception) return
      const frame = await engine.perception.latest({ force: Boolean(force) || lastFrameGeneration < 0 })
      if (!frame) return
      if (!force && frame.generation === lastFrameGeneration) return
      if (!provider.connected) return
      const sent = await provider.sendFrame(frame)
      if (sent) {
        lastFrameGeneration = frame.generation
        usageTracker?.frame?.(config.backend, 1)
      }
    } catch (error) {
      lastError = errorText(error)
      publish('realtime.error', { message: lastError })
    } finally {
      framePumpBusy = false
    }
  }

  function interruptForVoice() {
    epoch += 1
    const active = engine.activeRun
    if (active) engine.stop('voice')
    publish('voice.bargein', { mode: 'realtime' })
  }

  async function emergencyStop() {
    if (stopped) return
    epoch += 1
    if (engine.activeRun) engine.stop('hotkey')
    engine.hideOverlay?.()
    publish('voice.error', {
      message: '已急停（F9）。已经执行的操作不会撤回。',
      code: 'HOTKEY',
    })
    await stop('hotkey')
  }

  function executionMode() {
    return engine.mode || 'background'
  }

  function handleUserInput() {
    if (stopped) return
    if (engine.getSettings?.()?.physicalInputInterrupt === false) return
    const nowMs = now()
    if (nowMs < takeoverUntil) return
    takeoverUntil = nowMs + 1500
    const pendingConfirm = Boolean(engine.snapshot?.().confirm)
    if (!activeAction && !engine.activeRun && !pendingConfirm) return
    epoch += 1
    if (engine.activeRun || pendingConfirm) engine.stop('user-input')
    engine.hideOverlay?.()
    publish('voice.bargein', { mode: 'realtime', reason: 'user-input' })
  }

  async function handleEvent(event) {
    if (!event || typeof event.type !== 'string') return
    switch (event.type) {
      case 'ready':
        connected = true
        lastError = ''
        if (event.reconnected || event.resumed) lastFrameGeneration = -1
        publishState()
        break
      case 'reconnecting':
        connected = false
        publishState()
        break
      case 'error':
        lastError = event.message || 'Realtime provider 错误'
        publish('realtime.error', { message: lastError, ...(event.code ? { code: event.code } : {}) })
        break
      case 'closed':
        connected = false
        publishState()
        if (!stopped) void stop('provider-closed')
        break
      case 'input-transcript': {
        const text = typeof event.text === 'string' ? event.text : ''
        if (!text) break
        touchActivity()
        if (event.final) {
          publish('transcript.final', { text })
          engine.recordRealtimeTranscript?.(text)
        } else {
          publish('transcript.partial', { text })
        }
        break
      }
      case 'output-transcript': {
        const text = typeof event.text === 'string' ? event.text : ''
        if (text) publish('realtime.output', { text, final: Boolean(event.final) })
        break
      }
      case 'audio-output': {
        const mimeType = event.mimeType || 'audio/pcm'
        const ratePart = mimeType.split(';').map(part => part.trim()).find(part => part.toLowerCase().startsWith('rate='))
        const rate = ratePart ? Number(ratePart.slice(5)) : NaN
        publish('realtime.audio', {
          dataBase64: Buffer.from(event.data || []).toString('base64'),
          mimeType,
          sampleRate: Number.isFinite(rate) && rate > 0 ? rate : (config?.outputAudioRate ?? 24_000),
        })
        break
      }
      case 'speech-start':
        touchActivity()
        if (engine.activeRun) interruptForVoice()
        break
      case 'interrupted':
        interruptForVoice()
        break
      case 'tool-call':
        touchActivity()
        enqueueToolCall(event)
        break
      case 'tool-cancel':
        epoch += 1
        publish('realtime.toolcancelled', { ids: event.ids || [] })
        break
      case 'usage': {
        const u = event.usage || {}
        usage.inputTokens += Number(u.inputTokens) || 0
        usage.outputTokens += Number(u.outputTokens) || 0
        usage.totalTokens += Number(u.totalTokens) || 0
        usage.inputAudioTokens += Number(u.inputAudioTokens) || 0
        usage.inputImageTokens += Number(u.inputImageTokens) || 0
        usage.outputAudioTokens += Number(u.outputAudioTokens) || 0
        usageTracker?.record?.({ provider: config.backend, model: config.model, usage: u, taskId: engine.activeRun?.id ?? null })
        publish('realtime.usage', { usage: { ...usage } })
        break
      }
      case 'turn-complete':
        publish('realtime.turn', {})
        break
      case 'go-away':
        publish('realtime.goaway', { timeLeft: event.timeLeft })
        break
      default:
        break
    }
  }

  async function sendToolResult(event, result) {
    if (!provider || !provider.connected) return
    try {
      await provider.sendToolResult(event.id || '', event.name || '', result)
    } catch (error) {
      lastError = errorText(error)
      publish('realtime.error', { message: `发送工具结果失败：${lastError}` })
    }
  }

  async function executeTool(event, callEpoch) {
    const name = String(event.name || '')
    const args = event.args && typeof event.args === 'object' ? event.args : {}
    if (callEpoch !== epoch) return { ok: false, error: '已被新的语音指令打断' }
    if (name === 'say') {
      const text = typeof args.text === 'string' ? args.text.trim() : ''
      if (!text) return { ok: false, error: 'say 缺少 text' }
      publish('say', { text })
      publish('realtime.output', { text, final: true, fromTool: true })
      const mode = executionMode()
      const answer = { kind: 'answer', text, step: engine.snapshot?.().step ?? 0, mode }
      if (typeof engine.showOverlay === 'function') engine.showOverlay(answer)
      else publish('overlay', answer)
      return { ok: true }
    }
    if (name === 'task') {
      const goal = typeof args.goal === 'string' ? args.goal.trim() : ''
      if (!goal) return { ok: false, error: 'task 缺少 goal' }
      if (engine.activeRun) return { ok: false, error: '已有 Planner 任务在执行' }
      try {
        const result = engine.startCommand(goal)
        return { ok: true, runId: result.runId, note: 'Planner 已在后台开始执行' }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    }
    if (name === 'act') {
      if (engine.activeRun) return { ok: false, error: 'Planner 正在执行长任务，暂时不能直接 act' }
      let frame = null
      try { frame = await engine.perception?.latest?.({ force: false }) } catch { /* ignore */ }
      if (!frame) return { ok: false, error: '当前没有可用的屏幕画面' }
      let action
      try {
        action = normalizeAction(args, frame)
      } catch (error) {
        return { ok: false, error: `动作无效：${errorText(error)}` }
      }
      if (!['move', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'type', 'key', 'wait'].includes(action.action)) {
        return { ok: false, error: `act 不支持动作：${action.action}` }
      }
      if (callEpoch !== epoch) return { ok: false, error: '已被新的语音指令打断' }
      if (now() < takeoverUntil) return { ok: false, error: '检测到你在操作，已暂停自动动作' }
      const mode = executionMode()
      activeAction = true
      let gate = { approved: true, risk: null }
      try {
        await engine.syncPrivacy?.()
        if (typeof engine.confirmAction === 'function') {
          gate = await engine.confirmAction(action, {})
        }
      } catch (error) {
        activeAction = false
        return { ok: false, error: `无法确认该操作，已拒绝执行：${errorText(error)}` }
      }
      if (!gate?.approved) {
        activeAction = false
        return {
          ok: false,
          error: gate?.timedOut ? '确认请求超时，操作未执行' : gate?.cancelled ? '确认已取消，操作未执行' : '用户拒绝了该操作，未执行',
        }
      }
      if (callEpoch !== epoch) {
        activeAction = false
        return { ok: false, error: '已被新的语音指令打断' }
      }
      let result
      try {
        result = await executeDesktopAction(engine.helper, action, { mode })
      } catch (error) {
        return { ok: false, error: errorText(error) }
      } finally {
        activeAction = false
      }
      if (result?.error === 'STOP_PRESSED') {
        void emergencyStop()
        return { ok: false, error: '已急停（F9）' }
      }
      if (!result?.ok) return { ok: false, error: errorText(result?.error) }
      if (callEpoch !== epoch) return { ok: false, error: '检测到你在操作，已停止后续动作' }
      const label = toolLabel(action)
      const record = {
        action: action.action,
        label,
        ok: true,
        target: targetOf(action),
        ...(Number.isFinite(gate.risk?.level) ? { risk: gate.risk.level } : {}),
        ...(action.say ? { say: action.say } : {}),
      }
      let step = engine.snapshot?.().step ?? 0
      if (typeof engine.recordRealtimeAction === 'function') {
        const entry = engine.recordRealtimeAction(record)
        if (entry && Number.isFinite(entry.step)) step = entry.step
      } else {
        publish('act', { record })
      }
      const overlay = overlayForAction(action, {
        mode,
        step,
        label,
        result,
      })
      if (overlay) {
        if (typeof engine.showOverlay === 'function') engine.showOverlay(overlay)
        else publish('overlay', overlay)
      }
      return { ok: true, label, ...(result?.skipped ? { skipped: true, mode } : {}) }
    }
    return { ok: false, error: `未知工具：${name}` }
  }

  function enqueueToolCall(event) {
    const callEpoch = epoch
    toolChain = toolChain.then(async () => {
      if (stopped) return
      if (callEpoch !== epoch) {
        await sendToolResult(event, { ok: false, error: '已被新的语音指令打断' })
        return
      }
      let result
      try {
        result = await executeTool(event, callEpoch)
      } catch (error) {
        result = { ok: false, error: errorText(error) }
      }
      await sendToolResult(event, result)
      if (result?.ok && event.name === 'act') {
        lastFrameGeneration = -1
        void pumpFrame(true)
      }
    }).catch(error => {
      lastError = errorText(error)
      publish('realtime.error', { message: lastError })
    })
  }

  async function start() {
    if (!available) throw new Error(config?.reason ? `Realtime 未配置：${config.reason}` : 'Realtime 未配置')
    if (provider && connected) return
    if (starting) return starting
    stopped = false
    sessionStartedAt = now()
    lastUserActivityAt = now()
    Object.assign(usage, {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      inputAudioTokens: 0,
      inputImageTokens: 0,
      outputAudioTokens: 0,
    })
    starting = (async () => {
      try {
        if (typeof engine.ensureStreamingConsent === 'function') {
          const consented = await engine.ensureStreamingConsent()
          if (!consented) throw new Error('未授权读取屏幕，Realtime 未启动')
        }
        const instance = providerFactory({ config, systemPrompt, tools, logger })
        if (!instance) throw new Error('Realtime provider 创建失败')
        provider = instance
        connected = false
        lastError = ''
        lastFrameGeneration = -1
        unsubscribe = instance.onEvent(event => { void handleEvent(event) })
        if (engine.perception?.start) {
          await engine.perception.start()
          perceptionHeld = true
        }
        await engine.syncPrivacy?.()
        // Consume a stale F9 press before arming the realtime watchdog.
        try { await engine.helper?.request?.('poll') } catch { /* ignore */ }
        await instance.connect()
        if (stopped) {
          try { await instance.close() } catch { /* ignore */ }
          return
        }
        connected = true
        startFrameLoop()
        startWatchdog()
        startLifecycle()
        publishState()
        void pumpFrame(true)
      } catch (error) {
        lastError = errorText(error)
        try { unsubscribe?.() } catch { /* ignore */ }
        unsubscribe = null
        const instance = provider
        provider = null
        connected = false
        try { await instance?.close?.() } catch { /* ignore */ }
        if (perceptionHeld) {
          perceptionHeld = false
          try { await engine.perception.stop() } catch { /* ignore */ }
        }
        publishState()
        throw error
      } finally {
        starting = null
      }
    })()
    return starting
  }

  async function stop(reason = 'user') {
    if (stopped && !provider) return
    stopped = true
    epoch += 1
    engine.hideOverlay?.()
    if (unsubscribe) {
      try { unsubscribe() } catch { /* ignore */ }
      unsubscribe = null
    }
    stopFrameLoop()
    stopWatchdog()
    stopLifecycle()
    const instance = provider
    provider = null
    connected = false
    lastFrameGeneration = -1
    try { await instance?.close?.() } catch { /* ignore */ }
    if (perceptionHeld) {
      perceptionHeld = false
      try { await engine.perception?.stop?.() } catch { /* ignore */ }
    }
    publish('realtime.stopped', { reason })
    publishState()
  }

  async function sendAudio(pcm, sampleRate = 16_000) {
    if (!provider || !connected || stopped) return
    try {
      await provider.sendAudio(pcm, sampleRate)
    } catch (error) {
      lastError = errorText(error)
      publish('realtime.error', { message: `发送音频失败：${lastError}` })
    }
  }

  async function sendText(text) {
    if (!provider || !connected || stopped) return
    touchActivity()
    try { await provider.sendText(text) } catch (error) {
      lastError = errorText(error)
      publish('realtime.error', { message: `发送文本失败：${lastError}` })
    }
  }

  async function reconfigure(nextConfig) {
    const wasActive = Boolean(provider)
    config = nextConfig
    available = Boolean(config?.available && config.backend && config.backend !== 'off' && config.apiKey)
    if (wasActive) await stop('reconfigured')
    publishState()
    return status()
  }

  return {
    available,
    start,
    stop,
    reconfigure,
    sendAudio,
    sendText,
    status,
    get connected() { return Boolean(connected && provider) },
    get provider() { return provider },
  }
}
