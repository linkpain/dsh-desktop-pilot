import { normalizeCommand, requestedApps } from '../protocol.js'
import { localAppIntent, namedWindow } from './planning.js'
import { suggestIntent } from './intent.js'

const lineBreak = /\r\n|[\r\n\u2028\u2029]/

// Only the counters are enumerable. Future instructions stay local, never
// in the model prompt, HUD events, persisted settings, or usage summaries.
function stagesAt(current, remaining, carry) {
  const stages = { current, total: current + remaining.length }
  Object.defineProperty(stages, 'remaining', { value: Object.freeze(remaining) })
  if (carry) Object.defineProperty(stages,'carry',{value:Object.freeze(carry)})
  return Object.freeze(stages)
}

export function stageProgress(stages) {
  return stages ? { current: stages.current, total: stages.total } : null
}

// A small, ordered rectangle only. Paths, formulas, sheet qualifiers,
// external workbook links and disjoint unions are never interpolated.
function orderedRange(value) {
  const pair = /^([A-Z]{1,3})([1-9]\d{0,6}):([A-Z]{1,3})([1-9]\d{0,6})$/.exec(value)
  if (!pair) return false
  const column = text=>[...text].reduce((n,ch)=>26*n+ch.charCodeAt(0)-64,0)
  const left=column(pair[1]), right=column(pair[3])
  const top=Number(pair[2]), bottom=Number(pair[4])
  return right<=16384 && bottom<=1048576 && left<=right && top<=bottom &&
    (right-left+1)*(bottom-top+1)<=10000
}

// Compile explicit references only in a single, user-authored sequence.
// The normal checkpoint validator still decides whether a value can cross.
function bindDependencies(goals) {
  const result = [...goals]
  for (const [i, goal] of goals.entries()) {
    const refs = [...goal.matchAll(/(?:上一步的?|刚才的?|这个|该)(编号|日期|文件名|版本号|单元格地址|单元格区域|百分比|行号)/g)]
    if (!refs.length) continue
    const kind = refs[0][1]
    // An explicit switch can separate reading a ticket from looking it
    // up. Never infer a handoff across any other intervening instruction.
    const bridge = i >= 2 && kind === '编号' && !goal.includes('上一步') &&
      localAppIntent(goals[i-1]) && !namedWindow(goals[i-1]) && /^(?:查找|搜索|核对|选中)/.test(goal)
    const index = i - (bridge ? 2 : 1)
    const source = goals[index]
    // A five-stage plan may carry the original ticket to one more
    // application only after an explicit, read-only equality check.
    if (bridge && i === 4 && /^核对(?:这个|该)编号$/.test(source) &&
        /^核对\{\{前两步编号\}\}$/.test(result[index]) && /^(?:核对|查找|搜索)(?:这个|该)编号[。]?$/.test(goal)) {
      result[index] += '（核对当前窗口，匹配时只回答编号，否则说明不匹配）'
      result[i] = goal.replace(/(?:这个|该)编号/,'{{前两步编号}}')
      continue
    }
    if (!source || !source.includes(kind) || !/读取|查看|提取|获取/.test(source) ||
        refs.some(ref => ref[1] !== kind) || /[{}]/.test(goal + source) ||
        /密码|密钥|验证码|口令|密码箱|token|otp|secret|password/i.test(source + goal)) {
      throw Error('请明确上一阶段要读取的一种结果，或手动分行核对')
    }
    const format = { 编号:'大写字母-数字', 日期:'YYYY-MM-DD', 文件名:'不带路径的文件名', 版本号:'主版本.次版本.修订号', 单元格地址:'A1', 单元格区域:'A1:B2', 百分比:'0% 至 100%，至多两位小数', 行号:'1 至 1048576 的十进制整数' }[kind]
    result[index] += '（只回答' + kind + '，格式为' + format + '）'
    result[i] = goal.replace(/(?:上一步的?|刚才的?|这个|该)(编号|日期|文件名|版本号|单元格地址|单元格区域|百分比|行号)/g, bridge ? '{{前两步编号}}' : '{{上一步$1}}')
  }
  return result.map(goal => normalizeCommand(goal))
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
  const separator = automatic ? /(?:[，,；;]\s*(?:然后|接着|最后|再(?=打开|切换|查找|核对|查看|在|用|读取|搜索|选中))|,\s+then\b)\s*/i : lineBreak
  if (automatic && /["'“”‘’「」『』]|如果|除非|否则|不要|不得|禁止|不能|无需|先别|切勿|并非|别再|不再|文本为|输入|写入|\b(?:if|unless|else|type|write|never|not)\b/i.test(command)) {
    throw Error('包含条件、引号或输入内容的任务请手动分行，逐段核对')
  }
  const parts = command.split(separator).map(line => line.trim())
  if (automatic && parts.some(goal => !goal)) throw Error('阶段目标不能为空')
  const goals = parts.filter(Boolean)
  // Additional stages require line breaks. Keep the stricter limit for
  // automatically parsed speech and preserve the original task budget.
  if (goals.length < 2 || goals.length > (automatic ? 5 : 8)) {
    throw Error('长任务请填写 2～8 行完整目标。单句自动拆分最多 5 个阶段。')
  }
  if (/\{\{上一步(?:日期|文件名|版本号|单元格地址|单元格区域|百分比|行号)\}\}/.test(goals[0])) throw Error('第一阶段没有可引用的内容')
  if (goals[0].includes('{{上一步编号}}')) throw Error('第一阶段没有可引用的编号')
  if (goals.some(goal => suggestIntent(goal) === 'cancel')) throw Error('停止或取消指令不能作为长任务阶段')
  const plan = automatic ? bindDependencies(goals) : goals
  return { command: plan[0], stages: stagesAt(1, plan.slice(1)) }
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
  let carry
  const relay = remaining[0]?.includes('{{前两步编号}}')
  const comparison = run.stages.carry?.comparison
  if (comparison && (!relay || run.command !== comparison.command || run.revised || run.handoff ||
      run.failedWriteDigest || run.lastWrite || run.lastView?.window !== comparison.window ||
      run.lastView?.app !== comparison.app || run.terminal.summary?.trim() !== comparison.value)) {
    throw Error('中间窗口或编号未能核对一致，已停止传递。')
  }
  if (relay && (!localAppIntent(template) || namedWindow(template) || !/^(?:查找|搜索|核对|选中)/.test(remaining[0]) ||
      (!comparison && (!/读取|查看|提取|获取/.test(run.command) || !run.command.includes('编号'))))) {
    throw Error('跨应用编号需要先读号，再单独切换指定应用。')
  }
  if (template.includes('{{前两步编号}}')) {
    const saved = run.stages.carry
    if (!saved || run.command !== saved.bridge || run.lastWrite?.workflow !== saved.app || !run.lastWrite.activatedHwnd ||
        run.lastView?.window !== run.lastWrite.activatedHwnd || run.lastView?.app !== saved.app ||
        run.lastWrite.virtual || run.revised || run.handoff || run.failedWriteDigest) {
      throw Error('未能核对指定应用，已停止传递编号。')
    }
    command = normalizeCommand(template.replaceAll('{{前两步编号}}',saved.value))
    if (remaining[1]?.includes('{{前两步编号}}')) {
      if (template !== '核对{{前两步编号}}（核对当前窗口，匹配时只回答编号，否则说明不匹配）') throw Error('需要先核对编号')
      carry = {comparison:Object.freeze({command,value:saved.value,app:saved.app,window:run.lastView.window})}
    }
    if (requestedApps(command).some(app=>!requestedApps(template).includes(app))) throw Error('编号不能改变应用授权范围')
  }
  const slots = new Set(template.match(/\{\{上一步(?:编号|日期|文件名|版本号|单元格地址|单元格区域|百分比|行号)\}\}/g))
  if (slots.size > 1) throw Error('一个阶段只能引用一种结果')
  if (slots.has('{{上一步百分比}}') || slots.has('{{上一步行号}}')) {
    const slot=[...slots][0]
    const value=String(run.terminal.summary ?? '').trim()
    const percent=slot==='{{上一步百分比}}'
    const bounded=percent
      ? /^(?:(?:0|[1-9][0-9]?)(?:\.\d{1,2})?|100(?:\.0{1,2})?)%$/.test(value)
      : /^[1-9]\d{0,6}$/.test(value) && Number(value)<=1048576
    if (!bounded || !run.command.includes(percent?'百分比':'行号') ||
        !/读取|查看|提取|获取/.test(run.command) || run.revised || run.handoff ||
        /口令|验证码|密码|密钥|secret|token|password|\botp\b/i.test(run.command+' '+template)) {
      throw Error('未能核对上一阶段返回的百分比或行号，请手动确认')
    }
    command=normalizeCommand(template.replaceAll(slot,value))
    if (requestedApps(command).some(app=>!requestedApps(template).includes(app))) throw Error('不能改变应用授权范围')
  } else if (slots.has('{{上一步单元格区域}}')) {
    const value=String(run.terminal.summary ?? '').trim()
    if (!orderedRange(value) || !run.command.includes('单元格区域') ||
        !/读取|查看|提取|获取/.test(run.command) || run.revised || run.handoff ||
        /口令|验证码|密码|密钥|secret|token|password|\botp\b/i.test(run.command+' '+template)) {
      throw Error('无法核对单元格区域，请使用类似 A1:B2 的连续区域')
    }
    command=normalizeCommand(template.replaceAll('{{上一步单元格区域}}',value))
    if (requestedApps(command).some(app=>!requestedApps(template).includes(app))) throw Error('区域不能改变应用授权范围')
  }
  else if (slots.has('{{上一步版本号}}') || slots.has('{{上一步单元格地址}}')) {
    const slot = [...slots][0]
    const value = String(run.terminal.summary ?? '').trim()
    const version = slot === '{{上一步版本号}}'
    const valid = version
      ? /^(?:v)?(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(value)
      : /^(?:[A-Z]{1,2}|[A-W][A-Z]{2}|X[A-E][A-Z]|XF[A-D])[1-9]\d{0,6}$/.test(value) &&
        Number(value.match(/\d+$/)[0]) <= 1048576
    if (!valid || !run.command.includes(version ? '版本号' : '单元格地址') ||
        /口令|验证码|密码|密钥|secret|token|password|\botp\b/i.test(run.command + ' ' + template)) {
      throw Error('无法核对版本号或单元格地址，请手动核对')
    }
    command = normalizeCommand(template.replaceAll(slot,value))
    if (requestedApps(command).some(app=>!requestedApps(template).includes(app))) {
      throw Error('交接不能改变应用授权范围')
    }
  } else if (slots.size && !slots.has('{{上一步编号}}')) {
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
  if (relay && (slots.size || /[{}]/.test(remaining[0].replaceAll('{{前两步编号}}','')))) throw Error('不能混用跨阶段结果')
  if (relay || template.includes('{{上一步编号}}')) {
    // Transfer just a ticket identifier. Substitution cannot supply a new
    // application name, path, shell command or extra stage.
    const value = String(run.terminal.summary ?? '').trim()
    if (!/^[A-Z]{2,6}-[0-9]{2,10}$/.test(value) ||
        /^(?:OTP|PIN|PASS|CODE|SECRET|TOKEN|KEY|AUTH|SK|WORD|EXCEL|PPT|CHROME|EDGE|PAINT|CALC|VSCODE)-/.test(value) ||
        /密码|口令|验证码|密钥|password|secret|\botp\b|\bpin\b/i.test(run.command + ' ' + template + (relay ? ' ' + remaining[0] : ''))) {
      throw Error('跨阶段编号无法安全传递。请核对上一阶段结果，改用手动输入。')
    }
    if (relay) carry = {value,bridge:template,app:localAppIntent(template).app}
    else command = normalizeCommand(template.replaceAll('{{上一步编号}}', value))
    if (requestedApps(command).some(app => !requestedApps(template).includes(app))) throw Error('编号不能改变应用授权范围')
  }
  return {
    id, selection, mode, monitor, displayKey, step, turn, command,
    stages: stagesAt(run.stages.current + 1, remaining, carry),
    stageStart: true, retarget: true, context: [], history: [],
  }
}
