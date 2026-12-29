import { normalizeCommand, requestedApps } from '../protocol.js'
import { suggestIntent } from './intent.js'

const lineBreak = /\r\n|[\r\n\u2028\u2029]/

// Only the counters are enumerable. Future instructions stay local, never
// in the model prompt, HUD events, persisted settings, or usage summaries.
function stagesAt(current, remaining) {
  const stages = { current, total: current + remaining.length }
  Object.defineProperty(stages, 'remaining', { value: Object.freeze(remaining) })
  return Object.freeze(stages)
}

export function stageProgress(stages) {
  return stages ? { current: stages.current, total: stages.total } : null
}

export function prepareCommand(input, { staged = false, previous = null } = {}) {
  const command = normalizeCommand(input)
  if (typeof staged !== 'boolean') throw Error('请明确选择普通任务或长任务')
  if (previous?.stages) {
    if (lineBreak.test(command)) throw Error('修改当前阶段时只填一行完整目标')
    return { command, stages: previous.stages }
  }
  if (!staged) return { command, stages: null }
  if (previous) throw Error('请在新任务中选择长任务')
  // A single sentence may opt in to explicit sequencing. Keep quoted
  // text, conditional instructions and negated branches indivisible.
  const automatic = !lineBreak.test(command)
  const separator = automatic ? /(?:[，,；;]\s*(?:然后|接着|最后)|,\s+then\b)\s*/i : lineBreak
  if (automatic && /["'“”‘’「」『』]|如果|除非|否则|不要|不得|禁止|文本为|输入|写入|\b(?:if|unless|else|type|write|never|not)\b/i.test(command)) {
    throw Error('包含条件、引号或输入内容的任务请手动分行，逐段核对')
  }
  const parts = command.split(separator).map(line => line.trim())
  if (automatic && parts.some(goal => !goal)) throw Error('阶段目标不能为空')
  const goals = parts.filter(Boolean)
  if (goals.length < 2 || goals.length > 5) throw Error('长任务请填写 2～5 个阶段，每行一个完整目标')
  if (/\{\{上一步(?:日期|文件名)\}\}/.test(goals[0])) throw Error('第一阶段没有可引用的内容')
  if (goals[0].includes('{{上一步编号}}')) throw Error('第一阶段没有可引用的编号')
  if (goals.some(goal => suggestIntent(goal) === 'cancel')) throw Error('停止或取消指令不能作为长任务阶段')
  return { command: goals[0], stages: stagesAt(1, goals.slice(1)) }
}

// Build an allowlisted checkpoint. Never spread the completed run here.
// The engine still checks the bound model, monitor and layout before resume.
export function nextStageCheckpoint(run, { maxTurns, maxActions }) {
  if (!run.stages?.remaining.length || run.terminal?.action !== 'finish') return null
  if (run.stopReason || run.invalidated || run.inFlight || run.controller?.signal.aborted) {
    throw Error('当前阶段已中断，不能进入下一阶段')
  }
  const { id, selection, mode, monitor, displayKey, step, turn } = run
  if (!(turn < maxTurns && step < maxActions)) {
    throw Error('长任务已达到总轮次或动作上限，后续阶段未执行。')
  }
  const [template, ...remaining] = run.stages.remaining
  let command = template
  const slots = new Set(template.match(/\{\{上一步(?:编号|日期|文件名)\}\}/g))
  if (slots.size > 1) throw Error('一个阶段只能引用一种结果')
  if (slots.size && !slots.has('{{上一步编号}}')) {
    const value = String(run.terminal.summary ?? '').trim()
    const slot = [...slots][0]
    const date = slot === '{{上一步日期}}'
    const safe = date
      ? /^(?:19|20)\d\d-\d\d-\d\d$/.test(value) && !isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
      : /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}\.(?:csv|txt|xlsx|docx|pptx|md|pdf)$/i.test(value) &&
        !/^(?:con|nul|prn|aux|com\d|lpt\d)\./i.test(value) && !/secret|password|token|credential|key|otp/i.test(value)
    if (!safe || !(date ? /日期|date/i : /文件名|file ?name/i).test(run.command) ||
        /密码|密钥|验证码|口令|password|secret|token|\botp\b/i.test(run.command + template)) throw Error('跨应用交接结果无法验证，请手动核对')
    command = normalizeCommand(template.replaceAll(slot, value))
    if (requestedApps(command).some(app => !requestedApps(template).includes(app))) throw Error('交接不能改变应用授权范围')
  }
  if (template.includes('{{上一步编号}}')) {
    // Transfer just a ticket identifier. Substitution cannot supply a new
    // application name, path, shell command or extra stage.
    const value = String(run.terminal.summary ?? '').trim()
    if (!/^[A-Z]{2,6}-[0-9]{2,10}$/.test(value) ||
        /^(?:OTP|PIN|PASS|CODE|SECRET|TOKEN|KEY|AUTH|SK|WORD|EXCEL|PPT|CHROME|EDGE|PAINT|CALC|VSCODE)-/.test(value) ||
        /密码|口令|验证码|密钥|password|secret|\botp\b|\bpin\b/i.test(run.command + ' ' + template)) {
      throw Error('跨阶段编号无法安全传递。请核对上一阶段结果，改用手动输入。')
    }
    command = normalizeCommand(template.replaceAll('{{上一步编号}}', value))
    if (requestedApps(command).some(app => !requestedApps(template).includes(app))) throw Error('编号不能改变应用授权范围')
  }
  return {
    id, selection, mode, monitor, displayKey, step, turn, command,
    stages: stagesAt(run.stages.current + 1, remaining),
    stageStart: true, retarget: true, context: [], history: [],
  }
}
