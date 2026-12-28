import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_SETTINGS,
  clearCredential,
  createSettingsStore,
  credentialInfo,
  normalizeSettings,
  resolveCredential,
  setCredential,
} from '../lib/v2/settings.js'
import {
  complexityForSteps,
  createUsageTracker,
  hourlyEstimate,
  normalizeUsage,
  priceUsage,
} from '../lib/v2/usage.js'
import { confirmationQuestion, isSensitiveApp, riskForAction } from '../lib/v2/safety.js'

test('M5 settings normalize, persist, and keep secrets out of the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dp-m5-'))
  try {
    const file = join(dir, 'settings.json')
    const store = createSettingsStore({ filePath: file, logger: { warn() {} } })
    assert.equal(store.get().brainMode, 'native')
    assert.equal(store.get().mode, 'background')
    assert.equal(store.get().ttsEnabled, true)
    assert.equal(store.get().confirmHighRisk, true)
    const next = store.update({
      brainMode: 'planner',
      mode: 'guide',
      realtimeBackend: 'openai',
      targetFps: 99,
      sessionLimitMinutes: 1,
      redactPasswords: false,
      confirmHighRisk: false,
      sensitiveApps: [' Bank ', 'bank', 'wallet'],
      apiKey: 'must-not-persist',
    })
    assert.equal(next.brainMode, 'planner')
    assert.equal(next.mode, 'guide')
    assert.equal(next.realtimeBackend, 'openai')
    assert.equal(next.targetFps, 5)
    assert.equal(next.sessionLimitMinutes, 5)
    assert.equal(next.redactPasswords, true)
    assert.equal(next.confirmHighRisk, true)
    assert.deepEqual(next.sensitiveApps, ['bank', 'wallet'])
    const raw = readFileSync(file, 'utf8')
    assert.doesNotMatch(raw, /must-not-persist/)
    assert.doesNotMatch(raw, /apiKey/)
    const second = createSettingsStore({ filePath: file, logger: { warn() {} } })
    assert.equal(second.get().brainMode, 'planner')
    assert.equal(second.get().mode, 'guide')
    assert.equal(normalizeSettings({ mode: 'nope', emergencyKey: 'X' }).mode, DEFAULT_SETTINGS.mode)
    assert.equal(normalizeSettings({ brainMode: 'nope' }).brainMode, 'native')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('M5 credentials resolve from the service first, then environment, and never return secrets', async () => {
  const values = new Map()
  const service = {
    async resolve(ref) { return values.has(ref) ? { value: values.get(ref), source: 'stored' } : undefined },
    async describe(ref) {
      const configured = values.has(ref)
      return { configured, source: configured ? 'stored' : undefined, writable: true, ...(configured ? { masked: 'sk-t…7890' } : {}) }
    },
    async set(ref, value) { values.set(ref, value) },
    async unset(ref) { values.delete(ref) },
  }
  const ctx = { get(name) { return name === 'credentials' ? service : undefined } }
  assert.equal(await resolveCredential(ctx, 'OPENAI_API_KEY', { OPENAI_API_KEY: 'env-key' }), 'env-key')
  await setCredential(ctx, 'OPENAI_API_KEY', 'stored-key')
  assert.equal(await resolveCredential(ctx, 'OPENAI_API_KEY', { OPENAI_API_KEY: 'env-key' }), 'stored-key')
  const info = await credentialInfo(ctx, 'OPENAI_API_KEY', { OPENAI_API_KEY: 'env-key' })
  assert.deepEqual(info, { configured: true, source: 'stored', masked: 'sk-t…7890' })
  assert.equal(JSON.stringify(info).includes('stored-key'), false)
  await clearCredential(ctx, 'OPENAI_API_KEY')
  assert.equal(await resolveCredential(ctx, 'OPENAI_API_KEY', { OPENAI_API_KEY: 'env-key' }), 'env-key')
  const fallback = await credentialInfo(ctx, 'GEMINI_API_KEY', { GEMINI_API_KEY: 'abc-def-ghi-1234' })
  assert.equal(fallback.configured, true)
  assert.equal(fallback.source, 'env')
  assert.equal(JSON.stringify(fallback).includes('abc-def-ghi-1234'), false)
})

test('M5 usage prices token modalities and keeps a monthly task ledger', () => {
  const normalized = normalizeUsage({ inputTokens: 10, inputAudioTokens: 3, inputImageTokens: 2, outputTokens: 5, outputAudioTokens: 1 })
  assert.equal(normalized.inputTextTokens, 5)
  assert.equal(normalized.outputTextTokens, 4)
  const priced = priceUsage({ provider: 'gemini', model: 'gemini-live-1', usage: normalized })
  const expected = (5 * 0.75 + 3 * 3 + 2 * 1 + 4 * 4.5 + 1 * 12) / 1_000_000
  assert.ok(Math.abs(priced.costUsd - expected) < 1e-12)
  assert.equal(priced.included, false)
  assert.equal(priceUsage({ provider: 'dsh', usage: normalized }).included, true)
  assert.equal(priceUsage({ provider: 'openai', model: 'gpt-realtime-2.1-mini', usage: normalized }).costUsd > 0, true)
  assert.equal(complexityForSteps(2), 'simple')
  assert.equal(complexityForSteps(3), 'medium')
  assert.equal(complexityForSteps(7), 'complex')
  assert.equal(hourlyEstimate({ realtimeBackend: 'gemini' }).usdPerHour, 1.65)
  assert.equal(hourlyEstimate({ realtimeBackend: 'openai', openaiModel: 'gpt-realtime-2.1-mini' }).usdPerHour, 3.5)

  const dir = mkdtempSync(join(tmpdir(), 'dp-usage-'))
  try {
    let clock = Date.UTC(2026, 11, 20, 12, 0, 0)
    const file = join(dir, 'usage.json')
    const tracker = createUsageTracker({ filePath: file, now: () => clock, logger: { warn() {} } })
    tracker.record({ provider: 'gemini', model: 'gemini-live-1', usage: { inputTokens: 1000, outputTokens: 100 }, frames: 2 })
    tracker.record({ provider: 'openai', model: 'gpt-realtime-2.1', usage: { inputTokens: 100, outputTokens: 10 } })
    tracker.beginTask('task-1')
    tracker.record({ provider: 'gemini', model: 'gemini-live-1', usage: { inputTokens: 10, outputTokens: 1 }, taskId: 'task-1' })
    const done = tracker.finishTask('task-1', { steps: 4 })
    assert.equal(done.complexity, 'medium')
    const snap = tracker.snapshot()
    assert.equal(snap.month, '2026-12')
    assert.equal(snap.providers.gemini.requests, 2)
    assert.equal(snap.providers.gemini.frames, 2)
    assert.equal(snap.providers.openai.requests, 1)
    assert.equal(snap.tasks.medium.count, 1)
    assert.ok(snap.providers.gemini.costUsd > 0)
    const reloaded = createUsageTracker({ filePath: file, now: () => clock, logger: { warn() {} } })
    assert.equal(reloaded.snapshot().providers.gemini.requests, 2)
    clock = Date.UTC(2027, 0, 2, 12, 0, 0)
    assert.equal(reloaded.snapshot().month, '2027-01')
    assert.equal(reloaded.snapshot().providers.gemini.requests, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('M5 risk classification requires confirmation for L3 and configured L2 actions', () => {
  assert.equal(riskForAction({ action: 'move', x: 1, y: 2 }).level, 0)
  assert.equal(riskForAction({ action: 'scroll', deltaY: 10 }).level, 1)
  assert.equal(riskForAction({ action: 'click', x: 1, y: 2 }).requiresConfirmation, false)
  assert.equal(riskForAction({ action: 'click', x: 1, y: 2 }, { settings: { confirmSideEffects: true } }).requiresConfirmation, true)
  assert.equal(riskForAction({ action: 'type', text: 'please send email now' }).level, 3)
  assert.equal(riskForAction({ action: 'key', keys: 'Ctrl+Alt+Del' }).level, 3)
  assert.equal(riskForAction({ action: 'click', x: 1, y: 2 }, { uiInfo: { window: { title: 'Bitwarden Vault' } } }).level, 3)
  assert.equal(isSensitiveApp('Chase Bank Online'), true)
  assert.equal(isSensitiveApp('Notepad', ['notepad']), true)
  assert.equal(isSensitiveApp('短信验证码'), true)
  assert.match(confirmationQuestion({ action: 'click', x: 10, y: 20 }, { reason: 'test' }), /10, 20/)
})

test('application-specific approvals survive disabling routine confirmations', () => {
  for (const [process, name, action] of [
    ['EXCEL.EXE', 'Cell', { action: 'type', text: 'a\t=1+1' }],
    ['WINWORD', '启用内容', { action: 'click' }],
    ['powerpnt', '', { action: 'key', keys: 'Alt+F8' }],
    ['msedge', '允许访问', { action: 'click' }],
    ['chrome', '', { action: 'key', keys: 'Ctrl+W' }],
    ['Code', 'Terminal', { action: 'type', text: 'test' }],
    ['devenv', '', { action: 'key', keys: 'F5' }],
  ]) {
    const risk = riskForAction(action, { uiInfo: { window: { process }, element: { name } } })
    assert.equal(risk.level, 3, process)
    assert.equal(risk.requiresConfirmation, true)
  }
  assert.equal(riskForAction({ action: 'click' }, { uiInfo: { window: { process: 'excel' }, element: { name: 'A1' } } }).level, 2)
})

test('legacy settings migrate only on save and incompatible profiles survive updates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-upgrade-'))
  try {
    const filePath = join(dir, 'settings.json')
    const old = '\uFEFF{"mode":"guide","streamingConsent":true,"unknown":"private"}'
    writeFileSync(filePath, old)
    const store = createSettingsStore({ filePath })
    assert.equal(readFileSync(filePath, 'utf8'), old)
    assert.equal(store.get().mode, 'guide')
    assert.equal(store.get().streamingConsent, false)
    store.update({ streamingConsent: true })
    assert.equal(store.get().streamingConsent, true)
    const data = JSON.parse(readFileSync(filePath, 'utf8'))
    assert.equal(data.profileVersion, 1)
    assert.equal(data.streamingConsent, false)
    assert.equal(data.unknown, undefined)
    for (const raw of ['{"profileVersion":2}', '{', 'null', '[]']) {
      writeFileSync(filePath, raw)
      assert.throws(() => store.update({ mode: 'drive' }), /阻止覆盖/)
      assert.equal(store.get().mode, 'guide')
      assert.equal(readFileSync(filePath, 'utf8'), raw)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
