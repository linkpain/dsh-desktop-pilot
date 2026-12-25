import { createHash, randomInt } from 'node:crypto'
import { resolveCredential } from './settings.js'
import { apiPath, decodePacket, visionRequest } from './model-protocols.js'

// Only the user-selected endpoint is allowed to receive its key and images.
export function endpointOf(value, protocol = 'chat') {
  const bad = () => new Error('请输入 HTTPS 接口地址或本机 HTTP 地址，不要包含用户名、密钥、查询参数或片段')
  if (typeof value !== 'string' || value.length > 512 || /[\s\\?#@]/.test(value.trim())) throw bad()
  let url
  try { url = new URL(value.trim()) } catch { throw bad() }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw bad()
  url.pathname = apiPath(protocol, url.pathname)
  if (url.href.length > 512) throw bad()
  return url.href
}

export function credentialName(endpoint, protocol = 'chat') {
  const scope = (protocol === 'chat' ? '' : protocol + ':') + endpointOf(endpoint, protocol)
  return 'DESKTOP_PILOT_' + createHash('sha256').update(scope).digest('hex').slice(0, 32).toUpperCase()
}

function parse(data) {
  try { return JSON.parse(data) } catch { throw new Error('兼容接口返回了无效的 JSON') }
}

// Frame boundaries are independent of network chunks and UTF-8 boundaries.
async function* packets(response, state, protocol) {
  const sse = response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
  const decoder = new TextDecoder()
  let buffer = ''
  let size = 0
  for await (const bytes of response.body) {
    size += bytes.length
    if (size > 2_000_000) throw new Error('兼容接口返回内容过长')
    buffer += decoder.decode(bytes, { stream: true })
    if (!sse) continue
    const events = buffer.split(/\r?\n\r?\n/)
    buffer = events.pop()
    for (const event of events) {
      const data = event.split(/\r?\n/).filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart()).join('\n').trim()
      if (!data) continue
      if (data === '[DONE]' && (protocol === 'chat' || state.finished)) return
      yield parse(data)
    }
  }
  buffer += decoder.decode()
  if (!sse) yield parse(buffer)
  else if (!state.finished) throw Object.assign(new Error('兼容接口流提前结束'), { code: 'ECONNRESET' })
}

export async function* compatibleStream({ ctx, selection, signal, prompt, system, frame,
  fetchImpl = fetch, timeout = 90_000, maxTokens = 4096 }) {
  const protocol = selection.protocol ?? 'chat'
  const endpoint = endpointOf(selection.endpoint, protocol)
  const key = await resolveCredential(ctx, credentialName(endpoint, protocol), {})
  const request = visionRequest(selection, endpoint, key, prompt, system, frame, maxTokens)
  signal.throwIfAborted()
  const timer = AbortSignal.timeout(timeout)
  const combined = AbortSignal.any([signal, timer])
  try {
    const response = await fetchImpl(request.url, {
      method: 'POST', redirect: 'error', signal: combined,
      headers: request.headers,
      body: JSON.stringify(request.body),
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      const status = response.status
      const hint = [401, 403].includes(status) ? '请检查此地址的专用密钥和模型权限'
        : status === 429 ? '请求过于频繁或额度不足' : '请检查地址、模型、图片输入和流式设置'
      throw Object.assign(new Error('兼容接口 HTTP ' + status + '，' + hint), { status })
    }
    const state = {}
    for await (const packet of packets(response, state, protocol)) {
      signal.throwIfAborted()
      const text = decodePacket(packet, protocol, state)
      if (text) yield { type: 'text-delta', text }
    }
    if (state.usage) {
      const { input_tokens, output_tokens, total_tokens } = state.usage
      yield { type: 'usage', usage: { inputTokens: input_tokens, outputTokens: output_tokens,
        totalTokens: total_tokens ?? (Number(input_tokens) || 0) + (Number(output_tokens) || 0) } }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } catch (error) {
    signal.throwIfAborted()
    if (timer.aborted) throw Object.assign(new Error('兼容接口请求超时'), { code: 'ETIMEDOUT' })
    if (error instanceof TypeError) {
      throw Object.assign(new Error('无法连接兼容接口，请检查地址或本机服务'), { code: error.cause?.code })
    }
    throw error
  }
}

// Synthetic 64×64 test tiles. No desktop, user prompt or attachment is read.
const tiles = {
  red: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PAQkAAAyEwO9feoshgnABdLep8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3IPanc8OLDQitxAAAAAElFTkSuQmCC',
  blue: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PAQkAAAyEwO9feoshgnABdNvJ8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ2oPcf88OIhvJ6vAAAAAElFTkSuQmCC',
  green: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PAQkAAAyEwO9feoshgnABdLu58QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ24Pbjs8OLsrFddAAAAAElFTkSuQmCC',
  yellow: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAdklEQVR4nO3PQQkAMAzAwPo33Yno4xgEIuAyu/N1XtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWjBsQcyl+HSnr9raQAAAABJRU5ErkJggg==',
}

export async function probeCompatible(ctx, selection, fetchImpl) {
  const colors = Object.keys(tiles)
  const color = colors[randomInt(colors.length)]
  let answer = ''
  for await (const chunk of compatibleStream({
    ctx, selection, fetchImpl, timeout: 20_000, signal: AbortSignal.timeout(22_000), maxTokens: 128,
    system: 'Identify the color of the test image.',
    prompt: 'Return only JSON {"color":"..."} with one of red, blue, green, yellow.',
    frame: { mime: 'image/png', bytes: Buffer.from(tiles[color], 'base64') },
  })) {
    if (chunk.type === 'text-delta') answer += chunk.text
  }
  let matched = false
  try { matched = JSON.parse(answer)?.color === color } catch { /* no structured answer */ }
  return { matched }
}
