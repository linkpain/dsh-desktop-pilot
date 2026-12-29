/**
 * Shared lifecycle for Realtime providers: WebSocket setup, readiness,
 * reconnects, and raw send helpers. Provider-specific message shapes live in
 * gemini-live.js / openai-realtime.js.
 */
import { EventEmitter } from 'node:events'
import { WebSocketClient } from '../ws-client.js'

export class RealtimeProviderBase extends EventEmitter {
  constructor({
    apiKey,
    model,
    url,
    systemPrompt,
    tools = [],
    createSocket,
    headers = {},
    logger = console,
    reconnect = {},
    readyTimeoutMs = 30_000,
    name = 'realtime',
  }) {
    super()
    if (!apiKey) throw new Error(`${name} 缺少 API Key`)
    this.apiKey = apiKey
    this.model = model
    this.url = url
    this.systemPrompt = systemPrompt
    this.tools = tools
    this.createSocket = createSocket ?? ((target, options) => new WebSocketClient(target, options))
    this.extraHeaders = headers
    this.logger = logger
    this.maxReconnects = reconnect.maxReconnects ?? 5
    this.reconnectDelayMs = reconnect.reconnectDelayMs ?? 1000
    this.readyTimeoutMs = readyTimeoutMs
    this.name = name
    this.socket = null
    this.connected = false
    this.closed = false
    this._hasConnected = false
    this._reconnectAttempts = 0
    this._reconnectTimer = null
    this._ready = null
    this._readyResolve = null
    this._readyReject = null
    this._readyTimer = null
    this._connectPromise = null
    this._manualClose = false
    this._resumeHandle = null
  }

  _url() { return this.url }
  _headers() { return { ...this.extraHeaders } }
  _setupMessage() { throw new Error('Realtime provider 未实现 _setupMessage') }
  _handleServerMessage(_message) {}
  _audioMessage(_pcm) { return null }
  _frameMessage(_frame) { return null }
  _textMessage(_text) { return null }
  _toolResultMessage(_callId, _name, _result) { return null }

  _event(event) {
    this.emit('event', event)
  }

  _createSocket() {
    return this.createSocket(this._url(), { headers: this._headers() })
  }

  _clearReadyTimer() {
    if (this._readyTimer) { clearTimeout(this._readyTimer); this._readyTimer = null }
  }

  _failReady(error) {
    this._clearReadyTimer()
    const reject = this._readyReject
    this._ready = null
    this._readyResolve = null
    this._readyReject = null
    reject?.(error)
  }

  _markReady() {
    if (!this._ready) return
    this._clearReadyTimer()
    const resolve = this._readyResolve
    this._ready = null
    this._readyResolve = null
    this._readyReject = null
    resolve?.()
  }

  async connect() {
    if (this.connected) return
    if (this._connectPromise) return this._connectPromise
    this._manualClose = false
    this.closed = false
    this._connectPromise = this._openSocket().finally(() => { this._connectPromise = null })
    return this._connectPromise
  }

  async _openSocket() {
    if (this.closed || this._manualClose) throw new Error('Realtime provider 已关闭')
    const socket = this._createSocket()
    this.socket = socket
    this.connected = false
    this._ready = new Promise((resolve, reject) => {
      this._readyResolve = resolve
      this._readyReject = reject
    })
    this._readyTimer = setTimeout(() => {
      this._failReady(new Error(`${this.name} 连接就绪超时`))
    }, this.readyTimeoutMs)
    this._readyTimer.unref?.()
    socket.on('message', (data, isBinary) => {
      if (isBinary || socket !== this.socket || this.closed) return
      this._handleRaw(data)
    })
    socket.on('close', (code, reason) => {
      if (socket !== this.socket) return
      this.socket = null
      this._handleClose(code, reason)
    })
    socket.on('error', error => {
      if (socket !== this.socket || this.closed) return
      this._event({ type: 'error', message: error?.message || String(error) })
      this._failReady(error)
    })
    try {
      // Observe readiness immediately. Stop can reject it during the handshake.
      await Promise.all([this._ready, socket.connect().then(() => {
        if (socket !== this.socket || this.closed) throw new Error('Realtime provider 已关闭')
        socket.sendJson(this._setupMessage())
      })])
    } catch (error) {
      if (socket === this.socket) this._failReady(error)
      throw error
    }
    if (socket !== this.socket || this.closed) throw new Error('Realtime provider 已关闭')
    const reconnected = this._hasConnected
    this._hasConnected = true
    this.connected = true
    this._reconnectAttempts = 0
    this._event({
      type: 'ready',
      provider: this.name,
      model: this.model,
      reconnected,
      resumed: this._resumeHandle != null,
    })
  }

  _handleRaw(raw) {
    let message
    try { message = JSON.parse(String(raw)) } catch { return }
    try {
      this._handleServerMessage(message)
    } catch (error) {
      this._event({ type: 'error', message: error?.message || String(error) })
    }
  }

  _handleClose(code, reason) {
    this.connected = false
    this._failReady(new Error(`Realtime WebSocket 已关闭（code=${code ?? 'null'}）`))
    if (this._manualClose || this.closed) {
      this._event({ type: 'closed', code, reason: reason || '', manual: true })
      return
    }
    if (this._hasConnected) this._scheduleReconnect()
    else this._event({ type: 'closed', code, reason: reason || '' })
  }

  _scheduleReconnect() {
    if (this.closed || this._manualClose || this._reconnectTimer) return
    if (this._reconnectAttempts >= this.maxReconnects) {
      this._event({ type: 'closed', code: 1006, reason: 'reconnect-exhausted' })
      return
    }
    this._reconnectAttempts += 1
    const attempt = this._reconnectAttempts
    this._event({ type: 'reconnecting', attempt })
    const delay = Math.min(30_000, this.reconnectDelayMs * 2 ** (attempt - 1))
    this._reconnectTimer = setTimeout(async () => {
      this._reconnectTimer = null
      if (this.closed || this._manualClose) return
      try {
        await this._openSocket()
      } catch {
        this.connected = false
        if (!this.closed && !this._manualClose) this._scheduleReconnect()
      }
    }, delay)
    this._reconnectTimer.unref?.()
  }

  _sendObject(payload) {
    if (!this.socket || !this.connected) throw new Error(`${this.name} 尚未连接`)
    this.socket.sendJson(payload)
  }

  async sendAudio(pcm) {
    // Bound pending microphone audio on a stalled connection. The queue may
    // include a video frame, so use a wider threshold for desktop sessions.
    const limit = this.tools?.length ? 2 * 1024 * 1024 : 128 * 1024
    if (this.socket?.bufferedBytes > limit) throw Object.assign(new Error('实时语音发送积压，请检查网络后重新连接'), { code: 'AUDIO_BACKLOG' })
    const payload = this._audioMessage(pcm)
    if (payload) this._sendObject(payload)
  }

  async sendFrame(frame) {
    const payload = this._frameMessage(frame)
    if (!payload) return false
    this._sendObject(payload)
    return true
  }

  async sendText(text) {
    const payload = this._textMessage(text)
    if (payload) this._sendObject(payload)
  }

  async sendToolResult(callId, name, result) {
    const payload = this._toolResultMessage(callId, name, result)
    if (payload) this._sendObject(payload)
  }

  async close() {
    this._manualClose = true
    this.closed = true
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer)
      this._reconnectTimer = null
    }
    this._failReady(new Error('Realtime provider 已关闭'))
    this.connected = false
    const socket = this.socket
    this.socket = null
    try { socket?.close(1000, 'closed') } catch { /* ignore */ }
  }

  onEvent(listener) {
    this.on('event', listener)
    return () => this.off('event', listener)
  }
}
