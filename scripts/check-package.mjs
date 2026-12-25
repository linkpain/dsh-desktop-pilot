/**
 * Static release checks for the Desktop Pilot bundle. No network access, no
 * writes, and no DSH runtime needed: useful before installing or publishing.
 */
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = name => readFileSync(join(root, name), 'utf8')
const json = name => JSON.parse(read(name))
const checks = []
const ok = (name, fn) => {
  try { fn(); checks.push({ name, ok: true }) } catch (error) { checks.push({ name, ok: false, error }) }
}

const pkg = json('package.json')
const name = pkg.name
const version = pkg.version

ok('standalone branch cannot be published as a plugin', () => {
  assert.equal(name, 'dsh-desktop-pilot')
  assert.match(version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  assert.equal(pkg.private, true, 'only main can publish the plugin')
  assert.equal(pkg.license, 'MIT')
  assert.ok(json('lib/v2/provider-presets.json').length > 0)
  assert.match(pkg.description, /Windows desktop control/)
  assert.ok(Array.isArray(pkg.keywords) && pkg.keywords.includes('dsh-plugin'))
  assert.equal(pkg.repository?.url, 'git+https://github.com/linkpain/dsh-desktop-pilot.git')
  assert.equal(pkg.homepage, 'https://github.com/linkpain/dsh-desktop-pilot#readme')
  assert.equal(pkg.publishConfig, undefined)
  assert.ok(read('standalone/Main.xaml').includes('独立版   /   ' + version))
  const runtime = read('standalone/Runtime.cs')
  const numeric = version.split('-')[0] + '.0'
  assert.ok(runtime.includes('AssemblyFileVersion("' + numeric + '")'))
  assert.ok(runtime.includes('AssemblyVersion("' + numeric + '")'))
  assert.ok(runtime.includes('AssemblyInformationalVersion("' + version + '")'))
  assert.ok(read('standalone/Pilot.cs').includes('Desktop Pilot ' + version + '  ·  MIT'))
  for (const file of ['model-catalog', 'vision-probe', 'provider-presets.json']) {
    assert.ok(read('standalone/build.ps1').includes(file))
  }
  assert.ok(pkg.files.includes('VALIDATION.md'))
})

ok('all exported files exist', () => {
  assert.equal(typeof pkg.exports['.'], 'string')
  for (const [key, target] of Object.entries(pkg.exports)) {
    if (key === './locale/*.json') continue
    assert.equal(typeof target, 'string', key)
    assert.equal(statSync(join(root, target), { throwIfNoEntry: false })?.isFile(), true, `${key} -> ${target}`)
  }
})

ok('all shipped files exist', () => {
  for (const file of ['README.md', 'LICENSE', 'VALIDATION.md', 'docs/DETAIL.md', 'docs/DETAIL.zh.md', 'icon.svg', 'cordis.patch.yml', 'native/DesktopPilotHelper.ps1', 'native/DesktopPilotDisplay.cs', 'locale/zh.json', 'locale/en.json']) {
    assert.equal(statSync(join(root, file), { throwIfNoEntry: false })?.isFile(), true, file)
  }
})

ok('bundle patch inserts this package as a Cordis row', () => {
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  const patch = read('cordis.patch.yml')
  assert.match(patch, /^- insert:\s*$/m)
  assert.match(patch, new RegExp(`^\\s*(?:-\\s*)?id: ${name}\\s*$`, 'm'))
  assert.match(patch, new RegExp(`^\\s*(?:-\\s*)?name: ['"]?${name}['"]?\\s*$`, 'm'))
})

ok('client declaration targets the Web platform and ships a single lazy module', () => {
  assert.equal(pkg.dsh?.client?.platform, 'web')
  assert.equal(pkg.dsh?.client?.immediately, true)
  assert.ok(pkg.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-conversation'))
  const source = read('client.js')
  assert.equal(source.match(/const VERSION = '([^']+)'/)?.[1], version, 'HUD version matches package.json')
  assert.ok(source.includes(`id: '${name}'`), 'loader id matches package name')
  assert.ok(source.includes("name: 'shell.overlay'"), 'registers the HUD in the overlay slot')
  assert.ok(source.includes('dsh-dp-'), 'uses its own class prefix')
  assert.ok(source.includes('--dsw-alias-bg-overlay'), 'uses DSH theme tokens')
  assert.equal(/^\s*import\s/m.test(source), false, 'browser artifact has no ESM imports')
  assert.equal(/\brequire\(['"](?!react['"])/.test(source), false, 'only React comes from the browser module table')
  assert.equal(source.includes('http://') || source.includes('https://'), false, 'uses same-origin relative routes only')
})

ok('locale metadata is valid for both languages and detail files exist', () => {
  for (const lang of ['en', 'zh']) {
    const meta = json(`locale/${lang}.json`).meta
    assert.equal(typeof meta.title, 'string')
    assert.equal(typeof meta.description, 'string')
    assert.ok(meta.detail && statSync(join(root, meta.detail), { throwIfNoEntry: false })?.isFile(), meta.detail)
  }
  assert.equal(json('locale/zh.json').meta.detail, 'docs/DETAIL.zh.md')
  assert.equal(json('locale/en.json').meta.detail, 'docs/DETAIL.md')
  assert.ok(read('icon.svg').trimStart().startsWith('<svg'))
})

ok('JavaScript and PowerShell sources parse', () => {
  for (const file of [
    'index.js', 'client.js', 'lib/protocol.js', 'lib/helper-client.js',
    'lib/v2/actions.js', 'lib/v2/dsh-models.js', 'lib/v2/engine.js', 'lib/v2/perception.js', 'lib/v2/streaming.js',
    'lib/v2/settings.js', 'lib/v2/safety.js', 'lib/v2/usage.js', 'lib/v2/compatible.js', 'lib/v2/model-protocols.js',
    'lib/v2/prompt.js', 'lib/v2/planning.js', 'lib/v2/ws-server.js', 'lib/v2/audio.js',
    'lib/v2/vad.js', 'lib/v2/stt.js', 'lib/v2/voice.js', 'lib/v2/ws-client.js',
    'lib/v2/realtime/config.js', 'lib/v2/realtime/tools.js', 'lib/v2/realtime/prompt.js',
    'lib/v2/realtime/provider-base.js', 'lib/v2/realtime/gemini-live.js',
    'lib/v2/realtime/openai-realtime.js', 'lib/v2/realtime/service.js',
    'lib/v2/model-catalog.js', 'lib/v2/vision-probe.js',
    'scripts/helper-smoke.mjs', 'scripts/m6-live-smoke.mjs',
  ]) {
    const result = spawnSync(process.execPath, ['--check', join(root, file)], { encoding: 'utf8' })
    assert.equal(result.status, 0, `${file}: ${result.stderr}`)
  }
  const ps = read('native/DesktopPilotHelper.ps1')
  for (const fn of ['Save-UiTarget', 'Test-UiTarget', 'Confirm-UiChange']) {
    assert.ok(ps.includes('function ' + fn + ' {'), 'missing native check ' + fn)
  }
  assert.ok(ps.includes('DesktopPilotNative'), 'native helper C# class is present')
  assert.ok(ps.includes('DesktopPilotWatcher'), 'native helper has the continuous capture watcher')
  assert.ok(ps.includes('DesktopPilotOverlay'), 'native helper has the click-through annotation overlay')
  assert.ok(ps.includes("'watch.start'") && ps.includes("'frame'"), 'native helper exposes watch.start and frame')
  assert.ok(ps.includes('privacy.configure') && ps.includes('PasswordRects'), 'native helper has the M5 privacy mask and sensitive window gate')
  assert.ok(ps.includes('sensitive-app') && ps.includes('[password field]'), 'native helper redacts sensitive captures and UIA password names')
  assert.ok(/^[\x00-\x7F]*$/.test(ps), 'PowerShell 5.1 script stays ASCII-safe across Windows codepages')
})

ok('release bundle contains no credential files or logs', () => {
  const files = pkg.files.join('\n')
  for (const forbidden of ['test', 'scripts', '.gh_token', '.env', 'node_modules']) {
    assert.equal(files.includes(forbidden), false, `files excludes ${forbidden}`)
  }
  assert.equal(files.includes('native'), true)
  assert.equal(read('.gitignore').includes('.gh_token'), true)
})

ok('design notes are not published to npm', () => {
  assert.equal(pkg.files.includes('docs'), false, 'files must not include the whole docs directory')
  assert.equal(pkg.files.includes('docs/V2-DESIGN.zh.md'), false, 'design notes stay out of the npm package')
  assert.equal(pkg.files.includes('docs/V3-DESIGN.zh.md'), false, 'v3 design notes stay out of the npm package')
  assert.equal(pkg.files.join('\n').includes('V2-DESIGN'), false, 'no design notes in files')
  assert.equal(pkg.files.includes('docs/DETAIL.md'), true)
  assert.equal(pkg.files.includes('docs/DETAIL.zh.md'), true)
})

const failed = checks.filter(check => !check.ok)
for (const check of checks) console.log(`${check.ok ? 'ok' : 'FAIL'}  ${check.name}${check.ok ? '' : `\n      ${check.error.message}`}`)
if (failed.length) process.exitCode = 1
else console.log(`\n${checks.length} package checks passed for ${name}@${version}`)
