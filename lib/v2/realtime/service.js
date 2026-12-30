import { taskOutline, controlIndex, localControlQuery, sameDialog } from '../planning.js'
import { markerIntent } from '../intent.js'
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
import { createHash, randomUUID } from 'node:crypto'
import { REALTIME_SYSTEM_PROMPT } from './prompt.js'
import { REALTIME_TOOLS, executeDesktopAction, normalizeAction, toolLabel } from './tools.js'
import { actionFailure, controlOutcome, overlayForAction } from '../actions.js'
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
  let lifetime = null
  let sessionSeq = null
  let turn = null
  let outputStarted = false
  let outputBlocked = false
  let playback = false
  let cueTimer, cueSerial = 0, cueVisible = false, cueKey = ''
  function cancelCue() {
    cueKey = ''
    clearTimeout(cueTimer)
    cueSerial++
    if (cueVisible) engine.hideOverlay?.()
    cueVisible = false
  }

  // A partial may only mark geometry. Revalidate the current window and
  // tab after the asynchronous UIA walk, even if the text has not changed.
  function previewControl(text) {
    // Trailing clauses should not restart a stable first target. A correction
    // replaces the whole preview, never the authoritative final transcript.
    const parts = text.split(/(?:不对[，,、 ]*|改成|改为|换成|重新来)/)
    text = parts.at(-1).trim().replace(/^(?:请)?先/,'').split(/(?:然后|接着|之后|[。；;])/)[0].trim()
    if (/不要|取消|别点|暂停|等一下|算了/.test(lastDraft)) { cancelCue(); return }
    const match = /^(?:请)?(?:指出|标出|点击|点一下)(最[左右上下](?:边|方|侧)?的?(?:按钮|输入框|复选框|链接|标签页|下拉框|菜单项|单选框))(?:[，,。 ]|然后|$)/.exec(text)
    const count = /^(?:请)?统计(?:当前)?(?:可见)?(?:控件|按钮|输入框|复选框|链接|标签页|下拉框|菜单项|单选框)(?:数量)?[。？?]?$/.test(text)
    if ((!match && !count) || actionsPaused || engine.activeRun) { cancelCue(); return }
    const key = count ? text : match[1]
    if (key === cueKey && parts.length === 1) return
    cancelCue()
    cueKey = key
    const serial = cueSerial
    const valid = () => serial === cueSerial && connected && !stopped && !engine.confirming &&
      !actionsPaused && !activeAction && !engine.activeRun && !engine.perception?.privacyBlocked
    cueTimer = setTimeout(async () => {
      try {
        if (!valid()) return
        const frame = await engine.perception.latest({force:true})
        if (!valid() || !frame?.foregroundHwnd) return
        const scan = await engine.helper.request('uia.controls',{},1200)
        if (!valid() || scan?.hwnd !== frame.foregroundHwnd || !sameDialog(scan.dialog,frame.dialog) ||
            (frame.browserView && scan.browserView !== frame.browserView)) return
        const { items } = controlIndex(scan,frame,1,engine.getSettings?.()?.sensitiveApps)
        const target = localControlQuery(count ? text : '指出'+match[1],items,'guide')
        const item = items.find(c=>c.id===target?.controlId)
        if (!item && !(count && target?.summary)) return
        const check = await engine.helper.request('window.current')
        if (!valid() || !check?.ok || check.hwnd !== scan.hwnd || !sameDialog(check.dialog,frame.dialog) ||
            (frame.browserView && check.browserView !== frame.browserView)) return
        if (count) {
          cueVisible = true
          engine.showOverlay?.({kind:'answer',mode:'guide',text:'听写预览 · '+target.summary})
          return
        }
        const [x,y,width,height] = item.box
        cueVisible = true
        engine.showOverlay?.({kind:'guide',mode:'guide',action:'move',label:match[1],
          x:Math.floor(x+width/2),y:Math.floor(y+height/2),target:{x,y,width,height}})
      } catch { /* A missing cue cannot trigger an action. */ }
    },count ? 150 : 220)
    cueTimer.unref?.()
  }
  let marked = false
  let lastDraft = ''
  let transcriptRevision = 0
  let stopped = true
  let connected = false
  let epoch = 0
  let toolChain = Promise.resolve()
  let frameTimer = null
  let watchdogTimer = null
  let lifecycleTimer = null
  let framePump = null
  let perceptionHeld = false
  let activeAction = false
  let controlId = null
  let actionsPaused = false
  let observation = 0
  let observedWindow, observedDialog, observedBrowserView
  const seenCalls = new Set()
  const pendingCalls = new Map()
  let lastFrameGeneration = -1, nextScopeCheck = 0
  let lastPixels, cursorDeadline = 0
  let lastVisual, stableFrames = 0, sampleAfter = 0
  let inspectedGeneration = -1
  function wakeSampling() {
    stableFrames = 0
    cursorDeadline = 0
    sampleAfter = 0
  }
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
      controlId,
      actionsPaused,
      active: !stopped && Boolean(lifetime),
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
    wakeSampling()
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
    const session = lifetime
    let polling = false
    watchdogTimer = setInterval(async () => {
      if (polling || !provider || stopped) return
      polling = true
      try {
        const awaitingAnswer = engine.confirming
        const reply = await engine.helper?.request?.('poll')
        if (session !== lifetime) return
        if (reply?.ok && reply.pressed) await emergencyStop()
        else if (reply?.ok && reply.userInput && !awaitingAnswer && !engine.confirming) handleUserInput()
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
    lastDraft = ''
    marked = false
    if (lifecycleTimer) {
      clearInterval(lifecycleTimer)
      lifecycleTimer = null
    }
  }

  function startLifecycle() {
    stopLifecycle()
    lastUserActivityAt = now()
    let warned = false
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
      const left = sessionStartedAt + limitMinutes * 60000 - now()
      if (limitMinutes > 0 && !warned && left > 0 && left <= 30000) {
        warned = true
        publish('realtime.notice', { message:'实时会话将在 30 秒内结束。需要继续时请重新授权。', sessionSeq })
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

  async function pumpFrame(force, afterAction = false, signal = turn?.signal) {
    const instance = provider
    if (!instance || stopped || !connected) return false
    // Timer ticks can be coalesced. An action needs its own newer observation.
    if (framePump) {
      if (!afterAction) return false
      await framePump
      if (signal.aborted || provider !== instance) return false
    }
    if (force || afterAction || lastFrameGeneration < 0) wakeSampling()
    else if (performance.now() < sampleAfter) {
      // Back off repeated pixels, not a fresh change already detected by
      // the authorized watcher. Keep slow-upload backpressure intact.
      const latest = engine.perception?.latestFrame
      if (stableFrames < 3) return false
      // A foreground switch or modal can keep the same pixels and the
      // same generation. Fresh scope checks must also meet their deadline.
      const scopeHint = observedWindow && latest?.foregroundHwnd && (
        latest.foregroundHwnd !== observedWindow ||
        (latest.browserView != null && latest.browserView !== observedBrowserView) ||
        (latest.dialog && !sameDialog(latest.dialog,observedDialog)))
      const due = observedWindow && now() >= nextScopeCheck
      if (!scopeHint && !due && (!Number.isSafeInteger(latest?.generation) ||
          latest.generation === inspectedGeneration)) return false
      // Require a fresh scope inspection, not an upload of the ring buffer.
      nextScopeCheck = 0
    }
    const pending = sendObservation(instance, force, afterAction, signal)
    framePump = pending
    try { return await pending } finally {
      if (framePump === pending) framePump = null
    }
  }

  async function sendObservation(instance, force, afterAction, signal) {
    try {
      if (!engine.perception) return false
      // Non-forced watcher samples need not include modal metadata. Refresh
      // the scope on change and periodically even if no pixel delta was seen.
      const inspect = force || lastFrameGeneration < 0 || (observedWindow && now() >= nextScopeCheck)
      let frame = await engine.perception.latest({ force: Boolean(inspect), afterAction })
      if (frame?.foregroundHwnd && !inspect && !afterAction && !signal.aborted &&
          (frame.generation !== lastFrameGeneration || observedDialog)) {
        frame = await engine.perception.latest({force:true})
      }
      if (frame?.foregroundHwnd && !signal.aborted && (inspect || frame.generation !== lastFrameGeneration || observedDialog)) nextScopeCheck = now()+2000
      if (!frame || signal.aborted || provider !== instance || !instance.connected) return false
      inspectedGeneration = frame.generation
      // Generation can change on a cursor blink or a new capture of the same JPEG.
      // Never deduplicate across a window change, reconnect or post-action read.
      const fingerprint = frame.bytes?.length && createHash('sha256').update(frame.bytes).digest('hex')
      const visual = JSON.stringify([frame.foregroundHwnd, frame.browserView, frame.dialog, frame.width,
        frame.height, frame.cursor?.x, frame.cursor?.y, fingerprint || frame.generation])
      if (!force && !afterAction && lastFrameGeneration >= 0 && visual === lastVisual) {
        if (++stableFrames >= 3) sampleAfter = performance.now() + Math.min(2000, (stableFrames - 2) * 500)
        return false
      }
      // A cursor-only update should not resend a static JPEG every tick.
      // Flush within 400 ms of the last upload. New scope or pixels bypass it.
      const pixels = JSON.stringify([frame.foregroundHwnd,frame.browserView,frame.dialog,
        frame.width,frame.height,fingerprint])
      if (!force && !afterAction && fingerprint && lastFrameGeneration >= 0 &&
          pixels === lastPixels && performance.now() < cursorDeadline) return false
      const scopeChanged = lastFrameGeneration >= 0 && observedWindow &&
        (frame.foregroundHwnd !== observedWindow || frame.browserView !== observedBrowserView ||
          !sameDialog(frame.dialog,observedDialog))
      if (scopeChanged) {
        cancelCue()
        observation++
        publish('realtime.notice', {message:frame.dialog ? '检测到弹窗，正在核对新画面。' : '窗口或页面已变化，旧操作已失效。',sessionSeq})
      }
      const uploadStart = performance.now()
      const sent = await instance.sendFrame(frame)
      if (signal.aborted || provider !== instance) return false
      if (sent) {
        wakeSampling()
        // Apply backpressure only to background ticks. Confirmation frames
        // and speech continue to bypass the sampling delay.
        const uploadMs = performance.now()-uploadStart
        if (uploadMs > 350) sampleAfter = performance.now()+Math.min(1500,uploadMs)
        lastPixels = pixels
        cursorDeadline = performance.now()+400
        lastVisual = visual
        lastFrameGeneration = frame.generation
        observedBrowserView = frame.browserView
        observedWindow = frame.foregroundHwnd
        observedDialog = frame.dialog
        usageTracker?.frame?.(config.backend, 1)
      }
      return Boolean(sent)
    } catch (error) {
      if (signal.aborted || provider !== instance) return false
      lastError = errorText(error)
      publish('realtime.error', { message: lastError })
      return false
    }
  }

  function invalidateTurn() {
    cancelCue()
    epoch += 1
    turn?.abort()
    for (const pending of pendingCalls.values()) pending.abort()
    pendingCalls.clear()
    turn = stopped ? null : new AbortController()
  }

  function interruptForVoice(origin = 'local') {
    if (stopped || !connected) return
    touchActivity()
    // OpenAI sends response.created before a new answer. Gemini reports
    // turnComplete for the interrupted turn. Until that boundary, late
    // *new* tool IDs and PCM packets still belong to the old answer.
    const blocked = outputBlocked
    outputBlocked ||= outputStarted || origin !== 'local'
    invalidateTurn()
    const active = engine.activeRun
    if (active && !active.finished && !active.stopReason && !actionsPaused) engine.stop('voice')
    if (origin === 'local' && !outputStarted && !playback && !active && !activeAction) return
    if (blocked && origin === 'speech-start') return
    playback = false
    engine.hideOverlay?.()
    publish('voice.bargein', { mode: 'realtime', sessionSeq })
    if (origin === 'local' && !blocked && outputStarted) provider?.interruptResponse?.()
  }

  async function emergencyStop() {
    if (stopped) return
    invalidateTurn()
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
    if (!actionsPaused) pauseActions(controlId)
  }

  function pauseActions(id, spoken = false) {
    if (!id || id !== controlId || stopped || actionsPaused || (engine.confirming && !spoken)) return false
    actionsPaused = true
    // Resuming restores controls, never the provider response that was already
    // speaking or issuing actions when the user took over.
    outputBlocked ||= outputStarted
    playback = false
    controlId = randomUUID()
    invalidateTurn()
    // A user may withdraw consent even while a confirmation dialog is up.
    if (spoken && engine.confirming) engine.cancelConfirmation?.('cancelled')
    if (engine.activeRun) engine.stop('user-input')
    engine.hideOverlay?.()
    publish('voice.bargein', { mode: 'realtime', reason: 'user-input', sessionSeq })
    if (outputStarted) provider?.interruptResponse?.()
    publishState()
    return true
  }

  async function resumeActions(id) {
    if (!id || id !== controlId || stopped || !actionsPaused || activeAction || engine.confirming || engine.activeRun) return false
    const before = epoch
    const input = await engine.helper.request('poll')
    if (id !== controlId || stopped || !input?.ok) return false
    if (input.pressed) { await emergencyStop(); return false }
    if (before !== epoch || !await pumpFrame(true, true) || id !== controlId || stopped || before !== epoch) return false
    invalidateTurn()
    actionsPaused = false
    controlId = randomUUID()
    touchActivity()
    publishState()
    return true
  }

  async function handleEvent(event) {
    if (!event || typeof event.type !== 'string') return
    if (['output-transcript', 'audio-output', 'tool-call'].includes(event.type)) {
      if (outputBlocked || !connected) {
        if (event.type === 'tool-call') rememberCall(event.id)
        return
      }
      outputStarted = true
    }
    switch (event.type) {
      case 'ready':
        connected = true
        lastError = ''
        if (event.reconnected || event.resumed) lastFrameGeneration = -1
        publishState()
        break
      case 'reconnecting':
        connected = false
        invalidateTurn()
        outputStarted = outputBlocked = playback = false
        publish('voice.bargein', { mode: 'realtime', reason: 'reconnecting', sessionSeq })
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
        if (stopped || !connected) break
        const text = typeof event.text === 'string' ? event.text.trim() : ''
        // Normalize only for stop/pause detection. Preserve the original
        // transcript for dictation and never infer consent from a draft.
        const safetyText = text.length <= 2000 ? text.replace(/[ \t\u3000]+/gu,'') : text
        if (/^(?:请)?(?:紧急停止|停止共享|立即停止操作)[。！!]?$/.test(safetyText)) {
          cancelCue()
          if (engine.activeRun) engine.stop('user')
          await stop('voice-stop')
          break
        }
        // A pause never acts as approval. A correction invalidates pending
        // calls immediately, including providers without a speech-start event.
        // Also catch a correction appended to a partial transcript. Do not
        // match negation, quoted content or arbitrary embedded substrings.
        const pause = /(?:^|[，,。！!；;]\s*)(?:请)?(?:等等|等一下|先停一下|暂停操作|别点了|先别动|取消上一步操作|先暂停|先停手|先别点|别操作了|停一下)(?:[，,。！!；; ]|$)/
        const withdraw = /(?:^|[，,。！!；;])(?:请)?(?:先别点(?:击)?|先别动|等一下|先停一下|暂停操作|先别提交|不要提交|别按回车|撤销确认|取消这次操作|先别发送|不要发送|先别保存|先别删除|先别打开|别再点了|停手)(?=[，,。！!；;]|改成|改为|$)/
        const stopIndex = safetyText.search(withdraw)
        const literal = /["“”「」『』‘’']|(?:输入|写入|朗读|念出|听写|记录|引用|翻译)/.test(safetyText)
        if (stopIndex === 0 || text.search(pause) === 0 ||
            (!literal && (stopIndex > 0 || pause.test(text)))) {
          cancelCue()
          lastDraft = ''
          marked = false
          pauseActions(controlId,true)
          return
        }
        if (/(?:^|[，,。！! ])(?:不对|改为|改成|换成|先不要|不要点|别点)/.test(text) &&
            (activeAction || pendingCalls.size || engine.activeRun || outputStarted) && !actionsPaused) {
          interruptForVoice('correction')
          // Drop a response already in flight. Only a new provider response
          // boundary can unlock delivery, never another partial transcript.
          if (outputStarted) provider?.interruptResponse?.()
        }
        if (!event.final && (!text || text.length > 2000)) {
          cancelCue()
          lastDraft = ''
          break
        }
        if (!event.final && text === lastDraft) break
        // A revised partial invalidates queued actions, even if the API
        // does not deliver an explicit speech-start event. No auto-replay.
        if (!event.final || lastDraft) transcriptRevision++
        lastDraft = event.final ? '' : text
        if (event.final) cancelCue()
        else {
          // Wake the authorized sampler on the first intent, including
          // providers that do not emit a speech-start event.
          if (/^(?:请)?(?:查看|核对|标出|指出|点击|打开|切换|勾选|读取)/.test(text) &&
              !actionsPaused && !engine.confirming) wakeSampling()
          previewControl(text)
        }
        if (event.final && !text) {
          marked = false
          publish('transcript.final', { text: '' })
          break
        }
        touchActivity()
        if (event.final) {
          marked = false
          publish('transcript.final', { text })
          engine.recordRealtimeTranscript?.(text)
        } else {
          const region = markerIntent(text)
          if (region === 'clear' && marked) {
            if (connected && !stopped && !actionsPaused) engine.speechMarker?.('取消标记')
            marked = false
          }
          if (region && region !== 'clear' && region !== marked && connected && !stopped && !actionsPaused && engine.speechMarker?.(region)) marked = region
          const outline = taskOutline(text)
          publish('transcript.partial', { text, ...(outline ? {
            cue:'预览 · '+outline.steps.slice(0,3).join(' → ')
          } : {}) })
        }
        break
      }
      case 'output-transcript': {
        const text = typeof event.text === 'string' ? event.text : ''
        if (text) publish('realtime.output', { text, final: Boolean(event.final) })
        break
      }
      case 'audio-output': {
        playback = true
        const mimeType = event.mimeType || 'audio/pcm'
        const ratePart = mimeType.split(';').map(part => part.trim()).find(part => part.toLowerCase().startsWith('rate='))
        const rate = ratePart ? Number(ratePart.slice(5)) : NaN
        publish('realtime.audio', {
          sessionSeq,
          dataBase64: Buffer.from(event.data || []).toString('base64'),
          mimeType,
          sampleRate: Number.isFinite(rate) && rate > 0 ? rate : (config?.outputAudioRate ?? 24_000),
        })
        break
      }
      case 'speech-start':
      case 'interrupted':
        wakeSampling()
        lastDraft = ''
        marked = false
        interruptForVoice(event.type)
        break
      case 'tool-call':
        cancelCue()
        touchActivity()
        enqueueToolCall(event)
        break
      case 'tool-cancel':
        // A Gemini cancellation can arrive after a newer utterance. Abort
        // only the named calls, not unrelated actions from that utterance.
        for (const id of event.ids || []) {
          rememberCall(id)
          pendingCalls.get(id)?.abort()
        }
        publish('realtime.toolcancelled', { ids: event.ids || [] })
        break
      case 'tool-timeout':
        publish('voice.error', { code: 'TOOL_TIMEOUT', sessionSeq,
          message: '模型未确认回复已完成，已放弃待执行的操作。请重新下达指令。' })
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
      case 'turn-start':
        outputBlocked = false
        outputStarted = true
        break
      case 'turn-complete':
        outputStarted = false
        if (config.backend !== 'openai') outputBlocked = false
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
    const session = lifetime
    try {
      await provider.sendToolResult(event.id || '', event.name || '', result)
    } catch (error) {
      if (session !== lifetime) return
      lastError = errorText(error)
      publish('realtime.error', { message: `发送工具结果失败：${lastError}` })
    }
  }

  async function executeTool(event, callEpoch, foregroundHwnd, dialog, turnSignal, browserView) {
    const name = String(event.name || '')
    const args = event.args && typeof event.args === 'object' ? event.args : {}
    const revision = transcriptRevision
    if (callEpoch !== epoch) return { ok: false, error: '已被新的语音指令打断' }
    // Native Live does not grant the provider access to the Planner tool.
    if (!tools.some(tool => tool.name === name)) return { ok: false, error: '当前会话未启用这个工具' }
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
      if (turnSignal.aborted || callEpoch !== epoch) return { ok: false, error: '已被新的语音指令打断' }
      const mode = executionMode()
      const signal = lifetime.signal
      activeAction = true
      let gate = { approved: true, risk: null }
      try {
        await engine.syncPrivacy?.()
        turnSignal.throwIfAborted()
        if (typeof engine.confirmAction === 'function') {
          gate = await engine.confirmAction(action, { signal: turnSignal, foregroundHwnd, dialog, browserView })
        }
        turnSignal.throwIfAborted()
      } catch (error) {
        activeAction = false
        if (!signal.aborted && error?.reason === 'hotkey') await emergencyStop()
        return { ok: false, error: `无法确认该操作，已拒绝执行：${errorText(error)}` }
      }
      if (gate?.stale) {
        activeAction = false
        await pumpFrame(true, true)
        return { ok: false, error: '窗口发生变化，未执行操作，请重新观察' }
      }
      if (!gate?.approved) {
        activeAction = false
        return {
          ok: false,
          error: gate?.timedOut ? '确认请求超时，操作未执行' : gate?.cancelled ? '确认已取消，操作未执行' : '用户拒绝了该操作，未执行',
        }
      }
      if (callEpoch !== epoch || transcriptRevision !== revision || lastDraft) {
        activeAction = false
        return { ok: false, error: '已被新的语音指令打断' }
      }
      let result
      try {
        // Once dispatched, a write must settle. A voice interruption cannot
        // undo it or hide an uncertain outcome in this session.
        result = await executeDesktopAction(engine.helper, action, {
          mode, signal: action.action === 'wait' ? turnSignal : signal, uiInfo: gate.uiInfo,
        })
      } catch (error) {
        if (['move', 'wait'].includes(action.action) || mode === 'dry-run' || mode === 'guide') {
          return { ok: false, error: errorText(error) }
        }
        result = { ok: false, uncertain: true }
      } finally {
        activeAction = false
      }
      if (signal.aborted) return { ok: false, error: '实时会话已结束' }
      if (result?.uncertain) {
        const message = actionFailure(result)
        publish('voice.error', { code: 'ACTION_UNVERIFIED', message })
        await stop('action-unverified')
        return { ok: false, error: message }
      }
      if (result?.error === 'STOP_PRESSED') {
        void emergencyStop()
        return { ok: false, error: '已急停（F9）' }
      }
      if (!result?.ok) return { ok: false, error: actionFailure(result) || errorText(result?.error) }
      // A successful dispatch is still real after a turn interruption. Keep
      // its history and observation, but suppress stale overlays and replies.
      if (turnSignal.aborted && result.skipped) return { ok: false, error: '已打断' }
      const label = [toolLabel(action), controlOutcome(action, result)].filter(Boolean).join(' · ')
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
      if (turnSignal.aborted) return { ok: true, label }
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
      if (mode === 'guide' && action.action !== 'wait' && engine.waitForGuide) {
        const response = await engine.waitForGuide(action, { signal: turnSignal })
        turnSignal.throwIfAborted()
        if (!response.approved) {
          await stop('guide-ended')
          return { ok: false, error: '引导已结束' }
        }
        return { ok: true, guided: true, label, note: '用户已自行操作，请复查最新截图后再提供下一步' }
      }
      return { ok: true, label, ...(result?.skipped ? { skipped: true, mode } : {}) }
    }
    return { ok: false, error: `未知工具：${name}` }
  }

  function rememberCall(id) {
    if (!id) return true
    if (seenCalls.has(id)) return false
    seenCalls.add(id)
    if (seenCalls.size > 512) seenCalls.delete(seenCalls.values().next().value)
    return true
  }

  function enqueueToolCall(event) {
    if (!rememberCall(event.id)) return
    const key = event.id || Symbol()
    const call = new AbortController()
    pendingCalls.set(key, call)
    const callEpoch = epoch
    const plannedOn = observation
    const revision = transcriptRevision
    const unfinished = Boolean(lastDraft)
    const browserView = observedBrowserView
    const foregroundHwnd = observedWindow
    const dialog = observedDialog
    const session = lifetime
    toolChain = toolChain.then(async () => {
      // Sending even an error result to OpenAI may create another response.
      if (call.signal.aborted || stopped || session !== lifetime || callEpoch !== epoch) return
      if (event.name === 'act' || event.name === 'task') {
        if (unfinished || revision !== transcriptRevision || lastDraft) {
          await sendToolResult(event, {ok:false,error:'语音仍在更新，未执行旧动作。请根据最终要求重新规划。'})
          return
        }
        const paused = actionsPaused || engine.snapshot?.()?.phase === 'paused'
        if (paused || plannedOn !== observation) {
          await sendToolResult(event, { ok: false, error: paused
            ? '用户已接管，等待用户在面板继续，禁止再次操作' : '画面已更新，旧动作已丢弃，请重新观察' })
          return
        }
      }
      let result
      try {
        result = await executeTool(event, callEpoch, foregroundHwnd, dialog, call.signal, browserView)
      } catch (error) {
        result = { ok: false, error: errorText(error) }
      }
      if (stopped || session !== lifetime) return
      if (result?.ok && !result.skipped && event.name === 'act') {
        // A post-dispatch observation belongs to the session, not the voice
        // turn. Keep queued actions behind it even when speech interrupts.
        const sent = await pumpFrame(true, true, session.signal)
        if (stopped || session !== lifetime) return
        if (!sent) {
          publish('voice.error', { code: 'OBSERVATION_FAILED', message: '操作后无法更新画面，已停止实时会话，请核实操作结果。' })
          await stop('observation-failed')
          return
        }
        observation++
      }
      if (!call.signal.aborted && callEpoch === epoch) await sendToolResult(event, result)
    }).catch(error => {
      if (call.signal.aborted || session !== lifetime || callEpoch !== epoch) return
      lastError = errorText(error)
      publish('realtime.error', { message: lastError })
    }).finally(() => {
      if (pendingCalls.get(key) === call) pendingCalls.delete(key)
    })
  }

  async function start(sequence = null) {
    if (!available) throw new Error(config?.reason ? `Realtime 未配置：${config.reason}` : 'Realtime 未配置')
    if (provider && connected) return
    if (starting && stopped) throw new Error('上次连接正在关闭，请稍后重试')
    if (starting) return starting
    lifetime = new AbortController()
    const { signal } = lifetime
    sessionSeq = sequence
    turn = new AbortController()
    outputStarted = outputBlocked = playback = false
    stopped = false
    actionsPaused = false
    controlId = randomUUID()
    seenCalls.clear()
    nextScopeCheck = 0
    observedWindow = observedDialog = observedBrowserView = undefined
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
          const consented = await engine.ensureStreamingConsent(signal)
          if (signal.aborted) return
          if (!consented) throw new Error('未授权读取屏幕，Realtime 未启动')
        }
        const instance = providerFactory({ config, systemPrompt, tools, logger })
        if (!instance) throw new Error('Realtime provider 创建失败')
        provider = instance
        connected = false
        lastError = ''
        lastFrameGeneration = -1
        unsubscribe = instance.onEvent(event => {
          if (!signal.aborted && provider === instance) void handleEvent(event)
        })
        await engine.syncPrivacy?.()
        if (signal.aborted) return
        if (engine.perception?.start) {
          await engine.perception.start(config.displayKey ? {displayKey:config.displayKey} : undefined)
          if (signal.aborted) {
            await engine.perception.stop()
            return
          }
          perceptionHeld = true
        }
        // Consume a stale F9 press before arming the realtime watchdog.
        try { await engine.helper?.request?.('poll') } catch { /* ignore */ }
        if (signal.aborted) return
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
        if (signal.aborted) return
        lastError = errorText(error)
        stopped = true
        controlId = null
        invalidateTurn()
        lifetime.abort()
        lifetime = null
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
    controlId = null
    actionsPaused = false
    invalidateTurn()
    lifetime?.abort()
    lifetime = null
    framePump = null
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
    const release = perceptionHeld
    perceptionHeld = false
    publish('realtime.stopped', { reason, sessionSeq })
    publishState()
    try { await instance?.close?.() } catch { /* ignore */ }
    if (release) {
      try { await engine.perception?.stop?.() } catch { /* ignore */ }
    }
  }

  async function sendAudio(pcm, sampleRate = 16_000) {
    if (!provider || !connected || stopped) return
    const session = lifetime
    try {
      await provider.sendAudio(pcm, sampleRate)
    } catch (error) {
      if (session !== lifetime) return
      lastError = errorText(error)
      publish('realtime.error', { message: '发送音频失败：' + lastError })
      if (error?.code === 'AUDIO_BACKLOG' && session === lifetime) await stop('audio-backlog')
    }
  }

  async function sendText(text) {
    if (!provider || !connected || stopped) return
    const session = lifetime
    touchActivity()
    try { await provider.sendText(text) } catch (error) {
      if (session !== lifetime) return
      lastError = errorText(error)
      publish('realtime.error', { message: `发送文本失败：${lastError}` })
    }
  }

  async function reconfigure(nextConfig) {
    const wasActive = Boolean(provider || starting)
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
    pauseActions,
    resumeActions,
    interruptForVoice,
    sendAudio,
    sendText,
    status,
    get connected() { return Boolean(connected && provider) },
    get provider() { return provider },
  }
}
