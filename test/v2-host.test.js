import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

function createResponse() {
  return {
    status: 0,
    headers: {},
    headersSent: false,
    body: '',
    setHeader(key, value) { this.headers[key.toLowerCase()] = value },
    writeHead(status, headers) {
      this.status = status
      this.headersSent = true
      for (const [key, value] of Object.entries(headers || {})) this.headers[key.toLowerCase()] = value
    },
    end(body = '') { this.body += body },
  }
}

function request(method, body) {
  return {
    method,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body))
    },
  }
}

function createHost() {
  const routes = new Map()
  const upgrades = new Map()
  const disposers = []
  const secrets = new Map()
  const credentials = {
    async resolve(ref) { return secrets.has(ref) ? { value: secrets.get(ref), source: 'stored' } : undefined },
    async describe(ref) {
      const configured = secrets.has(ref)
      return { configured, source: configured ? 'stored' : undefined, writable: true, ...(configured ? { masked: 'sk-t…7890' } : {}) }
    },
    async set(ref, value) { secrets.set(ref, value) },
    async unset(ref) { secrets.delete(ref) },
  }
  const ctx = {
    effect(setup) {
      const disposer = setup()
      if (typeof disposer === 'function') disposers.push(disposer)
    },
    get(name) { return name === 'credentials' ? credentials : undefined },
    webServer: {
      register(route) { routes.set(route.path, route); return () => routes.delete(route.path) },
      registerUpgrade(route) { upgrades.set(route.path, route); return () => upgrades.delete(route.path) },
    },
  }
  return { ctx, routes, upgrades, disposers, credentials, secrets }
}

test('DSH catalog returns only model metadata, validates IDs and resets consent on a route change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dp-catalog-'))
  const host = createHost()
  host.ctx.agentDefaultModel = { currentSelection: () => ({ provider: 'a', model: 'v', token: 'hidden' }) }
  host.ctx.llm = {
    listProviders: () => [{ id: 'a', name: 'Local', key: 'hidden' }],
    async listModels() {
      return [
        { provider: 'a', id: 'v', inputModalities: ['text', 'image'], secret: 'hidden' },
        { provider: 'a', id: 't', inputModalities: ['text'] },
        { provider: 'a', id: 'u' },
        { provider: 'b', id: 'wrong' },
      ]
    },
  }
  apply(host.ctx, { env: {}, settingsPath: join(dir, 'settings.json'), usagePath: join(dir, 'usage.json') })
  async function call(path, body, status = 200) {
    const route = host.routes.get('/api/dsh-desktop-pilot/' + path)
    assert.equal(route.auth, 'required')
    const response = createResponse()
    await route.handler(request(body ? 'POST' : 'GET', body), response)
    assert.equal(response.status, status)
    assert.doesNotMatch(response.body, /hidden/)
    return JSON.parse(response.body)
  }
  try {
    const initial = await call('settings')
    assert.equal(initial.providerPresets.length, 10)
    const probe = { dsh: true, provider: 'a', model: 'v' }
    await call('probe', { ...probe, model: 'not-in-directory' }, 400)
    await call('probe', { ...probe, followDefault: true, model: 'u' }, 409)
    await call('probe', { ...probe, provider: 'unknown' }, 400)
    host.ctx.attachments = { saveImage: () => ({ id: 'synthetic' }) }
    host.ctx.llm.stream = async function* () {
      yield { type: 'text-delta', text: 'hidden' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    assert.equal((await call('probe', probe)).json, false)
    assert.equal((await call('probe', { ...probe, model: 't' })).matched, false)
    assert.equal((await call('probe', { ...probe, followDefault: true })).dsh, true)
    assert.deepEqual(initial.defaultPlanner, { provider: 'a', model: 'v' })
    assert.deepEqual(initial.plannerProviders, [{ id: 'a', name: 'Local' }])
    await call('models', { provider: 'missing' }, 400)
    const result = await call('models', { provider: 'a' })
    assert.deepEqual(result.models.map(m => [m.id, m.image]), [['v', true], ['t', false], ['u', null]])
    const directory = await call('models', { all: true })
    assert.deepEqual(directory.groups, [{ id: 'a', name: 'Local', models: result.models }])
    assert.deepEqual(directory.current, initial.defaultPlanner)
    const byGet = await call('models')
    assert.deepEqual(byGet.providers, directory.groups)
    assert.deepEqual(byGet.current, directory.current)
    host.ctx.llm.listModels = async () => { throw new Error('hidden') }
    await call('models', { provider: 'a' }, 502)
    await call('settings', { plannerFollowDefault: false }, 400)
    await call('settings', { streamingConsent: true })
    const custom = await call('settings', { plannerFollowDefault: false, plannerProvider: 'a', plannerModel: 'manual' })
    assert.equal(custom.settings.streamingConsent, false)
    assert.equal(custom.settings.plannerModel, 'manual')
    delete host.ctx.llm.listProviders
    assert.deepEqual((await call('settings')).plannerProviders, [])
  } finally {
    for (const dispose of host.disposers.reverse()) await dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('M5 host settings, credential and usage routes integrate without exposing secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dp-host-'))
  const settingsPath = join(dir, 'settings.json')
  const usagePath = join(dir, 'usage.json')
  const host = createHost()
  apply(host.ctx, {
    settingsPath,
    usagePath,
    env: {},
    logger: { warn() {} },
    realtimeConfig: { backend: 'off', available: false },
  })
  try {
    const settingsRoute = host.routes.get('/api/dsh-desktop-pilot/settings')
    let res = createResponse()
    await settingsRoute.handler(request('GET'), res)
    assert.equal(res.status, 200)
    const initial = JSON.parse(res.body)
    assert.equal(initial.settings.brainMode, 'native')
    assert.deepEqual(initial.schema.brainModes, ['native', 'planner'])
    assert.equal(initial.settings.mode, 'background')
    assert.equal(initial.credentials.gemini.configured, false)
    assert.equal(JSON.stringify(initial).includes('sk-t'), false)

    res = createResponse()
    await settingsRoute.handler(request('POST', {
      settings: { mode: 'guide', targetFps: 0, sessionLimitMinutes: 20 },
    }), res)
    assert.equal(res.status, 200)
    assert.equal(JSON.parse(res.body).settings.mode, 'guide')
    assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).mode, 'guide')

    res = createResponse()
    await settingsRoute.handler(request('POST', { settings: { apiKey: 'secret-value-123456' } }), res)
    assert.equal(res.status, 400)
    assert.match(JSON.parse(res.body).error, /API Key/)

    const keyRoute = host.routes.get('/api/dsh-desktop-pilot/api-key')
    res = createResponse()
    await keyRoute.handler(request('POST', { provider: 'gemini', apiKey: 'secret-value-123456' }), res)
    assert.equal(res.status, 200)
    assert.equal(host.secrets.get('GEMINI_API_KEY'), 'secret-value-123456')
    assert.equal(res.body.includes('secret-value-123456'), false)
    const keyResponse = JSON.parse(res.body)
    assert.equal(keyResponse.credentials.gemini.configured, true)
    assert.equal(keyResponse.credentials.gemini.source, 'stored')
    assert.equal(readFileSync(settingsPath, 'utf8').includes('secret-value-123456'), false)

    res = createResponse()
    await keyRoute.handler(request('POST', { provider: 'gemini', clear: true }), res)
    assert.equal(res.status, 200)
    assert.equal(host.secrets.has('GEMINI_API_KEY'), false)

    const usageRoute = host.routes.get('/api/dsh-desktop-pilot/usage')
    res = createResponse()
    await usageRoute.handler(request('GET'), res)
    assert.equal(res.status, 200)
    assert.equal(JSON.parse(res.body).ok, true)
    assert.ok(JSON.parse(res.body).hourly)

    res = createResponse()
    await settingsRoute.handler(request('POST', { settings: { mode: 'background' } }), res)
    assert.equal(res.status, 200)
    res = createResponse()
    await settingsRoute.handler(request('DELETE'), res)
    assert.equal(res.status, 405)
    assert.equal(res.headers.allow, 'GET, POST')
  } finally {
    for (const dispose of host.disposers.reverse()) await dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})


test('custom endpoint validation, key isolation and stale requests at authenticated host boundary', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dp-compat-'))
  const host = createHost()
  const settingsPath = join(dir, 'settings.json')
  const calls = []
  apply(host.ctx, { env: {}, settingsPath, usagePath: join(dir, 'usage.json'), engine: {
    async fetchImpl(url, init) {
      calls.push({ url, authorization: init.headers.Authorization })
      if (init.method === 'GET') return Response.json({ data: [{ id: 'vision', input_modalities: ['image'] }] })
      return Response.json({ choices: [{ message: { content: '{}' } }] })
    },
  } })
  async function call(route, body, status = 200) {
    const res = createResponse()
    await host.routes.get('/api/dsh-desktop-pilot/' + route).handler(request('POST', body), res)
    assert.equal(res.status, status)
    assert.doesNotMatch(res.body, /local-test-secret/)
    return JSON.parse(res.body)
  }
  const base = { plannerCompatible: true, plannerFollowDefault: false, plannerModel: 'foo' }
  try {
    await call('settings', { ...base, plannerEndpoint: 'http://example.com' }, 400)
    await call('settings', { ...base, plannerEndpoint: 'https://example.com/?key=local-test-secret' }, 400)
    const data = await call('settings', { ...base, plannerEndpoint: 'https://one.example' })
    const endpoint = data.settings.plannerEndpoint
    await call('api-key', { provider: 'compatible', endpoint, apiKey: 'local-test-secret' })
    assert.doesNotMatch(readFileSync(settingsPath, 'utf8'), /local-test-secret/)
    const probe = await call('probe', { endpoint, model: 'foo' })
    assert.equal(probe.matched, false)
    assert.equal(calls[0].authorization, 'Bearer local-test-secret')
    const next = await call('settings', { plannerEndpoint: 'https://two.example' })
    await call('probe', { endpoint, model: 'foo' }, 409)
    await call('api-key', { provider: 'compatible', endpoint, clear: true }, 409)
    await call('probe', { endpoint: next.settings.plannerEndpoint, model: 'foo' })
    assert.equal(calls.length, 2)
    assert.equal(calls[1].authorization, undefined)
    const draft = { draft: true, endpoint: 'https://one.example/v1', protocol: 'chat' }
    await call('models', { ...draft, useSaved: true }, 409)
    await call('models', { ...draft, endpoint: 'http://example.com' }, 400)
    assert.equal((await call('models', draft)).models[0].image, true)
    assert.equal(calls[2].authorization, undefined)
    assert.equal(calls[2].url, 'https://one.example/v1/models')
    const temporary = { ...draft, apiKey: 'local-test-secret-temporary' }
    await call('models', temporary)
    await call('probe', { ...temporary, model: 'foo' })
    assert.equal(calls[3].authorization, 'Bearer local-test-secret-temporary')
    assert.equal(calls[4].authorization, 'Bearer local-test-secret-temporary')
    assert.deepEqual([...host.secrets.values()], ['local-test-secret'])
    assert.doesNotMatch(readFileSync(settingsPath, 'utf8'), /local-test-secret/)
    const history = fields => call('command', fields)
    assert.equal((await history({ history: 'list' })).total, 0)
    assert.equal((await history({ history: 'persistent', enabled: true })).persistent, true)
    assert.equal((await history({ history: 'persistent', enabled: false })).persistent, false)
    await call('command', { history: 'draft', id: 'missing' }, 409)
    await call('command', { history: 'unknown', text: 'do not run' }, 400)
    await call('command', { text: 'single line', staged: true }, 400)
    await call('command', { text: 'stale', followUpTo: 'missing' }, 409)
    await call('command', { inspectMemory: true, runId: 'missing' }, 409)
    await call('command', { clearMemory: true, runId: 'missing' }, 409)
    await call('pause', { runId: 'missing' }, 409)
    await call('resume', { runId: 'missing' }, 409)
  } finally {
    for (const dispose of host.disposers.reverse()) await dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('display discovery returns only screen options and switching resets consent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dp-monitor-'))
  const host = createHost()
  const calls = []
  const helper = { async request(cmd) {
    calls.push(cmd)
    return { ok: true, screens: [{ width: 2560, height: 1440, dpi: 144, x: -100, device: 'private', displayKey: 'local-key' }] }
  } }
  apply(host.ctx, { engine: { helper }, settingsPath: join(dir, 'settings.json'), usagePath: join(dir, 'usage.json'),
    env: {}, logger: { warn() {} }, realtimeConfig: { backend: 'off', available: false } })
  try {
    const res = createResponse()
    await host.routes.get('/api/dsh-desktop-pilot/displays').handler(request('GET'), res)
    assert.deepEqual(calls, ['ping'])
    assert.deepEqual(JSON.parse(res.body).displays, [{ index: 0, width: 2560, height: 1440, scale: 150 }])
    const route = host.routes.get('/api/dsh-desktop-pilot/settings')
    for (const monitor of [0, 1]) {
      const saved = createResponse()
      await route.handler(request('POST', { settings: { streamingConsent: true, monitor } }), saved)
      assert.equal(JSON.parse(saved.body).settings.streamingConsent, monitor === 0)
    }
  } finally {
    for (const dispose of host.disposers.reverse()) await dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
