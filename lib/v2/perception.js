/**
 * Desktop Pilot v2 — perception hub.
 *
 * The native helper captures the selected screen continuously (watcher thread)
 * and only encodes a JPEG when the Host asks for a new frame. PerceptionHub
 * keeps a tiny in-memory ring of the latest frames; the newest frame always
 * wins. No frame is written to DSH attachments here — the engine decides that
 * only when a frame is sent to a model.
 */
import { readFile, unlink } from 'node:fs/promises'

const sleep = ms => new Promise(resolve => setTimeout(resolve, Math.max(1, ms)))

export class PerceptionHub {
  constructor({ helper, logger = console, fps = 8, pollIntervalMs = 150, capacity = 4, monitor = 0 } = {}) {
    if (!helper) throw new Error('PerceptionHub 需要一个原生 helper')
    this.helper = helper
    this.logger = logger
    this.fps = fps
    this.pollIntervalMs = pollIntervalMs
    this.capacity = capacity
    this.monitor = Math.max(0, Number(monitor) || 0)
    this.ring = []
    this.running = false
    this.started = false
    this.holds = 0
    this.timer = null
    this.generation = 0
    this.captureEpoch = 0
    this.lastError = null
    this.privacyBlocked = false
    this._lock = Promise.resolve()
  }

  get latestFrame() {
    return this.ring.length ? this.ring[this.ring.length - 1] : null
  }

  async start({ displayKey, deferFrame = false } = {}) {
    if (this.running && this.layoutError) throw this.layoutError
    if (this.running && displayKey && this.displayKey !== displayKey) throw new Error('显示器已变化，请重新选择显示器')
    this.holds += 1
    if (this.running) {
      // A second live consumer needs the regular stream until both release it.
      if (!deferFrame) this.onDemand = false
      return
    }
    this.onDemand = deferFrame
    this.running = true
    this.layoutError = null
    try {
      const reply = await this.helper.request('watch.start', { fps: this.fps, monitor: this.monitor, displayKey })
      if (String(reply?.error).includes('PILOT_DESKTOP_BUSY')) throw new Error('另一端正在使用桌面，请先在该端结束共享，再重试')
      if (reply?.ok && displayKey && reply.displayKey !== displayKey) {
        await this.helper.request('watch.stop')
        throw new Error('屏幕布局或缩放已变化，请重新选择显示器')
      }
      this.displayKey = reply?.displayKey
      this.frameSize = reply?.width && reply?.height ? [reply.width, reply.height] : null
      if (!reply?.ok || (Number.isInteger(reply.monitor) && reply.monitor !== this.monitor)) {
        if (reply?.ok) await this.helper.request('watch.stop')
        throw new Error('所选显示器不可用或布局已变化，请重新选择显示器')
      }
      this.started = true
    } catch (error) {
      this.running = false
      this.holds = Math.max(0, this.holds - 1)
      if (String(error?.message).includes('PILOT_DESKTOP_BUSY')) throw new Error('另一端正在使用桌面，请先在该端结束共享，再重试')
      throw new Error(`连续抓屏启动失败：${this._errorText(error)}`)
    }
    let polling = false
    this.timer = setInterval(() => {
      if (polling || this.layoutError || this.onDemand) return
      polling = true
      void this.refresh(false).catch(error => { this.lastError = error }).finally(() => { polling = false })
    }, this.pollIntervalMs)
    this.timer.unref?.()
    // Planner immediately requests a fresh checked frame. Live consumers still need the initial image.
    if (deferFrame) return
    try {
      await this.refresh(false)
    } catch (error) {
      await this.stop()
      this.lastError = error
      throw error
    }
  }

  async stop() {
    this.holds = Math.max(0, this.holds - 1)
    if (this.holds > 0) return
    this.running = false
    this.captureEpoch += 1
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    this.ring = []
    this.generation = 0
    if (this.started) {
      this.started = false
      try { await this.helper.request('watch.stop') } catch (error) { this.lastError = error }
    }
  }

  async dispose() {
    this.holds = 0
    await this.stop()
    await this._lock
  }

  _errorText(error) {
    if (!error) return '未知错误'
    const message = typeof error === 'string' ? error : error.message || String(error)
    return String(message).replace(/\s+/g, ' ').trim().slice(0, 300) || '未知错误'
  }

  _withLock(task) {
    const run = this._lock.then(task, task)
    this._lock = run.then(() => {}, () => {})
    return run
  }

  /** Poll the helper for the newest frame. `force` always encodes a JPEG. */
  refresh(force = false, afterAction = false, readCorner) {
    const epoch = this.captureEpoch
    return this._withLock(async () => {
      // Even a forced request must not restart the native watcher after stop.
      if (!this.running || epoch !== this.captureEpoch) return null
      if (this.layoutError) throw this.layoutError
      const reply = await this.helper.request('frame', {
        since: this.generation, force, ...(readCorner ? { readCorner } : {}), ...(afterAction ? { afterAction: true } : {}),
      })
      if (epoch !== this.captureEpoch) {
        if (reply?.changed && reply.path) await unlink(reply.path).catch(() => {})
        return null
      }
      if ((this.frameSize && (reply?.changed || reply?.width != null || reply?.height != null) &&
            (reply.width !== this.frameSize[0] || reply.height !== this.frameSize[1])) ||
          (this.displayKey && (reply?.changed || reply?.displayKey != null) && reply.displayKey !== this.displayKey) ||
          (Number.isInteger(reply?.monitor) && reply.monitor !== this.monitor) ||
          /DISPLAY_(?:CHANGED|UNAVAILABLE)/.test(reply?.error || '')) {
        this.ring = []
        this.layoutError = new Error('显示器布局或缩放已经变化，已停止使用旧画面，请重新选择显示器')
        if (reply?.changed && reply.path) await unlink(reply.path).catch(() => {})
        throw this.layoutError
      }
      if (!reply?.ok) throw new Error(`连续抓屏失败：${reply?.error || '未知错误'}`)
      if (reply.sensitive || reply.blocked) {
        this.privacyBlocked = true
        this.ring = []
        this.generation = 0
        this.lastError = null
        this.lastBlockedReason = reply.reason || 'sensitive-window'
        return null
      }
      this.privacyBlocked = false
      if (!readCorner && typeof reply.generation === 'number') this.generation = Math.max(this.generation, reply.generation)
      if (!reply.generation || !reply.width || !reply.height) {
        throw new Error('连续抓屏还没有产生有效画面')
      }
      if (reply.changed && reply.path) {
        let bytes
        try {
          bytes = await readFile(reply.path)
        } finally {
          await unlink(reply.path).catch(() => {})
        }
        if (epoch !== this.captureEpoch) return null
        if (!bytes?.byteLength) throw new Error('连续抓屏返回了空帧')
        const frame = {
          generation: reply.generation,
          width: reply.width,
          height: reply.height,
          cursor: reply.cursor,
          mime: reply.mime || 'image/jpeg',
          redacted: Boolean(reply.redacted),
          ...(reply.dialog ? { dialog: reply.dialog } : {}),
          ...(typeof reply.browserView === 'string' ? { browserView: reply.browserView } : {}),
          ...(reply.app ? { app: reply.app } : {}),
          ...(Number.isSafeInteger(reply.foregroundHwnd) ? { foregroundHwnd: reply.foregroundHwnd } : {}),
          bytes,
          receivedAt: Date.now(),
        }
        if (readCorner || reply.region) {
          const r = reply.region
          const band = ['tq','bq'].includes(readCorner)
          const w = band || ['tc','bc'].includes(readCorner) ? frame.width : Math.floor(frame.width/2)
          const h = ['ml','mr'].includes(readCorner) ? frame.height : Math.floor(frame.height/(band ? 4 : 2))
          const center = readCorner === 'cc'
          const x = center ? Math.floor((frame.width-w)/2) : readCorner?.[1]==='r' ? frame.width-w : 0
          const y = center ? Math.floor((frame.height-h)/2) : readCorner?.[0]==='b' ? frame.height-h : 0
          if (!['tl','tr','bl','br','ml','mr','tc','bc','cc','tq','bq'].includes(readCorner) || r?.corner !== readCorner ||
              r.width !== w || r.height !== h || w < 1 || h < 1 || r.x !== x || r.y !== y) throw Error('局部截图坐标未通过校验')
          // A cropped frame must never be reused by a full-screen action or a live session.
          return { ...frame, width:w, height:h, cursor:undefined, readCorner, regionOrigin:{x,y} }
        }
        this.ring.push(frame)
        while (this.ring.length > this.capacity) this.ring.shift()
        this.lastError = null
        this.lastChangeAt = Date.now()
        return frame
      }
      return null
    })
  }

  /** Return the newest frame; force asks the helper for a fresh JPEG. */
  async latest({ force = false, afterAction = false, readCorner } = {}) {
    if (readCorner) return this.refresh(true, false, readCorner)
    if (afterAction) return this.refresh(true, true)
    if (force || !this.latestFrame) {
      const fresh = await this.refresh(force || !this.latestFrame)
      if (force) return fresh
    }
    return this.latestFrame
  }

  /** Monitor changes require a new capture session and screen consent. */
  setMonitor(monitor) {
    const next = Math.max(0, Number(monitor) || 0)
    if (next === this.monitor) return
    if (this.running) throw new Error('请先停止看屏，再切换显示器')
    this.captureEpoch++
    this.monitor = next
    this.ring = []
    this.generation = 0
    this.displayKey = undefined
  }

  /** Change the native watcher frame rate. A running watcher restarts. */
  async setFps(fps) {
    const next = fps === 0 ? 0 : Math.min(30, Math.max(2, Number(fps) || 8))
    if (next === this.fps) return
    this.fps = next
    if (!this.running) return
    const epoch = this.captureEpoch
    await this._withLock(async () => {
      if (!this.running || epoch !== this.captureEpoch || this.layoutError) return
      try {
        const reply = await this.helper.request('watch.start', {
          fps: next, monitor: this.monitor, displayKey: this.displayKey,
        })
        if (epoch !== this.captureEpoch) return
        if (!reply?.ok || (this.displayKey && reply.displayKey !== this.displayKey) ||
            (Number.isInteger(reply.monitor) && reply.monitor !== this.monitor) ||
            (this.frameSize && (reply.width !== this.frameSize[0] || reply.height !== this.frameSize[1]))) {
          throw new Error('显示器布局或缩放已经变化，请重新选择显示器')
        }
      } catch (error) {
        if (epoch !== this.captureEpoch) return
        this.ring = []
        this.lastError = this.layoutError = error
      }
    })
  }

  /**
   * Wait until the helper reports a generation newer than the given frame
   * (the background poll updates the ring). Returns the newest frame even if
   * the screen never changed before the timeout.
   */
  async waitForChange(sinceGeneration, timeoutMs = 800) {
    const deadline = Date.now() + timeoutMs
    const epoch = this.captureEpoch
    let nextPoll = 0
    for (;;) {
      if (!this.running || epoch !== this.captureEpoch) return null
      if (this.layoutError) throw this.layoutError
      const frame = this.latestFrame
      if (frame && frame.generation > sinceGeneration) return frame
      if (Date.now() >= deadline) return this.latestFrame
      // Native sampling continues. Encode changed frames only when a planner
      // is waiting for feedback, never throughout a slow model response.
      if (this.onDemand && Date.now() >= nextPoll) {
        nextPoll = Date.now() + Math.max(50, this.pollIntervalMs)
        const changed = await this.refresh(false)
        if (changed && changed.generation > sinceGeneration) return changed
      }
      await sleep(Math.min(50, Math.max(1, deadline - Date.now())))
    }
  }
}
