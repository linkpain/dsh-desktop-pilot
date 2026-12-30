import { createHash } from 'node:crypto'

// Only consider known pre-dispatch failures. The engine already handles
// stale targets separately and must keep handling all other native errors.
const alternatives = new Map([
  ['UIA_SCROLL_BOUNDARY', {
    action: 'scroll',
    message: '已到滚动边界',
    hint: '该区域已到滚动边界，本次没有滚动。先检查目标是否可见，必要时换到正确的滚动区域或反向查看。',
  }],
  ['UIA_ACTION_UNSUPPORTED', {
    action: 'click',
    message: '控件不支持后台点击',
    hint: '这次后台点击未发出。请找能完成同一目标的其他可见控件，不要改用快捷键、双击或右键绕过限制。',
  }],
  ['UIA_VALUE_UNAVAILABLE', {
    action: 'type',
    message: '输入框只读或不支持后台输入',
    hint: '本次未输入文字。请先重新点击可编辑的目标输入框，不要在原焦点输入或使用按键绕过限制。',
  }],
])

const hash = values => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const passive = new Set(['wait', 'move', 'scroll'])

// Keep only local fingerprints. Durations, narration and scroll magnitude
// do not turn an otherwise identical attempt into a new strategy.
function sample({ action: a, turn, digest, frame }) {
  const dialog = frame?.dialog
  return {
    turn,
    action: a.action,
    scene: hash([digest, frame?.foregroundHwnd, dialog?.id, dialog?.x, dialog?.y, dialog?.width, dialog?.height]),
    target: hash([a.action, a.x, a.y, a.x1, a.y1, a.x2, a.y2, Math.sign(a.deltaY || 0), a.app, a.keys, a.text]),
  }
}

const same = (a, b) => a.scene === b.scene && a.target === b.target
const stop = (code, message) => ({ kind: 'stop', code, message, hint: '' })

/** Per-task guard. It never dispatches actions, retries a write or changes mode. */
export class RecoveryGuard {
  #history = []
  // A replan or an edit selection resets loop detection, but neither
  // undoes a confirmed write. Keep only fingerprints until the task ends.
  #confirmed = new Set()
  #unsupported = new Set()

  // UIA identities are already local hashes. A moved target does not
  // acquire a new background click pattern just by changing coordinates.
  unsupported(identity) {
    return Boolean(identity && this.#unsupported.has(identity))
  }
  #blocked = []
  #alternatives = 0
  #needsField = false
  #field = null

  #alternative(current, code, { message, hint }) {
    if (this.#alternatives >= 2) return stop(code, '已尝试两次调整操作，请手动核实当前界面。')
    this.#alternatives++
    if (current.action === 'type') {
      this.#needsField = true
      if (this.#field) this.#blocked.push(this.#field)
    } else this.#blocked.push(current)
    this.#history = []
    return {
      kind: 'replan', code, message,
      hint: hint + '请依据最新截图换一种方法，不要重放已执行的动作或声称失败的步骤已完成。无法确定时请用 ask_user。',
    }
  }

  // Check the proposed action before approval and dispatch. The engine keeps
  // its own stricter immediate-repeat, confirmation and read-only checks.
  check(input) {
    const next = sample(input)
    if (this.#needsField && ['type', 'key'].includes(next.action)) {
      return stop('UIA_VALUE_UNAVAILABLE', '未重新选择可编辑的输入框，已停止，避免向错误的窗口输入。')
    }
    if (this.#blocked.some(item => same(item, next))) {
      return stop('REPEATED_ATTEMPT', '画面未变，已拦截重复的失败操作，请手动核实目标。')
    }

    const previous = this.#history.filter(item => next.turn == null || item.turn !== next.turn)
    if (this.#confirmed.has(next.scene + "/" + next.target)) {
      return stop('REPEATED_SENSITIVE', '已拦截同一画面上重复的敏感操作，请手动核实结果。')
    }
    const recent = previous.slice(-3)
    if (passive.has(next.action) && recent.length === 3 &&
        recent.every(item => item.scene === next.scene && item.safe) &&
        recent.some(item => same(item, next))) {
      return this.#alternative(next, 'NO_PROGRESS', {
        message: '连续多轮画面没有进展',
        hint: '连续等待、移动或滚动没有带来可见进展。请检查加载提示、遮挡和当前窗口，改用可见的目标控件。',
      })
    }

    // Require two complete passes through the same scenes before intercepting
    // the start of a third. Repeating a gesture on new pages is legitimate.
    for (const period of [2, 3]) {
      const cycle = previous.slice(-2 * period)
      if (cycle.length !== 2 * period || !same(cycle[0], next) ||
          !cycle.slice(0, period).every((item, i) => same(item, cycle[i + period]))) continue
      if (!cycle.every(item => item.safe)) {
        return stop('ACTION_LOOP', '检测到操作循环，涉及可能已生效的步骤，已停止，请手动核实结果。')
      }
      return this.#alternative(next, 'ACTION_LOOP', {
        message: '检测到重复的操作循环',
        hint: '已回到相同画面和操作顺序。请停止来回切换，检查是否进入了错误的区域。',
      })
    }
    return null
  }

  // null leaves normal success and fatal errors to the engine. Never turn
  // thrown exceptions, unknown responses or uncertain writes into replans.
  observe(input) {
    const { mode, result, risk } = input
    if (!['drive', 'background'].includes(mode) || result?.skipped) return null
    if (result?.uncertain) {
      return stop('UNCERTAIN', '无法核实控件结果，操作可能已经生效。已停止，请检查界面，避免重复操作。')
    }
    const current = sample(input)
    const allowed = risk?.requiresConfirmation === false && [0, 1, 2].includes(risk.level)
    if (result?.ok !== true) {
      const strategy = alternatives.get(result?.error)
      if (mode !== 'background' || !allowed || result?.ok !== false || !strategy || strategy.action !== current.action) return null
      if (result.error === 'UIA_ACTION_UNSUPPORTED' && input.identity) this.#unsupported.add(input.identity)
      return this.#alternative(current, result.error, strategy)
    }
    if (current.action === 'click' && result.method === 'text-target') {
      // A UIA edit selection is progress even if every pixel is unchanged.
      this.#field = current
      this.#needsField = false
      this.#history = []
      return null
    }
    current.safe = allowed && passive.has(current.action)
    if (risk?.level === 3 || risk?.requiresConfirmation === true) {
      this.#confirmed.add(current.scene + "/" + current.target)
    }
    if (!passive.has(current.action)) this.#field = null
    if (current.turn != null && this.#history.at(-1)?.turn === current.turn) this.#history.pop()
    this.#history.push(current)
    if (this.#history.length > 7) this.#history.shift()
    return null
  }
}
