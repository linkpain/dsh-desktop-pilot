/**
 * DSH Desktop Pilot — Client half.
 *
 * A small, self-contained HUD registered into the root `shell.overlay` slot.
 * Recording is strictly click-to-start / click-to-stop. The Host half owns the
 * model loop and desktop actions; this file only captures speech, displays
 * status, and sends explicit commands/stop requests over same-origin routes.
 */
window.__ModuleLoader__.load({
  id: 'dsh-desktop-pilot',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const API = '/api/dsh-desktop-pilot'
    const VERSION = '0.1.1'
    const MAX_RECORDING_MS = 30_000
    const zh = (typeof navigator !== 'undefined' ? navigator.language : 'zh').toLowerCase().startsWith('zh')

    const TEXT = zh ? {
      name: 'Desktop Pilot',
      open: '打开 Desktop Pilot',
      close: '收起 Desktop Pilot',
      idle: '待命',
      starting: '正在准备…',
      thinking: '正在看屏幕并思考…',
      acting: '正在操作…',
      waiting: '等待界面响应…',
      done: '本轮结束',
      error: '出错了',
      stop: '停止',
      stopTitle: '停止当前任务（也可以随时按 F9 急停）',
      stopShort: '停止',
      offline: '后台暂时不可用。请稍等一下，或重新启用插件后再试。',
      busyServer: '无法连接 Desktop Pilot 后台',
      placeholder: '也可以打字下指令，例如：帮我打开设置',
      micStart: '开始说话',
      micStop: '说完了，识别',
      micStarting: '正在请求麦克风…',
      micUploading: '正在识别语音…',
      micHint: '只有点「开始说话」才会录音，最长 30 秒。',
      send: '执行',
      emptyCommand: '先说一句，或者打一段指令。',
      transcript: '你说',
      summary: '总结',
      actions: '已经做了',
      footer: 'F9 急停 · 只操作主屏幕 · 截图作为 DSH 附件保存',
      model: '看屏模型',
      noSpeech: '没有识别到内容，请再说一次，或者直接打字。',
      micDenied: '没有麦克风权限。请在系统或应用设置里允许 DSH 使用麦克风，或者直接打字。',
      micMissing: '没有找到可用的麦克风。请检查设备，或者直接打字。',
      micBusy: '麦克风被占用了，暂时录不了。请关掉占用麦克风的程序，或者直接打字。',
      micUnsupported: '当前环境不支持浏览器录音。请直接打字下指令。',
      micEmpty: '没有录到声音，请靠近麦克风再说一次，或者直接打字。',
      micFailed: '语音识别没有成功。可以重试，或者直接打字下指令。',
      commandTimeout: '提交指令超时了。请重新打开面板查看状态，确认没有在运行后再试。',
      stopTimeout: '停止请求超时了。请再点一次「停止」，或按 F9 急停。',
      statusRunning: '运行中',
      step: '步',
      emptyLog: '还没有动作。给出指令后，这里会显示它做了什么。',
      stoppedHint: '已经执行的操作不会撤回。',
    } : {
      name: 'Desktop Pilot',
      open: 'Open Desktop Pilot',
      close: 'Collapse Desktop Pilot',
      idle: 'Idle',
      starting: 'Getting ready…',
      thinking: 'Looking at the screen…',
      acting: 'Acting…',
      waiting: 'Waiting for the UI…',
      done: 'Run finished',
      error: 'Something went wrong',
      stop: 'Stop',
      stopTitle: 'Stop the current run (or press F9 at any time)',
      stopShort: 'Stop',
      offline: 'The background helper is unavailable. Wait a moment, or re-enable the plugin and try again.',
      busyServer: 'Cannot reach the Desktop Pilot background',
      placeholder: 'Or type a command, e.g. Open Settings for me',
      micStart: 'Start talking',
      micStop: 'Done — transcribe',
      micStarting: 'Requesting microphone…',
      micUploading: 'Transcribing…',
      micHint: 'The microphone records only after you press Start talking, for up to 30 seconds.',
      send: 'Run',
      emptyCommand: 'Say something or type a command first.',
      transcript: 'You said',
      summary: 'Summary',
      actions: 'Actions taken',
      footer: 'F9 stops instantly · primary screen only · screenshots are kept as DSH attachments',
      model: 'Vision model',
      noSpeech: 'No speech was recognized. Try again, or type the command.',
      micDenied: 'Microphone permission was denied. Allow DSH to use the microphone in system/app settings, or type the command.',
      micMissing: 'No usable microphone was found. Check the device, or type the command.',
      micBusy: 'The microphone is busy. Close the program using it, or type the command.',
      micUnsupported: 'Recording is not available in this environment. Type the command instead.',
      micEmpty: 'No audio was captured. Move closer to the microphone, or type the command.',
      micFailed: 'Speech recognition did not complete. Try again, or type the command.',
      commandTimeout: 'Submitting the command timed out. Reopen the panel to check its state before trying again.',
      stopTimeout: 'The stop request timed out. Press Stop again, or press F9 to stop immediately.',
      statusRunning: 'Running',
      step: 'step',
      emptyLog: 'No actions yet. Once you give a command, its steps show up here.',
      stoppedHint: 'Actions already taken are not undone.',
    }

    const PHASE_LABEL = {
      idle: TEXT.idle,
      starting: TEXT.starting,
      thinking: TEXT.thinking,
      acting: TEXT.acting,
      waiting: TEXT.waiting,
      done: TEXT.done,
      error: TEXT.error,
    }
    const RUNNING_PHASES = new Set(['starting', 'thinking', 'acting', 'waiting'])

    const CSS = `
.dsh-dp-root{position:fixed;right:16px;bottom:16px;z-index:2147483000;display:flex;flex-direction:column;align-items:flex-end;gap:8px;pointer-events:none;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:13px;line-height:1.45;color:var(--dsw-alias-label-primary,#eef1f5);-webkit-font-smoothing:antialiased}
.dsh-dp-root *{box-sizing:border-box}
.dsh-dp-root>*{pointer-events:auto}
.dsh-dp-panel{width:min(348px,calc(100vw - 24px));max-height:min(620px,calc(100vh - 32px));overflow:auto;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:16px;background:var(--dsw-alias-bg-overlay,#1c2028);background:color-mix(in srgb,var(--dsw-alias-bg-overlay,#1c2028) 96%,transparent);box-shadow:0 14px 40px rgba(0,0,0,.28);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}
.dsh-dp-head{display:flex;align-items:center;gap:9px;padding:11px 12px 10px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,140,160,.24))}
.dsh-dp-dot{width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:var(--dsw-alias-state-idle-primary,#8d98aa)}
.dsh-dp-dot.is-running{background:var(--dsw-alias-state-success-primary,#31b67b);animation:dsh-dp-breathe 1.4s ease-in-out infinite}
.dsh-dp-dot.is-error{background:var(--dsw-alias-state-error-primary,#e05555)}
.dsh-dp-dot.is-done{background:var(--dsw-alias-brand-primary,#247bbf)}
.dsh-dp-title{font-weight:650;letter-spacing:.01em;flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-dp-version{font-size:10.5px;color:var(--dsw-alias-label-secondary,#9aa5b5);flex:0 0 auto}
.dsh-dp-iconbtn{width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#9aa5b5);cursor:pointer;font-size:16px;line-height:1;flex:0 0 auto}
.dsh-dp-iconbtn:hover{background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.18));color:var(--dsw-alias-label-primary,#eef1f5)}
.dsh-dp-body{padding:12px 14px 12px;display:flex;flex-direction:column;gap:10px}
.dsh-dp-status{display:flex;align-items:flex-start;gap:8px;font-size:13px;overflow-wrap:anywhere}
.dsh-dp-status .dsh-dp-dot{margin-top:6px}
.dsh-dp-status-text{font-weight:550;min-width:0;flex:1 1 auto}
.dsh-dp-status.is-error .dsh-dp-status-text{color:var(--dsw-alias-state-error-primary,#e05555)}
.dsh-dp-sub{font-size:11.5px;color:var(--dsw-alias-label-secondary,#9aa5b5);overflow-wrap:anywhere}
.dsh-dp-badge{flex:0 0 auto;font-size:10.5px;font-weight:600;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.14));color:var(--dsw-alias-label-secondary,#9aa5b5);margin-top:1px}
.dsh-dp-quote{border-left:2px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));padding:1px 0 1px 9px;font-size:12px;overflow-wrap:anywhere}
.dsh-dp-quote b{display:block;font-size:10.5px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--dsw-alias-label-secondary,#9aa5b5);margin-bottom:1px}
.dsh-dp-alert{border-radius:10px;padding:8px 10px;font-size:12px;overflow-wrap:anywhere;background:rgba(224,85,85,.12);border:1px solid rgba(224,85,85,.32);color:var(--dsw-alias-state-error-primary,#e05555)}
.dsh-dp-mainbtn{appearance:none;width:100%;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:10px;padding:8px 10px;font-size:12.5px;font-weight:600;cursor:pointer;color:var(--dsw-alias-label-primary,#eef1f5);background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.14));display:inline-flex;align-items:center;justify-content:center;gap:7px}
.dsh-dp-mainbtn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1,rgba(127,140,160,.22))}
.dsh-dp-mainbtn:disabled{opacity:.55;cursor:not-allowed}
.dsh-dp-mainbtn.is-primary{background:var(--dsw-alias-brand-primary,#247bbf);border-color:transparent;color:#fff}
.dsh-dp-mainbtn.is-primary:hover:not(:disabled){filter:brightness(1.08);background:var(--dsw-alias-brand-primary,#247bbf)}
.dsh-dp-mainbtn.is-recording{background:rgba(224,85,85,.15);border-color:rgba(224,85,85,.5);color:var(--dsw-alias-state-error-primary,#ef7777)}
.dsh-dp-mainbtn.is-danger{border-color:rgba(224,85,85,.5);color:var(--dsw-alias-state-error-primary,#e05555);background:rgba(224,85,85,.08)}
.dsh-dp-row{display:flex;gap:7px;align-items:stretch}
.dsh-dp-textarea{flex:1 1 auto;min-width:0;resize:none;border:1px solid var(--dsw-alias-border-l1,rgba(127,140,160,.3));border-radius:10px;background:var(--dsw-alias-bg-layer-1,rgba(127,140,160,.08));color:var(--dsw-alias-label-primary,#eef1f5);font:inherit;font-size:12.5px;line-height:1.45;padding:7px 9px;outline:none}
.dsh-dp-textarea::placeholder{color:var(--dsw-alias-label-secondary,#9aa5b5);opacity:.85}
.dsh-dp-textarea:focus-visible{border-color:var(--dsw-alias-brand-primary,#247bbf);box-shadow:0 0 0 2px rgba(36,123,191,.22)}
.dsh-dp-textarea:disabled{opacity:.55}
.dsh-dp-send{flex:0 0 auto;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:10px;background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.14));color:var(--dsw-alias-label-primary,#eef1f5);font:inherit;font-size:12.5px;font-weight:600;padding:0 12px;cursor:pointer}
.dsh-dp-send:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1,rgba(127,140,160,.24))}
.dsh-dp-send:disabled{opacity:.5;cursor:not-allowed}
.dsh-dp-hint{font-size:11px;color:var(--dsw-alias-label-secondary,#9aa5b5);overflow-wrap:anywhere}
.dsh-dp-actions{display:flex;flex-direction:column;gap:4px}
.dsh-dp-action{display:flex;align-items:flex-start;gap:6px;font-size:11.5px;color:var(--dsw-alias-label-secondary,#9aa5b5);overflow-wrap:anywhere}
.dsh-dp-action .dsh-dp-stepno{flex:0 0 auto;font-variant-numeric:tabular-nums;min-width:15px;text-align:right;opacity:.8}
.dsh-dp-foot{border-top:1px solid var(--dsw-alias-border-l1,rgba(127,140,160,.24));padding:8px 14px 10px;display:flex;flex-direction:column;gap:2px}
.dsh-dp-dock{display:flex;align-items:center;gap:6px}
.dsh-dp-pill{appearance:none;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:999px;background:var(--dsw-alias-bg-overlay,#1c2028);background:color-mix(in srgb,var(--dsw-alias-bg-overlay,#1c2028) 94%,transparent);box-shadow:0 8px 24px rgba(0,0,0,.24);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);color:var(--dsw-alias-label-primary,#eef1f5);font:inherit;font-size:12.5px;font-weight:600;padding:7px 12px 7px 10px;display:inline-flex;align-items:center;gap:7px;cursor:pointer}
.dsh-dp-pill:hover{filter:brightness(1.08)}
.dsh-dp-pill small{font-size:11px;font-weight:500;color:var(--dsw-alias-label-secondary,#9aa5b5);font-variant-numeric:tabular-nums}
.dsh-dp-pill.is-stop{color:var(--dsw-alias-state-error-primary,#e05555);border-color:rgba(224,85,85,.45);padding:7px 12px}
.dsh-dp-root button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#247bbf);outline-offset:2px}
@keyframes dsh-dp-breathe{0%,100%{box-shadow:0 0 0 0 rgba(49,182,123,.45)}50%{box-shadow:0 0 0 4px rgba(49,182,123,0)}}
@media (prefers-reduced-motion:reduce){.dsh-dp-dot.is-running{animation:none}}
`

    function toBase64(bytes) {
      let text = ''
      for (let i = 0; i < bytes.length; i += 8192) {
        text += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192))
      }
      return btoa(text)
    }

    /** Canonical PCM16 WAV, 16 kHz mono — the format accepted by Host speech-to-text. */
    function encodeWave(samples) {
      const bytes = new Uint8Array(44 + samples.length * 2)
      const view = new DataView(bytes.buffer)
      const text = (at, value) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i) }
      text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ')
      view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
      view.setUint32(24, 16000, true); view.setUint32(28, 32000, true)
      view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data')
      view.setUint32(40, samples.length * 2, true)
      for (let i = 0; i < samples.length; i++) {
        const value = Math.max(-1, Math.min(1, samples[i]))
        view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
      }
      return bytes
    }

    function describeMicError(error) {
      const name = error && error.name ? error.name : ''
      if (name === 'NotAllowedError' || name === 'SecurityError') return TEXT.micDenied
      if (name === 'NotFoundError' || name === 'OverconstrainedError') return TEXT.micMissing
      if (name === 'NotReadableError' || name === 'TrackStartError') return TEXT.micBusy
      if (error && error.message === 'empty') return TEXT.micEmpty
      return error && error.message ? error.message : TEXT.micFailed
    }

    async function readJsonResponse(response) {
      let data = null
      try { data = await response.json() } catch { /* non-JSON error page */ }
      if (!response.ok || data?.ok === false) {
        const detail = typeof data?.error === 'string'
          ? data.error
          : data?.error && typeof data.error.message === 'string' ? data.error.message : ''
        const error = new Error(detail || `HTTP ${response.status}`)
        error.status = response.status
        throw error
      }
      return data
    }

    async function postJson(path, body, timeoutMs, timeoutMessage = TEXT.micFailed) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        let response
        try {
          response = await fetch(API + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            cache: 'no-store',
            body: JSON.stringify(body),
            signal: controller.signal,
          })
        } catch (error) {
          if (controller.signal.aborted) throw new Error(timeoutMessage)
          throw new Error(TEXT.busyServer)
        }
        return await readJsonResponse(response)
      } finally { clearTimeout(timer) }
    }

    async function stopRecorderAndEncode(rec) {
      const recorder = rec.recorder
      try {
        if (recorder && recorder.state !== 'inactive') {
          await new Promise((resolve, reject) => {
            const done = () => resolve()
            recorder.addEventListener('stop', done, { once: true })
            recorder.addEventListener('error', () => reject(new Error('empty')), { once: true })
            try { recorder.stop() } catch { resolve() }
          })
        }
        rec.stream.getTracks().forEach(track => { try { track.stop() } catch {} })
        const blob = new Blob(rec.chunks, { type: recorder?.mimeType || 'audio/webm' })
        if (blob.size === 0) throw new Error('empty')
        const decoded = await rec.context.decodeAudioData(await blob.arrayBuffer())
        const frames = Math.max(1, Math.floor(Math.min(decoded.duration, MAX_RECORDING_MS / 1000) * 16000))
        const offline = new OfflineAudioContext(1, frames, 16000)
        const source = offline.createBufferSource()
        source.buffer = decoded
        source.connect(offline.destination)
        source.start()
        const rendered = await offline.startRendering()
        return encodeWave(rendered.getChannelData(0))
      } finally {
        try { rec.stream.getTracks().forEach(track => track.stop()) } catch {}
        try { if (rec.context.state !== 'closed') await rec.context.close() } catch {}
      }
    }

    function DesktopPilotHud() {
      const [status, setStatus] = useState(null)
      const [offlineError, setOfflineError] = useState('')
      const [open, setOpen] = useState(false)
      const [typed, setTyped] = useState('')
      const [clientError, setClientError] = useState('')
      const [recording, setRecording] = useState(false)
      const [micPending, setMicPending] = useState(false)
      const [uploading, setUploading] = useState(false)
      const [elapsed, setElapsed] = useState(0)
      const recRef = useRef(null)
      const aliveRef = useRef(true)
      const runningRef = useRef(false)

      const state = status?.state || null
      const phase = state?.phase || 'idle'
      const running = RUNNING_PHASES.has(phase)
      runningRef.current = running
      const micBusy = micPending || uploading
      const locked = running || micBusy

      const refresh = useCallback(async () => {
        try {
          const response = await fetch(API + '/status', { credentials: 'same-origin', cache: 'no-store' })
          const data = await readJsonResponse(response)
          if (!aliveRef.current) return
          setStatus(data)
          setOfflineError('')
        } catch (error) {
          if (!aliveRef.current) return
          setOfflineError(error && error.message && error.message !== 'HTTP 404' ? TEXT.offline : TEXT.offline)
        }
      }, [])

      useEffect(() => {
        aliveRef.current = true
        let timer = null
        let cancelled = false
        const tick = async () => {
          if (cancelled) return
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') await refresh()
          if (!cancelled) timer = setTimeout(tick, runningRef.current ? 500 : 900)
        }
        void tick()
        return () => {
          cancelled = true
          aliveRef.current = false
          if (timer) clearTimeout(timer)
          const rec = recRef.current
          recRef.current = null
          if (rec) {
            if (rec.timer) clearInterval(rec.timer)
            try { if (rec.recorder && rec.recorder.state !== 'inactive') rec.recorder.stop() } catch {}
            try { rec.stream.getTracks().forEach(track => track.stop()) } catch {}
            try { if (rec.context && rec.context.state !== 'closed') void rec.context.close() } catch {}
          }
        }
        // The loop is created once; runningRef tunes its cadence without restarting capture state.
      }, [refresh])

      const submitText = useCallback(async (raw) => {
        const text = String(raw ?? '').trim()
        if (!text) { setClientError(TEXT.emptyCommand); return }
        setClientError('')
        try {
          await postJson('/command', { text }, 15_000, TEXT.commandTimeout)
          if (!aliveRef.current) return
          setTyped('')
          await refresh()
        } catch (error) {
          if (!aliveRef.current) return
          setClientError(error.message || TEXT.busyServer)
          await refresh()
        }
      }, [refresh])

      const finishRecording = useCallback(async (rec) => {
        if (!rec || rec.finishing) return
        rec.finishing = true
        if (rec.timer) clearInterval(rec.timer)
        if (recRef.current === rec) recRef.current = null
        setRecording(false)
        setElapsed(0)
        setMicPending(true)
        setClientError('')
        try {
          const wav = await stopRecorderAndEncode(rec)
          if (!aliveRef.current) return
          setMicPending(false)
          setUploading(true)
          const result = await postJson('/transcribe', {
            audioBase64: toBase64(wav),
            language: zh ? 'zh' : 'en',
          }, 55_000)
          if (!aliveRef.current) return
          setUploading(false)
          const text = typeof result?.text === 'string' ? result.text.trim() : ''
          if (!text) { setClientError(TEXT.noSpeech); return }
          await submitText(text)
        } catch (error) {
          if (!aliveRef.current) return
          setMicPending(false)
          setUploading(false)
          setClientError(error && error.message ? error.message : TEXT.micFailed)
        }
      }, [submitText])

      const startRecording = useCallback(async () => {
        if (recRef.current || micPending || uploading || running) return
        setClientError('')
        setMicPending(true)
        let stream = null
        let context = null
        try {
          if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || typeof AudioContext === 'undefined') {
            throw new Error(TEXT.micUnsupported)
          }
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true },
            video: false,
          })
          if (!aliveRef.current) { stream.getTracks().forEach(track => track.stop()); return }
          context = new AudioContext()
          const recorder = new MediaRecorder(stream)
          const rec = { stream, context, recorder, chunks: [], startedAt: Date.now(), timer: null, finishing: false }
          recorder.ondataavailable = (event) => { if (event.data && event.data.size > 0) rec.chunks.push(event.data) }
          recorder.onerror = () => { if (recRef.current === rec) void finishRecording(rec) }
          recorder.start()
          rec.timer = setInterval(() => {
            if (recRef.current !== rec) return
            const seconds = (Date.now() - rec.startedAt) / 1000
            setElapsed(seconds)
            if (seconds * 1000 >= MAX_RECORDING_MS) void finishRecording(rec)
          }, 200)
          recRef.current = rec
          setRecording(true)
          setMicPending(false)
          stream = null
          context = null
        } catch (error) {
          if (!aliveRef.current) return
          if (stream) { try { stream.getTracks().forEach(track => track.stop()) } catch {} }
          if (context && context.state !== 'closed') { try { void context.close() } catch {} }
          setMicPending(false)
          setRecording(false)
          setClientError(describeMicError(error))
        }
      }, [finishRecording, micPending, running, uploading])

      const stopRecording = useCallback(() => {
        const rec = recRef.current
        if (rec) void finishRecording(rec)
      }, [finishRecording])

      const stopRun = useCallback(async () => {
        setClientError('')
        try {
          await postJson('/stop', {}, 10_000, TEXT.stopTimeout)
          await refresh()
        } catch (error) {
          if (!aliveRef.current) return
          setClientError(error.message || TEXT.busyServer)
        }
      }, [refresh])

      const onTypedKeyDown = (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.altKey) {
          if (event.nativeEvent && event.nativeEvent.isComposing) return
          event.preventDefault()
          if (!locked) void submitText(typed)
        }
      }

      const stateMessage = state?.message || (running ? PHASE_LABEL[phase] : offlineError || TEXT.idle)
      const dotClass = phase === 'error' ? 'is-error' : running ? 'is-running' : phase === 'done' ? 'is-done' : ''
      const actions = state?.actions || []
      const modelLabel = status?.selection ? `${status.selection.provider} / ${status.selection.model}` : ''
      const micLabel = recording
        ? `${TEXT.micStop} · ${Math.min(30, elapsed).toFixed(1)}s`
        : micPending ? TEXT.micStarting : uploading ? TEXT.micUploading : TEXT.micStart
      const style = h('style', null, CSS)

      if (!open) {
        return h(React.Fragment, null, style,
          h('div', { className: 'dsh-dp-root' },
            h('div', { className: 'dsh-dp-dock' },
              h('button', {
                type: 'button', className: 'dsh-dp-pill', onClick: () => setOpen(true),
                title: TEXT.open, 'aria-expanded': false,
              },
              h('span', { className: 'dsh-dp-dot ' + dotClass, 'aria-hidden': true }),
              h('span', null, TEXT.name),
              running ? h('small', null, `${state?.step || 0}/${state?.maxSteps || 10}`) : null),
              running ? h('button', {
                type: 'button', className: 'dsh-dp-pill is-stop', onClick: () => { void stopRun() }, title: TEXT.stopTitle,
              }, TEXT.stopShort) : null)))
      }

      return h(React.Fragment, null, style,
        h('div', { className: 'dsh-dp-root' },
          h('section', { className: 'dsh-dp-panel', role: 'region', 'aria-label': TEXT.name },
            h('div', { className: 'dsh-dp-head' },
              h('span', { className: 'dsh-dp-dot ' + dotClass, 'aria-hidden': true }),
              h('div', { className: 'dsh-dp-title' }, TEXT.name),
              h('span', { className: 'dsh-dp-version' }, 'v' + (status?.version || VERSION)),
              h('button', {
                type: 'button', className: 'dsh-dp-iconbtn', onClick: () => setOpen(false),
                'aria-label': TEXT.close, title: TEXT.close,
              }, '×')),
            h('div', { className: 'dsh-dp-body' },
              h('div', { className: 'dsh-dp-status' + (phase === 'error' ? ' is-error' : ''), role: 'status', 'aria-live': 'polite' },
                h('span', { className: 'dsh-dp-dot ' + dotClass, 'aria-hidden': true }),
                h('span', { className: 'dsh-dp-status-text' }, stateMessage),
                running ? h('span', { className: 'dsh-dp-badge' }, `${state?.step || 0}/${state?.maxSteps || 10}`) : null),

              state?.transcript ? h('div', { className: 'dsh-dp-quote' },
                h('b', null, TEXT.transcript), state.transcript) : null,

              offlineError ? h('div', { className: 'dsh-dp-alert', role: 'alert' }, offlineError) : null,
              clientError ? h('div', { className: 'dsh-dp-alert', role: 'alert' }, clientError) : null,
              phase === 'error' && state?.message && !clientError && !offlineError
                ? h('div', { className: 'dsh-dp-hint' }, zh ? '已经停止。可以换一条更明确的指令再试，或者直接接管鼠标。' : 'The run has stopped. Try a more specific command, or take over with the mouse.') : null,

              running
                ? h('button', {
                    type: 'button', className: 'dsh-dp-mainbtn is-danger', onClick: () => { void stopRun() }, title: TEXT.stopTitle,
                  }, '■  ', TEXT.stop, zh ? ' / F9 急停' : ' / F9')
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                    h('button', {
                      type: 'button',
                      className: 'dsh-dp-mainbtn ' + (recording ? 'is-recording' : 'is-primary'),
                      onClick: () => { if (recording) stopRecording(); else void startRecording() },
                      disabled: micPending || uploading,
                      'aria-pressed': recording,
                    }, recording ? '■  ' + micLabel : micPending || uploading ? '…  ' + micLabel : '🎙  ' + micLabel),
                    h('div', { className: 'dsh-dp-hint' }, TEXT.micHint)),

              h('div', { className: 'dsh-dp-row' },
                h('textarea', {
                  className: 'dsh-dp-textarea', rows: 2, maxLength: 2000,
                  value: typed, onChange: (event) => setTyped(event.target.value), onKeyDown: onTypedKeyDown,
                  placeholder: TEXT.placeholder, 'aria-label': TEXT.placeholder, disabled: locked,
                }),
                h('button', {
                  type: 'button', className: 'dsh-dp-send', disabled: locked || !typed.trim(),
                  onClick: () => { void submitText(typed) }, title: zh ? '执行（Enter）' : 'Run (Enter)',
                }, TEXT.send)),

              actions.length > 0 ? h('div', { className: 'dsh-dp-actions' },
                h('div', { className: 'dsh-dp-hint', style: { fontWeight: 600 } }, TEXT.actions),
                actions.slice(-4).map((item, index) => h('div', { className: 'dsh-dp-action', key: `${item.step}-${index}` },
                  h('span', { className: 'dsh-dp-stepno' }, String(item.step)),
                  h('span', null, '✓ ' + (item.label || item.action))))) : null,
              state?.summary && phase !== 'error' ? h('div', { className: 'dsh-dp-hint' },
                h('b', { style: { fontWeight: 600 } }, TEXT.summary + '：'), state.summary) : null),

            h('div', { className: 'dsh-dp-foot' },
              h('div', { className: 'dsh-dp-hint' }, TEXT.footer),
              modelLabel ? h('div', { className: 'dsh-dp-hint' }, `${TEXT.model}：${modelLabel}`) : null))))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'dsh-desktop-pilot-hud',
          order: 96,
        }, DesktopPilotHud))
      },
    }
  },
})
