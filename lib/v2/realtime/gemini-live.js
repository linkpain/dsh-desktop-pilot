/**
 * Gemini Live provider (Realtime backend).
 *
 * WebSocket endpoint: BidiGenerateContent. Audio and JPEG screen frames go in
 * through realtimeInput.audio/video; function calls come back as toolCall and
 * are answered with toolResponse. The setup requests built-in context window
 * compression and session resumption; the shared provider base reconnects
 * with the latest resumption handle.
 */
import { RealtimeProviderBase } from './provider-base.js'

export const DEFAULT_GEMINI_LIVE_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'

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

export function normalizeGeminiUsage(meta) {
  const usage = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    inputAudioTokens: 0,
    inputImageTokens: 0,
    outputAudioTokens: 0,
  }
  if (!meta || typeof meta !== 'object') return usage
  for (const detail of meta.promptTokensDetails || []) {
    const count = Number(detail.tokenCount) || 0
    usage.inputTokens += count
    const modality = String(detail.modality || '').toUpperCase()
    if (modality === 'AUDIO') usage.inputAudioTokens += count
    else if (modality === 'IMAGE' || modality === 'VIDEO') usage.inputImageTokens += count
  }
  if (!(meta.promptTokensDetails || []).length) usage.inputTokens = Number(meta.promptTokenCount) || 0
  for (const detail of meta.responseTokensDetails || []) {
    const count = Number(detail.tokenCount) || 0
    usage.outputTokens += count
    if (String(detail.modality || '').toUpperCase() === 'AUDIO') usage.outputAudioTokens += count
  }
  if (!(meta.responseTokensDetails || []).length) usage.outputTokens = Number(meta.responseTokenCount) || 0
  usage.outputTokens += Number(meta.thoughtsTokenCount) || 0
  usage.totalTokens = usage.inputTokens + usage.outputTokens
  return usage
}

export class GeminiLiveProvider extends RealtimeProviderBase {
  constructor({
    apiKey,
    model = 'gemini-live-1',
    url = DEFAULT_GEMINI_LIVE_URL,
    systemPrompt,
    tools = [],
    speak = false,
    silenceMs = 300,
    createSocket,
    logger = console,
    reconnect,
    mediaResolution = 'MEDIA_RESOLUTION_LOW',
    thinkingLevel,
  } = {}) {
    super({
      apiKey,
      model: String(model || 'gemini-live-1').replace(/^models\//, ''),
      url,
      systemPrompt,
      tools,
      createSocket,
      logger,
      reconnect,
      name: 'gemini-live',
    })
    this.speak = Boolean(speak)
    this.silenceMs = silenceMs
    this.mediaResolution = mediaResolution
    this.thinkingLevel = thinkingLevel
    this._setupComplete = false
    this._outputText = ''
    this._outputTranscriptionText = ''
    this._framesSent = 0
    this._turnIndex = 0
    this._inputText = ''
  }

  get audioRate() { return 16_000 }
  get maxFps() { return 1 }
  get supportsPartial() { return true }

  _url() {
    const url = new URL(this.url)
    if (!url.searchParams.has('key')) url.searchParams.set('key', this.apiKey)
    return url.toString()
  }

  _setupMessage() {
    this._outputText = ''
    this._outputTranscriptionText = ''
    const setup = {
      model: `models/${this.model}`,
      systemInstruction: { parts: [{ text: this.systemPrompt }] },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: { slidingWindow: {} },
    }
    if (this.tools.length) setup.tools = [{ functionDeclarations: this.tools }]
    setup.generationConfig = { responseModalities: this.speak ? ['AUDIO'] : ['TEXT'] }
    if (this.mediaResolution) setup.generationConfig.mediaResolution = this.mediaResolution
    if (this.thinkingLevel) setup.generationConfig.thinkingConfig = { thinkingLevel: this.thinkingLevel }
    setup.sessionResumption = this._resumeHandle ? { handle: this._resumeHandle } : {}
    return { setup }
  }

  _audioMessage(pcm) {
    return {
      realtimeInput: {
        audio: {
          mimeType: 'audio/pcm;rate=16000',
          data: Buffer.from(pcm).toString('base64'),
        },
      },
    }
  }

  _frameMessage(frame) {
    const data = Buffer.isBuffer(frame.bytes) ? frame.bytes : Buffer.from(frame.bytes || [])
    return {
      realtimeInput: {
        video: {
          mimeType: frame.mime || 'image/jpeg',
          data: data.toString('base64'),
        },
      },
    }
  }

  async sendFrame(frame) {
    const ok = await super.sendFrame(frame)
    if (ok) this._framesSent += 1
    return ok
  }

  _textMessage(text) {
    return {
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: String(text ?? '') }] }],
        turnComplete: true,
      },
    }
  }

  _toolResultMessage(callId, name, result) {
    return {
      toolResponse: {
        functionResponses: [{ id: callId, name, response: result }],
      },
    }
  }

  _handleServerMessage(message) {
    if (message.setupComplete) {
      this._setupComplete = true
      this._markReady()
      return
    }
    if (message.error) {
      const error = message.error
      const text = typeof error === 'string' ? error : (error.message || `Gemini Live error ${error.code ?? error.status ?? ''}`.trim())
      if (!this.connected) this._failReady(new Error(text))
      this._event({ type: 'error', message: text, code: error.code ?? error.status })
      return
    }
    if (message.sessionResumptionUpdate) {
      const update = message.sessionResumptionUpdate
      if (typeof update.newHandle === 'string' && update.newHandle) this._resumeHandle = update.newHandle
      return
    }
    if (message.goAway) {
      this._event({ type: 'go-away', timeLeft: message.goAway.timeLeft })
      const socket = this.socket
      const timer = setTimeout(() => {
        if (socket && socket === this.socket && this.connected) {
          try { socket.close(1000, 'goAway') } catch { /* ignore */ }
        }
      }, 1000)
      timer.unref?.()
      return
    }
    const content = message.serverContent
    // An interrupted packet may also carry residual output from the old turn.
    if (content?.interrupted) {
      this._inputText = ''
      this._event({ type: 'interrupted' })
      this._outputText = ''
      this._outputTranscriptionText = ''
    }
    if (message.toolCall && !content?.interrupted) {
      for (const call of message.toolCall.functionCalls || []) {
        const args = parseArgs(call.args)
        this._event({
          type: 'tool-call',
          id: String(call.id || ''),
          name: String(call.name || ''),
          args,
        })
      }
    }
    if (message.toolCallCancellation) {
      this._event({ type: 'tool-cancel', ids: (message.toolCallCancellation.ids || []).map(String) })
    }
    if (message.usageMetadata) {
      const usage = normalizeGeminiUsage(message.usageMetadata)
      this._event({ type: 'usage', usage })
    }
    if (content) {
      if (content.inputTranscription) {
        const transcript = content.inputTranscription
        // Some gateways send cumulative snapshots, others send fragments.
        const part = typeof transcript.text === 'string' ? transcript.text : ''
        const previous = this._inputText
        this._inputText = (part.startsWith(previous) ? part : previous + part).slice(0, 2000)
        if (this._inputText && (transcript.finished || previous !== this._inputText)) {
          this._event({ type: 'input-transcript', text: this._inputText, final: Boolean(transcript.finished) })
        }
        if (transcript.finished) this._inputText = ''
      }
      if (content.outputTranscription && !content.interrupted) {
        const transcript = content.outputTranscription
        if (typeof transcript.text === 'string') {
          this._outputTranscriptionText += transcript.text
          this._event({ type: 'output-transcript', text: transcript.text, final: Boolean(transcript.finished) })
        }
      }
      for (const part of content.interrupted ? [] : content.modelTurn?.parts || []) {
        if (typeof part.text === 'string' && part.text) {
          this._outputText += part.text
          this._event({ type: 'output-transcript', text: part.text, final: false })
        }
        if (part.inlineData?.data) {
          const data = Buffer.from(part.inlineData.data, 'base64')
          const mime = part.inlineData.mimeType || ''
          if (mime.startsWith('audio/')) this._event({ type: 'audio-output', data, mimeType: mime })
        }
      }
      if (content.turnComplete) {
        if (this._inputText) {
          this._event({ type: 'input-transcript', text: this._inputText, final: true })
          this._inputText = ''
        }
        const text = this._outputTranscriptionText || this._outputText
        if (text) this._event({ type: 'output-transcript', text, final: true })
        this._outputText = ''
        this._outputTranscriptionText = ''
        this._turnIndex += 1
        this._event({ type: 'turn-complete', turn: this._turnIndex })
      }
    }
  }
}

export function createGeminiLiveProvider(options) {
  return new GeminiLiveProvider(options)
}
