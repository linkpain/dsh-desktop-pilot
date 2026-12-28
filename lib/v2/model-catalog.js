import { readFileSync } from 'node:fs'
import { loopback, credentialName, endpointOf } from './compatible.js'
import { apiHeaders, validGeminiModel } from './model-protocols.js'
import { resolveCredential } from './settings.js'

const presets = JSON.parse(readFileSync(new URL('provider-presets.json', import.meta.url), 'utf8'))
export const providerPresets = presets.map(p => ({ ...p, normalized: endpointOf(p.endpoint, p.protocol) }))

const limit = 1000
const maxPages = 12
function imageCapability(row) {
  const inputs = row.architecture?.input_modalities ?? row.input_modalities ?? row.inputModalities
  if (Array.isArray(inputs) && inputs.length && inputs.every(v => typeof v === 'string')) {
    return inputs.some(v => ['image', 'image_url', 'input_image'].includes(v.toLowerCase()))
  }
  const vision = row.capabilities?.vision
  return typeof vision === 'boolean' ? vision : typeof vision?.supported === 'boolean' ? vision.supported : null
}

// Allow-list display data only. No vendor error, pagination URL or raw response
// is sent to the UI. Model names are not evidence of visual input support.
function entry(row, gemini, key) {
  const clean = s => typeof s === 'string' && s.trim() && s.length <= 256 &&
    !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s) && !(key && s.includes(key))
  const raw = gemini ? row?.name : row?.id
  if (!clean(raw)) return
  const id = gemini ? raw.trim().replace(/^models\//, '') : raw.trim()
  if (gemini && (!validGeminiModel(id) || (Array.isArray(row.supportedGenerationMethods) &&
      !row.supportedGenerationMethods.includes('generateContent')))) return
  const label = row.displayName || row.display_name || row.name
  return { id, name: clean(label) ? label.trim() : id, image: imageCapability(row) }
}

function catalogError(message) {
  return Object.assign(new Error(message + '，也可手动填写模型 ID'), { catalog: true })
}

export async function listCompatibleModels(ctx, { endpoint, protocol = 'chat' }, fetchImpl = fetch) {
  const target = endpointOf(endpoint, protocol)
  const key = await resolveCredential(ctx, credentialName(target, protocol), {})
  const headers = { Accept: 'application/json', ...apiHeaders(protocol, key) }
  const gemini = protocol === 'gemini'
  const base = gemini ? target : target.replace(/\/(?:chat\/completions|responses|messages)$/, '')
  const url = new URL(base + '/models')
  const entries = new Map()
  const seen = new Set()
  const signal = AbortSignal.timeout(15_000)
  let remaining = 8_000_000, truncated = false
  try {
    for (let page = 0; page < maxPages; page++) {
      let response = await fetchImpl(url.href, { method: 'GET', headers, redirect: 'error', signal })
      let native = false
      if (page === 0 && response.status === 404 && !key && protocol === 'chat' &&
          loopback(url) && url.pathname === '/v1/models' && ['11434', '1234'].includes(url.port)) {
        await response.body?.cancel().catch(() => {})
        native = true
        url.pathname = url.port === '11434' ? '/api/tags' : '/api/v0/models'
        response = await fetchImpl(url.href, { method: 'GET', redirect: 'error', signal })
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        const hint = [401, 403].includes(response.status) ? '请核对密钥和目录权限' :
          response.status === 429 ? '请求过多，请稍后重试' : '请确认服务支持获取模型列表'
        throw catalogError('模型目录 HTTP ' + response.status + '，' + hint)
      }
      const chunks = []
      for await (const chunk of response.body) {
        remaining -= chunk.length
        if (remaining < 0) throw catalogError('模型目录过大')
        chunks.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const rows = native && url.port === '11434' && Array.isArray(body.models)
        ? body.models.map(row => ({ id: row?.model || row?.name }))
        : gemini ? body.models : body.data
      if (body.error || !Array.isArray(rows)) throw catalogError('模型目录格式不兼容')
      for (const row of rows) {
        const item = entry(row, gemini, key)
        if (!item || entries.has(item.id)) continue
        if (entries.size >= limit) { truncated = true; break }
        entries.set(item.id, item)
      }
      if (native || truncated || !(gemini ? body.nextPageToken : body.has_more)) break
      const cursor = gemini ? body.nextPageToken : body.last_id
      if (typeof cursor !== 'string' || !cursor || cursor.length > 2048 || seen.has(cursor) ||
          page + 1 === maxPages || (key && cursor.includes(key))) {
        truncated = true
        break
      }
      seen.add(cursor)
      url.searchParams.set(gemini ? 'pageToken' : protocol === 'messages' ? 'after_id' : 'after', cursor)
    }
  } catch (err) {
    if (err?.catalog === true) throw err
    if (signal.aborted) throw catalogError('获取模型超时')
    throw catalogError(err instanceof SyntaxError ? '模型目录未返回 JSON' : '无法读取模型目录，请检查接口地址')
  }
  const rank = value => value === true ? 0 : value === false ? 2 : 1
  const models = [...entries.values()].sort((a, b) => rank(a.image) - rank(b.image) || a.id.localeCompare(b.id))
  return { models, truncated }
}
