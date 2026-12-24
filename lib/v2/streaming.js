/**
 * Desktop Pilot v2 — streaming planner helpers.
 *
 * A planner response is JSON Lines (one complete action object per line or
 * object). The parser yields each object as soon as it becomes complete so the
 * engine can execute it before the model finishes writing. StreamGuard drops
 * duplicate actions inside one turn and anything from a stale epoch.
 */
import { createHash } from 'node:crypto'
import { extractJsonObjects } from '../protocol.js'

/**
 * Incrementally extract complete JSON objects from streamed model text.
 * Text between objects (prose, Markdown fences) is ignored.
 */
export class StreamingObjectParser {
  constructor() {
    this.buffer = ''
    this.processed = 0
  }

  /** Feed one text chunk; returns the JSON objects completed by this chunk. */
  push(chunk) {
    if (typeof chunk !== 'string' || chunk.length === 0) return []
    this.buffer += chunk
    const all = extractJsonObjects(this.buffer)
    if (all.length <= this.processed) return []
    const fresh = all.slice(this.processed)
    this.processed = all.length
    return fresh
  }

  /** Full model text received so far (for diagnostics / event logs). */
  get text() {
    return this.buffer
  }
}

/**
 * Per-turn dedupe guard. The same action object may only run once per turn;
 * an action is also rejected when its epoch is no longer the current epoch.
 */
export class StreamGuard {
  constructor() {
    this.epoch = null
    this.seen = new Set()
    this.droppedDuplicate = 0
    this.droppedStale = 0
  }

  beginTurn(epoch) {
    this.epoch = epoch
    this.seen.clear()
  }

  static fingerprint(action) {
    const copy = { ...action }
    delete copy.say
    return createHash('sha1').update(JSON.stringify(copy)).digest('hex')
  }

  /** Whether this action should be dispatched. */
  accept(action, epoch) {
    if (epoch !== this.epoch) {
      this.droppedStale += 1
      return false
    }
    const fingerprint = StreamGuard.fingerprint(action)
    if (this.seen.has(fingerprint)) {
      this.droppedDuplicate += 1
      return false
    }
    this.seen.add(fingerprint)
    return true
  }
}
