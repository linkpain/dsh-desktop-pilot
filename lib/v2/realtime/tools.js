/**
 * Realtime tool surface. The realtime model sees the screen and hears the
 * user; it can execute one desktop action (act), ask the Planner to take a
 * long task (task), or show a short message to the user (say).
 *
 * The shared action vocabulary is the same JSON action shape used by the
 * Planner, so validation and native execution stay in one place.
 */
import { actionLabel, normalizeAction } from '../../protocol.js'
import { executeDesktopAction } from '../actions.js'

const ACTION_NAMES = [
  'move', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'type', 'key', 'wait',
]

export const REALTIME_TOOLS = [
  {
    name: 'act',
    description: '在 Windows 桌面上执行一个原子动作。每次只做一个动作，等待工具结果和最新屏幕再决定下一步。坐标为截图像素坐标，原点在左上角。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ACTION_NAMES, description: '要执行的动作' },
        x: { type: 'integer' },
        y: { type: 'integer' },
        x1: { type: 'integer' },
        y1: { type: 'integer' },
        x2: { type: 'integer' },
        y2: { type: 'integer' },
        duration: { type: 'integer' },
        deltaY: { type: 'integer' },
        text: { type: 'string' },
        keys: { type: 'string' },
        ms: { type: 'integer' },
        say: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'say',
    description: '向用户显示一句简短的中文提示；不会操作电脑。',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
  {
    name: 'task',
    description: '把一个需要多步规划的较长任务交给后台 Planner（DSH 默认视觉模型）。Planner 会在后台执行，你继续听用户的后续语音。',
    parameters: {
      type: 'object',
      properties: { goal: { type: 'string', description: '要交给 Planner 完成的用户目标' } },
      required: ['goal'],
    },
  },
]

/** Native Live treats the realtime model as the only brain: no hand-off to Planner. */
export const NATIVE_REALTIME_TOOLS = REALTIME_TOOLS.filter(tool => tool.name !== 'task')

export function toolLabel(action) {
  return actionLabel(action)
}

export { executeDesktopAction, normalizeAction }
