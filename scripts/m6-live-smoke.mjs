#!/usr/bin/env node
/**
 * Real-provider connectivity smoke test for M6.
 *
 * This script is intentionally opt-in and key-gated. It performs one text-only
 * turn against Gemini Live or OpenAI Realtime with the same provider classes
 * the plugin uses. It does NOT send audio/video or invoke tools, and it is not
 * a substitute for the full M6 acceptance run.
 *
 * Keys are read only from the environment (never from arguments or files), so
 * they do not appear in shell history or status output.
 */
import { GeminiLiveProvider } from '../lib/v2/realtime/gemini-live.js'
import { OpenAIRealtimeProvider } from '../lib/v2/realtime/openai-realtime.js'

function showUsage() {
  console.log(`Usage: GEMINI_API_KEY=... node scripts/m6-live-smoke.mjs [options]

Options:
  --provider gemini|openai   Provider (default: auto from available keys)
  --model <id>               Override the model id
  --prompt <text>            Prompt to send (default: "Reply with exactly: pong")
  --timeout <ms>             Wait for the first completed turn (default: 30000)
  --help                     Show this help

Exit codes: 0 = got a text answer; 1 = provider call failed; 2 = no API key.

Limits: text-only. Audio/video, server VAD, tool calls, interruption,
reconnection, rate limits and usage billing are NOT covered by this smoke.`)
}

function option(name, fallback = '') {
  const index = process.argv.indexOf(name)
  if (index === -1) return fallback
  return process.argv[index + 1] ?? fallback
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  showUsage()
  process.exit(0)
}

const geminiKey = String(process.env.GEMINI_API_KEY || '').trim()
const openaiKey = String(process.env.OPENAI_API_KEY || '').trim()
const requested = String(option('--provider', 'auto')).trim().toLowerCase()
const provider = requested === 'auto'
  ? (geminiKey ? 'gemini' : openaiKey ? 'openai' : '')
  : requested

if (!provider) {
  console.error('未找到 GEMINI_API_KEY 或 OPENAI_API_KEY；M6 真实 API 联调未执行。')
  process.exit(2)
}
if (!['gemini', 'openai'].includes(provider)) {
  console.error(`未知 provider：${provider}（可选 gemini / openai）`)
  process.exit(2)
}
if (provider === 'gemini' && !geminiKey) {
  console.error('缺少 GEMINI_API_KEY；M6 Gemini Live 联调未执行。')
  process.exit(2)
}
if (provider === 'openai' && !openaiKey) {
  console.error('缺少 OPENAI_API_KEY；M6 OpenAI Realtime 联调未执行。')
  process.exit(2)
}

const timeoutMs = Number(option('--timeout', '30000'))
if (!Number.isFinite(timeoutMs) || timeoutMs < 1000) {
  console.error('--timeout 必须是 >= 1000 的毫秒数')
  process.exit(2)
}
const model = option('--model', provider === 'gemini' ? 'gemini-live-1' : 'gpt-realtime-2.1')
const prompt = option('--prompt', 'Reply with exactly: pong')

const RealtimeProvider = provider === 'gemini' ? GeminiLiveProvider : OpenAIRealtimeProvider
const realtime = new RealtimeProvider({
  apiKey: provider === 'gemini' ? geminiKey : openaiKey,
  model,
  systemPrompt: 'You are a connectivity smoke test. Reply in plain text, very briefly.',
  tools: [],
  speak: false,
  silenceMs: 300,
  // Keep event handling in this script; the providers do not use the logger.
  logger: console,
})

let output = ''
let usage = null
let turnComplete = false
let failed = null
let sent = false

realtime.onEvent(event => {
  if (event.type === 'ready') {
    console.log(`READY provider=${provider} model=${model}`)
    if (!sent) {
      sent = true
      realtime.sendText(prompt).catch(error => { failed = error })
    }
  } else if (event.type === 'output-transcript') {
    if (typeof event.text === 'string' && event.text) output += event.text
    if (event.final && output.trim()) {
      console.log(`TEXT ${output.trim().replace(/\s+/g, ' ').slice(0, 500)}`)
    }
  } else if (event.type === 'usage') {
    usage = event.usage
  } else if (event.type === 'turn-complete') {
    turnComplete = true
    finish()
  } else if (event.type === 'error') {
    failed = new Error(event.message || `${provider} error`)
    finish()
  } else if (event.type === 'closed') {
    failed = new Error(`连接已关闭（code=${event.code ?? 'null'}）`)
    finish()
  }
})

function finish() {
  if (finished) return
  finished = true
  clearTimeout(timer)
  realtime.close().catch(() => {})
  if (failed) {
    console.error(`FAILED ${failed.message}`)
    process.exit(1)
  }
  if (!usage) console.log('USAGE unavailable')
  else console.log(`USAGE ${JSON.stringify(usage)}`)
  if (!turnComplete || !output.trim()) {
    console.error('FAILED 连接成功但没有收到文本回复')
    process.exit(1)
  }
  console.log('OK text turn completed (text-only smoke; audio/video/tools not verified)')
  process.exit(0)
}

let finished = false
const timer = setTimeout(() => {
  failed = new Error(`等待首个完整回合超时（${timeoutMs} ms）`)
  finish()
}, timeoutMs)

realtime.connect().catch(error => {
  failed = error
  finish()
})
