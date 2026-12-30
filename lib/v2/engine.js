/**
 * Desktop Pilot v2 — streaming session engine (M1).
 *
 * One command = a streaming planner loop: take the newest frame, ask the
 * default DSH vision model for JSON Lines, execute each complete action while
 * the model is still writing, then re-plan with a fresh frame. The engine is
 * transport-agnostic: index.js exposes it over HTTP and a WebSocket event
 * stream; tests inject fake helpers, perception and model streams.
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { HelperClient } from '../helper-client.js'
import { loopback } from './compatible.js'
import { checkPlannerModel, modelFailureHint, plannerModel } from './dsh-models.js'
import { compatibleStream } from './compatible.js'
import { advancePlan, controlIndex, insideDialog, sameDialog, stillMatches, writeIdentity } from './planning.js'
import { actionLabel, normalizeAction, normalizeCommand, requestedApps } from '../protocol.js'
import { PerceptionHub } from './perception.js'
import { StreamGuard, StreamingObjectParser } from './streaming.js'
import { createTaskHistory } from './task-history.js'
import { visibleQuery, visibleAnswer, changedArea, firstAppStep, fileQuery, fileSummary, namedWindow, localAppIntent, localScreenQuery, localScrollIntent, localControlQuery, taskOutline } from './planning.js'
import { prepareCommand, nextStageCheckpoint, stageProgress } from './stages.js'
import { RecoveryGuard } from './recovery.js'
import { rememberTurn } from './task-memory.js'
import { suggestIntent, speechDirective, previewSpeech, markerIntent } from './intent.js'
import { buildV2UserPrompt, V2_SYSTEM_PROMPT } from './prompt.js'
import { actionFailure, controlOutcome, executeDesktopAction, normalizeMode, overlayForAction } from './actions.js'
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

function transientFailure(error) {
  // A quota error can also carry HTTP 429. Retrying cannot restore credit.
  if (['QUOTA', 'QUOTA_EXCEEDED', 'INSUFFICIENT_QUOTA', 'AUTH'].includes(String(error?.code).toUpperCase())) return false
  const status = Number(error?.status ?? error?.statusCode ?? error?.code)
  return [408, 429, 500, 502, 503, 504].includes(status) ||
    ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']
      .includes(error?.cause?.code ?? error?.code)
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
  let settings = normalizeSettings(options.settings ?? {})
  let mode = normalizeMode(options.settings?.mode ?? options.mode ?? process.env.DSH_DESKTOP_PILOT_MODE ?? 'background')
  const usageTracker = options.usage ?? null
  const defaultFps = options.fps ?? 0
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
    retries: 0,
    reviews: 0,
    plan: null,
    canResume: false,
    confirm: null,
    usage: { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  }
  const archive = createTaskHistory({ settingsPath: options.historyPath })
  const localScope = 'local'
  function taskHistory({ history, id, enabled }) {
    if (activeRun || checkpoint || checkingApproval || pendingConfirm || disposed) throw withStatus(409, '请先结束当前任务')
    let draft
    switch (history) {
      case 'list': break
      case 'draft':
        draft = archive.draft(localScope, id)
        if (!draft) throw withStatus(409, '此项不可复用')
        break
      case 'pin':
        if (!archive.pin(localScope, id, enabled)) throw withStatus(409, '无法设置模板，请刷新记录或检查是否已达到 5 条上限')
        break
      case 'remove':
        if (!archive.remove(localScope, id)) throw withStatus(409, '记录已变化或无法删除')
        break
      case 'clear':
        if (!archive.clear()) throw withStatus(409, '未能清除全部记录，请检查本地文件权限')
        break
      case 'persistent':
        if (typeof enabled !== 'boolean') throw withStatus(400, '请明确选择是否保存')
        archive.setPersistent(enabled)
        break
      default: throw withStatus(400, '未知历史操作')
    }
    return { ...archive.list(localScope), ...(draft ? { draft } : {}) }
  }
  let activeRun = null
  let speechTicket = null
  let checkpoint = null
  let pendingConfirm = null
  let checkingApproval = false
  let confirmCounter = 0
  let disposed = false
  let privacySignature = ''
  let privacyChild = null

  // Only explicit follow-ups reuse text. Never serialize this collection to status or storage.
  let memory = null
  let expiredId = null
  let credentialsChanging = false
  let lastDisplayKey
  let lastScope = scopeOf(settings)

  // An explicitly selected route and a default that happens to resolve to that
  // route are distinct choices. No secret or display identifier goes into status.
  function scopeOf(config) {
    return JSON.stringify([config.mode, config.monitor, config.plannerFollowDefault,
      config.brainMode, config.callLimit, config.tokenLimit, config.costLimit, config.priceRate, config.localOnly, config.backupModel, config.fastModel, config.routeMode, config.reviewModel, config.reviewService, plannerModel(ctx, config)])
  }

  function invalidateContext() {
    speechTicket = null
    const previous = checkpoint ?? memory
    if (!previous && !canClearResult()) return
    expiredId = previous?.id ?? state.runId
    checkpoint = null
    memory = null
    resetResult('模型、模式、凭据或屏幕已变化，请重新下达指令')
  }

  function reconcileScope() {
    if (activeRun) return
    const current = scopeOf(settings)
    const saved = checkpoint ?? memory
    if (current === lastScope && (!saved || scopeMatches(saved))) return
    lastScope = current
    settings.streamingConsent = false
    invalidateContext()
  }

  function prepareSettings(next) {
    const changed = scopeOf(next) !== scopeOf(settings)
    if (changed && (activeRun || pendingConfirm || checkingApproval || credentialsChanging)) {
      throw withStatus(409, '请先结束当前任务或等待密钥更新完成，再切换模型、屏幕或模式')
    }
    if (changed) next.streamingConsent = false
  }

  async function changeCredentials(write) {
    if (activeRun || checkpoint || pendingConfirm || checkingApproval || credentialsChanging) {
      throw withStatus(409, '请先结束当前任务，再修改密钥')
    }
    credentialsChanging = true
    try {
      await write()
      invalidateContext()
    } finally { credentialsChanging = false }
  }
  function scopeMatches(saved, config = settings) {
    return saved.mode === normalizeMode(config.mode) && saved.monitor === config.monitor &&
      JSON.stringify(saved.selection) === JSON.stringify(plannerModel(ctx, config)) &&
      (!options.displayKey || saved.displayKey === options.displayKey())
  }

  function remember(run) {
    if (disposed || run.invalidated || !run.finished) return
    // Retry only the previous conversation, never a failed instruction or a partial write.
    if (run.context.length && !run.inFlight && !run.step &&
        (state.phase === 'error' || run.stopReason === 'consent-denied') &&
        (!run.stopReason || run.stopReason === 'consent-denied') && scopeMatches(run)) {
      const { id, mode, monitor, selection, displayKey } = run
      memory = { id, mode, monitor, selection, displayKey, turns: run.context, retry: true }
      return
    }
    if (run.stopReason ||
        !['finish', 'ask_user'].includes(run.terminal?.action) || state.phase !== 'done') return
    if (!scopeMatches(run)) return
    const turns = rememberTurn(run.context, { goal: run.command, reply: run.terminal.summary ?? run.terminal.question,
      question: run.terminal.action === 'ask_user', reference: run.reference })
    if (!turns.length) return
    const { id, mode, monitor, selection, displayKey } = run
    memory = { id, mode, monitor, selection, displayKey, turns }
  }

  function requireMemory(id) {
    reconcileScope()
    if (credentialsChanging) throw withStatus(409, '正在更新密钥，请稍后再试')
    if (!memory || memory.id !== id || activeRun || checkpoint || pendingConfirm || checkingApproval) {
      throw withStatus(409, '上一轮已变化，请刷新后再试')
    }
  }

  function followUp(id, input) {
    requireMemory(id)
    if (!scopeMatches(memory)) {
      memory = null
      throw withStatus(409, '模型、模式或显示器已更换，请开始新任务')
    }
    return launch(input, null, memory)
  }

  function inspectMemory(id) {
    requireMemory(id)
    if (!scopeMatches(memory)) {
      memory = null
      throw withStatus(409, '当前对话已失效')
    }
    return { runId: id, turns: memory.turns.map(turn => ({ ...turn })) }
  }

  function canClearResult() {
    return Boolean(state.runId && state.finishedAt && !activeRun && !checkpoint && !pendingConfirm &&
      !checkingApproval && ['done', 'error'].includes(state.phase))
  }

  function clearMemory(id) {
    // A sensitive or failed task can have visible results even if no text was remembered.
    if (id !== state.runId || !canClearResult()) throw withStatus(409, '当前任务不能清除，请刷新后再试')
    memory = null
    resetResult('已清除本轮对话')
    return { cleared: true }
  }

  function resetResult(message) {
    speechTicket = null
    patch({ phase: 'idle', transcript: '', summary: '', message, actions: [],
      activeModel: '', modelRole: '', firstDeltaMs: null, totalCaptureMs:0, totalLocateMs:0, totalAttachMs:0, inferenceMs:0, longestReadMs:0, longestReadTurn:0, longestReadPhase:"", executionMs:0, captureMs: null, locateMs: null, attachmentMs: null, reusedAttachment: false, firstActionMs: null, firstDispatchMs:null, preDispatchReadMs:null, firstGateMs:null, estimatedCents: 0, missingUsage: false,
      dropped: 0, canResume: false, usage: { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      error: '', plan: null, runId: null, finishedAt: null, startedAt: null, step: 0, turn: 0, reviews: 0, retries: 0 })
    void hideOverlay()
  }

  function getSettings() {
    return { ...settings, sensitiveApps: [...settings.sensitiveApps] }
  }

  function emergencyLabel() {
    return settings.emergencyKey === 'Esc x2' ? 'Esc×2' : 'F9'
  }

  function applySettings(next) {
    const proposed = normalizeSettings(next, settings)
    prepareSettings(proposed)
    perception?.setMonitor?.(proposed.monitor)
    settings = proposed
    mode = normalizeMode(settings.mode)
    privacySignature = ''
    if (state.mode !== mode) state.mode = mode
    reconcileScope()
    if (perception?.setFps) void perception.setFps(settings.targetFps > 0 ? settings.targetFps : defaultFps)
    emit('settings.updated', { settings: getSettings() }, state.epoch)
    return getSettings()
  }

  async function updateSettings(patch = {}) {
    const next = normalizeSettings({ ...settings, ...patch }, settings)
    prepareSettings(next)
    if (next.monitor !== settings.monitor) {
      perception?.setMonitor?.(next.monitor)
      next.streamingConsent = false
      patch = { ...patch, streamingConsent: false }
    }
    settings = next
    mode = normalizeMode(settings.mode)
    privacySignature = ''
    if (state.mode !== mode) state.mode = mode
    reconcileScope()
    if (perception?.setFps) void perception.setFps(settings.targetFps > 0 ? settings.targetFps : defaultFps)
    if (typeof options.updateSettings === 'function') {
      const saved = await options.updateSettings({ ...patch, streamingConsent: settings.streamingConsent })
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
    const key = JSON.stringify({ apps: [...BUILTIN_SENSITIVE_APPS, ...settings.sensitiveApps], redactPasswords: settings.redactPasswords })
    if (privacySignature === key && privacyChild === (helper.child ?? null)) return
    const apps = [...BUILTIN_SENSITIVE_APPS, ...settings.sensitiveApps]
    try {
      const result = await helper.request('privacy.configure', { apps, redactPasswords: settings.redactPasswords })
      if (result && result.ok === false) throw new Error(result.error || '隐私遮罩配置返回失败')
      privacySignature = key
      privacyChild = helper.child ?? null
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
      if (pendingConfirm?.id === id && run) patch({})
    })
  }

  async function readUiInfo(action, dialog) {
    if (typeof helper?.request !== 'function') return null
    const hasPoint = (Number.isFinite(action?.x) && Number.isFinite(action?.y))
      || (Number.isFinite(action?.x1) && Number.isFinite(action?.y1))
    const x = Number.isFinite(action?.x) ? action.x : action?.x1
    const y = Number.isFinite(action?.y) ? action.y : action?.y1
    const backgroundText = action?.action === 'type' && mode === 'background'
    const args = hasPoint ? { x, y } : backgroundText ? { backgroundText: true } : {}
    if (dialog) args.dialogId = dialog.id
    if (mode === 'background' && action?.action === 'click') args.backgroundClick = true
    try { return await helper.request('uia.info', args) } catch { return null }
  }

  function localReview() {
    if (!settings.reviewModel) return null
    const port = settings.reviewService === 'ollama' ? 11434 : settings.reviewService === 'lmstudio' ? 1234 : null
    return port && { provider: settings.reviewService, endpoint: 'http://127.0.0.1:' + port + '/v1',
      protocol: 'chat', model: settings.reviewModel, stream: false, isolated: true }
  }

  function roleNames() {
    return [settings.backupModel, !localReview() && settings.reviewModel, settings.routeMode !== 'standard' && settings.fastModel].filter(Boolean)
  }

  async function ensureStreamingConsent(signal, selection = null) {
    if (!activeRun?.handoff && !activeRun?.stages && settings.streamingConsent && !selection?.endpoint && !(selection && (localReview() || roleNames().length))) return true
    const historyNotice = activeRun?.context?.length ? '本次追问会附带最近 ' + activeRun.context.length + ' 轮目标与回答摘要。' : ''
    const display = settings.monitor === 0 ? '主屏幕' : '显示器 ' + settings.monitor
    const result = await requestConfirmation({
      kind: 'consent',
      action: 'screen.stream',
      question: (selection && localReview() ? '本机复核将另行询问。' : '') + (activeRun?.handoff ? '交接后重新看屏，手动操作说明会一同发送。' : '') + historyNotice +
        (selection && roleNames().length ? '本次还允许同服务商的辅助模型接收任务和画面：' + roleNames().join('、') + '。' : '') +
        (selection?.endpoint
        ? `允许本次任务将指令和${display}截图发送至 ${selection.endpoint}（${selection.model}）吗？请先关闭敏感窗口。`
        : selection
        ? `允许 Desktop Pilot 读取${display}并发送给 ${selection.provider} / ${selection.model} 吗？用于规划的画面会保存为 DSH 附件。`
        : '允许 Desktop Pilot 读取' + display + '并发送给所配置的实时模型吗？'),
      risk: { level: 0, label: '只读', reason: '只在愿意共享屏幕时允许' },
      signal,
      timeoutMs: options.consentTimeoutMs ?? options.confirmTimeoutMs ?? 120_000,
    })
    if (!result.approved) return false
    signal?.throwIfAborted()
    const local = selection && localReview()
    if (local) {
      const second = await requestConfirmation({
        kind: 'consent', action: 'screen.stream',
        question: '另行允许只读复核模型 ' + local.model + ' 在 ' + local.endpoint +
          ' 接收本次任务上下文和' + display + '复核截图吗？不携带主服务密钥。请确认本机服务可信，拒绝将取消任务。',
        risk: { level: 0, label: '本机复核', reason: '本机服务仍可能转发数据' },
        signal, timeoutMs: options.consentTimeoutMs ?? options.confirmTimeoutMs ?? 120_000,
      })
      signal?.throwIfAborted()
      return !!second.approved
    }
    if (selection?.endpoint || (selection && roleNames().length) || activeRun?.stages || activeRun?.handoff) return true
    await updateSettings({ streamingConsent: true })
    return true
  }

  async function foregroundMatches(hwnd, signal, dialog, browserView) {
    const current = await helper.request('window.current')
    signal?.throwIfAborted()
    return Boolean(hwnd && current?.ok && current.hwnd === hwnd && (!browserView || browserView === current.browserView) && sameDialog(dialog, current.dialog))
  }

  async function confirmAction(action, { run = null, signal, expected, foregroundHwnd, dialog, browserView } = {}) {
    if (action.action === 'open_app' || action.action === 'switch_app') {
      if (!run || !requestedApps(run.command).includes(action.app)) throw Error('请在指令中明确要打开或切换的应用')
      if (mode === 'dry-run' || mode === 'guide') return { approved: true }
      if (!foregroundHwnd || dialog) throw Error('请先核实当前窗口并处理弹窗')
      const selector = namedWindow(run.command)
      if (selector && (selector.app !== action.app || action.action !== 'switch_app')) {
        throw Error('指定窗口只能按原应用和完整标题切换')
      }
      const risk = riskForAction(action, { settings })
      if (risk.requiresConfirmation || ['sheet', 'document', 'slides', 'vscode'].includes(action.app)) {
        const result = await requestConfirmation({ kind: 'confirm', action, run, risk, signal,
          question: '允许' + actionLabel(action) + '并在当前共享屏幕上继续任务吗？' })
        if (!result.approved) return result
      }
      if (!await foregroundMatches(foregroundHwnd, signal, dialog, browserView)) return { stale: true }
      return { approved: true, risk, uiInfo: { sourceHwnd: foregroundHwnd, title: selector?.title } }
    }
    const originalMode = mode
    const monitor = settings.monitor
    if (dialog && mode !== 'dry-run' && action.action !== 'wait') {
      const inBounds = action.action === 'drag'
        ? insideDialog(dialog, action.x1, action.y1) && insideDialog(dialog, action.x2, action.y2)
        : ['type', 'key'].includes(action.action) || insideDialog(dialog, action.x, action.y)
      if (!inBounds) return { stale: true }
    }
    const uiInfo = mode === 'dry-run' || (mode === 'guide' && !expected) ? null : await readUiInfo(action, dialog)
    signal?.throwIfAborted()
    if (foregroundHwnd !== undefined && action.action !== 'wait' && mode !== 'dry-run') {
      if (!await foregroundMatches(foregroundHwnd, signal, dialog, browserView)) return { stale: true }
    }
    if (mode !== originalMode || settings.monitor !== monitor) return { stale: true }
    if (expected && mode !== 'dry-run' && !stillMatches(expected, uiInfo)) return { stale: true }
    if (mode === 'guide' || mode === 'dry-run') return { approved: true, risk: null, uiInfo: null }
    const usesFocus = ['type', 'key'].includes(action.action) ||
      (action.action === 'scroll' && !Number.isFinite(action.x))
    if (usesFocus && uiInfo?.onMonitor === false) {
      throw new Error('焦点控件位于所选屏幕之外或已隐藏，请先切换到目标窗口')
    }
    if (uiInfo?.element?.password && (action.action === 'type' || (action.action === 'key' &&
        /^(?:ctrl\+(?:shift\+)?v|shift\+insert|win\+v)$/i.test(String(action.keys).replace(/\s/g,''))))) {
      throw new Error(actionFailure({ error: 'UIA_PROTECTED' }))
    }
    const identity = run ? writeIdentity(action, uiInfo) : null
    if (run?.recovery?.unsupported(identity)) {
      throw Error('该控件已明确不支持后台点击，即使位置改变也不会重复尝试。请手动核对其他入口。')
    }
    if (identity && identity === run.lastWrite?.identity) return { approved: false, repeat: true }
    const destination = action.action === 'drag' ? { x: action.x2, y: action.y2 } : null
    const dropInfo = destination ? await readUiInfo(destination, dialog) : null
    const member = info => info?.ok && info.inDialog === true && info.window?.hwnd === foregroundHwnd
    if (dialog && action.action !== 'wait' && (!member(uiInfo) || (destination && !member(dropInfo)))) {
      return { stale: true }
    }
    let risk = riskForAction(action, { settings, uiInfo })
    if (destination) {
      const dropRisk = riskForAction({ ...destination, action: 'click' }, { settings, uiInfo: dropInfo })
      if (dropRisk.level > risk.level) risk = dropRisk
    }
    if (dialog && !['move', 'wait'].includes(action.action)) {
      risk = { ...risk, requiresConfirmation: true, reason: '即将操作当前弹窗，请核实目标。' + (risk.reason || '') }
    }
    if (!risk.requiresConfirmation) return { approved: true, risk, uiInfo, identity }
    const target = [uiInfo?.window?.process, uiInfo?.element?.role].filter(Boolean).join(' · ')
    const result = await requestConfirmation({
      kind: 'confirm',
      action,
      risk,
      question: [target, confirmationQuestion(action, risk), action.action === 'type' ? '将输入：' + action.text : ''].filter(Boolean).join('\n'),
      signal,
      run,
    })
    if (!result.approved) return { ...result, risk, uiInfo }
    checkingApproval = true
    try {
      // Consume the confirmation click without losing an emergency keypress.
      const input = await helper.request('poll')
      if (!input?.ok) throw new Error('无法核对急停状态')
      if (input.pressed) {
        if (run) abortRun(run, 'hotkey')
        throw new StopRequested('hotkey')
      }
      signal?.throwIfAborted()
      const current = await readUiInfo(action, dialog)
      const drop = destination ? await readUiInfo(destination, dialog) : null
      signal?.throwIfAborted()
      if (mode !== originalMode || settings.monitor !== monitor ||
          (usesFocus && current?.onMonitor === false) ||
          (foregroundHwnd !== undefined && !await foregroundMatches(foregroundHwnd, signal, dialog, browserView)) ||
          (dialog && (!member(current) || (destination && !member(drop)))) ||
          !stillMatches(uiInfo, current) ||
          (destination && !stillMatches(dropInfo, drop))) {
        throw new Error('目标控件已变化或无法核实，请检查界面后重新发出指令')
      }
      return { ...result, risk, uiInfo: current, identity }
    } finally {
      checkingApproval = false
    }
  }

  function confirmAnswer(id, approved, note = '') {
    if (!pendingConfirm || pendingConfirm.id !== id || typeof approved !== 'boolean') return false
    pendingConfirm.settle({ approved, note: typeof note === 'string' ? note.slice(0, 300) : '' })
    return true
  }

  function cancelConfirmation(reason = 'cancelled') {
    if (!pendingConfirm) return false
    pendingConfirm.settle({ approved: false, cancelled: true, reason })
    return true
  }

  // One source of truth for the task panel, live bar and Windows worker.
  function nextCue() {
    if (state.confirm?.kind === 'guide') return '按标记操作后手动确认复查'
    if (state.confirm || checkingApproval) return '请手动核对请求，语音不能批准'
    if (state.phase === 'paused') {
      if (checkpoint?.stageStart) return '检查上一步结果，再继续下一阶段'
      if (checkpoint?.verifyOnly) return '继续后只复核结果'
      return checkpoint?.speech ? '核对语音或输入修改，再继续' : '可说出或输入修改，再继续'
    }
    if (state.phase === 'done' && memory?.turns.at(-1)?.question) return '请在追问中补充信息'
    if (!['starting', 'thinking', 'waiting', 'acting'].includes(state.phase)) return ''
    const wait = activeRun?.liveWait
    if (wait) {
      const phase = wait.phase === 'first' ? '等待模型首段' : '接收模型回复'
      const hint = activeRun.verifyOnly ? '仅复核' : mode === 'guide' ? '指引' : mode === 'dry-run' ? '演练' : '可暂停'
      return phase + ' ' + Math.floor(wait.ms/1000) + ' 秒 · ' + hint
    }
    if (activeRun?.verifyOnly) return '正在复核结果'
    if (mode === 'guide') return '指引中，由你操作'
    if (mode === 'dry-run') return '演练中，不执行输入'
    return '执行中，可暂停或用语音打断'
  }

  function timingSummary() {
    const totals = { capture:state.totalCaptureMs, locate:state.totalLocateMs,
      attach:state.totalAttachMs, model:state.inferenceMs, action:state.executionMs }
    const [stage, ms] = Object.entries(totals).filter(([,v]) => Number.isFinite(v) && v > 0)
      .sort((a,b) => b[1]-a[1])[0] || []
    return stage ? {stage,ms} : null
  }

  // Steps and turns are limits, not an estimate of completion.
  function stageTrail() {
    const stages = checkpoint?.stages ?? activeRun?.stages
    if (!stages || stages.total > 8) return null
    const { current, total } = stages
    return {current,total,completed:current-1,awaiting:Boolean(checkpoint?.stageStart),
      marks:Array.from({length:total},(_,i)=>i<current-1?'●':i===current-1?'◆':'○').join(' ')}
  }

  function snapshot() {
    return {
      ...state,
      slowest: timingSummary(),
      stageTrail:stageTrail(),
      modelWait: activeRun?.liveWait && !state.confirm && !checkingApproval ? {...activeRun.liveWait} : null,
      nextCue: nextCue(),
      speechPaused: Boolean(checkpoint?.speech || activeRun?.stopReason === 'speech'),
      canHandoff: Boolean(checkpoint && !checkpoint.verifyOnly && !checkpoint.stageStart && !activeRun),
      handoffStatus: activeRun?.handoff?.status ?? (checkpoint?.manual ? '检测到手动接管' : ''),
      betweenStages: Boolean(checkpoint?.stageStart && !activeRun),
      stage: stageProgress(checkpoint?.stages ?? activeRun?.stages),
      maxTurns,
      memoryCount: memory?.turns.length ?? 0,
      canClearResult: canClearResult(),
      awaitingReply: Boolean(memory?.turns.at(-1)?.question),
      retryFollowUp: Boolean(memory?.retry),
      canRevise: Boolean(checkpoint && !checkpoint.verifyOnly && !activeRun),
      plan: state.plan ? { ...state.plan, steps: [...state.plan.steps] } : null,
      actions: state.actions.map(action => ({ ...action })),
      usage: { ...state.usage },
    }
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
    // A layout fault can arrive while awaiting model tokens or a user decision.
    if (run.perceptionHeld && perception.layoutError) {
      run.invalidated = true
      settings.streamingConsent = false
      throw new Error('显示器布局或采集状态已变化，请重新选择显示器并授权')
    }
    if (run.controller.signal.aborted) throw new StopRequested(run.stopReason ?? 'user')
    if (run.epoch !== state.epoch) throw new StopRequested('stale')
  }

  function isStop(run, error) {
    return run.controller.signal.aborted || error instanceof StopRequested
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
        : reason === 'speech' ? '听到插话，正在暂停…'
        : reason === 'user-input' ? '检测到物理键鼠输入，正在停止…' : '正在停止…',
    })
    run.controller.abort(new StopRequested(reason))
    if (reason === 'hotkey') emit('voice.shutdown', { reason })
  }

  async function saveFrame(run, frame) {
    assertAlive(run)
    const ref = await ctx.attachments.saveImage({
      data: frame.bytes,
      mediaType: frame.mime || 'image/jpeg',
      name: frame.mime === 'image/png' ? 'desktop-pilot-frame.png' : 'desktop-pilot-frame.jpg',
    })
    assertAlive(run)
    return ref
  }

  // Enforce at the request boundary, including retries and resumed stages.
  // Providers may omit usage, so don't silently estimate missing tokens as zero.
  function checkBudget() {
    const { callLimit, tokenLimit, costLimit, priceRate } = settings
    const { requests, totalTokens } = state.usage
    if (costLimit && !priceRate) throw Error('设置费用阈值时请填写每百万 Token 估价')
    if (callLimit && requests >= callLimit) throw Error('已达本次任务请求上限，请核对当前进度')
    if ((costLimit || tokenLimit) && state.missingUsage) throw Error('接口未报告完整用量，无法继续核算预算，已停止')
    if (tokenLimit && totalTokens >= tokenLimit) throw Error('已达 Token 阈值，已停止后续请求')
    if (costLimit && totalTokens * priceRate >= costLimit * 1e6) throw Error('已达费用阈值，已停止后续请求')
  }

  function openModelStream(run, prompt, imageRef, requestSignal) {
    const target = run.target
    if (target.endpoint && target.stream && (settings.priceRate || settings.costLimit || settings.tokenLimit)) {
      target.includeUsage = true
    }
    state.usage.requests += 1
    run.incomplete = !!state.missingUsage
    state.missingUsage = true
    if (target.endpoint) return compatibleStream({
      ctx: target.isolated ? {} : ctx, selection: target, prompt, system: V2_SYSTEM_PROMPT,
      signal: requestSignal, frame: imageRef, fetchImpl: options.fetchImpl,
    })
    return ctx.llm.stream({
      provider: target.provider,
      model: target.model,
      system: V2_SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image', attachment: imageRef },
        ],
      }],
      maxTokens: 4096,
      signal: requestSignal,
    })
  }

  function addUsage(usage, run) {
    if (!usage || typeof usage !== 'object') return
    const count = n => Number.isSafeInteger(Number(n)) && Number(n) > 0 ? Number(n) : 0
    const input = count(usage.inputTokens)
    const output = count(usage.outputTokens)
    const total = Math.max(count(usage.totalTokens), input + output)
    if (total && (count(usage.totalTokens) || ([usage.inputTokens, usage.outputTokens].every(n => Number.isSafeInteger(n) && n >= 0)))) {
      state.missingUsage = run.incomplete
    }
    state.usage.inputTokens += input
    state.usage.outputTokens += output
    state.usage.totalTokens += total
    state.estimatedCents = state.usage.totalTokens * settings.priceRate / 1e6
    const provider = run.target.provider
    const model = run.target.model
    const source = run.target.endpoint ? 'compatible' : 'dsh'
    if (usageTracker?.record) usageTracker.record({ provider: source, model, usage, taskId: run?.id ?? null })
    emit('usage', { usage: { ...state.usage }, provider, model, source }, state.epoch)
  }

  async function executeAction(run, action, uiInfo) {
    assertAlive(run)
    run.phaseCode = 'dispatch'
    const dispatchAt = performance.now()
    let result
    try { result = await executeDesktopAction(helper, action, { mode, signal: run.controller.signal, uiInfo }) }
    finally {
      run.dispatchMs = (run.dispatchMs || 0) + performance.now() - dispatchAt
      state.executionMs = Math.round(run.dispatchMs)
    }
    assertAlive(run)
    return result
  }

  function hideOverlay() {
    if (helper.running?.() === false) return Promise.resolve()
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
    // The native overlay uses its second point as the tail for tracked clicks.
    if (data.kind === 'guide' && data.action === 'click' && data.movedFrom) {
      payload.toX = data.movedFrom.x
      payload.toY = data.movedFrom.y
    }
    if (data.kind === 'guide' && data.related?.length) payload.related = data.related
    if (data.target && data.target.width > 0 && data.target.height > 0) {
      payload.target = data.target
    }
    helper.request('overlay.show', payload).catch(error => {
      logger.warn?.('[dsh-desktop-pilot] overlay show failed:', errorText(error))
    })
  }

  async function waitForGuide(action, { run, signal } = {}) {
    checkingApproval = true
    const guide = run?.guide
    let scanning = false
    const track = guide && setInterval(async () => {
      if (scanning || signal.aborted || run.guide !== guide) return
      scanning = true
      try {
        const scan = await helper.request('uia.controls', {}, 1500).catch(() => null)
        if (signal.aborted || run.guide !== guide) return
        const index = controlIndex(scan, { ...guide, foregroundHwnd: guide.expected.window.hwnd }, run.turn, settings.sensitiveApps)
        const matches = index.items.map(({ id }) => index.resolve({ action: 'click', controlId: id }))
          .filter(hit => hit && stillMatches({ ...guide.expected, element: {
            ...guide.expected.element, bounds: hit.expected.element.bounds,
          } }, hit.expected))
        if ((guide.browserView && guide.browserView !== scan?.browserView) ||
            scan?.hwnd !== guide.expected.window.hwnd || !sameDialog(guide.dialog, scan?.dialog) || matches.length !== 1) {
          run.guide = null
          await hideOverlay()
          return
        }
        const { input, expected } = matches[0]
        const box = expected.visibleBox || expected.element.bounds
        const related = []
        for (const prior of guide.related) {
          const hits = index.items.map(({ id }) => index.resolve({ action: 'click', controlId: id })?.expected)
            .filter(c => c && stillMatches({ ...prior, element: { ...prior.element, bounds: c.element.bounds } }, c))
          // Never move a letter to a different control when an earlier match disappears.
          if (hits.length !== 1) break
          related.push(hits[0].visibleBox || hits[0].element.bounds)
        }
        const old = guide.overlay
        const shifted = Math.hypot(old.x - input.x, old.y - input.y) >= 20
        if (shifted || guide.trailUntil && Date.now() >= guide.trailUntil ||
            JSON.stringify(related) !== JSON.stringify(old.related) ||
            ['x', 'y', 'width', 'height'].some(k => box[k] !== old.target[k])) {
          guide.overlay = { ...old, related, x: input.x, y: input.y, target: box }
          guide.trailUntil = shifted ? Date.now() + 1000 : 0
          const dx = input.x-old.x, dy = input.y-old.y
          const direction = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? '右' : '左') : (dy > 0 ? '下' : '上')
          showOverlay(shifted ? { ...guide.overlay, label:'目标已向' + direction + '移动 · ' + (old.label || '指引'),
            movedFrom: { x: old.x, y: old.y } } : guide.overlay)
        }
      } catch { if (run.guide === guide) { run.guide = null; await hideOverlay() } }
      finally { scanning = false }
    }, 550)
    try {
      const response = await requestConfirmation({
        run, signal, kind: 'guide', action,
        question: action.say || (action.action === 'type' ? '请你亲自输入目标文字' : '请你操作：' + actionLabel(action)),
      })
      if (!response.approved) return response
      const input = await helper.request('poll')
      signal.throwIfAborted()
      if (!input.ok) throw new Error('无法检查急停键')
      if (input.pressed) {
        if (run) abortRun(run, 'hotkey')
        throw new StopRequested('hotkey')
      }
      return response
    } finally {
      if (track) clearInterval(track)
      if (run) run.guide = null
      checkingApproval = false
      await hideOverlay()
    }
  }

  async function performAction(run, action, turn, expected, frame, digest) {
    assertAlive(run)
    if (run.dateInput && action.action === 'type' && action.text !== run.dateInput) {
      throw Error('拟填写日期与指定日期不一致，已拦截。请核对日期格式。')
    }
    if (run.retarget && ['type', 'key'].includes(action.action) && !['dry-run', 'guide'].includes(mode)) {
      throw withStatus(409, '目标变化后必须先重新点击目标控件，已拦截旧焦点输入')
    }
    const label = actionLabel(action)
    patch({
      phase: 'acting',
      message: action.say || (mode === 'guide' ? `指引：${label}` : mode === 'dry-run' ? `计划：${label}` : `正在执行：${label}`),
    })
    if (action.say) emit('say', { text: action.say, turn }, run.epoch)
    const gateStart = performance.now()
    let gate = null
    try {
      gate = await confirmAction(action, { run, signal: run.controller.signal, expected, foregroundHwnd: frame.foregroundHwnd, dialog: frame.dialog, browserView: frame.browserView })
    } catch (error) {
      if (error instanceof StopRequested) throw error
      throw new Error(`无法确认该操作，已拒绝执行：${errorText(error)}`)
    }
    if (gate.stale) return 'stale'
    if (gate.repeat) return 'repeat'
    if (!gate.approved) {
      const reason = gate.timedOut ? 'confirm-timeout' : gate.cancelled ? 'cancelled' : 'denied'
      abortRun(run, reason)
      throw new StopRequested(reason)
    }
    const selectOnly = mode === 'background' && frame.app === 'explorer' &&
      action.action === 'click' && gate.uiInfo?.element?.role?.split('.').at(-1) === 'ListItem'
    const boundFile = selectOnly && run.reference && /选中/.test(run.command)
    if (boundFile && gate.uiInfo.element.name?.replace(/\.[A-Za-z0-9]{1,10}$/,'') !== run.reference &&
        gate.uiInfo.element.name !== run.reference) throw Error('当前文件与传递的编号不一致，未选择。')
    const explicitField = action.action==='type' && mode==='background' && !run.context.length &&
      /(?:输入|填写)\s*([A-Z]{2,6}-\d{2,10})(?=[，。；,\s]|$)/.exec(run.command)
    if (explicitField && action.text !== explicitField[1]) throw Error('输入内容与明确指定的编号不一致，未输入。')
    const dispatchAt = Date.now()
    // Only mark a possible side effect after local checks have passed.
    run.inFlight = !['move', 'wait'].includes(action.action) && !['guide', 'dry-run'].includes(mode)
    const gateMs = Math.round(performance.now() - gateStart)
    const result = await executeAction(run, action, selectOnly ? {...gate.uiInfo, selectOnly:true} : run.expectedToggle
      ? {...gate.uiInfo,expectedToggle:run.expectedToggle} : gate.uiInfo)
    assertAlive(run)
    run.inFlight = false
    if (result?.error === 'STOP_PRESSED') {
      abortRun(run, 'hotkey')
      throw new StopRequested('hotkey')
    }
    if (action.app && result?.error === 'APP_AMBIGUOUS' && !result.uncertain) {
      if (namedWindow(run.command)) throw Error('未找到唯一匹配的窗口，请核对完整标题后重新发出指令。')
      run.clarification = '有多个匹配窗口。请手动切到目标窗口，再继续核对新画面。'
      abortRun(run, 'pause')
      throw new StopRequested('pause')
    }
    if (result?.error === 'UIA_TARGET_CHANGED' && !result.uncertain && !gate.risk?.requiresConfirmation) return 'stale'
    const issue = run.recovery.observe({ action, turn, digest, frame, mode, result, risk: gate.risk, identity:gate.identity })
    if (issue) return issue
    if (!result?.ok) throw new Error(actionFailure(result) || `操作失败：${errorText(result?.error)}`)
    if (explicitField && (result.method!=='value' || result.verified!=='text-matched' || !result.background || result.skipped)) {
      throw Error('未能回读确认表单编号，请手动核对，未继续后续操作。')
    }
    if (boundFile && (result.verified!=='selected' || result.method!=='select' || !gate.identity || result.skipped)) {
      throw Error('未确认文件选中，已停止，请手动核对。')
    }
    // Only a literal single-field request can be proven by the native value
    // read-back alone. Neither the proof nor the summary retains the value.
    if (action.action === 'type' && mode === 'background' && !run.stages && !run.revised &&
        !run.handoff && !run.resumed && !run.context.length && !frame.dialog && frame.foregroundHwnd &&
        ['fast','economy','auto'].includes(settings.routeMode) && !result.skipped &&
        result.background && result.method === 'value' && result.verified === 'text-matched' &&
        (run.dateInput || /^(?:请)?(?:在当前输入框)?输入「([^「」\r\n]{1,160})」[。！!]?$/.exec(run.command)?.[1]) === action.text &&
        gate.uiInfo?.window?.hwnd === frame.foregroundHwnd && gate.uiInfo?.element?.role === 'ControlType.Edit') {
      run.provenInput = { hwnd:frame.foregroundHwnd, view:frame.browserView, app:frame.app }
    }
    if (run.localScroll && action.action === 'scroll') {
      run.localScroll.checked = result.background === true && result.verified === 'scrolled' && !result.skipped
    }
    if (action.action === 'click' && !result.skipped) run.retarget = false
    if (frame.browserView && !result.skipped &&
        (action.action === 'scroll' || gate.uiInfo?.element?.role?.endsWith('TabItem') ||
         (action.action === 'key' && /^(?:ctrl\+(?:shift\+)?(?:tab|[1-9]|w|t)|alt\+(?:left|right))$/i.test(action.keys)))) {
      run.retarget = true
      run.geometry = null
    }
    if (action.app && !result.skipped) {
      if (run.stages || run.handoff || run.revised || run.context.length) run.retarget = true
      if (result.app !== action.app || !Number.isSafeInteger(result.hwnd) || !result.hwnd) throw Error('切换应用后未能确认窗口')
      if (action.reference && /编号|文件名|单号|票号|货号|代号|file ?name|ticket|\bid\b/i.test(run.command)) {
        run.reference = action.reference
      }
      run.activated = { app: result.app, hwnd: result.hwnd }
      if (run.reference) run.referenceWindow = run.activated
    }
    const outcome = action.app && !result.skipped ? '已核对前台窗口' : controlOutcome(action, result)
    const completedLabel = outcome ? label + ' · ' + outcome : label
    run.step += 1
    const record = {
      step: run.step,
      action: action.action,
      label: completedLabel,
      ...(action.action === 'click' && result.method === 'text-target' ? { textTarget: true } : {}),
      ok: true,
      at: Date.now(),
      target: actionTarget(action),
      ...(mode === 'guide' ? { guided: true } : {}),
      ...(gate.risk ? { risk: gate.risk.level } : {}),
      ...(action.say ? { say: action.say } : {}),
    }
    run.history.push(record)
    state.actions.push(record)
    if (state.actions.length > maxActions) state.actions.splice(0, state.actions.length - maxActions)
    emit('act', { record, turn }, run.epoch)
    const overlay = overlayForAction(action, { mode, step: run.step, label: completedLabel, result })
    if (overlay && expected) {
      overlay.target = expected.visibleBox || expected.element.bounds
      if (mode === 'guide' && action.action === 'click' && expected.element.runtimeId) {
        const related = action.related || []
        overlay.related = related.map(c => c.visibleBox || c.element.bounds)
        const note = String(action.say || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim()
        if (note && !/密码|口令|密钥|验证码|password|secret|token|api.?key|\d{5}/i.test(note)) {
          overlay.label = '指引 · ' + [...note].slice(0, 90).join('')
        }
        run.guide = { overlay, expected, related, dialog: frame.dialog, browserView: frame.browserView,
          width: frame.width, height: frame.height }
      }
    }
    if (overlay) showOverlay(overlay)
    patch({
      phase: 'acting',
      message: mode === 'guide' ? `已标注：${label}` : mode === 'dry-run' ? `已计划：${label}` : `已执行：${completedLabel}`,
      step: run.step,
    })
    if (result.skipped || ['move', 'wait'].includes(action.action)) return false
    const virtual = result.method === 'text-target'
    if (virtual && gate.uiInfo?.element?.role === 'ControlType.Edit' && !gate.uiInfo.element.password &&
        gate.uiInfo.targetRef && gate.uiInfo.element.runtimeId) run.inlineTarget = gate.uiInfo
    // Selecting a UIA edit field only caches its reference. That reference disappears
    // on watch.stop, but a previously executed real write must still be protected.
    if (!virtual && !['guide', 'dry-run'].includes(mode) && state.firstActionMs == null) {
      // Freeze the first real dispatch before later model turns overwrite totals.
      patch({ firstActionMs: Math.max(0, Date.now() - state.startedAt),
        firstDispatchMs:Math.max(0, dispatchAt-state.startedAt),
        firstGateMs:gateMs, preDispatchReadMs:state.inferenceMs })
    }
    const prior = virtual ? (run.lastWrite?.virtual ? run.lastWrite.prior
      : { lastWrite: run.lastWrite, beforeAction: run.beforeAction }) : undefined
    // The scope is local and opaque. Never store or forward a window caption.
    const workflow = action.app || frame.app
    run.lastWrite = {
      activatedHwnd: action.app && !result.skipped ? result.hwnd : null,
      workflow: ['chrome','edge','explorer','sheet','document','slides','vscode','editor','notepad','wps','wpsSheet','wpsSlides'].includes(workflow) ? workflow : null,
      scope: !action.app && frame.foregroundHwnd ? {
        hwnd: frame.foregroundHwnd, view: frame.browserView, dialog: frame.dialog,
      } : null,
      virtual, prior, boundFile:Boolean(boundFile),
      fingerprint: StreamGuard.fingerprint(action),
      identity: gate.identity,
      point: ['click', 'double_click'].includes(action.action) ? { x: action.x, y: action.y } : null,
    }
    return true
  }

  function chooseRole(config, run, verifyOnly, recovering) {
    if (verifyOnly && (config.routeMode === 'precise' || localReview())) return { role: 'review', model: config.reviewModel }
    if (run.backup && config.backupModel) return { role: 'backup', model: config.backupModel }
    if (verifyOnly && config.reviewModel) return { role: 'review', model: config.reviewModel }
    // A slow route may trigger one trial of an already approved backup.
    // Scope observations to this task. Never race two billable requests.
    if (run.trialBackup && !verifyOnly && !recovering && config.backupModel &&
        config.backupModel !== run.selection.model && ['auto','economy','fast'].includes(config.routeMode)) {
      return {role:'backup',model:config.backupModel,trial:true}
    }
    const complex = requestedApps(run.command).length > 1 ||
      /(?:如果|否则|除非|最后|接下来|[，,]\s*再|并(?:打开|切换|写入|输入|提交)|(?:删除|付款|转账|批量|覆盖)|\b(?:delete|submit|transfer|overwrite|unless|afterwards)\b)/i.test(run.command)
    const simple = !complex && run.command.length <= 80 && !/(?:然后|接着|之后|再用|并且|同时|[;；\n]|\b(?:then|and)\b)/i.test(run.command)
    const query = /^(?:请)?(?:读取|查看|查一下|看看|显示|识别|告诉我|只读|read\b|show\b|what\b)/i.test(run.command)
    if (!verifyOnly && !recovering && !run.context?.length && !run.handoff && !run.revised &&
        !run.stages && !run.resumed && config.fastModel && (
          (config.routeMode === 'fast' && simple && run.turn === 1) ||
          (config.routeMode === 'auto' && run.turn === 1 && simple && query) ||
          (config.routeMode === 'economy' && simple && !run.activated && !run.lastWrite)
        )) return { role: 'fast', model: config.fastModel }
    return { role: 'primary', model: run.selection.model }
  }

  // Only metadata is speculative. An unavailable catalog must not hold a
  // task hostage or trigger a second inference after the deadline.
  async function fastCapability(run, model) {
    if (run.fastLookup?.model === model && performance.now() < run.fastLookup.until &&
        !run.controller.signal.aborted) return true
    const limit = new AbortController()
    const signal = AbortSignal.any([run.controller.signal,limit.signal])
    const timer = setTimeout(() => limit.abort(),options.fastMetadataMs ?? 1500)
    let cancel
    try {
      const stopped = new Promise(resolve => {
        cancel = () => resolve(false)
        if (signal.aborted) cancel()
        else signal.addEventListener('abort',cancel,{once:true})
      })
      const ok = await Promise.race([stopped,checkPlannerModel(ctx.llm, {...run.selection,model},
        signal,options.verifiedVision?.()).then(()=>true,()=>false)])
      if (ok && !signal.aborted) run.fastLookup={ model, until:performance.now()+15000 }
      return ok
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort',cancel)
    }
  }

  let warming
  function warmHelper() {
    if (!warming) warming = Promise.resolve().then(() => helper.ensure()).finally(() => { warming = null })
    return warming
  }

  async function executeRun(run) {
    const corner = /^(?:请)?只看(?:屏幕)?(左上角|右上角|左下角|右下角|左半屏|右半屏|上半屏|下半屏|顶部四分之一|底部四分之一|中央|中间)/.exec(run.command)?.[1]
    const readCorner = corner && ({左上角:'tl',右上角:'tr',左下角:'bl',右下角:'br',左半屏:'ml',右半屏:'mr',上半屏:'tc',下半屏:'bc',顶部四分之一:'tq',底部四分之一:'bq',中央:'cc',中间:'cc'})[corner]
    if (readCorner && (run.context.length || run.stages || run.handoff || run.revised)) {
      throw Error('局部问答请单独发起新任务，不继承历史或跨应用引用。')
    }
    let regionScope
    const waitForChangeMs = options.waitForChangeMs ?? (settings.routeMode === 'fast' ? 320 : 800)
    patch({ activeModel: '', modelRole: '', firstDeltaMs: null, phase: 'starting', message: '正在准备连续看屏…' })
    assertAlive(run)
    if (settings.routeMode === 'precise' && (!settings.reviewModel ||
        [run.selection?.model, settings.backupModel].includes(settings.reviewModel))) {
      throw Error('精准策略需要填写与主模型、备用模型不同的只读复核模型 ID')
    }
    if (settings.localOnly && !loopback(run.selection?.endpoint)) throw Error('本机模式只允许回环地址，已停止任务')
    run.phaseCode = 'startup'
    const startup = performance.now()
    const originalHelper = helper.child
    const warm = helper.running?.() && !helper.starting
    const startKind = typeof helper.running !== 'function' ? 'unknown'
      : warm ? 'warm' : helper.starting ? 'warming' : 'cold'
    let approvalMs = 0
    const modelReady = checkPlannerModel(ctx.llm, run.selection, run.controller.signal)
    // Only previously approved DSH sessions may overlap local startup with model lookup.
    // This opens no screen stream. Always query the current display layout after lookup.
    if (!warm && settings.streamingConsent && run.selection && !run.selection.endpoint && helper.ensure) {
      await Promise.all([modelReady, warmHelper()])
    } else await modelReady
    const readyMs = performance.now() - startup
    assertAlive(run)
    // Standalone and custom endpoints need fresh approval before even starting
    // the native helper. DSH uses the layout to validate an earlier approval.
    const approve = async () => {
      const asked = performance.now()
      const consented = await ensureStreamingConsent(run.controller.signal, run.selection)
      approvalMs += performance.now() - asked
      assertAlive(run)
      if (!consented) {
        run.stopReason = 'consent-denied'
        throw new StopRequested(run.stopReason)
      }
    }
    if (run.selection.endpoint) await approve()
    // Bind the acknowledgement to the submitted mask even if settings change in flight.
    const mask = { apps: [...BUILTIN_SENSITIVE_APPS, ...settings.sensitiveApps], redactPasswords: settings.redactPasswords }
    const signature = JSON.stringify(mask)
    const ping = await helper.request('ping', { privacy: mask })
    if (ping?.ok && ping.privacyApplied === true) {
      privacySignature = signature
      privacyChild = helper.child ?? null
    }
    assertAlive(run)
    const screen = ping?.screens?.[run.monitor] ?? (run.monitor === 0 ? ping?.screen : null)
    if (!ping?.ok || !screen?.width || !screen?.height) {
      run.invalidated = true
      settings.streamingConsent = false
      throw new Error('桌面控制助手没有返回有效的屏幕信息')
    }
    const layout = screen.displayKey ?? run.displayKey
    if (lastDisplayKey && layout !== lastDisplayKey) settings.streamingConsent = false
    if (run.displayKey && run.displayKey !== layout) {
      run.invalidated = true
      settings.streamingConsent = false
      throw new Error('屏幕布局或缩放已变化，请重新选择显示器并下达新指令')
    }
    lastDisplayKey = run.displayKey = layout
    if (!run.selection.endpoint) await approve()
    await syncPrivacy()
    assertAlive(run)
    try {
      await perception.start({ displayKey: run.displayKey, deferFrame: true })
      run.perceptionHeld = true
      if (run.displayKey && perception.displayKey && perception.displayKey !== run.displayKey) {
        throw new Error('屏幕布局已变化，请重新下达指令')
      }
      run.displayKey = perception.displayKey ?? run.displayKey
    } catch (error) {
      run.invalidated = true
      settings.streamingConsent = false
      throw error
    }
    assertAlive(run)
    // Consume any F9 press from before this run, then arm the watchdog.
    await helper.request('poll')
    assertAlive(run)
    const elapsed = performance.now() - startup
    const startupKind = startKind === 'warm' && helper.child !== originalHelper ? 'restarted' : startKind
    patch({ startupKind, startupMs: Math.round(elapsed), startupParts: {
      ready: Math.round(readyMs), approval: Math.round(approvalMs),
      native: Math.max(0, Math.round(elapsed - readyMs - approvalMs)),
    } })
    run.allowHotkey = true

    let retryHint = run.resumed ? '用户接管后已明确继续。基于新截图重新规划，不要重放之前的动作。' : ''
    let retries = 0
    let relocations = 0
    let reviewChanges = 0
    for (let turn = run.turn + 1; turn <= maxTurns; turn++) {
      assertAlive(run)
      checkBudget()
      run.phaseCode = 'observation'
      const preparationStart = performance.now()
      await syncPrivacy()
      run.turn = turn
      const verifyOnly = run.verifyOnly
      patch({ phase: 'thinking', message: verifyOnly ? '正在复核操作结果…' : `第 ${turn} 轮：正在看屏幕并思考…`, turn })
      // Selecting a background edit target stores a UIA reference without
      // changing focus. Take a fresh frame and enforce unchanged/repeat
      // checks, but don't wait for a focus animation.
      const idle = ['economy', 'fast'].includes(settings.routeMode) && !verifyOnly && !retryHint && run.idleView
      const virtualTarget = run.history.at(-1)?.textTarget && !verifyOnly
      let frame, digest, retryScope
      for (let sample = 0; sample < 3; sample++) {
        try {
          frame = await perception.latest({ force: true, afterAction: Boolean(run.beforeAction), ...(readCorner ? {readCorner} : {}) })
        } catch (error) {
          // Retry only transient first-frame failures, never a changed display,
          // privacy denial, in-flight action or an ambiguous write.
          const transient = error?.code === 'EBUSY' ||
            /连续抓屏还没有产生有效画面|连续抓屏返回了空帧|No fresh capture after action|No browser frame|Frame size mismatch/.test(error?.message || '')
          // A completed action can leave the watcher busy while the app
          // redraws. Back off twice within this turn. Only a bound observation
          // may be retried. Never dispatch the action again.
          const prior = run.lastWrite?.scope
          if (sample < 2 && run.step && !run.inFlight && !run.lastWrite?.virtual &&
              !perception.layoutError && !perception.privacyBlocked && !run.failedWriteDigest &&
              (error?.code === 'EBUSY' || /No fresh capture after action|No browser frame/.test(error?.message || '')) &&
              (prior?.hwnd || run.activated?.hwnd)) {
            retryScope = run.activated || prior
            if (sample && !retryScope.view && !retryScope.app) throw error
            assertAlive(run)
            patch({message:'应用仍在刷新，正在重新读取画面（' + (sample + 1) + '/2），不重做操作。', retries:state.retries + 1})
            await sleepAbortable(sample ? 500 : 200,run.controller.signal)
            if (perception.layoutError || perception.privacyBlocked) throw error
            assertAlive(run)
            if (!await foregroundMatches(retryScope.hwnd,run.controller.signal,retryScope.dialog,retryScope.view)) {
              throw Error('等待刷新时窗口或视图变化，已停止复核。')
            }
            continue
          }
          if (!transient || sample > 0 || turn !== 1 || run.step || run.resumed ||
              perception.layoutError || perception.privacyBlocked) throw error
          assertAlive(run)
          patch({message:'首帧尚未就绪，正在重新读取…'})
          await sleepAbortable(160, run.controller.signal)
          assertAlive(run)
          continue
        }
        assertAlive(run)
        if (retryScope && (!frame || frame.foregroundHwnd !== retryScope.hwnd ||
            (retryScope.app && retryScope.app !== frame.app) ||
            (retryScope.view && frame.browserView !== retryScope.view) ||
            !sameDialog(retryScope.dialog,frame.dialog))) throw Error('画面恢复后目标已变化，已停止复核。')
        if (run.stageRetry && (!frame || frame.foregroundHwnd !== run.stageRetry.hwnd ||
            frame.app !== run.stageRetry.app || frame.browserView !== run.stageRetry.view ||
            !sameDialog(frame.dialog,run.stageRetry.dialog))) {
          throw Error('阶段重试期间窗口、文档或弹窗已变化，已停止共享。')
        }
        if (run.recoveryWindow && (!frame || frame.foregroundHwnd !== run.recoveryWindow.hwnd ||
            frame.app !== run.recoveryWindow.app || frame.browserView !== run.recoveryWindow.view ||
            !sameDialog(frame.dialog, run.recoveryWindow.dialog))) {
          throw Error('复核断点的窗口或文档已变化，已停止共享，请重新下达指令。')
        }
        const workflow = run.lastWrite?.workflow
        if (workflow && !run.activated && workflow !== frame?.app && frame?.bytes?.byteLength) {
          // A link or file can launch an unrelated application without an
          // app.activate action. Pause before UIA indexing or attachment creation.
          run.clarification = '操作后前台应用已变化。切回原应用后继续，或手动交接并重新授权。'
          abortRun(run, 'pause')
          assertAlive(run)
        }
        const scope = run.lastWrite?.scope
        if (workflow && scope && !run.activated && frame &&
            (scope.hwnd !== frame.foregroundHwnd || scope.view !== frame.browserView ||
             !sameDialog(scope.dialog, frame.dialog))) {
          // Never inherit a caret from another document or a dismissed modal.
          run.retarget = true
          run.geometry = null
        }
        if (run.reference && run.activated && run.referenceWindow && frame?.browserView) {
          run.referenceWindow = { ...run.referenceWindow, view:frame.browserView }
        }
        if (run.reference && !run.activated && run.referenceWindow &&
            (frame?.app !== run.referenceWindow.app || frame?.foregroundHwnd !== run.referenceWindow.hwnd ||
             (run.referenceWindow.view && frame?.browserView !== run.referenceWindow.view))) {
          throw Error('跨应用引用的目标窗口已切换，已停止发送画面，请重新核对')
        }
        if (run.activated) {
          if (frame?.foregroundHwnd !== run.activated.hwnd || frame?.app !== run.activated.app) {
            throw Error('应用切换后前台发生变化，已停止发送新画面')
          }
        }
        if (!frame || !frame.bytes?.byteLength) throw new Error('连续抓屏没有返回有效画面')
        if (run.autoReadApp && frame.app !== run.autoReadApp) throw Error('目标应用已变化，已停止只读任务。')
        const comparison = run.stages?.carry?.comparison
        if (comparison && (comparison.window !== frame.foregroundHwnd || comparison.app !== frame.app ||
            comparison.command !== run.command || run.revised || run.handoff)) throw Error('已停止跨应用编号核对，请确认当前窗口。')
        // Check a named read-only workspace before producing an attachment.
        const host = /^(?:请)?只读(?:查看|提取|总结|核对)\s*(?:当前)?(Excel|Word|PowerPoint|PPT|WPS|VS ?Code)(?![a-z])/i.exec(run.command)?.[1] ??
          /^(?:请)?在\s*(Excel|Word|PowerPoint|PPT|WPS|VS ?Code)\s*(?:中)?只读(?:查看|提取|总结|核对)/i.exec(run.command)?.[1]
        if (host) {
          const expected={excel:['sheet'],word:['document'],powerpoint:['slides'],ppt:['slides'],
            wps:['wps','wpsSheet','wpsSlides'],vscode:['vscode']}[host.toLowerCase().replace(' ','')]
          if (!expected.includes(frame.app) || !frame.browserView || frame.dialog ||
              !await foregroundMatches(frame.foregroundHwnd,run.controller.signal,frame.dialog,frame.browserView)) {
            throw Error('无法核对指定应用和文档，未发送本帧。请先切换至目标窗口。')
          }
          assertAlive(run)
        }
        if (host || comparison || run.autoReadApp || /^(?:请)?只读(?:查看|提取|总结|核对)/.test(run.command)) {
          const scope = JSON.stringify([frame.app,frame.foregroundHwnd,frame.browserView,frame.dialog])
          if (!frame.foregroundHwnd || frame.dialog || (run.readScope && run.readScope !== scope)) {
            throw Error('只读目标窗口或文档已变化，请重新核对。')
          }
          run.readScope = scope
        }
        if (!readCorner && frame.readCorner) throw Error('全屏任务拒绝使用局部画面。')
        if (readCorner) {
          const scope = JSON.stringify([frame.app,frame.foregroundHwnd,frame.browserView,frame.dialog])
          if (frame.readCorner !== readCorner || !frame.foregroundHwnd || (regionScope && regionScope !== scope) ||
              !await foregroundMatches(frame.foregroundHwnd,run.controller.signal,frame.dialog,frame.browserView)) {
            throw Error('局部画面或窗口校验失败，已停止发送。')
          }
          regionScope = scope
        }
        digest = createHash('sha256').update(frame.bytes).digest('hex')
        const waiting = idle && idle.digest === digest && idle.window === frame.foregroundHwnd && idle.app === frame.app
        if (virtualTarget || (!waiting && run.beforeAction !== digest) || sample === 2) break
        patch({ phase: 'waiting', message: '画面尚未更新，正在等待应用响应…' })
        await perception.waitForChange(frame.generation, Math.min(waitForChangeMs, 400))
        assertAlive(run)
      }
      run.lastView = { digest, window: frame.foregroundHwnd, app: frame.app }
      run.reviewWindow = frame.foregroundHwnd && !frame.dialog ? { hwnd:frame.foregroundHwnd, browserView:frame.browserView } : null
      if (run.handoff && !run.handoff.status) {
        const before = run.handoff.baseline
        run.handoff.status = !before ? '没有接管前的画面'
          : before.window !== run.lastView.window || before.app !== frame.app ? '前台窗口已切换'
            : before.digest !== digest ? '当前窗口画面已变化' : '画面未变化'
        patch({ message: run.handoff.status + '，正在复核手动操作…' })
      }
      const completedLocalApp = run.activated && run.localApp === run.activated.app
      run.activated = null
      if (completedLocalApp && frame.dialog) throw Error('已切换应用，但检测到弹窗，请手动核实。')
      if (state.phase === 'waiting') patch({ phase: 'thinking', message: '正在复查最新画面…' })
      const sameWait = idle && idle.digest === digest && idle.window === frame.foregroundHwnd && idle.app === frame.app
      if (sameWait && idle.count >= 2) throw Error('连续等待后画面仍未变化，已停止重复请求。请检查应用状态。')
      const unchanged = run.beforeAction === digest
      if (verifyOnly && unchanged) {
        throw new Error('操作后画面没有变化，无法确认任务完成。未自动重试该操作，请手动核实结果')
      }
      run.phaseCode = 'target'
      const capturedAt = performance.now()
      const appIntent = turn === 1 && !run.context.length && !run.revised && !run.stages && !run.resumed &&
        !run.handoff && !retryHint && !verifyOnly && (namedWindow(run.command) || ['fast', 'economy'].includes(settings.routeMode)) &&
        ['drive', 'background'].includes(mode) && localAppIntent(run.command)
      // Auto mode accepts only a closed read-only suffix. A title or
      // search string cannot inject another local step into this path.
      const autoRead = settings.routeMode === 'auto' &&
        /[，,；;]\s*(?:然后|接着|再)(?:查看|读取|总结|统计|核对)(?:当前)?(?:标题|可见内容|页面内容|窗口内容|可见文字|可见行数)[。]?$/.test(run.command)
      const firstApp = !appIntent && turn === 1 && !run.context.length && !run.revised &&
        !run.stages && !run.resumed && !run.handoff && !retryHint && !verifyOnly && !readCorner &&
        !frame.dialog && frame.foregroundHwnd && (autoRead || ['fast','economy'].includes(settings.routeMode)) &&
        ['drive','background'].includes(mode) && firstAppStep(run.command)
      if (run.provenInput && (frame.foregroundHwnd !== run.provenInput.hwnd || frame.dialog ||
          frame.browserView !== run.provenInput.view || frame.app !== run.provenInput.app)) {
        throw Error('输入后目标窗口变化，已停止。请核对输入结果。')
      }
      const scroll = turn === 1 && mode === 'background' && !run.context.length && !run.revised &&
        !run.stages && !run.resumed && !run.handoff && !retryHint && !verifyOnly &&
        ['fast','economy','auto'].includes(settings.routeMode) && localScrollIntent(run.command)
      if (scroll) {
        if (!frame.foregroundHwnd || frame.dialog) throw Error('请先确认前台窗口并关闭弹窗，再滚动。')
        run.localScroll = { hwnd:frame.foregroundHwnd, view:frame.browserView }
      } else if (run.localScroll && (!run.localScroll.checked || frame.dialog ||
          frame.foregroundHwnd !== run.localScroll.hwnd || frame.browserView !== run.localScroll.view)) {
        throw Error('无法核对滚动结果，已停止，不再重复滚动。')
      }
      if (appIntent) run.localApp = appIntent.app
      if (firstApp) {
        run.retarget = true
        if (autoRead) run.autoReadApp = firstApp.app
      }
      if (run.localApp && !appIntent && !completedLocalApp) throw Error('无法核对目标窗口，请确认后重新发起切换。')
      // Overlap only capability metadata with UIA. Never open a second
      // inference stream or share an image while the local route is pending.
      const preferred = chooseRole(settings, run, verifyOnly, retries > 0 || Boolean(retryHint))
      const screenAnswer = !readCorner && !run.context.length && !run.stages && !run.handoff &&
        !run.resumed && !run.revised && !verifyOnly && ['fast','economy','auto'].includes(settings.routeMode) &&
        localScreenQuery(run.command, frame)
      const inventory = !readCorner && !run.context.length && !run.stages && !run.handoff &&
        !run.revised && !run.resumed && !verifyOnly && ['fast','auto','economy'].includes(settings.routeMode) &&
        visibleQuery(run.command)
      const inspect = !readCorner && !run.context.length && !run.stages && !run.handoff && !run.revised &&
        !run.resumed && !verifyOnly && ['auto','fast','economy'].includes(settings.routeMode) &&
        /^(?:请)?(?:检查|核对)?(文件|复选框|标签页|单选框|下拉框|编辑器标签)「([^「」\r\n]{1,140})」(?:是否已?|已)?(选中|勾选|展开)(?:了)?吗?[？?。]?$/.exec(run.command)
      const workspaceCheck = !readCorner && !run.context.length && !run.stages && !run.handoff &&
        !run.revised && !run.resumed && !verifyOnly && ['auto','fast','economy'].includes(settings.routeMode) &&
        /^(?:请)?(?:检查|核对)?(Word|Excel|PowerPoint|PPT|WPS|VS ?Code)\s*(按钮|菜单项|标签|工作表|树节点|复选框|下拉框|单选框)「([^「」\r\n]{1,100})」(?:是否)?(可见|选中|勾选|展开)(?:了)?吗?[？?。]?$/i.exec(run.command)
      const guidePanel = mode === 'guide' && !readCorner && !run.context.length && !run.stages && !run.handoff &&
        !run.revised && !run.resumed && !verifyOnly && !run.step &&
        /^(?:请)?标出\s*(编辑器|Word|Excel|PowerPoint|PPT|WPS|VS ?Code)\s*(标签|工作表|按钮|菜单项|树节点|复选框|下拉框)「([^「」\r\n]{1,100})」[。！!]?$/i.exec(run.command)
      const toggle = mode === 'background' && !readCorner && !run.context.length && !run.stages &&
        !run.handoff && !run.revised && !run.resumed && !verifyOnly &&
        ['fast','auto','economy'].includes(settings.routeMode) &&
        /^(?:请)?(勾选复选框|取消勾选复选框|选中单选框|选中\s*(?:Excel|WPS)\s*标签)「([^「」\r\n]{1,100})」[。！!]?$/.exec(run.command)
      const selectFile = mode === 'background' && !readCorner && !run.context.length && !run.stages &&
        !run.handoff && !run.revised && !run.resumed && !verifyOnly &&
        ['auto','fast','economy'].includes(settings.routeMode) &&
        /^(?:请)?(?:仅|只)?选中文件「([^「」\\/:*?"<>|\x00-\x1f]{1,140})」[。！!]?$/.exec(run.command)
      const files = !readCorner && !run.context.length && !run.stages && !run.handoff && !run.revised &&
        !run.resumed && !verifyOnly && ['auto','fast','economy'].includes(settings.routeMode) && fileQuery(run.command)
      const fastCheck = !inventory && !workspaceCheck && !selectFile && !toggle && !firstApp && !guidePanel && !files && !inspect && !screenAnswer && !run.localApp && !run.localScroll && preferred.role === 'fast' && preferred.model !== run.selection.model
        ? fastCapability(run,preferred.model) : null
      const checkFile = run.lastWrite?.boundFile
      let candidates = checkFile || !firstApp && !screenAnswer && !readCorner && !run.localApp && !run.localScroll && !run.provenInput && (inventory || workspaceCheck || selectFile || toggle || guidePanel || files || inspect || settings.controlHints) && !verifyOnly
        ? await helper.request('uia.controls', checkFile || workspaceCheck || selectFile || toggle || inspect ? {inspectState:true} : {}, 1500).catch(() => null) : null
      assertAlive(run)
      // A web popup can appear while walking UIA. Discard this frame
      // before saving any attachment or opening a planner request.
      if (candidates?.ok && candidates.hwnd !== undefined && frame.foregroundHwnd !== undefined &&
          (candidates.hwnd !== frame.foregroundHwnd || (frame.browserView && candidates.browserView !== frame.browserView) || !sameDialog(frame.dialog, candidates.dialog))) {
        if (++relocations > 2 || turn === maxTurns) throw Error('枚举控件时窗口持续变化，请手动核对')
        retryHint = '窗口或弹窗在定位期间变化。请根据新画面选择目标。'
        continue
      }
      // A delayed UIA walk can return an obsolete (or empty) list even
      // after a modal has appeared. Recheck the live page before upload.
      if (['chrome','edge'].includes(frame.app) && frame.browserView && frame.foregroundHwnd &&
          settings.controlHints && !readCorner && !screenAnswer && !firstApp && !run.localApp && !run.localScroll && !run.provenInput &&
          !await foregroundMatches(frame.foregroundHwnd, run.controller.signal, frame.dialog, frame.browserView)) {
        if (++relocations > 2 || turn === maxTurns) throw Error('网页或弹窗持续变化，请等待页面稳定后再试。')
        run.geometry = null
        run.retarget = true
        retryHint = '网页或弹窗在控件定位后变化，已弃用上一帧。请根据最新页面重新定位。'
        await perception.waitForChange(frame.generation, Math.min(waitForChangeMs, 180))
        assertAlive(run)
        continue
      }
      let controls = controlIndex(candidates, frame, turn, settings.sensitiveApps, run.geometry)
      if (checkFile) {
        const selectedRows = () => controls.items.filter(c=>c.role==='ListItem').map(item=>
          controls.resolve({action:'click',controlId:item.id})?.expected
        ).filter(info=>info?.element?.checkedState===true)
        let selected = selectedRows()
        // UIA selection events may lag behind Select(). Re-read only the
        // same foreground window. Never click a second time or infer success.
        if (!selected.length && frame.app==='explorer' && !frame.dialog && frame.foregroundHwnd &&
            frame.foregroundHwnd===run.lastWrite.scope?.hwnd && candidates?.hwnd===frame.foregroundHwnd) {
          patch({message:'正在等待文件选中状态更新，不会重复点击。'})
          for(const delay of [120,240]){
            await new Promise(resolve=>setTimeout(resolve,delay))
            assertAlive(run)
            if (!await foregroundMatches(frame.foregroundHwnd,run.controller.signal,frame.dialog,frame.browserView)) break
            candidates=await helper.request('uia.controls',{inspectState:true},1500).catch(()=>null)
            assertAlive(run)
            if (!candidates?.ok || candidates.hwnd!==frame.foregroundHwnd || candidates.dialog ||
                candidates.browserView!==frame.browserView) break
            controls=controlIndex(candidates,frame,turn,settings.sensitiveApps,run.geometry)
            selected=selectedRows()
            if(selected.length) break
          }
        }
        if (frame.app!=='explorer' || frame.dialog || !frame.foregroundHwnd || candidates?.hwnd!==frame.foregroundHwnd ||
            selected.length!==1 || writeIdentity({action:'click'},selected[0])!==run.lastWrite.identity) {
          throw Error('未能回读唯一选中的原文件，请核对选择，未再次点击。')
        }
      }
      for (const item of controls.items) {
        const click = {action:'click',controlId:item.id}
        const candidate = controls.resolve(click)?.expected
        if (run.recovery.unsupported(writeIdentity(click,candidate))) item.unsupportedClick = true
      }
      const view = JSON.stringify([frame.foregroundHwnd, frame.browserView, frame.dialog?.id, frame.dialog?.x, frame.dialog?.y, frame.dialog?.width, frame.dialog?.height, frame.width, frame.height, frame.app])
      // A browser can navigate while the model waits or the page scrolls.
      // Never reuse a prior coordinate or carry a caret into the new view.
      if (['chrome','edge'].includes(frame.app) && run.view && run.view !== view) {
        run.geometry = null
        run.retarget = true
        retryHint ||= frame.dialog
          ? '网页出现或切换弹窗，仅定位当前弹窗内的控件。'
          : '标签页、页面或弹窗已变化。重新定位可见目标，不能沿用旧坐标或焦点。'
      }
      const area = run.view === view ? changedArea(run.geometry, controls.geometry) : null
      run.view = view
      run.geometry = controls.geometry
      let localCheck = files && (fileSummary(files,controls,frame,candidates) ||
        {action:'finish',summary:'请先切到文件资源管理器的列表视图并关闭弹窗。'})
      if (selectFile || (frame.app === 'explorer' && run.reference && !frame.dialog && candidates?.hwnd === frame.foregroundHwnd)) {
        const name = selectFile ? selectFile[1] : run.reference
        const rows = controls.items.filter(c=>c.role==='ListItem').map(c=>({
          item:c, el:controls.resolve({action:'click',controlId:c.id})?.expected?.element
        }))
        const hits = rows.filter(({el}) => el?.name === name ||
          (!selectFile && el?.name?.replace(/\.[A-Za-z0-9]{1,10}$/, '') === name))
        if (selectFile) {
          const {el,item} = hits[0] || {}
          if (frame.app !== 'explorer' || frame.dialog || !frame.foregroundHwnd ||
              candidates?.hwnd !== frame.foregroundHwnd || hits.length !== 1 || typeof el?.checkedState !== 'boolean') {
            throw Error('无法唯一确认可见文件及其选中状态，请核对文件名和扩展名。')
          }
          const key = JSON.stringify([view,el.processId,el.runtimeId])
          if (run.fileTarget && (key !== run.fileTarget || !el.checkedState)) {
            throw Error('文件目标变化或未选中，已停止，未再次操作。')
          }
          if (el.checkedState) localCheck = {action:'finish',summary:'已核对该文件处于选中状态。'}
          else {
            run.fileTarget = key
            localCheck = {action:'click',controlId:item.id}
          }
        } else if (hits.length === 1) {
          // The planner receives no extra filenames, only a hint to verify.
          hits[0].item.matchesReference = true
        }
      }
      if (toggle) {
        const radio = toggle[1] === '选中单选框'
        const tab = toggle[1].endsWith('标签')
        if (tab && (frame.app !== (toggle[1].includes('Excel') ? 'sheet' : 'wpsSheet') ||
            !frame.browserView || candidates?.browserView!==frame.browserView)) throw Error('请先切到指定工作簿。')
        const goal = !toggle[1].startsWith('取消')
        const hits = controls.items.filter(c => c.role === (tab ? 'TabItem' : radio ? 'RadioButton' : 'CheckBox')).map(c => ({
          id:c.id, element:controls.resolve({action:'click',controlId:c.id})?.expected?.element
        })).filter(c => c.element?.name === toggle[2])
        const el = hits[0]?.element
        if (frame.dialog || !frame.foregroundHwnd || candidates?.hwnd !== frame.foregroundHwnd ||
            hits.length !== 1 || typeof el.checkedState !== 'boolean') throw Error(tab ? '无法唯一确认标签或状态，未继续操作。' : radio ? '无法唯一确认单选框或状态，未继续操作。' : '无法唯一确认复选框或状态，未继续操作。')
        const key = JSON.stringify([view,el.runtimeId,el.processId])
        if (run.toggleTarget && (key !== run.toggleTarget || el.checkedState !== goal)) {
          throw Error(tab ? '标签或文档已变化，未重复操作。' : radio ? '单选框已变化或状态未达成，已停止，未重复点击。' : '复选框已变化或状态未达成，已停止，未重复点击。')
        }
        if (el.checkedState === goal) localCheck = {action:'finish',summary:tab ? '已核对标签选中状态。' : radio ? '已核对单选框状态，符合要求。' : '已核对复选框状态，符合要求。'}
        else {
          run.toggleTarget = key
          run.expectedToggle = tab ? 'TabOff' : radio ? 'RadioOff' : el.checkedState ? 'On' : 'Off'
          localCheck = {action:'click',controlId:hits[0].id}
        }
      }
      if (inventory) {
        const valid = frame.foregroundHwnd && candidates?.ok && candidates.hwnd === frame.foregroundHwnd &&
          candidates.browserView === frame.browserView && Array.isArray(candidates.controls) &&
          await foregroundMatches(frame.foregroundHwnd,run.controller.signal,frame.dialog,frame.browserView)
        localCheck = {action:'finish',summary:valid ? visibleAnswer(inventory,controls) :
          '当前窗口或控件列表无法核对，请等待页面稳定后再试。'}
      }
      if (workspaceCheck) {
        const [,app,kind,label,query] = workspaceCheck
        const allowed = {word:['document'],excel:['sheet'],powerpoint:['slides'],ppt:['slides'],wps:['wps','wpsSheet','wpsSlides'],vscode:['vscode']}
        const role = {按钮:'Button',菜单项:'MenuItem',标签:'TabItem',工作表:'TabItem',树节点:'TreeItem',复选框:'CheckBox',下拉框:'ComboBox',单选框:'RadioButton'}[kind]
        const hits = controls.items.filter(c => c.role === role)
          .map(c => controls.resolve({action:'click',controlId:c.id})?.expected?.element)
          .filter(el => el?.name === label)
        const ok = allowed[app.toLowerCase().replace(' ','')].includes(frame.app) &&
          (kind !== '工作表' || ['sheet','wpsSheet'].includes(frame.app)) &&
          frame.foregroundHwnd && !frame.dialog && frame.browserView && candidates?.browserView === frame.browserView &&
          candidates.hwnd === frame.foregroundHwnd && hits.length === 1 &&
          await foregroundMatches(frame.foregroundHwnd,run.controller.signal,frame.dialog,frame.browserView)
        const stateVerb = {TabItem:'选中',RadioButton:'选中',CheckBox:'勾选',ComboBox:'展开'}[role]
        const status = query === '可见' ? '可见' : query === stateVerb && typeof hits[0]?.checkedState === 'boolean'
          ? (hits[0].checkedState ? '已' : '未')+query : ''
        localCheck = {action:'finish',summary:ok && status ? '当前视图中匹配的'+kind+'控件'+status+'。' :
          '无法唯一核对该应用的可见控件或状态，请手动检查。'}
      }
      if (guidePanel) {
        const guideApps = {编辑器:['editor','vscode'],word:['document'],excel:['sheet'],powerpoint:['slides'],
          ppt:['slides'],wps:['wps','wpsSheet','wpsSlides'],vscode:['vscode']}
        const allowed = guideApps[guidePanel[1].toLowerCase().replace(' ','')]
        const role = {标签:'TabItem',工作表:'TabItem',按钮:'Button',菜单项:'MenuItem',树节点:'TreeItem',
          复选框:'CheckBox',下拉框:'ComboBox'}[guidePanel[2]]
        const matches = controls.items.filter(c => c.role === role &&
          controls.resolve({action:'click',controlId:c.id})?.expected?.element?.name === guidePanel[3])
        localCheck = allowed.includes(frame.app) && !frame.dialog && frame.browserView &&
          (guidePanel[2]!=='工作表' || ['sheet','wpsSheet'].includes(frame.app)) &&
          frame.foregroundHwnd && candidates?.hwnd === frame.foregroundHwnd &&
          candidates.browserView === frame.browserView && matches.length === 1 &&
          await foregroundMatches(frame.foregroundHwnd,run.controller.signal,frame.dialog,frame.browserView)
          ? {action:'click',controlId:matches[0].id}
          : {action:'finish',summary:'未能在当前文档视图唯一定位可见控件，请展开面板或核对名称。'}
      }
      if (inspect) {
        const file = inspect[1] === '文件'
        const tab = inspect[1] === '标签页'
        const role = {标签页:'TabItem',编辑器标签:'TabItem',文件:'ListItem',单选框:'RadioButton',复选框:'CheckBox',下拉框:'ComboBox'}[inspect[1]]
        const verb = {CheckBox:'勾选',ComboBox:'展开'}[role] || '选中'
        const hits = controls.items.filter(c=>c.role===role).map(c=>
          controls.resolve({action:'click',controlId:c.id})?.expected?.element
        ).filter(el=>el?.name === inspect[2])
        const verified = inspect[3] === verb && frame.foregroundHwnd && candidates?.hwnd === frame.foregroundHwnd &&
          (!file || frame.app === 'explorer') &&
          (inspect[1] !== '编辑器标签' || (['vscode','editor'].includes(frame.app) && frame.browserView && !frame.dialog)) &&
          (!tab || (['chrome','edge'].includes(frame.app) && frame.browserView && !frame.dialog)) &&
          hits.length === 1 && typeof hits[0].checkedState === 'boolean'
        localCheck = {action:'finish',summary:verified ?
          inspect[1]+(hits[0].checkedState?'已':'未')+verb+'。'
          : '未能唯一核对可见控件和状态，请手动确认。'}
      }
      const local = firstApp || localCheck || screenAnswer || (run.provenInput ? { action:'finish', summary:'已在本机回读并核对输入内容。' }
        : run.localScroll ? scroll || { action:'finish', summary:'已核对滚动方向和窗口。' }
        : completedLocalApp ? { action: 'finish', summary: '已核对目标应用和前台窗口。' } : appIntent || turn === 1 && !run.context.length && !run.revised && !run.stages && !run.resumed &&
        !run.handoff && !verifyOnly && !retryHint && ['fast', 'auto', 'economy'].includes(settings.routeMode) &&
        localControlQuery(run.command, controls.items, mode))
      let route = local ? { role: 'local', model: run.selection.model } : preferred
      if (!local && fastCheck) {
        const supported = await fastCheck
        assertAlive(run)
        if (!supported) {
          route = { role:'primary', model:run.selection.model }
          patch({ message:'快速模型未通过看图能力检查，改用本次已授权的主模型。' })
        }
      }
      run.target = (route.role === 'review' && localReview()) || { ...run.selection, model: route.model }
      if (route.role !== 'fast' && route.model !== run.selection.model) {
        await checkPlannerModel(ctx.llm, run.target, run.controller.signal, options.verifiedVision?.())
        assertAlive(run)
      }
      if (route.trial) {
        run.trialBackup = false
        run.trialUsed = true
        patch({message:'主模型连续两轮首段响应慢，本轮尝试已授权的备用模型。'})
      }
      patch({ modelRole: route.role, activeModel: route.model, firstDeltaMs: null })
      // Always resample first. A matching byte digest permits reusing the DSH attachment,
      // never a stale control map, decision, or proof of a successful write.
      const cache = run.lastAttachment
      const reuse = !verifyOnly && !run.target.endpoint && ['economy', 'fast'].includes(settings.routeMode) &&
        cache?.model === route.model && cache.view === view && cache.digest === digest && cache.ref
      run.phaseCode = 'attachment'
      const locatedAt = performance.now()
      const imageRef = local ? null : run.target.endpoint ? frame : reuse || await saveFrame(run, frame)
      run.lastAttachment = local || run.target.endpoint ? null : { digest, view, model: route.model, ref: imageRef }
      run.phaseCode = 'inference'
      const readyAt = performance.now()
      patch({ totalCaptureMs:state.totalCaptureMs + Math.round(capturedAt-preparationStart),
        totalLocateMs:state.totalLocateMs + Math.round(locatedAt-capturedAt),
        totalAttachMs:state.totalAttachMs + Math.round(readyAt-locatedAt),
        captureMs: Math.round(capturedAt - preparationStart), locateMs: Math.round(locatedAt - capturedAt),
        attachmentMs: Math.round(readyAt - locatedAt), reusedAttachment: Boolean(reuse) })
      run.idleView = null
      let onlyWaiting = true
      assertAlive(run)
      if (!local && usageTracker?.frame) usageTracker.frame(run.target.endpoint ? 'compatible' : 'dsh', 1)

      const parser = new StreamingObjectParser()
      const guard = new StreamGuard()
      guard.beginTurn(run.epoch)
      let sawObject = false
      let finishKind = null
      let failure = null
      let stopReading = false
      let changedDesktop = false
      let inlineEdit = null
      let incompleteClaim = false
      let deferredFinish = false
      let recoveryIssue = null
      let stale = false
      let guided = null
      let review = ''

      const prompt = buildV2UserPrompt({
        command: run.autoReadApp && !firstApp ? '已定位指定应用。仅根据当前画面回答或询问，禁止操作。'+run.command : readCorner ? '仅提供指定区域的局部截图，只能回答或询问，不得执行操作。'+run.command : run.command, handoff: run.handoff, context: run.context, revised: run.revised, retarget: run.retarget,
        turn,
        maxTurns,
        step: run.step,
        maxSteps: maxActions,
        frame,
        history: run.history, reference: run.reference,
        plan: run.plan,
        controls: controls.items, area,
        fastEdit: settings.routeMode === 'fast' && !frame.dialog && !verifyOnly,
        mode,
        verifyOnly,
        retryHint,
        unchanged,
      })
      if (verifyOnly) patch({ reviews: state.reviews + 1 })
      const initialStep = run.step
      // Keep retry handling confined to the model transport. A helper error
      // (even ETIMEDOUT) must never trigger another desktop action.
      const started = performance.now()
      let first = true
      let streamFailure
      async function* chunks() {
        // A gateway may ignore AbortSignal and hold next() indefinitely.
        // Release the task on cancellation and discard all late deltas.
        const attempt = new AbortController()
        const signal = AbortSignal.any([run.controller.signal, attempt.signal])
        const idleLimit = options.streamIdleMs ?? (run.target.endpoint && loopback(run.target.endpoint) ? 90000 : 45000)
        // Only shorten time to first content if a different remote model
        // has already been included in this run's explicit consent.
        const canSwitch = !verifyOnly && !local && !run.backup && settings.backupModel &&
          run.target.model !== settings.backupModel && !(run.target.endpoint && loopback(run.target.endpoint)) &&
          ['fast','auto','economy'].includes(settings.routeMode)
        const firstLimit = settings.routeMode === 'fast' ? 12000 : 20000
        let remaining = canSwitch ? Math.min(idleLimit, options.firstContentMs ?? firstLimit) : idleLimit
        // Count transport reads only. A provider can drip text forever
        // without producing a complete action. Bound that case too.
        let actionBudget = canSwitch
          ? (options.firstActionBudgetMs ?? firstLimit * 2) : Infinity
        let stream, pulse, readingSince = null, spent = 0, completed = false
        try {
          assertAlive(run)
          if (local) {
            yield { type: 'text-delta', text: JSON.stringify(local) + '\n' }
            yield { type: 'finish', reason: { kind: 'stop' } }
            return
          }
          const source = openModelStream(run, prompt, imageRef, signal)
          // Count reads only, never time the user spends in a dialog.
          pulse = setInterval(() => {
            if (activeRun !== run || signal.aborted || readingSince == null || state.confirm || checkingApproval) return
            run.liveWait = {ms:Math.round(spent + performance.now() - readingSince), phase:first ? 'first' : 'stream', turn}
            patch({})
          }, options.progressPulseMs ?? 1000)
          pulse.unref?.()
          stream = source[Symbol.asyncIterator]?.() ?? source[Symbol.iterator]()
          while (!signal.aborted) {
            if (sawObject) actionBudget = Infinity
            let cancel
            const cancelled = new Promise(resolve => {
              cancel = () => resolve({ done: true })
              signal.addEventListener('abort', cancel, { once: true })
            })
            // Measure only time awaiting the transport. A confirmation dialog or
            // native action can legitimately take longer than a model read.
            const reading = performance.now()
            readingSince = reading
            const timer = setTimeout(() => attempt.abort(), Math.max(1, Math.min(remaining, actionBudget)))
            let item
            try { item = await Promise.race([stream.next(), cancelled]) }
            finally {
              const elapsed = performance.now() - reading
              readingSince = null
              spent += elapsed
              if (run.liveWait) {
                run.liveWait = null
                if (!signal.aborted && activeRun === run) patch({})
              }
              if (!sawObject) actionBudget -= elapsed
              run.readMs = (run.readMs || 0) + elapsed
              if (Math.round(elapsed) > state.longestReadMs) {
                state.longestReadMs = Math.round(elapsed)
                state.longestReadTurn = turn
                state.longestReadPhase = first ? 'first' : 'stream'
              }
              state.inferenceMs = Math.round(run.readMs)
              clearTimeout(timer)
              signal.removeEventListener('abort', cancel)
            }
            if (signal.aborted) return
            const chunk = item.value
            remaining = chunk?.type === 'text-delta' && chunk.text?.trim()
              ? idleLimit : remaining - (performance.now() - reading)
            if (remaining <= 0 && !item.done && chunk?.type !== 'finish') { attempt.abort(); return }
            if (item.done) { completed = true; return }
            yield item.value
          }
        } catch (error) {
          streamFailure = error
        } finally {
          clearInterval(pulse)
          if (attempt.signal.aborted && !run.controller.signal.aborted) {
            if (!first && !sawObject && canSwitch) {
              patch({ message:'未等到完整动作，正在检查已授权的备用模型。' })
            } else if (first && canSwitch) {
              patch({ message:'首段内容等待超时，正在检查备用模型与剩余预算。' })
            }
            streamFailure = Object.assign(new Error('模型长时间没有返回有效内容'), { code: 'ETIMEDOUT' })
          }
          if (stream && !completed) {
            try {
              const close = Promise.resolve(stream.return?.()).catch(() => {})
              if (!signal.aborted) {
                let grace
                try { await Promise.race([close, new Promise(resolve => { grace = setTimeout(() => { attempt.abort(); resolve() }, 1000) })]) }
                finally { clearTimeout(grace) }
              }
            } catch { /* an interrupted provider can already be closed */ }
          }
        }
      }

      for await (const chunk of chunks()) {
        assertAlive(run)
        if (chunk.type === 'text-delta') {
          if (!chunk.text) continue
          if (first && chunk.text.trim()) {
            first = false
            const firstDeltaMs = Math.max(0, Math.round(performance.now() - started))
            patch({ firstDeltaMs })
            if (route.role === 'primary' && !verifyOnly && !run.trialUsed && settings.backupModel &&
                !(run.target.endpoint && loopback(run.target.endpoint))) {
              const slowMs = options.slowResponseMs ?? (settings.routeMode === 'fast' ? 8000 : 12000)
              run.slowCount = firstDeltaMs >= slowMs ? (run.slowCount || 0) + 1 : 0
              run.trialBackup = run.slowCount >= 2
            }
            assertAlive(run)
          }
          emit('plan.delta', { text: chunk.text, turn }, run.epoch)
          for (const object of parser.push(chunk.text)) {
            if (!object || typeof object.action !== 'string') continue
            sawObject = true
            if (run.terminal || deferredFinish) continue
            // A virtual UIA selection does not click, move focus or change the page.
            // Only the very next object may use that reference, after a fresh hit test.
            const editTarget = object.action === 'type' ? inlineEdit : null
            inlineEdit = null
            if (changedDesktop && !editTarget && !['finish', 'ask_user'].includes(object.action)) {
              patch({ dropped: state.dropped + 1, message: '已丢弃旧画面上的后续动作，等待重新看屏' })
              continue
            }
            let action
            const resolved = controls.resolve(object)
            if (!resolved) {
              stale = true
              stopReading = true
              break
            }
            try {
              action = normalizeAction(resolved.input, frame)
              if (mode === 'guide' && action.action === 'click' && resolved.expected && Array.isArray(object.also)) {
                const related = [...new Set(object.also.slice(0, 4))].map(controlId =>
                  controls.resolve({ action: 'click', controlId })?.expected)
                  .filter(c => c && c !== resolved.expected).slice(0, 3)
                Object.defineProperty(action, 'related', { value: related })
              }
              if (action.action === 'key' && action.keys === 'win+r' && requestedApps(run.command).length) {
                throw Error('请用应用 ID 启动程序')
              }
            } catch (error) {
              throw new Error(`模型返回的动作无效：${errorText(error)}`)
            }
            if (run.readScope && !['finish','ask_user'].includes(action.action)) {
              throw Error('只读提取仅允许回答，已拦截桌面操作。')
            }
            if (readCorner && !['finish','ask_user'].includes(action.action)) throw Error('局部截图仅限只读问答，已拦截操作。')
            if (action.action === 'finish') {
              // A UIA edit reference alone has no effect on the application.
              // A changed image (e.g. blinking caret) is not evidence of a write.
              if (run.lastWrite?.virtual || (!changedDesktop && run.failedWriteDigest)) {
                run.phaseCode = 'verification'
                if (run.failedWriteDigest === digest) throw Error('未成功执行操作且画面未变，无法确认任务完成')
                if (verifyOnly || run.correctedClaim || turn === maxTurns) throw Error('未成功执行操作，已拦截缺少证据的完成报告，请手动核实。')
                run.correctedClaim = true
                incompleteClaim = true
                stopReading = true
                break
              }
              if (changedDesktop) {
                // The model has not seen any consequence of this turn's writes.
                deferredFinish = true
                run.verifyOnly = true
                continue
              }
              if (unchanged) throw new Error('画面没有变化，无法确认任务完成，请手动核实结果')
              run.terminal = action
              continue
            }
            if (action.action === 'ask_user') {
              run.terminal = action
              continue
            }
            if (verifyOnly) throw new Error('只读复核期间禁止再次操作，无法确认任务完成，请手动核实结果')
            if (action.action !== 'wait') onlyWaiting = false
            if (run.step === initialStep) {
              // A repeated frame cannot establish progress after a write.
              // Still allow a replacement path at the current checkpoint.
              const hold = run.plan && unchanged && run.lastWrite && object.planStep > run.plan.current
              const plan = hold ? run.plan : advancePlan(run.plan, object)
              if (plan !== run.plan) {
                run.plan = plan
                patch({ plan })
              }
            }
            if (!guard.accept(action, run.epoch)) {
              patch({ dropped: state.dropped + 1, message: `已忽略重复或过期动作：${actionLabel(action)}` })
              continue
            }
            const point = run.lastWrite?.point
            const nearRepeat = point && ['click', 'double_click'].includes(action.action) &&
              Math.hypot(action.x - point.x, action.y - point.y) <= 5
            if (unchanged && (nearRepeat || run.lastWrite?.fingerprint === StreamGuard.fingerprint(action))) {
              throw new Error('画面没有变化，已阻止重复操作，请手动核实结果')
            }
            run.phaseCode = 'target'
            const mutated = run.recovery.check({ action, turn, digest, frame }) ??
              await performAction(run, action, turn, editTarget || resolved.expected, frame, digest)
            if (mutated?.kind === 'stop') throw new Error(mutated.message)
            run.phaseCode = 'inference'
            if (mutated?.kind === 'replan') {
              recoveryIssue = mutated
              stopReading = true
              break
            }
            if (mode === 'dry-run' && options.previewOnly) {
              const summary = '预览下一步：' + actionLabel(action) + '（未执行）' + (action.say ? '\n' + action.say : '')
              run.terminal = { action: 'finish', summary }
              if (run.stages) {
                // One preview per stage. Route it through the normal pause and consent boundary.
                stopReading = true
                break
              }
              patch({ phase: 'done', message: summary, summary })
              run.finished = true
              return
            }
            if (mutated === 'repeat') {
              review = '已拦截同一控件上的重复操作。请检查上一次操作是否已生效，证据不足时请用 ask_user。'
              stopReading = true
              break
            }
            if (mutated === 'stale') {
              stale = true
              stopReading = true
              break
            }
            if (mutated) {
              if (!run.lastWrite?.virtual) run.failedWriteDigest = undefined
              changedDesktop = true
              if (mode === 'background' && settings.routeMode === 'fast' && !frame.dialog &&
                  action.action === 'click' && run.lastWrite?.virtual && frame.foregroundHwnd &&
                  run.inlineTarget?.window?.hwnd === frame.foregroundHwnd) inlineEdit = run.inlineTarget
              run.inlineTarget = null
              run.beforeAction = digest
            }
            assertAlive(run)
            if (run.provenInput && action.action === 'type') {
              stopReading = true
              break
            }
            if (run.step >= maxActions) {
              run.limitReached = true
              stopReading = true
              break
            }
            if (mode === 'guide' && action.action !== 'wait') {
              guided = action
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

      assertAlive(run)
      if (run.limitReached) break
      if (incompleteClaim) {
        retryHint = run.lastWrite?.virtual
          ? '仅选中了后台编辑目标，尚未写入。请核对当前目标，按原要求完成输入或用 ask_user，不得宣称已完成。'
          : '上次动作执行失败，画面变化不能证明成功。请重新定位可用控件或用 ask_user，不得重复失败动作。'
        patch({ phase:'waiting', message:'缺少操作成功证据，正在重新核对…', dropped:state.dropped+1, retries:state.retries+1 })
        continue
      }
      if (recoveryIssue) {
        if (verifyOnly || changedDesktop || run.step !== initialStep || turn === maxTurns) {
          throw new Error(recoveryIssue.message + '，已停止，请手动核实结果。')
        }
        if (recoveryIssue.code === 'UIA_VALUE_UNAVAILABLE') run.retarget = true
        if (recoveryIssue.code !== 'UIA_SCROLL_BOUNDARY') run.failedWriteDigest = digest
        retryHint = recoveryIssue.hint
        if (['NO_PROGRESS','ACTION_LOOP'].includes(recoveryIssue.code)) {
          run.geometry = null
          run.retarget = true
          if (run.plan) retryHint += ' 保留已完成的步骤。用当前 planStep 和 remainingPlan 重排剩余步骤，先重新定位，不能重复写入。'
        }
        patch({ phase: 'waiting', message: recoveryIssue.message + '，正在重新规划…', retries: state.retries + 1 })
        await perception.waitForChange(frame.generation, waitForChangeMs)
        continue
      }
      if (stale) {
        if (!verifyOnly && !changedDesktop && run.step === initialStep && relocations >= 2 && settings.controlHints &&
            turn < maxTurns && run.step < maxActions && !run.inFlight) {
          run.clarification = '目标连续变化，未执行本次动作。请检查弹窗或切回目标窗口，再继续或修改目标。'
          run.retarget = true
          abortRun(run, 'pause')
          throw new StopRequested('pause')
        }
        if (verifyOnly || run.step !== initialStep || ++relocations > 2 || turn === maxTurns) {
          throw new Error('目标控件已变化或无法核实，已停止，请手动核实界面')
        }
        retryHint = '前台窗口、控件或编号已改变。未执行该操作。请检查新窗口、弹窗与加载状态，根据最新截图重新定位，不要自行关闭无关弹窗。不能确定时请用 ask_user。'
        patch({ phase: 'waiting', message: '目标发生变化，正在重新定位…', retries: state.retries + 1 })
        await perception.waitForChange(frame.generation, waitForChangeMs)
        continue
      }
      relocations = 0
      if (guided) {
        patch({ phase: 'waiting', message: '等待你操作，完成后点击「我已操作，复查」' })
        const answer = await waitForGuide(guided, { run, signal: run.controller.signal })
        if (!answer.approved) {
          abortRun(run, answer.timedOut ? 'confirm-timeout' : 'user')
          throw new StopRequested(run.stopReason)
        }
        assertAlive(run)
        run.beforeAction = digest
        retries = 0
        retryHint = '用户表示已操作。请根据最新截图复查本步，若未生效请解释原因或更正指引。'
        await perception.waitForChange(frame.generation, waitForChangeMs)
        continue
      }
      run.phaseCode = run.terminal?.action === 'finish' ? 'verification' : 'inference'
      const problem = streamFailure || (finishKind === 'error' ? failure || {} : null)
      // A model connection can fail after the native write succeeded. Never
      // replay a write or trust a partial answer. A changed frame can only
      // be used for read-only verification, including after pause/resume.
      // A transport retry is scoped to its original view even for a
      // single instruction. An explicit app activation has its own binding.
      if (transientFailure(problem) && !run.stageRetry && !run.activated && frame.foregroundHwnd) {
        run.stageRetry = {hwnd:frame.foregroundHwnd,view:frame.browserView,app:frame.app,dialog:frame.dialog}
      }
      if (changedDesktop && transientFailure(problem)) {
        review = '操作已执行，但模型连接中断。请根据新画面核实结果，未完成或无法判断时请用 ask_user。'
      }
      if (!problem && finishKind !== 'aborted' && run.terminal?.action === 'finish' &&
          mode !== 'dry-run' && frame.foregroundHwnd !== undefined &&
          !await foregroundMatches(frame.foregroundHwnd, run.controller.signal, frame.dialog, frame.browserView)) {
        if (inventory) throw Error('控件查询期间窗口变化，无法核对，请重新查询。')
        if (++reviewChanges > 2) throw new Error('前台窗口持续变化，无法确认任务完成，请手动核实结果')
        review = '回答期间前台窗口或弹窗已变化，已丢弃旧结论。请根据最新画面重新核实，无法判断时请用 ask_user。'
      }
      if (!review && !verifyOnly && !problem && settings.routeMode === 'precise' &&
          run.terminal?.action === 'finish' && finishKind !== 'aborted') {
        // Do not anchor the reviewer on a possibly wrong primary answer.
        review = '主模型已提出完成。请独立核实当前画面并给出准确结果，证据不足时请用 ask_user。'
      }
      if (review) {
        run.terminal = null
        run.verifyOnly = true
        if (turn === maxTurns) throw new Error('已达轮次上限，无法复核结果。未自动重试该操作，请手动核实。')
        retryHint = review
        patch({ phase: 'waiting', retries: state.retries + 1, dropped: state.dropped + (problem ? 0 : 1),
          message: review.split('。')[0] + '，正在只读复核…' })
        await perception.waitForChange(frame.generation, waitForChangeMs)
        continue
      }
      const malformed = !problem && !sawObject && finishKind !== 'aborted' && /^\s*(?:```(?:json)?\s*)?\{/.test(parser.text)
      if (!run.terminal && run.step === initialStep && turn < maxTurns &&
          ((transientFailure(problem) && retries < 2) || (malformed && retries === 0))) {
        retries++
        if (malformed && frame.foregroundHwnd && !run.stageRetry) {
          run.stageRetry = {hwnd:frame.foregroundHwnd,view:frame.browserView,app:frame.app,dialog:frame.dialog}
        }
        // A truncated JSON response is a format issue, not a transport failover.
        if (transientFailure(problem) && !changedDesktop && !sawObject && settings.backupModel &&
            run.target.model !== settings.backupModel) run.backup = true
        retryHint = malformed ? '上次输出的 JSON 不完整或缺少 action。请严格按示例返回完整的单行动作。' : '上次连接暂时中断，未执行本轮动作。请根据最新画面规划。'
        patch({ phase: 'waiting', retries: state.retries + 1,
          message: run.backup && !malformed ? '连接中断，重新观察后使用已授权的备用模型。' : malformed ? '正在请求模型修正动作格式…' : `连接暂时失败，正在重试（${retries}/2）…` })
        await sleepAbortable((options.retryDelayMs ?? 600) * retries, run.controller.signal)
        continue
      }
      // The last action already succeeded locally. A transport outage must
      // not turn the next resume into a second chance to dispatch that action.
      if (transientFailure(problem) && retries >= 2 && run.lastWrite && !run.lastWrite.virtual &&
          run.step === initialStep && !run.inFlight && !run.terminal && frame.foregroundHwnd &&
          !run.recoveryWindow && turn < maxTurns && !run.handoff &&
          (!run.stages || (run.lastWrite.scope?.hwnd === frame.foregroundHwnd &&
            run.lastWrite.scope.view === frame.browserView && sameDialog(run.lastWrite.scope.dialog,frame.dialog))) &&
          ['background','drive'].includes(mode)) {
        run.verifyOnly = true
        run.recoveryWindow = { hwnd:frame.foregroundHwnd, app:frame.app, view:frame.browserView, dialog:frame.dialog }
        abortRun(run, 'pause')
        throw new StopRequested('pause')
      }
      if (problem) throw new Error(`模型请求失败：${modelFailureHint(problem) ||
        (streamFailure ? errorText(streamFailure) : readFailure({ failure }))}` +
        (changedDesktop ? '。本轮已执行操作，未自动重试，请核实当前界面。' : ''))
      if (finishKind === 'aborted') throw new Error('模型生成被中止')
      run.stageRetry = null
      if (run.terminal) break
      if (!sawObject) throw new Error('模型没有返回带 action 的 JSON 动作')

      if (onlyWaiting && run.step > initialStep && ['economy', 'fast'].includes(settings.routeMode)) {
        run.idleView = { ...run.lastView, count: sameWait ? idle.count + 1 : 1, model: route.model,
          attachment: run.target.endpoint ? null : imageRef }
      }
      run.backup = false
      retryHint = ''
      retries = 0
      patch({ phase: 'waiting', message: `第 ${turn} 轮动作已执行，等待屏幕变化…` })
      // Preserve the watcher transition before forcing the new foreground
      // capture, but cap the wait after an already confirmed activation.
      if (!run.history.at(-1)?.textTarget) {
        await perception.waitForChange(frame.generation, run.activated ? Math.min(200,waitForChangeMs) : waitForChangeMs)
      }
      assertAlive(run)
    }

    if (run.terminal?.action === 'finish') {
      const summary = run.terminal.summary
      const next = nextStageCheckpoint(run, { maxTurns, maxActions })
      if (next) {
        if (!scopeMatches(run)) throw Error('模型、执行模式或显示器已变化，后续阶段未启动。')
        // Previous stage metadata is local to the timeline, never part of the next model request.
        next.timeline = [...run.timeline, ...run.history.map(({ step, action, ok, at, guided }) =>
          ({ step, action, ok, at, guided }))].slice(-maxActions)
        next.firstStartedAt = run.firstStartedAt
        checkpoint = next
        run.finished = true
        const message = '第 ' + run.stages.current + '/' + run.stages.total +
          (mode === 'dry-run' ? ' 阶段预览完成，未执行。继续后预览下一阶段。' : ' 阶段已完成。请核实结果，点击继续后才开始下一阶段。')
        emit('answer', { text: summary, turn: run.turn }, run.epoch)
        patch({ phase: 'paused', message, summary, transcript: next.command, plan: null, error: '' })
        return
      }
      emit('answer', { text: summary, turn: run.turn }, run.epoch)
      showOverlay({ kind: 'answer', text: summary, step: run.step, mode })
      patch({ phase: 'done', message: summary, summary })
      run.finished = true
      return
    }
    if (run.terminal?.action === 'ask_user' && run.stages && run.step < maxActions && run.turn < maxTurns) {
      patch({ message: run.terminal.question })
      run.clarification = run.terminal.question
      abortRun(run, 'pause')
      throw new StopRequested(run.stopReason)
    }
    if (run.terminal?.action === 'ask_user') {
      emit('confirm.request', { question: run.terminal.question, runId: run.id, turn: run.turn }, run.epoch)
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

  // Bind speech at voice onset, before recognition/network latency. A delayed
  // transcript can never turn a finished task into an unrelated new command.
  function beginSpeech({ reviewFirst = false } = {}) {
    reconcileScope()
    const run = activeRun
    const blocked = Boolean(pendingConfirm || checkingApproval || credentialsChanging || disposed)
    const interrupted = Boolean(run && !blocked && !run.finished && !run.stopReason)
    if (interrupted) abortRun(run, 'speech')
    const token = Object.freeze({ runId: run?.id ?? checkpoint?.id ?? null, interrupted })
    speechTicket = { token, blocked, confirmId:pendingConfirm?.id, reviewFirst: reviewFirst === true, scope: scopeOf(settings), display: options.displayKey?.(),
      epoch: state.epoch, settling: run?.stopReason && run.promise }
    return token
  }

  // Partial speech may only draw a transient marker. No model request,
  // keystroke, pointer movement, or permission decision comes from a draft.
  function speechMarker(text, token) {
    if (disposed || credentialsChanging || checkingApproval || pendingConfirm) return false
    if (token && speechTicket?.token === token && !token.runId && !speechTicket.warmed &&
        !speechTicket.blocked && !speechTicket.claimed && !activeRun && !checkpoint && !speechTicket.reviewFirst &&
        settings.streamingConsent && !settings.plannerCompatible && helper.ensure && scopeOf(settings) === speechTicket.scope &&
        /^(?:请)?(?:打开|查看|读取|检查|标出|指出|统计|查找|启动|切换|向上滚动|向下滚动)/.test(String(text).trim())) {
      speechTicket.warmed = true
      void Promise.resolve().then(() => {
        if (speechTicket?.token === token && !speechTicket.claimed && !disposed &&
            settings.streamingConsent && scopeOf(settings) === speechTicket.scope) return warmHelper()
      }).catch(() => {})
    }
    if (token && (!speechTicket || speechTicket.token !== token || speechTicket.blocked ||
        speechTicket.claimed || !token.runId ||
        token.runId !== checkpoint?.id || !scopeMatches(checkpoint))) return false
    // A partial can preheat an approved local helper, but cannot start a screen stream.
    const intent = markerIntent(text)
    if (intent === 'clear') {
      if (token && !speechTicket.marked) return false
      if (token) speechTicket.marked = null
      void hideOverlay()
      return true
    }
    const size = perception.frameSize
    if (!intent || !size || !size.every(n => Number.isFinite(n) && n > 0)) return false
    const region = intent.match(/左上角|右上角|左下角|右下角|中央|中心|正上方|正下方|左侧|右侧/g).at(-1)
    if (token) {
      if (speechTicket.marked === region || speechTicket.markCount >= 4) return false
      speechTicket.markCount = (speechTicket.markCount || 0) + 1
      speechTicket.marked = region
    }
    showOverlay({ kind: 'action', action: 'move', mode: 'guide', label: '语音指引 · ' + region,
      x: Math.floor(size[0] * (region.includes('左') ? .1 : region.includes('右') ? .9 : .5)),
      y: Math.floor(size[1] * (region.includes('上') ? .1 : region.includes('下') ? .9 : .5)) })
    return true
  }

  async function finishSpeech(token, input, signal) {
    const ticket = speechTicket
    const ignored = { kind: 'ignored' }
    const valid = () => ticket && ticket === speechTicket && token === ticket.token &&
      !disposed && !signal?.aborted && state.epoch === ticket.epoch && !credentialsChanging &&
      ticket.scope === scopeOf(settings) && ticket.display === options.displayKey?.()
    // Consume the token before parsing or awaiting teardown. A duplicate
    // final (even a stop command) must not race the accepted transcript.
    if (!ticket || ticket.token !== token || ticket.claimed) return ignored
    ticket.claimed = true
    if (!valid()) return ignored
    const text = normalizeCommand(input)
    const edit = speechDirective(text)
    const { runId } = token
    if (edit.kind === 'stop' && runId && (activeRun?.id === runId || checkpoint?.id === runId)) {
      stop('voice')
      return { kind: 'stop', runId }
    }
    // A completed withdrawal can reject only the exact pending prompt
    // present at speech onset. A delayed transcript cannot deny its successor.
    if (edit.kind === 'pause' && runId && activeRun?.id === runId &&
        ticket.confirmId && ticket.confirmId === pendingConfirm?.id) {
      cancelConfirmation('cancelled')
      return {kind:'notice',runId,message:'已撤回本次确认，未批准操作。'}
    }
    if (ticket.blocked || pendingConfirm || checkingApproval) return ignored
    if (ticket.settling) await ticket.settling
    if (!valid() || activeRun || pendingConfirm || checkingApproval) return ignored
    speechTicket = null
    const notice = message => ({ kind: 'notice', runId, message })
    if (edit.kind === 'confirmation') return notice('语音不能代替确认，请检查当前任务并手动操作。')
    if (!runId) {
      if (checkpoint || edit.kind !== 'draft') return notice('当前没有可操作的任务。')
      if (ticket.reviewFirst) return { kind: 'draft', runId: null, revision: 'new', text }
      return { kind: 'started', ...launch(text) }
    }
    if (checkpoint?.id !== runId || !scopeMatches(checkpoint)) return ignored
    if (edit.kind !== 'draft') return notice('任务已暂停。请检查屏幕后手动点击「继续」。')
    if (checkpoint.verifyOnly) return notice('当前仅允许复核结果，不能修改任务。')
    if (edit.revision === 'handoff' && (checkpoint.stageStart || edit.text.length > 360)) {
      return notice('阶段切换时不能交接。其他阶段的交接说明最多 360 字。')
    }
    if (!edit.text) return notice('请补充具体内容，或手动编辑目标。')
    return { ...edit, runId }
  }

  // One automatic review request per manual guide interruption. The normal
  // handoff path still asks for consent and accepts no synthetic approval.
  function scheduleGuideReview(run, saved) {
    const target = run.reviewWindow
    if (!saved?.manual || saved.mode !== 'guide' || !settings.guideAutoReview ||
        saved.verifyOnly || !target || run.handoff || run.stages) return
    const valid = () => checkpoint === saved && !disposed && !activeRun && !speechTicket &&
      !pendingConfirm && !checkingApproval && !credentialsChanging && settings.guideAutoReview && scopeMatches(saved)
    if (!valid()) return
    let since = Date.now()
    const deadline = since + 15000
    const tick = async () => {
      if (!valid() || Date.now() >= deadline) return
      const input = await helper.request('poll')
      if (!valid() || !input?.ok) return
      if (input.pressed) { stop('hotkey'); return }
      if (input.userInput) since = Date.now()
      if (Date.now() - since < (options.guideQuietMs ?? 2000)) { schedule(); return }
      const info = await helper.request('window.current')
      if (!valid()) return
      if (!info?.ok || info.dialog || info.hwnd !== target.hwnd || (target.browserView && target.browserView !== info.browserView)) {
        patch({message:'窗口或标签已变化，保留暂停状态，请手动核对。'})
        return
      }
      resume(saved.id)
    }
    function schedule() {
      const timer = setTimeout(()=>{ void tick().catch(()=>{}) },150)
      timer.unref?.()
    }
    schedule()
  }

  function pause(runId) {
    if (!activeRun || activeRun.id !== runId || activeRun.finished || activeRun.stopReason || pendingConfirm || checkingApproval) {
      throw withStatus(409, '任务已变化或正在等待确认')
    }
    abortRun(activeRun, 'pause')
  }

  function resume(runId, replacement, revision = 'replace') {
    reconcileScope()
    if (expiredId && runId === expiredId) throw withStatus(409, '原任务已失效，请重新下达指令')
    if (!checkpoint || checkpoint.id !== runId) throw withStatus(409, '没有可以继续的任务')
    if (!scopeMatches(checkpoint)) {
      invalidateContext()
      throw withStatus(409, '执行模式、显示器或模型已更换，请重新下达指令')
    }
    if (!['replace', 'append', 'handoff'].includes(revision) || (revision === 'append' && replacement === undefined)) {
      throw withStatus(400, '请选择替换目标或提供补充要求')
    }
    if (suggestIntent(replacement) === 'cancel') {
      stop()
      return { runId, cancelled: true }
    }
    const lostTarget = checkpoint.lastWrite?.virtual && !checkpoint.verifyOnly
    const previous = lostTarget ? {
      ...checkpoint, ...checkpoint.lastWrite.prior, retarget: true,
      history: checkpoint.history.map(({ textTarget, ...step }) => step),
    } : checkpoint
    if (revision === 'handoff' || (previous.manual && replacement === undefined && !previous.verifyOnly)) {
      if (previous.verifyOnly || previous.stageStart) throw withStatus(409, '只读复核或阶段切换不能交接操作')
      const note = typeof replacement === 'string' ? replacement.trim() : ''
      if (revision === 'handoff' && (!note || note.length > 360 || /[\x00-\x08]/.test(note))) {
        throw withStatus(400, '请用 1～360 字描述手动完成的步骤')
      }
      return launch(previous.command, { ...previous,
        lastWrite: previous.lastWrite && { ...previous.lastWrite, workflow: null },
        handoff: { baseline: previous.lastView, note },
        plan: null, reference: undefined, retarget: true, activated: null,
        history: previous.history.map(({ textTarget, ...step }) => step) })
    }
    if (replacement !== undefined) {
      if (checkpoint.verifyOnly) throw withStatus(409, '操作后只读复核期间不能改写任务')
      if (revision === 'append') {
        let addition
        try { addition = normalizeCommand(replacement) } catch (error) { throw withStatus(400, errorText(error)) }
        replacement = previous.command + (previous.stages
          ? '。用户追加要求（与之前冲突时以此为准） '
          : '\n用户追加要求（与之前冲突时以此为准）\n') + addition
      }
      // Keep the action budget, replay guard and display binding, discard obsolete targets.
      const history = previous.history.map(({ textTarget, ...step }) => step)
      return launch(replacement, { ...previous, revised: true, retarget: true, context: [],
        history, reference: undefined, plan: null })
    }
    return launch(previous.command, previous)
  }

  function literalDate(command) {
    return /^(?:请)?(?:在当前输入框)?(?:输入|填写)日期「(\d{4}-\d{2}-\d{2})」[。！!]?$/.exec(command)?.[1]
  }

  function launch(input, previous = null, conversation = null, taskOptions = {}) {
    if (credentialsChanging) throw withStatus(409, '正在更新密钥，请稍后再试')
    reconcileScope()
    if ((previous && !checkpoint) || (conversation && !memory)) throw withStatus(409, '当前上下文已变化，请重新下达指令')
    if (disposed) throw withStatus(503, '插件已停用')
    let command, stages
    try {
      ({ command, stages } = prepareCommand(input, { staged: taskOptions?.staged, previous }))
      const date = literalDate(command)
      if (date && (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date)) {
        throw Error('该日期不存在，请核对年月日')
      }
    } catch (error) { throw withStatus(400, errorText(error)) }
    if (suggestIntent(command) === 'cancel') throw withStatus(409, '没有可用文字取消的暂停任务。运行中请点停止。')
    if (checkpoint && !previous) throw withStatus(409, '已有暂停中的任务，请继续、修改目标或停止')
    if (activeRun || pendingConfirm || checkingApproval) throw withStatus(409, `有一个指令正在执行。先点「停止」或按 ${emergencyLabel()}，再试下一条。`)
    expiredId = null
    checkpoint = null
    memory = null
    const controller = new AbortController()
    speechTicket = null
    const epoch = state.epoch + 1
    state.epoch = epoch
    const run = {
      id: makeRunId(),
      stages, command, dateInput:literalDate(command),
      firstStartedAt: previous?.firstStartedAt ?? Date.now(),
      timeline: previous?.timeline ?? [],
      handoff: previous?.handoff,
      lastView: previous?.lastView,
      selection: previous?.selection ?? conversation?.selection ?? plannerModel(ctx, settings),
      context: previous?.context ?? conversation?.turns ?? [],
      revised: previous?.revised ?? false,
      retarget: previous?.retarget ?? Boolean(conversation),
      mode,
      monitor: settings.monitor,
      displayKey: previous?.displayKey ?? conversation?.displayKey ?? options.displayKey?.(),
      resumed: Boolean(previous && !previous.stageStart),
      recovery: previous?.recovery ?? new RecoveryGuard(),
      failedWriteDigest: previous?.failedWriteDigest, correctedClaim: previous?.correctedClaim,
      beforeAction: previous?.beforeAction,
      lastWrite: previous?.lastWrite,
      trialUsed: previous?.trialUsed,
      autoReadApp:previous?.autoReadApp, readScope:previous?.readScope,
      stageRetry: previous?.stageRetry,
      recoveryWindow: previous?.recoveryWindow,
      verifyOnly: previous?.verifyOnly ?? false,
      perceptionHeld: false,
      controller,
      epoch,
      step: previous?.step ?? 0,
      turn: previous?.turn ?? 0,
      history: previous?.history ?? [],
      reference: previous?.reference, referenceWindow: previous?.referenceWindow, activated: previous?.activated,
      plan: previous?.plan ?? (!conversation && (!previous || previous.stageStart || previous.revised) &&
        !previous?.handoff && !previous?.verifyOnly ? taskOutline(command) : null),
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
      step: run.step,
      turn: run.turn,
      actions: [...run.history],
      plan: run.plan,
      canResume: false,
      retries: previous ? state.retries : 0,
      reviews: previous ? state.reviews : 0,
      runId: run.id,
      startedAt: Date.now(), startupKind: null, startupParts: null, firstActionMs: null, firstDispatchMs:null, preDispatchReadMs:null, firstGateMs:null, startupMs: null, failureStage: '', totalCaptureMs:0, totalLocateMs:0, totalAttachMs:0, inferenceMs: 0, longestReadMs:0, longestReadTurn:0, longestReadPhase:"", executionMs: 0, captureMs: null, locateMs: null, attachmentMs: null, reusedAttachment: false,
      finishedAt: null,
      dropped: previous ? state.dropped : 0,
      estimatedCents: previous ? state.estimatedCents : 0,
      missingUsage: previous ? state.missingUsage : false,
      usage: previous ? state.usage : { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    })
    usageTracker?.beginTask?.(run.id, { command, mode })
    const watchdog = setInterval(async () => {
      if (!run.allowHotkey || run.finished || run.controller.signal.aborted || run.polling) return
      run.polling = true
      try {
        const awaitingAnswer = pendingConfirm || checkingApproval
        const reply = await helper.request('poll')
        if (reply?.ok && reply.pressed) abortRun(run, 'hotkey')
        else if (reply?.ok && reply.userInput && settings.physicalInputInterrupt &&
          !awaitingAnswer && !pendingConfirm && !checkingApproval) abortRun(run, 'user-input')
      } catch { /* helper failures surface through the main request path */ }
      finally { run.polling = false }
    }, settings.physicalInputInterrupt ? 75 : 150)
    watchdog.unref?.()
    run.watchdog = watchdog
    run.promise = (async () => {
      try {
        await executeRun(run)
      } catch (error) {
        // Native frame reads may reject directly before the next assertAlive.
        if (run.perceptionHeld && perception.layoutError) {
          run.invalidated = true
          settings.streamingConsent = false
          memory = null
          checkpoint = null
        }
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
          if (['pause', 'user-input', 'speech'].includes(run.stopReason) && !disposed && !run.invalidated && !run.inFlight &&
              run.step < maxActions && run.turn < maxTurns) {
            const { id, command, selection, mode, monitor, step, turn, history, beforeAction, lastWrite, verifyOnly } = run
            checkpoint = { autoReadApp:run.autoReadApp, readScope:run.readScope, stageRetry:run.stageRetry, trialUsed:run.trialUsed, recoveryWindow: run.recoveryWindow, speech: run.stopReason === 'speech', firstStartedAt: run.firstStartedAt, timeline: run.timeline, manual: run.stopReason === 'user-input', lastView: run.lastView,
              stages: run.stages, recovery: run.recovery, failedWriteDigest: run.failedWriteDigest, correctedClaim: run.correctedClaim, id, command, selection, mode, monitor, step, turn, context: run.context, revised: run.revised, retarget: run.retarget, reference: run.reference, referenceWindow: run.referenceWindow, activated: run.activated, history, beforeAction, lastWrite, verifyOnly, plan: run.plan, displayKey: run.displayKey }
            const reason = run.stopReason === 'speech' ? '听到插话，' : run.stopReason === 'user-input' ? '检测到物理键鼠输入，' : ''
            patch({ phase: 'paused', message: run.recoveryWindow ? '操作后连接多次中断。继续时只读复核原窗口，不会重做操作。' : run.clarification ? '需要澄清，请补充要求后继续。' + run.clarification : reason + '已暂停。继续时会重新看屏并规划。', error: '' })
          } else {
            const summary = run.inFlight ? message + ' 有操作可能已生效，请先核实结果。' : message
            patch({ phase: 'done', message: summary, summary, error: '' })
          }
        } else {
          const message = errorText(error) + (run.inFlight ? '。操作可能已生效，未自动重试，请先核实结果。' : '')
          patch({ phase: 'error', message, error: message, failureStage: run.phaseCode || 'startup' })
          emit('error', { message, runId: run.id }, state.epoch)
          logger.warn?.('[dsh-desktop-pilot] run failed:', message)
        }
      } finally {
        run.finished = true
        clearInterval(watchdog)
        usageTracker?.finishTask?.(run.id, { steps: run.step, mode })
        if (run.perceptionHeld) {
          try { await perception.stop() } catch (error) { logger.warn?.('[dsh-desktop-pilot] perception stop failed:', errorText(error)) }
        }
        if (activeRun === run) {
          activeRun = null
          remember(run)
          if (!disposed && !run.invalidated && !checkpoint) {
            const outcome = run.stopReason ? 'stopped' : run.terminal?.action ?? (run.limitReached || run.turn >= maxTurns ? 'limit' : 'done')
            archive.record(localScope, { ...state, startedAt: run.firstStartedAt, finishedAt: Date.now(),
              actions: [...run.timeline, ...state.actions] }, {
              outcome, privateGoal: Boolean(run.context.length || run.stages || run.handoff || run.revised),
            })
          }
        }
        patch({ finishedAt: Date.now(), canResume: checkpoint?.id === run.id })
        if (run.stopReason === 'user-input') scheduleGuideReview(run,checkpoint)
      }
    })()
    return { runId: run.id }
  }

  function stop(reason = 'user') {
    speechTicket = null
    if (reason === 'voice') emit('voice.shutdown', { reason })
    expiredId = null
    if (memory) {
      memory = null
      patch({})
    }
    if (checkpoint) {
      checkpoint = null
      patch({ phase: 'done', canResume: false, message: '已结束暂停的任务。已经执行的操作不会撤回。' })
    }
    if (['pause', 'user-input', 'speech'].includes(activeRun?.stopReason)) activeRun.stopReason = reason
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
    reconcileScope()
    return {
      ok: true,
      version: VERSION,
      protocol: 2,
      session: sessionId,
      state: snapshot(),
      selection: activeRun ? activeRun.selection : checkpoint?.selection ?? plannerModel(ctx, settings),
      helper: helper.status?.() ?? { running: false },
      emergencyKey: settings.emergencyKey,
      mode,
      settings: getSettings(),
      speechAvailable: Boolean(speechService(ctx)?.transcribe),
      capabilities: [
        'streaming-planner',
        'compatible-planner',
        'planner-pause-resume',
        'planner-follow-up',
        'planner-revise',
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
    speechTicket = null
    disposed = true
    memory = null
    checkpoint = null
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
    memory = null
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
    if (mode === 'guide') entry.guided = true
    patch({ phase: 'idle', message: (mode === 'guide' ? '已标注：' : '已执行：') + entry.label, step: state.step, error: '', plan: null })
    emit('act', { record: entry }, state.epoch)
    return entry
  }

  function recordRealtimeTranscript(text) {
    memory = null
    const value = typeof text === 'string' ? text.trim() : ''
    if (!value) return
    patch({ transcript: value })
  }

  return {
    taskHistory,
    beginSpeech, finishSpeech,
    speechPreview(token, text) {
      if (!token?.runId || speechTicket?.token !== token || speechTicket.claimed || speechTicket.blocked ||
          disposed || pendingConfirm || state.epoch !== speechTicket.epoch || speechTicket.scope !== scopeOf(settings) ||
          token.runId !== (activeRun?.id ?? checkpoint?.id)) return ''
      const cue = previewSpeech(text)
      const outline = taskOutline(text)
      return outline ? (cue || '语音预览') + ' · ' + outline.steps.slice(0,3).join(' → ') : cue
    },
    startCommand: (input, opts) => launch(input, null, null, opts),
    followUp,
    inspectMemory,
    clearMemory,
    changeCredentials,
    pause,
    resume,
    stop,
    transcribe,
    status,
    dispose,
    snapshot,
    subscribe,
    publish(type, data = {}) {
      return emit(type, data, state.epoch)
    },
    showOverlay, speechMarker,
    hideOverlay,
    recordRealtimeAction,
    recordRealtimeTranscript,
    getSettings,
    applySettings,
    updateSettings,
    confirmAction,
    waitForGuide,
    requestConfirmation,
    confirmAnswer,
    cancelConfirmation,
    ensureStreamingConsent,
    syncPrivacy,
    get helper() { return helper },
    get perception() { return perception },
    get mode() { return mode },
    get activeRun() { return activeRun },
    get changingCredentials() { return credentialsChanging },
    get confirming() { return Boolean(pendingConfirm || checkingApproval) },
    get sessionId() { return sessionId },
  }
}
