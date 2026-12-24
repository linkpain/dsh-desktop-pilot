import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { acceptWebSocketUpgrade } from '../lib/v2/ws-server.js'
import { WebSocketClient } from '../lib/v2/ws-client.js'

function waitFor(predicate, { timeout = 3000, message = 'condition not met' } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      try {
        if (predicate()) { clearInterval(timer); resolve() }
        else if (Date.now() - started > timeout) { clearInterval(timer); reject(new Error(message)) }
      } catch (error) { clearInterval(timer); reject(error) }
    }, 10)
  })
}

test('Realtime WebSocket client performs the upgrade with custom headers and exchanges messages', async () => {
  let receivedAuth = ''
  let receivedUrl = ''
  const connections = new Set()
  const server = http.createServer((req, res) => { res.writeHead(404); res.end() })
  server.on('upgrade', (req, socket, head) => {
    receivedAuth = req.headers.authorization || ''
    receivedUrl = req.url || ''
    const connection = acceptWebSocketUpgrade(req, socket, head)
    if (!connection) return
    connections.add(connection)
    connection.on('close', () => connections.delete(connection))
    connection.on('message', (data, isBinary) => {
      if (isBinary) connection.sendBinary(data)
      else {
        let message
        try { message = JSON.parse(data) } catch { connection.sendJson({ type: 'error' }); return }
        connection.sendJson({ type: 'echo', message })
      }
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const client = new WebSocketClient(`ws://127.0.0.1:${port}/api/realtime?x=1`, {
    headers: { Authorization: 'Bearer test-token', 'OpenAI-Beta': 'realtime=v1' },
  })
  const messages = []
  client.on('message', (data, isBinary) => messages.push({ data, isBinary }))
  try {
    await client.connect()
    assert.equal(client.open, true)
    assert.equal(receivedAuth, 'Bearer test-token')
    assert.equal(receivedUrl, '/api/realtime?x=1')
    client.sendJson({ type: 'hello' })
    await waitFor(() => messages.length === 1, { message: 'no JSON echo' })
    assert.deepEqual(JSON.parse(messages[0].data), { type: 'echo', message: { type: 'hello' } })
    assert.equal(messages[0].isBinary, false)

    const binary = Buffer.from([1, 2, 3, 4, 255])
    client.sendBinary(binary)
    await waitFor(() => messages.length === 2, { message: 'no binary echo' })
    assert.equal(messages[1].isBinary, true)
    assert.deepEqual(Buffer.from(messages[1].data), binary)
  } finally {
    try { client.close() } catch { /* ignore */ }
    for (const connection of connections) connection.close(1000, 'test end')
    await new Promise(resolve => server.close(resolve))
  }
})
