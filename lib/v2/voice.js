/**
 * Desktop Pilot v2 — VoiceBus (M2).
 *
 * Audio arrives as binary WebSocket media frames (PCM16, 16 kHz mono). In
 * continuous mode an energy VAD segments utterances; push-to-talk mode uses
 * the client's explicit start/stop boundaries. Each utterance is sent to the
 * STT provider. Bind the engine state at speech onset, before recognition
 * starts, so a late transcript cannot take over a different task.
 */
import { randomUUID } from 'node:crypto'
import { decodeMediaFrame, pcm16DurationMs } from './audio.js'
import { EnergyVad } from './vad.js'

const DEFAULT_VAD = { threshold: 0.02, startMs: 80, endMs: 600, adaptive: true }

function errorText(error) {
  if (!error) return '未知错误'
  const message = typeof error === 'string' ? error : error.message || String(error)
  return String(message).replace(/\s+/g, ' ').trim().slice(0, 300) || '未知错误'
}

export function createVoiceBus({
  engine,
  stt = null,
  realtime = null,
  sendPrivate = null,
  logger = console,
  vad = {},
  preRollMs = 240,
  now = () => Date.now(),
} = {}) {
  if (!engine) throw new TypeError('VoiceBus 需要一个引擎')
  const sessions = new Map()
  let disposed = false
  let unsubscribeEngine = null

  const supportsReview = typeof engine.beginSpeech === 'function' && typeof engine.finishSpeech === 'function'

  function status() {
    const states = [...sessions.values()]
    const active = states.find(state => state.active)
    // A released push-to-talk mic is no longer active, but transcription
    // and checkpoint hand-off can still be awaiting completion.
    const pending = states.find(state => state.finalizing && [...state.finalizing].some(item => !item.cancelled))
    const rt = realtime?.status?.()
    const mode = engine.getSettings?.()?.brainMode === 'planner' ? 'planner' : 'native'
    const realtimeAvailable = mode === 'native' && Boolean(rt?.available)
    const baseAvailable = Boolean(stt)
    return {
      available: !engine.getSettings?.()?.localOnly && (realtimeAvailable || baseAvailable),
      supportsReview,
      supportsInterrupt: typeof realtime?.interruptForVoice === 'function',
      provider: realtimeAvailable ? `realtime:${rt.backend}` : (stt?.id ?? null),
      streaming: realtimeAvailable ? true : Boolean(stt?.streaming),
      supportsPartial: realtimeAvailable ? true : Boolean(stt?.supportsPartial ?? stt?.streaming),
      native: realtimeAvailable,
      brainMode: mode,
      fallback: mode === 'native' && !realtimeAvailable,
      fallbackReason: mode === 'native' && !realtimeAvailable ? (rt?.reason || 'Realtime 不可用') : null,
      listening: Boolean(active && !active.muted),
      muted: Boolean(active?.muted),
      mode: active?.mode ?? null,
      sessionSeq: active?.sessionSeq ?? pending?.sessionSeq ?? null,
      recognizing: Boolean(pending),
      speech: Boolean(active?.speech),
      updatedAt: now(),
    }
  }

  function publish(type, data = {}) {
    try {
      engine.publish(type, data)
    } catch (error) {
      logger?.warn?.('[dsh-desktop-pilot] voice publish failed:', errorText(error))
    }
  }

  // A release of push-to-talk may complete after the client closed its mic.
  // Bind all draft content to the original connection, never a later owner.
  function reply(state, type, data) {
    const payload = { ...data, sessionSeq: state.sessionSeq }
    if (!sendPrivate) return publish(type, payload)
    try { sendPrivate(state.connection, type, payload) } catch { /* disconnected */ }
  }

  function publishState() {
    publish('voice.state', status())
  }

  function publishError(message, code, sessionSeq) {
    publish('voice.error', { message, ...(code ? { code } : {}), ...(sessionSeq != null ? { sessionSeq } : {}) })
  }

  // A realtime provider can stop on its own (F9, reconnect exhaustion, closed
  // socket). Drop any voice session that was using it so /status and voice.state
  // do not report a stale "listening" flag.
  if (typeof engine.subscribe === 'function') {
    unsubscribeEngine = engine.subscribe(event => {
      if (event?.type !== 'realtime.stopped') return
      let changed = false
      for (const [connection, state] of sessions) {
        if (!state.realtime || (event.data?.sessionSeq != null && event.data.sessionSeq !== state.sessionSeq)) continue
        sessions.delete(connection)
        state.active = false
        changed = true
      }
      if (changed) publishState()
    })
  }

  function createUtterance(state) {
    const controller = new AbortController()
    const id = randomUUID()
    let utterance
    const session = stt.createSession({
      sampleRate: state.sampleRate,
      channels: state.channels,
      language: state.language,
      signal: controller.signal,
      onPartial: (text) => {
        if (!utterance || utterance.cancelled || utterance.finished) return
        const clean = typeof text === 'string' ? text.trim() : ''
        if (!clean || clean.length > 2000 || clean === utterance.lastPartial) return
        utterance.lastPartial = clean
        if (utterance.ticket) engine.speechMarker?.(clean, utterance.ticket)
        const cue = engine.speechPreview?.(utterance.ticket, clean)
        reply(state, 'transcript.partial', { utteranceId: id, text: clean, ...(cue ? { cue } : {}) })
      },
    })
    if (!session || typeof session.push !== 'function' || typeof session.finish !== 'function') {
      throw new Error('STT provider 返回了无效的会话')
    }
    utterance = { id, session, controller, cancelled: false, finished: false, lastPartial: '' }
    return utterance
  }

  function startUtterance(state, initialChunks = []) {
    if (state.utterance) return state.utterance
    // A previous STT request or engine hand-off can still be awaiting a
    // network response. Only the latest speech may issue a command.
    for (const pending of state.finalizing) cancelRecognition(pending)
    let utterance
    try {
      utterance = createUtterance(state)
      bargeIn(state, utterance)
    } catch (error) {
      cancelRecognition(utterance)
      publishError(`语音识别启动失败：${errorText(error)}`, 'STT_START_FAILED', state.sessionSeq)
      return null
    }
    if (!state.active) {
      cancelRecognition(utterance)
      return null
    }
    state.utterance = utterance
    state.speech = true
    publishState()
    for (const chunk of initialChunks) feed(state, chunk)
    return utterance
  }

  function failUtterance(state, utterance, error) {
    if (utterance.cancelled) return
    publishError(`语音识别失败：${errorText(error)}`, 'STT_FAILED', state.sessionSeq)
    if (state.utterance === utterance) {
      state.utterance = null
      state.speech = false
      publishState()
    }
    utterance.cancelled = true
    try { utterance.session.cancel?.() } catch { /* ignore */ }
    try { utterance.controller.abort(error) } catch { /* ignore */ }
  }

  function feed(state, chunk) {
    const utterance = state.utterance
    if (!utterance || utterance.finished || utterance.cancelled) return
    try {
      const result = utterance.session.push(chunk)
      if (result && typeof result.then === 'function') {
        result.catch(error => failUtterance(state, utterance, error))
      }
    } catch (error) {
      failUtterance(state, utterance, error)
    }
  }

  function cancelRecognition(utterance) {
    if (!utterance || utterance.cancelled) return
    utterance.cancelled = true
    try { utterance.session.cancel?.() } catch { /* ignore */ }
    try { utterance.controller.abort(new Error('cancelled')) } catch { /* ignore */ }
  }

  function cancelUtterance(state) {
    cancelRecognition(state.utterance)
    state.utterance = null
    state.speech = false
    for (const pending of state.finalizing ?? []) cancelRecognition(pending)
  }

  async function startVoiceCommand(state, text, utterance) {
    try {
      if ('ticket' in utterance) {
        const result = await engine.finishSpeech(utterance.ticket, text, utterance.controller.signal)
        if (!disposed && !utterance.cancelled && (result?.kind === 'draft' || result?.kind === 'notice')) {
          reply(state, 'voice.' + result.kind, result)
        }
        return
      }
      const active = engine.activeRun
      if (active) {
        engine.stop('voice')
        if (active.promise && typeof active.promise.then === 'function') {
          await active.promise.catch(() => {})
        }
      }
      if (!disposed && !utterance.cancelled) engine.startCommand(text)
    } catch (error) {
      if (!utterance.cancelled && !disposed) publishError(`无法启动语音指令：${errorText(error)}`, 'COMMAND_FAILED', state.sessionSeq)
    }
  }

  async function finalize(state, utterance) {
    if (!utterance || utterance.finished || utterance.cancelled) return
    utterance.finished = true
    state.finalizing.add(utterance)
    try {
      await recognize(state, utterance)
    } finally {
      state.finalizing.delete(utterance)
      if (sessions.get(state.connection) === state) publishState()
    }
  }

  async function recognize(state, utterance) {
    if (state.utterance === utterance) {
      state.utterance = null
      state.speech = false
    }
    publishState()
    let text = ''
    try {
      text = await utterance.session.finish()
    } catch (error) {
      if (!utterance.cancelled) publishError(`语音识别失败：${errorText(error)}`, 'STT_FAILED', state.sessionSeq)
      return
    }
    if (utterance.cancelled || disposed) return
    text = typeof text === 'string' ? text.trim() : ''
    if (!text) {
      reply(state, 'voice.empty', { utteranceId: utterance.id })
      return
    }
    reply(state, 'transcript.final', { utteranceId: utterance.id, text })
    if (!utterance.cancelled && !disposed) await startVoiceCommand(state, text, utterance)
  }

  function bargeIn(state, utterance) {
    const source = { mode: state.mode, sessionSeq: state.sessionSeq }
    if (supportsReview) {
      const ticket = engine.beginSpeech({ reviewFirst: state.reviewFirst })
      utterance.ticket = ticket
      if (ticket?.interrupted) publish('voice.bargein', { ...source, runId: ticket.runId })
      return
    }
    const active = engine.activeRun
    if (!active || active.finished) return
    engine.stop('voice')
    publish('voice.bargein', { ...source, runId: active.id })
  }

  function addPreRoll(state, chunk) {
    state.preRoll.push(chunk)
    state.preRollMs += pcm16DurationMs(chunk, state.sampleRate)
    while (state.preRollMs > preRollMs && state.preRoll.length > 1) {
      const dropped = state.preRoll.shift()
      state.preRollMs -= pcm16DurationMs(dropped, state.sampleRate)
    }
  }

  async function handleClientEvent(connection, message) {
    if (disposed) {
      publishError('插件已停用', 'DISPOSED')
      return
    }
    const data = message.data && typeof message.data === 'object' ? message.data : {}
    if (message.type === 'voice.start') {
      if (engine.getSettings?.()?.localOnly) {
        publishError('本机模式下请使用文字输入', 'VOICE_BUSY', message.data?.sessionSeq)
        return
      }
      const sessionSeq = Number.isInteger(data.sessionSeq) && data.sessionSeq >= 0
        ? data.sessionSeq >>> 0
        : 1
      const rtStatus = realtime?.status?.()
      const brainMode = engine.getSettings?.()?.brainMode === 'planner' ? 'planner' : 'native'
      const useRealtime = brainMode === 'native' && Boolean(rtStatus?.available)
      const reviewFirst = data.reviewFirst === true
      if (reviewFirst && (useRealtime || !supportsReview)) {
        publishError(useRealtime ? '请先切到 Planner 语音路径，再开启语音草稿。' : '请更新插件后使用语音草稿。', 'VOICE_BUSY', sessionSeq)
        publishState()
        return
      }
      if (useRealtime && (engine.activeRun || engine.snapshot?.()?.phase === 'paused' || engine.confirming || rtStatus.actionsPaused)) {
        publishError('请先结束当前任务、确认或已暂停的会话，再开启实时语音。', 'VOICE_BUSY', sessionSeq)
        publishState()
        return
      }
      if (!useRealtime && !stt) {
        publishError('当前没有可用的语音识别服务，请直接打字下指令。', 'VOICE_UNAVAILABLE', sessionSeq)
        publishState()
        return
      }
      const mode = data.mode === 'push-to-talk' ? 'push-to-talk' : 'continuous'
      const sampleRate = data.sampleRate === undefined ? 16000 : Number(data.sampleRate)
      if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 48000) {
        publishError('不支持的音频采样率', 'VOICE_FORMAT', sessionSeq)
        return
      }
      const channels = data.channels === undefined ? 1 : Number(data.channels)
      if (channels !== 1) {
        publishError('当前只支持单声道语音输入', 'VOICE_FORMAT', sessionSeq)
        return
      }
      const language = data.language === 'en' ? 'en' : 'zh'
      // All windows share one Planner and one Realtime service. Retire the
      // previous microphone owner before accepting frames from a new one.
      for (const [owner, previous] of sessions) {
        previous.active = false
        cancelUtterance(previous)
        sessions.delete(owner)
        if (previous.realtime) void realtime.stop('replaced')
        else publish('voice.stopped', { reason: 'replaced', sessionSeq: previous.sessionSeq })
      }
      if (useRealtime) {
        // Register before awaiting consent or connecting, so stop can cancel either.
        const state = {
          connection, active: false, mode, sampleRate, channels, language,
          sessionSeq, speech: false, realtime: true,
          vad: new EnergyVad({ ...DEFAULT_VAD, startMs: 60, ...vad, sampleRate }),
        }
        sessions.set(connection, state)
        try {
          await realtime.start(sessionSeq)
        } catch (error) {
          if (sessions.get(connection) !== state) return
          sessions.delete(connection)
          publishError(`实时语音连接失败：${errorText(error)}`, 'REALTIME_FAILED', sessionSeq)
          publishState()
          return
        }
        if (sessions.get(connection) !== state) return
        state.active = true
        publishState()
        return
      }
      const state = {
        connection,
        active: true,
        mode,
        sampleRate,
        channels,
        language,
        sessionSeq,
        reviewFirst,
        preRoll: [],
        preRollMs: 0,
        utterance: null,
        finalizing: new Set(),
        speech: false,
        vad: new EnergyVad({ ...DEFAULT_VAD,
          ...(engine.getSettings?.()?.routeMode === 'fast' ? { endMs: 420 } : {}),
          // Only shorten brief dictation in review-first mode. A shorter
          // silence must never launch the first half of a longer command.
          ...(reviewFirst && engine.getSettings?.()?.routeMode === 'auto' && vad.endMs == null
            ? {shortEndMs:380} : {}), ...vad, sampleRate }),
      }
      sessions.set(connection, state)
      if (mode === 'push-to-talk') startUtterance(state)
      publishState()
      return
    }
    if (message.type === 'voice.interrupt') {
      const state = sessions.get(connection)
      if (!state?.active || !state.realtime || data.sessionSeq !== state.sessionSeq) return
      // Only the owning window can cut the current answer. This is not
      // consent, a resume request or a change to the microphone state.
      const accepted = Boolean(realtime.status()?.connected && !engine.confirming &&
        typeof realtime.interruptForVoice === 'function')
      if (accepted) realtime.interruptForVoice()
      reply(state, 'voice.interrupted', { accepted })
      return
    }
    if (message.type === 'voice.mute') {
      const state = sessions.get(connection)
      if (!state || state.mode !== 'continuous' || data.sessionSeq !== state.sessionSeq ||
          typeof data.muted !== 'boolean') return
      state.muted = data.muted
      if (state.muted) {
        cancelUtterance(state)
        state.preRoll = []
        state.preRollMs = 0
        state.vad.reset()
      }
      publishState()
      return
    }
    if (message.type === 'voice.stop' || message.type === 'voice.cancel') {
      const state = sessions.get(connection)
      if (!state || (data.sessionSeq !== undefined && data.sessionSeq !== state.sessionSeq)) return
      state.active = false
      if (state.realtime) {
        sessions.delete(connection)
        try { await realtime?.stop?.(message.type === 'voice.cancel' ? 'cancel' : 'user') } catch { /* ignore */ }
        publishState()
        return
      }
      const shouldFinalize = message.type === 'voice.stop'
        && (data.finalize !== undefined ? Boolean(data.finalize) : state.mode === 'push-to-talk')
      const utterance = state.utterance
      if (shouldFinalize && utterance) {
        // A normal push-to-talk release submits once, but a subsequent stop
        // or disconnect must still be able to cancel pending recognition.
        try { await finalize(state, utterance) } finally {
          if (sessions.get(connection) === state) sessions.delete(connection)
        }
      } else {
        sessions.delete(connection)
        cancelUtterance(state)
        publishState()
      }
    }
  }

  function handleAudio(connection, data) {
    const state = sessions.get(connection)
    if (!state?.active || state.muted) return
    const frame = decodeMediaFrame(data)
    if (!frame || frame.kind !== 2 || !frame.payload.length || frame.payload.length % 2) return
    if (frame.sessionSeq !== state.sessionSeq) return
    // Browser media sequence numbers wrap at 32 bits. Ignore duplicate and
    // out-of-order PCM instead of accidentally counting it toward an onset.
    if (state.lastFrame !== undefined) {
      const delta = (frame.frameSeq - state.lastFrame) >>> 0
      if (!delta || delta >= 0x80000000) return
    }
    state.lastFrame = frame.frameSeq
    const chunk = frame.payload
    if (state.realtime) {
      // Keep streaming PCM continuously. Local VAD only cuts playback and
      // invalidates old actions before the provider's VAD reaches us.
      state.vad.push(chunk, state.sampleRate, (_, boundary) => {
        if (!boundary || !state.active) return
        state.speech = boundary === 'speech-start'
        if (state.speech) realtime.interruptForVoice?.()
        publishState()
      })
      if (!state.active) return
      void realtime?.sendAudio?.(chunk, state.sampleRate)
      return
    }
    if (state.mode === 'push-to-talk') {
      feed(state, chunk)
      return
    }
    state.vad.push(chunk, state.sampleRate, (part, boundary) => {
      if (!state.active) return
      if (!state.utterance) addPreRoll(state, part)
      if (boundary === 'speech-start') {
        const preRoll = state.preRoll
        state.preRoll = []
        state.preRollMs = 0
        startUtterance(state, preRoll)
      } else if (state.utterance) {
        feed(state, part)
      }
      if (boundary === 'speech-end' && state.utterance) void finalize(state, state.utterance)
    })
  }

  function disconnect(connection) {
    const state = sessions.get(connection)
    if (!state) return
    sessions.delete(connection)
    state.active = false
    if (state.realtime) void realtime?.stop?.('disconnect')
    else cancelUtterance(state)
    publishState()
  }

  async function stopAll(reason = 'user') {
    for (const state of sessions.values()) {
      state.active = false
      cancelUtterance(state)
    }
    sessions.clear()
    const closing = realtime?.stop?.(reason)
    publish('voice.stopped', { reason })
    publishState()
    await closing
  }

  async function dispose() {
    disposed = true
    try { unsubscribeEngine?.() } catch { /* ignore */ }
    unsubscribeEngine = null
    try { await stopAll('dispose') } catch (error) {
      logger.warn?.('[dsh-desktop-pilot] voice shutdown failed:', errorText(error))
    }
  }

  return {
    status,
    handleClientEvent,
    handleAudio,
    stopAll,
    disconnect,
    dispose,
  }
}
