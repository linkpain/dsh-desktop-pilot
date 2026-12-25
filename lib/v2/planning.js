import { isSensitiveApp, sameConfirmationTarget } from './safety.js'

const roles = new Set(['Button', 'Edit', 'CheckBox', 'RadioButton', 'ComboBox', 'TabItem', 'MenuItem', 'ListItem', 'Hyperlink', 'TreeItem'])
const pointActions = new Set(['click', 'double_click', 'right_click', 'scroll', 'move'])

// Only the public geometry goes in the prompt. Local UIA identities live for
// one observation and never appear in a checkpoint, event or model request.
export function controlIndex(reply, frame, turn, sensitiveApps = []) {
  const local = new Map()
  const items = []
  const origin = reply?.origin
  if (reply?.ok && Array.isArray(reply.controls) && Number.isInteger(origin?.x) && Number.isInteger(origin?.y)) {
    for (const candidate of reply.controls.slice(0, 32)) {
      const { element: el, window } = candidate ?? {}
      const role = el?.role?.split('.').at(-1)
      if (!candidate?.ok || !window?.hwnd || !el?.runtimeId || !el.processId || el.password !== false || !roles.has(role)) continue
      if (isSensitiveApp([window.process, window.title, el.name].join(' '), sensitiveApps)) continue
      const { x, y, width, height } = el.bounds || {}
      if (![x, y, width, height].every(Number.isInteger) || width <= 0 || height <= 0) continue
      const left = x - origin.x
      const top = y - origin.y
      if (left < 0 || top < 0 || left + width > frame.width || top + height > frame.height) continue
      const id = 't' + turn + '-' + (items.length + 1)
      items.push({ id, role, box: [left, top, width, height] })
      local.set(id, { candidate, x: left + Math.floor(width / 2), y: top + Math.floor(height / 2) })
    }
  }
  return {
    items,
    resolve(object) {
      if (!Object.hasOwn(object, 'controlId')) return { input: object }
      const hit = local.get(object.controlId)
      if (!hit || !pointActions.has(object.action)) return null
      return {
        input: { ...object, x: hit.x, y: hit.y },
        expected: hit.candidate,
      }
    },
  }
}

export function stillMatches(expected, actual) {
  return sameConfirmationTarget(expected, actual) &&
    expected.window.process === actual.window?.process && expected.window.title === actual.window?.title &&
    actual.element.enabled !== false && actual.element.offscreen !== true
}

// Plan annotations are advisory and are never interpreted as commands.
export function advancePlan(previous, object) {
  let steps = previous?.steps
  if (!steps && Array.isArray(object.plan) && object.plan.length >= 2 && object.plan.length <= 8 &&
      object.plan.every(s => typeof s === 'string' && s.trim() && s.length <= 60)) {
    steps = object.plan.map(s => s.trim().replace(/\s+/g, ' '))
  }
  if (!steps) return null
  const current = previous?.current ?? 1
  const next = object.planStep
  if (previous && next !== current + 1) return previous
  return { steps, current: previous && next <= steps.length ? next : current }
}
