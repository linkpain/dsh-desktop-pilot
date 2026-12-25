// Developer-only adapter for a Windows DSH Desktop installation. Other DSH
// providers can pass an existing context directly to runAcceptance().
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { listModels } from '../lib/v2/dsh-models.js'
import { runSuite } from './accept-journey.mjs'
import { runAcceptance } from './accept-live.mjs'

const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, provider: { type: 'string' }, model: { type: 'string' },
  scenario: { type: 'string' }, runs: { type: 'string' },
  limit: { type: 'string' }, 'files-only': { type: 'boolean' }, help: { type: 'boolean' },
} })
const { provider, model, scenario } = values
const runs = Number(values.runs)
const batch = scenario !== undefined || values.runs !== undefined
const limit = Number(values.limit)
if (values.help || !values.live || !['workbuddy', 'workbuddy-global'].includes(provider) ||
    !model?.trim() || !Number.isInteger(limit) || limit < 1 || limit > (batch ? 120 : 15) ||
    (batch && (!['files', 'form', 'conversation'].includes(scenario) || !Number.isInteger(runs) ||
      runs < 1 || runs > 40 || values['files-only'] || limit < (scenario === 'form' ? 5 : 3)))) {
  console.log('node scripts/accept-workbuddy.mjs --live --provider <workbuddy|workbuddy-global> --model <id> --limit <1..15> [--files-only]')
  console.log('Batch: replace --files-only with --scenario files|form|conversation --runs <1..40> and set --limit up to 120.')
  console.log('Sends test-window crops through the specified DSH route. May consume credits. No automatic fallback.')
  process.exit(values.help ? 0 : 2)
}
if (process.platform !== 'win32') throw Error('Windows required')

const parent = resolve(tmpdir())
const profile = await mkdtemp(join(parent, 'pilot-dsh-test-'))
process.env.DSH_HOME = profile
const modules = join(homedir(), '.dsh', 'profiles', 'node_modules')
const sdk = id => import(pathToFileURL(join(modules, '@deepseek-ai', id, 'lib/index.js')).href)
let phase = 'loading the local DSH SDK'
let result = 1
try {
  const { Context } = await sdk('cordis')
  const { LlmRuntime } = await sdk('dsh-llm')
  const { SettingsProvider } = await sdk('dsh-settings')
  const { LocalAttachmentStore } = await sdk('dsh-attachment-local')
  class MemorySettings extends SettingsProvider {
    async load() { return {} }
    async save() { throw Error('Read-only test settings') }
  }
  const ctx = new Context()
  const adapter = await import(pathToFileURL(join(modules, '../desktop/node_modules/dsh-connect-workbuddy/lib/index.js')).href)
  ctx.plugin(LlmRuntime)
  ctx.plugin(MemorySettings)
  ctx.plugin(LocalAttachmentStore, { dshHome: profile })
  await sleep(300)
  ctx.plugin(adapter, {})
  phase = 'finding the selected vision model in the DSH catalog'
  for (let attempt = 1; attempt <= 6; attempt++) {
    await sleep(2500)
    const choices = await listModels(ctx.llm, provider).catch(() => [])
    if (choices.some(m => m.id === model && m.image)) break
    if (attempt === 6) throw Error('Missing route')
  }
  phase = 'running the Windows tasks'
  if (batch) {
    const summary = await runSuite(ctx, { provider, model }, { scenario, runs, limit })
    console.log(summary)
    result = summary.passed === runs ? 0 : 1
  } else {
    console.log(await runAcceptance(ctx, { provider, model }, { limit, filesOnly: values['files-only'] }))
    result = 0
  }
} catch {
  console.error('Acceptance failed while ' + phase + '. No fallback was attempted.')
} finally {
  // Delete only the unique temporary SDK profile allocated by this run.
  if (dirname(profile) === parent && profile.startsWith(join(parent, 'pilot-dsh-test-'))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.error('Temporary SDK profile needs manual cleanup:', profile)
      result = 1
    })
  }
}
// The installed provider may keep a background polling timer alive.
process.exit(result)
