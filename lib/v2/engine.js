/**
 * Desktop Pilot v2 — streaming session engine (M1).
 *
 * One command = a streaming planner loop: take the newest frame, ask the
 * default DSH vision model for JSON Lines, execute each complete action while
 * the model is still writing, then re-plan with a fresh frame. The engine is
 * transport-agnostic: index.js exposes it over HTTP and a WebSocket event
 * stream; tests inject fake helpers, perception and model streams.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { HelperClient } from '../helper-client.js'
import { actionLabel, normalizeAction, normalizeCommand } from '../protocol.js'
import { PerceptionHub } from './perception.js'
import { StreamGuard, StreamingObjectParser } from './streaming.js'
import { buildV2UserPrompt, V2_SYSTEM_PROMPT } from './prompt.js'
import { executeDesktopAction, normalizeMode, overlayForAction } from './actions.js'
import { BUILTIN_SENSITIVE_APPS, normalizeSettings } from './settings.js'
import { confirmationQuestion, riskForAction } from './safety.js'

const here = dirname(fileURLToPath(import.meta.url))
const VERSION = JSON.parse(readFileSync(join(here, '..', '..', 'package.json'), 'utf8')).version
const HELPER_SCRIPT = join(here, '..', '..', 'native', 'DesktopPilotHelper.ps1')

export const EMERGENCY_KEY = 'F9'
export const MAX_ACTIONS_PER_RUN = 50
export const MAX_TURNS_PER_RUN = 30

class StopRequested extends Error {
  constructor(reason = 'user') {
    super('Desktop Pilot run stopped')
    this.name = 'StopRequested'
    this.reason = reason
  }
}

function withStatus(statusCode, message) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

function errorText(error) {
  if (!error) return '未知错误'
  const message = typeof error === 'string' ? error : error.message || String(error)
  return String(message).replace(/\s+/g, ' ').trim().slice(0, 500) || '未知错误'
}

function actionTarget(action) {
  if (!action || typeof action !== 'object') return ''
  if (Number.isFinite(action.x1) && Number.isFinite(action.y1) && Number.isFinite(action.x2) && Number.isFinite(action.y2)) {
    return `${Math.round(action.x1)},${Math.round(action.y1)} → ${Math.round(action.x2)},${Math.round(action.y2)}`
  }
  if (Number.isFinite(action.x) && Number.isFinite(action.y)) return `${Math.round(action.x)},${Math.round(action.y)}`
  if (typeof action.keys === 'string' && action.keys.trim()) return action.keys.trim().slice(0, 80)
  if (typeof action.text === 'string') return `文本 ${action.text.length} 字符`
  if (Number.isFinite(action.deltaY)) return `deltaY ${Math.round(action.deltaY)}`
  if (Number.isFinite(action.ms)) return `${Math.round(action.ms)} ms`
  return ''
}

function readFailure(reason) {
  const failure = reason?.failure
  if (!failure) return '模型没有返回错误详情'
  const pieces = [failure.message, failure.reason, failure.description, failure.code]
    .filter(item => typeof item === 'string' && item.trim())
  if (pieces.length) return pieces.join(' · ').slice(0, 500)
  try { return JSON.stringify(failure).slice(0, 500) } catch { return '模型请求失败' }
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

/** Speech is optional: v2 loads and accepts typed commands without a speech provider. */
function speechService(ctx) {
  try { return (typeof ctx.get === 'function' ? ctx.get('speechToText') : null) ?? ctx.speechToText ?? null } catch { return null }
}

/**
 * Build a v2 engine. Most dependencies are injectable so the streaming
 * behaviour can be tested with plain Node without DSH or Windows.
 */
export function createV2Engine(ctx, options = {}) {
  const helper = options.helper ?? new HelperClient({ scriptPath: options.helperScript ?? HELPER_SCRIPT })
  const logger = options.logger ?? console
  const makeRunId = options.runIdFactory ?? (() => randomUUID())
  const sessionId = options.sessionId ?? randomUUID()
  const maxActions = options.maxActions ?? MAX_ACTIONS_PER_RUN
  const maxTurns = options.maxTurns ?? MAX_TURNS_PER_RUN
  const waitForChangeMs = options.waitForChangeMs ?? 800
  let settings = normalizeSettings(options.settings ?? {})
  let mode = normalizeMode(options.settings?.mode ?? options.mode ?? process.env.DSH_DESKTOP_PILOT_MODE ?? 'background')
  const usageTracker = options.usage ?? null
  const defaultFps = options.fps ?? 8
  const perception = options.perception ?? new PerceptionHub({
    helper,
    logger,
    fps: settings.targetFps > 0 ? settings.targetFps : defaultFps,
    pollIntervalMs: options.pollIntervalMs ?? 150,
    capacity: options.capacity ?? 4,
    monitor: settings.monitor,
  })

  const listeners = new Set()
  const state = {
    phase: 'idle',
    message: '待命',
    transcript: '',
    summary: '',
    error: '',
    step: 0,
    maxSteps: maxActions,
    turn: 0,
    actions: [],
    runId: null,
    startedAt: null,
    finishedAt: null,
    updatedAt: Date.now(),
    epoch: 0,
    mode,
    dropped: 0,
    confirm: null,
    usage: { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  }
  let activeRun = null
  let pendingConfirm = null
  let confirmCounter = 0
  let disposed = false
  let privacySignature = ''

  function getSettings() {
    return { ...settings, sensitiveApps: [...settings.sensitiveApps] }
  }

  function emergencyLabel() {
    return settings.emergencyKey === 'Esc x2' ? 'Esc×2' : 'F9'
  }

  function applySettings(next) {
    settings = normalizeSettings(next, settings)
    mode = normalizeMode(settings.mode)
    privacySignature = ''
    if (state.mode !== mode) state.mode = mode
    if (perception?.setMonitor) void perception.setMonitor(settings.monitor)
    if (perception?.setFps) void perception.setFps(settings.targetFps > 0 ? settings.targetFps : defaultFps)
    emit('settings.updated', { settings: getSettings() }, state.epoch)
    return getSettings()
  }

  async function updateSettings(patch = {}) {
    const next = normalizeSettings({ ...settings, ...patch }, settings)
    settings = next
    mode = normalizeMode(settings.mode)
    privacySignature = ''
    if (state.mode !== mode) state.mode = mode
    if (perception?.setFps) void perception.setFps(settings.targetFps > 0 ? settings.targetFps : defaultFps)
    if (typeof options.updateSettings === 'function') {
      const saved = await options.updateSettings(patch)
      if (saved) applySettings(saved)
    }
    return getSettings()
  }

  function hasConfirmUi() {
    if (typeof options.hasUi === 'function') return Boolean(options.hasUi())
    if (typeof options.hasUi === 'boolean') return options.hasUi
    return true
  }

  async function syncPrivacy() {
    if (typeof helper?.request !== 'function') return
    const key = `${settings.redactPasswords ? '1' : '0'}:${settings.sensitiveApps.join('|')}`
    if (privacySignature === key) return
    const apps = [...BUILTIN_SENSITIVE_APPS, ...settings.sensitiveApps]
    try {
      const result = await helper.request('privacy.configure', { apps, redactPasswords: settings.redactPasswords })
      if (result && result.ok === false) throw new Error(result.error || '隐私遮罩配置返回失败')
      privacySignature = key
    } catch (error) {
      privacySignature = ''
      throw new Error(`隐私遮罩未生效，已停止发送屏幕：${errorText(error)}`)
    }
  }

  function requestConfirmation({
    question,
    action = 'action',
    risk = null,
    kind = 'confirm',
    signal,
    run = null,
    timeoutMs = options.confirmTimeoutMs ?? 120_000,
  } = {}) {
    if (!hasConfirmUi()) return Promise.reject(new Error('当前没有可以确认的界面，已拒绝执行'))
    if (pendingConfirm) return Promise.reject(new Error('已有一个确认请求正在等待回答'))
    if (signal?.aborted) {
      const reason = signal.reason instanceof StopRequested ? signal.reason.reason : 'user'
      return Promise.reject(new StopRequested(reason))
    }
    return new Promise((resolve, reject) => {
      const id = `confirm-${++confirmCounter}`
      const settle = (result, error) => {
        if (!pendingConfirm || pendingConfirm.id !== id) return
        clearTimeout(pendingConfirm.timer)
        signal?.removeEventListener('abort', onAbort)
        pendingConfirm = null
        state.confirm = null
        emit('confirm.answered', { id, approved: Boolean(result?.approved), ...(error ? { error: errorText(error) } : {}) }, run?.epoch ?? state.epoch)
        if (error) reject(error)
        else resolve(result)
      }
      const onAbort = () => {
        const reason = signal.reason instanceof StopRequested ? signal.reason.reason : 'user'
        settle({}, new StopRequested(reason))
      }
      const timer = setTimeout(() => {
        emit('confirm.expired', { id, kind }, run?.epoch ?? state.epoch)
        settle({ approved: false, timedOut: true })
      }, Math.max(1000, timeoutMs))
      timer.unref?.()
      pendingConfirm = { id, settle, timer }
      state.confirm = { id, kind, question }
      signal?.addEventListener('abort', onAbort, { once: true })
      emit('confirm.request', {
        id,
        kind,
        question,
        action: typeof action === 'string' ? action : action?.action,
        label: typeof action === 'string' ? action : actionLabel(action),
        level: risk?.level ?? 0,
        risk: risk ? { level: risk.level, label: risk.label, reason: risk.reason } : null,
        ...(run?.id ? { runId: run.id } : {}),
      }, run?.epoch ?? state.epoch)
    })
  }

  async function readUiInfo(action) {
    if (typeof helper?.request !== 'function') return null
    const hasPoint = (Number.isFinite(action?.x) && Number.isFinite(action?.y))
      || (Number.isFinite(action?.x1) && Number.isFinite(action?.y1))
    const x = Number.isFinite(action?.x) ? action.x : action?.x1
    const y = Number.isFinite(action?.y) ? action.y : action?.y1
    try { return await helper.request('uia.info', hasPoint ? { x, y } : {}) } catch { return null }
  }

  async function ensureStreamingConsent(signal) {
    if (settings.streamingConsent) return true
    const result = await requestConfirmation({
      kind: 'consent',
      action: 'screen.stream',
      question: '首次使用需要授权 Desktop Pilot 读取并可能上传屏幕画面给所配置的模型。是否继续？',
      risk: { level: 0, label: '只读', reason: '屏幕画面会发送给模型，连续帧只保存在内存中' },
      signal,
      timeoutMs: options.consentTimeoutMs ?? options.confirmTimeoutMs ?? 120_000,
    })
    if (!result.approved) return false
    await updateSettings({ streamingConsent: true })
    return true
  }

  async function confirmAction(action, { run = null, signal } = {}) {
    if (mode === 'guide' || mode === 'dry-run') return { approved: true, risk: null, uiInfo: null }
    const uiInfo = await readUiInfo(action)
    const risk = riskForAction(action, { settings, uiInfo })
    if (!risk.requiresConfirmation) return { approved: true, risk, uiInfo }
    const result = await requestConfirmation({
      kind: 'confirm',
      action,
      risk,
      question: confirmationQuestion(action, risk),
      signal,
      run,
    })
    if (typeof result === 'object') return { ...result, risk, uiInfo }
    return { approved: Boolean(result), risk, uiInfo }
  }

  function confirmAnswer(id, approved, note = '') {
    if (!pendingConfirm || pendingConfirm.id !== id) return false
    pendingConfirm.settle({ approved: Boolean(approved), note: typeof note === 'string' ? note.slice(0, 300) : '' })
    return true
  }

  function cancelConfirmation(reason = 'cancelled') {
    if (!pendingConfirm) return false
    pendingConfirm.settle({ approved: false, cancelled: true, reason })
    return true
  }

  function snapshot() {
    return {
      ...state,
      actions: state.actions.map(action => ({ ...action })),
      usage: { ...state.usage },
    }
  }

  function selectionSnapshot() {
    try { return ctx.agentDefaultModel?.currentSelection?.() ?? null } catch { return null }
  }

  function patch(patchObject) {
    Object.assign(state, patchObject)
    state.updatedAt = Date.now()
    emit('task.updated', { state: snapshot() }, state.epoch)
  }

  function emit(type, data = {}, epoch = state.epoch) {
    const event = { type, id: randomUUID(), session: sessionId, ts: Date.now(), epoch, data }
    for (const listener of listeners) {
      try { listener(event) } catch (error) {
        logger.warn?.('[dsh-desktop-pilot] event listener failed:', errorText(error))
      }
    }
    return event
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') throw new TypeError('listener 必须是函数')
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  function assertAlive(run) {
    if (run.controller.signal.aborted) throw new StopRequested(run.stopReason ?? 'user')
    if (run.epoch !== state.epoch) throw new StopRequested('stale')
  }

  function isStop(run, error) {
    return run.controller.signal.aborted || error instanceof StopRequested || error?.name === 'AbortError'
  }

  function abortRun(run, reason) {
    if (!run || run.finished || run.controller.signal.aborted) return
    hideOverlay()
    run.stopReason = reason
    if (state.epoch === run.epoch) state.epoch += 1
    const key = emergencyLabel()
    patch({
      message: reason === 'hotkey'
        ? `收到 ${key} 急停，正在停止…`
        : reason === 'user-input' ? '检测到物理键鼠输入，正在停止…' : '正在停止…',
    })
    run.controller.abort(new StopRequested(reason))
  }

  async function saveFrame(run, frame) {
    assertAlive(run)
    const ref = await ctx.attachments.saveImage({
      data: frame.bytes,
      mediaType: frame.mime || 'image/jpeg',
      name: 'desktop-pilot-frame.jpg',
    })
    assertAlive(run)
    return ref
  }

  function openModelStream(run, prompt, imageRef) {
    const selection = plannerSelection()
    if (!selection?.provider || !selection?.model) {
      throw new Error('没有可用的 DSH 默认模型，请先在模型设置里选择一个支持看图的模型')
    }
    run.provider = selection.provider
    run.model = selection.model
    state.usage.requests += 1
    return ctx.llm.stream({
      provider: selection.provider,
      model: selection.model,
      system: V2_SYSTEM_PROMPT,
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
  }

  function plannerSelection() {
    const selection = selectionSnapshot()
    if (settings.plannerFollowDefault) return selection
    if (settings.plannerProvider && settings.plannerModel) {
      return { provider: settings.plannerProvider, model: settings.plannerModel }
    }
    return selection
  }

  function addUsage(usage, run) {
    if (!usage || typeof usage !== 'object') return
    const input = Number(usage.inputTokens) || 0
    const output = Number(usage.outputTokens) || 0
    const total = Number(usage.totalTokens) || (input + output)
    state.usage.inputTokens += input
    state.usage.outputTokens += output
    state.usage.totalTokens += total
    const provider = run?.provider || selectionSnapshot()?.provider || 'dsh'
    const model = run?.model || selectionSnapshot()?.model || ''
    if (usageTracker?.record) usageTracker.record({ provider: 'dsh', model, usage, taskId: run?.id ?? null })
    emit('usage', { usage: { ...state.usage }, provider, model, source: 'dsh' }, state.epoch)
  }

  async function executeAction(run, action) {
    assertAlive(run)
    const result = await executeDesktopAction(helper, action, { mode, signal: run.controller.signal })
    assertAlive(run)
    return result
  }

  function hideOverlay() {
    if (typeof helper?.request !== 'function') return Promise.resolve()
    return helper.request('overlay.hide').catch(error => {
      logger.warn?.('[dsh-desktop-pilot] overlay hide failed:', errorText(error))
    })
  }

  function showOverlay(data) {
    if (!data) return
    emit('overlay', data, state.epoch)
    if (typeof helper?.request !== 'function') return
    const payload = {
      kind: data.kind ?? 'action',
      label: data.label ?? '',
      text: data.text ?? '',
      mode: data.mode ?? mode,
      action: data.action ?? '',
      step: data.step ?? 0,
    }
    if (Number.isFinite(data.x) && Number.isFinite(data.y)) {
      payload.x = data.x
      payload.y = data.y
    }
    if (Number.isFinite(data.toX) && Number.isFinite(data.toY)) {
      payload.toX = data.toX
      payload.toY = data.toY
    }
    if (data.target && data.target.width > 0 && data.target.height > 0) {
      payload.target = data.target
    }
    helper.request('overlay.show', payload).catch(error => {
      logger.warn?.('[dsh-desktop-pilot] overlay show failed:', errorText(error))
    })
  }

  async function performAction(run, action, turn) {
    assertAlive(run)
    const label = actionLabel(action)
    patch({
      phase: 'acting',
      message: action.say || (mode === 'guide' ? `指引：${label}` : mode === 'dry-run' ? `计划：${label}` : `正在执行：${label}`),
    })
    if (action.say) emit('say', { text: action.say, turn }, run.epoch)
    let gate = null
    try {
      gate = await confirmAction(action, { run, signal: run.controller.signal })
    } catch (error) {
      if (error instanceof StopRequested) throw error
      throw new Error(`无法确认该操作，已拒绝执行：${errorText(error)}`)
    }
    if (!gate.approved) {
      const reason = gate.timedOut ? 'confirm-timeout' : gate.cancelled ? 'cancelled' : 'denied'
      abortRun(run, reason)
      throw new StopRequested(reason)
    }
    const result = await executeAction(run, action)
    assertAlive(run)
    if (result?.error === 'STOP_PRESSED') {
      abortRun(run, 'hotkey')
      throw new StopRequested('hotkey')
    }
    if (!result?.ok) throw new Error(`操作失败：${errorText(result?.error)}`)
    run.step += 1
    const record = {
      step: run.step,
      action: action.action,
      label,
      ok: true,
      at: Date.now(),
      target: actionTarget(action),
      ...(gate.risk ? { risk: gate.risk.level } : {}),
      ...(action.say ? { say: action.say } : {}),
    }
    run.history.push(record)
    state.actions.push(record)
    if (state.actions.length > maxActions) state.actions.splice(0, state.actions.length - maxActions)
    emit('act', { record, turn }, run.epoch)
    const overlay = overlayForAction(action, { mode, step: run.step, label, result })
    if (overlay) showOverlay(overlay)
    patch({
      phase: 'acting',
      message: mode === 'guide' ? `已标注：${label}` : mode === 'dry-run' ? `已计划：${label}` : `已执行：${label}`,
      step: run.step,
    })
  }

  async function executeRun(run) {
    patch({ phase: 'starting', message: '正在准备连续看屏…' })
    assertAlive(run)
    const consented = await ensureStreamingConsent(run.controller.signal)
    assertAlive(run)
    if (!consented) throw new StopRequested('consent-denied')
    await perception.start()
    assertAlive(run)
    const ping = await helper.request('ping')
    const screen = ping?.screens?.[settings.monitor] ?? ping?.screen
    if (!ping?.ok || !screen?.width || !screen?.height) {
      throw new Error('桌面控制助手没有返回有效的屏幕信息')
    }
    await syncPrivacy()
    // Consume any F9 press from before this run, then arm the watchdog.
    await helper.request('poll')
    run.allowHotkey = true

    for (let turn = 1; turn <= maxTurns; turn++) {
      assertAlive(run)
      await syncPrivacy()
      run.turn = turn
      patch({ phase: 'thinking', message: `第 ${turn} 轮：正在看屏幕并思考…`, turn })
      const frame = await perception.latest({ force: true })
      assertAlive(run)
      if (!frame || !frame.bytes?.byteLength) throw new Error('连续抓屏没有返回有效画面')
      const imageRef = await saveFrame(run, frame)
      assertAlive(run)
      if (usageTracker?.frame) usageTracker.frame('dsh', 1)

      const parser = new StreamingObjectParser()
      const guard = new StreamGuard()
      guard.beginTurn(run.epoch)
      let sawObject = false
      let finishKind = null
      let failure = null
      let stopReading = false

      const stream = openModelStream(run, buildV2UserPrompt({
        command: run.command,
        turn,
        maxTurns,
        step: run.step,
        maxSteps: maxActions,
        frame,
        history: run.history,
      }), imageRef)

      for await (const chunk of stream) {
        assertAlive(run)
        if (chunk.type === 'text-delta') {
          if (!chunk.text) continue
          emit('plan.delta', { text: chunk.text, turn }, run.epoch)
          for (const object of parser.push(chunk.text)) {
            if (!object || typeof object.action !== 'string') continue
            sawObject = true
            if (run.terminal) continue
            let action
            try {
              action = normalizeAction(object, frame)
            } catch (error) {
              throw new Error(`模型返回的动作无效：${errorText(error)}`)
            }
            if (action.action === 'finish') {
              run.terminal = action
              emit('answer', { text: action.summary, turn }, run.epoch)
              continue
            }
            if (action.action === 'ask_user') {
              run.terminal = action
              emit('confirm.request', { question: action.question, runId: run.id, turn }, run.epoch)
              continue
            }
            if (!guard.accept(action, run.epoch)) {
              patch({ dropped: state.dropped + 1, message: `已忽略重复或过期动作：${actionLabel(action)}` })
              continue
            }
            await performAction(run, action, turn)
            assertAlive(run)
            if (run.step >= maxActions) {
              run.limitReached = true
              stopReading = true
              break
            }
          }
          if (stopReading) break
        } else if (chunk.type === 'usage') {
          addUsage(chunk.usage, run)
        } else if (chunk.type === 'finish') {
          finishKind = chunk.reason?.kind ?? null
          failure = chunk.reason?.failure ?? null
        }
      }

      if (run.terminal || run.limitReached) break
      if (finishKind === 'error') throw new Error(`模型请求失败：${readFailure({ failure })}`)
      if (finishKind === 'aborted') throw new Error('模型生成被中止')
      if (!sawObject) throw new Error('模型没有返回带 action 的 JSON 动作')

      patch({ phase: 'waiting', message: `第 ${turn} 轮动作已执行，等待屏幕变化…` })
      await perception.waitForChange(frame.generation, waitForChangeMs)
      assertAlive(run)
    }

    if (run.terminal?.action === 'finish') {
      const summary = run.terminal.summary
      showOverlay({ kind: 'answer', text: summary, step: run.step, mode })
      patch({ phase: 'done', message: summary, summary })
      run.finished = true
      return
    }
    if (run.terminal?.action === 'ask_user') {
      const message = `需要你确认：${run.terminal.question}`
      showOverlay({ kind: 'question', text: run.terminal.question, step: run.step, mode })
      patch({ phase: 'done', message, summary: message })
      run.finished = true
      return
    }
    if (run.limitReached) {
      const message = `已达到单次指令的 ${maxActions} 个动作上限并停止。任务可能还没完成，可以再发一条更具体的指令。`
      patch({ phase: 'done', message, summary: message })
      run.finished = true
      return
    }
    const message = `已达到连续推理的 ${maxTurns} 轮上限并停止。任务可能还没完成，可以再发一条更具体的指令。`
    patch({ phase: 'done', message, summary: message })
    run.finished = true
  }

  function startCommand(input) {
    if (disposed) throw withStatus(503, '插件已停用')
    let command
    try { command = normalizeCommand(input) } catch (error) { throw withStatus(400, errorText(error)) }
    if (activeRun) throw withStatus(409, `有一个指令正在执行。先点「停止」或按 ${emergencyLabel()}，再试下一条。`)
    const controller = new AbortController()
    const epoch = state.epoch + 1
    state.epoch = epoch
    const run = {
      id: makeRunId(),
      command,
      controller,
      epoch,
      step: 0,
      turn: 0,
      history: [],
      stopReason: null,
      finished: false,
      allowHotkey: false,
      polling: false,
      watchdog: null,
      promise: null,
      terminal: null,
      limitReached: false,
    }
    activeRun = run
    patch({
      phase: 'starting',
      message: '已收到指令，正在准备连续看屏…',
      transcript: command,
      summary: '',
      error: '',
      confirm: null,
      step: 0,
      turn: 0,
      actions: [],
      runId: run.id,
      startedAt: Date.now(),
      finishedAt: null,
      dropped: 0,
      usage: { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    })
    usageTracker?.beginTask?.(run.id, { command, mode })
    const watchdog = setInterval(async () => {
      if (!run.allowHotkey || run.finished || run.controller.signal.aborted || run.polling) return
      run.polling = true
      try {
        const reply = await helper.request('poll')
        if (reply?.ok && reply.pressed) abortRun(run, 'hotkey')
        else if (reply?.ok && reply.userInput && settings.physicalInputInterrupt) abortRun(run, 'user-input')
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
            ? `已急停（${emergencyLabel()}）。已经执行的操作不会撤回。`
            : run.stopReason === 'user-input'
              ? '检测到物理键鼠输入，已停止当前任务。已经执行的操作不会撤回。'
              : run.stopReason === 'denied'
                ? '你拒绝了该操作，任务已停止。'
                : run.stopReason === 'confirm-timeout'
                  ? '确认请求超时，任务已停止。'
                  : run.stopReason === 'consent-denied'
                    ? '未授权读取屏幕，任务已停止。'
                    : '已停止当前任务。已经执行的操作不会撤回。'
          patch({ phase: 'done', message, summary: message, error: '' })
        } else {
          const message = errorText(error)
          patch({ phase: 'error', message, error: message })
          emit('error', { message, runId: run.id }, state.epoch)
          logger.warn?.('[dsh-desktop-pilot] run failed:', message)
        }
      } finally {
        run.finished = true
        clearInterval(watchdog)
        usageTracker?.finishTask?.(run.id, { steps: run.step, mode })
        try { await perception.stop() } catch (error) { logger.warn?.('[dsh-desktop-pilot] perception stop failed:', errorText(error)) }
        patch({ finishedAt: Date.now() })
        if (activeRun === run) activeRun = null
      }
    })()
    return { runId: run.id }
  }

  function stop(reason = 'user') {
    if (activeRun) abortRun(activeRun, reason)
    cancelConfirmation(reason)
  }

  async function transcribe(audioBase64, language) {
    if (disposed) throw withStatus(503, '插件已停用')
    if (typeof audioBase64 !== 'string' || audioBase64.length === 0) throw withStatus(400, '缺少录音数据')
    if (audioBase64.length > 3_800_000) throw withStatus(413, '录音太长了，请控制在约 30 秒以内')
    const audio = Buffer.from(audioBase64, 'base64')
    if (audio.byteLength < 44) throw withStatus(400, '录音内容为空，请重录')
    const speech = speechService(ctx)
    if (!speech?.resolve || !speech?.transcribe) {
      throw withStatus(503, '当前 DSH 没有可用的语音识别服务，请直接打字下指令')
    }
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(new Error('timeout')), 45_000)
    try {
      const spec = await speech.resolve({
        audio: new Uint8Array(audio), language: language === 'en' ? 'en' : 'zh',
      })
      if (disposed) throw withStatus(503, '插件已停用')
      const transcript = await speech.transcribe(spec, abort.signal)
      const text = typeof transcript?.text === 'string' ? transcript.text.trim() : ''
      if (!text) throw withStatus(422, '没有识别到语音。请靠近麦克风再说一次，或者直接打字。')
      return { ...transcript, text }
    } catch (error) {
      if (error?.statusCode) throw error
      if (abort.signal.aborted) throw withStatus(504, '语音识别超时。请检查网络后重试，或者直接打字。')
      throw withStatus(502, `语音识别失败：${errorText(error)}。可以检查 DSH 的语音设置，或直接打字。`)
    } finally {
      clearTimeout(timer)
      abort.abort()
    }
  }

  function status() {
    return {
      ok: true,
      version: VERSION,
      protocol: 2,
      session: sessionId,
      state: snapshot(),
      selection: selectionSnapshot(),
      helper: helper.status?.() ?? { running: false },
      emergencyKey: settings.emergencyKey,
      mode,
      settings: getSettings(),
      speechAvailable: Boolean(speechService(ctx)?.transcribe),
      capabilities: [
        'streaming-planner',
        'native-live',
        'realtime-audio',
        'continuous-frames',
        'websocket-events',
        'background-mode',
        'desktop-overlay',
        'user-input-takeover',
        'risk-confirmation',
        'password-redaction',
        'sensitive-app-blocking',
        'multi-monitor',
        'usage-panel',
      ],
    }
  }

  async function dispose() {
    disposed = true
    cancelConfirmation('dispose')
    const run = activeRun
    if (run) {
      run.finished = true
      clearInterval(run.watchdog)
      if (state.epoch === run.epoch) state.epoch += 1
      run.controller.abort(new StopRequested('dispose'))
      activeRun = null
    }
    try { await perception.stop() } catch { /* ignore */ }
    await hideOverlay()
    await helper.dispose?.()
  }

  /** Record an action executed by the Realtime backend (not by Planner). */
  function recordRealtimeAction(record) {
    if (!record) return null
    const entry = {
      step: state.step + 1,
      action: record.action || 'act',
      label: record.label || record.action || '动作',
      ok: record.ok !== false,
      at: Date.now(),
      ...(record.target ? { target: record.target } : {}),
      ...(Number.isFinite(record.risk) ? { risk: record.risk } : {}),
      ...(record.say ? { say: record.say } : {}),
    }
    state.step = entry.step
    state.actions.push(entry)
    if (state.actions.length > maxActions) state.actions.splice(0, state.actions.length - maxActions)
    patch({ phase: 'idle', message: `已执行：${entry.label}`, step: state.step, error: '' })
    emit('act', { record: entry }, state.epoch)
    return entry
  }

  function recordRealtimeTranscript(text) {
    const value = typeof text === 'string' ? text.trim() : ''
    if (!value) return
    patch({ transcript: value })
  }

  return {
    startCommand,
    stop,
    transcribe,
    status,
    dispose,
    snapshot,
    subscribe,
    publish(type, data = {}) {
      return emit(type, data, state.epoch)
    },
    showOverlay,
    hideOverlay,
    recordRealtimeAction,
    recordRealtimeTranscript,
    getSettings,
    applySettings,
    updateSettings,
    confirmAction,
    requestConfirmation,
    confirmAnswer,
    cancelConfirmation,
    ensureStreamingConsent,
    syncPrivacy,
    get helper() { return helper },
    get perception() { return perception },
    get mode() { return mode },
    get activeRun() { return activeRun },
    get sessionId() { return sessionId },
  }
}
