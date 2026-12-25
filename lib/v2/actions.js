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

/** Execute one validated action through the native helper. */
export async function executeDesktopAction(helper, action, { mode = 'background', signal } = {}) {
  if (mode === 'guide' && action.action === 'wait') {
    await sleepAbortable(action.ms, signal)
    return { ok: true, skipped: true, mode }
  }
  if (mode === 'guide' || mode === 'dry-run') {
    return { ok: true, skipped: true, mode }
  }
  switch (action.action) {
    case 'move':
      return await helper.request('move', { x: action.x, y: action.y, mode })
    case 'click':
    case 'double_click':
    case 'right_click':
      return await helper.request('click', {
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
      return await helper.request('type', { text: action.text, mode })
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
  if (result?.element) {
    event.element = {
      name: result.element.name || '',
      role: result.element.role || '',
    }
  }
  if (result?.method) event.method = result.method
  return event
}

export { normalizeAction }
