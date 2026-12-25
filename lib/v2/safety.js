/**
 * Desktop Pilot v2 — risk classification (M5).
 *
 * L0 read-only (move/wait/finish) runs directly. L1 reversible state changes
 * are logged. L2 side-effecting actions run by default and can be configured
 * to require confirmation. L3 irreversible or externally visible actions
 * always require an explicit confirmation and are denied when no confirmation
 * can be obtained.
 */
import { BUILTIN_SENSITIVE_APPS } from './settings.js'

export const RISK_LABELS = Object.freeze({
  0: '只读',
  1: '可逆',
  2: '有副作用',
  3: '不可逆/对外',
})

const L3_INPUT = [
  /支付|付款|转账|购买|下单|结算|充值|提现|pay\s*now|checkout|transfer|purchase|place\s+order/i,
  /删除|清空|格式化|销毁|卸载|移除|delete|remove\s+(?:file|account)|wipe|erase|format|uninstall/i,
  /发送|发布|提交订单|提交申请|群发|发送邮件|send\s+(?:email|message)|publish|post\s+now/i,
  /安装|以管理员身份|提权|允许访问|授权|install\s+|run\s+as\s+administrator|elevate|grant\s+access/i,
  /修改密码|重置密码|更改密码|注销账户|关闭账户|删除账户|change\s+password|reset\s+password|close\s+account|delete\s+account/i,
]

const SENSITIVE_WINDOW_HINTS = [
  /密码|口令|验证码|安全中心|凭据|支付|付款|转账|网银|银行|钱包|结账|登录|password|credential|security|payment|checkout|bank|wallet|sign\s*in|log\s*in/i,
]

export function isSensitiveApp(text, userApps = []) {
  const haystack = String(text || '').toLowerCase()
  if (!haystack) return false
  for (const hint of SENSITIVE_WINDOW_HINTS) {
    if (hint.test(haystack)) return true
  }
  for (const item of [...BUILTIN_SENSITIVE_APPS, ...(Array.isArray(userApps) ? userApps : [])]) {
    const needle = typeof item === 'string' ? item.toLowerCase().trim() : ''
    if (needle && haystack.includes(needle)) return true
  }
  return false
}

function uiText(uiInfo) {
  if (!uiInfo || typeof uiInfo !== 'object') return ''
  const element = uiInfo.element || uiInfo
  return [element?.name, element?.role, element?.automationId, uiInfo.window?.title, uiInfo.window?.process, uiInfo.window?.className]
    .filter(value => typeof value === 'string' && value.trim())
    .join(' ')
}

function l3Reason(action, ui) {
  const haystack = [action?.text, action?.keys, ui].filter(Boolean).join(' ')
  for (const pattern of L3_INPUT) {
    if (pattern.test(haystack)) return `命中高风险操作（${pattern.source.slice(0, 36)}）`
  }
  return ''
}

export function riskForAction(action, { settings = {}, uiInfo = null } = {}) {
  const name = action?.action
  const ui = uiText(uiInfo)
  if (name === 'move' || name === 'wait' || name === 'finish') {
    return { level: 0, label: RISK_LABELS[0], reason: '只读动作', requiresConfirmation: false }
  }
  if (name === 'ask_user') {
    return { level: 1, label: RISK_LABELS[1], reason: '等待用户回答', requiresConfirmation: false }
  }
  if (name === 'scroll') {
    return { level: 1, label: RISK_LABELS[1], reason: '滚动视图，不修改内容', requiresConfirmation: false }
  }

  if (ui && isSensitiveApp(ui, settings?.sensitiveApps) && (name === 'click' || name === 'double_click' || name === 'right_click' || name === 'type' || name === 'key')) {
    return { level: 3, label: RISK_LABELS[3], reason: `目标位于密码/支付/敏感窗口（${ui.slice(0, 80)}）`, requiresConfirmation: true }
  }

  if (name === 'click' || name === 'double_click' || name === 'right_click' || name === 'drag' || name === 'type' || name === 'key') {
    const reason = l3Reason(action, ui)
    if (reason) return { level: 3, label: RISK_LABELS[3], reason, requiresConfirmation: true }
    const isHighRiskChord = name === 'key' && /ctrl\s*\+\s*alt\s*\+\s*del|win\s*\+\s*l|win\s*\+\s*x|alt\s*\+\s*f4/i.test(String(action?.keys || ''))
    const requires = Boolean(settings?.confirmSideEffects) || isHighRiskChord
    return {
      level: isHighRiskChord ? 3 : 2,
      label: RISK_LABELS[isHighRiskChord ? 3 : 2],
      reason: isHighRiskChord ? '系统级快捷键可能关闭或锁定界面' : '会改变界面/应用状态',
      requiresConfirmation: requires,
    }
  }

  return { level: 2, label: RISK_LABELS[2], reason: '未分类动作按有副作用处理', requiresConfirmation: Boolean(settings?.confirmSideEffects) }
}

// A HUD click may change the foreground window. Bind approvals to the UIA
// identity of the actual target, not to the cursor or to its label alone.
export function sameConfirmationTarget(before, after) {
  const a = before?.element
  const b = after?.element
  if (!before?.ok || !after?.ok || !a?.runtimeId || !a.processId || !b) return false
  if (!['runtimeId', 'processId', 'role', 'automationId', 'name', 'password'].every(key => a[key] === b[key])) return false
  if (before.window?.hwnd !== after.window?.hwnd) return false
  return ['x', 'y', 'width', 'height'].every(key => a.bounds?.[key] === b.bounds?.[key])
}

export function confirmationQuestion(action, risk) {
  const label = action?.action === 'click' || action?.action === 'double_click' || action?.action === 'right_click'
    ? `点击 (${action.x}, ${action.y})`
    : action?.action === 'type'
      ? `输入 ${String(action.text || '').length} 个字符`
      : action?.action === 'key'
        ? `按键 ${action.keys}`
        : action?.action === 'drag'
          ? `拖动到 (${action.x2}, ${action.y2})`
          : action?.action || '执行动作'
  return `危险操作需要你确认：${label}。${risk?.reason || ''}`
}
