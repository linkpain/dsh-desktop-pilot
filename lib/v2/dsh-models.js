import { endpointOf } from './compatible.js'
import { validGeminiModel } from './model-protocols.js'
import { visionChallenge } from './vision-probe.js'

// Keep DSH catalog metadata at the host boundary. Credentials, endpoints and
// adapter-specific objects are never part of the settings response.
export function currentModel(ctx) {
  try {
    const selection = ctx.agentDefaultModel?.currentSelection?.()
    if (selection?.provider && selection?.model) {
      return { provider: selection.provider, model: selection.model }
    }
  } catch { /* A host without a configured default can still use a fixed route. */ }
  return null
}

function catalogEntries(rows) {
  const entries = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    if (typeof row?.id !== 'string' || !row.id.trim() || row.id.length > 256) continue
    entries.set(row.id, {
      id: row.id,
      name: typeof row.name === 'string' ? row.name : row.id,
    })
  }
  return entries
}

export async function listProviders(llm) {
  try {
    const active = catalogEntries(await llm?.listProviders?.())
    if (active.size) return [...active.values()]
  } catch { /* The host may still be registering adapters. */ }
  try {
    const routes = await llm?.listConfigurableProviders?.()
    if (!Array.isArray(routes)) return []
    return [...catalogEntries(routes.map(row => ({ id: row?.provider, name: row?.displayName }))).values()]
  } catch { return [] }
}

export async function listModels(llm, provider) {
  if (typeof llm?.listModels !== 'function') return []
  const rows = await llm.listModels(provider)
  if (!Array.isArray(rows)) return []
  const matching = rows.filter(row => row && (!row.provider || row.provider === provider))
  const entries = catalogEntries(matching)
  for (const row of matching) {
    const model = entries.get(row.id)
    if (model) model.image = Array.isArray(row.inputModalities) ? row.inputModalities.includes('image') : null
  }
  return [...entries.values()]
}

// A provider owns its model IDs. Equal IDs on different routes must stay
// separate, and a failing adapter must not hide other providers' catalogs.
export async function listModelGroups(llm, timeout = 6000) {
  const providers = await listProviders(llm)
  return Promise.all(providers.map(async provider => {
    let timer, timedOut = false
    try {
      const models = await Promise.race([
        listModels(llm, provider.id),
        new Promise((_, reject) => {
          timer = setTimeout(() => { timedOut = true; reject(new Error('catalog timeout')) }, timeout)
        }),
      ])
      return { ...provider, models }
    } catch {
      return { ...provider, models: [], failed: true, reason: timedOut ? 'timeout' : 'unavailable' }
    } finally { clearTimeout(timer) }
  }))
}

export function plannerModel(ctx, settings) {
  if (settings.plannerFollowDefault) return currentModel(ctx)
  const { plannerProvider: provider, plannerModel: model } = settings
  if (settings.plannerCompatible) {
    if (!model) return null
    try {
      const protocol = settings.plannerProtocol ?? 'chat'
      if (protocol === 'gemini' && !validGeminiModel(model)) return null
      const endpoint = endpointOf(settings.plannerEndpoint, protocol)
      return { provider: new URL(endpoint).host, model, endpoint, stream: settings.plannerStream, protocol }
    } catch { return null }
  }
  return provider && model ? { provider, model } : null
}

export async function checkPlannerModel(llm, selection, signal, verified) {
  if (!selection) throw new Error('请在设置中选择支持看图的 DSH 服务商和模型')
  if (selection.endpoint || typeof llm?.resolveModelInfo !== 'function') return
  let info
  try {
    info = await llm.resolveModelInfo(selection.provider, selection.model, signal)
  } catch {
    signal.throwIfAborted()
    throw new Error('无法获取所选模型的信息，请检查 DSH 中的服务商和模型配置')
  }
  if (Array.isArray(info?.inputModalities) && !info.inputModalities.includes('image') &&
      !(verified?.provider === selection.provider && verified.model === selection.model)) {
    throw new Error('DSH 标注此模型不支持图片输入。请在 Desktop Pilot 设置中测试看图能力，或切换模型。')
  }
}

// Provider messages can contain account identifiers, endpoints or API keys.
// Use only machine-readable failure codes for the diagnostic shown in the UI.
export function modelFailureHint(failure) {
  const code = String(failure?.code ?? '').toUpperCase()
  const status = Number(failure?.status ?? failure?.statusCode ?? code)
  if (['QUOTA', 'QUOTA_EXCEEDED', 'INSUFFICIENT_QUOTA'].includes(code) || status === 402) {
    return '当前模型额度不足，请检查服务商用量或切换模型'
  }
  if (['AUTH', 'UNAUTHORIZED', 'INVALID_API_KEY'].includes(code) || status === 401) {
    return '模型认证失败，请检查所选服务商的登录状态或 API Key'
  }
  if (status === 403 || code === 'FORBIDDEN') return '当前账户没有访问该模型的权限，请检查所选服务商和模型'
  if (status === 429 || code === 'RATE_LIMIT') return '模型请求受限，请稍后再试'
  if (code === 'MODEL_NOT_FOUND') return '找不到所选模型，请刷新模型目录并核对服务商和模型 ID'
  return ''
}

// Exercise the same attachment and provider path as a Planner turn without
// starting the helper, taking a screenshot or running any returned action.
export async function probeDsh(ctx, selection) {
  const started = performance.now()
  const signal = AbortSignal.timeout(20_000)
  // A proxy can report incomplete modalities. An explicit diagnostic may
  // send the synthetic test image even if the catalog says text only.
  const { frame, prompt, system, check } = visionChallenge()
  try {
    const attachment = await ctx.attachments.saveImage({
      data: frame.bytes, mediaType: frame.mime, name: 'desktop-pilot-test.png',
    })
    signal.throwIfAborted()
    let text = ''
    for await (const part of ctx.llm.stream({
      provider: selection.provider, model: selection.model, system, signal, maxTokens: 512,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image', attachment }] }],
    })) {
      signal.throwIfAborted()
      if (part.type === 'text-delta') text += part.text
      if (part.type === 'finish' && part.reason?.kind === 'error') throw part.reason.failure ?? new Error()
      if (text.length > 32_768 || (part.type === 'finish' &&
          ['aborted', 'length'].includes(part.reason?.kind))) throw new Error()
    }
    if (!text.trim()) throw new Error()
    return { ...check(text), dsh: true, elapsedMs: Math.round(performance.now() - started) }
  } catch (error) {
    throw new Error(signal.aborted ? 'DSH 模型测试超时' : modelFailureHint(error) || 'DSH 模型测试失败，请检查登录状态、额度和模型图片开关')
  }
}
