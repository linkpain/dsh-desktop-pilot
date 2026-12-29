/**
 * Desktop Pilot v2 — minimal RFC 6455 WebSocket client.
 *
 * Node 24 ships a WHATWG WebSocket client, but the global client cannot send
 * custom handshake headers. OpenAI Realtime needs `Authorization: Bearer`, so
 * this small client handles the upgrade itself and reuses the same frame
 * primitives as the browser-facing server.
 */
import { EventEmitter } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import net from 'node:net'
import tls from 'node:tls'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const OP_CONTINUATION = 0x0
const OP_TEXT = 0x1
const OP_BINARY = 0x2
const OP_CLOSE = 0x8
const OP_PING = 0x9
const OP_PONG = 0xA

export class WebSocketClient extends EventEmitter {
  constructor(url, { headers = {}, timeoutMs = 15_000, maxPayload = 16_000_000 } = {}) {
    super()
    this.url = new URL(url)
    this.headers = { ...headers }
    this.timeoutMs = timeoutMs
    this.maxPayload = maxPayload
    this.socket = null
    this.open = false
    this.buffer = Buffer.alloc(0)
    this.fragments = []
    this.fragmentOpcode = null
    this.fragmentBytes = 0
    this.closeCode = 1006
    this.closeReason = ''
    this._closed = false
    this._connectPromise = null
    this._resolveConnect = null
    this._rejectConnect = null
    this._timer = null
    this._key = null
    this._handshakeDone = false
    this._closing = false
  }

  connect() {
    if (this._connectPromise) return this._connectPromise
    this._connectPromise = new Promise((resolve, reject) => {
      this._resolveConnect = resolve
      this._rejectConnect = reject
      const url = this.url
      const isTls = url.protocol === 'wss:'
      if (url.protocol !== 'ws:' && !isTls) {
        this._abort(new Error(`不支持的 WebSocket 协议：${url.protocol}`))
        return
      }
      const port = Number(url.port || (isTls ? 443 : 80))
      const host = url.hostname
      const socket = isTls
        ? tls.connect({ host, port, servername: host })
        : net.connect({ host, port })
      this.socket = socket
      socket.setNoDelay?.(true)
      this._timer = setTimeout(() => {
        this._abort(new Error(`WebSocket 连接超时（${host}:${port}）`))
      }, this.timeoutMs)
      this._timer.unref?.()
      socket.once(isTls ? 'secureConnect' : 'connect', () => {
        try {
          this._key = randomBytes(16).toString('base64')
          const path = `${url.pathname || '/'}${url.search || ''}`
          const lines = [
            `GET ${path} HTTP/1.1`,
            `Host: ${url.host}`,
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Key: ${this._key}`,
            'Sec-WebSocket-Version: 13',
          ]
          for (const [name, value] of Object.entries(this.headers)) {
            if (value !== undefined && value !== null) lines.push(`${name}: ${value}`)
          }
          lines.push('', '')
          socket.write(lines.join('\r\n'))
        } catch (error) {
          this._abort(error)
        }
      })
      socket.on('data', chunk => this._onData(chunk))
      socket.on('error', error => this._abort(error))
      socket.on('close', () => this._onSocketClose())
    })
    return this._connectPromise
  }

  _onData(chunk) {
    if (this._closed) return
    if (!this._handshakeDone) {
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
      const end = this.buffer.indexOf('\r\n\r\n')
      if (end < 0) {
        if (this.buffer.length > 64 * 1024) this._abort(new Error('WebSocket 握手响应过大'))
        return
      }
      const head = this.buffer.subarray(0, end).toString('latin1')
      const rest = this.buffer.subarray(end + 4)
      this.buffer = Buffer.alloc(0)
      const lines = head.split('\r\n')
      const status = lines.shift() || ''
      if (!/^HTTP\/1\.1 101\b/.test(status)) {
        this._abort(new Error(`WebSocket 握手失败：${status.slice(0, 140)}`))
        return
      }
      const headers = {}
      for (const line of lines) {
        const at = line.indexOf(':')
        if (at > 0) headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim()
      }
      const expected = createHash('sha1').update(this._key + GUID).digest('base64')
      if (headers['sec-websocket-accept'] !== expected) {
        this._abort(new Error('WebSocket 握手校验失败'))
        return
      }
      this._handshakeDone = true
      this.open = true
      clearTimeout(this._timer)
      const resolve = this._resolveConnect
      this._resolveConnect = null
      this._rejectConnect = null
      this.emit('open')
      resolve?.()
      if (rest.length) this._onData(rest)
      return
    }
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    while (this.open) {
      if (!this._parseFrame()) break
    }
  }

  _parseFrame() {
    const buffer = this.buffer
    if (buffer.length < 2) return false
    const first = buffer[0]
    const second = buffer[1]
    const fin = (first & 0x80) !== 0
    const rsv = first & 0x70
    const opcode = first & 0x0f
    const masked = (second & 0x80) !== 0
    let length = second & 0x7f
    let offset = 2
    if (rsv !== 0) { this._abort(new Error('WebSocket 帧使用了不支持的 RSV 位')); return false }
    if (masked) { this._abort(new Error('服务端 WebSocket 帧不应带掩码')); return false }
    if (length === 126) {
      if (buffer.length < offset + 2) return false
      length = buffer.readUInt16BE(offset)
      offset += 2
    } else if (length === 127) {
      if (buffer.length < offset + 8) return false
      const big = buffer.readBigUInt64BE(offset)
      offset += 8
      if (big > BigInt(this.maxPayload)) { this._abort(new Error('WebSocket 消息过大')); return false }
      length = Number(big)
    }
    if (offset + length > buffer.length) return false
    if (length > this.maxPayload) { this._abort(new Error('WebSocket 消息过大')); return false }
    const payload = Buffer.from(buffer.subarray(offset, offset + length))
    this.buffer = buffer.subarray(offset + length)
    this._handleFrame(fin, opcode, payload)
    return this.open
  }

  _handleFrame(fin, opcode, payload) {
    if (opcode === OP_CLOSE) {
      if (payload.length >= 2) {
        this.closeCode = payload.readUInt16BE(0)
        this.closeReason = payload.subarray(2).toString('utf8')
      } else {
        this.closeCode = 1000
      }
      if (!this._closing) {
        this._writeFrame(OP_CLOSE, payload.subarray(0, Math.min(payload.length, 125)))
        this._closing = true
      }
      this.open = false
      try { this.socket.end() } catch { /* ignore */ }
      return
    }
    if (opcode === OP_PING || opcode === OP_PONG) {
      if (!fin || payload.length > 125) { this._abort(new Error('WebSocket 控制帧无效')); return }
      if (opcode === OP_PING) this._writeFrame(OP_PONG, payload)
      return
    }
    if (opcode === OP_TEXT || opcode === OP_BINARY) {
      if (this.fragmentOpcode !== null) { this._abort(new Error('WebSocket 分片异常')); return }
      if (fin) this._deliver(opcode, payload)
      else {
        this.fragmentOpcode = opcode
        this.fragments = [payload]
        this.fragmentBytes = payload.length
      }
      return
    }
    if (opcode === OP_CONTINUATION) {
      if (this.fragmentOpcode === null) { this._abort(new Error('WebSocket 分片异常')); return }
      this.fragmentBytes += payload.length
      if (this.fragmentBytes > this.maxPayload) { this._abort(new Error('WebSocket 消息过大')); return }
      this.fragments.push(payload)
      if (fin) {
        const combined = Buffer.concat(this.fragments, this.fragmentBytes)
        const type = this.fragmentOpcode
        this.fragments = []
        this.fragmentBytes = 0
        this.fragmentOpcode = null
        this._deliver(type, combined)
      }
      return
    }
    this._abort(new Error(`不支持的 WebSocket opcode：${opcode}`))
  }

  _deliver(opcode, payload) {
    if (opcode === OP_TEXT) this.emit('message', payload.toString('utf8'), false)
    else this.emit('message', payload, true)
  }

  _writeFrame(opcode, payload) {
    if (!this.socket || (!this.open && opcode !== OP_CLOSE)) return false
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8')
    const mask = randomBytes(4)
    const masked = Buffer.allocUnsafe(data.length)
    for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i & 3]
    let header
    if (data.length < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | data.length])
    } else if (data.length < 65536) {
      header = Buffer.alloc(4)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | 126
      header.writeUInt16BE(data.length, 2)
    } else {
      header = Buffer.alloc(10)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | 127
      header.writeBigUInt64BE(BigInt(data.length), 2)
    }
    try {
      this.socket.write(Buffer.concat([header, mask, masked]))
      return true
    } catch (error) {
      this._abort(error)
      return false
    }
  }

  sendText(text) {
    return this._writeFrame(OP_TEXT, String(text ?? ''))
  }

  get bufferedBytes() {
    return this.socket?.writableLength ?? 0
  }

  sendJson(value) {
    return this.sendText(JSON.stringify(value))
  }

  sendBinary(data) {
    return this._writeFrame(OP_BINARY, Buffer.isBuffer(data) ? data : Buffer.from(data))
  }

  close(code = 1000, reason = '') {
    if (this._closed) return
    if (!this._closing) {
      this._closing = true
      const reasonBytes = Buffer.from(String(reason || ''), 'utf8').subarray(0, 123)
      const payload = Buffer.allocUnsafe(2 + reasonBytes.length)
      payload.writeUInt16BE(Number(code) || 1000, 0)
      reasonBytes.copy(payload, 2)
      this._writeFrame(OP_CLOSE, payload)
    }
    this.open = false
    try { this.socket?.end() } catch { /* ignore */ }
    const timer = setTimeout(() => { try { this.socket?.destroy() } catch { /* ignore */ } }, 500)
    timer.unref?.()
  }

  _abort(error) {
    if (this._closed) return
    clearTimeout(this._timer)
    if (this._rejectConnect) {
      const reject = this._rejectConnect
      this._rejectConnect = null
      this._resolveConnect = null
      reject(error)
    }
    if (this.listenerCount('error') > 0) this.emit('error', error)
    try { this.socket?.destroy() } catch { /* ignore */ }
    this._onSocketClose()
  }

  _onSocketClose() {
    if (this._closed) return
    this._closed = true
    this.open = false
    clearTimeout(this._timer)
    if (this._rejectConnect) {
      const reject = this._rejectConnect
      this._rejectConnect = null
      this._resolveConnect = null
      reject(new Error('WebSocket 在连接完成前关闭'))
    }
    this.emit('close', this.closeCode, this.closeReason)
  }
}
