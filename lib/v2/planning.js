import { desktopApps } from '../protocol.js'
import { createHash } from 'node:crypto'
import { isSensitiveApp, sameConfirmationTarget } from './safety.js'

const roles = new Set(['Button', 'Edit', 'CheckBox', 'RadioButton', 'ComboBox', 'TabItem', 'MenuItem', 'ListItem', 'Hyperlink', 'TreeItem'])
const pointActions = new Set(['click', 'double_click', 'right_click', 'scroll', 'move'])
const clicks = new Set(['click', 'double_click', 'right_click'])

export function sameDialog(a, b) {
  if (!a || !b) return !a && !b
  return Boolean(a.id && a.id === b.id &&
    ['x', 'y', 'width', 'height'].every(k => Number.isInteger(a[k]) && a[k] === b[k]))
}

export function insideDialog(dialog, x, y) {
  return x >= dialog.x && y >= dialog.y && x < dialog.x + dialog.width && y < dialog.y + dialog.height
}

// Only the public geometry goes in the prompt. Local UIA identities live for
// one observation and never appear in a checkpoint, event or model request.
export function controlIndex(reply, frame, turn, sensitiveApps = [], prior = null) {
  const geometry = new Map()
  const local = new Map()
  const items = []
  const seen = new Set()
  const origin = reply?.origin
  if (reply?.ok && Array.isArray(reply.controls) && Number.isInteger(origin?.x) && Number.isInteger(origin?.y)) {
    for (const candidate of reply.controls.slice(0, 32)) {
      const { element: el, window } = candidate ?? {}
      const role = typeof el?.role === 'string' ? el.role.split('.').at(-1) : ''
      if (!candidate?.ok || !window?.hwnd || !el?.runtimeId || !el.processId || el.password !== false || !roles.has(role)) continue
      if (el.enabled === false || el.offscreen === true) continue
      if (frame.foregroundHwnd !== undefined && window.hwnd !== frame.foregroundHwnd) continue
      if (isSensitiveApp([window.process, window.title, el.name].join(' '), sensitiveApps)) continue
      const { x, y, width, height } = el.bounds || {}
      if (![x, y, width, height].every(Number.isInteger) || width <= 0 || height <= 0) continue
      const area = candidate.visibleBox ?? el.bounds
      if (![area.x, area.y, area.width, area.height].every(Number.isInteger) ||
          area.width < 1 || area.height < 1 || area.x < x || area.y < y ||
          area.x + area.width > x + width || area.y + area.height > y + height) continue
      const left = area.x - origin.x
      const top = area.y - origin.y
      if (left < 0 || top < 0 || left + area.width > frame.width || top + area.height > frame.height) continue
      if (frame.dialog && (!insideDialog(frame.dialog, left, top) ||
          !insideDialog(frame.dialog, left + area.width - 1, top + area.height - 1))) continue
      const key = JSON.stringify([window.hwnd, el.processId, el.runtimeId])
      if (seen.has(key)) continue
      seen.add(key)
      const id = 't' + turn + '-' + (items.length + 1)
      const box = [left, top, area.width, area.height]
      // Keep only a local fingerprint and visible bounds for the next observation.
      const token = createHash('sha256').update(JSON.stringify([key, role, frame.dialog?.id, frame.width, frame.height])).digest('hex')
      const before = prior?.get(token)
      const moved = before && before.some((v, i) => v !== box[i])
      geometry.set(token, [...box])
      items.push({ id, role, box, ...(moved ? { moved: true } : {}) })
      local.set(id, { candidate, x: left + Math.floor(area.width / 2), y: top + Math.floor(area.height / 2) })
    }
  }
  return {
    items, geometry,
    resolve(object) {
      if (!Object.hasOwn(object, 'controlId')) {
        if (!clicks.has(object.action) || !Number.isFinite(object.x) || !Number.isFinite(object.y)) return { input: object }
        // Use the same rounding as normalizeAction. Never move a coordinate
        // click to another point, or guess between overlapping UIA elements.
        const x = Math.round(object.x)
        const y = Math.round(object.y)
        const hits = items.filter(({ box: [l, t, w, h] }) => x >= l && x < l + w && y >= t && y < t + h)
        if (hits.length > 1) return null
        return hits.length ? { input: object, expected: local.get(hits[0].id).candidate } : { input: object }
      }
      const hit = local.get(object.controlId)
      if (!hit || !pointActions.has(object.action)) return null
      return {
        input: { ...object, x: hit.x, y: hit.y },
        expected: hit.candidate,
      }
    },
  }
}

// Keep only a local digest for the last write. A caret blink, animation or
// small layout shift can change the screenshot while the target stays put.
export function writeIdentity(action, uiInfo) {
  const el = uiInfo?.element
  if (!uiInfo?.ok || !uiInfo.window?.hwnd || !el?.runtimeId || !el.processId || el.password !== false) return null
  const role = typeof el.role === 'string' ? el.role.split('.').at(-1) : ''
  let operation
  if (clicks.has(action.action) && roles.has(role)) {
    operation = action.action === 'right_click' ? 'right' : 'left'
  } else if (action.action === 'type') {
    operation = ['type', action.text]
  } else return null
  return createHash('sha256').update(JSON.stringify([
    uiInfo.window.hwnd, el.processId, el.runtimeId, el.automationId, role, operation,
  ])).digest('hex')
}

export function stillMatches(expected, actual) {
  return sameConfirmationTarget(expected, actual) &&
    expected.window.process === actual.window?.process && expected.window.title === actual.window?.title &&
    actual.element.enabled !== false && actual.element.offscreen !== true
}

// Plan annotations are advisory and are never interpreted as commands.
export function advancePlan(previous, object) {
  // Accept a more specific first plan, but never jump ahead on that turn.
  if (previous?.initial && previous.current === 1 && object.planStep === 1 && object.plan) {
    return advancePlan(null, object) ?? previous
  }
  let steps = previous?.steps
  if (!steps && Array.isArray(object.plan) && object.plan.length >= 2 && object.plan.length <= 8 &&
      object.plan.every(s => typeof s === 'string' && s.trim() && s.length <= 60)) {
    steps = object.plan.map(s => s.trim().replace(/\s+/g, ' '))
  }
  if (!steps) return null
  const current = previous?.current ?? 1
  // Only the uncompleted suffix may change. The plan is advisory
  // and cannot grant permission or change the task instruction.
  const rest = object.remainingPlan
  if (previous && object.planStep === current && Array.isArray(rest) &&
      rest.length && rest.length + current - 1 <= 8 &&
      rest.every(s => typeof s === 'string' && s.trim() && s.length <= 60)) {
    const completed = steps.slice(0, current - 1)
    return { current, steps: completed.concat(rest.map(s => s.trim().replace(/\s+/g, ' '))) }
  }
  const next = object.planStep
  if (previous && next !== current + 1) return previous
  return { steps, current: previous && next <= steps.length ? next : current }
}

// Report a bounded union of new, moved and vanished controls. No names, text or native IDs.
export function changedArea(before, after) {
  if (!before?.size || !after?.size) return null
  const boxes = []
  for (const [key, box] of before) {
    const next = after.get(key)
    if (!next || box.some((n, i) => n !== next[i])) boxes.push(box)
  }
  for (const [key, box] of after) {
    const prior = before.get(key)
    if (!prior || box.some((n, i) => n !== prior[i])) boxes.push(box)
  }
  if (!boxes.length) return null
  const x = Math.min(...boxes.map(b => b[0]))
  const y = Math.min(...boxes.map(b => b[1]))
  return [x, y, Math.max(...boxes.map(b => b[0] + b[2])) - x, Math.max(...boxes.map(b => b[1] + b[3])) - y]
}

// A narrow, read-only grammar. Never infer button names from screen text.
const controlNames = new Map([
  ['Button','按钮'],['Edit','输入框'],['CheckBox','复选框'],['Hyperlink','链接'],
  ['TabItem','标签页'],['ComboBox','下拉框'],['MenuItem','菜单项'],['RadioButton','单选框'],
])

export function localControlQuery(command, controls, mode) {
  if (controls.length && /^(?:请)?(?:统计|列出)(?:当前)?(?:可见)?控件(?:数量)?[。？?]?$/.test(command)) {
    const counts = []
    for (const [id,name] of controlNames) {
      const n = controls.filter(item => item.role === id).length
      if (n) counts.push(n + ' 个' + name)
    }
    if (counts.length) return { action:'finish', summary:'本轮识别到的常用控件包括' + counts.join('、') + '。' }
  }
  // Only a guide may use spatial shorthand. Ties do not authorize guessing.
  const locate = /^(?:请)?(?:标出|指出)(最左|最右|最上|最下)(?:侧|边|方)?的?(按钮|输入框|复选框|链接|标签页|下拉框|菜单项|单选框)[。？?]?$/.exec(command)
  if (mode === 'guide' && locate) {
    const axis = /左|右/.test(locate[1]) ? 0 : 1
    const sign = /左|上/.test(locate[1]) ? 1 : -1
    const at = c => sign * (c.box[axis] + c.box[axis+2]/2)
    const targets = controls.filter(c => controlNames.get(c.role) === locate[2] && c.box).sort((a,b) => at(a)-at(b))
    if (!targets.length || (targets[1] && at(targets[1]) === at(targets[0]))) return null
    return {action:'click', controlId:targets[0].id}
  }
  const match = /^(?:请)?(统计|标出)(?:当前)?(?:可见)?(按钮|输入框|复选框|链接|标签页|下拉框|菜单项|单选框)(?:数量)?[。？?]?$/.exec(command)
  if (!match || !controls.length) return null
  const role = [...controlNames].find(([,name]) => name === match[2])?.[0]
  const hits = controls.filter(item => item.role === role)
  if (!hits.length) return null
  if (match[1] === '统计') return { action: 'finish', summary: '本轮控件列表中识别到 ' + hits.length + ' 个' + match[2] + '。' }
  if (mode !== 'guide' || hits.length > 4 || command.includes('数量')) return null
  return { action: 'click', controlId: hits[0].id, also: hits.slice(1).map(item => item.id) }
}

// Generate progress labels from a closed vocabulary, never from arbitrary
// screen text. A scaffold is advisory and never expands application permission.
export function taskOutline(command) {
  if (typeof command !== 'string' || command.length > 2000 || /不要|禁止|不得|除非|如果|否则|不能|别|无需|\b(?:not|unless|if|never)\b/i.test(command)) return null
  const clean = command.replace(/["'“‘「『][^"'”’」』]*["'”’」』]/gu, ' ')
  const sections = [
    [/打开|启动|切换到|\b(?:open|launch|switch)\b/i, '定位指定应用'],
    [/查找|搜索|查一下|检索|\b(?:find|search)\b/i, '查找目标内容'],
    [/读取|查看|提取|获取|\b(?:read|extract)\b/i, '读取所需信息'],
    [/整理|总结|汇总|报告|\b(?:summarize|report)\b/i, '整理信息'],
    [/选中|选择|\bselect\b/i, '定位并选择目标'],
    [/填写|输入|写入|记录到|\b(?:fill|type|write)\b/i, '核对输入位置与内容'],
    [/保存|导出|\b(?:save|export)\b/i, '检查保存位置与权限'],
  ].flatMap(([pattern, label]) => Array.from(clean.matchAll(new RegExp(pattern.source, 'gi')),
    match => ({ at: match.index, label }))).sort((a, b) => a.at - b.at)
    .filter((step, i, all) => !i || all[i - 1].label !== step.label)
  // An incomplete outline would silently omit part of a long task.
  if (sections.length > 7) return null
  if (sections.length < 2) return null
  return { current: 1, steps: [...sections.map(s => s.label), '核实最终结果'], initial: true }
}

// A local intent is an exact user command. Never parse a window title, a path or a URL.
// A title is an exact local selector, never a model-provided executable or argument.
export function namedWindow(command) {
  const hit = /^(?:请)?切换到\s*(Chrome|Edge|记事本|文件管理器|资源管理器|VS Code|Word|Excel)\s*窗口「([^「」\x00-\x1f\u2028\u2029]{1,140})」[。！!]?$/i.exec(command)
  if (!hit || !hit[2].trim()) return null
  const app = Object.keys(desktopApps).find(id => desktopApps[id][1].test(hit[1]))
  return app ? {app, title:hit[2]} : null
}

export function localAppIntent(command) {
  const named = namedWindow(command)
  if (named) return { action:'switch_app', app:named.app }
  const match = /^(?:请)?(打开|启动|切换到|切到|切回)\s*(记事本|计算器|文件资源管理器|资源管理器|文件管理器|谷歌浏览器|微软浏览器|Chrome|Edge|Excel|Word|PowerPoint|PPT|VS Code|Visual Studio Code|画图|Notepad|Calculator|Explorer|MSPaint)[。！!]?$/i.exec(command)
  if (!match) return null
  const app = Object.keys(desktopApps).find(id => desktopApps[id][1].test(match[2]))
  return app ? { action: match[1].startsWith('切') ? 'switch_app' : 'open_app', app } : null
}

// Accept only a standalone, bounded scroll in the active document.
export function localScrollIntent(text) {
  const hit = /^(?:请)?(?:往|向)(上|下)滚动(?:([1-5])格)?[。！!]?$/.exec(text)
  return hit ? { action:'scroll', deltaY:(hit[1] === '上' ? 1 : -1) * Number(hit[2] || 3) } : null
}

// Only fixed metadata from the authorized frame. No window captions or process paths.
export function localScreenQuery(command, frame) {
  const text = command.replace(/^(?:请问|请)/,'').replace(/[？?。！!]$/,'')
  let summary
  if (/^(?:当前|现在)(?:前台|打开的)?是(?:哪个|什么)(?:软件|应用)$/.test(text)) {
    const label = new Map([['wps','WPS Office'],['wpsSheet','WPS 表格'],['wpsSlides','WPS 演示']]).get(frame.app)
    const name = label || (Object.hasOwn(desktopApps,frame.app) && desktopApps[frame.app][0])
    summary = name ? '当前前台应用是' + name + '。' : '当前前台应用未能在本机识别。'
  } else if (/^(?:当前)?(?:屏幕|显示器)分辨率(?:是多少)?$/.test(text)) {
    summary = '当前采集画面为 ' + frame.width + ' × ' + frame.height + ' 像素。'
  } else if (/^(?:当前|现在)?(?:有无|有没有|有)(?:弹窗|对话框)吗?$/.test(text)) {
    summary = frame.dialog ? '当前窗口检测到对话框。' : '本机未检测到对话框，网页浮层仍可能存在。'
  }
  return summary ? {action:'finish',summary} : null
}

// Exact literal names only. Do not execute a path or open the matching item.
export function fileQuery(command) {
  const match = /^(?:请)?(?:查找文件「([^「」\r\n]{1,140})」|筛选扩展名「(\.[a-z0-9]{1,12})」)[。？?]?$/i.exec(command)
  if (!match || /[\\/:*?"<>|]/.test(match[1] || '')) return null
  return {name:match[1]?.toLowerCase(), extension:match[2]?.toLowerCase()}
}

export function fileSummary(query, controls, frame, reply) {
  if (!query || frame.app !== 'explorer' || frame.dialog || !frame.foregroundHwnd ||
      reply?.hwnd !== frame.foregroundHwnd || !reply.ok) return null
  const items = controls.items.filter(item => item.role === 'ListItem')
  const matches = items.filter(({id}) => {
    const name = controls.resolve({action:'click',controlId:id})?.expected?.element?.name
    return typeof name === 'string' && (query.name ? name.toLowerCase() === query.name
      : name.toLowerCase().endsWith(query.extension))
  })
  const count = matches.length
  return {action:'finish',summary:'当前可见列表中匹配 ' + count + ' 项。' +
    (count > 1 && query.name ? '存在重名，请核对路径。' : '') +
    '只检查本轮可见名称，请留意隐藏扩展名和未滚动到的项目。'}
}

// Execute only the named, unconditional first launch. The planner receives
// the entire task and the verified foreground before deciding step two.
export function firstAppStep(command) {
  const match = /^((?:请)?(?:打开|启动|切换到)[^，,；;\r\n]{1,28})[，,；;]\s*(?:然后|接着|再)(?:读取|查看|查找|搜索|核对|统计|总结)[^，,；;\r\n。！？!?]{1,140}[。]?$/u.exec(command)
  if (!match || /别|不|无需|禁止|取消|停止|假如|假设|如果|否则|条件|除非|演示|模拟|仅|只|勿|先等|等等|暂缓|改为|算了|等我|之后再|[「」“”"'{}]|\b(?:if|not|unless|never|stop)\b/i.test(command)) return null
  const intent = localAppIntent(match[1])
  return intent && !namedWindow(match[1]) ? intent : null
}

// Exact read-only inventory. Never derive selectors from model output.
export function visibleQuery(text) {
  const m=/^(?:请)?(?:当前|现在)?(?:页面|窗口)?(?:有|有没有|是否有)(?:名为)?「([^「」\r\n]{1,100})」(?:的)?(按钮|输入框|链接|菜单项|复选框|标签页)(?:吗)?[?？。]?$/.exec(text)
  if (!m) return null
  return {name:m[1],role:{按钮:'Button',输入框:'Edit',链接:'Hyperlink',菜单项:'MenuItem',复选框:'CheckBox',标签页:'TabItem'}[m[2]]}
}

export function visibleAnswer(query, controls) {
  const count=controls.items.filter(item=>item.role===query.role &&
    controls.resolve({action:'click',controlId:item.id})?.expected?.element?.name===query.name).length
  return count ? '当前可见控件中有 '+count+' 个同名匹配项。'+(count>1?'请区分位置。':'')
    : '当前可见控件中没有找到匹配项，滚动区域或未提供辅助功能的控件可能未列出。'
}
