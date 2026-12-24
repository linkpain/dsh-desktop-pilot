/**
 * DSH Desktop Pilot — Client half.
 *
 * A small, self-contained HUD registered into the root `shell.overlay` slot.
 * Microphone capture is explicit (continuous listening or push-to-talk). The
 * HUD streams 16 kHz PCM16 chunks over the same-origin WebSocket; the Host's
 * VoiceBus segments utterances and hands the final transcript to the planner.
 */
window.__ModuleLoader__.load({
  id: 'dsh-desktop-pilot',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const API = '/api/dsh-desktop-pilot'
    const STREAM_PATH = API + '/stream'
    const VERSION = '2.0.0'
    const VOICE_SAMPLE_RATE = 16000
    const zh = (typeof navigator !== 'undefined' ? navigator.language : 'zh').toLowerCase().startsWith('zh')

    const TEXT = zh ? {
      name: 'Desktop Pilot',
      open: '打开 Desktop Pilot',
      start: '开始',
      panel: '面板',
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
      micStart: '开始聆听',
      micStop: '停止聆听',
      micStarting: '正在请求麦克风…',
      micUploading: '正在识别语音…',
      micHint: '持续聆听时直接说话即可下指令；再次说话会打断当前任务。',
      micBatchHint: '当前语音识别是整段识别：说完后才会转写并开始执行。',
      micUnavailable: '当前没有可用的语音识别服务，请直接打字下指令。',
      micNeedsConnection: '语音需要实时连接，正在重连，请稍后再试。',
      pttStart: '按住说话',
      pttRelease: '松开发送',
      voicePartial: '正在识别',
      realtimeOutput: '实时回复',
      realtime: '实时语音',
      realtimeNotConfigured: '未配置',
      voiceListening: '正在聆听…',
      voiceSpeaking: '正在听你说话…',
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
      confirmTitle: '需要你确认',
      confirmAllow: '允许',
      confirmDeny: '拒绝',
      confirmRisk: '风险等级',
    } : {
      name: 'Desktop Pilot',
      open: 'Open Desktop Pilot',
      start: 'Start',
      panel: 'Panel',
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
      micStart: 'Start listening',
      micStop: 'Stop listening',
      micStarting: 'Requesting microphone…',
      micUploading: 'Transcribing…',
      micHint: 'Speak while listening continuously; speaking again interrupts the current run.',
      micBatchHint: 'Speech recognition is utterance-based here: it transcribes after you finish speaking.',
      micUnavailable: 'No speech recognition service is available. Type your command instead.',
      micNeedsConnection: 'Voice needs the live connection; reconnecting, try again shortly.',
      pttStart: 'Hold to talk',
      pttRelease: 'Release to send',
      voicePartial: 'Hearing',
      realtimeOutput: 'Realtime reply',
      realtime: 'Realtime voice',
      realtimeNotConfigured: 'not configured',
      voiceListening: 'Listening…',
      voiceSpeaking: 'Hearing you…',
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
      confirmTitle: 'Confirmation needed',
      confirmAllow: 'Allow',
      confirmDeny: 'Deny',
      confirmRisk: 'Risk',
    }

    const SETTINGS_TEXT = zh ? {
      title: 'Desktop Pilot 设置',
      subtitle: '控制桌面助手如何看屏、如何操作，以及安全与用量。',
      loading: '正在读取设置…',
      loadFailed: '读取设置失败。',
      save: '保存设置',
      saving: '正在保存…',
      saved: '设置已保存。',
      saveFailed: '保存设置失败。',
      refresh: '刷新',
      error: '出错了',
      close: '关闭',
      modeTitle: '运行模式',
      modeHint: '后台模式使用 UI Automation，不移动你的鼠标；真实键鼠模式会抢占光标。',
      runMode: '默认执行模式',
      brainMode: '语音决策路径',
      brainHint: 'Native Live 把音频和屏幕直接送入 Realtime 模型；Realtime 不可用时回退 STT 和 Planner。Planner 模式不建立 Realtime 会话。',
      brainNative: 'Native Live（边听边做）',
      brainPlanner: 'Planner（先转写再规划）',
      brainReady: 'Native Live 已连接：语音直接由 Realtime 模型处理。',
      brainFallback: 'Native Live 未连接 Realtime，当前音频回退 STT 和 Planner；键入指令使用 DSH 当前模型。',
      brainPlannerNote: '已选择 Planner 路径；不会建立 Realtime 会话。',
      realtimeBackend: '实时语音后端',
      targetFps: '目标帧率（0 为自适应）',
      sessionLimit: '单次会话上限（分钟）',
      idleDisconnect: '空闲断开（秒）',
      monitor: '显示器编号（从 0 开始）',
      emergencyKey: '急停快捷键',
      physicalInterrupt: '物理键鼠输入时让出控制',
      physicalInterruptHint: '检测到你在操作鼠标或键盘后，AI 暂停动作并等待下一句指令。',
      modelsTitle: '模型与密钥',
      modelsHint: 'Realtime 和快速判断使用独立 API；Planner 可以跟随 DSH 的默认视觉模型。',
      plannerFollow: 'Planner 跟随 DSH 默认视觉模型',
      plannerProvider: 'Planner Provider（留空跟随默认）',
      plannerModel: 'Planner 模型（留空跟随默认）',
      decider: 'FastDecider',
      stt: '语音识别',
      tts: '启用实时语音回复（TTS）',
      ttsHint: '播放 Realtime 返回的语音；建议使用耳机，避免麦克风回授。',
      geminiModel: 'Gemini Live 模型',
      openaiModel: 'OpenAI Realtime 模型',
      geminiKey: 'GEMINI_API_KEY',
      openaiKey: 'OPENAI_API_KEY',
      keyConfigured: '已配置',
      keyMissing: '未配置',
      keySource: '来源',
      keyPlaceholder: '粘贴 API Key（不会写进设置文件）',
      saveKey: '保存 Key',
      clearKey: '清除 Key',
      keySaved: 'API Key 已保存到 DSH 凭据。',
      keyCleared: 'API Key 已清除。',
      keyFailed: '保存 API Key 失败。',
      securityTitle: '隐私与安全',
      securityHint: '密码框会遮罩；高风险动作（L3）始终需要你确认。',
      streamingConsent: '已授权读取并发送屏幕画面',
      streamingConsentHint: '首次运行任务前会请求授权；关闭后会重新询问。',
      redactPasswords: '遮罩密码框和敏感窗口',
      redactPasswordsHint: '这是硬性保护，不能关闭。',
      sensitiveApps: '额外敏感应用（每行一个关键字）',
      sensitiveAppsHint: '窗口标题命中这些关键字时会遮罩并升级风险等级。',
      confirmHighRisk: '高风险动作必须确认',
      confirmHighRiskHint: '这是硬性保护，不能关闭。',
      confirmSideEffects: '普通点击/输入也先确认',
      confirmSideEffectsHint: '更保守；每个 L2 动作都需要你点允许。',
      usageTitle: '用量与花费',
      usageHint: '按公开价目表本地估算，不等于账单；不保存提示词、截图或音频。',
      currentSession: '本会话',
      duration: '时长',
      requests: '模型请求',
      frames: '已发送帧',
      estimatedCost: '估算花费',
      monthly: '本月累计',
      provider: 'Provider',
      simple: '简单任务',
      medium: '中等任务',
      complex: '复杂任务',
      taskBreakdown: '按任务复杂度',
      hourly: '当前配置估算',
      perHour: '/ 小时',
      notConfigured: '未配置',
      connected: '已连接',
      disconnected: '未连接',
      realtimeStatus: '实时语音状态',
      estimateNote: '估算基于当前配置的帧率、音频占比和公开单价；真实账单以供应商为准。',
    } : {
      title: 'Desktop Pilot settings',
      subtitle: 'Control how the desktop assistant sees the screen, acts, and stays safe.',
      loading: 'Loading settings…',
      loadFailed: 'Could not load settings.',
      save: 'Save settings',
      saving: 'Saving…',
      saved: 'Settings saved.',
      saveFailed: 'Could not save settings.',
      refresh: 'Refresh',
      error: 'Something went wrong',
      close: 'Close',
      modeTitle: 'Run mode',
      modeHint: 'Background uses UI Automation without moving your mouse; drive takes over the physical pointer.',
      runMode: 'Default execution mode',
      brainMode: 'Voice brain',
      brainHint: 'Native Live sends audio and screen directly to the Realtime model; it falls back to STT and Planner only when Realtime is unavailable. Planner mode never opens a Realtime session.',
      brainNative: 'Native Live (listen and act)',
      brainPlanner: 'Planner (STT, then plan)',
      brainReady: 'Native Live is connected: speech is handled by the Realtime model.',
      brainFallback: 'Native Live has no Realtime connection: audio falls back to STT and Planner; typed input uses the current DSH model.',
      brainPlannerNote: 'Planner path selected; no Realtime session will be opened.',
      realtimeBackend: 'Realtime voice backend',
      targetFps: 'Target FPS (0 = adaptive)',
      sessionLimit: 'Session limit (minutes)',
      idleDisconnect: 'Idle disconnect (seconds)',
      monitor: 'Monitor index (starting at 0)',
      emergencyKey: 'Emergency stop key',
      physicalInterrupt: 'Yield on physical input',
      physicalInterruptHint: 'When you move the mouse or type, the AI pauses and waits for your next instruction.',
      modelsTitle: 'Models and keys',
      modelsHint: 'Realtime and fast decisions use independent APIs; Planner can follow the DSH default vision model.',
      plannerFollow: 'Planner follows the DSH default vision model',
      plannerProvider: 'Planner provider (empty = default)',
      plannerModel: 'Planner model (empty = default)',
      decider: 'FastDecider',
      stt: 'Speech recognition',
      tts: 'Enable realtime spoken replies (TTS)',
      ttsHint: 'Plays audio returned by Realtime; headphones are recommended to avoid echo.',
      geminiModel: 'Gemini Live model',
      openaiModel: 'OpenAI Realtime model',
      geminiKey: 'GEMINI_API_KEY',
      openaiKey: 'OPENAI_API_KEY',
      keyConfigured: 'Configured',
      keyMissing: 'Not configured',
      keySource: 'Source',
      keyPlaceholder: 'Paste an API key (never stored in settings.json)',
      saveKey: 'Save key',
      clearKey: 'Clear key',
      keySaved: 'API key saved to DSH credentials.',
      keyCleared: 'API key cleared.',
      keyFailed: 'Could not save the API key.',
      securityTitle: 'Privacy and safety',
      securityHint: 'Password fields are masked; high-risk (L3) actions always need your confirmation.',
      streamingConsent: 'Screen capture/send authorized',
      streamingConsentHint: 'The first run asks for permission; turn this off to be asked again.',
      redactPasswords: 'Mask password fields and sensitive windows',
      redactPasswordsHint: 'A hard guarantee that cannot be turned off.',
      sensitiveApps: 'Extra sensitive apps (one keyword per line)',
      sensitiveAppsHint: 'Window titles matching these keywords are masked and escalated.',
      confirmHighRisk: 'Confirm high-risk actions',
      confirmHighRiskHint: 'A hard guarantee that cannot be turned off.',
      confirmSideEffects: 'Also confirm ordinary clicks/typing',
      confirmSideEffectsHint: 'More conservative: every L2 action needs an Allow click.',
      usageTitle: 'Usage and cost',
      usageHint: 'Local estimates from public list prices, not a bill; prompts, screenshots and audio are not stored.',
      currentSession: 'This session',
      duration: 'Duration',
      requests: 'Model requests',
      frames: 'Frames sent',
      estimatedCost: 'Estimated cost',
      monthly: 'This month',
      provider: 'Provider',
      simple: 'Simple tasks',
      medium: 'Medium tasks',
      complex: 'Complex tasks',
      taskBreakdown: 'By task complexity',
      hourly: 'Current configuration estimate',
      perHour: '/ hour',
      notConfigured: 'not configured',
      connected: 'connected',
      disconnected: 'disconnected',
      realtimeStatus: 'Realtime voice status',
      estimateNote: 'Estimates depend on frame rate, audio share and public prices; your provider bill is authoritative.',
    }

    const MODE_LABELS = zh
      ? { background: '后台（UIA）', drive: '真实键鼠', guide: '只指引', 'dry-run': '只规划' }
      : { background: 'Background (UIA)', drive: 'Drive (input)', guide: 'Guide only', 'dry-run': 'Dry run' }
    const BACKEND_LABELS = zh
      ? { gemini: 'Gemini Live', openai: 'OpenAI Realtime', off: '关闭' }
      : { gemini: 'Gemini Live', openai: 'OpenAI Realtime', off: 'Off' }
    const BRAIN_LABELS = zh
      ? { native: 'Native Live（边听边做）', planner: 'Planner（先转写再规划）' }
      : { native: 'Native Live (listen and act)', planner: 'Planner (STT, then plan)' }
    const SOURCE_LABELS = zh
      ? { credentials: 'DSH 凭据', env: '环境变量', none: '—' }
      : { credentials: 'DSH credentials', env: 'environment', none: '—' }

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
.dsh-dp-root{position:fixed;left:121px;right:auto;bottom:16px;width:155px;z-index:2147483000;display:flex;flex-direction:column;align-items:flex-end;gap:8px;pointer-events:none;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:13px;line-height:1.45;color:var(--dsw-alias-label-primary,#eef1f5);-webkit-font-smoothing:antialiased}
.dsh-dp-root *{box-sizing:border-box}
.dsh-dp-root>*{pointer-events:auto}
.dsh-dp-panel{width:min(260px,calc(100vw - 24px));max-height:min(620px,calc(100vh - 32px));overflow:auto;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:16px;background:var(--dsw-alias-bg-overlay,#1c2028);background:color-mix(in srgb,var(--dsw-alias-bg-overlay,#1c2028) 96%,transparent);box-shadow:0 14px 40px rgba(0,0,0,.28);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}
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
.dsh-dp-confirm{border-radius:10px;padding:9px 10px;font-size:12px;overflow-wrap:anywhere;background:rgba(224,85,85,.08);border:1px solid rgba(224,85,85,.42);display:flex;flex-direction:column;gap:7px}
.dsh-dp-confirm b{font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--dsw-alias-state-error-primary,#e05555)}
.dsh-dp-confirm-question{font-size:12.5px;font-weight:550;overflow-wrap:anywhere}
.dsh-dp-confirm-risk{font-size:11px;color:var(--dsw-alias-label-secondary,#9aa5b5)}
.dsh-dp-confirm-actions{display:flex;gap:7px}
.dsh-dp-confirm-actions button{flex:1 1 0;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:8px;padding:7px 9px;font:inherit;font-size:12px;font-weight:650;cursor:pointer;color:var(--dsw-alias-label-primary,#eef1f5);background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.14))}
.dsh-dp-confirm-actions button.is-allow{background:var(--dsw-alias-brand-primary,#247bbf);border-color:transparent;color:#fff}
.dsh-dp-confirm-actions button.is-deny{color:var(--dsw-alias-state-error-primary,#e05555);border-color:rgba(224,85,85,.42)}
.dsh-dp-mainbtn{appearance:none;width:100%;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:10px;padding:8px 10px;font-size:12.5px;font-weight:600;cursor:pointer;color:var(--dsw-alias-label-primary,#eef1f5);background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.14));display:inline-flex;align-items:center;justify-content:center;gap:7px}
.dsh-dp-mainbtn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1,rgba(127,140,160,.22))}
.dsh-dp-mainbtn:disabled{opacity:.55;cursor:not-allowed}
.dsh-dp-mainbtn.is-primary{background:var(--dsw-alias-brand-primary,#247bbf);border-color:transparent;color:#fff}
.dsh-dp-mainbtn.is-primary:hover:not(:disabled){filter:brightness(1.08);background:var(--dsw-alias-brand-primary,#247bbf)}
.dsh-dp-mainbtn.is-recording{background:rgba(224,85,85,.15);border-color:rgba(224,85,85,.5);color:var(--dsw-alias-state-error-primary,#ef7777)}
.dsh-dp-mainbtn.is-danger{border-color:rgba(224,85,85,.5);color:var(--dsw-alias-state-error-primary,#e05555);background:rgba(224,85,85,.08)}
.dsh-dp-voice-row{display:flex;gap:6px;align-items:stretch}
.dsh-dp-voice-row .dsh-dp-mainbtn{flex:1 1 0;width:auto;min-width:0;padding:8px 6px;font-size:12px;white-space:nowrap}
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
.dsh-dp-root.is-launcher{width:auto;align-items:flex-start}
.dsh-dp-launcher{appearance:none;height:46px;display:inline-flex;align-items:center;gap:8px;padding:0 14px 0 12px;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:999px;background:var(--dsw-alias-bg-overlay,#1c2028);background:color-mix(in srgb,var(--dsw-alias-bg-overlay,#1c2028) 94%,transparent);box-shadow:0 8px 24px rgba(0,0,0,.24);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);color:var(--dsw-alias-label-primary,#eef1f5);font:inherit;font-size:12.5px;font-weight:650;cursor:pointer}
.dsh-dp-launcher:hover{filter:brightness(1.08)}
.dsh-dp-launcher-label{white-space:nowrap}
.dsh-dp-wave{display:flex;align-items:center;gap:3px;height:24px;flex:0 0 auto}
.dsh-dp-wave i{display:block;width:3px;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary,#5fb6ff);transform-origin:center;opacity:.55;animation:dsh-dp-wave 1.1s ease-in-out infinite;animation-play-state:paused}
.dsh-dp-wave.is-active i{opacity:1;animation-play-state:running}
.dsh-dp-wave i:nth-child(1){height:8px}
.dsh-dp-wave i:nth-child(2){height:15px}
.dsh-dp-wave i:nth-child(3){height:21px}
.dsh-dp-wave i:nth-child(4){height:13px}
.dsh-dp-wave i:nth-child(5){height:19px}
.dsh-dp-wave i:nth-child(6){height:11px}
.dsh-dp-wave i:nth-child(7){height:17px}
.dsh-dp-wave i:nth-child(8){height:9px}
.dsh-dp-wave i:nth-child(9){height:14px}
.dsh-dp-launcher .dsh-dp-wave{height:18px;gap:2px}
.dsh-dp-launcher .dsh-dp-wave i{width:2.5px;opacity:.85}
.dsh-dp-livebar{position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483001;width:min(600px,calc(100vw - 32px));min-height:64px;display:flex;align-items:center;gap:12px;padding:10px 12px 10px 16px;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:22px;background:var(--dsw-alias-bg-overlay,#1c2028);background:color-mix(in srgb,var(--dsw-alias-bg-overlay,#1c2028) 94%,transparent);box-shadow:0 18px 44px rgba(0,0,0,.30);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);color:var(--dsw-alias-label-primary,#eef1f5);font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:13px;line-height:1.4;-webkit-font-smoothing:antialiased}
.dsh-dp-livebar *{box-sizing:border-box}
.dsh-dp-livebar-main{display:flex;align-items:center;gap:12px;flex:1 1 auto;min-width:0}
.dsh-dp-livebar-copy{display:flex;flex-direction:column;gap:1px;flex:1 1 auto;min-width:0}
.dsh-dp-livebar-title{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--dsw-alias-label-secondary,#9aa5b5)}
.dsh-dp-livebar-status{font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-dp-livebar-detail{font-size:11.5px;color:var(--dsw-alias-label-secondary,#9aa5b5);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-dp-livebar-btn{appearance:none;flex:0 0 auto;height:34px;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.14));color:var(--dsw-alias-label-primary,#eef1f5);font:inherit;font-size:12px;font-weight:600;padding:0 11px;cursor:pointer}
.dsh-dp-livebar-btn:hover{background:var(--dsw-alias-bg-layer-1,rgba(127,140,160,.24))}
.dsh-dp-livebar-btn.is-stop{color:var(--dsw-alias-state-error-primary,#e05555);border-color:rgba(224,85,85,.45);background:rgba(224,85,85,.08);padding:0 12px}
.dsh-dp-livebar button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#247bbf);outline-offset:2px}
.dsh-dp-root button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#247bbf);outline-offset:2px}
@keyframes dsh-dp-breathe{0%,100%{box-shadow:0 0 0 0 rgba(49,182,123,.45)}50%{box-shadow:0 0 0 4px rgba(49,182,123,0)}}
@keyframes dsh-dp-wave{0%,100%{transform:scaleY(.35);opacity:.55}50%{transform:scaleY(1);opacity:1}}
@media (prefers-reduced-motion:reduce){.dsh-dp-dot.is-running{animation:none}.dsh-dp-wave.is-active i{animation:none;transform:scaleY(.75)}}

.dsh-dp-settings{padding:22px 24px 28px;display:flex;flex-direction:column;gap:16px;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary,#eef1f5)}
.dsh-dp-settings *{box-sizing:border-box}
.dsh-dp-settings-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.dsh-dp-settings-title{margin:0;font-size:20px;line-height:1.3;font-weight:700;letter-spacing:.01em}
.dsh-dp-settings-sub{margin-top:4px;color:var(--dsw-alias-label-secondary,#9aa5b5);font-size:12px}
.dsh-dp-settings-card{border:1px solid var(--dsw-alias-border-l1,rgba(127,140,160,.28));border-radius:14px;padding:14px 16px;background:var(--dsw-alias-bg-layer-1,rgba(127,140,160,.06));display:flex;flex-direction:column;gap:10px}
.dsh-dp-settings-card h3{margin:0;font-size:14px;font-weight:700}
.dsh-dp-settings-hint{color:var(--dsw-alias-label-secondary,#9aa5b5);font-size:11.5px;overflow-wrap:anywhere}
.dsh-dp-settings-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}
.dsh-dp-settings-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.dsh-dp-settings-label{font-size:12px;font-weight:600}
.dsh-dp-settings-input,.dsh-dp-settings-select,.dsh-dp-settings-textarea{width:100%;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.08));color:var(--dsw-alias-label-primary,#eef1f5);font:inherit;font-size:12.5px;padding:7px 9px;outline:none}
.dsh-dp-settings-textarea{min-height:70px;resize:vertical}
.dsh-dp-settings-input:focus,.dsh-dp-settings-select:focus,.dsh-dp-settings-textarea:focus{border-color:var(--dsw-alias-brand-primary,#247bbf);box-shadow:0 0 0 2px rgba(36,123,191,.2)}
.dsh-dp-settings-check{display:flex;gap:8px;align-items:flex-start;font-size:12.5px}
.dsh-dp-settings-check input{margin-top:2px;flex:0 0 auto}
.dsh-dp-settings-check-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.dsh-dp-settings-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dsh-dp-settings-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.14));color:var(--dsw-alias-label-primary,#eef1f5);font:inherit;font-size:12px;font-weight:600;padding:7px 11px;cursor:pointer}
.dsh-dp-settings-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1,rgba(127,140,160,.24))}
.dsh-dp-settings-btn:disabled{opacity:.55;cursor:not-allowed}
.dsh-dp-settings-btn.is-primary{background:var(--dsw-alias-brand-primary,#247bbf);border-color:transparent;color:#fff}
.dsh-dp-settings-btn.is-danger{border-color:rgba(224,85,85,.45);color:var(--dsw-alias-state-error-primary,#e05555)}
.dsh-dp-settings-alert{border-radius:9px;padding:8px 10px;font-size:12px;background:rgba(224,85,85,.12);border:1px solid rgba(224,85,85,.32);color:var(--dsw-alias-state-error-primary,#e05555)}
.dsh-dp-settings-notice{border-radius:9px;padding:8px 10px;font-size:12px;background:rgba(49,182,123,.12);border:1px solid rgba(49,182,123,.32);color:var(--dsw-alias-state-success-primary,#31b67b)}
.dsh-dp-keyrow{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center}
.dsh-dp-keymeta{font-size:11.5px;color:var(--dsw-alias-label-secondary,#9aa5b5);margin-top:2px}
.dsh-dp-usage-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}
.dsh-dp-usage-cell{border:1px solid var(--dsw-alias-border-l1,rgba(127,140,160,.24));border-radius:10px;padding:10px 11px;background:var(--dsw-alias-bg-layer-1,rgba(127,140,160,.05))}
.dsh-dp-usage-cell b{display:block;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#9aa5b5);margin-bottom:3px}
.dsh-dp-usage-cell span{font-size:14px;font-variant-numeric:tabular-nums}
.dsh-dp-usage-table{width:100%;border-collapse:collapse;font-size:12px}
.dsh-dp-usage-table th,.dsh-dp-usage-table td{padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,140,160,.2));text-align:left}
.dsh-dp-usage-table th{color:var(--dsw-alias-label-secondary,#9aa5b5);font-size:11px;font-weight:600}
.dsh-dp-usage-table td:not(:first-child),.dsh-dp-usage-table th:not(:first-child){text-align:right;font-variant-numeric:tabular-nums}
`

    /** Streaming linear-interpolation resampler: Float32 input -> PCM16LE at 16 kHz. */
    function createPcm16Downsampler(inputRate, outputRate = VOICE_SAMPLE_RATE) {
      const ratio = inputRate / outputRate
      if (!Number.isFinite(ratio) || ratio <= 0) throw new Error('invalid audio sample rate')
      let carry = new Float32Array(0)
      let position = 0
      return function process(input) {
        let data
        if (carry.length) {
          data = new Float32Array(carry.length + input.length)
          data.set(carry)
          data.set(input, carry.length)
        } else {
          data = input
        }
        const samples = []
        let p = position
        while (p < data.length - 1) {
          const index = Math.floor(p)
          const fraction = p - index
          samples.push(data[index] * (1 - fraction) + data[index + 1] * fraction)
          p += ratio
        }
        const keepFrom = Math.min(Math.floor(p), data.length)
        carry = data.slice(keepFrom)
        position = p - keepFrom
        const bytes = new Uint8Array(samples.length * 2)
        const view = new DataView(bytes.buffer)
        for (let i = 0; i < samples.length; i++) {
          const value = Math.max(-1, Math.min(1, samples[i]))
          view.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
        }
        return bytes
      }
    }

    /** One binary media frame: 13-byte header (kind=2 audio) + PCM16LE payload. */
    function makeAudioFrame(sessionSeq, frameSeq, pcm) {
      const frame = new Uint8Array(13 + pcm.length)
      const view = new DataView(frame.buffer)
      frame[0] = 2
      view.setUint32(1, sessionSeq >>> 0)
      view.setUint32(5, frameSeq >>> 0)
      view.setUint32(9, Date.now() >>> 0)
      frame.set(pcm, 13)
      return frame
    }

    function cleanupVoiceCapture(voice) {
      if (!voice || voice.stopped) return
      voice.stopped = true
      try { voice.processor.onaudioprocess = null } catch { /* ignore */ }
      try { voice.processor.disconnect() } catch { /* ignore */ }
      try { voice.source.disconnect() } catch { /* ignore */ }
      try { voice.sink.disconnect() } catch { /* ignore */ }
      try { voice.stream.getTracks().forEach(track => track.stop()) } catch { /* ignore */ }
      try { if (voice.context && voice.context.state !== 'closed') void voice.context.close() } catch { /* ignore */ }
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

    function DesktopPilotHud() {
      const [status, setStatus] = useState(null)
      const [offlineError, setOfflineError] = useState('')
      const [open, setOpen] = useState(false)
      const [liveOpen, setLiveOpen] = useState(false)
      const [typed, setTyped] = useState('')
      const [clientError, setClientError] = useState('')
      const [voiceMode, setVoiceMode] = useState(null)
      const [voicePending, setVoicePending] = useState(false)
      const [voiceText, setVoiceText] = useState('')
      const [realtimeOutput, setRealtimeOutput] = useState('')
      const [overlay, setOverlay] = useState(null)
      const [confirm, setConfirm] = useState(null)
      const [wsConnected, setWsConnected] = useState(false)
      const voiceRef = useRef(null)
      const pttHeldRef = useRef(false)
      const voicePendingRef = useRef(false)
      const aliveRef = useRef(true)
      const runningRef = useRef(false)
      const wsRef = useRef(null)
      const wsReadyRef = useRef(false)
      const audioRef = useRef(null)

      function stopRealtimeAudio() {
        const player = audioRef.current
        if (!player) return
        for (const source of player.sources) {
          try { source.stop?.() } catch { /* already ended */ }
        }
        player.sources.clear()
        player.nextTime = 0
      }

      function closeRealtimeAudio() {
        const player = audioRef.current
        if (!player) return
        stopRealtimeAudio()
        try {
          if (player.context && player.context.state !== 'closed') void player.context.close?.()
        } catch { /* ignore */ }
        audioRef.current = null
      }

      function playRealtimeAudio(data) {
        const base64 = data && data.dataBase64
        if (typeof base64 !== 'string' || !base64) return
        if (typeof atob !== 'function') return
        const Ctor = (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)) || null
        if (!Ctor) return
        let player = audioRef.current
        if (!player) {
          try {
            player = { context: new Ctor(), sources: new Set(), nextTime: 0 }
            audioRef.current = player
          } catch { return }
        }
        const context = player.context
        if (!context || context.state === 'closed') return
        let binary
        try { binary = atob(base64) } catch { return }
        if (binary.length < 2) return
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
        const samples = Math.floor(bytes.length / 2)
        if (!samples) return
        const rate = Number(data.sampleRate) || 24000
        let buffer
        try {
          buffer = context.createBuffer(1, samples, rate)
        } catch { return }
        const channel = buffer.getChannelData(0)
        const view = new DataView(bytes.buffer)
        for (let i = 0; i < samples; i += 1) channel[i] = view.getInt16(i * 2, true) / 32768
        let source
        try {
          source = context.createBufferSource()
          source.buffer = buffer
          source.connect(context.destination)
        } catch { return }
        const startAt = Math.max(context.currentTime + 0.01, player.nextTime || 0)
        player.nextTime = startAt + buffer.duration
        player.sources.add(source)
        source.onended = () => player.sources.delete(source)
        try {
          if (context.state === 'suspended') void context.resume?.()
          source.start(startAt)
        } catch {
          player.sources.delete(source)
        }
      }

      const state = status?.state || null
      const phase = state?.phase || 'idle'
      const running = RUNNING_PHASES.has(phase)
      runningRef.current = running
      const locked = running || voicePending
      const voiceInfo = status?.voice || null
      const voiceAvailable = Boolean(voiceInfo?.available)
      const voiceReady = voiceAvailable && wsConnected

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
          pttHeldRef.current = false
          const voice = voiceRef.current
          voiceRef.current = null
          if (voice) cleanupVoiceCapture(voice)
          closeRealtimeAudio()
        }
        // The loop is created once; runningRef tunes its cadence without restarting capture state.
      }, [refresh])

      // The same-origin event stream drives live state updates; polling above
      // remains the fallback when the socket is unavailable.
      useEffect(() => {
        if (typeof WebSocket === 'undefined' || typeof location === 'undefined') return undefined
        let cancelled = false
        let socket = null
        let retryTimer = null
        const handleMessage = (raw) => {
          if (typeof raw !== 'string') return
          let event
          try { event = JSON.parse(raw) } catch { return }
          if (!event || typeof event.type !== 'string') return
          if (event.type === 'session.created') {
            if (!event.data || !event.data.state || !aliveRef.current) return
            setStatus(event.data)
            setConfirm(event.data.state.confirm || null)
            setOfflineError('')
          } else if (event.type === 'task.updated') {
            if (!event.data || !event.data.state || !aliveRef.current) return
            setStatus(prev => prev ? { ...prev, state: event.data.state } : { ok: true, version: VERSION, state: event.data.state })
            setConfirm(event.data.state.confirm || null)
          } else if (event.type === 'error') {
            if (typeof event.data?.message !== 'string' || !aliveRef.current) return
            setClientError(event.data.message)
          } else if (event.type === 'voice.state') {
            if (!event.data || !aliveRef.current) return
            setStatus(prev => ({
              ...(prev || { ok: true, version: VERSION }),
              voice: { ...(prev?.voice || {}), ...event.data },
            }))
          } else if (event.type === 'transcript.partial') {
            if (typeof event.data?.text !== 'string' || !aliveRef.current) return
            setVoiceText(event.data.text)
          } else if (event.type === 'transcript.final') {
            if (!aliveRef.current) return
            setVoiceText('')
          } else if (event.type === 'voice.error') {
            if (!aliveRef.current) return
            setClientError(typeof event.data?.message === 'string' ? event.data.message : TEXT.micFailed)
            const code = event.data?.code
            if (code === 'VOICE_UNAVAILABLE' || code === 'VOICE_FORMAT' || code === 'DISPOSED' || code === 'REALTIME_FAILED') {
              const voice = voiceRef.current
              voiceRef.current = null
              if (voice) cleanupVoiceCapture(voice)
              stopRealtimeAudio()
              voicePendingRef.current = false
              pttHeldRef.current = false
              setVoicePending(false)
              setVoiceMode(null)
              setVoiceText('')
            }
          } else if (event.type === 'voice.empty') {
            if (!aliveRef.current) return
            setVoiceText('')
            setClientError(TEXT.noSpeech)
          } else if (event.type === 'realtime.state') {
            if (!event.data || !aliveRef.current) return
            setStatus(prev => prev ? { ...prev, realtime: { ...(prev.realtime || {}), ...event.data } } : prev)
          } else if (event.type === 'realtime.output') {
            if (typeof event.data?.text !== 'string' || !aliveRef.current) return
            setRealtimeOutput(event.data.text)
          } else if (event.type === 'realtime.audio') {
            if (!aliveRef.current || !voiceRef.current) return
            playRealtimeAudio(event.data)
          } else if (event.type === 'realtime.stopped') {
            if (!aliveRef.current) return
            stopRealtimeAudio()
            setLiveOpen(false)
            const voice = voiceRef.current
            voiceRef.current = null
            voicePendingRef.current = false
            pttHeldRef.current = false
            if (voice) cleanupVoiceCapture(voice)
            setVoicePending(false)
            setVoiceMode(null)
            setVoiceText('')
          } else if (event.type === 'overlay') {
            if (!event.data || !aliveRef.current) return
            setOverlay(event.data)
          } else if (event.type === 'confirm.request') {
            if (!event.data || !aliveRef.current) return
            setConfirm(event.data)
            setOpen(true)
          } else if (event.type === 'confirm.answered' || event.type === 'confirm.expired') {
            if (!aliveRef.current) return
            setConfirm(null)
          }
        }
        const connect = () => {
          if (cancelled) return
          try {
            const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
            socket = new WebSocket(scheme + '//' + location.host + STREAM_PATH)
          } catch {
            retryTimer = setTimeout(connect, 2000)
            return
          }
          wsRef.current = socket
          socket.onopen = () => {
            if (cancelled) return
            wsReadyRef.current = true
            setWsConnected(true)
            try {
              socket.send(JSON.stringify({
                type: 'session.create',
                data: { platform: 'windows', mode: 'background', caps: ['draw', 'ax'] },
              }))
            } catch { /* the HTTP fallback still works */ }
          }
          socket.onmessage = messageEvent => handleMessage(messageEvent.data)
          socket.onclose = () => {
            wsReadyRef.current = false
            setWsConnected(false)
            if (wsRef.current === socket) wsRef.current = null
            const voice = voiceRef.current
            voiceRef.current = null
            voicePendingRef.current = false
            pttHeldRef.current = false
            if (voice) {
              cleanupVoiceCapture(voice)
              setVoiceMode(null)
              setVoiceText('')
              setClientError(TEXT.micNeedsConnection)
            }
            stopRealtimeAudio()
            setVoicePending(false)
            setConfirm(null)
            if (!cancelled) retryTimer = setTimeout(connect, 2000)
          }
          socket.onerror = () => { /* onclose handles reconnect */ }
        }
        connect()
        return () => {
          cancelled = true
          wsReadyRef.current = false
          if (retryTimer) clearTimeout(retryTimer)
          try { wsRef.current && wsRef.current.close() } catch { /* ignore */ }
          wsRef.current = null
        }
      }, [])

      const submitText = useCallback(async (raw) => {
        const text = String(raw ?? '').trim()
        if (!text) { setClientError(TEXT.emptyCommand); return }
        setClientError('')
        setRealtimeOutput('')
        const socket = wsRef.current
        if (wsReadyRef.current && socket && socket.readyState === 1) {
          try {
            socket.send(JSON.stringify({ type: 'input.text', data: { text } }))
            setTyped('')
            return
          } catch { /* fall through to the HTTP route */ }
        }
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

      const stopVoice = useCallback((finalize) => {
        const voice = voiceRef.current
        if (!voice) return
        voiceRef.current = null
        cleanupVoiceCapture(voice)
        stopRealtimeAudio()
        setVoiceMode(null)
        setVoiceText('')
        const socket = wsRef.current
        if (wsReadyRef.current && socket && socket.readyState === 1) {
          const shouldFinalize = finalize !== undefined ? Boolean(finalize) : voice.mode === 'push-to-talk'
          try {
            socket.send(JSON.stringify({ type: 'voice.stop', data: { finalize: shouldFinalize } }))
          } catch { /* the socket close handler will clean up */ }
        }
      }, [])

      const answerConfirm = useCallback((approved) => {
        const current = confirm
        if (!current) return
        const socket = wsRef.current
        if (!wsReadyRef.current || !socket || socket.readyState !== 1) {
          setClientError(zh ? '实时连接已断开，确认请求没有发送。' : 'The live connection is down; the confirmation was not sent.')
          return
        }
        try {
          socket.send(JSON.stringify({ type: 'confirm.answer', data: { id: current.id, approved: Boolean(approved) } }))
          setConfirm(null)
        } catch { /* the socket close handler will recover */ }
      }, [confirm])

      const startVoice = useCallback(async (mode) => {
        if (!voiceAvailable) { setClientError(TEXT.micUnavailable); return }
        if (!wsReadyRef.current || !wsRef.current) { setClientError(TEXT.micNeedsConnection); return }
        if (voiceRef.current || voicePendingRef.current) return
        voicePendingRef.current = true
        setVoicePending(true)
        setClientError('')
        let stream = null
        let context = null
        let source = null
        let processor = null
        let sink = null
        try {
          if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') {
            throw new Error(TEXT.micUnsupported)
          }
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true },
            video: false,
          })
          if (!aliveRef.current) {
            stream.getTracks().forEach(track => track.stop())
            stream = null
            return
          }
          context = new AudioContext()
          if (context.state === 'suspended') await context.resume?.()
          source = context.createMediaStreamSource(stream)
          processor = context.createScriptProcessor(4096, 1, 1)
          sink = context.createGain()
          sink.gain.value = 0
          source.connect(processor)
          processor.connect(sink)
          sink.connect(context.destination)
          const sessionSeq = (Math.random() * 0xffffffff) >>> 0
          const voice = {
            stream,
            context,
            source,
            processor,
            sink,
            sessionSeq,
            frameSeq: 0,
            mode,
            stopped: false,
            downsample: createPcm16Downsampler(context.sampleRate, VOICE_SAMPLE_RATE),
          }
          if (mode === 'push-to-talk' && !pttHeldRef.current) {
            cleanupVoiceCapture(voice)
            return
          }
          processor.onaudioprocess = (event) => {
            if (voiceRef.current !== voice || voice.stopped) return
            try {
              const pcm = voice.downsample(event.inputBuffer.getChannelData(0))
              if (!pcm || pcm.length === 0) return
              const frame = makeAudioFrame(voice.sessionSeq, voice.frameSeq++, pcm)
              const socket = wsRef.current
              if (wsReadyRef.current && socket && socket.readyState === 1) socket.send(frame)
            } catch { /* drop one audio chunk */ }
          }
          voiceRef.current = voice
          setVoiceMode(mode)
          setVoiceText('')
          setRealtimeOutput('')
          const socket = wsRef.current
          if (!wsReadyRef.current || !socket || socket.readyState !== 1) {
            voiceRef.current = null
            cleanupVoiceCapture(voice)
            setVoiceMode(null)
            setClientError(TEXT.micNeedsConnection)
            return
          }
          socket.send(JSON.stringify({
            type: 'voice.start',
            data: { mode, sampleRate: VOICE_SAMPLE_RATE, channels: 1, language: zh ? 'zh' : 'en', sessionSeq },
          }))
          stream = null
          context = null
          source = null
          processor = null
          sink = null
        } catch (error) {
          if (stream) { try { stream.getTracks().forEach(track => track.stop()) } catch { /* ignore */ } }
          if (context && context.state !== 'closed') { try { void context.close() } catch { /* ignore */ } }
          if (source) { try { source.disconnect() } catch { /* ignore */ } }
          if (processor) { try { processor.disconnect() } catch { /* ignore */ } }
          if (sink) { try { sink.disconnect() } catch { /* ignore */ } }
          setVoiceMode(null)
          setClientError(describeMicError(error))
        } finally {
          voicePendingRef.current = false
          setVoicePending(false)
        }
      }, [voiceAvailable])

      const toggleContinuous = useCallback(() => {
        if (voiceMode === 'continuous') {
          stopVoice(false)
          setLiveOpen(false)
        }
        else if (!voiceMode) void startVoice('continuous')
      }, [voiceMode, startVoice, stopVoice])

      const startPtt = useCallback((event) => {
        if (voiceMode === 'continuous' || voiceRef.current || voicePendingRef.current) return
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        pttHeldRef.current = true
        try { event?.currentTarget?.setPointerCapture?.(event.pointerId) } catch { /* ignore */ }
        void startVoice('push-to-talk')
      }, [startVoice, voiceMode])

      const stopPtt = useCallback(() => {
        pttHeldRef.current = false
        if (voiceRef.current?.mode === 'push-to-talk') stopVoice(true)
      }, [stopVoice])

      const stopRun = useCallback(async () => {
        setClientError('')
        const socket = wsRef.current
        if (wsReadyRef.current && socket && socket.readyState === 1) {
          try {
            socket.send(JSON.stringify({ type: 'stop', data: {} }))
            return
          } catch { /* fall through to the HTTP route */ }
        }
        try {
          await postJson('/stop', {}, 10_000, TEXT.stopTimeout)
          await refresh()
        } catch (error) {
          if (!aliveRef.current) return
          setClientError(error.message || TEXT.busyServer)
        }
      }, [refresh])

      const startLive = useCallback(() => {
        setClientError('')
        setLiveOpen(true)
        if (voiceMode || voicePendingRef.current) return
        if (!voiceReady) {
          setClientError(voiceAvailable ? TEXT.micNeedsConnection : TEXT.micUnavailable)
          return
        }
        void startVoice('continuous')
      }, [voiceAvailable, voiceMode, startVoice, voiceReady])

      const closeLive = useCallback(() => {
        setLiveOpen(false)
        if (voiceRef.current || voiceMode) stopVoice(false)
        if (runningRef.current) void stopRun()
      }, [voiceMode, stopVoice, stopRun])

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
      const realtimeLabel = status?.realtime
        ? `${TEXT.realtime}：${status.realtime.available
          ? `${status.realtime.backend} / ${status.realtime.model}${status.realtime.connected ? (zh ? '（已连接）' : ' (connected)') : ''}`
          : TEXT.realtimeNotConfigured}`
        : ''
      const modeLabel = state?.mode || status?.realtime?.mode || ''
      const voiceHint = !voiceAvailable
        ? TEXT.micUnavailable
        : !wsConnected ? TEXT.micNeedsConnection : voiceInfo?.streaming ? TEXT.micHint : TEXT.micBatchHint
      const liveActive = running || voicePending || voiceMode !== null
      const liveTitle = clientError || (voicePending ? TEXT.micStarting : voiceMode ? (voiceInfo?.speech ? TEXT.voiceSpeaking : TEXT.voiceListening) : stateMessage)
      const liveDetail = voiceText || realtimeOutput || state?.transcript || ''
      const showLiveBar = liveOpen || liveActive
      const waveBars = (active) => Array.from({ length: 9 }, (_, index) => h('i', {
        key: String(index),
        style: { animationDelay: (index * 0.09) + 's' },
        'aria-hidden': true,
      }))
      const liveBar = showLiveBar ? h('div', { className: 'dsh-dp-livebar', role: 'status', 'aria-live': 'polite' },
        h('div', { className: 'dsh-dp-livebar-main' },
          h('span', { className: 'dsh-dp-wave' + (liveActive ? ' is-active' : ''), 'aria-hidden': true }, waveBars(liveActive)),
          h('div', { className: 'dsh-dp-livebar-copy' },
            h('div', { className: 'dsh-dp-livebar-title' }, TEXT.name),
            h('div', { className: 'dsh-dp-livebar-status' }, liveTitle),
            liveDetail ? h('div', { className: 'dsh-dp-livebar-detail' }, liveDetail) : null)),
        h('button', {
          type: 'button', className: 'dsh-dp-livebar-btn', onClick: () => setOpen(prev => !prev),
          title: open ? TEXT.close : TEXT.open, 'aria-expanded': open,
        }, TEXT.panel),
        h('button', {
          type: 'button', className: 'dsh-dp-livebar-btn is-stop', onClick: closeLive,
          title: TEXT.stopTitle, 'aria-label': TEXT.stop,
        }, '■')) : null
      const style = h('style', null, CSS)

      if (!open) {
        return h(React.Fragment, null, style, liveBar,
          showLiveBar ? null : h('div', { className: 'dsh-dp-root is-launcher' },
            h('button', {
              type: 'button', className: 'dsh-dp-launcher', onClick: startLive,
              title: TEXT.open, 'aria-label': `${TEXT.start} ${TEXT.name}`,
            },
            h('span', { className: 'dsh-dp-wave', 'aria-hidden': true }, waveBars(false)),
            h('span', { className: 'dsh-dp-launcher-label' }, TEXT.start))))
      }

      return h(React.Fragment, null, style, liveBar,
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

              voiceText ? h('div', { className: 'dsh-dp-quote' },
                h('b', null, TEXT.voicePartial), voiceText) : null,

              realtimeOutput ? h('div', { className: 'dsh-dp-quote' },
                h('b', null, TEXT.realtimeOutput), realtimeOutput) : null,

              offlineError ? h('div', { className: 'dsh-dp-alert', role: 'alert' }, offlineError) : null,
              clientError ? h('div', { className: 'dsh-dp-alert', role: 'alert' }, clientError) : null,
              confirm ? h('div', { className: 'dsh-dp-confirm', role: 'alertdialog', 'aria-label': TEXT.confirmTitle },
                h('b', null, TEXT.confirmTitle),
                h('div', { className: 'dsh-dp-confirm-question' }, confirm.question || ''),
                confirm.risk ? h('div', { className: 'dsh-dp-confirm-risk' },
                  `${TEXT.confirmRisk}: ${confirm.risk.label || confirm.risk.level || ''}${confirm.risk.reason ? ' — ' + confirm.risk.reason : ''}`) : null,
                h('div', { className: 'dsh-dp-confirm-actions' },
                  h('button', {
                    type: 'button', className: 'is-allow', onClick: () => answerConfirm(true),
                  }, TEXT.confirmAllow),
                  h('button', {
                    type: 'button', className: 'is-deny', onClick: () => answerConfirm(false),
                  }, TEXT.confirmDeny))) : null,
              overlay && (overlay.kind === 'answer' || overlay.kind === 'question') ? h('div', { className: 'dsh-dp-quote' },
                h('b', null, overlay.kind === 'answer' ? (zh ? '答案：' : 'Answer: ') : (zh ? '需要确认：' : 'Confirm: ')),
                overlay.text || '') : null,
              phase === 'error' && state?.message && !clientError && !offlineError
                ? h('div', { className: 'dsh-dp-hint' }, zh ? '已经停止。可以换一条更明确的指令再试，或者直接接管鼠标。' : 'The run has stopped. Try a more specific command, or take over with the mouse.') : null,

              running ? h('button', {
                type: 'button', className: 'dsh-dp-mainbtn is-danger', onClick: () => { void stopRun() }, title: TEXT.stopTitle,
              }, '■  ', TEXT.stop, zh ? ' / F9 急停' : ' / F9') : null,

              h('div', { className: 'dsh-dp-voice-row' },
                h('button', {
                  type: 'button',
                  className: 'dsh-dp-mainbtn ' + (voiceMode === 'continuous' ? 'is-recording' : 'is-primary'),
                  onClick: toggleContinuous,
                  disabled: !voiceReady || voicePending || voiceMode === 'push-to-talk',
                  'aria-pressed': voiceMode === 'continuous',
                }, voiceMode === 'continuous' ? '■  ' + TEXT.micStop : voicePending ? '…  ' + TEXT.micStarting : '🎙  ' + TEXT.micStart),
                h('button', {
                  type: 'button',
                  className: 'dsh-dp-mainbtn ' + (voiceMode === 'push-to-talk' ? 'is-recording' : ''),
                  onPointerDown: startPtt,
                  onPointerUp: stopPtt,
                  onPointerLeave: stopPtt,
                  onPointerCancel: stopPtt,
                  onLostPointerCapture: stopPtt,
                  disabled: !voiceReady || voiceMode === 'continuous',
                  'aria-pressed': voiceMode === 'push-to-talk',
                  title: TEXT.pttStart,
                }, voiceMode === 'push-to-talk' ? '●  ' + TEXT.pttRelease : voicePending ? '…  ' + TEXT.micStarting : '✋  ' + TEXT.pttStart)),
              h('div', { className: 'dsh-dp-hint' }, voiceHint),
              voiceMode ? h('div', { className: 'dsh-dp-hint' }, voiceInfo?.speech ? TEXT.voiceSpeaking : TEXT.voiceListening) : null,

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
              modelLabel ? h('div', { className: 'dsh-dp-hint' }, `${TEXT.model}：${modelLabel}`) : null,
              modeLabel ? h('div', { className: 'dsh-dp-hint' }, (zh ? '模式：' : 'Mode: ') + modeLabel) : null,
              realtimeLabel ? h('div', { className: 'dsh-dp-hint' }, realtimeLabel) : null))))
    }

    function formatUsd(value) {
      const n = Number(value) || 0
      return '$' + n.toFixed(n >= 1 ? 2 : 4)
    }

    function formatDuration(ms) {
      const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
      const minutes = Math.floor(total / 60)
      return `${minutes}:${String(total % 60).padStart(2, '0')}`
    }

    function DesktopPilotSettings(props) {
      const S = SETTINGS_TEXT
      const [data, setData] = useState(null)
      const [draft, setDraft] = useState(null)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [loading, setLoading] = useState(true)
      const [saving, setSaving] = useState(false)
      const [keyInputs, setKeyInputs] = useState({ gemini: '', openai: '' })
      const [busyKey, setBusyKey] = useState('')
      const aliveRef = useRef(true)

      const load = useCallback(async () => {
        try {
          const response = await fetch(API + '/settings', { credentials: 'same-origin', cache: 'no-store' })
          const next = await readJsonResponse(response)
          if (!aliveRef.current) return
          setData(next)
          setDraft(next.settings || {})
          setError('')
        } catch (err) {
          if (!aliveRef.current) return
          setError(err.message || S.loadFailed)
        } finally {
          if (aliveRef.current) setLoading(false)
        }
      }, [])

      useEffect(() => {
        aliveRef.current = true
        void load()
        return () => { aliveRef.current = false }
      }, [load])

      const field = (key, value) => setDraft(prev => (prev ? { ...prev, [key]: value } : prev))

      const save = async () => {
        if (!draft || saving) return
        setSaving(true)
        setError('')
        setNotice('')
        try {
          const next = await postJson('/settings', { settings: draft }, 15_000, S.saveFailed)
          if (aliveRef.current) {
            setData(next)
            setDraft(next.settings || draft)
            setNotice(S.saved)
          }
        } catch (err) {
          if (aliveRef.current) setError(err.message || S.saveFailed)
        } finally {
          if (aliveRef.current) setSaving(false)
        }
      }

      const saveKey = async (provider) => {
        const value = String(keyInputs[provider] || '').trim()
        if (!value) { setError(S.keyPlaceholder); return }
        setBusyKey(provider)
        setError('')
        setNotice('')
        try {
          await postJson('/api-key', { provider, apiKey: value }, 15_000, S.keyFailed)
          setKeyInputs(prev => ({ ...prev, [provider]: '' }))
          await load()
          if (aliveRef.current) setNotice(S.keySaved)
        } catch (err) {
          if (aliveRef.current) setError(err.message || S.keyFailed)
        } finally {
          if (aliveRef.current) setBusyKey('')
        }
      }

      const clearKey = async (provider) => {
        setBusyKey(provider)
        setError('')
        setNotice('')
        try {
          await postJson('/api-key', { provider, clear: true }, 15_000, S.keyFailed)
          await load()
          if (aliveRef.current) setNotice(S.keyCleared)
        } catch (err) {
          if (aliveRef.current) setError(err.message || S.keyFailed)
        } finally {
          if (aliveRef.current) setBusyKey('')
        }
      }

      if (loading || !draft) {
        return h('div', { className: 'dsh-dp-settings' },
          h('div', { className: 'dsh-dp-settings-title' }, S.title),
          h('div', { className: 'dsh-dp-settings-hint' }, error || S.loading))
      }

      const selectField = (key, label, options, labels) => h('label', { className: 'dsh-dp-settings-field' },
        h('span', { className: 'dsh-dp-settings-label' }, label),
        h('select', {
          className: 'dsh-dp-settings-select', value: draft[key] ?? options[0],
          onChange: event => field(key, event.target.value),
        }, options.map(option => h('option', { key: option, value: option }, labels[option] || option))))

      const numberField = (key, label, min, max, hint) => h('label', { className: 'dsh-dp-settings-field' },
        h('span', { className: 'dsh-dp-settings-label' }, label),
        h('input', {
          className: 'dsh-dp-settings-input', type: 'number', min, max, value: draft[key] ?? '',
          onChange: event => field(key, Number(event.target.value)),
        }),
        hint ? h('span', { className: 'dsh-dp-settings-hint' }, hint) : null)

      const checkField = (key, label, hint, disabled = false) => h('label', { className: 'dsh-dp-settings-check' },
        h('input', {
          type: 'checkbox', checked: Boolean(draft[key]), disabled,
          onChange: event => field(key, event.target.checked),
        }),
        h('span', { className: 'dsh-dp-settings-check-text' },
          h('span', { className: 'dsh-dp-settings-label' }, label),
          hint ? h('span', { className: 'dsh-dp-settings-hint' }, hint) : null))

      const credentialRow = (provider, label) => {
        const info = data.credentials?.[provider] || {}
        const busy = busyKey === provider
        return h('div', { key: provider, className: 'dsh-dp-settings-field' },
          h('span', { className: 'dsh-dp-settings-label' }, label),
          h('div', { className: 'dsh-dp-keyrow' },
            h('input', {
              className: 'dsh-dp-settings-input', type: 'password', autoComplete: 'off',
              value: keyInputs[provider] || '', placeholder: S.keyPlaceholder,
              onChange: event => setKeyInputs(prev => ({ ...prev, [provider]: event.target.value })),
            }),
            h('div', { className: 'dsh-dp-settings-actions' },
              h('button', {
                type: 'button', className: 'dsh-dp-settings-btn is-primary', disabled: busy,
                onClick: () => { void saveKey(provider) },
              }, busy ? S.saving : S.saveKey),
              h('button', {
                type: 'button', className: 'dsh-dp-settings-btn is-danger', disabled: busy || !info.configured,
                onClick: () => { void clearKey(provider) },
              }, S.clearKey))),
          h('span', { className: 'dsh-dp-keymeta' },
            info.configured
              ? `${S.keyConfigured} · ${info.masked || ''} · ${S.keySource}: ${SOURCE_LABELS[info.source] || info.source || '—'}`
              : S.keyMissing))
      }

      const usage = data.usage || {}
      const current = usage.current || {}
      const hourly = data.hourly || {}
      const providers = usage.providers || {}
      const tasks = usage.tasks || {}
      const realtime = data.realtime || {}
      const providerNames = zh
        ? { dsh: 'DSH 套餐', gemini: 'Gemini Live', openai: 'OpenAI Realtime' }
        : { dsh: 'DSH plan', gemini: 'Gemini Live', openai: 'OpenAI Realtime' }

      const toolbar = h('div', { className: 'dsh-dp-settings-actions' },
        h('button', {
          type: 'button', className: 'dsh-dp-settings-btn is-primary', disabled: saving,
          onClick: () => { void save() },
        }, saving ? S.saving : S.save),
        h('button', {
          type: 'button', className: 'dsh-dp-settings-btn', onClick: () => { void load() },
        }, S.refresh),
        typeof props?.close === 'function'
          ? h('button', { type: 'button', className: 'dsh-dp-settings-btn', onClick: () => props.close() }, S.close)
          : null)

      return h('div', { className: 'dsh-dp-settings' },
        h('div', { className: 'dsh-dp-settings-head' },
          h('div', null,
            h('h2', { className: 'dsh-dp-settings-title' }, S.title),
            h('div', { className: 'dsh-dp-settings-sub' }, S.subtitle)),
          toolbar),
        error ? h('div', { className: 'dsh-dp-settings-alert', role: 'alert' }, error) : null,
        notice ? h('div', { className: 'dsh-dp-settings-notice' }, notice) : null,
        h('section', { className: 'dsh-dp-settings-card' },
          h('h3', null, S.modeTitle),
          h('div', { className: 'dsh-dp-settings-hint' }, S.modeHint),
          h('div', { className: 'dsh-dp-settings-grid' },
            selectField('brainMode', S.brainMode, data.schema?.brainModes || Object.keys(BRAIN_LABELS), BRAIN_LABELS),
            selectField('mode', S.runMode, data.schema?.modes || Object.keys(MODE_LABELS), MODE_LABELS),
            selectField('realtimeBackend', S.realtimeBackend, data.schema?.realtimeBackends || Object.keys(BACKEND_LABELS), BACKEND_LABELS),
            numberField('targetFps', S.targetFps, 0, 5),
            numberField('sessionLimitMinutes', S.sessionLimit, 5, 30),
            numberField('idleDisconnectSeconds', S.idleDisconnect, 30, 300),
            numberField('monitor', S.monitor, 0, 7),
            selectField('emergencyKey', S.emergencyKey, data.schema?.emergencyKeys || ['F9', 'Esc x2'],
              { F9: 'F9', 'Esc x2': 'Esc ×2' })),
          h('div', { className: 'dsh-dp-settings-hint' },
            draft.brainMode === 'planner'
              ? S.brainPlannerNote
              : (realtime.available ? S.brainReady : S.brainFallback)),
          checkField('physicalInputInterrupt', S.physicalInterrupt, S.physicalInterruptHint)),
        h('section', { className: 'dsh-dp-settings-card' },
          h('h3', null, S.modelsTitle),
          h('div', { className: 'dsh-dp-settings-hint' }, S.modelsHint),
          h('div', { className: 'dsh-dp-settings-grid' },
            h('label', { className: 'dsh-dp-settings-field' },
              h('span', { className: 'dsh-dp-settings-label' }, S.geminiModel),
              h('input', {
                className: 'dsh-dp-settings-input', value: draft.geminiModel || '',
                onChange: event => field('geminiModel', event.target.value),
              })),
            h('label', { className: 'dsh-dp-settings-field' },
              h('span', { className: 'dsh-dp-settings-label' }, S.openaiModel),
              h('input', {
                className: 'dsh-dp-settings-input', value: draft.openaiModel || '',
                onChange: event => field('openaiModel', event.target.value),
              })),
            h('label', { className: 'dsh-dp-settings-field' },
              h('span', { className: 'dsh-dp-settings-label' }, S.plannerProvider),
              h('input', {
                className: 'dsh-dp-settings-input', value: draft.plannerProvider || '',
                onChange: event => field('plannerProvider', event.target.value),
              })),
            h('label', { className: 'dsh-dp-settings-field' },
              h('span', { className: 'dsh-dp-settings-label' }, S.plannerModel),
              h('input', {
                className: 'dsh-dp-settings-input', value: draft.plannerModel || '',
                onChange: event => field('plannerModel', event.target.value),
              })),
            h('label', { className: 'dsh-dp-settings-field' },
              h('span', { className: 'dsh-dp-settings-label' }, S.decider),
              h('input', {
                className: 'dsh-dp-settings-input', value: draft.deciderKind || '',
                onChange: event => field('deciderKind', event.target.value),
              })),
            h('label', { className: 'dsh-dp-settings-field' },
              h('span', { className: 'dsh-dp-settings-label' }, S.stt),
              h('input', {
                className: 'dsh-dp-settings-input', value: draft.sttKind || '',
                onChange: event => field('sttKind', event.target.value),
              }))),
          checkField('plannerFollowDefault', S.plannerFollow),
          checkField('ttsEnabled', S.tts, S.ttsHint),
          h('div', { className: 'dsh-dp-settings-grid' },
            credentialRow('gemini', S.geminiKey),
            credentialRow('openai', S.openaiKey))),
        h('section', { className: 'dsh-dp-settings-card' },
          h('h3', null, S.securityTitle),
          h('div', { className: 'dsh-dp-settings-hint' }, S.securityHint),
          checkField('streamingConsent', S.streamingConsent, S.streamingConsentHint),
          checkField('redactPasswords', S.redactPasswords, S.redactPasswordsHint, true),
          checkField('confirmHighRisk', S.confirmHighRisk, S.confirmHighRiskHint, true),
          checkField('confirmSideEffects', S.confirmSideEffects, S.confirmSideEffectsHint),
          h('label', { className: 'dsh-dp-settings-field' },
            h('span', { className: 'dsh-dp-settings-label' }, S.sensitiveApps),
            h('textarea', {
              className: 'dsh-dp-settings-textarea', value: (draft.sensitiveApps || []).join('\n'),
              onChange: event => field('sensitiveApps', event.target.value.split(/[\n,]/).map(item => item.trim()).filter(Boolean)),
            }),
            h('span', { className: 'dsh-dp-settings-hint' }, S.sensitiveAppsHint))),
        h('section', { className: 'dsh-dp-settings-card' },
          h('h3', null, S.usageTitle),
          h('div', { className: 'dsh-dp-settings-hint' }, S.usageHint),
          h('div', { className: 'dsh-dp-usage-grid' },
            h('div', { className: 'dsh-dp-usage-cell' }, h('b', null, S.currentSession), h('span', null, `${S.duration}: ${formatDuration(current.durationMs)}`)),
            h('div', { className: 'dsh-dp-usage-cell' }, h('b', null, S.requests), h('span', null, String(current.requests || 0))),
            h('div', { className: 'dsh-dp-usage-cell' }, h('b', null, S.frames), h('span', null, String(current.frames || 0))),
            h('div', { className: 'dsh-dp-usage-cell' }, h('b', null, S.estimatedCost), h('span', null, formatUsd(current.costUsd))),
            h('div', { className: 'dsh-dp-usage-cell' }, h('b', null, S.hourly), h('span', null, `${formatUsd(hourly.usdPerHour)} ${S.perHour}`))),
          h('div', { className: 'dsh-dp-settings-hint' }, `${S.monthly} (${usage.month || '—'})`),
          h('table', { className: 'dsh-dp-usage-table' },
            h('thead', null, h('tr', null,
              h('th', null, S.provider), h('th', null, S.requests), h('th', null, S.frames), h('th', null, S.estimatedCost))),
            h('tbody', null, ['dsh', 'gemini', 'openai'].map(key => {
              const row = providers[key] || {}
              return h('tr', { key },
                h('td', null, providerNames[key]),
                h('td', null, String(row.requests || 0)),
                h('td', null, String(row.frames || 0)),
                h('td', null, formatUsd(row.costUsd)))
            }))),
          h('div', { className: 'dsh-dp-settings-hint' }, S.taskBreakdown),
          h('table', { className: 'dsh-dp-usage-table' },
            h('thead', null, h('tr', null,
              h('th', null, ''), h('th', null, zh ? '次数' : 'Count'), h('th', null, S.estimatedCost))),
            h('tbody', null, ['simple', 'medium', 'complex'].map(key => {
              const row = tasks[key] || {}
              return h('tr', { key },
                h('td', null, { simple: S.simple, medium: S.medium, complex: S.complex }[key]),
                h('td', null, String(row.count || 0)),
                h('td', null, formatUsd(row.costUsd)))
            }))),
          h('div', { className: 'dsh-dp-settings-hint' },
            `${S.realtimeStatus}: ${realtime.available
              ? `${realtime.backend || '—'} / ${realtime.model || '—'} · ${realtime.connected ? S.connected : S.disconnected}`
              : S.notConfigured}`),
          h('div', { className: 'dsh-dp-settings-hint' }, S.estimateNote)))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'dsh-desktop-pilot-hud',
          order: 96,
        }, DesktopPilotHud))
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-desktop-pilot-settings',
          order: 120,
          label: () => TEXT.name,
        }, DesktopPilotSettings))
      },
    }
  },
})
