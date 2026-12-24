import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { acceptWebSocketUpgrade } from '../lib/v2/ws-server.js'

function openSocket(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const timer = setTimeout(() => reject(new Error('WebSocket open timeout')), 4000)
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(socket) }, { once: true })
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('WebSocket open failed')) }, { once: true })
  })
}

function nextMessage(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket message timeout')), 4000)
    socket.addEventListener('message', event => {
      clearTimeout(timer)
      try { resolve(JSON.parse(String(event.data))) } catch (error) { reject(error) }
    }, { once: true })
  })
}

test('minimal WebSocket server completes the handshake and exchanges JSON events', async t => {
  assert.equal(typeof globalThis.WebSocket, 'function', 'Node built-in WebSocket client is available')
  const connections = new Set()
  const server = http.createServer((req, res) => { res.writeHead(404); res.end() })
  server.on('upgrade', (req, socket, head) => {
    const connection = acceptWebSocketUpgrade(req, socket, head)
    if (!connection) return
    connections.add(connection)
    connection.on('close', () => connections.delete(connection))
    connection.on('message', (text, isBinary) => {
      if (isBinary) return
      let message
      try { message = JSON.parse(text) } catch { connection.sendJson({ type: 'error' }); return }
      connection.sendJson({ type: 'echo', id: 'e1', data: message })
      if (message.type === 'bye') connection.close(1000, 'done')
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    for (const connection of connections) connection.close(1000, 'test end')
    await new Promise(resolve => server.close(resolve))
  })
  const port = server.address().port
  const client = await openSocket(`ws://127.0.0.1:${port}/api/dsh-desktop-pilot/stream`)
  client.send(JSON.stringify({ type: 'session.create', data: { platform: 'windows' } }))
  const echo = await nextMessage(client)
  assert.deepEqual(echo, { type: 'echo', id: 'e1', data: { type: 'session.create', data: { platform: 'windows' } } })
  client.send(JSON.stringify({ type: 'input.text', data: { text: '打开设置' } }))
  const second = await nextMessage(client)
  assert.equal(second.data.data.text, '打开设置')
  client.close()
})

test('WebSocket server rejects an upgrade request without a WebSocket key', () => {
  let response = ''
  const socket = {
    write(chunk) { response += chunk },
    destroy() { this.destroyed = true },
    setNoDelay() {},
    on() {},
  }
  const result = acceptWebSocketUpgrade({ method: 'GET', headers: { upgrade: 'websocket' } }, socket, Buffer.alloc(0))
  assert.equal(result, null)
  assert.match(response, /^HTTP\/1\.1 400 Bad Request/)
  assert.equal(socket.destroyed, true)
})
