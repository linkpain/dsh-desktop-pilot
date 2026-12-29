/** Persistent JSON-lines client for native/DesktopPilotHelper.ps1. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const CAPTURE_TIMEOUT_MS = 15_000
const ACTION_TIMEOUT_MS = 25_000
const POLL_TIMEOUT_MS = 4_000

export class HelperClient {
  constructor({ scriptPath, spawnImpl = spawn }) {
    this.scriptPath = scriptPath
    this.spawnImpl = spawnImpl
    this.child = null
    this.reader = null
    this.starting = null
    this.nextId = 1
    this.pending = new Map()
    this.stderrTail = ''
    this.readyInfo = null
    this.closed = false
  }

  /** Whether a live helper process is attached. */
  running() {
    return Boolean(this.child && this.child.exitCode === null && !this.child.killed)
  }

  /** Spawn PowerShell on first use and keep it warm for subsequent frames. */
  async ensure(privacy) {
    if (this.closed) throw new Error('原生助手已关闭')
    if (this.starting) return await this.starting
    if (this.running()) return
    this.readyInfo = null
    this.starting = new Promise((resolve, reject) => {
      let settled = false
      const child = this.spawnImpl('powershell.exe', [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath,
      ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      this.child = child
      this.stderrTail = ''
      child.stderr?.on('data', chunk => {
        this.stderrTail = (this.stderrTail + chunk.toString()).slice(-4000)
      })
      child.stdin?.on('error', error => { if (this.child === child) this._rejectAll(new Error(`原生助手输入失败：${error.message}`)) })
      child.on('error', error => {
        if (this.child !== child) return
        if (!settled) { settled = true; reject(new Error(`无法启动 PowerShell 原生助手：${error.message}`)) }
        this._rejectAll(new Error(`原生助手进程错误：${error.message}`))
      })
      this.reader = createInterface({ input: child.stdout })
      this.reader.on('line', line => { if (this.child === child) this._onLine(line) })
      child.on('exit', (code, signal) => {
        // A late exit from a retired worker cannot cancel a new process's requests.
        if (this.child !== child) return
        this.child = null
        this.readyInfo = null
        const detail = this.stderrTail.trim().split(/\r?\n/).slice(-3).join(' ')
        this._rejectAll(new Error(`原生助手已退出（code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''}）${detail ? `：${detail}` : ''}`))
        if (!settled) {
          settled = true
          reject(new Error(`原生助手启动后立即退出（code=${code ?? 'null'}）${detail ? `：${detail}` : ''}`))
        }
      })
      // The first ping is part of startup, so a syntax or compile error surfaces here.
      this._sendRaw({ id: this.nextId++, cmd: 'ping', ...(privacy ? { privacy } : {}) }, 20_000).then(info => {
        settled = true
        this.readyInfo = info
        resolve()
      }, error => {
        if (!settled) { settled = true; reject(error) }
        try { child.kill() } catch { /* ignore */ }
      })
    }).finally(() => { this.starting = null })
    return await this.starting
  }

  _onLine(line) {
    let message
    try { message = JSON.parse(line) } catch {
      this.stderrTail = `${this.stderrTail}\n[non-json stdout] ${line}`.slice(-4000)
      return
    }
    const waiter = this.pending.get(message.id)
    if (!waiter) return
    this.pending.delete(message.id)
    clearTimeout(waiter.timer)
    waiter.resolve(message)
  }

  _rejectAll(error) {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
    this.pending.clear()
  }

  _sendRaw(payload, timeoutMs) {
    return new Promise((resolve, reject) => {
      const child = this.child
      if (!child || child.exitCode !== null) {
        reject(new Error('原生助手没有在运行'))
        return
      }
      const timer = setTimeout(() => {
        this.pending.delete(payload.id)
        reject(new Error(`原生助手响应超时（${payload.cmd}）`))
      }, timeoutMs)
      this.pending.set(payload.id, { resolve, reject, timer })
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(payload.id)
        reject(error)
      }
    })
  }

  /** Send one command and await its correlated reply. */
  async request(cmd, args = {}, timeoutMs) {
    // A cold handshake already requested a fresh monitor layout. Never reuse it on warm calls.
    const handshake = cmd === 'ping' && Object.keys(args).every(k => k === 'privacy') && !this.running() && !this.starting
    await this.ensure(handshake ? args.privacy : undefined)
    if (handshake && this.running() && this.readyInfo?.ok) return this.readyInfo
    const timeout = timeoutMs ?? (cmd === 'capture' ? CAPTURE_TIMEOUT_MS : cmd === 'poll' ? POLL_TIMEOUT_MS : ACTION_TIMEOUT_MS)
    return await this._sendRaw({ id: this.nextId++, cmd, ...args }, timeout)
  }

  status() {
    return {
      running: this.running(),
      ready: Boolean(this.readyInfo),
      lastError: this.stderrTail ? this.stderrTail.trim().split(/\r?\n/).slice(-2).join(' ') : null,
    }
  }

  async dispose() {
    this.closed = true
    const child = this.child
    this._rejectAll(new Error('原生助手已关闭'))
    try { this.reader?.close() } catch { /* ignore */ }
    if (child) {
      try { child.stdin?.end() } catch { /* ignore */ }
      try { child.kill() } catch { /* ignore */ }
    }
    this.child = null
    this.readyInfo = null
  }
}
