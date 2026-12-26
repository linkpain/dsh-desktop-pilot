import test from 'node:test'
import assert from 'node:assert/strict'
import { createVoiceBus } from '../lib/v2/voice.js'
import { encodeMediaFrame } from '../lib/v2/audio.js'

function createRealtime(overrides = {}) {
  return {
    started: 0,
    stopped: 0,
    audio: [],
    startError: null,
    status() { return { available: true, backend: 'gemini', model: 'gemini-live-1', connected: this.started > this.stopped } },
    async start() {
      if (this.startError) throw this.startError
      this.started += 1
    },
    async stop() { this.stopped += 1 },
    async sendAudio(pcm, rate) { this.audio.push({ pcm: Buffer.from(pcm), rate }) },
    ...overrides,
  }
}

function makeBus(realtime) {
  const published = []
  const engine = { publish(type, data) { published.push({ type, data }) } }
  return { voice: createVoiceBus({ engine, stt: null, realtime }), published }
}

test('VoiceBus routes microphone audio to the Realtime backend instead of STT', async () => {
  const realtime = createRealtime()
  const { voice, published } = makeBus(realtime)
  const connection = {}
  try {
    assert.equal(voice.status().available, true)
    assert.equal(voice.status().provider, 'realtime:gemini')
    assert.equal(voice.status().streaming, true)
    await voice.handleClientEvent(connection, {
      type: 'voice.start',
      data: { mode: 'continuous', sampleRate: 16000, channels: 1, sessionSeq: 7 },
    })
    assert.equal(realtime.started, 1)
    assert.equal(voice.status().listening, true)
    const pcm = Buffer.from([1, 2, 3, 4])
    voice.handleAudio(connection, encodeMediaFrame({ kind: 2, sessionSeq: 7, frameSeq: 0, timestamp: 0, payload: pcm }))
    assert.equal(realtime.audio.length, 1)
    assert.deepEqual(realtime.audio[0].pcm, pcm)
    assert.equal(realtime.audio[0].rate, 16000)
    await voice.handleClientEvent(connection, { type: 'voice.stop', data: { finalize: false } })
    assert.equal(realtime.stopped, 1)
    assert.equal(voice.status().listening, false)
    assert.equal(published.some(event => event.type === 'voice.state' && event.data.available === true), true)
  } finally {
    await voice.dispose()
  }
})

test('stopping or disconnecting during Realtime startup never revives listening', async () => {
  for (const how of ['voice.stop', 'disconnect']) {
    let finish
    const realtime = createRealtime({ start() { return new Promise(resolve => { finish = resolve }) } })
    const { voice } = makeBus(realtime)
    const connection = {}
    try {
      const starting = voice.handleClientEvent(connection, { type: 'voice.start' })
      if (how === 'disconnect') voice.disconnect(connection)
      else await voice.handleClientEvent(connection, { type: how })
      finish()
      await starting
      assert.equal(voice.status().listening, false)
      assert.equal(realtime.stopped, 1)
    } finally {
      await voice.dispose()
    }
  }
})

test('VoiceBus reports a failed Realtime connection without starting a voice session', async () => {
  const realtime = createRealtime({ startError: new Error('no key') })
  const { voice, published } = makeBus(realtime)
  try {
    await voice.handleClientEvent({}, {
      type: 'voice.start',
      data: { mode: 'continuous', sampleRate: 16000, channels: 1, sessionSeq: 1 },
    })
    const error = published.find(event => event.type === 'voice.error')
    assert.equal(error.data.code, 'REALTIME_FAILED')
    assert.match(error.data.message, /实时语音连接失败/)
    assert.equal(voice.status().listening, false)
  } finally {
    await voice.dispose()
  }
})

test('VoiceBus drops its Realtime session when the provider stops itself', async () => {
  const listeners = new Set()
  const published = []
  const engine = {
    publish(type, data) {
      published.push({ type, data })
      for (const listener of [...listeners]) listener({ type, data })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const realtime = createRealtime()
  const voice = createVoiceBus({ engine, stt: null, realtime })
  try {
    await voice.handleClientEvent({}, {
      type: 'voice.start',
      data: { mode: 'continuous', sampleRate: 16000, channels: 1, sessionSeq: 2 },
    })
    assert.equal(voice.status().listening, true)
    engine.publish('realtime.stopped', { reason: 'hotkey' })
    assert.equal(voice.status().listening, false)
    assert.equal(published.some(event => event.type === 'voice.state' && event.data.listening === false), true)
  } finally {
    await voice.dispose()
  }
})

test('Planner brain mode bypasses an available Realtime backend', async () => {
  const realtime = createRealtime()
  const stt = { id: 'mock-stt', streaming: false }
  const engine = { publish() {}, getSettings() { return { brainMode: 'planner' } } }
  const voice = createVoiceBus({ engine, stt, realtime })
  try {
    const status = voice.status()
    assert.equal(status.brainMode, 'planner')
    assert.equal(status.native, false)
    assert.equal(status.provider, 'mock-stt')
    await voice.handleClientEvent({}, {
      type: 'voice.start',
      data: { mode: 'continuous', sampleRate: 16000, channels: 1, sessionSeq: 1 },
    })
    assert.equal(realtime.started, 0)
    assert.equal(voice.status().listening, true)
  } finally {
    await voice.dispose()
  }
})

test('Native mode reports STT fallback when Realtime is unavailable', async () => {
  const realtime = createRealtime({ status() { return { available: false, reason: '没有 Realtime 密钥' } } })
  const stt = { id: 'mock-stt', streaming: false }
  const engine = { publish() {}, getSettings() { return { brainMode: 'native' } } }
  const voice = createVoiceBus({ engine, stt, realtime })
  try {
    const status = voice.status()
    assert.equal(status.brainMode, 'native')
    assert.equal(status.native, false)
    assert.equal(status.fallback, true)
    assert.match(status.fallbackReason, /Realtime/)
    assert.equal(status.provider, 'mock-stt')
  } finally {
    await voice.dispose()
  }
})


test('microphone mute is session-specific and stops audio forwarding without ending Realtime', async () => {
  const realtime = createRealtime()
  const { voice } = makeBus(realtime)
  const conn = {}
  try {
    const mute = (muted, sessionSeq) => voice.handleClientEvent(conn, { type: 'voice.mute', data: { muted, sessionSeq } })
    const frame = encodeMediaFrame({ kind: 2, sessionSeq: 4, frameSeq: 0, timestamp: 0, payload: Buffer.from([2, 1]) })
    await voice.handleClientEvent(conn, { type: 'voice.start', data: { sessionSeq: 4 } })
    await mute(true, 4)
    await mute(false, 2)
    voice.handleAudio(conn, frame)
    assert.equal(realtime.audio.length, 0)
    assert.equal(voice.status().muted, true)
    assert.equal(realtime.stopped, 0)
    await mute(false, 4)
    voice.handleAudio(conn, frame)
    assert.equal(realtime.audio.length, 1)
    assert.equal(voice.status().listening, true)
  } finally { await voice.dispose() }
})

test('Realtime detects local speech immediately, forwards the full stream and ignores old microphone owners', async () => {
  let interrupts = 0
  const realtime = createRealtime({ interruptForVoice() { interrupts++ } })
  const { voice } = makeBus(realtime)
  const old = {}, current = {}
  const frame = (sessionSeq, frameSeq) => encodeMediaFrame({
    kind: 2, sessionSeq, frameSeq, timestamp: frameSeq, payload: Buffer.alloc(16000 * 2 * 0.12, 32),
  })
  try {
    await voice.handleClientEvent(old, { type: 'voice.start', data: { sessionSeq: 1 } })
    await voice.handleClientEvent(current, { type: 'voice.start', data: { sessionSeq: 2 } })
    voice.disconnect(old)
    await voice.handleClientEvent(current, { type: 'voice.stop', data: { sessionSeq: 1 } })
    await voice.handleClientEvent(current, { type: 'voice.cancel', data: { sessionSeq: 1 } })
    voice.handleAudio(old, frame(1, 0))
    voice.handleAudio(current, frame(1, 0))
    voice.handleAudio(current, frame(2, 0))
    voice.handleAudio(current, frame(2, 1))
    assert.equal(voice.status().speech, true)
    assert.equal(realtime.audio.length, 2)
    assert.equal(interrupts, 1)
    assert.equal(realtime.stopped, 1)
    await voice.handleClientEvent(current, { type: 'voice.mute', data: { sessionSeq: 2, muted: true } })
    assert.equal(voice.status().speech, false)
    voice.handleAudio(current, frame(2, 2))
    assert.equal(realtime.audio.length, 2)
  } finally { await voice.dispose() }
})

test('Native Live refuses to overlap a running or paused Planner task and never redirects audio to STT', async () => {
  const errors = []
  const realtime = createRealtime()
  let sttStarts = 0
  const stt = { createSession() { sttStarts++ } }
  const engine = {
    activeRun: { id: 'busy' },
    publish(type, data) { if (type === 'voice.error') errors.push(data) },
  }
  const voice = createVoiceBus({ engine, realtime, stt })
  try {
    const start = () => voice.handleClientEvent({}, { type: 'voice.start', data: { mode: 'push-to-talk' } })
    await start()
    engine.activeRun = null
    engine.snapshot = () => ({ phase: 'paused' })
    await start()
    assert.equal(realtime.started, 0)
    assert.equal(sttStarts, 0)
    assert.equal(voice.status().listening, false)
    assert.deepEqual(errors.map(e => e.code), ['VOICE_BUSY', 'VOICE_BUSY'])
  } finally { await voice.dispose() }
})

test('review-first rejects Native Live before creating or replacing the microphone owner', async () => {
  const realtime = createRealtime()
  const errors = []
  const engine = {
    beginSpeech() { assert.fail('should not switch paths') }, finishSpeech() {},
    publish(type, data) { if (type === 'voice.error') errors.push(data) },
  }
  const voice = createVoiceBus({ engine, realtime })
  try {
    await voice.handleClientEvent({}, { type: 'voice.start', data: { sessionSeq: 205 } })
    await voice.handleClientEvent({}, { type: 'voice.start', data: { sessionSeq: 206, reviewFirst: true } })
    assert.equal(realtime.started, 1)
    assert.equal(realtime.stopped, 0)
    assert.equal(voice.status().sessionSeq, 205)
    assert.equal(errors[0].code, 'VOICE_BUSY')
    assert.match(errors[0].message, /Planner/)
    assert.equal(errors[0].sessionSeq, 206)
  } finally { await voice.dispose() }
})

test('only the active microphone owner can interrupt a reply and microphone capture stays active', async () => {
  let count = 0
  const realtime = createRealtime({ interruptForVoice() { count++ } })
  const { voice, published } = makeBus(realtime)
  const conn = {}
  const cut = (connection, sessionSeq) => voice.handleClientEvent(connection, { type: 'voice.interrupt', data: { sessionSeq } })
  try {
    await voice.handleClientEvent(conn, { type: 'voice.start', data: { sessionSeq: 73 } })
    await cut({}, 73)
    await cut(conn, 72)
    assert.equal(count, 0)
    await cut(conn, 73)
    assert.equal(count, 1)
    assert.deepEqual(published.at(-1), { type: 'voice.interrupted', data: { sessionSeq: 73, accepted: true } })
    assert.equal(voice.status().listening, true)
    assert.equal(realtime.stopped, 0)
    for (let frameSeq = 0; frameSeq < 3; frameSeq++) {
      voice.handleAudio(conn, encodeMediaFrame({ kind: 2, sessionSeq: 73, frameSeq, timestamp: 0, payload: Buffer.alloc(640, 32) }))
      assert.equal(count, frameSeq === 2 ? 2 : 1)
    }
    assert.equal(realtime.audio.length, 3)
  } finally { await voice.dispose() }
})
