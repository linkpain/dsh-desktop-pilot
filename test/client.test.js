import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const clientPath = fileURLToPath(new URL('../client.js', import.meta.url))
const source = readFileSync(clientPath, 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

function loadClient(language = 'zh-CN', fetch, globals = {}) {
  let loaded
  const window = { ...globals, __ModuleLoader__: { load(definition) { loaded = definition } } }
  vm.runInNewContext(source, { window, WebSocket: globals.WebSocket, location: globals.location, navigator: { language, mediaDevices: globals.mediaDevices }, AudioContext: globals.AudioContext, fetch, AbortController, console, setTimeout, clearTimeout, setInterval, clearInterval, URL, TextEncoder, TextDecoder, btoa, atob }, { filename: clientPath })
  assert.ok(loaded, 'client registers through __ModuleLoader__.load')
  let requested = []
  const React = {
    Fragment: Symbol.for('react.fragment'),
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
    useEffect() {},
    useRef(initial) { return { current: initial } },
    useCallback(fn) { return fn },
  }
  const module = loaded.factory((name) => { requested.push(name); assert.equal(name, 'react'); return React })
  assert.deepEqual(requested, ['react'], 'only the host-provided React module is requested')
  return { loaded, module, React }
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.children)
}

function findButtons(node, buttons = []) {
  if (!node || typeof node !== 'object') return buttons
  if (Array.isArray(node)) { for (const item of node) findButtons(item, buttons); return buttons }
  if (node.type === 'button') buttons.push(node)
  findButtons(node.children, buttons)
  return buttons
}

test('client artifact has the package id and is a self-contained browser module', () => {
  const { loaded } = loadClient()
  assert.equal(loaded.id, pkg.name)
  assert.equal(loaded.id, 'dsh-desktop-pilot')
  assert.equal(source.includes('import '), false, 'browser artifact has no ESM imports')
  assert.equal(source.includes('document.body'), false, 'HUD does not append a second application to body')
  assert.equal(source.includes('dsh-dp-'), true)
})

test('client factory injects slots and registers the HUD into shell.overlay', () => {
  const { module } = loadClient()
  assert.deepEqual(Array.from(module.inject), ['slots'])
  assert.equal(typeof module.apply, 'function')
  const calls = []
  let registered
  const ctx = {
    slots: {
      inject(name, callback) { calls.push(['inject', name]); return callback() },
      register(options, component) { calls.push(['register', options]); registered = component; return () => {} },
    },
  }
  module.apply(ctx)
  assert.deepEqual(calls[0], ['inject', 'shell.overlay'])
  assert.equal(calls[1][0], 'register')
  assert.deepEqual({ ...calls[1][1] }, { name: 'shell.overlay', id: 'dsh-desktop-pilot-hud', order: 96 })
  assert.equal(typeof registered, 'function')
  assert.equal(typeof registered(), 'object', 'the registered component can render with the React module contract')
  assert.deepEqual(calls[2], ['inject', 'settings.section'])
  assert.equal(calls[3][0], 'register')
  assert.deepEqual({ ...calls[3][1] }, {
    name: 'settings.section', id: 'dsh-desktop-pilot-settings', order: 120, label: calls[3][1].label,
  })
  assert.equal(calls[3][1].label(), 'Desktop Pilot')
})

test('collapsed HUD renders an accessible button and localized text without DOM globals', () => {
  const { module } = loadClient('zh-CN')
  const registered = {}
  module.apply({
    slots: { inject: (_name, callback) => callback(), register: (options, component) => { registered[options.id] = component } },
  })
  const tree = registered['dsh-desktop-pilot-hud']()
  const text = textOf(tree)
  assert.match(text, /开始/)
  assert.equal(text.includes('Desktop Pilot'), false, 'the launcher shows only the start control')
  assert.equal(text.includes('待命'), false, 'the collapsed pill stays compact while idle')
  const buttons = findButtons(tree)
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0].props.type, 'button')
  assert.match(buttons[0].props.title, /打开 Desktop Pilot.*拖动/)
  assert.equal(buttons[0].props['aria-label'], '开始 Desktop Pilot')
  assert.match(buttons[0].props.className, /dsh-dp-launcher/)
  assert.equal(JSON.stringify(tree).includes('dsh-dp-root'), true)
})

test('English locale is selected from navigator.language', () => {
  const { module } = loadClient('en-US')
  const registered = {}
  module.apply({
    slots: { inject: (_name, callback) => callback(), register: (options, component) => { registered[options.id] = component } },
  })
  const tree = registered['dsh-desktop-pilot-hud']()
  const buttons = findButtons(tree)
  assert.match(buttons[0].props.title, /Open Desktop Pilot.*Drag/)
  assert.equal(buttons[0].props['aria-label'], 'Start Desktop Pilot')
  assert.match(textOf(tree), /Start/)
  assert.equal(textOf(tree).includes('Desktop Pilot'), false)
  assert.equal(textOf(tree).includes('打开 Desktop Pilot'), false)
})

function hudRenderer(localStorage, fetch, initialStatus, socket, media = {}) {
  const { loaded, React } = loadClient('zh-CN', fetch, { ...media, localStorage, innerWidth: 1000, innerHeight: 700,
    ...(socket ? { WebSocket: class { constructor() { return socket } }, location: { protocol: 'https:', host: 'localhost' } } : {}) })
  if (socket) React.useEffect = f => { if (String(f).includes('new WebSocket(') && !socket.onmessage) f() }
  const slots = initialStatus ? [initialStatus] : []
  let index, render
  React.useState = initial => {
    const i = index++
    if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
    return [slots[i], v => { slots[i] = typeof v === 'function' ? v(slots[i]) : v }]
  }
  React.useRef = initial => slots[index++] ??= { current: initial }
  loaded.factory(() => React).apply({
    slots: { inject: (_name, cb) => cb(), register: (opts, component) => {
      if (opts.name === 'shell.overlay') render = component
    } },
  })
  return () => { index = 0; return render() }
}

function byClass(tree, name) {
  if (!tree || typeof tree !== 'object') return
  if (tree.props?.className?.split(' ').includes(name)) return tree
  for (const node of Array.isArray(tree) ? tree : tree.children || []) {
    const match = byClass(node, name)
    if (match) return match
  }
}

const pointer = (clientX, clientY) => ({
  pointerId: 7, button: 0, clientX, clientY, detail: 1, preventDefault() {},
  currentTarget: {
    setPointerCapture(id) { assert.equal(id, 7) },
    getBoundingClientRect() { return { left: 800, top: 580, width: 80, height: 46 } },
  },
})

test('drag clamps the launcher, suppresses the click, and restores its position after remount', () => {
  const storage = new Map()
  const local = { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) }
  const render = hudRenderer(local)
  const button = byClass(render(), 'dsh-dp-launcher').props
  button.onPointerDown(pointer(810, 600))
  button.onPointerMove(pointer(-50, 990))
  button.onPointerUp(pointer(-50, 990))
  button.onLostPointerCapture(pointer(-50, 990))
  button.onClick(pointer(-50, 990))
  assert.ok(byClass(render(), 'dsh-dp-launcher'))
  assert.equal(storage.size, 1)
  assert.deepEqual(JSON.parse([...storage.values()][0]), { x: 0, y: 1 })
  const restored = hudRenderer(local)
  const style = byClass(restored(), 'dsh-dp-root').props.style
  assert.equal(style.transform, 'translate(0%, -100%)')
  byClass(restored(), 'dsh-dp-launcher').props.onClick({ detail: 0 })
  assert.deepEqual(byClass(restored(), 'dsh-dp-root').props.style, style)
})

test('cancelled pointer drag discards temporary position and blocked storage is harmless', () => {
  const render = hudRenderer({ getItem() { throw Error() }, setItem() { throw Error() } })
  const button = byClass(render(), 'dsh-dp-launcher').props
  button.onPointerDown(pointer(810, 600))
  button.onPointerMove(pointer(310, 350))
  assert.ok(byClass(render(), 'dsh-dp-root').props.style)
  button.onPointerCancel(pointer(311, 351))
  assert.equal(byClass(render(), 'dsh-dp-root').props.style, undefined)
  button.onPointerDown(pointer(810, 600))
  button.onPointerUp(pointer(700, 580))
  assert.ok(byClass(render(), 'dsh-dp-root').props.style)
})

test('without voice, a click with slight jitter opens a clean, functional text panel', async () => {
  const posts = []
  const render = hudRenderer(null, async (url, options) => {
    if (options.body) posts.push([url, JSON.parse(options.body)])
    return { ok: true, json: async () => ({ ok: true, voice: { available: false } }) }
  })
  const launch = byClass(render(), 'dsh-dp-launcher').props
  launch.onPointerDown(pointer(810, 600))
  launch.onPointerUp(pointer(813, 602))
  launch.onClick(pointer(813, 602))
  const panel = render()
  assert.match(textOf(panel), /文字模式/)
  assert.doesNotMatch(textOf(panel), /没有可用|语音识别服务|正在重连|按住说话|开始聆听/)
  for (const name of ['dsh-dp-voice-row', 'dsh-dp-livebar', 'dsh-dp-alert']) assert.equal(byClass(panel, name), undefined)
  const input = byClass(panel, 'dsh-dp-textarea').props
  assert.equal(input.disabled, false)
  assert.equal(posts.length, 0)
  input.onChange({ target: { value: '模拟测试' } })
  byClass(render(), 'dsh-dp-textarea').props.onKeyDown({ key: 'Enter', preventDefault() {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(posts, [['/api/dsh-desktop-pilot/command', { text: '模拟测试' }]])
  assert.equal(byClass(render(), 'dsh-dp-textarea').props.value, '')
})

test('settings section component renders a localized page shell', () => {
  const { module } = loadClient('zh-CN')
  const registered = {}
  module.apply({
    slots: { inject: (_name, callback) => callback(), register: (options, component) => { registered[options.id] = component } },
  })
  const tree = registered['dsh-desktop-pilot-settings']()
  const text = textOf(tree)
  assert.match(text, /Desktop Pilot 设置/)
  assert.match(text, /正在读取设置/)
})

function settingsRenderer(fetch) {
  const { loaded, React } = loadClient('zh-CN', fetch)
  const states = []
  const deps = []
  let slot
  React.useCallback = (fn, next) => {
    const i = slot++
    if (!deps[i] || next.some((v, index) => deps[i][index] !== v)) states[i] = fn
    deps[i] = next
    return states[i]
  }
  React.useRef = value => states[slot++] ??= { current: value }
  React.useState = initial => {
    const i = slot++
    if (!(i in states)) states[i] = initial
    return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }]
  }
  React.useEffect = (effect, next) => {
    const i = slot++
    if (!deps[i] || next.some((v, index) => deps[i][index] !== v)) effect()
    deps[i] = next
  }
  let render
  loaded.factory(() => React).apply({
    slots: { inject: (_name, cb) => cb(), register: (opts, component) => {
      if (opts.name === 'settings.section') render = component
    } },
  })
  async function draw() {
    slot = 0
    const tree = render()
    await new Promise(resolve => setImmediate(resolve))
    return tree
  }
  return draw
}

test('settings displays fixed DSH provider and model choices, including image support', async () => {
  const calls = []
  const draw = settingsRenderer(async (url, options) => {
    calls.push(url)
    if (url.endsWith('/models')) {
      assert.equal(options.method, 'GET')
      assert.equal(options.body, undefined)
      assert.equal(options.credentials, 'same-origin')
      return { ok: true, json: async () => ({ providers: [{ id: 'local', name: 'Local', models: [{ id: 'v1', name: 'Vision', image: true }] }] }) }
    }
    return { ok: true, json: async () => ({
      settings: { plannerFollowDefault: false, plannerProvider: 'local', plannerModel: 'v1' },
      plannerProviders: [{ id: 'local', name: 'Local' }],
    }) }
  })
  await draw()
  await draw()
  const tree = await draw()
  assert.deepEqual(calls, ['/api/dsh-desktop-pilot/settings', '/api/dsh-desktop-pilot/models'])
  assert.match(textOf(tree), /支持图片/)
  assert.match(JSON.stringify(tree), /Vision · 支持图片/)
})

test('missing fixed model is visible without replacing a route or trusting a different provider', async () => {
  const settings = { plannerFollowDefault: false, plannerProvider: 'wb', plannerModel: 'chosen' }
  const groups = [{ id: 'wb', name: 'WorkBuddy', models: [{ id: 'different', name: 'Other' }] },
    { id: 'other', name: 'Other', models: [{ id: 'chosen', name: 'Wrong provider' }] }]
  const draw = settingsRenderer(async (url, options) => {
    assert.equal(options.method ?? 'GET', 'GET')
    return { ok: true, json: async () => url.endsWith('/models') ? { groups } : { settings } }
  })
  await draw()
  await draw()
  const shown = await draw()
  assert.match(textOf(shown), /未列出此模型/)
  assert.match(textOf(byClass(shown, 'dsh-dp-model-trigger')), /chosen/)
  groups[0].models.push({ id: 'chosen', name: 'Restored', image: true })
  byClass(shown, 'dsh-dp-model-trigger').props.onClick()
  await draw()
  const restored = await draw()
  assert.doesNotMatch(textOf(restored), /未列出此模型/)
  assert.match(textOf(byClass(restored, 'dsh-dp-model-trigger')), /Restored/)
})

test('DSH picker falls back to individual provider requests with an older running host', async () => {
  const providers = [{ id: 'a', name: 'Local' }, { id: 'b', name: 'Remote' }]
  const calls = []
  const draw = settingsRenderer(async (url, options) => {
    if (url.endsWith('/settings')) return { ok: true, json: async () => ({
      settings: { plannerFollowDefault: true }, plannerProviders: providers,
    }) }
    calls.push([url, options.method, options.body && JSON.parse(options.body)])
    if (options.method === 'GET') return { ok: false, status: 405 }
    const { provider } = JSON.parse(options.body)
    if (provider === 'b') return { ok: false, status: 503 }
    return { ok: true, json: async () => ({ provider, models: [{ id: 'same', name: 'Local model', image: false }] }) }
  })
  await draw()
  byClass(await draw(), 'dsh-dp-model-trigger').props.onClick()
  await draw()
  const menu = await draw()
  assert.match(textOf(menu), /Local model/)
  assert.match(textOf(menu), /Remote HTTP 503/)
  const route = '/api/dsh-desktop-pilot/models'
  assert.deepEqual(calls, [[route, 'GET', undefined], [route, 'POST', { provider: 'a' }], [route, 'POST', { provider: 'b' }]])
})

test('DSH picker keeps the previous result on failures, exposes safe diagnostics and recovers', async () => {
  const provider = { id: 'local', name: 'Local' }
  const responses = [
    { providers: [{ ...provider, models: [{ id: 'old', name: 'OldChoice' }] }] },
    { providers: [{ ...provider, models: [], failed: true, reason: 'timeout' }] },
    { ok: false, status: 401, error: 'private error text' },
    { providers: [{ ...provider, models: [{ id: 'new', name: 'NewChoice' }] }] },
  ]
  const draw = settingsRenderer(async url => {
    const payload = url.endsWith('/settings') ? { settings: { plannerFollowDefault: true } } : responses.shift()
    return { ok: payload.ok !== false, status: payload.status || 200, json: async () => payload }
  })
  await draw()
  byClass(await draw(), 'dsh-dp-model-trigger').props.onClick()
  await draw()
  const refresh = async () => {
    const picker = byClass(await draw(), 'dsh-dp-model-pop')
    await findButtons(picker).find(b => textOf(b) === '刷新').props.onClick()
    return textOf(byClass(await draw(), 'dsh-dp-model-pop'))
  }
  assert.match(await refresh(), /OldChoice.*超时.*显示上次结果/)
  const failed = await refresh()
  assert.match(failed, /OldChoice.*HTTP 401.*显示上次结果/)
  assert.doesNotMatch(failed, /private error text/)
  const fixed = await refresh()
  assert.match(fixed, /NewChoice/)
  assert.doesNotMatch(fixed, /OldChoice|HTTP 401|显示上次结果/)
})

test('DSH picker searches all providers, saves a text model and can return to following the host', async () => {
  const calls = []
  const current = { provider: 'desk', model: 'default' }
  const groups = [
    { id: 'wb', name: 'WorkBuddy', models: [{ id: 'same', name: 'Alpha · x0', image: true }] },
    { id: 'wb-global', name: 'WorkBuddy Global', models: [{ id: 'same', name: 'Alpha · x1', image: false }] },
    { id: 'other', name: '其他', models: [{ id: 'vision-2', name: 'Gamma', image: null }] },
    { id: 'err', name: 'Slow', models: [], failed: true },
  ]
  let settings = { plannerFollowDefault: true, plannerCompatible: false,
    fastModel: 'old-fast', reviewModel: 'old-review', backupModel: 'old-backup' }
  const draw = settingsRenderer(async (url, options) => {
    const body = options.body && JSON.parse(options.body)
    calls.push([url.split('/').pop(), body])
    if (body?.settings) settings = body.settings
    return { ok: true, json: async () => url.endsWith('/models') ? { groups, current }
      : url.endsWith('/probe') ? { dsh: true, matched: false } : { settings, defaultPlanner: current } }
  })
  const options = tree => findButtons(tree).filter(b => b.props.role === 'option')
  const open = async () => {
    byClass(await draw(), 'dsh-dp-model-trigger').props.onClick()
    await draw()
    return draw()
  }
  const save = async () => {
    await findButtons(await draw()).filter(b => textOf(b) === '保存设置').at(-1).props.onClick()
    await draw()
  }
  await draw()
  const menu = await open()
  assert.equal(options(menu).length, 3)
  assert.match(textOf(menu), /3 个服务商 · 共 3 个模型/)
  assert.equal(options(menu).some(b => b.props.disabled), false)
  assert.match(textOf(menu), /仅文字/)
  assert.match(textOf(menu), /待测试/)
  assert.match(textOf(menu), /未载入 Slow/)
  const search = byClass(menu, 'dsh-dp-model-search').children.find(c => c.type === 'input')
  search.props.onChange({ target: { value: 'GLOBAL sAmE' } })
  const filtered = options(await draw())
  assert.equal(filtered.length, 1)
  assert.match(textOf(filtered[0]), /Alpha · x1/)
  filtered[0].props.onClick()
  const picked = await draw()
  assert.equal(byClass(picked, 'dsh-dp-model-pop'), undefined)
  assert.match(textOf(byClass(picked, 'dsh-dp-model-trigger')), /WorkBuddy Global/)
  assert.equal(calls.some(([path]) => path === 'probe'), false)
  const probe = findButtons(picked).find(b => textOf(b) === '测试 DSH 模型看图能力')
  assert.equal(probe.props.disabled, false)
  await probe.props.onClick()
  assert.deepEqual(calls.at(-1), ['probe', { dsh: true, followDefault: false, provider: 'wb-global', model: 'same' }])
  await save()
  assert.deepEqual(settings, { plannerFollowDefault: false, plannerCompatible: false,
    plannerProvider: 'wb-global', plannerModel: 'same', reviewService: 'primary', fastModel: '', reviewModel: '', backupModel: '' })
  const reopened = await open()
  assert.equal(options(reopened).filter(b => b.props['aria-selected']).length, 1)
  byClass(reopened, 'dsh-dp-follow').props.onClick()
  await save()
  assert.equal(settings.plannerFollowDefault, true)
  assert.equal(settings.plannerProvider, '')
  assert.equal(settings.plannerModel, '')
})

test('custom settings only probe the saved route when explicitly requested', async () => {
  const probes = []
  const endpoint = 'https://test.example/v1/chat/completions'
  const draw = settingsRenderer(async (url, options) => {
    if (url.endsWith('/probe')) {
      probes.push(JSON.parse(options.body))
      return { ok: true, json: async () => ({ matched: true }) }
    }
    return { ok: true, json: async () => ({
      settings: { plannerFollowDefault: false, plannerCompatible: true, plannerEndpoint: endpoint, plannerModel: 'test' },
    }) }
  })
  await draw()
  const tree = await draw()
  assert.match(textOf(tree), /专用密钥/)
  assert.equal(probes.length, 0)
  await findButtons(tree).find(b => textOf(b) === '测试连接与看图能力').props.onClick()
  assert.deepEqual(probes, [{ endpoint, model: 'test' }])
  assert.match(textOf(await draw()), /色块识别和 JSON 输出通过/)
})

test('explicit default DSH probe uses only the displayed host selection without a key or desktop request', async () => {
  const calls = []
  const draw = settingsRenderer(async (url, options) => {
    if (options.body) calls.push([url, JSON.parse(options.body)])
    return { ok: true, json: async () => url.endsWith('/probe')
      ? { dsh: true, matched: true, elapsedMs: 12 }
      : { settings: { plannerFollowDefault: true }, defaultPlanner: { provider: 'host-v', model: 'm1' } } }
  })
  await draw()
  const tree = await draw()
  assert.equal(calls.length, 0)
  const button = findButtons(tree).find(b => textOf(b) === '测试 DSH 模型看图能力')
  assert.equal(button.props.disabled, false)
  await button.props.onClick()
  assert.deepEqual(calls, [['/api/dsh-desktop-pilot/probe', { provider: 'host-v', model: 'm1', dsh: true, followDefault: true }]])
  assert.match(textOf(await draw()), /JSON 输出通过 · DSH · 12 ms/)
})

test('changing a provider discards temporary keys, models and test results before saving', async () => {
  const calls = []
  const draw = settingsRenderer(async (url, options) => {
    if (options.body) calls.push(JSON.parse(options.body))
    const payload = url.endsWith('/models') ? { models: [{ id: 'vision1', name: 'Visual', image: true }] }
      : url.endsWith('/probe') ? { matched: true, sse: true, elapsedMs: 25 }
        : { settings: { plannerFollowDefault: false, plannerCompatible: true, plannerStream: true },
          providerPresets: [{ id: 'a', name: 'Provider A', protocol: 'chat', endpoint: 'https://a.example/v1' },
            { id: 'b', name: 'Provider B', protocol: 'messages', endpoint: 'https://b.example/v1' }] }
    return { ok: true, json: async () => payload }
  })
  function find(node, check) {
    if (!node || typeof node !== 'object') return
    if (node.props && check(node)) return node.props
    for (const child of Array.isArray(node) ? node : node.children || []) {
      const found = find(child, check)
      if (found) return found
    }
  }
  const choose = async id => find(await draw(), n => n.type === 'select' && textOf(n).includes('Provider A'))
    .onChange({ target: { value: id } })
  const click = async label => findButtons(await draw()).find(b => textOf(b) === label).props.onClick()
  await draw()
  await choose('a')
  find(await draw(), n => n.props.type === 'password').onChange({ target: { value: 'fixture' } })
  assert.equal(calls.length, 0)
  await click('获取模型')
  assert.equal(calls[0].apiKey, 'fixture')
  find(await draw(), n => n.props['aria-label'] === '已获取模型').onChange({ target: { value: 'vision1' } })
  await click('测试连接与看图能力')
  assert.equal(calls[1].model, 'vision1')
  assert.match(textOf(await draw()), /SSE · 25 ms/)
  await choose('b')
  assert.doesNotMatch(JSON.stringify(await draw()), /fixture|vision1|25 ms/)
  await click('获取模型')
  assert.deepEqual(calls[2], { endpoint: 'https://b.example/v1', protocol: 'messages', draft: true, useSaved: false })
})

test('save with an unsaved key sends settings and the endpoint-bound key separately', async () => {
  const calls = []
  const conf = { plannerFollowDefault: false, plannerCompatible: true, plannerProtocol: 'messages',
    plannerEndpoint: 'https://new.example/v1', plannerModel: 'vision' }
  const draw = settingsRenderer(async (url, options) => {
    if (options.body) calls.push([url.split('/').at(-1), JSON.parse(options.body)])
    return { ok: true, json: async () => ({ settings: options.body
      ? { ...conf, plannerEndpoint: conf.plannerEndpoint + '/messages' } : conf, credentials: {} }) }
  })
  await draw()
  const tree = await draw()
  function field(node) {
    if (!node || typeof node !== 'object') return
    if (node.props?.type === 'password') return node
    for (const item of Array.isArray(node) ? node : node.children || []) {
      const result = field(item)
      if (result) return result
    }
  }
  field(tree).props.onChange({ target: { value: 'temporary-key' } })
  await findButtons(await draw()).filter(b => textOf(b) === '保存设置和 Key').at(-1).props.onClick()
  assert.deepEqual(calls, [['settings', { settings: conf }], ['api-key', {
    provider: 'compatible', endpoint: 'https://new.example/v1/messages', protocol: 'messages', apiKey: 'temporary-key',
  }]])
  assert.doesNotMatch(JSON.stringify(await draw()), /temporary-key/)
})

test('HUD pause and resume send only current task or Realtime control IDs', async () => {
  for (const [phase, rt, action] of [['thinking', false, 'pause'], ['paused', false, 'resume'], ['idle', true, 'resume']]) {
    const requests = []
    const { React, loaded } = loadClient('en', async (url, options) => {
      if (options.body) requests.push([url, JSON.parse(options.body)])
      return { ok: true, json: async () => ({ ok: true }) }
    })
    let index = 0
    React.useState = initial => [index++ ? initial : {
      state: { phase, canResume: phase === 'paused', runId: 'task' },
      realtime: { connected: rt, controlId: 'stream', actionsPaused: rt },
    }, () => {}]
    let hud
    loaded.factory(() => React).apply({
      slots: { inject: (_name, cb) => cb(), register: (opts, component) => { if (opts.name === 'shell.overlay') hud = component } },
    })
    const tree = hud()
    await findButtons(tree).find(b => textOf(b).toLowerCase() === action).props.onClick()
    assert.deepEqual(requests, [['/api/dsh-desktop-pilot/' + action, rt ? { realtimeId: 'stream' } : { runId: 'task' }]])
  }
})

test('client wires Native Live brain mode and plays Realtime audio in the browser', () => {
  assert.match(source, /event\.type === 'realtime\.audio'/)
  assert.match(source, /function playRealtimeAudio\(/)
  assert.match(source, /AudioContext/)
  assert.match(source, /selectField\('brainMode'/)
  assert.match(source, /BRAIN_LABELS/)
  assert.match(source, /dsh-dp-launcher/)
  assert.match(source, /dsh-dp-livebar/)
  assert.match(source, /startLive/)
})

test('primary controls keep readable white labels even with a near-white DSH accent', () => {
  const selector = ':is(.dsh-dp-settings-btn.is-primary,.dsh-dp-mainbtn.is-primary,.dsh-dp-confirm-actions button.is-allow)'
  const rules = source.split(/\r?\n/).filter(line => line.startsWith(selector))
  for (const state of ['', ':hover:not(:disabled)', ':active:not(:disabled)', ':disabled']) {
    const rule = rules.find(line => line.startsWith(selector + state + '{'))
    assert.ok(rule, state)
    if (!state) assert.match(rule, /color:#fff;/)
    if (state === ':disabled') assert.match(rule, /opacity:1;/)
    const rgb = rule.match(/background:#([a-f0-9]{6})[;}]/)[1].match(/../g)
    const [r, g, b] = rgb.map(pair => {
      const c = parseInt(pair, 16) / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    assert.ok(1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 4.5, state)
  }
})

test('monitor picker shows DPI and keeps a disconnected selection visible', async () => {
  const draw = settingsRenderer(async url => ({ ok: true, json: async () => (
    url.endsWith('/displays') ? { displays: [{ index: 0, width: 2560, height: 1440, scale: 150 }] }
      : { schema: { displays: true }, settings: { monitor: 2, plannerFollowDefault: true } }
  ) }))
  await draw()
  await draw()
  const tree = await draw()
  assert.match(textOf(tree), /2560×1440 · 150%/)
  assert.match(textOf(tree), /2（已断开，请重选）/)
})

test('HUD sends the linked task ID only for explicit follow-up, forgetting or revision', async () => {
  for (const action of ['follow', 'forget', 'revise']) {
    const requests = []
    const paused = action === 'revise'
    const status = { ok: true, state: { phase: paused ? 'paused' : 'done', runId: 'task-id',
      memoryCount: paused ? 0 : 2, canResume: paused, canRevise: paused } }
    const render = hudRenderer(null, async (url, options) => {
      if (options.body) requests.push([url.split('/').at(-1), JSON.parse(options.body)])
      return { ok: true, json: async () => status }
    }, status)
    const opener = paused ? findButtons(render()).find(b => b.props['aria-expanded'] === false)
      : byClass(render(), 'dsh-dp-launcher')
    opener.props.onClick({ detail: 0 })
    const button = name => findButtons(render()).find(b => textOf(b).includes(name))
    if (action === 'forget') {
      await button('清除记忆').props.onClick()
      assert.deepEqual(requests, [['command', { clearMemory: true, runId: 'task-id' }]])
    } else {
      if (!paused) button('追问').props.onClick()
      byClass(render(), 'dsh-dp-textarea').props.onChange({ target: { value: 'read again' } })
      byClass(render(), 'dsh-dp-send').props.onClick()
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(requests, paused ? [['resume', { runId: 'task-id', replacement: 'read again' }]]
        : [['command', { text: 'read again', followUpTo: 'task-id' }]])
    }
  }
})

test('follow-up draft cannot become a new task or overwrite a different paused task', async () => {
  const requests = []
  const status = { ok: true, state: { phase: 'done', runId: 'one', memoryCount: 1, awaitingReply: true } }
  const render = hudRenderer(null, async (url, options) => {
    if (options.body) requests.push(url)
    return { ok: true, json: async () => status }
  }, status)
  byClass(render(), 'dsh-dp-launcher').props.onClick({ detail: 0 })
  findButtons(render()).find(b => textOf(b).includes('回答问题')).props.onClick()
  byClass(render(), 'dsh-dp-textarea').props.onChange({ target: { value: '第二项' } })
  for (const phase of ['done', 'paused']) {
    status.state = { phase, runId: 'two', canRevise: true }
    assert.equal(byClass(render(), 'dsh-dp-send').props.disabled, true)
    byClass(render(), 'dsh-dp-send').props.onClick()
  }
  assert.deepEqual(requests, [])
})

test('paused goal can be edited and the live bar always sends the current revision', async () => {
  const requests = []
  const state = { phase: 'paused', runId: 'current', canResume: true, canRevise: true, transcript: 'choose a file' }
  const render = hudRenderer(null, async (url, options) => {
    if (options.body) requests.push([url.split('/').at(-1), JSON.parse(options.body)])
    return { ok: true, json: async () => ({ ok: true, state }) }
  }, { state })
  findButtons(render()).find(b => b.props['aria-expanded'] === false).props.onClick()
  findButtons(render()).find(b => textOf(b) === '编辑原目标').props.onClick()
  const input = byClass(render(), 'dsh-dp-textarea').props
  assert.equal(input.value, state.transcript)
  input.onChange({ target: { value: 'only count files' } })
  const go = findButtons(render()).find(b => textOf(b) === '改后继续' && b.props.className.includes('livebar'))
  await go.props.onClick()
  assert.deepEqual(requests, [['resume', { runId: 'current', replacement: 'only count files' }]])
  assert.equal(byClass(render(), 'dsh-dp-textarea').props.value, '')
})

function historyHudFixture(intercept) {
  const requests = []
  const status = { ok: true, state: { phase: 'done', runId: 'task-1', memoryCount: 1 } }
  const item = { id: 'entry-1', goal: '打开记事本', outcome: 'finish', steps: 1, reviews: 2, requests: 3,
    finishedAt: 1800000000000, timeline: [{ step: 1, action: 'open_app', at: 1799999999000, ok: true }] }
  let items = [item]
  let persistent = false
  const render = hudRenderer(null, async (url, options) => {
    if (!options.body) return { ok: true, json: async () => status }
    assert.equal(url, '/api/dsh-desktop-pilot/command')
    const body = JSON.parse(options.body)
    requests.push(body)
    const override = await intercept?.(body, item)
    if (override) return { ok: true, json: async () => override }
    if (body.history === 'remove') items = items.filter(row => row.id !== body.id)
    if (body.history === 'clear') items = []
    if (body.history === 'persistent') {
      persistent = body.enabled
      if (!persistent) items = []
    }
    const draft = body.history === 'draft' ? items.find(row => row.id === body.id)?.goal : undefined
    return { ok: true, json: async () => ({ ok: true, items, limit: 30, total: items.length, persistent, draft }) }
  }, status)
  byClass(render(), 'dsh-dp-launcher').props.onClick({ detail: 0 })
  const button = text => findButtons(render()).find(b => textOf(b) === text)?.props
  const click = text => {
    const target = button(text)
    assert.ok(target, 'Expected button ' + text)
    assert.ok(!target.disabled, 'Enabled button ' + text)
    return target.onClick()
  }
  return { render, click, button, requests, status, item }
}

test('HUD loads history on demand, then requires explicit submission of a new, context-free draft', async () => {
  const { render, click, requests } = historyHudFixture()
  findButtons(render()).find(b => textOf(b).includes('追问')).props.onClick()
  assert.deepEqual(requests, [])
  const pending = click('历史')
  assert.match(textOf(byClass(render(), 'dsh-dp-history')), /正在读取/)
  await pending
  const panel = textOf(byClass(render(), 'dsh-dp-history'))
  assert.match(panel, /同一 Windows 用户共享.*本次进程.*明文/)
  assert.match(panel, /打开记事本.*模型报告完成.*打开应用/)
  assert.equal(byClass(render(), 'dsh-dp-send'), undefined)
  await click('载入新草稿')
  assert.deepEqual(requests, [{ history: 'list' }, { history: 'draft', id: 'entry-1' }])
  assert.equal(byClass(render(), 'dsh-dp-textarea').props.value, '打开记事本')
  byClass(render(), 'dsh-dp-send').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(requests.at(-1), { text: '打开记事本' })
})

test('HUD task history requires confirmation to persist, delete, clear or turn off saving', async () => {
  for (const label of ['删除', '清空全部', '关闭并清空']) {
    const { render, click, requests } = historyHudFixture()
    await click('历史')
    if (label === '关闭并清空') {
      click('开启本地保存')
      assert.equal(requests.length, 1)
      assert.match(textOf(byClass(render(), 'dsh-dp-confirm')), /明文/)
      await click('确认')
      assert.deepEqual(requests.at(-1), { history: 'persistent', enabled: true })
    }
    const before = requests.length
    click(label)
    click('取消')
    assert.equal(requests.length, before)
    click(label)
    await click('确认')
    assert.deepEqual(requests.at(-1), label === '删除' ? { history: 'remove', id: 'entry-1' }
      : label === '清空全部' ? { history: 'clear' } : { history: 'persistent', enabled: false })
    assert.match(textOf(byClass(render(), 'dsh-dp-history')), /暂无任务历史/)
  }
})

test('HUD history handles errors, hides unavailable drafts and preserves typed text', async () => {
  let fail = true
  const { render, click, button, item } = historyHudFixture(() => {
    if (fail) return { ok: false, error: '历史暂不可用' }
  })
  byClass(render(), 'dsh-dp-textarea').props.onChange({ target: { value: '保留草稿' } })
  await click('历史')
  assert.match(textOf(byClass(render(), 'dsh-dp-alert')), /历史暂不可用/)
  fail = false
  await click('刷新历史')
  assert.equal(button('载入新草稿').disabled, true)
  item.goal = ''
  await click('刷新历史')
  assert.equal(button('载入新草稿'), undefined)
  click('返回')
  assert.equal(byClass(render(), 'dsh-dp-textarea').props.value, '保留草稿')
})

test('closing history or changing tasks ignores late draft responses', async () => {
  for (const changeTask of [false, true]) {
    let release
    const wait = new Promise(resolve => { release = resolve })
    const { render, click, requests, status } = historyHudFixture(body => body.history === 'draft' ? wait : null)
    await click('历史')
    const pending = click('载入新草稿')
    if (changeTask) {
      status.state = { phase: 'paused', runId: 'other', canRevise: true }
      assert.equal(byClass(render(), 'dsh-dp-history-toggle'), undefined)
    } else click('返回')
    release()
    await pending
    assert.equal(byClass(render(), 'dsh-dp-textarea').props.value, '')
    assert.equal(requests.length, 2)
  }
})

test('handoff never silently resumes with a blank note and never replaces the original goal', async () => {
  const requests = []
  const state = { phase: 'paused', runId: 'current', canResume: true, canRevise: true, canHandoff: true, transcript: 'choose a file' }
  const render = hudRenderer(null, async (url, options) => {
    if (options.body) requests.push([url.split('/').at(-1), JSON.parse(options.body)])
    return { ok: true, json: async () => ({ ok: true, state }) }
  }, { state })
  findButtons(render()).find(b => b.props['aria-expanded'] === false).props.onClick()
  findButtons(render()).find(b => textOf(b).includes('我已手动操作')).props.onClick()
  const resume = () => findButtons(render()).find(b => /继续$/.test(textOf(b)) && b.props.className.includes('livebar')).props.onClick()
  await resume()
  assert.deepEqual(requests, [])
  byClass(render(), 'dsh-dp-textarea').props.onChange({ target: { value: '已选择第二个' } })
  await resume()
  assert.deepEqual(requests, [['resume', { runId: 'current', replacement: '已选择第二个', revision: 'handoff' }]])
})

test('spoken edits in the HUD are opt-in, preserve typing and expire with their task', async () => {
  const socket = { readyState: 1, send() {} }, requests = []
  const status = { ok: true, state: { phase: 'paused', runId: 'r', canResume: true, canRevise: true } }
  const render = hudRenderer(null, async (url, options) => {
    if (options.body) requests.push([url.split('/').at(-1), JSON.parse(options.body)])
    return { ok: true, json: async () => status }
  }, status, socket)
  render()
  socket.onopen()
  const send = (type, data) => socket.onmessage({ data: JSON.stringify({ type, data }) })
  const button = name => findButtons(render()).find(b => textOf(b).includes(name))
  const input = () => byClass(render(), 'dsh-dp-textarea')
  send('voice.bargein', { runId: 'r', mode: 'continuous' })
  input().props.onChange({ target: { value: 'my text' } })
  send('voice.draft', { runId: 'r', revision: 'append', text: '会议记录' })
  send('voice.draft', { runId: 'r', revision: 'append', text: '只看今天' })
  assert.match(textOf(render()), /会议记录\s+只看今天/)
  send('voice.draft', { runId: 'r', revision: 'replace', text: '不能覆盖' })
  assert.doesNotMatch(textOf(render()), /不能覆盖/)
  button('撤销末句').props.onClick()
  assert.equal(input().props.value, 'my text')
  assert.equal(button('请先清空输入框').props.disabled, true)
  input().props.onChange({ target: { value: '' } })
  button('使用草稿').props.onClick()
  assert.equal(input().props.value, '会议记录')
  assert.equal(requests.length, 0)
  byClass(render(), 'dsh-dp-send').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(requests, [['resume', { runId: 'r', revision: 'append', replacement: '会议记录' }]])
  send('voice.draft', { runId: 'r', revision: 'replace', text: '只读标题' })
  const apply = button('按此草稿继续').props.onClick
  await Promise.all([apply(), apply()])
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1], ['resume', { runId: 'r', revision: 'replace', replacement: '只读标题' }])
  send('voice.draft', { runId: 'r', revision: 'replace', text: '过期草稿' })
  send('task.updated', { state: { ...status.state, runId: 's' } })
  assert.doesNotMatch(textOf(render()), /过期草稿/)
})

test('Planner preview requires a deliberate PTT release, then local review and manual submission', async () => {
  const sent = [], posts = [], saved = new Map()
  let stopped = 0
  const storage = { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v) }
  const socket = { readyState: 1, send(raw) { sent.push(JSON.parse(raw)) } }
  const node = () => ({ gain: {}, connect() {}, disconnect() {} })
  const media = {
    mediaDevices: { async getUserMedia() { return { getTracks: () => [{ stop() { stopped++ } }] } } },
    AudioContext: class {
      constructor() { this.sampleRate = 48000 }
      createMediaStreamSource() { return node() }
      createScriptProcessor(size) { assert.equal(size, 1024); return node() }
      createGain() { return node() }
      close() {}
    },
  }
  const status = { ok: true, state: { phase: 'idle' }, voice: { available: true, native: false, supportsReview: true } }
  const render = hudRenderer(storage, async (url, opts) => {
    if (opts.body) posts.push([url.split('/').at(-1), JSON.parse(opts.body)])
    return { ok: true, json: async () => status }
  }, status, socket, media)
  const button = text => findButtons(render()).find(b => textOf(b).includes(text))
  const send = (type, data) => socket.onmessage({ data: JSON.stringify({ type, data }) })
  const next = () => new Promise(resolve => setImmediate(resolve))
  byClass(render(), 'dsh-dp-launcher').props.onClick({ detail: 0 })
  socket.onopen()
  const checkbox = () => byClass(render(), 'dsh-dp-review-toggle').children[0].props
  byClass(render(), 'dsh-dp-speech-language').props.onChange({ target: { value: 'en' } })
  assert.equal(checkbox().checked, false)
  checkbox().onChange()
  assert.equal(checkbox().checked, true)
  for (const type of ['pointercancel', 'lostpointercapture', 'pointerleave', 'pointerup']) {
    const ptt = button('按住说话').props
    ptt.onPointerDown(pointer(10, 10))
    await next()
    const start = sent.at(-1)
    assert.equal(start.type, 'voice.start')
    assert.equal(start.data.reviewFirst, true)
    assert.equal(start.data.language, 'en')
    const { sessionSeq } = start.data
    const release = { pointercancel: 'onPointerCancel', lostpointercapture: 'onLostPointerCapture',
      pointerleave: 'onPointerLeave', pointerup: 'onPointerUp' }[type]
    ptt[release]({ type })
    ptt.onLostPointerCapture({ type: 'lostpointercapture' })
    assert.equal(sent.at(-1).type, 'voice.stop')
    assert.equal(sent.at(-1).data.finalize, type === 'pointerup')
    send('voice.draft', { sessionSeq, runId: null, text: '检查总价', revision: 'new' })
    assert.equal(Boolean(button('使用草稿')), type === 'pointerup')
  }
  assert.equal(stopped, 4)
  const field = () => byClass(render(), 'dsh-dp-textarea').props
  button('使用草稿').props.onClick()
  assert.equal(field().value, '检查总价')
  button('撤销使用语音草稿').props.onClick()
  assert.equal(field().value, '')
  button('使用草稿').props.onClick()
  field().onChange({ target: { value: '检查总价与折扣' } })
  assert.equal(button('撤销使用语音草稿'), undefined)
  assert.equal(sent.some(e => e.type === 'input.text'), false)
  assert.equal(posts.length, 0)
  byClass(render(), 'dsh-dp-send').props.onClick()
  await next()
  assert.deepEqual(posts, [['command', { text: '检查总价与折扣' }]])
  assert.deepEqual([...saved.values()], ['en', '1'])
})

test('the live bar opens review instead of resuming an old goal while speech is pending', () => {
  const socket = { readyState: 1, send() {} }
  const render = hudRenderer(null, () => assert.fail('unexpected resume'), {
    ok: true, state: { phase: 'paused', runId: 'r1', canRevise: true, canResume: true },
    voice: { recognizing: true },
  }, socket)
  const find = label => findButtons(render()).find(b => textOf(b) === label)
  find('核对语音').props.onClick()
  assert.ok(byClass(render(), 'dsh-dp-textarea'))
  const send = (type, data) => socket.onmessage({ data: JSON.stringify({ type, data }) })
  send('voice.draft', { runId: 'r1', revision: 'replace', text: '另一个目标' })
  send('voice.state', { recognizing: false })
  assert.ok(find('核对语音'))
  find('忽略').props.onClick()
  assert.ok(find('继续'))
})

for (const actionsPaused of [false, true]) test(
  'Native Live interrupts local playback and gates in-flight packets until acknowledged, actionsPaused=' + actionsPaused, async () => {
  const sent = [], starts = [], stops = []
  let processor
  const socket = { readyState: 1, send(raw) { sent.push(JSON.parse(raw)) } }
  const node = () => ({ gain: {}, connect() {}, disconnect() {} })
  class AudioContext {
    constructor() { this.sampleRate = 48000; this.currentTime = 1 }
    createMediaStreamSource() { return node() }
    createScriptProcessor() { processor = node(); return processor }
    createGain() { return node() }
    createBuffer(_, n, rate) { return { duration: n / rate, getChannelData() { return new Float32Array(n) } } }
    createBufferSource() { return { ...node(), start(when) { starts.push(when) }, stop() { stops.push(1) } } }
    close() {}
  }
  const render = hudRenderer(null, null, {
    ok: true, state: { phase: 'idle' }, voice: { available: true, native: true, supportsInterrupt: true },
    realtime: { active: true, connected: true, controlId: 'rt' },
  }, socket, { AudioContext, mediaDevices: { async getUserMedia() { return { getTracks: () => [] } } } })
  render()
  socket.onopen()
  byClass(render(), 'dsh-dp-launcher').props.onClick({ detail: 0 })
  await new Promise(resolve => setImmediate(resolve))
  const { sessionSeq } = sent.at(-1).data
  assert.ok(Number.isInteger(sessionSeq))
  const message = (type, data) => socket.onmessage({ data: JSON.stringify({ type, data }) })
  const packet = () => message('realtime.audio', { sessionSeq, dataBase64: 'AAAAAA==' })
  packet(); packet()
  assert.equal(starts.length, 2)
  // Physical takeover can pause actions while the pointer moves to Interrupt.
  if (actionsPaused) message('realtime.state', { actionsPaused: true })
  findButtons(render()).find(b => textOf(b) === '打断回复').props.onClick()
  assert.equal(stops.length, 2)
  assert.deepEqual(sent.at(-1), { type: 'voice.interrupt', data: { sessionSeq } })
  message('voice.interrupted', { sessionSeq: sessionSeq + 1, accepted: true })
  packet()
  assert.equal(starts.length, 2)
  message('voice.interrupted', { sessionSeq, accepted: true })
  packet()
  assert.equal(starts.length, 3)
  assert.equal(starts[0], starts[2])
  message('voice.bargein', { sessionSeq, mode: 'realtime' })
  assert.equal(stops.length, 3)
  if (actionsPaused) assert.ok(findButtons(render()).some(b => textOf(b) === '继续'))
  socket.bufferedAmount = 70000
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(1024) } })
  assert.deepEqual(sent.at(-1), { type: 'voice.cancel', data: { sessionSeq } })
  assert.equal(processor.onaudioprocess, null)
  packet()
  assert.equal(starts.length, 3)
  assert.ok(sent.every(event => event.type !== 'voice.stop'))
})

test('playback reference rejects delayed scaled echoes and preserves overlapping speech', () => {
  const detect = vm.runInNewContext('(' + source.slice(source.indexOf('function playbackEcho'), source.indexOf('/** One binary media frame')) + ')')
  const samples = Float32Array.from({length: 2400}, (_, i) => 0.3 * Math.sin(i * 0.119 + i * i * 0.00002))
  const player = { context: { currentTime: 1.16 }, reference: [{ start: 1, end: 1.1, samples, rate: 24000 }] }
  const input = samples.map(x => x * 0.2)
  assert.equal(detect(input, 24000, player), true)
  assert.equal(detect(input.map((x, i) => x + Math.sin(i * 0.05) * 0.08), 24000, player), false)
  player.context.currentTime = 2
  assert.equal(detect(input, 24000, player), false)
  assert.equal(player.reference.length, 0)
})

test('local progress cues use step numbers and fixed status only', () => {
  const cue = vm.runInNewContext('(' + source.slice(source.indexOf('function progressCue'), source.indexOf('function playbackEcho')) + ')')
  for (const phase of ['acting', 'paused', 'stopped', 'waiting', 'idle']) assert.equal(cue(phase, 3, true), '')
  for (const step of [0, 1, 2, 4, 'secret']) assert.equal(cue('thinking', step, false), '')
  assert.match(cue('thinking', 3, true), /3 步/)
  assert.match(cue('done', 7, false), /finished/)
  assert.match(cue('error', 0, true), /出错/)
})

test('model suggestions isolate routes and drop failed retests and sensitive data', () => {
  const rank = vm.runInNewContext('(' + source.slice(source.indexOf('function rankProbes'), source.indexOf('function progressCue')) + ')')
  const first = rank([], 'A', 'a', { matched: true, elapsedMs: 250, key: 'hidden' })
  const both = rank(first, 'A', 'b', { matched: true, elapsedMs: 80 })
  assert.equal(both[0].id, 'b')
  assert.doesNotMatch(JSON.stringify(both), /hidden/)
  assert.equal(rank(both, 'A', 'b', { matched: false, elapsedMs: 2 })[0].id, 'a')
  assert.equal(rank(both, 'B', 'x', null).length, 0)
})
