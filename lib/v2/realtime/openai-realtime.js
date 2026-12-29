/**
 * OpenAI Realtime provider (Realtime backend).
 *
 * One persistent WebSocket with server VAD, 24 kHz PCM input, screen frames
 * as still `input_image` conversation items, and function calling. Frames are
 * counted as separate image items in context, so old image items are deleted
 * (keep_images, default 2). Reconnects use the same session.update setup; the
 * OpenAI Realtime socket has no Gemini-style resumption handle.
 */
import { resamplePcm16 } from '../audio.js'
import { RealtimeProviderBase } from './provider-base.js'

export const DEFAULT_OPENAI_REALTIME_URL = 'wss://api.openai.com/v1/realtime'

function parseArgs(value) {
  if (value && typeof value === 'object') return value
  if (typeof value !== 'string' || !value) return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function normalizeOpenAIUsage(usage) {
  const input = usage?.input_token_details || {}
  const output = usage?.output_token_details || {}
  const normalized = {
    inputTokens: Number(usage?.input_tokens) || 0,
    outputTokens: Number(usage?.output_tokens) || 0,
    totalTokens: 0,
    inputTextTokens: Number(input.text_tokens) || 0,
    inputAudioTokens: Number(input.audio_tokens) || 0,
    inputImageTokens: Number(input.image_tokens) || 0,
    outputTextTokens: Number(output.text_tokens) || 0,
    outputAudioTokens: Number(output.audio_tokens) || 0,
  }
  if (!normalized.inputTokens) {
    normalized.inputTokens = normalized.inputTextTokens + normalized.inputAudioTokens + normalized.inputImageTokens
  }
  if (!normalized.outputTokens) {
    normalized.outputTokens = normalized.outputTextTokens + normalized.outputAudioTokens
  }
  normalized.totalTokens = normalized.inputTokens + normalized.outputTokens
  return normalized
}

export class OpenAIRealtimeProvider extends RealtimeProviderBase {
  constructor({
    apiKey,
    model = 'gpt-realtime-2.1',
    url = DEFAULT_OPENAI_REALTIME_URL,
    systemPrompt,
    tools = [],
    speak = false,
    silenceMs = 300,
    transcribeModel = 'gpt-4o-mini-transcribe',
    keepImages = 2,
    toolFinalTimeoutMs = 15_000,
    createSocket,
    logger = console,
    reconnect,
  } = {}) {
    super({
      apiKey,
      model,
      url,
      systemPrompt,
      tools,
      createSocket,
      headers: { Authorization: `Bearer ${apiKey}` },
      logger,
      reconnect,
      name: 'openai-realtime',
    })
    this.speak = Boolean(speak)
    this.silenceMs = silenceMs
    this.transcribeModel = transcribeModel
    this.keepImages = keepImages
    this.toolFinalTimeoutMs = toolFinalTimeoutMs
    this._toolTimer = null
    this._seenEvents = new Set()
    this._outputText = ''
    this._seenToolCalls = new Set()
    this._imageItems = []
    this._framesSent = 0
    this._frameSeq = 0
    this._readyEmitted = false
  }

  get audioRate() { return 24_000 }
  get maxFps() { return 0.5 }
  get supportsPartial() { return true }

  _url() {
    const url = new URL(this.url)
    if (!url.searchParams.has('model')) url.searchParams.set('model', this.model)
    return url.toString()
  }

  _setupMessage() {
    // A new WebSocket is a new conversation; image item ids from the old
    // socket are no longer valid.
    this._imageItems = []
    this._clearToolTimer()
    this._seenEvents.clear()
    this._inputId = null
    this._inputText = ''
    this._seenToolCalls = new Set()
    this._responseId = null
    this._responseInterrupted = false
    this._outputText = ''
    const input = {
      format: { type: 'audio/pcm', rate: 24_000 },
      turn_detection: {
        type: 'server_vad',
        silence_duration_ms: this.silenceMs,
        create_response: true,
        interrupt_response: true,
      },
    }
    if (this.transcribeModel) input.transcription = { model: this.transcribeModel }
    const session = {
      type: 'realtime',
      instructions: this.systemPrompt,
      output_modalities: this.speak ? ['audio'] : ['text'],
      audio: { input },
      tool_choice: 'auto',
    }
    if (this.tools.length) session.tools = this.tools.map(tool => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }))
    return { type: 'session.update', session }
  }

  _audioMessage(pcm) {
    return {
      type: 'input_audio_buffer.append',
      audio: resamplePcm16(pcm, 16_000, 24_000).toString('base64'),
    }
  }

  _frameMessage(frame) {
    const data = Buffer.isBuffer(frame.bytes) ? frame.bytes : Buffer.from(frame.bytes || [])
    const mime = frame.mime || 'image/jpeg'
    this._frameSeq += 1
    return {
      type: 'conversation.item.create',
      event_id: `desktop-pilot-frame-${this._frameSeq}`,
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_image', image_url: `data:${mime};base64,${data.toString('base64')}` }],
      },
    }
  }

  async sendFrame(frame) {
    const ok = await super.sendFrame(frame)
    if (ok) this._framesSent += 1
    return ok
  }

  async sendText(text) {
    this._sendObject({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: String(text ?? '') }],
      },
    })
    this._sendObject({ type: 'response.create' })
  }

  async sendToolResult(callId, name, result) {
    this._sendObject({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(result),
      },
    })
    this._sendObject({ type: 'response.create' })
  }

  _firstEvent(type, id) {
    if (!id) return true
    const key = type + ':' + id
    if (this._seenEvents.has(key)) return false
    this._seenEvents.add(key)
    if (this._seenEvents.size > 512) this._seenEvents.delete(this._seenEvents.values().next().value)
    return true
  }

  _clearToolTimer() {
    clearTimeout(this._toolTimer)
    this._toolTimer = null
  }

  _waitForFinal() {
    if (!this._responseId || this._toolTimer) return
    const id = this._responseId
    this._toolTimer = setTimeout(() => {
      if (id !== this._responseId || !this.connected || this._responseInterrupted) return
      this.interruptResponse()
      this._event({ type: 'interrupted' })
      this._event({ type: 'tool-timeout' })
    }, this.toolFinalTimeoutMs)
    this._toolTimer.unref?.()
  }

  _handleClose(code, reason) {
    this._clearToolTimer()
    super._handleClose(code, reason)
  }

  async close() {
    this._clearToolTimer()
    await super.close()
  }

  interruptResponse() {
    if (!this._responseId || this._responseInterrupted) return
    this._clearToolTimer()
    this._responseInterrupted = true
    // Never cancel a newer response if the original finished in transit.
    try { this._sendObject({ type: 'response.cancel', response_id: this._responseId }) }
    catch { /* Local suppression is independent of transport availability. */ }
  }

  _emitToolCall(callId, name, args) {
    if (!callId || !name) return
    if (this._seenToolCalls.has(callId)) return
    this._seenToolCalls.add(callId)
    this._event({ type: 'tool-call', id: String(callId), name: String(name), args: parseArgs(args) })
  }

  _pruneImages() {
    while (this._imageItems.length > this.keepImages) {
      const id = this._imageItems.shift()
      if (!id) continue
      try {
        this._sendObject({ type: 'conversation.item.delete', item_id: id })
      } catch { /* the next session will clear its own images */ }
    }
  }

  _handleServerMessage(message) {
    const type = String(message.type || '')
    if (type === 'session.updated') {
      this._readyEmitted = true
      this._markReady()
      return
    }
    if (type === 'session.created') {
      // Wait for session.updated (our session.update) before declaring ready;
      // the session.created event may belong to the default empty session.
      return
    }
    if (type === 'error') {
      const error = message.error || {}
      const text = error.message || `OpenAI Realtime error ${error.code || ''}`.trim()
      if (!this.connected) this._failReady(new Error(text))
      this._event({ type: 'error', message: text, code: error.code })
      return
    }
    if (type === 'input_audio_buffer.speech_started') {
      if (!this._firstEvent('speech', message.item_id)) return
      this._inputId = message.item_id
      this._inputText = ''
      this._clearToolTimer()
      if (this._responseId) this._responseInterrupted = true
      this._event({ type: 'speech-start' })
      return
    }
    if (type === 'input_audio_buffer.speech_stopped') {
      this._event({ type: 'speech-end' })
      return
    }
    if (type === 'conversation.item.input_audio_transcription.delta') {
      if (message.item_id && this._inputId && this._inputId !== message.item_id) return
      if (message.item_id && this._seenEvents.has('transcript:' + message.item_id)) return
      if (typeof message.delta === 'string') {
        this._inputText = (this._inputText || '') + message.delta
        this._event({ type: 'input-transcript', text: this._inputText, final: false })
      }
      return
    }
    if (type === 'conversation.item.input_audio_transcription.completed') {
      if (message.item_id && this._inputId && this._inputId !== message.item_id) return
      if (!this._firstEvent('transcript', message.item_id)) return
      this._inputText = ''
      this._event({ type: 'input-transcript', text: message.transcript || '', final: true })
      return
    }
    if (type === 'response.created') {
      if (!message.response?.id) return
      if (!this._firstEvent('start', message.response?.id)) return
      this._clearToolTimer()
      this._responseId = message.response?.id || null
      this._lastFinal = null
      this._pendingReply = []
      this._responseInterrupted = false
      this._outputText = ''
      this._event({ type: 'turn-start' })
      return
    }
    // response.done repeats all tool calls. Count usage even for interrupted
    // turns, but never replay their actions or finalize the newer transcript.
    if (type === 'response.done') {
      if (!this._firstEvent('done', message.response?.id)) return
      this._firstEvent('start', message.response?.id)
      const usage = normalizeOpenAIUsage(message.response?.usage)
      if (usage.totalTokens) this._event({ type: 'usage', usage })
    }
    if (type.startsWith('response.')) {
      const id = message.response_id || message.response?.id
      if ((id || this._responseId) && id !== this._responseId) return
      if (this._responseInterrupted && type !== 'response.done') return
      this._toolTimer?.refresh()
    }
    if (type === 'response.output_text.delta' || type === 'response.text.delta' ||
        type === 'response.audio_transcript.delta' || type === 'response.output_audio_transcript.delta') {
      if (typeof message.delta === 'string') {
        this._outputText += message.delta
        this._event({ type: 'output-transcript', text: message.delta, final: false })
      }
      return
    }
    if (type === 'response.output_text.done' || type === 'response.text.done' ||
        type === 'response.audio_transcript.done' || type === 'response.output_audio_transcript.done') {
      const text = message.text ?? message.transcript ?? this._outputText
      if (text && text !== this._lastFinal) {
        this._lastFinal = text
        // Text completion is not turn completion. A cancelled response must
        // never enter a local speech queue or become a final answer.
        if (this._responseId) this._pendingReply.push(text)
      }
      this._outputText = ''
      return
    }
    if (type === 'response.output_audio.delta' || type === 'response.audio.delta') {
      if (typeof message.delta === 'string' && message.delta) {
        this._event({ type: 'audio-output', data: Buffer.from(message.delta, 'base64'), mimeType: 'audio/pcm' })
      }
      return
    }
    if (type === 'response.function_call_arguments.done') {
      // Arguments may also finish on a cancelled response. Only the final
      // successful response can authorize dispatch, even for partial tools.
      this._waitForFinal()
      return
    }
    if (type === 'response.output_item.done') {
      const item = message.item
      if (item?.type === 'function_call' && (!item.status || item.status === 'completed')) {
        this._waitForFinal()
      }
      return
    }
    if (type === 'response.done') {
      this._clearToolTimer()
      const response = message.response || {}
      if (!this._responseId) return
      if (!this._responseInterrupted && response.status === 'completed') {
        for (const item of response.output || []) {
          if (item.type === 'function_call' && (!item.status || item.status === 'completed')) {
            this._emitToolCall(item.call_id || item.id, item.name, item.arguments)
          }
        }
        if (this._outputText && this._outputText !== this._lastFinal) this._pendingReply.push(this._outputText)
        const reply = this._pendingReply.join('')
        if (reply) this._event({ type: 'output-transcript', text: reply, final: true })
      } else if (!this._responseInterrupted) {
        this._event({ type: 'interrupted' })
      }
      this._pendingReply = []
      this._responseId = null
      this._outputText = ''
      this._event({ type: 'turn-complete' })
      return
    }
    if (type === 'conversation.item.created') {
      const item = message.item
      if (item?.content?.some(part => part.type === 'input_image')) {
        if (item.id) this._imageItems.push(item.id)
        this._pruneImages()
      }
      return
    }
    if (type === 'conversation.item.deleted') {
      const id = message.item_id
      if (id) this._imageItems = this._imageItems.filter(itemId => itemId !== id)
      return
    }
  }
}

export function createOpenAIRealtimeProvider(options) {
  return new OpenAIRealtimeProvider(options)
}
