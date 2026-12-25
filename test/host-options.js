import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Never let a host test read the developer's model selection or record real usage.
export function isolatedHostOptions(t) {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-pilot-host-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { env: {}, settingsPath: join(dir, 'settings.json'), usagePath: join(dir, 'usage.json') }
}
