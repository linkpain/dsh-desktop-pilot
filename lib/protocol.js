/**
 * Pure protocol helpers shared by the Host controller and tests.
 * No DSH runtime imports: this file can also be checked with plain Node.
 */

// IDs are a fixed vocabulary. Never accept a model-supplied path or command.
export const desktopApps = Object.freeze({
  notepad: ['记事本', /记事本|\bnotepad\b/i],
  explorer: ['文件资源管理器', /(?:文件|资源)管理器|\bexplorer\b/i],
  chrome: ['Chrome', /谷歌浏览器|\bchrome\b/i],
  edge: ['Edge', /微软浏览器|\bedge\b/i],
  calculator: ['计算器', /计算器|\b(?:calculator|calc)\b/i],
  sheet: ['Excel', /(?:微软表格|(?<![a-z])excel(?![a-z]))/i],
  document: ['Word', /(?:微软文档|(?<![a-z])word(?![a-z]))/i],
  slides: ['PowerPoint', /(?<![a-z])(?:powerpoint|ppt)(?![a-z])/i],
  vscode: ['VS Code', /(?<![a-z])(?:vs *code|visual studio code)(?![a-z])/i],
  paint: ['画图', /画图|\b(?:mspaint|paint)\b/i],
})

export function requestedApps(command) {
  return Object.keys(desktopApps).filter(id => desktopApps[id][1].test(command))
}

export const MAX_STEPS = 10
export const MAX_COMMAND_CHARS = 2000
export const MAX_TYPE_CHARS = 2000
export const MAX_SCREENSHOTS_PER_RUN = MAX_STEPS

export const SYSTEM_PROMPT = `你是 DSH Desktop Pilot：通过鼠标和键盘操作一台 Windows 电脑的桌面代理。
每一轮你会收到目标、当前屏幕截图、屏幕尺寸、鼠标位置和最近已执行的动作。你只决定「下一步做哪一个动作」，系统执行后会自动再截一张新图给你。

只输出一个 JSON 对象。不要输出 Markdown、代码块、解释或多余文字。对象的 action 必须是以下之一：
{"action":"move","x":100,"y":200}
{"action":"click","x":100,"y":200}
{"action":"double_click","x":100,"y":200}
{"action":"right_click","x":100,"y":200}
{"action":"drag","x1":100,"y1":200,"x2":500,"y2":200}
{"action":"scroll","x":600,"y":400,"deltaY":-3}
{"action":"type","text":"要输入的文字"}
{"action":"key","keys":"enter"}
{"action":"key","keys":"ctrl+l"}
{"action":"wait","ms":800}
{"action":"ask_user","question":"需要用户决定的问题"}
{"action":"finish","summary":"用一句话说明已经完成什么"}
可以附带 "say":"一句简短的中文说明"（不超过 40 字），它只用于界面提示，不会发送给其他应用。

规则：
- x/y 是截图像素坐标，顶级主屏幕，左上角为 (0,0)。只使用截图上真实可见的元素，不要猜测看不到的坐标。
- 每次只做一个原子动作。点击后先等下一次截图确认结果。输入文字前，先点中输入框。快捷键用 key（支持 ctrl、alt、shift、win 与 a-z、0-9、tab、enter、esc、space、backspace、delete、方向键、home、end、pageup、pagedown、f1 到 f12 的组合）。
- 滚动 deltaY：正数向上，负数向下；只用一个很小的单位量（通常是 -5 到 5）。
- 用键盘快捷键打开应用比在桌面上找图标更快。必要时可以用 win+r 打开「运行」。
- 截图里包含 DSH 自己的界面。绝不要点击、拖动或输入到 DSH Desktop Pilot 的 HUD（左侧栏底部的 Desktop Pilot 胶囊/面板），也不要操作本插件的按钮。
- 隐私与安全：看到密码、验证码、银行卡或密码管理器界面时不要输入敏感信息，改为 ask_user。付款、删除数据、发送消息或邮件、安装软件、修改账号、授权权限等不可逆或对外动作，执行前必须用 ask_user 让用户确认。用户明确要求发送一条简短消息时可直接完成，但内容必须准确。
- 如果任务已经完成，返回 finish。不要声称做了你还没有做的事情。`

const SPECIAL_KEYS = new Set([
  'enter', 'tab', 'esc', 'escape', 'space', 'backspace', 'delete',
  'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
])
const MODIFIERS = new Set(['ctrl', 'alt', 'shift', 'win'])

function fail(message) {
  throw new Error(message)
}

function cleanSay(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, 120)
}

function text(value, name, max) {
  if (typeof value !== 'string') fail(`${name} 必须是字符串`)
  const trimmed = value.trim()
  if (!trimmed) fail(`${name} 不能为空`)
  if (trimmed.length > max) fail(`${name} 超过 ${max} 个字符`)
  return trimmed
}

/** Normalize a model-supplied key chord. */
export function normalizeKeyChord(value) {
  if (typeof value !== 'string') fail('keys 必须是字符串')
  const parts = value.trim().toLowerCase().split('+').map(part => part.trim())
  if (parts.length === 0 || parts.length > 4 || parts.some(part => part === '')) {
    fail('keys 格式应为 ctrl+l 这样的组合键')
  }
  const mods = []
  let key = null
  for (const part of parts) {
    if (MODIFIERS.has(part)) {
      const canonical = part
      if (!mods.includes(canonical)) mods.push(canonical)
      continue
    }
    if (key !== null) fail('一个 keys 里只能有一个主键')
    if (/^[a-z0-9]$/.test(part) || SPECIAL_KEYS.has(part)) key = part
    else fail(`不支持的按键：${part}`)
  }
  if (key === null) fail('keys 里缺少主键')
  if (key === 'escape') key = 'esc'
  return [...mods, key].join('+')
}

/** Validate the user's typed or transcribed goal. */
export function normalizeCommand(value) {
  if (typeof value !== 'string') fail('指令必须是文字')
  const trimmed = value.replace(/\u0000/g, '').trim()
  if (!trimmed) fail('请先说或输入一条指令')
  if (trimmed.length > MAX_COMMAND_CHARS) fail(`指令不能超过 ${MAX_COMMAND_CHARS} 个字符`)
  return trimmed
}

function num(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${name} 必须是数字`)
  return Math.round(value)
}

function coord(value, name, limit) {
  const n = num(value, name)
  if (n < 0 || n >= limit) fail(`坐标 ${name}=${n} 超出截图范围 0..${limit - 1}`)
  return n
}

/**
 * Turn one model response into a validated action object.
 * Throws an Error with a short Chinese explanation on malformed input.
 */
export function normalizeAction(input, frame) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('模型返回的动作不是 JSON 对象')
  const action = input.action
  if (typeof action !== 'string') fail('JSON 里缺少 action')
  const say = cleanSay(input.say)
  const width = Math.max(1, Math.floor(Number(frame?.width) || 1))
  const height = Math.max(1, Math.floor(Number(frame?.height) || 1))
  switch (action) {
    case 'open_app':
    case 'switch_app': {
      if (typeof input.app !== 'string' || !Object.hasOwn(desktopApps, input.app) ||
          Object.keys(input).some(k => !['action', 'app', 'reference', 'say', 'plan', 'planStep'].includes(k))) {
        fail('只能提供已支持的应用 ID，不允许路径或参数')
      }
      if (input.reference !== undefined && (typeof input.reference !== 'string' ||
          !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,47}$/u.test(input.reference))) fail('跨窗口引用只能是短编号或文件名')
      return { action, app: input.app, ...(input.reference ? { reference: input.reference } : {}), ...(say ? { say } : {}) }
    }
    case 'move':
    case 'click':
    case 'double_click':
    case 'right_click': {
      const x = coord(input.x, 'x', width)
      const y = coord(input.y, 'y', height)
      return { action, x, y, ...(say ? { say } : {}) }
    }
    case 'drag': {
      const x1 = coord(input.x1, 'x1', width)
      const y1 = coord(input.y1, 'y1', height)
      const x2 = coord(input.x2, 'x2', width)
      const y2 = coord(input.y2, 'y2', height)
      let duration = input.duration === undefined ? 350 : num(input.duration, 'duration')
      duration = Math.max(50, Math.min(2000, duration))
      return { action, x1, y1, x2, y2, duration, ...(say ? { say } : {}) }
    }
    case 'scroll': {
      let deltaY = num(input.deltaY, 'deltaY')
      if (deltaY === 0) fail('deltaY 不能为 0')
      deltaY = Math.max(-20, Math.min(20, deltaY))
      const result = { action, deltaY }
      if (input.x !== undefined || input.y !== undefined) {
        if (input.x === undefined || input.y === undefined) fail('scroll 的 x 和 y 要么都给，要么都不给')
        result.x = coord(input.x, 'x', width)
        result.y = coord(input.y, 'y', height)
      }
      if (say) result.say = say
      return result
    }
    case 'type': {
      if (typeof input.text !== 'string') fail('type 缺少 text')
      if (input.text.length === 0) fail('输入文字不能为空')
      if (input.text.length > MAX_TYPE_CHARS) fail(`一次输入不能超过 ${MAX_TYPE_CHARS} 个字符`)
      if (input.text.includes('\u0000')) fail('输入文字包含非法字符')
      return { action, text: input.text, ...(say ? { say } : {}) }
    }
    case 'key':
      return { action, keys: normalizeKeyChord(input.keys), ...(say ? { say } : {}) }
    case 'wait': {
      let ms = num(input.ms ?? 500, 'ms')
      ms = Math.max(100, Math.min(5000, ms))
      return { action, ms, ...(say ? { say } : {}) }
    }
    case 'finish':
      return {
        action,
        summary: (typeof input.summary === 'string' && input.summary.trim() ? input.summary.trim() : '任务已完成').slice(0, 600),
        ...(say ? { say } : {}),
      }
    case 'ask_user':
      return { action, question: text(input.question, 'question', 600), ...(say ? { say } : {}) }
    default:
      fail(`不支持的动作：${String(action).slice(0, 40)}`)
  }
}

/** Find balanced JSON objects in model prose without trusting code fences. */
export function extractJsonObjects(raw) {
  if (typeof raw !== 'string') return []
  const found = []
  for (let start = 0; start < raw.length; start++) {
    if (raw[start] !== '{') continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let i = start; i < raw.length; i++) {
      const ch = raw[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') inString = true
      else if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          const slice = raw.slice(start, i + 1)
          try {
            const parsed = JSON.parse(slice)
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              found.push(parsed)
              // A parsed object owns everything inside it; do not rediscover its nested objects.
              start = i
            }
          } catch { /* try the next balanced object */ }
          break
        }
      }
    }
  }
  return found
}

/** Parse a complete model response into one action. */
export function parseModelAction(raw, frame) {
  for (const candidate of extractJsonObjects(raw)) {
    if (typeof candidate.action === 'string') return normalizeAction(candidate, frame)
  }
  fail('模型没有返回带 action 的 JSON 动作')
}

/** Hide typed content from state, logs and prompts; keep only its size. */
export function actionLabel(action) {
  switch (action.action) {
    case 'move': return `移动鼠标到 (${action.x}, ${action.y})`
    case 'click': return `点击 (${action.x}, ${action.y})`
    case 'double_click': return `双击 (${action.x}, ${action.y})`
    case 'right_click': return `右键点击 (${action.x}, ${action.y})`
    case 'drag': return `从 (${action.x1}, ${action.y1}) 拖动到 (${action.x2}, ${action.y2})`
    case 'scroll': return `滚动 ${action.deltaY > 0 ? '向上' : '向下'} ${Math.abs(action.deltaY)} 格`
    case 'type': return `输入 ${action.text.length} 个字符`
    case 'key': return `按键 ${action.keys}`
    case 'open_app': return '打开或切换到' + desktopApps[action.app][0]
    case 'switch_app': return '切换到' + desktopApps[action.app][0]
    case 'wait': return `等待 ${action.ms} 毫秒`
    case 'finish': return `完成：${action.summary}`
    case 'ask_user': return `等待用户确认：${action.question}`
    default: return String(action.action)
  }
}

/** Prompt for one perception/action iteration. Only the current frame is attached. */
export function buildUserPrompt({ command, step, maxSteps, frame, history }) {
  const lines = [
    `用户目标：${command}`,
    `当前轮次：第 ${step} 步，共最多 ${maxSteps} 步。剩余可用步数（包含本步）：${maxSteps - step + 1}。`,
    `屏幕尺寸：${frame.width} × ${frame.height} 像素（主屏幕，原点在左上角）。`,
    `当前鼠标位置：(${frame.cursor?.x ?? 0}, ${frame.cursor?.y ?? 0})。`,
  ]
  if (history.length > 0) {
    lines.push('最近已经执行的动作：')
    for (const item of history.slice(-6)) lines.push(`- ${item.label}${item.ok ? '' : '（失败）'}`)
  } else {
    lines.push('还没有执行过动作。')
  }
  lines.push('请只输出下一步动作的 JSON 对象。')
  return lines.join('\n')
}
