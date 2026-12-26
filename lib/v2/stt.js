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
      let bytes = 0
      let cancelled = false
      let activeController = null
      return {
        push(chunk) {
          if (cancelled || signal?.aborted) return
          // A stuck noise gate must never grow the batch indefinitely or
          // submit a truncated command. Discard the entire oversized phrase.
          bytes += chunk.byteLength
          if (bytes > sampleRate * channels * 2 * 120) {
            cancelled = true
            chunks.length = 0
            throw new Error('单段听写超过 120 秒，已丢弃，请分段说话。')
          }
          chunks.push(Buffer.from(chunk))
        },
        async finish() {
          if (cancelled || signal?.aborted) return ''
          const pcm = Buffer.concat(chunks)
          chunks.length = 0
          if (!pcm.length) return ''
          const wav = pcm16ToWav(pcm, { sampleRate, channels })
          const controller = new AbortController()
          activeController = controller
          const onAbort = () => controller.abort(signal?.reason ?? new Error('aborted'))
          signal?.addEventListener('abort', onAbort, { once: true })
          const timer = setTimeout(() => controller.abort(new Error('语音识别超时，请重试或改用文字。')), timeoutMs)
          // Some registry implementations ignore AbortSignal. Bound both
          // resolution and recognition and reject late transcripts either way.
          let onCancel
          const interrupted = new Promise((_, reject) => {
            onCancel = () => reject(controller.signal.reason)
            controller.signal.addEventListener('abort', onCancel, { once: true })
          })
          try {
            const spec = await Promise.race([interrupted, speech.resolve({
              audio: new Uint8Array(wav),
              language: language === 'en' ? 'en' : 'zh',
            })])
            controller.signal.throwIfAborted()
            const transcript = await Promise.race([interrupted, speech.transcribe(spec, controller.signal)])
            controller.signal.throwIfAborted()
            return typeof transcript?.text === 'string' ? transcript.text.trim() : ''
          } finally {
            controller.signal.removeEventListener('abort', onCancel)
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
