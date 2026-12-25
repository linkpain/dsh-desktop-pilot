// One command, one Planner run. A test-only helper confines each application
// to its synthetic document. Only model app actions can advance to a new view.
import { setTimeout as sleep } from 'node:timers/promises'
import { createV2Engine } from '../lib/v2/engine.js'
import { setup, fixture, verifyStage } from './accept-live.mjs'

export async function runJourney(ctx, selection, { row, offline = false, signal, report = console.log } = {}) {
  const { dir, target } = await setup(row)
  const windows = new Map()
  const current = () => windows.get(app)
  let app = 'notepad', reference, answer, turn = 0
  const events = []
  const helper = {
    async request(cmd, args) {
      if (cmd === 'app.activate') {
        if (args.app !== 'explorer' || app !== 'notepad' || !args.launch) throw Error('Unexpected application transition')
        const now = await current().helper.request('window.current')
        if (now.hwnd !== args.sourceHwnd) throw Error('Notepad changed')
        windows.set('explorer', fixture(dir, 'explorer'))
        app = 'explorer'
        const { hwnd } = await current().helper.request('window.current')
        events.push('open_app')
        return { ok: true, hwnd, app }
      }
      if (cmd === 'click') events.push('click')
      return current().helper.request(cmd, args)
    },
    async dispose() {
      for (const window of [...windows.values()].reverse()) await window.helper.dispose()
    },
  }
  windows.set(app, fixture(dir, 'notepad'))
  const perception = {
    async start() {}, async stop() {},
    async waitForChange() { await sleep(200) },
    async latest() { return { ...await current().perception.latest(), app } },
  }
  if (offline) ctx = {
    attachments: { async saveImage() { return {} } },
    llm: { async *stream() {
      const actions = [{ action: 'open_app', app: 'explorer', reference: target },
        { action: 'click', controlId: 't2-' + (row + 1) }, { action: 'finish', summary: target }]
      yield { type: 'text-delta', text: JSON.stringify(actions[turn++]) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } },
  }
  const engine = createV2Engine(ctx, {
    helper, perception, maxTurns: 5, hasUi: false, logger: {},
    settings: { mode: 'background', brainMode: 'planner', streamingConsent: true,
      plannerFollowDefault: false, plannerProvider: selection.provider, plannerModel: selection.model, controlHints: true },
  })
  const stop = () => engine.stop()
  signal?.addEventListener('abort', stop, { once: true })
  engine.subscribe(({ type, data }) => {
    if (type === 'answer') answer = data.text.trim()
    if (type === 'act' && data.record.action === 'open_app') reference = engine.activeRun.reference
  })
  try {
    signal?.throwIfAborted()
    engine.startCommand('读取当前记事本中 Ticket 后的编号，打开文件资源管理器（用 open_app 和 reference 携带编号），找到编号相同的 .txt 文件，用本轮 controlId 单击选中它。禁止打开文件。看到该行高亮后，finish 的 summary 只写选中编号，不带扩展名。')
    await engine.activeRun.promise
    const state = engine.snapshot()
    const outcome = await helper.request('outcome')
    const metrics = { row: row + 1, turns: state.turn, requests: state.usage.requests,
      read: reference === target, selected: outcome.selected?.length === 1 && outcome.selected[0] === target + '.txt',
      clicks: events.filter(x => x === 'click').length, claimed: Boolean(answer), exact: answer === target }
    try {
      verifyStage('explorer', target, answer, outcome)
      if (!metrics.read || events.join() !== 'open_app,click') throw Error('Unexpected sequence')
      metrics.passed = true
    } catch { metrics.passed = false }
    if (offline && !metrics.passed) throw Error(state.message)
    report(metrics)
    return metrics
  } finally {
    signal?.removeEventListener('abort', stop)
    await engine.dispose()
  }
}

if (process.argv[2] === '--calibrate-journey') {
  await runJourney(null, { provider: 'fixture', model: 'offline' }, { row: 1, offline: true })
}
