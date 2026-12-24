/**
 * Desktop Pilot v2 — minimal RFC 6455 WebSocket server.
 *
 * DSH's webServer.registerUpgrade gives the plugin an authenticated upgrade
 * route, but Node ships no server-side WebSocket implementation. This module
 * implements just enough for the HUD event stream: text/binary messages,
 * fragmentation, ping/pong and close. No extension negotiation.
 */
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const DEFAULT_MAX_PAYLOAD = 1_000_000

const OP_CONTINUATION = 0x0
const OP_TEXT = 0x1
const OP_BINARY = 0x2
const OP_CLOSE = 0x8
const OP_PING = 0x9
const OP_PONG = 0xA

export class WebSocketConnection extends EventEmitter {
  constructor(socket, { maxPayload = DEFAULT_MAX_PAYLOAD } = {}) {
    super()
    this.socket = socket
    this.maxPayload = Math.max(1024, Number(maxPayload) || DEFAULT_MAX_PAYLOAD)
    this.buffer = Buffer.alloc(0)
    this.fragments = []
    this.fragmentBytes = 0
    this.fragmentOpcode = null
    this.open = true
    this.closeCode = 1006
    this.closeReason = ''
    this._closed = false
    this._closing = false
    socket.setNoDelay?.(true)
    socket.on('data', chunk => this._onData(chunk))
    socket.on('close', () => this._onSocketClose())
    socket.on('end', () => this._onSocketClose())
    socket.on('error', error => {
      if (this.listenerCount('error') > 0) this.emit('error', error)
      this._onSocketClose()
    })
  }

  get readyState() {
    return this.open ? 1 : 3
  }

  _onData(chunk) {
    if (!this.open) return
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    while (this.open) {
      if (!this._parseOne()) return
    }
  }

  _parseOne() {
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
    if (rsv !== 0) { this._fail(1002, 'RSV bits are not supported'); return false }
    if (!masked) { this._fail(1002, 'Client frames must be masked'); return false }
    if (length === 126) {
      if (buffer.length < offset + 2) return false
      length = buffer.readUInt16BE(offset)
      offset += 2
    } else if (length === 127) {
      if (buffer.length < offset + 8) return false
      const big = buffer.readBigUInt64BE(offset)
      offset += 8
      if (big > BigInt(this.maxPayload)) { this._fail(1009, 'Message is too big'); return false }
      length = Number(big)
    }
    if (offset + 4 + length > buffer.length) return false
    if (length > this.maxPayload) { this._fail(1009, 'Message is too big'); return false }
    const mask = buffer.subarray(offset, offset + 4)
    offset += 4
    const payload = Buffer.allocUnsafe(length)
    for (let i = 0; i < length; i++) payload[i] = buffer[offset + i] ^ mask[i & 3]
    this.buffer = buffer.subarray(offset + length)
    this._handleFrame(fin, opcode, payload)
    return this.open
  }

  _handleFrame(fin, opcode, payload) {
    if (opcode === OP_CLOSE) {
      if (!fin || payload.length > 125) { this._fail(1002, 'Invalid close frame'); return }
      if (payload.length >= 2) {
        this.closeCode = payload.readUInt16BE(0)
        this.closeReason = payload.subarray(2).toString('utf8')
      } else {
        this.closeCode = 1000
      }
      if (!this._closing) {
        this._writeFrame(OP_CLOSE, payload.subarray(0, Math.min(payload.length, 125)))
      }
      this.open = false
      this._closing = true
      try { this.socket.end() } catch { /* ignore */ }
      this._onSocketClose()
      return
    }
    if (opcode === OP_PING || opcode === OP_PONG) {
      if (!fin || payload.length > 125) { this._fail(1002, 'Invalid control frame'); return }
      if (opcode === OP_PING) this._writeFrame(OP_PONG, payload)
      return
    }
    if (opcode === OP_TEXT || opcode === OP_BINARY) {
      if (this.fragmentOpcode !== null) { this._fail(1002, 'Unexpected data frame during fragmentation'); return }
      if (fin) {
        this._deliver(opcode, payload)
      } else {
        this.fragmentOpcode = opcode
        this.fragments = [payload]
        this.fragmentBytes = payload.length
      }
      return
    }
    if (opcode === OP_CONTINUATION) {
      if (this.fragmentOpcode === null) { this._fail(1002, 'Unexpected continuation frame'); return }
      this.fragmentBytes += payload.length
      if (this.fragmentBytes > this.maxPayload) { this._fail(1009, 'Message is too big'); return }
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
    this._fail(1002, 'Unsupported opcode')
  }

  _deliver(opcode, payload) {
    if (opcode === OP_TEXT) {
      this.emit('message', payload.toString('utf8'), false)
    } else {
      this.emit('message', payload, true)
    }
  }

  _writeFrame(opcode, payload) {
    if (!this.open && opcode !== OP_CLOSE) return false
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8')
    let header
    if (data.length < 126) {
      header = Buffer.from([0x80 | opcode, data.length])
    } else if (data.length < 65536) {
      header = Buffer.alloc(4)
      header[0] = 0x80 | opcode
      header[1] = 126
      header.writeUInt16BE(data.length, 2)
    } else {
      header = Buffer.alloc(10)
      header[0] = 0x80 | opcode
      header[1] = 127
      header.writeBigUInt64BE(BigInt(data.length), 2)
    }
    try {
      this.socket.write(Buffer.concat([header, data]))
      return true
    } catch {
      this._onSocketClose()
      return false
    }
  }

  sendText(text) {
    return this._writeFrame(OP_TEXT, String(text ?? ''))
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
    try { this.socket.end() } catch { /* ignore */ }
    const timer = setTimeout(() => { try { this.socket.destroy() } catch { /* ignore */ } }, 500)
    timer.unref?.()
  }

  _fail(code, reason) {
    try { this.close(code, reason) } catch { /* ignore */ }
    try { this.socket.destroy() } catch { /* ignore */ }
  }

  _onSocketClose() {
    if (this._closed) return
    this._closed = true
    this.open = false
    this.emit('close', this.closeCode, this.closeReason)
  }
}

function sameOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return true
  const host = req.headers.host
  if (!host) return false
  try {
    return new URL(String(origin)).host.toLowerCase() === String(host).toLowerCase()
  } catch {
    return false
  }
}

/**
 * Complete the WebSocket handshake for an upgraded DSH route.
 * Returns a WebSocketConnection, or null after writing an HTTP rejection.
 */
export function acceptWebSocketUpgrade(req, socket, head, { maxPayload, checkOrigin = true } = {}) {
  const reject = (status, reason, extraHeaders = '') => {
    try {
      socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n${extraHeaders}\r\n`)
    } catch { /* ignore */ }
    try { socket.destroy() } catch { /* ignore */ }
    return null
  }
  if (req.method !== 'GET') return reject(405, 'Method Not Allowed', 'Allow: GET\r\n')
  if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket') return reject(400, 'Bad Request')
  const key = req.headers['sec-websocket-key']
  if (typeof key !== 'string' || key.trim() === '') return reject(400, 'Bad Request')
  const version = req.headers['sec-websocket-version']
  if (version !== undefined && String(version) !== '13') return reject(426, 'Upgrade Required', 'Sec-WebSocket-Version: 13\r\n')
  if (checkOrigin && !sameOrigin(req)) return reject(403, 'Forbidden')
  const accept = createHash('sha1').update(key + GUID).digest('base64')
  try {
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n'))
  } catch {
    try { socket.destroy() } catch { /* ignore */ }
    return null
  }
  const connection = new WebSocketConnection(socket, { maxPayload })
  if (head && head.length) connection._onData(head)
  return connection
}
