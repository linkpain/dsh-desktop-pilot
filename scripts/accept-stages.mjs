// Synthetic images only. Inject a bounded model context. The helper rejects all desktop actions.
import { createV2Engine } from '../lib/v2/engine.js'
import { visionChallenge } from '../lib/v2/vision-probe.js'

function check(challenge, text) {
  const colors = String(text).trim().split(/[\s,，]+/)
  return challenge.check(JSON.stringify({ colors })).matched
}

export async function runStages(ctx, selection, count = 5) {
  if (!Number.isInteger(count) || count < 2 || count > 5) throw Error('Expected 2 to 5 stages')
  const images = []
  while (images.length < count) {
    const next = visionChallenge()
    if (!images.some(image => image.frame.bytes.equals(next.frame.bytes))) images.push(next)
  }
  const approvals = new Set()
  const captures = Array(count).fill(0)
  let index = 0, readOnly = true, early = false
  const helper = {
    async request(cmd) {
      if (cmd === 'ping') return { ok: true, screen: { width: 384, height: 128 } }
      if (cmd === 'poll') return { ok: true, pressed: false }
      if (['privacy.configure', 'overlay.show', 'overlay.hide'].includes(cmd)) return { ok: true }
      readOnly = false
      throw Error('Read-only synthetic challenge')
    },
    async dispose() {}
  }
  const perception = {
    async start() {}, async stop() {}, async waitForChange() {},
    async latest() {
      if (approvals.size !== index + 1) {
        early = true
        throw Error('Missing per-stage consent')
      }
      captures[index]++
      return { ...images[index].frame, generation: index + 1, width: 384, height: 128, cursor: { x: 0, y: 0 } }
    }
  }
  const engine = createV2Engine(ctx, {
    helper, perception, hasUi: true, logger: {}, consentTimeoutMs: 3000, maxTurns: count,
    settings: { mode: 'background', brainMode: 'planner', streamingConsent: false, plannerFollowDefault: false,
      plannerProvider: selection.provider, plannerModel: selection.model }
  })
  engine.subscribe(({ type, data }) => {
    if (type !== 'confirm.request') return
    const ok = data.kind === 'consent' && data.action === 'screen.stream' && data.level === 0 &&
      approvals.size === index && captures[index] === 0 && !approvals.has(data.id)
    if (!ok) readOnly = false
    if (engine.confirmAnswer(data.id, ok) && ok) approvals.add(data.id)
  })
  const describe = n => '只读第' + n + '张合成图片，按从左到右列出四条竖条的颜色，' +
    '只选 red green blue yellow black white。不要操作。直接 finish，summary 仅用空格分隔的四个英文颜色词。'
  const result = { passed: false, checked: 0, paused: false, freshConsent: false, readOnly: false }
  try {
    engine.startCommand(images.map((_, i) => describe(i + 1)).join('\n'), { staged: true })
    for (let i = 0; i < count; i++) {
      await engine.activeRun.promise
      const state = engine.snapshot()
      if (!readOnly || early || captures[i] !== 1 || approvals.size !== i + 1 ||
          state.step || state.turn !== i + 1 || state.usage.requests !== i + 1 ||
          !check(images[i], state.summary) || engine.getSettings().streamingConsent) return result
      result.checked++
      if (i < count - 1) {
        if (state.phase !== 'paused' || !state.canResume || state.memoryCount ||
            state.stage?.current !== i + 2 || state.stage.total !== count) return result
        index++
        engine.resume(state.runId)
      } else if (state.phase !== 'done' || state.canResume) return result
    }
    return { ...result, passed: true, paused: true, readOnly, freshConsent: true }
  } finally { await engine.dispose() }
}
