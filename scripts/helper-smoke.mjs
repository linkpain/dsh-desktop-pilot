// Manual smoke test for native/DesktopPilotHelper.ps1. Read-only by default.
// Usage: node scripts/helper-smoke.mjs [--input]
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { existsSync, unlinkSync } from 'node:fs'

const here = dirname(fileURLToPath(import.meta.url))
const script = join(here, '..', 'native', 'DesktopPilotHelper.ps1')
const child = spawn('powershell.exe', [
  '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })

let stderr = ''
child.stderr.on('data', chunk => { stderr += chunk.toString() })
const lines = createInterface({ input: child.stdout })
const pending = new Map()
let nextId = 1
lines.on('line', line => {
  let message
  try { message = JSON.parse(line) } catch { console.error('NON-JSON:', line); return }
  const waiter = pending.get(message.id)
  if (waiter) { pending.delete(message.id); waiter(message) }
})
child.on('exit', (code) => {
  if (pending.size) console.error('helper exited with pending requests', code, stderr)
})
function request(cmd, extra = {}) {
  return new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout: ${cmd}\n${stderr}`)) }, 15000)
    pending.set(id, message => { clearTimeout(timer); resolve(message) })
    child.stdin.write(JSON.stringify({ id, cmd, ...extra }) + '\n')
  })
}

try {
  const ping = await request('ping')
  console.log('PING', JSON.stringify(ping))
  const capture = await request('capture')
  console.log('CAPTURE', JSON.stringify({ ...capture, path: capture.path ? '<temp jpeg>' : capture.path }))
  if (capture.path && capture.ok) {
    console.log('file exists', existsSync(capture.path), 'bytes', capture.path ? (await import('node:fs')).statSync(capture.path).size : 0)
    unlinkSync(capture.path)
  }
  const watch = await request('watch.start', { fps: 4 })
  console.log('WATCH.START', JSON.stringify(watch))
  const frame = await request('frame', { since: -1 })
  console.log('FRAME', JSON.stringify({ ...frame, path: frame.path ? '<temp jpeg>' : frame.path }))
  if (frame.path && frame.ok) {
    console.log('frame exists', existsSync(frame.path), 'bytes', (await import('node:fs')).statSync(frame.path).size)
    unlinkSync(frame.path)
  }
  console.log('WATCH.STOP', JSON.stringify(await request('watch.stop')))
  if (process.argv.includes('--input')) {
    // Moves the pointer only; never clicks or types.
    console.log('MOVE', JSON.stringify(await request('move', { x: ping.screen.width - 20, y: ping.screen.height - 20 })))
    console.log('RESTORE', JSON.stringify(await request('move', ping.cursor)))
  }
  console.log('POLL', JSON.stringify(await request('poll')))
} catch (error) {
  console.error('SMOKE FAILED:', error.message)
  process.exitCode = 1
} finally {
  try { await request('exit') } catch { /* ignore */ }
  child.kill()
}
