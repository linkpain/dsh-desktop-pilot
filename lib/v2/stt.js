/**
 * Desktop Pilot v2 — speech-to-text provider boundary (M2).
 *
 * VoiceBus owns audio capture and VAD; an STT provider turns one utterance
 * into text. Providers that support streaming may call onPartial repeatedly;
 * batch providers (such as DSH's current speechToText) only return the final
 * text from finish(). Real streaming/Realtime providers are verified in M6.
 */
import { pcm16ToWav } from './audio.js'

function speechService(ctx) {
  try {
    return (typeof ctx.get === 'function' ? ctx.get('speechToText') : null) ?? ctx.speechToText ?? null
  } catch {
    return null
  }
}

/**
 * DSH exposes a speechToText registry even when no recognizer is installed or
 * signed in. Do not advertise the voice controls until at least one provider
 * is registered and not explicitly unavailable.
 */
function speechProvidersReady(speech) {
  try {
    if (typeof speech.snapshot === 'function') {
      const snapshot = speech.snapshot()
      if (snapshot && Array.isArray(snapshot.providers)) {
        return snapshot.providers.some(provider => provider?.preparation?.phase !== 'unavailable')
      }
    }
  } catch { /* fall through to the lighter roster check */ }
  try {
    if (typeof speech.listProviders === 'function') {
      const providers = speech.listProviders()
      if (Array.isArray(providers)) return providers.length > 0
    }
  } catch { /* fall through: older services have no roster methods */ }
  return true
}

/**
 * Adapt DSH's existing speechToText service. Its interface takes a complete
 * WAV and returns a transcript, so this provider is batch-only: it reports no
 * partial transcripts and is a fallback until a streaming provider or the
 * Realtime backend is connected.
 */
export function createDshBatchStt(ctx, { timeoutMs = 45_000 } = {}) {
  const speech = speechService(ctx)
  if (!speech?.resolve || !speech?.transcribe) return null
  if (!speechProvidersReady(speech)) return null
  return {
    id: 'dsh-speech-to-text',
    streaming: false,
    supportsPartial: false,
    createSession({ sampleRate = 16000, channels = 1, language = 'zh', signal } = {}) {
      const chunks = []
      let cancelled = false
      let activeController = null
      return {
        push(chunk) {
          if (cancelled) return
          chunks.push(Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(chunk))
        },
        async finish() {
          if (cancelled) return ''
          const pcm = Buffer.concat(chunks)
          chunks.length = 0
          if (!pcm.length) return ''
          const wav = pcm16ToWav(pcm, { sampleRate, channels })
          const controller = new AbortController()
          activeController = controller
          const onAbort = () => controller.abort(signal?.reason ?? new Error('aborted'))
          if (signal?.aborted) controller.abort(signal.reason)
          else signal?.addEventListener('abort', onAbort, { once: true })
          const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
          try {
            const spec = await speech.resolve({
              audio: new Uint8Array(wav),
              language: language === 'en' ? 'en' : 'zh',
            })
            if (controller.signal.aborted) throw controller.signal.reason ?? new Error('aborted')
            const transcript = await speech.transcribe(spec, controller.signal)
            return typeof transcript?.text === 'string' ? transcript.text.trim() : ''
          } finally {
            clearTimeout(timer)
            signal?.removeEventListener('abort', onAbort)
            if (activeController === controller) activeController = null
          }
        },
        cancel() {
          cancelled = true
          chunks.length = 0
          try { activeController?.abort(new Error('cancelled')) } catch { /* ignore */ }
        },
      }
    },
  }
}

/** Resolve the STT provider for this run; M6 swaps in verified streaming adapters. */
export function resolveSttProvider(ctx, options = {}) {
  if (options.stt) return options.stt
  return createDshBatchStt(ctx, options)
}
