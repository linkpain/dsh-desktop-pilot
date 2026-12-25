// Developer-only adapter for a Windows DSH Desktop installation. Other DSH
// providers can pass an existing context directly to runAcceptance().
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { listModels } from '../lib/v2/dsh-models.js'
import { runAcceptance } from './accept-live.mjs'

const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, provider: { type: 'string' }, model: { type: 'string' },
  limit: { type: 'string' }, 'files-only': { type: 'boolean' }, help: { type: 'boolean' },
} })
const { provider, model } = values
const limit = Number(values.limit)
if (values.help || !values.live || !['workbuddy', 'workbuddy-global'].includes(provider) ||
    !model?.trim() || !Number.isInteger(limit) || limit < 1 || limit > 15) {
  console.log('node scripts/accept-workbuddy.mjs --live --provider <workbuddy|workbuddy-global> --model <id> --limit <1..15> [--files-only]')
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
  console.log(await runAcceptance(ctx, { provider, model }, { limit, filesOnly: values['files-only'] }))
  result = 0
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
