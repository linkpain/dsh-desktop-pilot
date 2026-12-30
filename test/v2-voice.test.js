import test from 'node:test'
import assert from 'node:assert/strict'
import { createVoiceBus } from '../lib/v2/voice.js'
import { EnergyVad } from '../lib/v2/vad.js'
import { createDshBatchStt } from '../lib/v2/stt.js'
import {
  decodeMediaFrame, encodeMediaFrame, pcm16DurationMs, pcm16ToWav, rmsPcm16,
} from '../lib/v2/audio.js'

function pcmChunk(ms = 20, value = 12000) {
  const samples = Math.round(16000 * ms / 1000)
  const buffer = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(value, i * 2)
  return buffer
}

function frameFor(pcm, frameSeq = 0, sessionSeq = 1) {
  return encodeMediaFrame({ kind: 2, sessionSeq, frameSeq, timestamp: frameSeq, payload: pcm })
}

function createStreamingStt({ finalText = '打开设置', partials = true, onFinish, delay } = {}) {
  const stats = { sessions: 0, finishes: 0, cancels: 0 }
  return {
    id: 'mock-streaming-stt',
    streaming: true,
    supportsPartial: true,
    stats,
    createSession({ onPartial, signal }) {
      stats.sessions += 1
      const chunks = []
      let cancelled = false
      return {
        push(chunk) {
          if (cancelled) return
          chunks.push(chunk)
          if (partials) onPartial?.(`partial:${chunks.length}`)
        },
        async finish() {
          stats.finishes += 1
          onFinish?.(signal)
          if (delay) await delay
          if (cancelled) return ''
          return typeof finalText === 'function' ? finalText(chunks) : finalText
        },
        cancel() {
          stats.cancels += 1
          cancelled = true
        },
      }
    },
  }
}

function createFakeEngine(activeRun = null) {
  const published = []
  const commands = []
  let run = activeRun
  return {
    published,
    commands,
    get activeRun() { return run },
    set activeRun(value) { run = value },
    publish(type, data) { published.push({ type, data }) },
    stop(reason) { if (run) run.stopReason = reason },
    startCommand(text) { commands.push(text); return { runId: `voice-${commands.length}` } },
    events(type) { return published.filter(event => event.type === type) },
  }
}

function waitFor(predicate, { timeout = 2000, message = 'condition not met' } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      try {
        if (predicate()) { clearInterval(timer); resolve() }
        else if (Date.now() - started > timeout) { clearInterval(timer); reject(new Error(message)) }
      } catch (error) { clearInterval(timer); reject(error) }
    }, 5)
  })
}

function deferred() {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

test('audio helpers round-trip the 13-byte media header and wrap PCM16 in WAV', () => {
  const pcm = pcmChunk(10, 1000)
  const framed = frameFor(pcm, 7, 42)
  assert.equal(framed.length, 13 + pcm.length)
  const decoded = decodeMediaFrame(framed)
  assert.deepEqual({ kind: decoded.kind, sessionSeq: decoded.sessionSeq, frameSeq: decoded.frameSeq, timestamp: decoded.timestamp }, {
    kind: 2, sessionSeq: 42, frameSeq: 7, timestamp: 7,
  })
  assert.deepEqual(decoded.payload, pcm)
  assert.equal(decodeMediaFrame(Buffer.alloc(4)), null)
  assert.equal(rmsPcm16(Buffer.alloc(320)), 0)
  assert.ok(rmsPcm16(pcm) > 0.01)
  assert.equal(pcm16DurationMs(pcm, 16000), 10)
  const wav = pcm16ToWav(pcm, { sampleRate: 16000, channels: 1 })
  assert.equal(wav.length, 44 + pcm.length)
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(40), pcm.length)
})

test('energy VAD reports speech-start and speech-end boundaries', () => {
  const vad = new EnergyVad({ threshold: 0.02, startMs: 40, endMs: 40 })
  const speech = pcmChunk(20, 12000)
  const silence = pcmChunk(20, 0)
  assert.deepEqual(vad.push(speech), [])
  assert.deepEqual(vad.push(speech), ['speech-start'])
  assert.deepEqual(vad.push(speech), [])
  assert.deepEqual(vad.push(silence), [])
  assert.deepEqual(vad.push(silence), ['speech-end'])
  assert.equal(vad.speaking, false)
})

test('DSH batch STT adapter sends a WAV to speech.resolve and trims the transcript', async () => {
  const calls = []
  const speech = {
    resolve(request) { calls.push(['resolve', request]); return { provider: { id: 'fake' }, ...request } },
    async transcribe(spec, signal) {
      calls.push(['transcribe', spec, signal])
      return { text: '  打开设置  ' }
    },
  }
  const ctx = { get(name) { return name === 'speechToText' ? speech : undefined } }
  const provider = createDshBatchStt(ctx)
  assert.equal(provider.id, 'dsh-speech-to-text')
  assert.equal(provider.streaming, false)
  assert.equal(provider.supportsPartial, false)
  const session = provider.createSession({ sampleRate: 16000, channels: 1, language: 'zh' })
  session.push(Buffer.from([1, 2, 3, 4]))
  assert.equal(await session.finish(), '打开设置')
  assert.equal(calls[0][0], 'resolve')
  assert.ok(calls[0][1].audio instanceof Uint8Array)
  assert.equal(Buffer.from(calls[0][1].audio).toString('ascii', 0, 4), 'RIFF')
  assert.equal(calls[0][1].language, 'zh')
  assert.ok(calls[1][2] instanceof AbortSignal)
  assert.equal(createDshBatchStt({ get() { return undefined } }), null)
})

test('DSH batch STT is unavailable when the speech registry has no usable provider', () => {
  const base = { resolve() {}, transcribe() {} }
  const create = speech => createDshBatchStt({
    get(name) { return name === 'speechToText' ? speech : undefined },
  })
  assert.equal(create({ ...base, listProviders() { return [] } }), null)
  assert.equal(create({
    ...base,
    snapshot() { return { providers: [{ preparation: { phase: 'unavailable' } }] } },
  }), null)
  assert.ok(create({
    ...base,
    snapshot() { return { providers: [{ preparation: { phase: 'ready' } }] } },
  }))
  assert.ok(create({ ...base, listProviders() { return [{ id: 'fake-provider' }] } }))
})

test('continuous voice: VAD segments speech, emits partials, then starts a command', async () => {
  const engine = createFakeEngine()
  const stt = createStreamingStt({ finalText: '打开设置' })
  const voice = createVoiceBus({ engine, stt, vad: { startMs: 40, endMs: 40 }, preRollMs: 20 })
  const connection = {}
  try {
    await voice.handleClientEvent(connection, {
      type: 'voice.start', data: { mode: 'continuous', sampleRate: 16000, channels: 1, sessionSeq: 1 },
    })
    assert.equal(voice.status().available, true)
    assert.equal(voice.status().listening, true)
    let seq = 0
    for (let i = 0; i < 3; i++) voice.handleAudio(connection, frameFor(pcmChunk(20, 12000), seq++))
    await waitFor(() => voice.status().speech === true, { message: 'speech did not start' })
    assert.equal(engine.events('transcript.partial').length > 0, true)
    for (let i = 0; i < 2; i++) voice.handleAudio(connection, frameFor(pcmChunk(20, 0), seq++))
    await waitFor(() => engine.commands.length === 1, { message: 'voice command was not started' })
    assert.deepEqual(engine.commands, ['打开设置'])
    const finals = engine.events('transcript.final')
    assert.equal(finals.length, 1)
    assert.equal(finals[0].data.text, '打开设置')
    assert.equal(voice.status().listening, true, 'continuous listening keeps going after an utterance')
  } finally {
    await voice.dispose()
  }
})

test('speech during an active run stops it and starts the new voice command after it settles', async () => {
  const gate = deferred()
  const activeRun = { id: 'run-active', finished: false, promise: gate.promise, stopReason: null }
  const engine = createFakeEngine(activeRun)
  const voice = createVoiceBus({
    engine,
    stt: createStreamingStt({ finalText: '改去设置' }),
    vad: { startMs: 40, endMs: 40 },
    preRollMs: 20,
  })
  const connection = {}
  try {
    await voice.handleClientEvent(connection, {
      type: 'voice.start', data: { mode: 'continuous', sampleRate: 16000, channels: 1, sessionSeq: 1 },
    })
    let seq = 0
    for (let i = 0; i < 3; i++) voice.handleAudio(connection, frameFor(pcmChunk(20, 12000), seq++))
    assert.equal(activeRun.stopReason, 'voice')
    assert.equal(engine.events('voice.bargein').length, 1)
    for (let i = 0; i < 2; i++) voice.handleAudio(connection, frameFor(pcmChunk(20, 0), seq++))
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.deepEqual(engine.commands, [], 'the new command waits for the stopped run')
    engine.activeRun = null
    gate.resolve()
    await waitFor(() => engine.commands.length === 1, { message: 'new command did not start after barge-in' })
    assert.deepEqual(engine.commands, ['改去设置'])
  } finally {
    await voice.dispose()
  }
})

test('push-to-talk finalizes on release; continuous stop without finalize discards the utterance', async () => {
  const engine = createFakeEngine()
  const stt = createStreamingStt({ finalText: '按一下', partials: false })
  const voice = createVoiceBus({
    engine,
    stt,
    vad: { startMs: 40, endMs: 40 },
    preRollMs: 20,
  })
  const connection = {}
  try {
    await voice.handleClientEvent(connection, {
      type: 'voice.start', data: { mode: 'push-to-talk', sampleRate: 16000, channels: 1, sessionSeq: 5 },
    })
    let seq = 0
    voice.handleAudio(connection, frameFor(pcmChunk(20, 8000), seq++, 5))
    await voice.handleClientEvent(connection, { type: 'voice.stop', data: { finalize: true } })
    assert.deepEqual(engine.commands, ['按一下'])
    assert.equal(voice.status().listening, false)

    await voice.handleClientEvent(connection, {
      type: 'voice.start', data: { mode: 'continuous', sampleRate: 16000, channels: 1, sessionSeq: 6 },
    })
    seq = 0
    for (let i = 0; i < 3; i++) voice.handleAudio(connection, frameFor(pcmChunk(20, 12000), seq++, 6))
    assert.equal(voice.status().speech, true)
    await voice.handleClientEvent(connection, { type: 'voice.stop', data: { finalize: false } })
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.deepEqual(engine.commands, ['按一下'])
    assert.equal(stt.stats.cancels >= 1, true)
    assert.equal(voice.status().listening, false)
  } finally {
    await voice.dispose()
  }
})

test('stop drops continuous STT results even after speech-end detached the utterance', async () => {
  const gate = deferred()
  const engine = createFakeEngine()
  let signal
  const stt = createStreamingStt({ delay: gate.promise, onFinish(s) { signal = s } })
  const voice = createVoiceBus({ engine, stt, vad: { startMs: 40, endMs: 40 } })
  const connection = {}
  try {
    await voice.handleClientEvent(connection, { type: 'voice.start' })
    for (const [seq, level] of [12000, 12000, 12000, 0, 0].entries()) {
      voice.handleAudio(connection, frameFor(pcmChunk(20, level), seq))
    }
    assert.equal(stt.stats.finishes, 1)
    await voice.handleClientEvent(connection, { type: 'voice.stop', data: { finalize: false } })
    gate.resolve()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(engine.commands, [])
    assert.equal(engine.events('transcript.final').length, 0)
    assert.equal(signal.aborted, true)
  } finally {
    gate.resolve()
    await voice.dispose()
  }
})

test('voice.start reports that no speech service is available', async () => {
  const engine = createFakeEngine()
  const voice = createVoiceBus({ engine, stt: null })
  try {
    await voice.handleClientEvent({}, { type: 'voice.start', data: { mode: 'continuous' } })
    assert.equal(voice.status().available, false)
    assert.equal(voice.status().listening, false)
    const errors = engine.events('voice.error')
    assert.equal(errors.length, 1)
    assert.equal(errors[0].data.code, 'VOICE_UNAVAILABLE')
  } finally {
    await voice.dispose()
  }
})


test('muting cancels in-progress speech recognition and clears pending audio', async () => {
  const stt = createStreamingStt()
  const engine = createFakeEngine()
  const voice = createVoiceBus({ engine, stt })
  const connection = {}
  try {
    await voice.handleClientEvent(connection, { type: 'voice.start', data: { sessionSeq: 1 } })
    for (let i = 0; i < 20; i++) voice.handleAudio(connection, frameFor(pcmChunk(), i))
    assert.equal(stt.stats.sessions, 1)
    await voice.handleClientEvent(connection, { type: 'voice.mute', data: { sessionSeq: 1, muted: true } })
    for (let i = 20; i < 60; i++) voice.handleAudio(connection, frameFor(pcmChunk(), i))
    assert.equal(stt.stats.cancels, 1)
    assert.equal(stt.stats.sessions, 1)
    assert.deepEqual(engine.commands, [])
    assert.equal(voice.status().listening, false)
  } finally { await voice.dispose() }
})

test('speech tickets bind once at VAD or push-to-talk onset and only publish the engine decision', async () => {
  for (const mode of ['continuous', 'push-to-talk']) {
    const engine = createFakeEngine({ id: 'old' })
    const ticket = { runId: 'old', interrupted: true }
    const decision = mode === 'continuous'
      ? { kind: 'draft', runId: 'old', revision: 4, text: '改为保存草稿' }
      : { kind: 'notice', runId: 'old', message: '已暂停' }
    let starts = 0
    const finishes = []
    engine.beginSpeech = () => { starts++; return ticket }
    engine.finishSpeech = async (...args) => { finishes.push(args); return decision }
    const stt = createStreamingStt({ finalText: ' 改为保存草稿 ' })
    const voice = createVoiceBus({ engine, stt, vad: { startMs: 40, endMs: 40 } })
    const conn = {}
    try {
      await voice.handleClientEvent(conn, { type: 'voice.start', data: { mode, sessionSeq: 8 } })
      assert.equal(starts, mode === 'push-to-talk' ? 1 : 0)
      for (let i = 0; i < 3; i++) voice.handleAudio(conn, frameFor(pcmChunk(), i, 8))
      assert.equal(starts, 1)
      assert.deepEqual(engine.events('voice.bargein')[0].data, { runId: 'old', mode, sessionSeq: 8 })
      assert.equal(stt.stats.finishes, 0)
      assert.equal(engine.activeRun.stopReason, undefined)
      if (mode === 'continuous') voice.handleAudio(conn, frameFor(pcmChunk(40, 0), 3, 8))
      else await voice.handleClientEvent(conn, { type: 'voice.stop', data: { sessionSeq: 8, finalize: true } })
      await waitFor(() => engine.events('voice.' + decision.kind).length === 1)
      assert.equal(finishes.length, 1)
      assert.equal(finishes[0][0], ticket)
      assert.equal(finishes[0][1], '改为保存草稿')
      assert.ok(finishes[0][2] instanceof AbortSignal)
      assert.deepEqual(engine.events('voice.' + decision.kind)[0].data, { ...decision, sessionSeq: 8 })
      assert.deepEqual(engine.commands, [])
    } finally { await voice.dispose() }
  }
})

test('new speech supersedes pending STT and hand-offs, and F9 discards a late draft', async () => {
  const engine = createFakeEngine()
  const handoff = deferred()
  const sessions = []
  const stt = {
    createSession({ onPartial, signal }) {
      const response = deferred()
      sessions.push({ ...response, onPartial, signal })
      return { push() {}, finish() { return response.promise } }
    },
  }
  let next = 0
  const finishes = []
  engine.beginSpeech = () => ({ id: ++next })
  engine.finishSpeech = async (ticket, text, signal) => {
    finishes.push({ ticket, text, signal })
    await handoff.promise
    return { kind: 'draft', text }
  }
  const voice = createVoiceBus({ engine, stt, vad: { startMs: 20, endMs: 20 } })
  const conn = {}
  let seq = 0
  const speak = () => {
    voice.handleAudio(conn, frameFor(pcmChunk(), seq++))
    voice.handleAudio(conn, frameFor(pcmChunk(20, 0), seq++))
  }
  try {
    await voice.handleClientEvent(conn, { type: 'voice.start' })
    speak()
    speak()
    assert.equal(sessions[0].signal.aborted, true)
    sessions[0].onPartial('过期')
    sessions[0].resolve('过期')
    sessions[1].resolve('第二句')
    await waitFor(() => finishes.length === 1)
    assert.equal(finishes[0].ticket.id, 2)
    speak()
    assert.equal(finishes[0].signal.aborted, true)
    sessions[2].resolve('第三句')
    await waitFor(() => finishes.length === 2)
    await voice.stopAll('hotkey')
    assert.equal(finishes[1].signal.aborted, true)
    handoff.resolve()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(engine.events('transcript.partial').length, 0)
    assert.deepEqual(engine.events('transcript.final').map(e => e.data.text), ['第二句', '第三句'])
    assert.deepEqual(engine.events('voice.draft'), [])
    assert.deepEqual(engine.commands, [])
  } finally { handoff.resolve(); await voice.dispose() }
})

test('review-first is opt-in per microphone session and has no auto-submit fallback', async () => {
  const engine = createFakeEngine()
  const stt = createStreamingStt()
  const missing = createVoiceBus({ engine, stt })
  try {
    await missing.handleClientEvent({}, { type: 'voice.start', data: { mode: 'push-to-talk', reviewFirst: true } })
    assert.equal(missing.status().supportsReview, false)
    assert.equal(engine.events('voice.error').at(-1).data.code, 'VOICE_BUSY')
    assert.equal(stt.stats.sessions, 0)
  } finally { await missing.dispose() }

  const received = []
  engine.beginSpeech = options => { received.push(options); return {} }
  engine.finishSpeech = async () => ({ kind: 'ignored' })
  const voice = createVoiceBus({ engine, stt })
  try {
    assert.equal(voice.status().supportsReview, true)
    const conn = {}
    for (const [sessionSeq, reviewFirst] of [true, false, 'true', undefined].entries()) {
      await voice.handleClientEvent(conn, { type: 'voice.start', data: { mode: 'push-to-talk', sessionSeq, reviewFirst } })
      await voice.handleClientEvent(conn, { type: 'voice.cancel', data: { sessionSeq } })
    }
    assert.deepEqual(received.map(item => item.reviewFirst), [true, false, false, false])
    assert.deepEqual(engine.commands, [])
  } finally { await voice.dispose() }
})

test('pending recognition survives push-to-talk release until draft delivery, and mute cancels it immediately', async () => {
  for (const mode of ['push-to-talk', 'continuous']) {
    const engine = createFakeEngine()
    const finish = deferred()
    const stt = createStreamingStt({ delay: finish.promise })
    const voice = createVoiceBus({ engine, stt, vad: { startMs: 20, endMs: 20 } })
    const conn = {}
    try {
      const sessionSeq = 65
      await voice.handleClientEvent(conn, { type: 'voice.start', data: { mode, sessionSeq } })
      voice.handleAudio(conn, frameFor(pcmChunk(), 0, sessionSeq))
      assert.equal(voice.status().recognizing, false)
      let release
      if (mode === 'push-to-talk') {
        release = voice.handleClientEvent(conn, { type: 'voice.stop', data: { sessionSeq } })
      } else {
        voice.handleAudio(conn, frameFor(pcmChunk(20, 0), 1, sessionSeq))
      }
      assert.equal(voice.status().recognizing, true)
      assert.equal(voice.status().sessionSeq, sessionSeq)
      assert.equal(voice.status().listening, mode === 'continuous')
      assert.equal(engine.events('voice.state').at(-1).data.recognizing, true)
      if (mode === 'continuous') {
        await voice.handleClientEvent(conn, { type: 'voice.mute', data: { sessionSeq, muted: true } })
        assert.equal(voice.status().recognizing, false)
      }
      finish.resolve()
      await release
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(voice.status().recognizing, false)
      assert.equal(engine.events('voice.state').at(-1).data.recognizing, false)
      assert.equal(engine.commands.length, mode === 'continuous' ? 0 : 1)
    } finally { finish.resolve(); await voice.dispose() }
  }
})

test('10 ms analysis bridges a short dip and retains the onset independently of callback sizes', () => {
  const bytes = Buffer.concat([pcmChunk(400, 0), pcmChunk(30, 1200), pcmChunk(10, 0),
    pcmChunk(50, 1300), pcmChunk(600, 0), pcmChunk(90, 8000), pcmChunk(600, 0)])
  for (const size of [320, 682, 2730, bytes.length]) {
    const detector = new EnergyVad({ adaptive: true })
    const replay = [], boundaries = []
    for (let i = 0; i < bytes.length; i += size) {
      detector.push(bytes.subarray(i, i + size), 16000, (part, event) => {
        replay.push(part)
        if (event) boundaries.push([event, replay.length * 10])
      })
    }
    assert.deepEqual(boundaries, [['speech-start', 490], ['speech-end', 1090],
      ['speech-start', 1170], ['speech-end', 1780]])
    assert.deepEqual(Buffer.concat(replay), bytes)
  }
})

test('adaptive VAD rejects soft hum and taps but catches a quiet, varying voice', () => {
  const vad = new EnergyVad({ startMs: 60, adaptive: true })
  const clicks = Array.from({ length: 18 }, () => Buffer.concat([pcmChunk(10, 14000), pcmChunk(20, 0)]))
  assert.deepEqual(vad.push(Buffer.concat([pcmChunk(300, 0), ...clicks, pcmChunk(400, 390)])), [])
  vad.reset()
  assert.deepEqual(vad.push(pcmChunk(350, 35)), [])
  assert.deepEqual(vad.push(Buffer.concat([pcmChunk(30, 310), pcmChunk(30, 540)])), ['speech-start'])
  assert.equal(vad.speaking, true)
  vad.reset()
  assert.equal(vad.tail, null)
  assert.deepEqual(vad.push(pcmChunk(60, 310)), [])
})

test('continuous recognition keeps pre-roll, ignores duplicate frames and preserves exactly one copy of speech', async () => {
  const engine = createFakeEngine()
  let audio
  const stt = createStreamingStt({ partials: false, finalText(chunks) {
    audio = Buffer.concat(chunks)
    return 'check'
  } })
  const voice = createVoiceBus({ engine, stt })
  const connection = {}
  try {
    await voice.handleClientEvent(connection, { type: 'voice.start', data: { mode: 'continuous' } })
    const spoken = pcmChunk(80, 4000)
    voice.handleAudio(connection, frameFor(pcmChunk(360, 0), 0xfffffffe))
    voice.handleAudio(connection, frameFor(spoken, 0xffffffff))
    voice.handleAudio(connection, frameFor(spoken, 0xffffffff))
    voice.handleAudio(connection, frameFor(spoken, 0xfffffffe))
    voice.handleAudio(connection, frameFor(pcmChunk(600, 0), 0))
    await waitFor(() => engine.commands.length === 1)
    assert.deepEqual(audio, Buffer.concat([pcmChunk(160, 0), spoken, pcmChunk(600, 0)]))
  } finally { await voice.dispose() }
})

test('STT times out an unresponsive resolver or transcriber and discards late results', async () => {
  for (const step of ['resolve', 'transcribe']) {
    let complete, calls = 0
    const pending = new Promise(resolve => { complete = resolve })
    const stt = createDshBatchStt({ speechToText: {
      resolve() { return step === 'resolve' ? pending : {} },
      transcribe() { calls++; return pending },
    } }, { timeoutMs: 20 })
    const session = stt.createSession()
    session.push(pcmChunk())
    await assert.rejects(session.finish(), /超时/)
    complete({ text: 'late' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls, step === 'resolve' ? 0 : 1)
  }
})

test('an oversized DSH utterance is discarded as a whole', async () => {
  const stt = createDshBatchStt({ speechToText: {
    resolve() { assert.fail('no partial command') }, transcribe() { assert.fail() },
  } })
  const session = stt.createSession({ sampleRate: 8000 })
  assert.throws(() => session.push(Buffer.alloc(8000 * 2 * 120 + 2)), /120/)
  assert.equal(await session.finish(), '')
})

test('moderate room noise does not mask a quiet variable phrase', () => {
  for (const sampleRate of [8000, 16000, 48000]) {
    const v = new EnergyVad({ adaptive: true, sampleRate })
    const feed = levels => levels.flatMap(level => {
      const frame = Buffer.alloc(sampleRate / 50)
      for (let j = 0; j < frame.length; j += 2) frame.writeInt16LE(j % 4 ? -level : level, j)
      return v.push(frame)
    })
    assert.deepEqual(feed(Array(80).fill(210)), [])
    assert.deepEqual(feed([480, 680, 493, 710, 520, 650, 545, 695]), ['speech-start'])
    assert.deepEqual(feed(Array(65).fill(210)), ['speech-end'])
  }
})

test('one simulated hour of noisy PCM has bounded carry and exactly one onset and end per phrase', () => {
  const v = new EnergyVad({ adaptive: true, sampleRate: 16000 })
  const second = Buffer.alloc(32000)
  let seed = 41
  for (let i = 0; i < 16000; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const speech = i >= 4000 && i < 6000 ? Math.sin(i * 0.09) * (i < 4800 ? 1200 : 2400) : 0
    second.writeInt16LE(Math.round(speech + (seed / 4294967296 - 0.5) * 280), i * 2)
  }
  for (let i = 0; i < 3600; i++) {
    const cut = (i * 97) % second.length
    const events = v.push(second.subarray(0, cut))
    assert.ok((v.tail?.length ?? 0) < 320)
    events.push(...v.push(second.subarray(cut)))
    assert.deepEqual(events, ['speech-start', 'speech-end'])
    assert.equal(v.tail, null)
  }
})

test('fast dictation ends at 420 ms of silence without trimming speech', async () => {
  const engine = createFakeEngine()
  engine.getSettings = () => ({ routeMode: 'fast', brainMode: 'planner' })
  const stt = createStreamingStt({ partials: false, finalText: () => 'check' })
  const voice = createVoiceBus({ engine, stt })
  const connection = {}
  try {
    await voice.handleClientEvent(connection, { type: 'voice.start', data: { mode: 'continuous' } })
    voice.handleAudio(connection, frameFor(pcmChunk(100, 4000), 1))
    voice.handleAudio(connection, frameFor(pcmChunk(410, 0), 2))
    assert.equal(engine.commands.length, 0)
    voice.handleAudio(connection, frameFor(pcmChunk(10, 0), 3))
    await waitFor(() => engine.commands.length === 1)
  } finally { await voice.dispose() }
})

test('short preview endpoint preserves pauses within longer phrases',()=>{
  for(const [audio,ms] of [[pcmChunk(120,4000),380],[pcmChunk(900,4000),600],
      [Buffer.concat([pcmChunk(150,4000),pcmChunk(180,0),pcmChunk(100,4000)]),600]]){
    const v=new EnergyVad({endMs:600,shortEndMs:380,adaptive:true})
    assert.deepEqual(v.push(audio),['speech-start'])
    assert.deepEqual(v.push(pcmChunk(ms-10,0)),[])
    assert.deepEqual(v.push(pcmChunk(10,0)),['speech-end'])
    assert.deepEqual(v.push(Buffer.concat([pcmChunk(120,4000),pcmChunk(380,0)])),['speech-start','speech-end'])
  }
})

test('auto dictation can only use the shorter silence when drafts need review',async()=>{
  for(const reviewFirst of [true,false]){
    const engine=createFakeEngine()
    engine.getSettings=()=>({routeMode:'auto',brainMode:'planner'})
    const received=[]
    engine.beginSpeech=()=>({})
    engine.finishSpeech=async(_,text)=>{received.push(text);return {kind:'notice'}}
    const bus=createVoiceBus({engine,stt:createStreamingStt({partials:false,finalText:()=>'测试'})})
    const conn={}
    try{
      await bus.handleClientEvent(conn,{type:'voice.start',data:{mode:'continuous',reviewFirst}})
      bus.handleAudio(conn,frameFor(pcmChunk(100,4000),1))
      bus.handleAudio(conn,frameFor(pcmChunk(380,0),2))
      await new Promise(r=>setImmediate(r))
      assert.equal(received.length,reviewFirst?1:0)
      if(!reviewFirst)bus.handleAudio(conn,frameFor(pcmChunk(220,0),3))
      await waitFor(()=>received.length===1)
      assert.equal(engine.commands.length,0)
    }finally{await bus.dispose()}
  }
})
