import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { inflateSync } from 'node:zlib'
import { compatibleStream, credentialName, endpointOf, probeCompatible } from '../lib/v2/compatible.js'

const endpoint = 'https://vision.example/v1/chat/completions'
const selection = { endpoint, model: 'fixture', stream: true }
const args = { ctx: {}, selection, signal: new AbortController().signal, prompt: 'test', system: 'test',
  frame: { mime: 'image/jpeg', bytes: new Uint8Array([1, 2]) } }

async function collect(fetchImpl) {
  const result = []
  for await (const chunk of compatibleStream({ ...args, fetchImpl })) result.push(chunk)
  return result
}

test('endpoint normalization requires HTTPS or loopback and isolates dedicated keys', () => {
  assert.equal(endpointOf('https://vision.example'), endpoint)
  assert.equal(endpointOf('https://vision.example/v1/'), endpoint)
  assert.equal(endpointOf('http://[::1]:3000/v1'), 'http://[::1]:3000/v1/chat/completions')
  assert.equal(credentialName(endpoint), credentialName('https://vision.example/v1'))
  assert.notEqual(credentialName(endpoint), credentialName('https://vision.example/other'))
  for (const bad of ['file:///a', 'http://public.example/', 'http://localhost.example/v1',
    'https://foo:bar@example.org', endpoint + '?key=test', endpoint + '#secret', '']) {
    assert.throws(() => endpointOf(bad), /HTTPS/)
  }
})

test('SSE handles split UTF-8, CRLF, usage, comments and [DONE]', async () => {
  const value = ': greeting\r\n\r\ndata: {"choices":[{"delta":{"content":"观察"}}]}\r\n\r\n' +
    'data: {"usage":{"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}}\n\ndata: [DONE]\n\n'
  const chunks = await collect(async (url, init) => {
    assert.equal(url, endpoint)
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, undefined)
    assert.equal(JSON.parse(init.body).messages[1].content[1].image_url.url, 'data:image/jpeg;base64,AQI=')
    return new Response(new ReadableStream({
      start(controller) {
        for (const byte of Buffer.from(value)) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    }), { headers: { 'Content-Type': 'text/event-stream; charset=UTF-8' } })
  })
  assert.deepEqual(chunks.map(c => c.type), ['text-delta', 'usage', 'finish'])
  assert.equal(chunks[0].text, '观察')
  assert.equal(chunks[1].usage.totalTokens, 6)
})

test('errors do not echo remote payloads, partial streams fail closed', async () => {
  const secret = 'do-not-echo'
  await assert.rejects(collect(async () => new Response(secret, { status: 401 })), error =>
    error.status === 401 && !error.message.includes(secret))
  await assert.rejects(collect(async () => Response.json({ error: { message: secret } })), /兼容接口报告错误/)
  await assert.rejects(collect(async () => new Response('data: {"choices":[]}\n\n',
    { headers: { 'content-type': 'text/event-stream' } })), { code: 'ECONNRESET' })
})

test('probe sends a real test PNG and endpoint-specific key to local HTTP, never reads desktop', async t => {
  let seen
  const server = createServer(async (req, res) => {
    let s = ''
    for await (const chunk of req) s += chunk
    const body = JSON.parse(s)
    const png = Buffer.from(body.messages[1].content[1].image_url.url.split(',')[1], 'base64')
    const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))
    assert.equal(png.readUInt32BE(16), 384)
    const names = { '255,0,0': 'red', '0,255,0': 'green', '0,0,255': 'blue',
      '255,255,0': 'yellow', '255,255,255': 'white', '0,0,0': 'black' }
    const colors = [48, 144, 240, 336].map(x => names[pixels.subarray(1 + x * 3, 4 + x * 3).join(',')])
    assert.equal(new Set(colors).size, 4)
    seen = { key: req.headers.authorization, path: req.url, stream: body.stream }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ colors }) } }] }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const local = 'http://127.0.0.1:' + server.address().port + '/v1'
  const ctx = { credentials: { resolve: ref => ref === credentialName(local) ? 'fixture-key' : null } }
  const result = await probeCompatible(ctx, { ...selection, endpoint: local, stream: false })
  assert.equal(result.matched, true)
  assert.equal(result.sse, false)
  assert.equal(result.json, true)
  assert.equal(result.image, true)
  assert.deepEqual(seen, { key: 'Bearer fixture-key', path: '/v1/chat/completions', stream: false })
})


const answer = '{"action":"finish","summary":"OK"}'
const usage = { input_tokens: 4, output_tokens: 2 }
const output = [{ type: 'message', content: [{ type: 'output_text', text: answer }] }]
const protocolFixtures = {
  responses: {
    path: '/v1/responses', auth: 'Authorization', value: 'Bearer fixture',
    image: body => body.input[0].content[1].image_url,
    json: { output, usage, status: 'completed' },
    packets: [
      { type: 'response.reasoning_text.delta', delta: 'hidden' },
      { type: 'response.output_text.delta', delta: answer },
      { type: 'response.completed', response: { status: 'completed', output, usage } },
    ],
  },
  messages: {
    path: '/v1/messages', auth: 'x-api-key', value: 'fixture',
    image: body => body.messages[0].content[0].source.data,
    json: { type: 'message', content: [{ type: 'thinking', text: 'hidden' }, { type: 'text', text: answer }], usage },
    packets: [
      { type: 'message_start', message: { usage: { input_tokens: 4, output_tokens: 1 } } },
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hidden' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: answer } },
      { type: 'message_delta', usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ],
  },
  gemini: {
    path: '/v1beta', auth: 'x-goog-api-key', value: 'fixture',
    image: body => body.contents[0].parts[1].inlineData.data,
    json: { candidates: [{ content: { parts: [{ thought: true, text: 'hidden' }, { text: answer }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 } },
  },
}

for (const [protocol, spec] of Object.entries(protocolFixtures)) {
  for (const stream of [true, false]) {
    test(protocol + ' uses its own endpoint, auth, image and visible text only (' + (stream ? 'SSE' : 'JSON') + ')', async () => {
      const endpoint = endpointOf('https://test.example', protocol)
      assert.equal(endpoint, 'https://test.example' + spec.path)
      const ctx = { credentials: { resolve: name => name === credentialName(endpoint, protocol) ? 'fixture' : '' } }
      const result = []
      const fetchImpl = async (url, init) => {
        const suffix = protocol !== 'gemini' ? '' : stream ? '/models/fixture:streamGenerateContent?alt=sse' : '/models/fixture:generateContent'
        assert.equal(url, endpoint + suffix)
        assert.equal(init.headers[spec.auth], spec.value)
        const body = JSON.parse(init.body)
        assert.ok(spec.image(body).endsWith('AQI='))
        if (protocol === 'responses') assert.equal(body.store, false)
        if (protocol === 'messages') assert.equal(init.headers['anthropic-version'], '2023-06-01')
        if (!stream) return Response.json(spec.json)
        return new Response((spec.packets || [spec.json]).map(p => 'data: ' + JSON.stringify(p) + '\n\n').join(''),
          { headers: { 'Content-Type': 'text/event-stream' } })
      }
      for await (const c of compatibleStream({ ...args, selection: { ...selection, endpoint, protocol, stream }, ctx, fetchImpl })) result.push(c)
      assert.deepEqual(result.map(c => c.type), ['text-delta', 'usage', 'finish'])
      assert.equal(result[0].text, answer)
      assert.deepEqual(result[1].usage, { inputTokens: 4, outputTokens: 2, totalTokens: 6 })
    })
  }
}

test('native protocols reject mismatched URLs, model path injection and incomplete results', async () => {
  assert.throws(() => endpointOf('https://test.example/v1/messages', 'responses'))
  assert.throws(() => endpointOf('https://test.example/v1', 'other'))
  for (const [protocol, packet] of [
    ['gemini', { candidates: [{ finishReason: 'SAFETY' }] }],
    ['responses', { type: 'response.incomplete' }],
    ['messages', { type: 'message_delta', delta: { stop_reason: 'max_tokens' } }],
  ]) {
    const endpoint = endpointOf('https://test.example', protocol)
    const stream = compatibleStream({ ...args, selection: { ...selection, endpoint, protocol }, fetchImpl: async () => Response.json(packet) })
    await assert.rejects(stream.next(), /未完成/)
  }
  const stream = compatibleStream({ ...args, selection: { model: '../other?key=secret', endpoint: 'https://test.example', protocol: 'gemini' },
    fetchImpl: () => assert.fail('no request') })
  await assert.rejects(stream.next(), /模型 ID/)
})

test('local catalogs stay on the same loopback origin and never imply vision from a name', async () => {
  const { listCompatibleModels } = await import('../lib/v2/model-catalog.js')
  for (const [port, path] of [[11434, '/api/tags'], [1234, '/api/v0/models']]) {
    const base = 'http://127.0.0.1:' + port
    const calls = []
    const result = await listCompatibleModels({}, { endpoint: base }, async (url, init) => {
      calls.push(url)
      assert.equal(init.redirect, 'error')
      return calls.length === 1 ? new Response('', { status: 404 }) :
        Response.json(port === 11434 ? { models: [{ name: 'vision:7b' }] } : { data: [{ id: 'vision:7b' }] })
    })
    assert.deepEqual(calls, [base + '/v1/models', base + path])
    assert.equal(result.models[0].id, 'vision:7b')
    assert.equal(result.models[0].image, null)
  }
})

test('streaming usage request is opt-in and omitted from non-streaming or non-chat payloads', async () => {
  const { visionRequest } = await import('../lib/v2/model-protocols.js')
  for (const [protocol, stream, includeUsage, expected] of [
    ['chat', true, true, true], ['chat', true, false, false],
    ['chat', false, true, false], ['responses', true, true, false],
  ]) {
    const req = visionRequest({ ...selection, protocol, stream, includeUsage }, endpoint, '', 'test', 'test', args.frame, 200)
    assert.equal(req.body.stream_options?.include_usage === true, expected)
  }
})

test('DONE delivers immediately, ignores trailing data and bounds keep-alive cleanup', async()=>{
  for (const hang of [false,true]){
    let cancelled=false,stream
    const result=await collect(async()=>{
      stream=new ReadableStream({
        start(c){
          c.enqueue(Buffer.from('data: [DONE]\n\n'))
          if(!hang){
            c.enqueue(Buffer.from('data: unexpected\n\n'))
            c.close()
          }
        },
        cancel(){cancelled=true}
      })
      return new Response(stream,{headers:{'content-type':'text/event-stream'}})
    })
    assert.deepEqual(result.map(c=>c.type),['finish'])
    await new Promise(resolve=>setTimeout(resolve,120))
    assert.equal(stream.locked,false)
    assert.equal(cancelled,hang)
  }
})
