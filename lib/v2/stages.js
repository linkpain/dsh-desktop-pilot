import { normalizeCommand } from '../protocol.js'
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
  const goals = command.split(lineBreak).map(line => line.trim()).filter(Boolean)
  if (goals.length < 2 || goals.length > 5) throw Error('长任务请填写 2～5 个阶段，每行一个完整目标')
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
  const [command, ...remaining] = run.stages.remaining
  return {
    id, selection, mode, monitor, displayKey, step, turn, command,
    stages: stagesAt(run.stages.current + 1, remaining),
    stageStart: true, retarget: true, context: [], history: [],
  }
}
