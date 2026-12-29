/**
 * Desktop Pilot v2 — settings and credential helpers (M5).
 *
 * Settings that describe *how* the pilot runs live in a small JSON file under
 * the DSH home directory. API keys never live there: they are read from the
 * DSH credential service (falling back to environment variables for CLI and
 * test use). The file path is injectable so tests never touch a real profile.
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { PROTOCOLS } from './model-protocols.js'

export const MODES = ['background', 'drive', 'guide', 'dry-run']
export const REALTIME_BACKENDS = ['gemini', 'openai', 'off']
export const BRAIN_MODES = ['native', 'planner']
export const EMERGENCY_KEYS = ['F9', 'Esc x2']

/** Built-in sensitive app/window keywords. User entries are added on top. */
export const BUILTIN_SENSITIVE_APPS = Object.freeze([
  '1password', 'bitwarden', 'keepass', 'keepassxc', 'lastpass', 'dashlane', 'enpass',
  'authenticator', 'authy', 'credential manager', 'windows security', 'credential',
  'alipay', '支付宝', 'paypal', '网银', '招商银行', '工商银行', '建设银行', '农业银行', '中国银行',
  'bank', '银行', 'wallet', '钱包', 'password', '密码', 'payment', 'checkout', '结账', '付款', '支付', '转账',
])

export const DEFAULT_SETTINGS = Object.freeze({
  brainMode: 'native',
  mode: 'background',
  realtimeBackend: 'gemini',
  geminiModel: 'gemini-live-1',
  openaiModel: 'gpt-realtime-2.1',
  plannerFollowDefault: true,
  plannerCompatible: false,
  plannerProtocol: 'chat',
  plannerEndpoint: '',
  reviewService: 'primary',
  reviewModel: '',
  fastModel: '',
  routeMode: 'standard',
  localOnly: false,
  backupModel: '',
  callLimit: 0,
  tokenLimit: 0,
  priceRate: 0,
  costLimit: 0,
  plannerStream: true,
  controlHints: false,
  plannerProvider: '',
  plannerModel: '',
  deciderKind: 'gemini-flash-lite',
  sttKind: 'dsh',
  ttsEnabled: true,
  targetFps: 0,
  sessionLimitMinutes: 10,
  idleDisconnectSeconds: 60,
  streamingConsent: false,
  redactPasswords: true,
  sensitiveApps: [],
  confirmHighRisk: true,
  confirmSideEffects: false,
  physicalInputInterrupt: true,
  guideAutoReview: false,
  emergencyKey: 'F9',
  monitor: 0,
})

const MAX_STRING = 80
const MAX_APPS = 80

function text(value, fallback, max = MAX_STRING) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : fallback
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function integer(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function cleanApps(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const key = item.trim().toLowerCase().slice(0, MAX_STRING)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(key)
    if (out.length >= MAX_APPS) break
  }
  return out
}

export function normalizeSettings(input = {}, base = DEFAULT_SETTINGS) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const fallback = base && typeof base === 'object' ? base : DEFAULT_SETTINGS
  const pick = (key) => (Object.prototype.hasOwnProperty.call(src, key) ? src[key] : fallback[key])
  const mode = MODES.includes(pick('mode')) ? pick('mode') : DEFAULT_SETTINGS.mode
  const backend = REALTIME_BACKENDS.includes(pick('realtimeBackend')) ? pick('realtimeBackend') : DEFAULT_SETTINGS.realtimeBackend
  const brainMode = BRAIN_MODES.includes(pick('brainMode')) ? pick('brainMode') : DEFAULT_SETTINGS.brainMode
  const emergencyKey = EMERGENCY_KEYS.includes(pick('emergencyKey')) ? pick('emergencyKey') : DEFAULT_SETTINGS.emergencyKey
  return {
    brainMode,
    mode,
    realtimeBackend: backend,
    geminiModel: text(pick('geminiModel'), DEFAULT_SETTINGS.geminiModel),
    openaiModel: text(pick('openaiModel'), DEFAULT_SETTINGS.openaiModel),
    plannerFollowDefault: bool(pick('plannerFollowDefault'), DEFAULT_SETTINGS.plannerFollowDefault),
    plannerCompatible: bool(pick('plannerCompatible'), false),
    plannerProtocol: PROTOCOLS.includes(pick('plannerProtocol')) ? pick('plannerProtocol') : 'chat',
    plannerEndpoint: text(pick('plannerEndpoint'), '', 512),
    reviewService: ['ollama', 'lmstudio'].includes(pick('reviewService')) ? pick('reviewService') : 'primary',
    reviewModel: text(pick('reviewModel'), '', 256),
    fastModel: text(pick('fastModel'), '', 256),
    routeMode: ['standard', 'auto', 'fast', 'economy', 'precise'].includes(pick('routeMode')) ? pick('routeMode') : 'standard',
    localOnly: bool(pick('localOnly'), false),
    backupModel: text(pick('backupModel'), '', 256),
    callLimit: Math.max(0, Math.min(1000, Math.floor(Number(pick('callLimit')) || 0))),
    tokenLimit: Math.max(0, Math.min(100000000, Math.floor(Number(pick('tokenLimit')) || 0))),
    priceRate: Math.max(0, Math.min(100000000, Math.floor(Number(pick('priceRate')) || 0))),
    costLimit: Math.max(0, Math.min(100000000, Math.floor(Number(pick('costLimit')) || 0))),
    plannerStream: bool(pick('plannerStream'), true),
    controlHints: bool(pick('controlHints'), false),
    plannerProvider: text(pick('plannerProvider'), '', 256),
    plannerModel: text(pick('plannerModel'), '', 256),
    deciderKind: text(pick('deciderKind'), DEFAULT_SETTINGS.deciderKind),
    sttKind: text(pick('sttKind'), DEFAULT_SETTINGS.sttKind),
    ttsEnabled: bool(pick('ttsEnabled'), DEFAULT_SETTINGS.ttsEnabled),
    targetFps: integer(pick('targetFps'), DEFAULT_SETTINGS.targetFps, 0, 5),
    sessionLimitMinutes: integer(pick('sessionLimitMinutes'), DEFAULT_SETTINGS.sessionLimitMinutes, 5, 30),
    idleDisconnectSeconds: integer(pick('idleDisconnectSeconds'), DEFAULT_SETTINGS.idleDisconnectSeconds, 30, 300),
    streamingConsent: bool(pick('streamingConsent'), DEFAULT_SETTINGS.streamingConsent),
    // Password masking and L3 confirmation are hard guarantees, not opt-outs.
    redactPasswords: true,
    sensitiveApps: cleanApps(pick('sensitiveApps')),
    confirmHighRisk: true,
    confirmSideEffects: bool(pick('confirmSideEffects'), DEFAULT_SETTINGS.confirmSideEffects),
    guideAutoReview: bool(pick('guideAutoReview'), false),
    physicalInputInterrupt: bool(pick('physicalInputInterrupt'), DEFAULT_SETTINGS.physicalInputInterrupt),
    emergencyKey,
    monitor: integer(pick('monitor'), DEFAULT_SETTINGS.monitor, 0, 7),
  }
}

export function defaultSettingsPath(env = process.env) {
  if (env.DSH_DESKTOP_PILOT_SETTINGS) return env.DSH_DESKTOP_PILOT_SETTINGS
  const home = env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'dsh-desktop-pilot', 'settings.json')
}

/** Small synchronous JSON store; writes are atomic and contain no secrets. */
export function createSettingsStore({ filePath = defaultSettingsPath(), logger = console } = {}) {
  let settings = { ...DEFAULT_SETTINGS, sensitiveApps: [] }

  function loadProfile() {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        (Object.hasOwn(parsed, 'profileVersion') && parsed.profileVersion !== 1)) {
      throw Error('无法识别配置版本，请使用匹配版本打开')
    }
    // Legacy flat profiles have no version. Screen consent is session-only.
    return { ...parsed, streamingConsent: false }
  }

  function read() {
    try {
      const parsed = loadProfile()
      settings = normalizeSettings(parsed, DEFAULT_SETTINGS)
    } catch (error) {
      if (error?.code !== 'ENOENT') logger.warn?.('[dsh-desktop-pilot] 无法读取配置，请核对文件格式和插件版本')
      settings = normalizeSettings({}, DEFAULT_SETTINGS)
    }
    return get()
  }

  function write(next) {
    try { loadProfile() } catch (error) {
      if (error?.code !== 'ENOENT') throw Error('原配置损坏或版本不兼容，已阻止覆盖，请先检查或备份配置文件')
    }
    const data = JSON.stringify({ ...next, profileVersion: 1, streamingConsent: false }, null, 2)
    mkdirSync(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.tmp`
    writeFileSync(tmp, data, 'utf8')
    try { renameSync(tmp, filePath) } catch {
      // Windows cannot always replace an existing file atomically via rename.
      try { writeFileSync(filePath, data, 'utf8') }
      finally { try { rmSync(tmp, { force: true }) } catch { /* ignore */ } }
    }
  }

  function get() {
    return { ...settings, sensitiveApps: [...settings.sensitiveApps] }
  }

  function update(patch = {}) {
    const next = normalizeSettings(patch, settings)
    write(next)
    settings = next
    return get()
  }

  read()

  return {
    filePath,
    get,
    update,
    reload: read,
    get defaults() { return { ...DEFAULT_SETTINGS, sensitiveApps: [] } },
  }
}

function credentialService(ctx) {
  try { return (typeof ctx?.get === 'function' ? ctx.get('credentials') : null) ?? ctx?.credentials ?? null } catch { return null }
}

/** Resolve an API key from DSH credentials, then environment variables. */
export async function resolveCredential(ctx, name, env = process.env) {
  const service = credentialService(ctx)
  if (service?.resolve) {
    for (const ref of [name]) {
      try {
        const result = await service.resolve(ref)
        const value = typeof result === 'string' ? result : result?.value
        if (typeof value === 'string' && value.trim()) return value.trim()
      } catch { /* fall through to env */ }
    }
  }
  const fallback = env?.[name]
  return typeof fallback === 'string' ? fallback.trim() : ''
}

export function maskSecret(value) {
  const s = String(value || '')
  if (!s) return ''
  if (s.length <= 8) return '••••'
  return `${s.slice(0, 4)}…${s.slice(-4)}`
}

/** Status only: no secret values ever leave the Host. */
export async function credentialInfo(ctx, name, env = process.env) {
  const service = credentialService(ctx)
  let source = ''
  let configured = false
  let masked = ''
  if (service?.describe) {
    try {
      const info = await service.describe(name)
      if (info && info.configured) {
        configured = true
        source = typeof info.source === 'string' ? info.source : 'credentials'
        if (typeof info.masked === 'string' && info.masked) masked = info.masked
        else {
          const value = await resolveCredential(ctx, name, {})
          masked = maskSecret(value)
        }
      }
    } catch { /* fall back */ }
  }
  if (!configured) {
    const value = typeof env?.[name] === 'string' ? env[name].trim() : ''
    if (value) { configured = true; source = 'env'; masked = maskSecret(value) }
  }
  return { configured, source: configured ? source || 'credentials' : 'none', masked }
}

export async function setCredential(ctx, name, value) {
  const service = credentialService(ctx)
  if (!service?.set) throw new Error('当前 DSH 没有提供凭据存储服务，无法保存 API Key')
  const secret = String(value || '').trim()
  if (!secret) throw new Error('API Key 不能为空')
  await service.set(name, secret)
  return credentialInfo(ctx, name, {})
}

export async function clearCredential(ctx, name) {
  const service = credentialService(ctx)
  if (!service?.unset) throw new Error('当前 DSH 没有提供凭据存储服务，无法清除 API Key')
  await service.unset(name)
  return credentialInfo(ctx, name, {})
}
