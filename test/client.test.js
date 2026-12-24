import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const clientPath = fileURLToPath(new URL('../client.js', import.meta.url))
const source = readFileSync(clientPath, 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

function loadClient(language = 'zh-CN') {
  let loaded
  const window = { __ModuleLoader__: { load(definition) { loaded = definition } } }
  vm.runInNewContext(source, { window, navigator: { language }, console, setTimeout, clearTimeout, setInterval, clearInterval, URL, TextEncoder, TextDecoder, btoa }, { filename: clientPath })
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
  return { loaded, module }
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
  assert.equal(buttons[0].props.title, '打开 Desktop Pilot')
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
  assert.equal(buttons[0].props.title, 'Open Desktop Pilot')
  assert.equal(buttons[0].props['aria-label'], 'Start Desktop Pilot')
  assert.match(textOf(tree), /Start/)
  assert.equal(textOf(tree).includes('Desktop Pilot'), false)
  assert.equal(textOf(tree).includes('打开 Desktop Pilot'), false)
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
