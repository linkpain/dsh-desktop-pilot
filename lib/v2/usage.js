/**
 * Desktop Pilot v2 — local usage and cost accounting (M5).
 *
 * Prices are the public list prices recorded in docs/V2-DESIGN.zh.md (USD per
 * one million tokens, 2026-12). They are estimates, not billing statements:
 * provider usage fields and discounted/cached prices vary. The tracker keeps a
 * local month ledger and a live per-session summary; it never stores prompts,
 * screenshots or audio.
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const RATES = {
  gemini: {
    textIn: 0.75, audioIn: 3.00, imageIn: 1.00, textOut: 4.50, audioOut: 12.00,
  },
  openai: {
    standard: { textIn: 4.00, audioIn: 32.00, imageIn: 5.00, textOut: 24.00, audioOut: 64.00 },
    mini: { textIn: 0.60, audioIn: 10.00, imageIn: 0.80, textOut: 2.40, audioOut: 20.00 },
  },
}

export const HOURLY_ESTIMATES = Object.freeze({
  gemini: { geminiLive: 1.65 },
  openai: { 'gpt-realtime-2.1-mini': 3.50, 'gpt-realtime-2.1': 12.00, 'gpt-realtime-2.1-duplex': 6.30 },
  dsh: { includedInPlan: 0 },
})

export function defaultUsagePath(env = process.env) {
  if (env.DSH_DESKTOP_PILOT_USAGE) return env.DSH_DESKTOP_PILOT_USAGE
  const home = env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'dsh-desktop-pilot', 'usage.json')
}

export function normalizeUsage(usage = {}) {
  const num = value => {
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  const inputTokens = num(usage.inputTokens)
  const outputTokens = num(usage.outputTokens)
  const inputAudioTokens = num(usage.inputAudioTokens)
  const inputImageTokens = num(usage.inputImageTokens)
  const outputAudioTokens = num(usage.outputAudioTokens)
  return {
    inputTokens,
    outputTokens,
    totalTokens: num(usage.totalTokens) || inputTokens + outputTokens,
    inputTextTokens: num(usage.inputTextTokens) || Math.max(0, inputTokens - inputAudioTokens - inputImageTokens),
    inputAudioTokens,
    inputImageTokens,
    outputTextTokens: num(usage.outputTextTokens) || Math.max(0, outputTokens - outputAudioTokens),
    outputAudioTokens,
  }
}

function rateFor(provider, model) {
  if (provider === 'gemini') return RATES.gemini
  if (provider === 'openai') {
    const name = String(model || '').toLowerCase()
    return name.includes('mini') ? RATES.openai.mini : RATES.openai.standard
  }
  return null
}

/** Estimate USD for one usage event. Unknown provider/model => 0 with included=true. */
export function priceUsage({ provider = 'dsh', model = '', usage } = {}) {
  const normalized = normalizeUsage(usage)
  const rate = rateFor(provider, model)
  if (!rate) return { costUsd: 0, included: true, usage: normalized }
  const cost = (
    normalized.inputTextTokens * rate.textIn +
    normalized.inputAudioTokens * rate.audioIn +
    normalized.inputImageTokens * rate.imageIn +
    normalized.outputTextTokens * rate.textOut +
    normalized.outputAudioTokens * rate.audioOut
  ) / 1_000_000
  return { costUsd: cost, included: false, usage: normalized }
}

export function hourlyEstimate(settings = {}) {
  const backend = settings?.realtimeBackend || 'off'
  if (backend === 'gemini') return { usdPerHour: 1.65, basis: 'Gemini Live continuous audio + 1 fps video (estimated)' }
  if (backend === 'openai') {
    const model = String(settings?.openaiModel || '')
    const mini = model.includes('mini')
    return {
      usdPerHour: mini ? 3.50 : model.includes('duplex') ? 6.30 : 12.00,
      basis: 'OpenAI Realtime audio + 0.5 fps video (estimated)',
    }
  }
  return { usdPerHour: 0, basis: 'Realtime backend off; DSH Planner uses the DSH plan' }
}

function emptyProvider() {
  return {
    requests: 0,
    frames: 0,
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    inputAudioTokens: 0,
    inputImageTokens: 0,
    outputAudioTokens: 0,
  }
}

function emptyTasks() {
  return {
    simple: { count: 0, costUsd: 0 },
    medium: { count: 0, costUsd: 0 },
    complex: { count: 0, costUsd: 0 },
  }
}

function round(value, places = 6) {
  const p = 10 ** places
  return Math.round((Number(value) || 0) * p) / p
}

export function complexityForSteps(steps) {
  const n = Number(steps) || 0
  if (n <= 2) return 'simple'
  if (n <= 6) return 'medium'
  return 'complex'
}

export function createUsageTracker({
  filePath = defaultUsagePath(),
  now = () => Date.now(),
  logger = console,
} = {}) {
  let month = ''
  let ledger = { version: 1, month: '', providers: {}, tasks: emptyTasks(), updatedAt: 0 }
  const taskCosts = new Map()
  const startedAt = now()

  function blankProviders() {
    return { dsh: emptyProvider(), gemini: emptyProvider(), openai: emptyProvider(), compatible: emptyProvider() }
  }

  function currentMonth() {
    return new Date(now()).toISOString().slice(0, 7)
  }

  function freshLedger() {
    return { version: 1, month: currentMonth(), providers: blankProviders(), tasks: emptyTasks(), updatedAt: now() }
  }

  function load() {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      if (!parsed || typeof parsed !== 'object') throw new Error('bad usage file')
      const loaded = {
        version: 1,
        month: typeof parsed.month === 'string' ? parsed.month : currentMonth(),
        providers: { ...blankProviders(), ...(parsed.providers || {}) },
        tasks: { ...emptyTasks(), ...(parsed.tasks || {}) },
        updatedAt: Number(parsed.updatedAt) || 0,
      }
      month = currentMonth()
      ledger = loaded.month === month ? loaded : freshLedger()
      for (const key of ['dsh', 'gemini', 'openai', 'compatible']) ledger.providers[key] = { ...emptyProvider(), ...(ledger.providers?.[key] || {}) }
      for (const key of ['simple', 'medium', 'complex']) ledger.tasks[key] = { count: 0, costUsd: 0, ...(ledger.tasks?.[key] || {}) }
    } catch (error) {
      if (error?.code !== 'ENOENT') logger.warn?.('[dsh-desktop-pilot] usage load failed:', error?.message || error)
      month = currentMonth()
      ledger = freshLedger()
    }
  }

  function persist() {
    ledger.updatedAt = now()
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      const tmp = `${filePath}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8')
      try { renameSync(tmp, filePath) } catch {
        try { writeFileSync(filePath, JSON.stringify(ledger, null, 2), 'utf8') }
        finally { try { rmSync(tmp, { force: true }) } catch { /* ignore */ } }
      }
    } catch (error) {
      logger.warn?.('[dsh-desktop-pilot] usage save failed:', error?.message || error)
    }
  }

  function ensureMonth() {
    const next = currentMonth()
    if (next !== month) {
      month = next
      ledger = freshLedger()
      taskCosts.clear()
    }
  }

  function providerFor(key) {
    ensureMonth()
    const name = ['dsh', 'gemini', 'openai', 'compatible'].includes(key) ? key : 'dsh'
    if (!ledger.providers[name]) ledger.providers[name] = emptyProvider()
    return ledger.providers[name]
  }

  const current = {
    startedAt,
    requests: 0,
    frames: 0,
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  }

  function frame(provider = null, count = 1) {
    const n = Math.max(1, Number(count) || 1)
    current.frames += n
    if (provider) providerFor(provider).frames += n
  }

  function record({ provider = 'dsh', model = '', usage, taskId = null, frames = 0 } = {}) {
    ensureMonth()
    const priced = priceUsage({ provider, model, usage })
    const u = priced.usage
    const row = providerFor(provider)
    row.requests += 1
    row.costUsd += priced.costUsd
    row.inputTokens += u.inputTokens
    row.outputTokens += u.outputTokens
    row.totalTokens += u.totalTokens
    row.inputAudioTokens += u.inputAudioTokens
    row.inputImageTokens += u.inputImageTokens
    row.outputAudioTokens += u.outputAudioTokens
    current.requests += 1
    current.costUsd += priced.costUsd
    current.inputTokens += u.inputTokens
    current.outputTokens += u.outputTokens
    current.totalTokens += u.totalTokens
    if (frames > 0) frame(provider, frames)
    if (taskId) taskCosts.set(taskId, (taskCosts.get(taskId) || 0) + priced.costUsd)
    persist()
    return { ...priced, provider, model }
  }

  function beginTask(id) {
    if (!id) return
    taskCosts.set(id, 0)
  }

  function finishTask(id, { steps = 0 } = {}) {
    if (!id) return
    ensureMonth()
    const cost = taskCosts.get(id) || 0
    taskCosts.delete(id)
    const complexity = complexityForSteps(steps)
    ledger.tasks[complexity].count += 1
    ledger.tasks[complexity].costUsd += cost
    persist()
    return { complexity, costUsd: cost }
  }

  function snapshot() {
    ensureMonth()
    const providers = {}
    for (const key of ['dsh', 'gemini', 'openai', 'compatible']) {
      const row = providerFor(key)
      providers[key] = { ...row, costUsd: round(row.costUsd), frames: row.frames }
    }
    const tasks = {}
    for (const key of ['simple', 'medium', 'complex']) {
      tasks[key] = { count: ledger.tasks[key].count, costUsd: round(ledger.tasks[key].costUsd) }
    }
    return {
      version: 1,
      month,
      current: {
        ...current,
        durationMs: Math.max(0, now() - startedAt),
        costUsd: round(current.costUsd),
      },
      providers,
      tasks,
      updatedAt: ledger.updatedAt,
      estimates: HOURLY_ESTIMATES,
    }
  }

  load()

  return {
    filePath,
    record,
    frame,
    beginTask,
    finishTask,
    snapshot,
    get startedAt() { return startedAt },
  }
}
