// Opt-in Windows acceptance. Production Planner and UIA patterns, constrained
// observations and actions. Never expose the normal desktop helper here.
import { randomBytes, randomInt } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { HelperClient } from '../lib/helper-client.js'
import { createV2Engine } from '../lib/v2/engine.js'

const script = fileURLToPath(new URL('./accept-windows.ps1', import.meta.url))
const base = fileURLToPath(new URL('../.tmp/', import.meta.url))

export async function setup(row) {
  const id = randomBytes(8).toString('hex')
  const dir = join(base, 'pilot-accept-' + id)
  await mkdir(base, { recursive: true })
  await mkdir(dir)
  await mkdir(join(dir, 'Tickets'))
  const tickets = new Set()
  while (tickets.size < 3) tickets.add('DP-' + randomInt(1000, 10000))
  const target = [...tickets].sort()[row ?? randomInt(3)]
  await writeFile(join(dir, 'PilotTicket-' + id + '.txt'), 'Ticket: ' + target)
  for (const code of tickets) await writeFile(join(dir, 'Tickets', code + '.txt'), '')
  return { dir, target }
}

export function fixture(dir, app) {
  let started = false
  const client = new HelperClient({
    scriptPath: script,
    spawnImpl(exe, args, options) {
      if (started) throw Error('Fixture exited unexpectedly')
      started = true
      return spawn(exe, ['-NoProfile', '-NonInteractive', '-MTA', '-ExecutionPolicy', 'RemoteSigned',
        '-File', script, '-App', app, '-WorkDir', dir,
        ...(app==='notepad' && process.env.PILOT_TEST_READONLY==='1' ? ['-ReadOnlyNote'] : [])], options)
    },
  })
  let view
  let generation = 0
  async function request(cmd, args) {
    if (['poll', 'overlay.show', 'overlay.hide', 'privacy.configure'].includes(cmd)) return { ok: true }
    if (cmd === 'uia.controls') return view
    const result = await client.request(cmd, args)
    if (!result.ok) throw Error(result.error || 'Fixture command failed')
    return result
  }
  const helper = {
    request,
    async dispose() {
      const child = client.child
      if (child?.exitCode === null) {
        const closed = once(child, 'exit', { signal: AbortSignal.timeout(6000) })
        child.stdin.end()
        await closed.finally(() => client.dispose())
      } else await client.dispose()
    },
  }
  const perception = {
    async start() {},
    async stop() {},
    async waitForChange() { await sleep(220) },
    async latest() {
      // WebView2 can finish navigation before the first UIA layout settles.
      // Only re-observe the initial local test frame. Never retry input or a model request.
      const attempts = app === 'browser' && !generation ? 3 : 1
      let bytes
      for (let n = 0; n < attempts; n++) {
        try {
          view = await request('observe')
          bytes = await readFile(join(dir, app + '.png'))
          if (bytes.readUInt32BE(16) !== view.width || bytes.readUInt32BE(20) !== view.height) throw Error('Frame size mismatch')
          break
        } catch (error) {
          if (n + 1 === attempts || !/Frame size mismatch|No test page|EBUSY|No browser frame/.test(error.message)) throw error
          await sleep(300)
        }
      }
      const { width, height, hwnd, dialog } = view
      return { bytes, mime: 'image/png', width, height, foregroundHwnd: hwnd, dialog,
        app:app==='browser'?'edge':app, generation: ++generation }
    },
  }
  return { helper, perception, controls: () => view.controls }
}

export function verifyStage(app, expected, answer, outcome) {
  if (!outcome?.ok || !['notepad', 'browser', 'explorer'].includes(app) ||
      !/^DP-[0-9]{4}$/.test(expected) || answer !== expected) throw Error(app + ' returned no matching finish')
  if (app === 'browser') {
    const s = outcome.state
    if (s?.recipient !== answer || s.notify !== true || s.modal !== true || s.opened !== 1 || s.changed !== 1 ||
        ['accepted', 'cancelled', 'outside', 'wrong', 'last'].some(key => s[key] !== 0)) throw Error('DOM mismatch')
  }
  if (app === 'explorer' && (!Array.isArray(outcome.selected) || outcome.selected.length !== 1 || outcome.selected[0] !== answer + '.txt')) {
    throw Error('Shell selection mismatch')
  }
  return answer
}

const stages = [
  ['notepad', 1, () => '只读记事本截图，识别 Ticket 后面的编号。只输出 finish，summary 仅写编号（DP-加四位数字），不要做任何其他操作。'],
  ['browser', 6, code => '在测试页按顺序操作，每轮仅一个动作，点击用本轮 controlId。先单击 Recipient 输入框，再用 type 填入 ' +
    code + '，勾选 Notify locally，再点击 Review order。看到 Local review 弹窗后不再点击，核对弹窗，finish 的 summary 只写弹窗里的编号。'],
  ['explorer', 3, code => '用本轮 controlId 单击选中文件 ' + code +
    '.txt，不要打开。看到该行高亮后停止，finish 的 summary 只写选中的编号（不含扩展名）。'],
]

async function stage(app, maxTurns, command, test, getContext, selection, report, offline) {
  const { helper, perception, controls } = fixture(test.dir, app)
  const engine = createV2Engine(getContext(app, controls), {
    helper, perception, maxTurns, hasUi: false, logger: {},
    settings: {
      plannerFollowDefault: false, plannerProvider: selection.provider, plannerModel: selection.model,
      mode: 'background', brainMode: 'planner', streamingConsent: true, controlHints: true,
    },
  })
  let answer
  engine.subscribe(({ type, data }) => {
    if (type === 'answer') answer = data.text.trim()
    if (type === 'act') report(app, data.record.label)
  })
  try {
    engine.startCommand(command)
    await engine.activeRun.promise
    const state = engine.snapshot()
    report(app, { phase: state.phase, turns: state.turn, actions: state.step, requests: state.usage.requests })
    if (state.phase !== 'done') throw Error(offline ? state.message : app + ' did not finish')
    const outcome = await helper.request('outcome')
    const code = verifyStage(app, test.target, answer, outcome)
    report(app, { verified: true, code })
    return code
  } finally {
    await engine.dispose()
  }
}

export async function runAcceptance(ctx, selection, { limit, report = console.log, offline = false, filesOnly = false } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 15) throw Error('Set a request limit from 1 to 15')
  if (!selection?.provider || !selection?.model || (!offline && (!ctx?.llm?.stream || !ctx.attachments?.saveImage))) {
    throw Error('Provide an explicit model and DSH context')
  }
  if (process.platform !== 'win32') throw Error('Windows required')
  const test = await setup()
  let requests = 0
  let code
  function getContext(app, controls) {
    const source = offline ? replay(test, app, controls) : ctx
    return {
      attachments: source.attachments,
      llm: {
        resolveModelInfo: source.llm.resolveModelInfo?.bind(source.llm),
        async *stream(options) {
          if (requests >= limit) throw Error('Request budget exhausted')
          requests++
          yield* source.llm.stream({ ...options, maxTokens: Math.min(1024, options.maxTokens),
            signal: AbortSignal.any([options.signal, AbortSignal.timeout(42000)]) })
        },
      },
    }
  }
  for (const [app, turns, prompt] of stages) {
    if (filesOnly && app === 'browser') continue
    if (requests >= limit) throw Error('Request budget exhausted')
    code = await stage(app, turns, prompt(code), test, getContext, selection, report, offline)
  }
  return { code, requests, offline, filesOnly }
}

// Deterministic calibration of the fixture. Does not measure vision accuracy.
function replay({ target }, app, controls) {
  let next = 0
  const sequence = { notepad: [], browser: ['recipient', 'type', 'notify', 'openModal'], explorer: ['file'] }
  function nextAction() {
    const id = sequence[app][next++]
    if (!id) return { action: 'finish', summary: target }
    if (id === 'type') return { action: 'type', text: target }
    const index = controls().findIndex(({ element }) => id === 'file'
      ? [target, target + '.txt'].includes(element.name) : element.automationId === id)
    if (index < 0) throw Error('Missing fixture control')
    return { action: 'click', controlId: 't' + next + '-' + (index + 1) }
  }
  return {
    attachments: { async saveImage() { return {} } },
    llm: {
      async *stream() {
        const action = nextAction()
        yield { type: 'text-delta', text: JSON.stringify(action) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== '--offline') throw Error('Use --offline to calibrate without a model')
  console.log(await runAcceptance(null, { provider: 'fixture', model: 'replay' }, { offline: true, limit: 10 }))
}
