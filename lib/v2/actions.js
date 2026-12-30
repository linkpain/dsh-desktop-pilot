/**
 * Shared desktop action execution and overlay projection for Planner and
 * Realtime. The native helper owns the actual SendInput / UIA behavior; this
 * module adds execution modes and the annotation payload the HUD draws.
 *
 * Modes:
 *   background - UIA / window-message actions; do not move the physical mouse
 *   drive      - real SendInput mouse/keyboard
 *   guide      - do not execute; draw a target/pointer annotation
 *   dry-run    - do not execute and do not draw
 */
import { actionLabel, normalizeAction } from '../protocol.js'

export const EXECUTION_MODES = ['background', 'drive', 'guide', 'dry-run']

export function normalizeMode(value) {
  const candidate = String(value ?? '').trim().toLowerCase()
  return EXECUTION_MODES.includes(candidate) ? candidate : 'background'
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return }
    const timer = setTimeout(() => { cleanup(); resolve() }, Math.max(0, ms))
    const onAbort = () => { clearTimeout(timer); cleanup(); reject(new DOMException('Aborted', 'AbortError')) }
    const cleanup = () => signal?.removeEventListener('abort', onAbort)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

// Only fixed, non-sensitive outcomes can enter the HUD and planner history.
// A verified control state is evidence for this step, never for the whole task.
const checks = new Map([
  ['scroll:scroll:scrolled', '已核对滚动方向'],
  ['type:value:text-matched', '已核对输入内容'],
  ['click:toggle:checked', '已勾选'],
  ['click:toggle:unchecked', '已取消勾选'],
  ['click:select:selected', '已选中'],
  ['click:expand:expanded', '已展开'],
  ['click:expand:collapsed', '已收起'],
])

export function controlOutcome(action, result) {
  if (!result?.ok || result.skipped || !result.background) return ''
  if (action.action === 'click' && result.method === 'text-target') return '已指定后台输入框'
  return checks.get([action.action, result.method, result.verified].join(':')) ?? ''
}

export function actionFailure(result) {
  if (result?.error === 'APP_AMBIGUOUS') return '有多个匹配窗口，请先选择目标窗口。'
  if (result?.error === 'APP_MISSING') return '找不到应用或已打开的窗口，请检查是否已安装。'
  if (result?.error === 'APP_MONITOR') return '目标窗口在其他显示器，请先移到已共享的屏幕。'
  if (result?.error === 'APP_FOCUS') return '无法确认应用已切到前台，请手动切换后再继续。'
  if (result?.uncertain) return '无法核实控件结果，操作可能已经生效。已停止，请检查界面，避免重复操作。'
  switch (result?.error) {
    case 'UIA_SCROLL_BOUNDARY': return '当前区域已滚动到边界，请检查目标位置。'
    case 'UIA_TARGET_CHANGED': return '控件已变化或无法核实，未执行操作。'
    case 'UIA_PROTECTED': return '受保护的输入框需要你亲自操作。'
    case 'UIA_VALUE_UNAVAILABLE': return '输入框只读或不支持后台输入，未发送按键。'
    case 'UIA_ACTION_UNSUPPORTED': return '该控件不支持后台点击，请手动操作。'
    default: return ''
  }
}

/** Execute one validated action through the native helper. */
export async function executeDesktopAction(helper, action, { mode = 'background', signal, uiInfo } = {}) {
  const target = mode === 'background' && typeof uiInfo?.targetRef === 'string'
    ? { targetRef: uiInfo.targetRef } : {}
  if (mode === 'guide' && action.action === 'wait') {
    await sleepAbortable(action.ms, signal)
    return { ok: true, skipped: true, mode }
  }
  if (mode === 'guide' || mode === 'dry-run') {
    return { ok: true, skipped: true, mode }
  }
  switch (action.action) {
    case 'open_app':
    case 'switch_app':
      if (!uiInfo?.sourceHwnd) return { ok: false, error: 'APP_FOCUS' }
      return helper.request('app.activate', {
        app: action.app, launch: action.action === 'open_app', sourceHwnd: uiInfo.sourceHwnd,
        ...(uiInfo.title ? { exactTitle:uiInfo.title } : {}),
      })
    case 'move':
      return await helper.request('move', { x: action.x, y: action.y, mode })
    case 'click':
    case 'double_click':
    case 'right_click':
      return await helper.request('click', {
        ...target,
        ...(mode === 'background' && uiInfo?.selectOnly ? { selectOnly:true } : {}),
        ...(mode === 'background' && uiInfo?.expectedToggle ? {expectedToggle:uiInfo.expectedToggle} : {}),
        x: action.x,
        y: action.y,
        button: action.action === 'right_click' ? 'right' : 'left',
        count: action.action === 'double_click' ? 2 : 1,
        mode,
      })
    case 'drag':
      return await helper.request('drag', {
        x1: action.x1, y1: action.y1, x2: action.x2, y2: action.y2, duration: action.duration, mode,
      })
    case 'scroll':
      return await helper.request('scroll', {
        deltaY: action.deltaY,
        ...(action.x !== undefined ? { x: action.x, y: action.y } : {}),
        mode,
      })
    case 'type':
      return await helper.request('type', { text: action.text, mode, ...target })
    case 'key':
      return await helper.request('key', { keys: action.keys, mode })
    case 'wait':
      await sleepAbortable(action.ms, signal)
      return { ok: true }
    default:
      throw new Error(`不支持的动作：${action.action}`)
  }
}

/**
 * Build the HUD annotation for one action. Returns null for actions without
 * a screen position (type/key/wait) or for dry-run.
 */
export function overlayForAction(action, { mode = 'background', step, label, result } = {}) {
  if (!action || mode === 'dry-run') return null
  const event = {
    kind: mode === 'guide' ? 'guide' : 'action',
    action: action.action,
    step,
    label: label || actionLabel(action),
    mode,
  }
  if (action.action === 'drag') {
    event.x = action.x1
    event.y = action.y1
    event.toX = action.x2
    event.toY = action.y2
  } else if (action.x !== undefined && action.y !== undefined) {
    event.x = action.x
    event.y = action.y
  } else {
    return null
  }
  if (result?.bounds) event.target = result.bounds
  if (result?.method) event.method = result.method
  return event
}

export { normalizeAction }
