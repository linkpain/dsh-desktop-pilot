/**
 * Local task review. This store never owns a live run or conversation and
 * never executes a stored action. Persistence is an explicit, per-profile opt-in.
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const LIMIT = 30
const MAX_ACTIONS = 50
const MAX_BYTES = 256 * 1024
const FORMAT = 'desktop-pilot-history-v1'
const ACTIONS = new Set(['open_app', 'switch_app', 'click', 'double_click', 'right_click',
  'move', 'drag', 'scroll', 'type', 'key', 'wait'])
const OUTCOMES = new Set(['finish', 'ask_user', 'stopped', 'limit', 'error', 'done'])
const uuid = value => typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(value)
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 100000 ? n : 0
const time = n => Number.isSafeInteger(n) && n > 0 && n < 8640000000000000 ? n : 0

function scopeKey(scope) {
  return typeof scope === 'string' && scope.trim()
    ? createHash('sha256').update(scope).digest('hex') : ''
}

// An allowlist, not a blacklist of secret formats. Unknown free text, even
// part of one clause, discards the entire draft rather than changing its intent.
const simpleGoal = [
  /^(?:请|帮我|请帮我)?(?:打开|启动|切换到|返回|回到|查看|检查|核对|总结|概括|刷新|显示|读取)\s*(?:一下)?(?:当前|这个|本)?(?:的)?\s*(?:记事本|计算器|画图|文件资源管理器|资源管理器|文件管理器|浏览器|谷歌浏览器|微软浏览器|chrome|edge|页面|网页|屏幕|窗口|桌面|结果|状态)(?:内容|是否打开|是否成功)?$/i,
  /^(?:please )?(?:open|launch|switch to|return to|show|check|review|summari[sz]e|refresh|read) (?:the )?(?:current |this )?(?:notepad|calculator|paint|file explorer|explorer|browser|chrome|google chrome|edge|microsoft edge|page|screen|window|desktop|result|status)$/i,
]

function safeGoal(text) {
  if (typeof text !== 'string' || text.length > 120 || /[\p{C}]/u.test(text)) return ''
  const goal = text.trim()
  const parts = goal.replace(/[。.!！]$/, '').split(/(?:[,，、]\s*)?(?:然后|并且|并)|[,，、]| and (?:then )?/i)
  return parts.length <= 4 && parts.every(part => simpleGoal.some(pattern => pattern.test(part.trim()))) ? goal : ''
}

function timeline(actions) {
  if (!Array.isArray(actions)) return []
  return actions.slice(-MAX_ACTIONS).map(entry => ({
    step: count(entry?.step),
    action: ACTIONS.has(entry?.action) ? entry.action : 'other',
    at: time(entry?.at),
    ok: entry?.ok === true,
    guided: entry?.guided === true,
  }))
}

// Project both live state and the untrusted file through exactly the same schema.
function review(data) {
  const startedAt = time(data?.startedAt)
  const finishedAt = time(data?.finishedAt)
  if (!startedAt || finishedAt < startedAt || !uuid(data.id)) return null
  const events = timeline(data.timeline)
  const typed = Array.isArray(data.timeline) && data.timeline.some(e => e?.action === 'type')
  return {
    id: data.id,
    goal: typed ? '' : safeGoal(data.goal),
    ...(!typed && safeGoal(data.goal) && data.pinned === true ? { pinned: true } : {}),
    outcome: OUTCOMES.has(data.outcome) ? data.outcome : 'done',
    startedAt, finishedAt,
    steps: count(data.steps), turns: count(data.turns), requests: count(data.requests),
    retries: count(data.retries), reviews: count(data.reviews), timeline: events,
  }
}

function readHistory(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Invalid history file')
  const data = JSON.parse(readFileSync(path, 'utf8'))
  if (data?.format !== FORMAT || data.persistent !== true || !uuid(data.revision) ||
      !Array.isArray(data.rows)) throw new Error('Invalid history format')
  return data
}

function writeHistory(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = path + '.' + randomUUID() + '.tmp'
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    try { writeFileSync(fd, JSON.stringify(data), 'utf8') }
    finally { closeSync(fd) }
    renameSync(tmp, path)
  } catch (error) {
    try { unlinkSync(tmp) } catch { /* best effort */ }
    throw error
  }
}

export function createTaskHistory({ settingsPath } = {}) {
  const path = typeof settingsPath === 'string' && settingsPath ? settingsPath + '.history.json' : ''
  let rows = []
  let revision = null
  let warning = ''

  if (path) {
    try {
      const data = readHistory(path)
      if (data) {
        revision = data.revision
        const ids = new Set()
        for (const row of data.rows.slice(0, LIMIT)) {
          if (typeof row?.scope !== 'string' || !/^[\da-f]{64}$/.test(row.scope)) continue
          const item = review(row.item)
          if (!item || ids.has(item.id)) continue
          if (item.pinned && rows.filter(r => r.item.pinned).length >= 5) delete item.pinned
          ids.add(item.id)
          rows.push({ scope: row.scope, item })
        }
      }
    } catch {
      warning = '无法读取本地任务历史，已改用内存。可关闭并清空历史后再开启。'
    }
  }

  function save(next) {
    if (!path) {
      warning = '当前没有可用的本地历史路径。'
      return false
    }
    try {
      // A stale host must not restore entries deleted by another host.
      if ((readHistory(path)?.revision ?? null) !== revision) {
        revision = null
        rows = []
        warning = '本地任务历史已在其他窗口更改，本次修改未保存。请重启后重试。'
        return false
      }
      const data = { format: FORMAT, persistent: true, revision: randomUUID(),
        rows: next.filter(row => !row.volatile) }
      writeHistory(path, data)
      revision = data.revision
      warning = ''
      return true
    } catch {
      warning = '无法更新本地任务历史，磁盘上可能仍有旧记录。请检查文件权限或关闭并清空历史。'
      return false
    }
  }

  function setPersistent(enabled) {
    if (enabled === true) return Boolean(revision && !warning) || save(rows)
    if (enabled !== false) return false
    rows = []
    revision = null
    try {
      if (path && lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path)
      warning = ''
      return true
    } catch {
      warning = '内存历史已清空，但无法删除本地历史文件。请检查文件权限后重试。'
      return false
    }
  }

  function record(scope, state, { outcome, privateGoal = false } = {}) {
    const key = scopeKey(scope)
    if (!key || !['done', 'error'].includes(state?.phase) || state.canResume || state.confirm) return false
    const item = review({
      id: randomUUID(), goal: privateGoal ? '' : state.transcript,
      outcome: state.phase === 'error' ? 'error' : outcome,
      startedAt: state.startedAt, finishedAt: state.finishedAt,
      steps: state.step, turns: state.turn, requests: state.usage?.requests,
      retries: state.retries, reviews: state.reviews, timeline: state.actions,
    })
    if (!item) return false
    const row = { scope: key, item }
    rows = [row, ...rows]
    if (rows.length > LIMIT) rows.splice(rows.findLastIndex(r => !r.item.pinned), 1)
    if (!revision) row.volatile = true
    else if (!save(rows)) {
      row.volatile = true
      return false
    }
    return true
  }

  // Revalidate on read as well as write. A different host may have deleted
  // a draft, disabled storage or replaced the file while this instance slept.
  function validateCache() {
    if (!revision) return
    try {
      if (readHistory(path)?.revision === revision) return
    } catch { /* fail closed on corrupt files */ }
    revision = null
    rows = rows.filter(row => row.volatile)
    warning = '本地历史已更改或无法读取。已隐藏旧记录，请重新启动后查看。'
  }

  function list(scope) {
    validateCache()
    const key = scopeKey(scope)
    return {
      persistent: Boolean(revision), warning, limit: LIMIT, total: rows.length,
      items: rows.filter(row => row.scope === key)
        .sort((a, b) => Number(!!b.item.pinned) - Number(!!a.item.pinned)).map(row => structuredClone(row.item)),
    }
  }

  function draft(scope, id) {
    validateCache()
    const key = scopeKey(scope)
    return rows.find(row => row.scope === key && row.item.id === id)?.item.goal ?? ''
  }

  // Pinning does not make a pre-opt-in, memory-only entry persistent.
  function pin(scope, id, enabled) {
    validateCache()
    const key = scopeKey(scope)
    const row = rows.find(r => r.scope === key && r.item.id === id)
    if (!row?.item.goal || typeof enabled !== 'boolean') return false
    if (!!row.item.pinned === enabled) return true
    if (enabled && rows.filter(r => r.item.pinned).length >= 5) return false
    const next = structuredClone(rows)
    const item = next[rows.indexOf(row)].item
    if (enabled) item.pinned = true
    else delete item.pinned
    if (revision && !save(next)) return false
    rows = next
    return true
  }

  function remove(scope, id) {
    const key = scopeKey(scope)
    const next = rows.filter(row => row.scope !== key || row.item.id !== id)
    if (next.length === rows.length || (revision && !save(next))) return false
    rows = next
    return true
  }

  function clear() {
    if (!revision) return setPersistent(false)
    if (!save([])) return false
    rows = []
    return true
  }

  return { record, list, draft, pin, remove, clear, setPersistent }
}
