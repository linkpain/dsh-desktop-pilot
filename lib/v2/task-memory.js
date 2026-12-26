// Only caller-supplied, completed turns live here. No independent cache or model calls.
export const MEMORY_BUDGET = 1600 // UTF-16 units including JSON punctuation and escaping
const PRIVATE = /验证码|密钥|口令|密码|银行卡|令牌|私钥|动态码|身份证|(?:pass(?:word|code)|token|api[ _-]?key|bearer|secret)\b|\b(?:otp|pin|cookie|authorization)\b|(?:sk-|gh[pousr]_|github_pat_|npm_)[\w-]{8,}|(?:\d[ .-]?){13,}|https?:\/\/[^/\s]+:[^/\s]+@|[?&](?:key|sig|signature|auth)=/i
const LABEL = /编号|文件名|单号|票号|货号|代号|file ?name|\bticket\b|\bid\b/i
const TICKET = /^(?:[a-z]{1,10}[-_]?)?\d{1,10}$/i
const DOCUMENT = /^[\p{L}\p{N}][\p{L}\p{N} _-]*\.(?:txt|md|log|csv|tsv|json|pdf|docx?|xlsx?|pptx?|rtf|odt|png|jpe?g|webp)$/iu
const SEPARATOR = ' · '

function clean(value) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/[\p{Cf}\p{Cs}]/gu, '').replace(/[\p{Cc}\u2028\u2029]/gu, ' ').trim()
  return PRIVATE.test(text.normalize('NFKC')) ? '' : text
}

function clip(text, limit) {
  const chars = Array.from(text)
  if (chars.length <= limit) return text
  // A repeated suffix carries no further detail. Otherwise preserve closing constraints.
  const tail = chars.slice(-Math.floor(limit * 0.4))
  if (tail.slice(0, -1).every(c => c === tail[0]) && [tail[0], '…'].includes(tail.at(-1))) {
    return chars.slice(0, limit - 1).join('') + '…'
  }
  return chars.slice(0, limit - 1 - tail.length).join('') + '…' + tail.join('')
}

function references(goal, reply, observed, carried) {
  const found = new Set()
  function add(value) {
    if (!value || value.length > 48 || found.size >= 2) return
    if ((TICKET.test(value) || DOCUMENT.test(value)) && clean(value) === value) found.add(value)
  }
  if (LABEL.test(goal)) add(observed)
  // Carried references belong to this specific older turn and expire with it.
  for (const value of carried.split(SEPARATOR)) add(value)
  for (const text of [goal, reply]) {
    const labeled = /(?:编号|文件名|单号|票号|货号|代号|file ?name|\bticket\b|\bid\b)\s*(?:为|是|is\b)?\s*[:：=#]?\s*(?:[“"「《]([^”"」》]{1,48})[”"」》]|([\p{L}\p{N}_.-]{1,48})(?![\p{L}\p{N}_.\/\\-]))/giu
    for (const m of text.matchAll(labeled)) add(m[1] ?? m[2].replace(/\.$/, ''))
  }
  return [...found]
}

function summarize({ goal, reply, question, refs }, limit) {
  const turn = { goal: clip(goal, limit), reply: clip(reply, limit), question }
  const missing = refs.filter(value => !turn.goal.includes(value) && !turn.reply.includes(value))
  if (missing.length) turn.references = missing.join(SEPARATOR)
  return turn
}

// Keep the latest three distinct pairs. Never promote history to actions, approval or run.reference.
export function rememberTurn(previous, current) {
  const unique = new Map()
  for (const item of [...previous.slice(-3), current]) {
    const goal = clean(item?.goal)
    const reply = clean(item?.reply)
    if (!goal || !reply) return []
    const question = item.question === true
    const refs = references(goal, reply, item === current ? clean(item.reference) : '',
      item === current ? '' : clean(item.references))
    const entry = { goal, reply, question, refs }
    const key = JSON.stringify(summarize(entry, 360))
    unique.delete(key)
    unique.set(key, entry)
  }
  const recent = [...unique.values()].slice(-3)
  const turns = recent.map(item => summarize(item, 360))
  // Compress older entries first. Short fields keep their full text.
  for (let i = 0; i < turns.length; i++) {
    for (const limit of [240, 160, 96, 64]) {
      if (JSON.stringify(turns).length <= MEMORY_BUDGET) return turns
      turns[i] = summarize(recent[i], limit)
    }
  }
  return JSON.stringify(turns).length <= MEMORY_BUDGET ? turns : []
}
