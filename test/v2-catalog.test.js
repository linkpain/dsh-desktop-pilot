import test from 'node:test'
import assert from 'node:assert/strict'
import { listCompatibleModels, providerPresets } from '../lib/v2/model-catalog.js'
import { credentialName, probeCompatible } from '../lib/v2/compatible.js'
import { listModelGroups, probeDsh, checkPlannerModel } from '../lib/v2/dsh-models.js'
import { inflateSync } from 'node:zlib'

const endpoint = 'https://service.example/api/v1'
const key = 'synthetic-private-key'
const ctx = { credentials: { resolve: () => key } }

test('DSH catalogs preserve duplicate model IDs across routes and isolate failed and stalled adapters', async () => {
  const llm = {
    listProviders: () => ['a', 'broken', 'b', 'stalled'].map(id => ({ id, name: id.toUpperCase(), token: key })),
    listModels: provider => {
      if (provider === 'broken') throw new Error(key)
      if (provider === 'stalled') return new Promise(() => {})
      return [{ id: 'same', provider, name: 'Visible · x1', secret: key, inputModalities: provider === 'a' ? ['text'] : undefined }]
    },
  }
  const groups = await listModelGroups(llm, 10)
  assert.deepEqual(groups.map(g => [g.id, g.models.length, !!g.failed]), [
    ['a', 1, false], ['broken', 0, true], ['b', 1, false], ['stalled', 0, true],
  ])
  assert.equal(groups[0].models[0].image, false)
  assert.equal(groups[1].reason, 'unavailable')
  assert.equal(groups[3].reason, 'timeout')
  assert.equal(groups[2].models[0].image, null)
  assert.ok(!JSON.stringify(groups).includes(key))
})

test('configurable providers are a metadata-only fallback when the live directory is still empty', async () => {
  const llm = {
    listProviders: () => [],
    listConfigurableProviders: () => [{ provider: 'alt', displayName: 'Alternative', settingsPath: [key] }],
    listModels: id => [{ provider: id, id: 'only', name: 'Only', token: key }],
  }
  assert.deepEqual(await listModelGroups(llm), [{
    id: 'alt', name: 'Alternative', models: [{ id: 'only', name: 'Only', image: null }],
  }])
  llm.listProviders = () => [{ id: 'active' }]
  assert.deepEqual((await listModelGroups(llm)).map(p => p.id), ['active'])
})

test('a verified image probe applies only to that exact provider and model', async () => {
  const selection = { provider: 'one', model: 'shared' }
  const textOnly = { resolveModelInfo: () => ({ inputModalities: ['text'] }) }
  const signal = new AbortController().signal
  await checkPlannerModel(textOnly, selection, signal, selection)
  for (const verified of [null, { provider: 'two', model: 'shared' }, { provider: 'one', model: 'other' }]) {
    await assert.rejects(checkPlannerModel(textOnly, selection, signal, verified), /不支持图片/)
  }
})

test('presets normalize without exposing keys or including deployment-specific model IDs', () => {
  assert.equal(providerPresets.length, 10)
  assert.equal(new Set(providerPresets.map(p => p.id)).size, providerPresets.length)
  for (const p of providerPresets) {
    assert.deepEqual(Object.keys(p).sort(), ['endpoint', 'id', 'name', 'normalized', 'protocol'])
    assert.equal(credentialName(p.endpoint, p.protocol), credentialName(p.normalized, p.protocol))
  }
})

for (const protocol of ['chat', 'responses', 'messages', 'gemini']) {
  test(protocol + ' retrieves paginated models using the exact inference key scope', async () => {
    const suffix = { chat: '/chat/completions', responses: '/responses', messages: '/messages', gemini: '' }[protocol]
    const ref = credentialName(endpoint, protocol)
    const session = { credentials: { resolve: name => name === ref ? key : '' } }
    let pages = 0
    const result = await listCompatibleModels(session, { endpoint: endpoint + suffix, protocol }, async (url, init) => {
      assert.equal(init.method, 'GET')
      assert.equal(init.redirect, 'error')
      assert.equal(init.body, undefined)
      assert.equal(init.signal.aborted, false)
      const param = protocol === 'gemini' ? 'pageToken' : protocol === 'messages' ? 'after_id' : 'after'
      assert.equal(url, endpoint + '/models' + (pages++ ? '?' + param + '=a%2Fb' : ''))
      if (protocol === 'messages') {
        assert.equal(init.headers['anthropic-version'], '2023-06-01')
        assert.equal(init.headers['x-api-key'], key)
      } else if (protocol === 'gemini') assert.equal(init.headers['x-goog-api-key'], key)
      else assert.equal(init.headers.Authorization, 'Bearer ' + key)
      if (protocol === 'gemini') return Response.json(pages === 1 ? {
        models: [{ name: 'models/embed', supportedGenerationMethods: ['embedContent'] },
          { name: 'models/vision-name-only', displayName: 'Unknown' }], nextPageToken: 'a/b',
      } : { models: [{ name: 'models/img', inputModalities: ['image'], supportedGenerationMethods: ['generateContent'] }] })
      return Response.json(pages === 1 ? { data: [
        { id: 'vision-name-only', display_name: 'Unknown', internal: key }, { id: key },
        { id: 'invalid\nid' }, { id: 'text', input_modalities: ['text'] },
      ], has_more: true, last_id: 'a/b' } : { data: [
        { id: 'img', architecture: { input_modalities: ['text', 'image'] } }, { id: 'img' },
      ] })
    })
    assert.equal(result.truncated, false)
    assert.equal(pages, 2)
    assert.doesNotMatch(JSON.stringify(result), /synthetic-private-key/)
    assert.deepEqual(result.models, [
      { id: 'img', name: protocol === 'gemini' ? 'models/img' : 'img', image: true },
      { id: 'vision-name-only', name: 'Unknown', image: null },
      ...(protocol === 'gemini' ? [] : [{ id: 'text', name: 'text', image: false }]),
    ])
  })
}

test('catalog requests do not follow cursor URLs, leak errors or accept unlimited data', async () => {
  const route = { endpoint }
  for (const response of [new Response(key, { status: 401 }), new Response(key),
    Response.json({ error: key }), new Response('a'.repeat(8_000_001))]) {
    await assert.rejects(listCompatibleModels(ctx, route, async () => response), e =>
      e.message.includes('手动填写') && !e.message.includes(key))
  }
  let count = 0
  const result = await listCompatibleModels({}, route, async url => {
    assert.equal(new URL(url).origin, new URL(endpoint).origin)
    count++
    return Response.json({ data: [], has_more: true, last_id: 'https://invalid.example/' })
  })
  assert.equal(count, 2)
  assert.equal(result.truncated, true)
  await assert.rejects(listCompatibleModels({}, { endpoint: 'http://not-local.example' }), /HTTPS/)
  const capped = await listCompatibleModels({}, route, async () =>
    Response.json({ data: Array.from({ length: 1001 }, (_, id) => ({ id: 'm' + id })) }))
  assert.equal(capped.models.length, 1000)
  assert.equal(capped.truncated, true)
})

test('probe distinguishes missing JSON, wrong order and observed SSE without returning the raw response', async () => {
  const route = { endpoint, model: 'sample', stream: true }
  const a = await probeCompatible({}, route, async () => Response.json({ choices: [{ message: { content: key } }] }))
  assert.equal(a.image, null)
  assert.equal(a.json, false)
  assert.equal(a.sse, false)
  assert.equal(a.streamRequested, true)
  assert.ok(!JSON.stringify(a).includes(key))
  const data = JSON.stringify({ choices: [{ delta: { content: '{"colors":["a","b","c","d"]}' } }] })
  const b = await probeCompatible({}, route, async () => new Response('data: ' + data + '\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }))
  assert.equal(b.sse, true)
  assert.equal(b.image, false)
  assert.equal(b.json, true)
  assert.equal(b.matched, false)
  assert.ok(b.elapsedMs >= 0)
})

test('DSH vision probe sends a synthetic attachment and never executes the response', async () => {
  let colors
  const host = {
    attachments: { saveImage({ data, name, mediaType }) {
      assert.equal(name, 'desktop-pilot-test.png')
      assert.equal(mediaType, 'image/png')
      const pixels = inflateSync(data.subarray(41, 41 + data.readUInt32BE(33)))
      const table = ['black', 'blue', 'green', null, 'red', null, 'yellow', 'white']
      colors = [48, 144, 240, 336].map(x => table[pixels.subarray(1 + x * 3, 4 + x * 3).reduce((n, v) => n * 2 + Number(v > 0), 0)])
      return { id: 'synthetic' }
    } },
    llm: { async *stream(input) {
      assert.equal(input.provider, 'local')
      assert.equal(input.model, 'fixture')
      assert.equal(input.messages[0].content[1].attachment.id, 'synthetic')
      assert.equal(input.tools, undefined)
      yield { type: 'text-delta', text: JSON.stringify({ colors }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } },
  }
  const result = await probeDsh(host, { provider: 'local', model: 'fixture' })
  assert.equal(result.dsh, true)
  assert.equal(result.matched, true)
})

test('DSH probe distinguishes auth, quota, throttling and missing models without leaking errors', async () => {
  for (const [failure, message] of [[{ code: 'AUTH' }, /认证失败/], [{ status: 429 }, /请求受限/],
    [{ code: 'QUOTA' }, /额度不足/], [{ code: 'MODEL_NOT_FOUND' }, /刷新模型目录/],
    [{ status: 403 }, /没有访问/], [{ code: 'unknown' }, /模型测试失败/]]) {
    const host = {
      attachments: { saveImage: () => ({ id: 'fake' }) },
      llm: { async *stream() {
        yield { type: 'finish', reason: { kind: 'error', failure: { ...failure, message: 'private details' } } }
      } },
    }
    await assert.rejects(probeDsh(host, { provider: 'local', model: 'x' }), e =>
      message.test(e.message) && !e.message.includes('private details'))
  }
})
