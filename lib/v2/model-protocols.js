export const PROTOCOLS = ['chat', 'responses', 'messages', 'gemini']

export function apiPath(protocol, path) {
  if (!PROTOCOLS.includes(protocol)) throw new Error('不支持的模型协议')
  const base = path.replace(/\/+$/, '') || (protocol === 'gemini' ? '/v1beta' : '/v1')
  const suffix = { chat: '/chat/completions', responses: '/responses', messages: '/messages', gemini: '' }[protocol]
  if (suffix && base.endsWith(suffix)) return base
  if (/\/(?:chat\/completions|messages|responses|models(?:\/.*)?)$/i.test(base)) {
    throw new Error('请填写与协议匹配的基础地址，无需添加模型 ID')
  }
  return base + suffix
}

export function validGeminiModel(value) {
  return typeof value === 'string' && /^(?:models\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
}

export function apiHeaders(protocol, key) {
  const headers = {}
  if (protocol === 'messages') headers['anthropic-version'] = '2023-06-01'
  if (key) {
    if (!/^[\x21-\x7e]{1,4096}$/.test(key)) throw new Error('请检查 API Key 是否包含空格或无效字符')
    if (protocol === 'gemini') headers['x-goog-api-key'] = key
    else if (protocol === 'messages') headers['x-api-key'] = key
    else headers.Authorization = 'Bearer ' + key
  }
  return headers
}

export function visionRequest(selection, endpoint, key, prompt, system, frame, maxTokens) {
  const { protocol = 'chat', stream, model } = selection
  const mime = frame.mime || 'image/jpeg'
  const data = Buffer.from(frame.bytes).toString('base64')
  const image = 'data:' + mime + ';base64,' + data
  const headers = { 'Content-Type': 'application/json', ...apiHeaders(protocol, key) }
  if (protocol === 'gemini') {
    if (!validGeminiModel(model)) throw new Error('Gemini 模型 ID 无效')
    const method = stream ? 'streamGenerateContent?alt=sse' : 'generateContent'
    const url = endpoint + '/models/' + model.replace(/^models\//, '') + ':' + method
    return { url, headers, body: {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }, { inlineData: { mimeType: mime, data } }] }],
      generationConfig: { maxOutputTokens: maxTokens },
    } }
  }
  if (protocol === 'messages') {
    return { url: endpoint, headers, body: {
      model, system, stream, max_tokens: maxTokens,
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: mime, data } },
        { type: 'text', text: prompt },
      ] }],
    } }
  }
  if (protocol === 'responses') {
    return { url: endpoint, headers, body: {
      model, instructions: system, stream, max_output_tokens: maxTokens, store: false,
      input: [{ role: 'user', content: [
        { type: 'input_text', text: prompt }, { type: 'input_image', image_url: image },
      ] }],
    } }
  }
  return { url: endpoint, headers, body: {
    model, stream, max_tokens: maxTokens,
    ...(stream && selection.includeUsage ? { stream_options: { include_usage: true } } : {}),
    messages: [{ role: 'system', content: system }, { role: 'user', content: [
      { type: 'text', text: prompt }, { type: 'image_url', image_url: { url: image } },
    ] }],
  } }
}

function blocks(content, type) {
  return Array.isArray(content) ? content.filter(item => item?.type === type).map(item => item.text).join('') : ''
}

// Only visible answer text is eligible for parsing. In particular, reasoning,
// tool arguments, citations and the full-text copy after deltas are excluded.
export function decodePacket(packet, protocol, state) {
  if (!packet || packet.error || packet.type === 'error') throw new Error('兼容接口报告错误，请检查模型和权限')
  const incomplete = () => { throw new Error('模型响应被拦截、截断或未完成') }
  let text
  if (protocol === 'responses') {
    const final = packet.type === 'response.completed' ? packet.response : packet
    if (['response.failed', 'response.incomplete'].includes(packet.type) ||
        ['failed', 'incomplete', 'cancelled'].includes(final?.status)) incomplete()
    if (packet.type === 'response.output_text.delta') text = packet.delta
    if (packet.type === 'response.completed' || Array.isArray(packet.output)) {
      state.finished = true
      if (!state.hasText && Array.isArray(final?.output)) {
        text = final.output.filter(item => item?.type === 'message').map(item => blocks(item.content, 'output_text')).join('')
      }
      state.usage = final?.usage
    }
  } else if (protocol === 'messages') {
    if (['max_tokens', 'refusal', 'model_context_window_exceeded'].includes(packet.delta?.stop_reason || packet.stop_reason)) incomplete()
    if (packet.type === 'content_block_delta' && packet.delta?.type === 'text_delta') text = packet.delta.text
    if (packet.type === 'content_block_start' && packet.content_block?.type === 'text') text = packet.content_block.text
    if (packet.type === 'message' || packet.type === 'message_stop') {
      state.finished = true
      text = blocks(packet.content, 'text')
    }
    const usage = packet.message?.usage ?? packet.usage
    if (usage) state.usage = { ...state.usage, ...usage }
  } else if (protocol === 'gemini') {
    const choice = packet.candidates?.[0]
    if (packet.promptFeedback?.blockReason || (choice?.finishReason && choice.finishReason !== 'STOP')) incomplete()
    if (choice?.finishReason) state.finished = true
    text = choice?.content?.parts?.filter(part => !part.thought && typeof part.text === 'string').map(part => part.text).join('')
    const usage = packet.usageMetadata
    if (usage) state.usage = { input_tokens: usage.promptTokenCount,
      output_tokens: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0), total_tokens: usage.totalTokenCount }
  } else {
    const choice = packet.choices?.[0]
    if (['length', 'content_filter'].includes(choice?.finish_reason)) incomplete()
    if (choice?.finish_reason) state.finished = true
    text = choice?.delta?.content ?? choice?.message?.content
    if (packet.usage) state.usage = { input_tokens: packet.usage.prompt_tokens,
      output_tokens: packet.usage.completion_tokens, total_tokens: packet.usage.total_tokens }
  }
  if (typeof text !== 'string' || !text) return ''
  state.hasText = true
  return text
}
