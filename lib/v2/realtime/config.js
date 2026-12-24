/**
 * Realtime configuration for M3. Until the M5 settings page exists, the
 * backend and keys come from environment variables (or injected options for
 * tests). Never log or include keys in status output.
 */
const DEFAULT_GEMINI_MODEL = 'gemini-live-1'
const DEFAULT_OPENAI_MODEL = 'gpt-realtime-2.1'
const DEFAULT_GEMINI_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
const DEFAULT_OPENAI_URL = 'wss://api.openai.com/v1/realtime'

function truthy(value) {
  return /^(1|true|yes|on)$/i.test(String(value ?? '').trim())
}

function numberOr(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function envString(env, name) {
  const value = env?.[name]
  return typeof value === 'string' ? value.trim() : ''
}

export function resolveRealtimeConfig({ env = process.env, options = {} } = {}) {
  const geminiKey = String(options.geminiApiKey ?? envString(env, 'GEMINI_API_KEY')).trim()
  const openaiKey = String(options.openaiApiKey ?? envString(env, 'OPENAI_API_KEY')).trim()
  const requested = String(options.backend ?? envString(env, 'DSH_DESKTOP_PILOT_REALTIME') ?? 'auto').trim().toLowerCase()
  let backend = ['gemini', 'openai', 'off'].includes(requested)
    ? requested
    : (geminiKey ? 'gemini' : openaiKey ? 'openai' : 'off')
  let reason = ''
  if (backend === 'gemini' && !geminiKey) { backend = 'off'; reason = '缺少 GEMINI_API_KEY' }
  if (backend === 'openai' && !openaiKey) { backend = 'off'; reason = '缺少 OPENAI_API_KEY' }
  if (backend === 'off') {
    return { backend: 'off', available: false, reason: reason || '未配置 Realtime 后端' }
  }
  const speak = truthy(options.speak ?? env.DSH_DESKTOP_PILOT_REALTIME_SPEAK)
  const silenceMs = numberOr(options.silenceMs ?? env.DSH_DESKTOP_PILOT_REALTIME_SILENCE_MS, 300)
  if (backend === 'gemini') {
    return {
      backend: 'gemini',
      available: true,
      apiKey: geminiKey,
      model: String(options.geminiModel ?? envString(env, 'DSH_DESKTOP_PILOT_GEMINI_MODEL') ?? DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL,
      url: String(options.geminiUrl ?? envString(env, 'DSH_DESKTOP_PILOT_GEMINI_URL') ?? DEFAULT_GEMINI_URL).trim() || DEFAULT_GEMINI_URL,
      audioRate: 16_000,
      outputAudioRate: 24_000,
      maxFps: 1,
      speak,
      silenceMs,
      streaming: true,
      supportsPartial: true,
    }
  }
  return {
    backend: 'openai',
    available: true,
    apiKey: openaiKey,
    model: String(options.openaiModel ?? envString(env, 'DSH_DESKTOP_PILOT_OPENAI_MODEL') ?? DEFAULT_OPENAI_MODEL).trim() || DEFAULT_OPENAI_MODEL,
    url: String(options.openaiUrl ?? envString(env, 'DSH_DESKTOP_PILOT_OPENAI_URL') ?? DEFAULT_OPENAI_URL).trim() || DEFAULT_OPENAI_URL,
    transcribeModel: String(options.transcribeModel ?? envString(env, 'DSH_DESKTOP_PILOT_OPENAI_TRANSCRIBE_MODEL') ?? 'gpt-4o-mini-transcribe').trim() || 'gpt-4o-mini-transcribe',
    audioRate: 24_000,
    outputAudioRate: 24_000,
    maxFps: 0.5,
    speak,
    silenceMs,
    streaming: true,
    supportsPartial: true,
  }
}
