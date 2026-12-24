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
