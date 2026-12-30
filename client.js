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
    // Local suggestions never authorize sending a previous transcript.
    function suggestIntent(input, awaitingReply = false) {
      const text = String(input ?? '').trim().slice(0, 2001).toLowerCase()
      if (!text || text.length > 2000) return 'new'
      if (/^(?:请)?(?:取消|停下|停止|终止|算了|不做了)(?:(?:当前|这个|本次)?任务)?[！。!！.]?$|^(?:cancel|stop)(?: (?:this |the )?task)?[!.]?$/.test(text)) return 'cancel'
      if (/^(?:新任务|另外一件事|重新开始|换个任务|new task\b|start over\b)/.test(text)) return 'new'
      if (/^(?:再帮我|还要|顺便|补充|再加|同时|接着|继续|另外还|also\b|additionally\b|continue\b)/.test(text)) return 'supplement'
      if (/(?:刚才|上(?:一)?(?:个|轮|次|面)|这个编号|它的|该文件|为什么|what about\b|previous\b|that (?:one|file|number)\b)/.test(text)) return 'follow'
      return awaitingReply && text.length <= 80 && !/^(?:打开|启动|查找|新建|open |launch |create |find )/.test(text) ? 'reply' : 'new'
    }

    const { useCallback, useEffect, useRef, useState } = React

    const API = '/api/dsh-desktop-pilot'
    const STREAM_PATH = API + '/stream'
    const VERSION = '4.4.9'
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
      stopTitle: '停止当前任务和语音会话',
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
      textMode: '文字模式',
      typeCommand: '输入指令，例如：帮我打开设置',
      dragHint: '按住拖动可调整位置',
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
      footer: '急停',
      model: '看屏模型',
      noSpeech: '没有识别到内容，请再说一次，或者直接打字。',
      micDenied: '没有麦克风权限。请在系统或应用设置里允许 DSH 使用麦克风，或者直接打字。',
      micMissing: '没有找到可用的麦克风。请检查设备，或者直接打字。',
      micBusy: '麦克风被占用了，暂时录不了。请关掉占用麦克风的程序，或者直接打字。',
      micUnsupported: '当前环境不支持浏览器录音。请直接打字下指令。',
      micEmpty: '没有录到声音，请靠近麦克风再说一次，或者直接打字。',
      micFailed: '语音识别没有成功。可以重试，或者直接打字下指令。',
      commandTimeout: '提交指令超时了。请重新打开面板查看状态，确认没有在运行后再试。',
      stopTimeout: '控制请求超时，请检查任务状态，必要时使用已设置的急停键。',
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
      stopTitle: 'Stop the current task and voice session',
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
      textMode: 'Text mode',
      typeCommand: 'Type a command, e.g. Open Settings',
      dragHint: 'Drag to reposition',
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
      footer: 'Emergency stop',
      model: 'Vision model',
      noSpeech: 'No speech was recognized. Try again, or type the command.',
      micDenied: 'Microphone permission was denied. Allow DSH to use the microphone in system/app settings, or type the command.',
      micMissing: 'No usable microphone was found. Check the device, or type the command.',
      micBusy: 'The microphone is busy. Close the program using it, or type the command.',
      micUnsupported: 'Recording is not available in this environment. Type the command instead.',
      micEmpty: 'No audio was captured. Move closer to the microphone, or type the command.',
      micFailed: 'Speech recognition did not complete. Try again, or type the command.',
      commandTimeout: 'Submitting the command timed out. Reopen the panel to check its state before trying again.',
      stopTimeout: 'Control request timed out. Check task status and use the emergency key if needed.',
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
      monitor: '显示器编号（0 为主屏）',
      emergencyKey: '急停快捷键',
      physicalInterrupt: '物理键鼠输入时让出控制',
      physicalInterruptHint: '检测到键鼠操作后暂停，点击「继续」才会恢复。实时会话仍会共享屏幕。',
      modelsTitle: '模型与密钥',
      modelsHint: 'Planner 可使用 DSH 或自定义视觉接口。每次任务开始时固定模型，切换后下次任务生效。实时语音单独配置。',
      plannerProvider: 'DSH 服务商 ID',
      plannerModel: '规划模型 ID',
      plannerEmpty: '请选择 DSH 服务商并填写模型 ID。',
      plannerUnavailable: '无法读取模型列表，请手动填写 ID。',
      plannerVision: '支持图片',
      plannerUnknown: '图片能力未知',
      plannerText: '不支持图片',
      plannerReset: '更换规划模型后，下次任务会重新请求看屏授权。',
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
      streamingConsentHint: '本次运行有效。切换模型、执行模式或屏幕后重新授权。自定义接口每次任务单独询问。',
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
      monitor: 'Monitor index (0 is primary)',
      emergencyKey: 'Emergency stop key',
      physicalInterrupt: 'Yield on physical input',
      physicalInterruptHint: 'Mouse or keyboard input pauses actions until you click Resume. Realtime screen sharing stays on.',
      modelsTitle: 'Models and keys',
      modelsHint: 'Choose a DSH model or a custom vision endpoint. Each task keeps the model it started with. Realtime voice is configured separately.',
      plannerProvider: 'DSH provider ID',
      plannerModel: 'Planner model ID',
      plannerEmpty: 'Select a DSH provider and enter a model ID.',
      plannerUnavailable: 'Could not load models. Enter an ID manually.',
      plannerVision: 'Image input supported',
      plannerUnknown: 'Image support unknown',
      plannerText: 'No image input',
      plannerReset: 'Changing the planner model requires screen consent again on the next task.',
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
      streamingConsentHint: 'This session only. Model, mode or display changes require consent again. Custom endpoints ask per task.',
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

    const PRIMARY_CSS = `
/* Host accent colors can be almost white. Pair the fill and label in every state. */
:is(.dsh-dp-settings-btn.is-primary,.dsh-dp-mainbtn.is-primary,.dsh-dp-confirm-actions button.is-allow){background:#215bc2;color:#fff;border-color:transparent}
:is(.dsh-dp-settings-btn.is-primary,.dsh-dp-mainbtn.is-primary,.dsh-dp-confirm-actions button.is-allow):hover:not(:disabled){background:#194ca8}
:is(.dsh-dp-settings-btn.is-primary,.dsh-dp-mainbtn.is-primary,.dsh-dp-confirm-actions button.is-allow):active:not(:disabled){background:#143d89}
:is(.dsh-dp-settings-btn.is-primary,.dsh-dp-mainbtn.is-primary,.dsh-dp-confirm-actions button.is-allow):disabled{background:#53647b;opacity:1;cursor:not-allowed}
:is(.dsh-dp-settings-btn.is-primary,.dsh-dp-mainbtn.is-primary,.dsh-dp-confirm-actions button.is-allow):focus-visible{outline:2px solid currentColor;outline-offset:-4px}
`
    const CSS = PRIMARY_CSS + `
.dsh-dp-root{position:fixed;right:16px;bottom:16px;width:max-content;z-index:2147483000;display:flex;flex-direction:column;align-items:flex-end;gap:8px;pointer-events:none;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:13px;line-height:1.45;color:var(--dsw-alias-label-primary,#eef1f5);-webkit-font-smoothing:antialiased}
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
.dsh-dp-history-toggle{width:auto;padding:0 5px;font-size:11.5px;font-weight:600}
.dsh-dp-history .dsh-dp-mainbtn{flex:1 1 0;width:auto;min-width:0;padding:6px 3px;font-size:11.5px}
.dsh-dp-history-scroll{max-height:min(268px,38vh);overflow:auto;overscroll-behavior:contain}
.dsh-dp-history details{padding:7px 0;border-top:1px solid var(--dsw-alias-border-l1,rgba(127,140,160,.24));overflow-wrap:anywhere}
.dsh-dp-history summary{cursor:pointer;font-size:12.5px}
.dsh-dp-history details[open]>*+*{margin-top:5px}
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
.dsh-dp-confirm.is-guide{background:rgba(62,136,239,.09);border-color:rgba(62,136,239,.48)}
.dsh-dp-confirm.is-guide b,.dsh-dp-confirm.is-guide .dsh-dp-confirm-actions button.is-deny{color:var(--dsw-alias-label-primary,#eef1f5);border-color:var(--dsw-alias-border-l2,rgba(127,140,160,.4))}
.dsh-dp-confirm-question{font-size:12.5px;font-weight:550;overflow-wrap:anywhere}
.dsh-dp-confirm-risk{font-size:11px;color:var(--dsw-alias-label-secondary,#9aa5b5)}
.dsh-dp-confirm-actions{display:flex;gap:7px}
.dsh-dp-confirm-actions button{flex:1 1 auto;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:8px;padding:7px 9px;font:inherit;font-size:12px;font-weight:650;cursor:pointer;color:var(--dsw-alias-label-primary,#eef1f5);background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.14))}
.dsh-dp-confirm-actions button.is-deny{color:var(--dsw-alias-state-error-primary,#e05555);border-color:rgba(224,85,85,.42)}
.dsh-dp-mainbtn{appearance:none;width:100%;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:10px;padding:8px 10px;font-size:12.5px;font-weight:600;cursor:pointer;color:var(--dsw-alias-label-primary,#eef1f5);background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.14));display:inline-flex;align-items:center;justify-content:center;gap:7px}
.dsh-dp-mainbtn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1,rgba(127,140,160,.22))}
.dsh-dp-mainbtn:disabled{opacity:.55;cursor:not-allowed}
.dsh-dp-mainbtn.is-recording{background:rgba(224,85,85,.15);border-color:rgba(224,85,85,.5);color:var(--dsw-alias-state-error-primary,#ef7777)}
.dsh-dp-mainbtn.is-danger{border-color:rgba(224,85,85,.5);color:var(--dsw-alias-state-error-primary,#e05555);background:rgba(224,85,85,.08)}
.dsh-dp-review{display:flex;align-items:center;gap:7px;font-size:12px;cursor:pointer}
.dsh-dp-speech-language{border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:7px;padding:4px 6px;color:inherit;background:var(--dsw-alias-bg-layer-2,#293140);font:inherit}
.dsh-dp-speech-language:disabled{opacity:.65}
.dsh-dp-review input{accent-color:#2865d8;margin:0}
.dsh-dp-review small{margin-left:auto;color:var(--dsw-alias-label-secondary,#9aa5b5)}
.dsh-dp-speech-draft{border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:10px;padding:9px 10px;display:grid;gap:7px;background:rgba(62,136,239,.07);font-size:12px;overflow-wrap:anywhere}
.dsh-dp-speech-draft b{display:block;margin-bottom:4px}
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
.dsh-dp-root.is-launcher{bottom:min(60px,10vh)}
.dsh-dp-root.is-launcher .dsh-dp-launcher{touch-action:none;user-select:none;cursor:grab;-webkit-app-region:no-drag}
.dsh-dp-root.is-launcher .dsh-dp-launcher:active{cursor:grabbing}
.dsh-dp-text-icon{width:18px;height:18px;color:var(--dsw-alias-brand-primary,#5fb6ff)}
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
@media(max-width:540px){.dsh-dp-livebar{flex-wrap:wrap;gap:6px;padding:10px;box-sizing:border-box}.dsh-dp-livebar-main{flex-basis:100%}}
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

`
    const SETTINGS_CSS = PRIMARY_CSS + `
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
.dsh-dp-picker{display:grid;gap:6px;min-width:0;grid-template-columns:minmax(0,1fr)}
.dsh-dp-model-trigger,.dsh-dp-choice{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-width:0;cursor:pointer;text-align:left;font:inherit;font-size:12.5px;color:inherit;appearance:none}
.dsh-dp-model-trigger{border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:8px;padding:9px 11px;background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.1))}
.dsh-dp-model-trigger:hover,.dsh-dp-model-trigger[aria-expanded=true]{border-color:var(--dsw-alias-brand-primary,#417bc2)}
.dsh-dp-model-trigger svg,.dsh-dp-model-search svg{flex:none}
.dsh-dp-choice-name,.dsh-dp-model-source,.dsh-dp-model-group span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-dp-choice-name{flex:1;min-width:0;font-weight:550}
.dsh-dp-model-source,.dsh-dp-model-search{color:var(--dsw-alias-label-secondary,#aab3c3)}
.dsh-dp-model-source{max-width:48%;font-size:11.5px}
.dsh-dp-model-pop{display:grid;grid-template-columns:minmax(0,1fr);gap:3px;padding:5px;border-radius:12px;background:var(--dsw-alias-bg-layer-1,#25282f);box-shadow:0 4px 18px rgba(0,0,0,.14);border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.35))}
.dsh-dp-model-search{display:flex;align-items:center;gap:8px;padding:3px 4px 5px 8px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,140,160,.2))}
.dsh-dp-model-search input{min-width:0;flex:1;background:transparent;border:none;outline:none;padding:5px 0;font:inherit;font-size:12.5px;color:var(--dsw-alias-label-primary,#eef1f5)}
.dsh-dp-model-search input::placeholder{color:inherit;opacity:.65}
.dsh-dp-model-search .dsh-dp-settings-btn{padding:4px 9px;font-size:11.5px}
.dsh-dp-model-scroll{overflow:auto;overscroll-behavior:contain;max-height:min(32vh,275px);scroll-padding-top:29px;scrollbar-width:thin}
.dsh-dp-model-group{display:flex;justify-content:space-between;align-items:center;position:sticky;top:0;z-index:1;border-radius:6px;background:var(--dsw-alias-bg-layer-2,#343842);color:var(--dsw-alias-label-secondary,#c4cedc);font-size:11.5px;font-weight:600;padding:4px 9px;gap:8px}
.dsh-dp-choice{background:transparent;border:0;border-radius:6px;min-height:34px;padding:6px 9px;gap:7px}
.dsh-dp-choice:hover,.dsh-dp-choice.is-active{background:rgba(94,152,230,.15)}
.dsh-dp-model-trigger:focus-visible,.dsh-dp-choice:focus-visible{outline:2px solid #518bf3;outline-offset:-2px}
.dsh-dp-modality{border:1px solid var(--dsw-alias-border-l1,rgba(127,140,160,.25));font-size:10.5px;border-radius:5px;padding:0 5px;color:var(--dsw-alias-label-secondary,#b2bdce);white-space:nowrap}
.dsh-dp-modality.is-vision{background:rgba(34,175,145,.1);border-color:rgba(29,160,124,.4);color:var(--dsw-alias-state-success-primary,#52d7ae)}
.dsh-dp-tick{color:var(--dsw-alias-label-primary,#eef1f5);font-weight:700;flex:0 0 12px}
.dsh-dp-model-foot{border-top:1px solid var(--dsw-alias-border-l1,rgba(127,140,160,.2));padding:6px 9px 3px}
.dsh-dp-manual summary{cursor:pointer}
.dsh-dp-manual[open] summary{margin-bottom:7px}
.dsh-dp-settings-textarea{min-height:70px;resize:vertical}
.dsh-dp-settings-input:focus,.dsh-dp-settings-select:focus,.dsh-dp-settings-textarea:focus{border-color:var(--dsw-alias-brand-primary,#247bbf);box-shadow:0 0 0 2px rgba(36,123,191,.2)}
.dsh-dp-settings-check{display:flex;gap:8px;align-items:flex-start;font-size:12.5px}
.dsh-dp-settings-check input{margin-top:2px;flex:0 0 auto}
.dsh-dp-settings-check-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.dsh-dp-settings-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dsh-dp-settings-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2,rgba(127,140,160,.4));border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(127,140,160,.14));color:var(--dsw-alias-label-primary,#eef1f5);font:inherit;font-size:12px;font-weight:600;padding:7px 11px;cursor:pointer}
.dsh-dp-settings-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1,rgba(127,140,160,.24))}
.dsh-dp-settings-btn:disabled{opacity:.55;cursor:not-allowed}
.dsh-dp-settings-btn.is-danger{border-color:rgba(224,85,85,.45);color:var(--dsw-alias-state-error-primary,#e05555)}
.dsh-dp-settings-alert{border-radius:9px;padding:8px 10px;font-size:12px;background:rgba(224,85,85,.12);border:1px solid rgba(224,85,85,.32);color:var(--dsw-alias-state-error-primary,#e05555)}
.dsh-dp-settings-notice{border-radius:9px;padding:8px 10px;font-size:12px;background:rgba(49,182,123,.12);border:1px solid rgba(49,182,123,.32);color:var(--dsw-alias-state-success-primary,#31b67b)}
.dsh-dp-keyrow{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dsh-dp-keyrow input{flex:1 1 148px;min-width:0}
.dsh-dp-keyrow .dsh-dp-settings-actions{flex:0 1 auto}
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
      // Remove DC and low-frequency rumble before both STT and live streaming.
      // State belongs to this capture and is discarded on mute.
      let mean = 0
      const smoothing = 1 - Math.exp(-2 * Math.PI * 70 / outputRate)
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
          mean += smoothing * (samples[i] - mean)
          const value = Math.max(-1, Math.min(1, samples[i] - mean))
          view.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
        }
        return bytes
      }
    }

    function rankProbes(rows, scope, id, result) {
      const next = rows.filter(row => row.scope === scope && row.id !== id)
      if (id && result?.matched && Number.isFinite(result.elapsedMs) && result.elapsedMs >= 0)
        next.push({ scope, id, ms: result.elapsedMs })
      return next.sort((a, b) => a.ms - b.ms).slice(0, 12)
    }

    function progressCue(phase, step, zh) {
      if (phase === 'done') return zh ? '任务已结束，请查看结果。' : 'Task finished. Check the result.'
      if (phase === 'error') return zh ? '任务出错，请查看提示。' : 'Task failed. Check the message.'
      if (phase === 'thinking' && Number.isInteger(step) && step > 0 && step % 3 === 0)
        return zh ? '已执行 ' + step + ' 步，正在检查。' : step + ' steps taken. Checking progress.'
      return ''
    }

    // Reject only a near-copy of recent playback. Keep mixed speech for barge-in.
    function playbackEcho(input, rate, player) {
      if (!player?.reference?.length || input.length < 128) return false
      const now = player.context.currentTime
      const duration = input.length / rate
      const start = now - duration - 0.22
      while (player.reference.length && player.reference[0].end < start) player.reference.shift()
      const hz = 12000
      const ref = new Float32Array(Math.ceil((duration + 0.22) * hz) + 1)
      for (const part of player.reference) {
        if (part.start > now) break
        const offset = Math.round((part.start - start) * hz)
        for (let j = Math.max(0, offset); j < Math.min(ref.length, offset + part.samples.length * hz / part.rate); j++)
          ref[j] = part.samples[Math.floor((j - offset) * part.rate / hz)]
      }
      const signal = new Float32Array(96)
      let energy = 0
      for (let j = 0; j < signal.length; j++) {
        const x = input[Math.floor(j * input.length / signal.length)]
        signal[j] = x
        energy += x * x
      }
      if (energy < 0.0001) return false
      for (let k = 0; k <= 2640; k++) {
        let xy = 0, yy = 0
        for (let j = 0; j < signal.length; j++) {
          const y = ref[k + Math.floor(j * duration * hz / signal.length)]
          xy += signal[j] * y
          yy += y * y
        }
        if (yy > 0.0001 && xy * xy > 0.94 * energy * yy) return true
      }
      return false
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
      clearTimeout(voice.ackTimer)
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

    const languageKey = 'dsh-desktop-pilot.speechLanguage.v1'
    const reviewKey = 'dsh-desktop-pilot.reviewSpeech.v1'
    const positionKey = 'dsh-desktop-pilot.launcher.v1'
    const fraction = value => Math.min(1, Math.max(0, value))

    function savedPosition() {
      try {
        const p = JSON.parse(window.localStorage.getItem(positionKey))
        if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) return { x: fraction(p.x), y: fraction(p.y) }
      } catch { /* Storage is optional in embedded windows. */ }
      return null
    }

    function useFloatingLauncher(launch) {
      const [position, setPosition] = useState(savedPosition)
      const drag = useRef(null)
      const suppressClick = useRef(false)
      // Percentage of the available travel, so the larger panel and the
      // collapsed launcher both stay in view when the DSH window resizes.
      const axis = n => 'calc(' + (100 * n) + '% + ' + (16 - 32 * n) + 'px)'
      const style = position ? {
        left: axis(position.x), top: axis(position.y), right: 'auto', bottom: 'auto',
        transform: 'translate(' + (-position.x * 100) + '%, ' + (-position.y * 100) + '%)',
      } : undefined
      function move(event) {
        const held = drag.current
        if (!held || held.id !== event.pointerId) return
        const dx = event.clientX - held.x
        const dy = event.clientY - held.y
        if (!held.next && Math.hypot(dx, dy) < 5) return
        suppressClick.current = true
        const rect = held.rect
        held.next = {
          x: fraction((rect.left + dx - 16) / Math.max(1, window.innerWidth - rect.width - 32)),
          y: fraction((rect.top + dy - 16) / Math.max(1, window.innerHeight - rect.height - 32)),
        }
        setPosition(held.next)
      }
      function cancel(event) {
        if (drag.current?.id !== event.pointerId) return
        setPosition(drag.current.previous)
        drag.current = null
      }
      return { style, handlers: {
        onPointerDown(event) {
          if (event.button !== 0 || event.isPrimary === false || drag.current) return
          suppressClick.current = false
          const button = event.currentTarget
          button.setPointerCapture(event.pointerId)
          drag.current = { id: event.pointerId, rect: button.getBoundingClientRect(),
            x: event.clientX, y: event.clientY, previous: position }
        },
        onPointerMove: move,
        onPointerCancel: cancel,
        onLostPointerCapture: cancel,
        onPointerUp(event) {
          if (drag.current?.id !== event.pointerId) return
          move(event)
          const next = drag.current.next
          drag.current = null
          if (next) {
            try { window.localStorage.setItem(positionKey, JSON.stringify(next)) } catch { /* session only */ }
          }
        },
        onClick(event) {
          if (suppressClick.current && event.detail !== 0) {
            suppressClick.current = false
            event.preventDefault()
            return
          }
          launch(event)
        },
      } }
    }

    // Separate from follow-up memory. Fetch only when the user opens history.
    function useTaskHistory({ available, runId, canDraft, onDraft }) {
      const [view, setView] = useState(null)
      const seq = useRef(0)
      const latest = useRef(null)
      latest.current = { available, runId, canDraft, onDraft }
      const close = () => { ++seq.current; setView(null) }
      useEffect(() => {
        setView(null)
        return () => { ++seq.current }
      }, [available, runId])

      if (!available) return {}
      const active = view?.runId === runId && view
      const data = active?.data
      const ask = active?.ask
      const busy = Boolean(active?.busy)
      const title = zh ? '任务历史' : 'Task history'
      const request = async body => {
        if (busy || (body.history === 'draft' && !canDraft)) return
        const id = ++seq.current
        const current = () => seq.current === id && latest.current.available && latest.current.runId === runId
        setView({ runId, busy: true, data })
        try {
          const result = await postJson('/command', body, 10_000, TEXT.commandTimeout)
          if (!current()) return
          if (!result?.ok || !Array.isArray(result.items) || typeof result.persistent !== 'boolean') {
            throw new Error(zh ? '请更新插件后台后重试。' : 'Update the host and try again.')
          }
          if (body.history === 'draft') {
            const goal = result.items.find(item => item.id === body.id)?.goal
            if (!latest.current.canDraft || !goal || result.draft !== goal) {
              throw new Error(zh ? '草稿不可用，请刷新历史。' : 'Draft unavailable. Refresh history.')
            }
            close()
            latest.current.onDraft(goal)
            return
          }
          setView({ runId, data: result })
        } catch (error) {
          if (current()) setView({ runId, error: error.message || TEXT.busyServer })
        }
      }

      const load = () => request({ history: 'list' })
      const toggle = h('button', {
        type: 'button', className: 'dsh-dp-iconbtn dsh-dp-history-toggle', 'aria-expanded': Boolean(active),
        'aria-label': active ? (zh ? '返回任务' : 'Back to task') : title,
        onClick: active ? close : load,
      }, active ? (zh ? '返回' : 'Back') : (zh ? '历史' : 'History'))
      if (!active) return { toggle }

      const button = (label, onClick, disabled = false, danger = false) => h('button', {
        type: 'button', className: 'dsh-dp-mainbtn' + (danger ? ' is-danger' : ''), disabled: busy || disabled, onClick,
      }, label)
      const confirmAction = (body, question) => () => setView({ runId, data, ask: { body, question } })
      const row = (...children) => h('div', { className: 'dsh-dp-row' }, ...children)
      const hint = message => h('div', { className: 'dsh-dp-sub' }, message)
      const outcome = zh
        ? { finish: '模型报告完成', ask_user: '待澄清', stopped: '已停止', limit: '达到上限', error: '失败', done: '已结束' }
        : { finish: 'Reported done', ask_user: 'Question', stopped: 'Stopped', limit: 'Limit', error: 'Failed', done: 'Ended' }
      const action = zh
        ? { open_app: '打开应用', switch_app: '切换应用', click: '点击', double_click: '双击', right_click: '右键',
          move: '移动', drag: '拖动', scroll: '滚动', type: '输入', key: '按键', wait: '等待', other: '其他' }
        : { open_app: 'Open app', switch_app: 'Switch app', click: 'Click', double_click: 'Double click', right_click: 'Right click',
          move: 'Move', drag: 'Drag', scroll: 'Scroll', type: 'Type', key: 'Key', wait: 'Wait', other: 'Other' }
      const entry = item => h('details', { key: item.id },
        h('summary', null,
          item.pinned ? '★ ' : '', item.goal || (zh ? '目标未保留' : 'Goal omitted'),
          hint(new Date(item.finishedAt).toLocaleString() + ' · ' + (outcome[item.outcome] || outcome.done))),
        hint(item.steps + (zh ? ' 步 · ' : ' steps · ') + item.requests + (zh ? ' 次请求 · ' : ' requests · ') +
          item.reviews + (zh ? ' 次复核' : ' reviews')),
        row(item.goal && button(zh ? '载入新草稿' : 'New draft', () => request({ history: 'draft', id: item.id }), !canDraft),
          item.goal && button(item.pinned ? (zh ? '取消固定' : 'Unpin') : (zh ? '固定为模板' : 'Pin template'),
            () => request({ history: 'pin', id: item.id, enabled: !item.pinned })),
          button(zh ? '删除' : 'Delete', confirmAction({ history: 'remove', id: item.id },
            zh ? '删除这条历史记录？' : 'Delete this entry?'), false, true)),
        item.timeline.map((event, index) => h('div', { key: index, className: 'dsh-dp-action' },
          h('span', { className: 'dsh-dp-stepno' }, event.step),
          event.at ? new Date(event.at).toLocaleTimeString() : '',
          (event.guided ? '→ ' : event.ok ? '✓ ' : '× ') + (action[event.action] || action.other))))

      const panel = h('div', { className: 'dsh-dp-body dsh-dp-history', 'aria-busy': busy },
        h('strong', null, title, data ? ' · ' + data.total + '/' + data.limit : ''),
        busy ? h('div', { role: 'status' }, zh ? '正在读取或更新历史…' : 'Updating history…') : null,
        active.error || data?.warning ? h('div', { className: 'dsh-dp-alert', role: 'alert' },
          active.error || (zh ? data.warning : 'Check local storage. Old records may remain on disk.')) : null,
        ask ? h('div', { className: 'dsh-dp-confirm', role: 'alertdialog', 'aria-label': ask.question },
          ask.question,
          row(button(zh ? '取消' : 'Cancel', () => setView({ runId, data })),
            button(zh ? '确认' : 'Confirm', () => request(ask.body), false, !ask.body.enabled))) : null,
        !ask && !busy && button(zh ? '刷新历史' : 'Refresh history', load),
        !ask && data ? h(React.Fragment, null,
          hint(zh ? '常用模板 · 可固定 5 条安全目标，载入后先编辑再开始。只有开启保存后新增的记录可跨重启保留。'
            : 'Pin up to five reusable goals. Only entries added after opting into storage survive restart.'),
          row(...(zh ? ['总结当前页面', '检查当前窗口', '打开记事本'] : ['Summarize this page', 'Check this window', 'Open Notepad'])
            .map(goal => button(goal, () => {
              if (!latest.current.canDraft) return
              close()
              latest.current.onDraft(goal)
            }, !canDraft))),
          hint(zh ? '同一 Windows 用户共享。默认仅限本次进程，开启保存后，新记录将以明文保存在本机。'
            : 'Shared by this Windows user in this process. Saving stores future entries locally in plain text.'),
          row(data.persistent
            ? button(zh ? '关闭并清空' : 'Turn off & clear', confirmAction({ history: 'persistent', enabled: false },
              zh ? '关闭本地保存并删除全部历史？此操作无法撤销。' : 'Turn off saving and delete all history? This cannot be undone.'), false, true)
            : button(zh ? '开启本地保存' : 'Save locally', confirmAction({ history: 'persistent', enabled: true },
              zh ? '允许在本机明文保存之后的任务记录？已有记录不会补存。' : 'Save future entries in plain text on this device? Existing entries stay in memory.')),
          button(zh ? '清空全部' : 'Clear all', confirmAction({ history: 'clear' },
            zh ? '清空全部任务历史？此操作无法撤销。' : 'Clear all task history? This cannot be undone.'), !data.total && !data.warning, true)),
          data.items.length ? hint(canDraft
            ? (zh ? '展开查看步骤。新草稿不带上文，需手动发送。' : 'Expand to review. Drafts need manual submission and omit prior context.')
            : (zh ? '请先清空输入框再载入草稿。' : 'Clear the input before loading a draft.')) : null,
          data.items.length ? h('div', { className: 'dsh-dp-history-scroll' }, data.items.map(entry))
            : hint(zh ? '暂无任务历史' : 'No task history yet')) : null)
      return { toggle, panel }
    }

    function DesktopPilotHud() {
      const [status, setStatus] = useState(null)
      const [offlineError, setOfflineError] = useState('')
      const [open, setOpen] = useState(false)
      const [liveOpen, setLiveOpen] = useState(false)
      const [typed, setTyped] = useState('')
      const [staged, setStaged] = useState(false)
      const [handoffId, setHandoffId] = useState(null)
      const [appendId, setAppendId] = useState(null)
      const [editId, setEditId] = useState(null)
      const [followId, setFollowId] = useState(null)
      const [preview, setPreview] = useState(null)
      const previewSeq = useRef(0)
      const [clientError, setClientError] = useState('')
      const [announce, setAnnounce] = useState(false)
      const narration = useRef({ id: null, last: '', current: null })
      function stopNarration() {
        if (!narration.current.current) return
        narration.current.current = null
        window.speechSynthesis?.cancel()
      }
      const [voiceMode, setVoiceMode] = useState(null)
      const [signalHint, setSignalHint] = useState('')
      const [muted, setMuted] = useState(false)
      const [voicePending, setVoicePending] = useState(false)
      const [spoken, setSpoken] = useState(null)
      const [adopted, setAdopted] = useState(null)
      const [reviewFirst, setReviewFirst] = useState(() => {
        try { return window.localStorage.getItem(reviewKey) === '1' } catch { return false }
      })
      const [speechLanguage, setSpeechLanguage] = useState(() => {
        try {
          const value = window.localStorage.getItem(languageKey)
          if (value === 'zh' || value === 'en') return value
        } catch { /* this window only */ }
        return 'ui'
      })
      const speechSeq = useRef(null)
      const statusRevision = useRef(0)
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
      const inputRef = useRef(null)
      const focusText = useRef(false)
      const openText = useCallback(() => {
        focusText.current = true
        setLiveOpen(false)
        setClientError('')
        setOpen(true)
      }, [])

      function stopRealtimeAudio() {
        const player = audioRef.current
        if (!player) return
        for (const source of player.sources) {
          try { source.stop?.() } catch { /* already ended */ }
        }
        player.sources.clear()
        player.reference.length = 0
        player.nextTime = 0
      }

      function releaseVoice() {
        speechSeq.current = null
        voicePendingRef.current = false
        pttHeldRef.current = false
        const voice = voiceRef.current
        voiceRef.current = null
        if (voice) cleanupVoiceCapture(voice)
        stopRealtimeAudio()
        setLiveOpen(false)
        setVoicePending(false)
        setVoiceMode(null)
        setVoiceText('')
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

      function dropCongestedVoice(voice) {
        if (!voice || voice !== voiceRef.current) return
        const socket = wsRef.current
        releaseVoice()
        try {
          socket?.send(JSON.stringify({ type: 'voice.cancel', data: { sessionSeq: voice.sessionSeq } }))
        } catch { socket?.close?.() }
        setClientError(zh ? '语音积压，已关麦并停止播报。请检查任务后重新连接。' : 'Voice queue full. Check the task before reconnecting.')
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
            player = { context: new Ctor(), sources: new Set(), nextTime: 0, reference: [] }
            audioRef.current = player
          } catch { return }
        }
        const context = player.context
        if (!context || context.state === 'closed') return
        // A suspended audio device must not accumulate an unbounded reply.
        if (base64.length > 4000000 || player.sources.size >= 1024 ||
            player.nextTime - context.currentTime > 30) {
          dropCongestedVoice(voiceRef.current)
          return
        }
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
        player.reference.push({ start: startAt, end: player.nextTime, samples: channel.slice(), rate })
        if (player.reference.length > 256) player.reference.shift()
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
      const guiding = confirm?.kind === 'guide'
      const plan = state?.plan
      const running = RUNNING_PHASES.has(phase)
      const paused = phase === 'paused'
      const newDraft = spoken?.revision === 'new' && !spoken.runId && !running && !paused &&
        !confirm && !status?.realtime?.active && reviewFirst
      const speechEdit = (newDraft || (paused && spoken?.runId === state.runId)) && spoken
      const rtControl = !running && !paused && status?.realtime?.connected && status.realtime.controlId
      const rtPaused = rtControl && status.realtime.actionsPaused
      runningRef.current = running
      const hasMemory = Boolean(state?.memoryCount && state.runId && !status?.realtime?.active)
      const following = hasMemory && followId === state.runId
      const intent = suggestIntent(typed, state?.awaitingReply)
      const advice = {
        reply: zh ? '像是在回答，点「回答问题」带上文' : 'Choose Reply to include context',
        follow: zh ? '像是追问，点击上方按钮带上文' : 'Choose Follow up to include context',
        supplement: zh ? '像是补充要求，可选择附带上文' : 'Additional request · Follow up for context',
        cancel: paused ? (zh ? '发送将停止已暂停的任务' : 'Send to cancel paused task') : (zh ? '当前没有暂停的任务' : 'No paused task'),
      }[intent]
      const expanded = Boolean(hasMemory && preview?.runId === state.runId)
      useEffect(() => {
        ++previewSeq.current
        setPreview(null)
      }, [open, hasMemory, state?.runId])
      const staleFollow = Boolean(followId && !following)
      const staleEdit = Boolean(typed && (paused ? editId !== state.runId : editId))
      const handoff = Boolean(paused && state.canHandoff && state.runId && handoffId === state.runId)
      const appending = Boolean(paused && state.runId && appendId === state.runId)
      const hasRevision = paused && state?.canRevise && !staleEdit && !staleFollow && Boolean(typed.trim())
      const editGoal = value => {
        setAdopted(null)
        setEditId(paused && value ? state.runId : null)
        setTyped(value)
      }
      const locked = running || voicePending || staleEdit || staleFollow || (paused && !state?.canRevise)
      const voiceInfo = status?.voice || null
      const voiceAvailable = Boolean(voiceInfo?.available)
      const voiceReady = voiceAvailable && wsConnected
      const recognizing = Boolean(voiceInfo?.recognizing || voiceInfo?.speech || voicePending)
      const reviewBeforeResume = paused && (recognizing || Boolean(speechEdit?.text))
      useEffect(() => {
        const tracker = narration.current
        const id = state?.runId
        if (!announce || !id || voiceMode || voicePending || voiceRef.current || voicePendingRef.current ||
            confirm || status?.realtime?.active || paused || phase === 'stopped') {
          stopNarration()
          tracker.id = null
          return
        }
        if (id !== tracker.id) {
          stopNarration()
          if (!running) return
          tracker.id = id
          tracker.last = ''
        }
        const cue = progressCue(phase, state.step, zh)
        if (!cue || cue === tracker.last) return
        tracker.last = cue
        try {
          const synth = window.speechSynthesis
          const voice = synth.getVoices().find(v => v.localService && (zh ? /^zh[-_]CN/i : /^en/i).test(v.lang))
          if (!voice) { setAnnounce(false); setClientError(zh ? '未找到本机播报音色' : 'Local voice unavailable'); return }
          stopNarration()
          if (synth.pending || synth.speaking) return
          const line = new window.SpeechSynthesisUtterance(cue)
          line.voice = voice
          line.lang = voice.lang
          line.onend = line.onerror = () => { if (tracker.current === line) tracker.current = null }
          tracker.current = line
          synth.speak(line)
        } catch { setAnnounce(false) }
      }, [announce, state?.runId, state?.step, phase, voiceMode, voicePending, confirm, status?.realtime?.active, zh])
      const reviewSupported = Boolean(voiceInfo?.supportsReview && !voiceInfo.native)
      const textOnly = !voiceReady && !voiceMode && !voicePending
      const historyCenter = useTaskHistory({
        available: open && !running && !paused && !voicePending && !voiceMode && !confirm && !status?.realtime?.active,
        runId: state?.runId, canDraft: !typed && !locked,
        onDraft: text => {
          ++previewSeq.current
          setPreview(null)
          setFollowId(null)
          setEditId(null)
          setAppendId(null)
          setHandoffId(null)
          setStaged(false)
          setClientError('')
          focusText.current = true
          setTyped(text)
        },
      })
      useEffect(() => {
        if (open && focusText.current && !locked && !confirm) {
          inputRef.current?.focus({ preventScroll: true })
          focusText.current = false
        }
      }, [open, locked, confirm, voicePending, voiceMode, Boolean(historyCenter.panel)])

      const refresh = useCallback(async () => {
        const revision = ++statusRevision.current
        try {
          const response = await fetch(API + '/status', { credentials: 'same-origin', cache: 'no-store' })
          const data = await readJsonResponse(response)
          if (!aliveRef.current || revision !== statusRevision.current) return
          setStatus(data)
          setOfflineError('')
        } catch (error) {
          if (!aliveRef.current || revision !== statusRevision.current) return
          setOfflineError(TEXT.offline)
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
          stopNarration()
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
          if (event.data?.sessionSeq != null && voiceRef.current &&
              event.data.sessionSeq !== voiceRef.current.sessionSeq) return
          if (event.data?.sessionSeq != null && ['voice.stopped', 'realtime.stopped', 'voice.empty',
            'transcript.partial', 'transcript.final', 'voice.error'].includes(event.type) &&
              event.data.sessionSeq !== speechSeq.current) return
          // Polling is a fallback. Never let an older HTTP snapshot replace a
          // newer task, microphone owner or pause delivered over the stream.
          if (['task.updated', 'session.created', 'voice.state', 'realtime.state', 'settings.updated'].includes(event.type)) {
            ++statusRevision.current
          }
          if (event.type === 'session.created') {
            setSpoken(null)
            if (!event.data || !event.data.state || !aliveRef.current) return
            setStatus(event.data)
            setConfirm(event.data.state.confirm || null)
            setOfflineError('')
          } else if (event.type === 'task.updated') {
            if (!event.data || !event.data.state || !aliveRef.current) return
            if (['starting', 'idle'].includes(event.data.state.phase)) setOverlay(null)
            if (event.data.state.phase !== 'paused') setSpoken(null)
            if (event.data.state.phase === 'starting') setAdopted(null)
            setStatus(prev => prev ? { ...prev, state: event.data.state } : { ok: true, version: VERSION, state: event.data.state })
            setConfirm(event.data.state.confirm || null)
          } else if (event.type === 'settings.updated') {
            setSpoken(null)
          } else if (event.type === 'error') {
            if (typeof event.data?.message !== 'string' || !aliveRef.current) return
            setClientError(event.data.message)
          } else if (event.type === 'voice.interrupted') {
            const voice = voiceRef.current
            if (!voice || voice.sessionSeq !== event.data?.sessionSeq) return
            clearTimeout(voice.ackTimer)
            voice.interrupting = false
            if (!event.data.accepted) setClientError(zh ? '当前无法打断，请检查确认请求或连接状态。' : 'Check the pending confirmation or connection.')
          } else if (event.type === 'voice.bargein') {
            stopRealtimeAudio()
            setRealtimeOutput('')
            setVoiceText('')
            if (event.data?.runId) setOpen(true)
          } else if (event.type === 'voice.draft' || event.type === 'voice.notice') {
            if (event.data?.sessionSeq != null && event.data.sessionSeq !== speechSeq.current) return
            if (event.data?.revision === 'new' && event.type === 'voice.draft' && event.data.sessionSeq != null) {
              setClientError('')
              setSpoken(event.data)
              setOpen(true)
              return
            }
            if (!event.data?.runId) {
              if (event.data?.message) setClientError(event.data.message)
              return
            }
            setClientError('')
            const next = event.data
            setSpoken(prev => {
              if (!prev?.text || prev.runId !== next.runId) return next
              if (next.revision === 'append' && next.text && ['append', 'replace'].includes(prev.revision)) {
                const text = prev.text + '\n' + next.text
                if (text.length <= 2000) return { ...prev, text, lastStart: prev.text.length, warning: '' }
              }
              return { ...prev, warning: next.message || (zh ? '已保留原稿，请先处理再听写。' : 'Review the previous draft first.') }
            })
            setOpen(true)
          } else if (event.type === 'voice.state') {
            if (!event.data || !aliveRef.current) return
            setStatus(prev => ({
              ...(prev || { ok: true, version: VERSION }),
              voice: { ...(prev?.voice || {}), ...event.data },
            }))
          } else if (event.type === 'transcript.partial') {
            if (typeof event.data?.text !== 'string' || !aliveRef.current) return
            setVoiceText(zh && event.data.cue ? event.data.cue + ' · ' + event.data.text : event.data.text)
          } else if (event.type === 'transcript.final') {
            if (!aliveRef.current) return
            setVoiceText('')
          } else if (event.type === 'realtime.notice') {
            if (aliveRef.current) setVoiceText(zh ? event.data.message : event.data.message?.includes('30') ? 'Live session ends in under 30 seconds.' : 'Window or dialog changed. Rechecking the screen.')
          } else if (event.type === 'voice.error') {
            if (!aliveRef.current) return
            const code = event.data?.code
            if (code === 'VOICE_UNAVAILABLE') {
              if (voiceRef.current || voicePendingRef.current) {
                releaseVoice()
                openText()
              }
              return
            }
            setClientError(typeof event.data?.message === 'string' ? event.data.message : TEXT.micFailed)
            if (code === 'VOICE_FORMAT' || code === 'DISPOSED' || code === 'REALTIME_FAILED' || code === 'VOICE_BUSY') {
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
            if (voiceRef.current?.interrupting) return
            if (typeof event.data?.text !== 'string' || !aliveRef.current) return
            setRealtimeOutput(event.data.text)
          } else if (event.type === 'realtime.audio') {
            if (!aliveRef.current || !voiceRef.current || voiceRef.current.interrupting) return
            playRealtimeAudio(event.data)
          } else if (event.type === 'realtime.stopped' || event.type === 'voice.stopped') {
            if (!aliveRef.current) return
            releaseVoice()
          } else if (event.type === 'overlay') {
            if (!event.data || !aliveRef.current) return
            setOverlay(event.data)
          } else if (event.type === 'confirm.request' && event.data?.id) {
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
          const current = socket
          socket.onopen = () => {
            if (cancelled || wsRef.current !== current) return
            wsReadyRef.current = true
            setWsConnected(true)
            try {
              socket.send(JSON.stringify({
                type: 'session.create',
                data: { platform: 'windows', mode: 'background', caps: ['draw', 'ax'] },
              }))
            } catch { /* the HTTP fallback still works */ }
          }
          socket.onmessage = messageEvent => {
            if (!cancelled && wsRef.current === current) handleMessage(messageEvent.data)
          }
          socket.onclose = () => {
            if (cancelled || wsRef.current !== current) return
            setSpoken(null)
            speechSeq.current = null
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

      const applyingSpeech = useRef(false)
      async function applySpeechDraft() {
        if (applyingSpeech.current || !paused || !state.canResume || !state.canRevise || staleEdit ||
            typed || confirm || recognizing || !speechEdit?.text || speechEdit.warning ||
            speechEdit.runId !== state.runId || !['append', 'replace'].includes(speechEdit.revision)) return
        applyingSpeech.current = true
        try {
          await postJson('/resume', { runId: state.runId, revision: speechEdit.revision, replacement: speechEdit.text },
            15_000, TEXT.commandTimeout)
          setSpoken(prev => prev === speechEdit ? null : prev)
          setClientError('')
        } catch (error) { setClientError(error.message || TEXT.busyServer) }
        finally { applyingSpeech.current = false; await refresh() }
      }

      const submitText = useCallback(async (raw) => {
        const text = String(raw ?? '').trim()
        if (staleFollow || staleEdit || reviewBeforeResume) return
        if (!text) { setClientError(TEXT.emptyCommand); return }
        setClientError('')
        setRealtimeOutput('')
        const socket = wsRef.current
        if (!following && !paused && !staged && (!reviewFirst || status?.realtime?.connected) && wsReadyRef.current && socket && socket.readyState === 1) {
          try {
            socket.send(JSON.stringify({ type: 'input.text', data: { text } }))
            setTyped('')
            return
          } catch { /* fall through to the HTTP route */ }
        }
        try {
          const body = paused ? { runId: state.runId, replacement: text, ...(handoff ? { revision: 'handoff' } : appending ? { revision: 'append' } : {}) }
            : following ? { text, followUpTo: followId } : staged ? { text, staged: true } : { text }
          await postJson(paused ? '/resume' : '/command', body, 15_000, TEXT.commandTimeout)
          setFollowId(null)
          setStaged(false)
          setSpoken(null)
          setAdopted(null)
          setEditId(null)
          setOverlay(null)
          if (!aliveRef.current) return
          setTyped('')
          await refresh()
        } catch (error) {
          if (!aliveRef.current) return
          setClientError(error.message || TEXT.busyServer)
          await refresh()
        }
      }, [refresh, handoff, staged, appending, reviewBeforeResume, reviewFirst, status?.realtime?.connected, following, followId, staleFollow, staleEdit, paused, state?.runId])

      const inspectMemory = async () => {
        const seq = ++previewSeq.current
        if (expanded) { setPreview(null); return }
        try {
          const data = await postJson('/command', { inspectMemory: true, runId: state.runId }, 10_000, TEXT.commandTimeout)
          if (seq === previewSeq.current && aliveRef.current && data.runId === state.runId) setPreview(data)
        } catch (error) { setClientError(error.message || TEXT.busyServer); await refresh() }
      }

      const forget = async () => {
        ++previewSeq.current
        setPreview(null)
        try {
          await postJson('/command', { clearMemory: true, runId: state.runId }, 10_000, TEXT.commandTimeout)
          setOverlay(null)
          if (followId) setTyped('')
          setFollowId(null)
          setClientError('')
          setRealtimeOutput('')
        } catch (error) { setClientError(error.message || TEXT.busyServer) }
        await refresh()
      }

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
            socket.send(JSON.stringify({ type: 'voice.stop', data: { finalize: shouldFinalize, sessionSeq: voice.sessionSeq } }))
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
        if (!voiceAvailable || !wsReadyRef.current || !wsRef.current) { openText(); return }
        if (reviewFirst && !reviewSupported) {
          openText()
          setClientError(zh ? '先审阅仅适用于新版 Planner。请切换路径，或关闭语音预览。' : 'Review requires an updated Planner. Switch modes or turn off voice review.')
          return
        }
        if (voiceRef.current || voicePendingRef.current) return
        const request = {}
        stopNarration()
        voicePendingRef.current = request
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
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
            video: false,
          })
          if (!aliveRef.current || voicePendingRef.current !== request) {
            stream.getTracks().forEach(track => track.stop())
            stream = null
            return
          }
          context = new AudioContext()
          if (context.state === 'suspended') await context.resume?.()
          if (!aliveRef.current || voicePendingRef.current !== request) {
            stream.getTracks().forEach(track => track.stop())
            void context.close()
            return
          }
          source = context.createMediaStreamSource(stream)
          // Aim for ~20 ms of input per callback (1024 samples at 48 kHz).
          const size = Math.max(256, Math.min(4096, 2 ** Math.round(Math.log2(context.sampleRate / 48))))
          processor = context.createScriptProcessor(size, 1, 1)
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
            if (voiceRef.current !== voice || voice.stopped || voice.muted) return
            try {
              const input = event.inputBuffer.getChannelData(0)
              let peak = voice.peak || 0
              for (let i = 0; i < input.length; i++) peak = Math.max(peak, Math.abs(input[i]))
              voice.peak = peak
              voice.sampleCount = (voice.sampleCount || 0) + input.length
              if (voice.sampleCount >= voice.context.sampleRate / 2) {
                voice.quiet = peak < 0.012 ? (voice.quiet || 0) + 1 : 0
                setSignalHint(peak >= 0.999 ? (zh ? '输入过强，请降低增益' : 'Lower mic gain')
                  : voice.quiet >= 4 ? (zh ? '输入很弱，请检查麦克风' : 'Check mic level') : '')
                voice.peak = voice.sampleCount = 0
              }
              const echo = playbackEcho(input, voice.context.sampleRate, audioRef.current)
              const pcm = voice.downsample(echo ? new Float32Array(input.length) : input)
              if (!pcm || pcm.length === 0) return
              const frame = makeAudioFrame(voice.sessionSeq, voice.frameSeq++, pcm)
              const socket = wsRef.current
              // Cancel the utterance instead of sending a truncated instruction
              // when more than two seconds of PCM are waiting on the socket.
              if (socket?.bufferedAmount > VOICE_SAMPLE_RATE * 4) {
                dropCongestedVoice(voice)
                return
              }
              if (wsReadyRef.current && socket && socket.readyState === 1) socket.send(frame)
            } catch { /* drop one audio chunk */ }
          }
          voiceRef.current = voice
          speechSeq.current = sessionSeq
          setSignalHint('')
          setMuted(false)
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
            data: { mode, sampleRate: VOICE_SAMPLE_RATE, channels: 1, language: speechLanguage === 'ui' ? (zh ? 'zh' : 'en') : speechLanguage, sessionSeq, reviewFirst },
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
          if (voicePendingRef.current === request) {
            voiceRef.current = null
            speechSeq.current = null
            setVoiceMode(null)
            setClientError(describeMicError(error))
          }
        } finally {
          if (voicePendingRef.current === request) {
            voicePendingRef.current = false
            setVoicePending(false)
          }
        }
      }, [voiceAvailable, reviewFirst, reviewSupported, speechLanguage, openText])

      const cancelCapture = () => {
        // A pending transcription still belongs to the previous preference.
        const seq = speechSeq.current
        if (seq != null && wsReadyRef.current) {
          try { wsRef.current.send(JSON.stringify({ type: 'voice.cancel', data: { sessionSeq: seq } })) }
          catch { wsRef.current?.close() }
        }
        releaseVoice()
        setClientError('')
      }

      const toggleReview = () => {
        cancelCapture()
        setSpoken(null)
        setReviewFirst(!reviewFirst)
        try { window.localStorage.setItem(reviewKey, reviewFirst ? '0' : '1') } catch { /* this window only */ }
      }

      const toggleContinuous = useCallback(() => {
        if (voiceMode === 'continuous') {
          stopVoice(false)
          setLiveOpen(false)
        }
        else if (!voiceMode) void startVoice('continuous')
      }, [voiceMode, startVoice, stopVoice])

      const startPtt = useCallback((event) => {
        if (voiceMode === 'continuous' || voiceRef.current || voicePendingRef.current || event?.button > 0 || event?.isPrimary === false) return
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        pttHeldRef.current = true
        try { event?.currentTarget?.setPointerCapture?.(event.pointerId) } catch { /* ignore */ }
        void startVoice('push-to-talk')
      }, [startVoice, voiceMode])

      const stopPtt = useCallback(event => {
        if (!pttHeldRef.current) return
        pttHeldRef.current = false
        // Losing pointer capture or cancelling a touch is not a submission.
        const finalize = event?.type === 'pointerup'
        if (voiceRef.current?.mode === 'push-to-talk') {
          if (!finalize) speechSeq.current = null
          stopVoice(finalize)
        } else if (voicePendingRef.current) {
          releaseVoice()
        }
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
        if (voiceMode || voicePendingRef.current) return
        if (!voiceReady) { openText(); return }
        setClientError('')
        setLiveOpen(true)
        void startVoice('continuous')
      }, [voiceMode, startVoice, voiceReady, openText])
      const launcher = useFloatingLauncher(event => event.shiftKey ? openText() : startLive())

      const closeLive = useCallback(() => {
        releaseVoice()
        setSpoken(null)
        void stopRun()
      }, [stopRun])

      const interruptReply = () => {
        const voice = voiceRef.current
        if (!voice || voice.interrupting || !wsReadyRef.current || confirm) return
        // Stop buffered audio locally before waiting for the same-origin host.
        // Drop packets already in transit until the ordered acknowledgement.
        voice.interrupting = true
        voice.ackTimer = setTimeout(() => {
          if (voiceRef.current !== voice || !voice.interrupting) return
          wsRef.current?.close()
          releaseVoice()
          setClientError(zh ? '打断超时，语音已断开，请重新连接。' : 'Interrupt timed out. Reconnect voice.')
        }, 5000)
        stopRealtimeAudio()
        setRealtimeOutput('')
        try {
          wsRef.current.send(JSON.stringify({ type: 'voice.interrupt', data: { sessionSeq: voice.sessionSeq } }))
        } catch {
          wsRef.current?.close()
          releaseVoice()
          setClientError(TEXT.micNeedsConnection)
        }
      }

      const toggleMute = () => {
        const voice = voiceRef.current
        if (voice?.mode !== 'continuous') return
        voice.muted = !voice.muted
        for (const track of voice.stream.getAudioTracks()) track.enabled = !voice.muted
        voice.downsample = createPcm16Downsampler(voice.context.sampleRate, VOICE_SAMPLE_RATE)
        voice.peak = voice.sampleCount = voice.quiet = 0
        setSignalHint('')
        setMuted(voice.muted)
        setVoiceText('')
        try {
          wsRef.current.send(JSON.stringify({ type: 'voice.mute', data: { sessionSeq: voice.sessionSeq, muted: voice.muted } }))
        } catch { releaseVoice() }
      }

      const togglePause = async () => {
        if (reviewBeforeResume) { setOpen(true); return }
        if (handoff && !hasRevision) {
          setClientError(zh ? '请填写手动操作说明，或取消交接。' : 'Describe your changes or deselect handoff.')
          return
        }
        if (hasRevision) return submitText(typed)
        setClientError('')
        try {
          await postJson(paused || rtPaused ? '/resume' : '/pause',
            rtControl ? { realtimeId: rtControl } : { runId: state.runId }, 10_000, TEXT.stopTimeout)
          await refresh()
        } catch (err) { if (aliveRef.current) setClientError(err.message) }
      }

      const onTypedKeyDown = (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.altKey) {
          if (event.nativeEvent && event.nativeEvent.isComposing) return
          event.preventDefault()
          if (!locked) void submitText(typed)
        }
      }

      const waitLabel = !zh && running && state?.modelWait
        ? (state.modelWait.phase === 'first' ? 'Waiting for model ' : 'Receiving reply ') + Math.floor(state.modelWait.ms/1000) + 's · ' : ''
      const stateMessage = (zh && state?.nextCue ? state.nextCue + " · " : waitLabel) + (state?.message || (running ? PHASE_LABEL[phase] : offlineError || TEXT.idle))
      const dotClass = phase === 'error' ? 'is-error' : running ? 'is-running' : phase === 'done' ? 'is-done' : ''
      const actions = state?.actions || []
      const modelLabel = status?.selection ? `${status.selection.provider} / ${status.selection.model}` : ''
      const destination = status?.realtime?.connected
        ? (zh ? '屏幕共享中 · 实时模型' : 'Sharing screen · Realtime')
        : status?.selection?.endpoint
          ? (zh ? '截图直发自定义接口' : 'Images sent directly to your endpoint')
          : (zh ? '截图作为 DSH 附件保存' : 'Screenshots saved as DSH attachments')
      const realtimeLabel = !textOnly && status?.realtime
        ? `${TEXT.realtime}：${status.realtime.available
          ? `${status.realtime.backend} / ${status.realtime.model}${status.realtime.connected ? (zh ? '（已连接）' : ' (connected)') : ''}`
          : TEXT.realtimeNotConfigured}`
        : ''
      const modeLabel = state?.mode || status?.realtime?.mode || ''
      const voiceHint = reviewFirst && !textOnly
        ? (zh ? '空闲时语音只生成新任务草稿，核对后手动发送。' : 'Review your new task draft before sending.')
        : voiceInfo?.streaming ? TEXT.micHint : TEXT.micBatchHint
      const commandHint = handoff ? (zh ? '例如，我已选中第二行' : 'What did you change?') : staged && !paused && !following ? (zh ? '手动分行，或用「，然后」连接独立目标' : 'One goal per line · Shift + Enter') : appending ? (zh ? '仅填写新增约束或更正' : 'Add a requirement or correction') : paused ? (zh ? '输入完整新目标，替换原任务' : 'Replace the current goal')
        : following && state?.awaitingReply ? (zh ? '回答上轮问题，补充要求' : 'Answer the previous question')
        : following ? (zh ? '输入追问或补充说明' : 'Ask a follow-up')
        : textOnly ? TEXT.typeCommand : TEXT.placeholder
      const liveActive = running || voicePending || voiceMode !== null
      const micState = muted ? (zh ? '麦克风静音' : 'Mic muted') : signalHint || (voiceInfo?.speech ? TEXT.voiceSpeaking : TEXT.voiceListening)
      const liveTitle = clientError || (voiceInfo?.recognizing ? (zh ? '正在识别语音…' : 'Transcribing…')
        : speechEdit?.text ? (zh ? '语音草稿待核对' : 'Review your voice draft')
        : rtPaused ? (zh ? '操作已暂停 · 仍在共享屏幕' : 'Actions paused · Screen sharing on')
        : voicePending ? TEXT.micStarting : running || paused ? stateMessage : voiceMode ? micState : stateMessage)
      const liveDetail = voiceText || realtimeOutput || state?.transcript || ''
      const showLiveBar = liveOpen || liveActive || paused || rtPaused
      const pauseControl = (!confirm && ((running && state?.runId) || state?.canResume || rtControl)) ? h('button', {
        type: 'button', className: 'dsh-dp-livebar-btn', onClick: togglePause,
      }, reviewBeforeResume ? (zh ? '核对语音' : 'Review') : hasRevision ? (zh ? '改后继续' : 'Revise') : paused || rtPaused ? (zh ? '继续' : 'Resume') : (zh ? '暂停' : 'Pause')) : null
      const waveBars = (active) => Array.from({ length: 9 }, (_, index) => h('i', {
        key: String(index),
        style: { animationDelay: (index * 0.09) + 's' },
        'aria-hidden': true,
      }))
      const liveBar = showLiveBar ? h('div', { className: 'dsh-dp-livebar', role: 'status', 'aria-live': 'polite' },
        h('div', { className: 'dsh-dp-livebar-main' },
          h('span', { className: 'dsh-dp-wave' + (liveActive ? ' is-active' : ''), 'aria-hidden': true }, waveBars(liveActive)),
          h('div', { className: 'dsh-dp-livebar-copy' },
            h('div', { className: 'dsh-dp-livebar-title' }, TEXT.name,
              running || paused ? ' · ' + modeLabel + ' · ' + (plan ? plan.current + '/' + plan.steps.length : state.step + '/' + state.maxSteps) : '',
              voiceMode && running ? ' · ' + micState : ''),
            (running || paused) && state.stageTrail ? h('div', {
              className:'dsh-dp-livebar-detail',style:{fontWeight:600,color:'inherit'},
            }, h('span',{'aria-hidden':true},state.stageTrail.marks+'  '),
              (zh?'阶段 ':'Stage ')+state.stageTrail.current+'/'+state.stageTrail.total+' · '+
              (state.stageTrail.awaiting ? (zh?'核对后继续':'Review to continue') :
                (zh?'已完成 ':'Completed ')+state.stageTrail.completed)) : null,
            h('div', { className: 'dsh-dp-livebar-status', title:liveTitle }, liveTitle),
            (running || paused) && actions.length ? h('div', {
              className: 'dsh-dp-livebar-detail',
              style: { color: paused ? '#ffcf86' : '#8edfd3' },
            }, (paused ? (zh ? '已暂停' : 'Paused') : modeLabel) + ' · ' +
              actions.slice(-3).map(a => a.step + ' ' + a.label).join(' → ')) : null,
            liveDetail || modelLabel ? h('div', { className: 'dsh-dp-livebar-detail' },
              [(running || paused) ? modelLabel : status?.realtime?.connected ? status.realtime.model : '', plan?.steps[plan.current - 1] || liveDetail].filter(Boolean).join(' · ')) : null)),
        voiceMode === 'continuous' && h('button', {
          type: 'button', className: 'dsh-dp-livebar-btn', onClick: toggleMute, 'aria-pressed': muted,
          title: zh ? '仅切换麦克风，不停止任务或屏幕共享' : 'Toggle microphone only. Tasks and screen sharing continue.',
        }, muted ? (zh ? '取消静音' : 'Unmute') : (zh ? '静音' : 'Mute')),
        voiceMode === 'continuous' && rtControl && !confirm && voiceInfo?.supportsInterrupt ? h('button', {
          type: 'button', className: 'dsh-dp-livebar-btn', onClick: interruptReply,
          title: zh ? '打断当前回复，保持麦克风、屏幕共享和暂停状态。' : 'Interrupt this reply. Microphone, screen sharing and pause state stay unchanged.',
        }, zh ? '打断回复' : 'Interrupt') : null,
        pauseControl,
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
          showLiveBar ? null : h('div', { className: 'dsh-dp-root is-launcher', style: launcher.style },
            h('button', {
              type: 'button', className: 'dsh-dp-launcher', ...launcher.handlers,
              onContextMenu: event => { event.preventDefault(); openText() },
              title: TEXT.open + ' · ' + TEXT.dragHint + (voiceReady
                ? (zh ? ' · 右键或 Shift + 点击仅打开面板' : ' · Right-click or Shift + click to open without the microphone') : ''), 'aria-label': `${TEXT.start} ${TEXT.name}`,
            },
            textOnly ? h('svg', { className: 'dsh-dp-text-icon', viewBox: '0 0 24 24', 'aria-hidden': true,
              fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
              h('path', { d: 'M5 3.5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9L4 21v-3.8a2 2 0 0 1-1-1.7v-10a2 2 0 0 1 2-2ZM7.5 8.5h9M7.5 12.5h6' }))
              : h('span', { className: 'dsh-dp-wave', 'aria-hidden': true }, waveBars(false)),
            h('span', { className: 'dsh-dp-launcher-label' }, TEXT.start))))
      }

      return h(React.Fragment, null, style, liveBar,
        h('div', { className: 'dsh-dp-root', style: launcher.style },
          h('section', { className: 'dsh-dp-panel', role: 'region', 'aria-label': TEXT.name },
            h('div', { className: 'dsh-dp-head' },
              h('span', { className: 'dsh-dp-dot ' + dotClass, 'aria-hidden': true }),
              h('div', { className: 'dsh-dp-title' }, TEXT.name),
              h('span', { className: 'dsh-dp-version' }, 'v' + (status?.version || VERSION)),
              historyCenter.toggle,
              h('button', {
                type: 'button', className: 'dsh-dp-iconbtn', onClick: () => setOpen(false),
                'aria-label': TEXT.close, title: TEXT.close,
              }, '×')),
            historyCenter.panel ?? h('div', { className: 'dsh-dp-body' },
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
              confirm ? h('div', { className: guiding ? 'dsh-dp-confirm is-guide' : 'dsh-dp-confirm', role: 'alertdialog', 'aria-label': guiding ? (zh ? '操作引导' : 'Guidance') : TEXT.confirmTitle },
                h('b', null, guiding ? (zh ? '请你操作 · 不会代你点击或输入' : 'Your turn · Manual input only') : TEXT.confirmTitle),
                h('div', { className: 'dsh-dp-confirm-question' }, confirm.question || ''),
                confirm.risk ? h('div', { className: 'dsh-dp-confirm-risk' },
                  `${TEXT.confirmRisk}: ${confirm.risk.label || confirm.risk.level || ''}${confirm.risk.reason ? ' — ' + confirm.risk.reason : ''}`) : null,
                h('div', { className: 'dsh-dp-confirm-actions' },
                  h('button', {
                    type: 'button', className: 'is-allow', onClick: () => answerConfirm(true),
                  }, guiding ? (zh ? '我已操作，复查' : 'Done, check screen') : TEXT.confirmAllow),
                  h('button', {
                    type: 'button', className: 'is-deny', onClick: () => answerConfirm(false),
                  }, guiding ? (zh ? '结束引导' : 'End guidance') : TEXT.confirmDeny))) : null,
              plan ? h('div', { className: 'dsh-dp-actions' },
                h('b', null, (zh ? '任务计划 ' : 'Task plan ') + plan.current + '/' + plan.steps.length),
                plan.steps.map((label, index) => h('div', {
                  key: index, className: 'dsh-dp-action', 'aria-current': index + 1 === plan.current ? 'step' : undefined,
                  style: { opacity: index + 1 === plan.current ? 1 : .72 },
                }, h('span', { className: 'dsh-dp-stepno' }, index + 1 === plan.current ? '→' : index + 1),
                h('span', null, label)))) : null,
              overlay && (overlay.kind === 'answer' || overlay.kind === 'question') ? h('div', { className: 'dsh-dp-quote' },
                h('b', null, overlay.kind === 'answer' ? (zh ? '答案：' : 'Answer: ') : (zh ? '需要确认：' : 'Confirm: ')),
                overlay.text || '') : null,
              phase === 'error' && state?.message && !clientError && !offlineError
                ? h('div', { className: 'dsh-dp-hint' }, zh ? '已经停止。可以换一条更明确的指令再试，或者直接接管鼠标。' : 'The run has stopped. Try a more specific command, or take over with the mouse.') : null,

              running || paused ? h('button', {
                type: 'button', className: 'dsh-dp-mainbtn is-danger', onClick: closeLive, title: TEXT.stopTitle,
              }, '■  ', TEXT.stop, running ? ' / ' + (status?.emergencyKey || 'F9') : '') : null,

              !textOnly && h('div', { className: 'dsh-dp-voice-row' },
                h('button', {
                  type: 'button',
                  className: 'dsh-dp-mainbtn ' + (voiceMode === 'continuous' ? 'is-recording' : 'is-primary'),
                  onClick: toggleContinuous,
                  disabled: !voiceReady || voicePending || voiceMode === 'push-to-talk',
                  'aria-pressed': voiceMode === 'continuous',
                }, voiceMode === 'continuous' ? '■  ' + TEXT.micStop : voicePending ? '…  ' + TEXT.micStarting : '🎙  ' + TEXT.micStart),
                !voiceInfo?.native && h('button', {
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
              voiceReady && !voiceInfo?.native && !confirm ? h('label', { className: 'dsh-dp-review dsh-dp-language-row' },
                zh ? '识别语言' : 'Speech language',
                h('select', {
                  className: 'dsh-dp-speech-language', value: speechLanguage, disabled: Boolean(voiceMode || voicePending || recognizing),
                  onChange: event => {
                    const value = event.target.value
                    setSpeechLanguage(value)
                    try { window.localStorage.setItem(languageKey, value) } catch { /* this window only */ }
                  },
                }, h('option', { value: 'ui' }, zh ? '跟随界面' : 'Interface language'),
                h('option', { value: 'zh' }, '中文'), h('option', { value: 'en' }, 'English')),
                voiceMode ? h('small', null, zh ? '关麦后可切换' : 'Stop mic to change') : null) : null,
              window.speechSynthesis && window.SpeechSynthesisUtterance && !confirm ? h('label', { className: 'dsh-dp-review dsh-dp-review-toggle' },
                h('input', { type: 'checkbox', checked: announce, onChange: event => setAnnounce(event.target.checked) }),
                h('span', null, zh ? '本机播报进度和结束状态（关麦时）' : 'Local progress announcements when mic is off')) : null,
              state?.runId && state.usage?.requests > 0 ? h('small', null,
                state.usage.requests + (zh ? ' 次请求 · ' : ' calls · ') + state.usage.totalTokens + ' tokens' +
                (state.missingUsage ? (zh ? ' · 用量不完整' : ' · partial usage') : '') +
                (state.estimatedCents > 0 ? (zh ? ' · 估计 ' : ' · est. ') + state.estimatedCents.toFixed(3) + (zh ? ' 分' : ' cents') : '')) : null,
              state?.activeModel && state.runId ? h('small', null, (state.modelRole === 'local'
                ? (zh ? '本机处理' : 'Local execution') : (zh ? '当前模型 · ' : 'Active model · ') + state.activeModel) +
                (state.failureStage ? (zh ? ' · 中断位置 ' : ' · Failure ') + state.failureStage : '') +
                (state.slowest ? (zh ? ' · 累计最长 ' + ({capture:'采集',locate:'定位',attach:'附件',model:'模型等待',action:'执行'})[state.slowest.stage] : ' · Longest ' + state.slowest.stage) + ' ' + state.slowest.ms + ' ms' : '') +
                (state.longestReadMs ? (zh ? ' · 最长单次等待读取 ' : ' · Peak read ') + '#' + state.longestReadTurn +
                  (zh ? (state.longestReadPhase === 'first' ? ' 首段前 ' : ' 输出中 ') : ' ' + state.longestReadPhase + ' ') + state.longestReadMs + ' ms' : '') +
                (Number.isFinite(state.inferenceMs) ? (zh ? ' · 等待/执行 ' : ' · Wait/act ') + state.inferenceMs + '/' + state.executionMs + ' ms' : '') +
                (Number.isFinite(state.startupMs) ? (zh ? ' · 启动 ' : ' · Startup ') + state.startupMs + ' ms' : '') +
                (state.startupKind && state.startupKind !== 'unknown' ? ' · ' + (zh ? ({warm:'热启动',cold:'冷启动',warming:'预热中',restarted:'助手重启'})[state.startupKind] : state.startupKind) : '') +
                (state.startupParts ? (zh ? ' · 就绪/授权/本机 ' : ' · Ready/consent/native ') + [state.startupParts.ready,state.startupParts.approval,state.startupParts.native].join('/') + ' ms' : '') +
                (Number.isFinite(state.firstDispatchMs) ? (zh ? ' · 首次派发/其中模型等待/操作核对 ' : ' · Dispatch/read/check ') +
                  [state.firstDispatchMs,state.preDispatchReadMs,state.firstGateMs].join('/') + ' ms' : '') +
                (Number.isFinite(state.firstActionMs) ? (zh ? ' · 首次操作 ' : ' · First action ') + state.firstActionMs + ' ms' : '') +
                (Number.isFinite(state.captureMs) ? (zh ? ' · 采集/定位/附件 ' : ' · Capture/locate/attach ') +
                  [state.captureMs, state.locateMs, state.attachmentMs].join('/') + ' ms' + (state.reusedAttachment ? ' ↻' : '') : '') +
                (Number.isFinite(state.firstDeltaMs) ? (zh ? ' · 首段 ' : ' · First response ') + state.firstDeltaMs + ' ms' : '')) : null,
              voiceReady && (reviewSupported || reviewFirst) && !confirm ? h('label', { className: 'dsh-dp-review dsh-dp-review-toggle' },
                h('input', { type: 'checkbox', checked: reviewFirst, onChange: toggleReview,
                  disabled: voicePending || voiceMode === 'push-to-talk' }),
                h('span', null, zh ? '语音先看文字再执行' : 'Review voice commands first'),
                voiceMode ? h('small', null, zh ? '切换会关麦' : 'Switching stops mic') : null) : null,
              !running && !paused && !voiceMode && !following && !staleFollow && !status?.realtime?.active ? h('button', {
                type: 'button', className: 'dsh-dp-mainbtn', 'aria-pressed': staged, onClick: () => setStaged(!staged),
              }, (staged ? '✓ ' : '') + (zh ? '分阶段 · 2～8 行或单句最多 5 步，逐段确认' : 'Stages · 2–8 lines or up to 5 automatic steps, confirm each')) : null,
              state?.stage ? h('div', { className: 'dsh-dp-hint' },
                (zh ? '阶段 ' : 'Stage ') + state.stage.current + '/' + state.stage.total +
                (zh ? ' · 总轮次 ' : ' · Turns ') + state.turn + '/' + state.maxTurns +
                (zh ? ' · 步数 ' : ' · Actions ') + state.step + '/' + state.maxSteps) : null,
              paused && state?.betweenStages ? h('div', { className: 'dsh-dp-quote', style: { maxHeight: 148, overflow: 'auto', overflowWrap: 'anywhere' } },
                h('b', null, zh ? '上一阶段结果' : 'Last stage result'), h('div', null, state.summary),
                h('b', null, zh ? '下一阶段目标' : 'Next stage goal'), h('div', null, state.transcript)) : null,
              state?.handoffStatus ? h('div', { className: 'dsh-dp-hint' }, state.handoffStatus) : null,
              speechEdit ? h('div', { className: 'dsh-dp-speech-draft', role: 'status' },
                speechEdit.warning || null,
                speechEdit.lastStart != null ? h('button', {
                  type: 'button', className: 'dsh-dp-mainbtn',
                  onClick: () => setSpoken({ ...speechEdit, text: speechEdit.text.slice(0, speechEdit.lastStart), lastStart: null, warning: '' }),
                }, zh ? '撤销末句' : 'Undo last phrase') : null,
                speechEdit.message || h('div', { style: { maxHeight: 100, overflow: 'auto', overflowWrap: 'anywhere' } },
                  h('b', null, newDraft ? (zh ? '语音新任务 · 等待发送' : 'New task · Not sent')
                    : speechEdit.revision === 'handoff' ? (zh ? '语音交接' : 'Hand off')
                    : speechEdit.revision === 'replace' ? (zh ? '语音替换目标' : 'Replace goal')
                    : (zh ? '语音补充' : 'Add requirement')), speechEdit.text),
                h('div', { className: 'dsh-dp-voice-row' },
                  paused && state.canResume && state.canRevise && !typed && !confirm && !staleEdit &&
                    !recognizing && speechEdit.text && !speechEdit.warning && ['append', 'replace'].includes(speechEdit.revision)
                    ? h('button', { type: 'button', className: 'dsh-dp-mainbtn', onClick: applySpeechDraft },
                      zh ? '按此草稿继续' : 'Resume with draft') : null,
                  speechEdit.text && (newDraft || state.canRevise) ? h('button', {
                    type: 'button', className: 'dsh-dp-mainbtn is-primary', disabled: Boolean(typed || staleFollow),
                    onClick: () => {
                      if (newDraft) {
                        setFollowId(null)
                        setStaged(false)
                      }
                      setAppendId(speechEdit.revision === 'append' ? state.runId : null)
                      setHandoffId(speechEdit.revision === 'handoff' ? state.runId : null)
                      editGoal(speechEdit.text)
                      setAdopted(speechEdit)
                      setSpoken(null)
                      inputRef.current?.focus()
                    },
                  }, typed ? (zh ? '请先清空输入框' : 'Clear your draft first') : (zh ? '使用草稿' : 'Use draft')) : null,
                  h('button', { type: 'button', className: 'dsh-dp-mainbtn', onClick: () => setSpoken(null) },
                    zh ? '忽略' : 'Dismiss'))) : null,
              adopted && adopted.text === typed && !staleEdit && !running && !staleFollow ? h('button', {
                type: 'button', className: 'dsh-dp-mainbtn',
                onClick: () => {
                  editGoal('')
                  setAppendId(null)
                  setHandoffId(null)
                  if (!spoken) setSpoken(adopted)
                },
              }, zh ? '撤销使用语音草稿' : 'Undo voice draft') : null,
              paused && state?.canHandoff && !staleFollow ? h('button', {
                type: 'button', className: 'dsh-dp-mainbtn', 'aria-pressed': handoff,
                onClick: () => { setAppendId(null); setHandoffId(handoff ? null : state.runId) },
              }, (handoff ? '✓ ' : '') + (zh ? '交接 · 我已手动操作' : 'Hand off manual changes')) : null,
              paused && state?.canRevise && !staleFollow ? h('button', {
                type: 'button', className: 'dsh-dp-mainbtn', 'aria-pressed': appending,
                onClick: () => { setHandoffId(null); setAppendId(appending ? null : state.runId) },
              }, appending ? (zh ? '✓ 补充要求 · 点此改为替换' : '✓ Append · Switch to replace') : (zh ? '补充要求' : 'Add a requirement')) : null,
              paused && !handoff && !appending && state?.canRevise && state.transcript && !typed && !staleFollow ? h('button', {
                type: 'button', className: 'dsh-dp-mainbtn', onClick: () => { editGoal(state.transcript); inputRef.current?.focus() },
              }, zh ? '编辑原目标' : 'Edit previous goal') : null,
              staleEdit && !staleFollow ? h('button', {
                type: 'button', className: 'dsh-dp-mainbtn', onClick: () => editGoal(''),
              }, zh ? '任务已变化，丢弃旧草稿' : 'Task changed · Discard draft') : null,
              staleFollow ? h('button', {
                type: 'button', className: 'dsh-dp-mainbtn', onClick: () => { setFollowId(null); setTyped('') },
              }, zh ? '原对话已变化，丢弃追问草稿' : 'Conversation changed · Discard draft') : null,
              hasMemory && !staleFollow && !running && !paused ? h('div', { className: 'dsh-dp-voice-row' },
                h('button', { type: 'button', className: 'dsh-dp-mainbtn' + (following ? ' is-primary' : ''),
                  'aria-pressed': following, disabled: Boolean(voiceMode),
                  onClick: () => { setStaged(false); setFollowId(following ? null : state.runId); inputRef.current?.focus() },
                }, (following ? '✓ ' : '') + ((state.awaitingReply ? (zh ? '回答问题' : 'Reply') : (zh ? '追问' : 'Follow up')) + ' · ' + state.memoryCount + (zh ? ' 轮' : ''))),
                h('button', { type: 'button', className: 'dsh-dp-mainbtn', onClick: forget },
                  zh ? '清除记忆' : 'Forget')) : null,
              hasMemory && !staleFollow ? h('button', {
                type: 'button', className: 'dsh-dp-mainbtn', 'aria-expanded': expanded, onClick: inspectMemory,
              }, expanded ? (zh ? '收起摘要' : 'Hide history') : (zh ? '查看追问将附带的摘要' : 'View follow-up context')) : null,
              expanded ? h('div', { className: 'dsh-dp-quote', style: { maxHeight: 172, overflow: 'auto', overflowWrap: 'anywhere' } },
                preview.turns.map((turn, i) => h('div', { key: i, style: { marginBottom: 8 } },
                  h('b', null, (i + 1) + ' · ' + turn.goal),
                  h('div', null, (turn.question ? (zh ? '待澄清 · ' : 'Question · ') : '') + turn.reply),
                  turn.references ? h('div', null, (zh ? '关联编号或文件 · ' : 'References · ') + turn.references) : null))) : null,
              !hasMemory && state?.canClearResult && !status?.realtime?.active ? h('button', {
                type: 'button', className: 'dsh-dp-mainbtn', onClick: forget,
              }, zh ? '清除本次结果' : 'Clear result') : null,
              !locked && advice && (intent === 'cancel' || (hasMemory && !following)) ? h('div', { className: 'dsh-dp-hint', role: 'status' }, advice) : null,
              paused || hasMemory ? h('div', { className: 'dsh-dp-hint' }, paused
                ? handoff ? (zh ? '请写下刚才做了什么（最多 360 字）。原目标不变，重新授权后复核。' : 'Describe your changes in up to 360 characters. The goal stays the same.')
                : appending ? (zh ? '保留原目标，冲突时以补充要求为准。操作不会撤回。' : 'Keep the goal. Corrections take priority. Prior actions remain.')
                : state?.canRevise ? (zh ? '发送替换目标并继续。已执行的操作不会撤回。' : 'Send to replace the goal and resume. Prior actions remain.')
                  : (zh ? '仅可继续复核或停止' : 'Resume verification or stop')
                : state?.retryFollowUp && !following ? (zh ? '上一轮仍可追问。本次失败的指令未记入对话。' : 'Previous context retained. Failed attempt excluded.')
                : following ? (zh ? '追问会附带近期目标与回答摘要。' : 'Includes recent goals and replies.')
                  : state?.awaitingReply ? (zh ? '点「回答问题」接着上轮说，或直接发送新任务。' : 'Choose Reply to clarify, or start a new task.')
                : (zh ? '默认开始新任务，不带上文。' : 'New task without context.')) : null,
              h('div', { className: 'dsh-dp-hint' }, textOnly ? TEXT.textMode + ' · ' +
                (zh ? 'Enter 执行，Shift + Enter 换行' : 'Enter to run, Shift + Enter for a new line') : voiceHint),
              voiceInfo?.recognizing ? h('div', { className: 'dsh-dp-voice-row', role: 'status' },
                h('span', { className: 'dsh-dp-hint', style: { alignSelf: 'center' } },
                  zh ? '正在识别语音…' : 'Transcribing…'),
                speechSeq.current != null && speechSeq.current === voiceInfo.sessionSeq ? h('button', {
                  type: 'button', className: 'dsh-dp-mainbtn', onClick: cancelCapture,
                }, zh ? '取消识别并关麦' : 'Cancel and stop mic') : null) : null,
              voiceMode && (running || paused) ? h('div', { className: 'dsh-dp-hint' },
                zh ? '说话即暂停。说「补充」或「改为」生成草稿，检查后点「改后继续」。' : 'Speak to pause. Review edits before resuming.') : null,
              voiceMode && !voiceInfo?.recognizing ? h('div', { className: 'dsh-dp-hint' }, micState) : null,

              h('div', { className: 'dsh-dp-row' },
                h('textarea', {
                  ref: inputRef, className: 'dsh-dp-textarea', rows: textOnly ? 3 : 2, maxLength: 2000,
                  value: typed, onChange: (event) => editGoal(event.target.value), onKeyDown: onTypedKeyDown,
                  placeholder: commandHint, 'aria-label': commandHint, disabled: locked,
                }),
                h('button', {
                  type: 'button', className: 'dsh-dp-send', disabled: locked || reviewBeforeResume || !typed.trim(),
                  onClick: () => { void submitText(typed) }, title: zh ? '执行（Enter）' : 'Run (Enter)',
                }, paused ? (zh ? '改后继续' : 'Revise') : following ? (state?.awaitingReply ? (zh ? '回答' : 'Reply') : (zh ? '追问' : 'Ask')) : TEXT.send)),

              state?.reviews > 0 ? h('div', { className: 'dsh-dp-hint' },
                zh ? '只读复核 ' + state.reviews + ' 轮' : 'Read-only reviews · ' + state.reviews) : null,
              actions.length > 0 ? h('div', { className: 'dsh-dp-actions' },
                h('div', { className: 'dsh-dp-hint', style: { fontWeight: 600 } }, TEXT.actions),
                actions.slice(-4).map((item, index) => h('div', { className: 'dsh-dp-action', key: `${item.step}-${index}` },
                  h('span', { className: 'dsh-dp-stepno' }, String(item.step)),
                  h('span', null, (item.guided ? '→ ' : '✓ ') + (item.label || item.action))))) : null,
              state?.summary && phase !== 'error' ? h('div', { className: 'dsh-dp-hint' },
                h('b', { style: { fontWeight: 600 } }, TEXT.summary + '：'), state.summary) : null),

            h('div', { className: 'dsh-dp-foot' },
              h('div', { className: 'dsh-dp-hint' }, TEXT.footer + ' ' + (status?.emergencyKey || 'F9') + ' · ' + destination),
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

    // Fetch only our own authenticated host route. A settings page can be
    // newer than the in-memory host after updating a local plugin in place.
    async function getDshDirectory(knownProviders) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 9_000)
      try {
        const response = await fetch(API + '/models', {
          method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        })
        if ([404, 405].includes(response.status) && knownProviders?.length) {
          // Older hosts have only POST { provider }. The bulk POST was
          // introduced later and is not available in every 2.2.0 build.
          const groups = await Promise.all(knownProviders.map(async provider => {
            try {
              const result = await postJson('/models', { provider: provider.id }, 8_000, SETTINGS_TEXT.plannerUnavailable)
              if (result?.provider !== provider.id || !Array.isArray(result.models)) throw Error()
              return { ...provider, models: result.models }
            } catch (error) {
              return { ...provider, models: [], failed: true, status: error?.status }
            }
          }))
          return { groups }
        }
        const data = await readJsonResponse(response)
        const groups = data?.providers ?? data?.groups
        if (!Array.isArray(groups) || !groups.every(p => p?.id && Array.isArray(p.models))) {
          throw Object.assign(new Error(), { invalidCatalog: true })
        }
        return { groups, ...('current' in data ? { current: data.current } : {}) }
      } catch (error) {
        if (controller.signal.aborted) throw new Error(zh ? '读取 DSH 模型目录超时' : 'DSH model directory timed out')
        if (error?.invalidCatalog) throw new Error(zh ? 'DSH 模型目录格式不匹配，请重载插件' : 'Unexpected catalog format. Reload the plugin')
        if (error?.status) throw new Error('HTTP ' + error.status + ([401, 403].includes(error.status)
          ? (zh ? '，请重新连接 DSH' : ', reconnect to DSH') : ''))
        throw new Error(zh ? '无法连接 DSH 模型服务' : 'DSH model service unavailable')
      } finally { clearTimeout(timer) }
    }

    // The selector owns its own open/refresh state. Reading DSH's registered
    // catalog never changes a chat session or the global default.
    function useDshPicker({ enabled, selection, follow, source, providers, onSelect, onDefault, imageLabel }) {
      const [directory, setDirectory] = useState([])
      const [open, setOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [cursor, setCursor] = useState(-1)
      const [pending, setPending] = useState(false)
      const [failure, setFailure] = useState('')
      const ticket = useRef(0)
      const root = useRef(null)
      const trigger = useRef(null)
      const search = useRef(null)
      const activeRow = useRef(null)
      const refresh = async () => {
        const request = ++ticket.current
        setPending(true)
        setFailure('')
        setCursor(-1)
        try {
          const result = await getDshDirectory(providers)
          if (ticket.current !== request) return
          setCursor(-1)
          setDirectory(previous => result.groups.map(group => {
            if (!group.failed) return group
            const cached = previous.find(old => old.id === group.id)
            return cached?.models.length ? { ...group, models: cached.models, stale: true } : group
          }))
          if ('current' in result) onDefault(result.current)
        } catch (error) {
          if (ticket.current === request) setFailure(error.message)
        } finally {
          if (ticket.current === request) setPending(false)
        }
      }
      useEffect(() => {
        setOpen(false)
        if (!enabled) setDirectory([])
        setPending(false)
        if (enabled && !follow) void refresh()
        return () => { ticket.current++ }
      }, [source, enabled])
      useEffect(() => {
        if (!open) return
        search.current?.focus()
        if (typeof document === 'undefined') return
        const dismiss = event => { if (!root.current?.contains(event.target)) setOpen(false) }
        document.addEventListener('pointerdown', dismiss, true)
        document.addEventListener('focusin', dismiss)
        return () => {
          document.removeEventListener('pointerdown', dismiss, true)
          document.removeEventListener('focusin', dismiss)
        }
      }, [open])
      useEffect(() => {
        if (open) activeRow.current?.scrollIntoView?.({ block: 'nearest' })
      }, [cursor, open, directory])
      if (!enabled) return {}
      const groups = directory
      const group = groups.find(g => g.id === selection?.provider)
      const picked = group?.models.find(m => m.id === selection?.model)
      const name = picked?.name || selection?.model || (zh ? '选择模型' : 'Choose a model')
      const provider = group?.name || selection?.provider || 'DSH'
      const title = selection ? selection.provider + ' / ' + selection.model : ''
      const close = () => { setOpen(false); trigger.current?.focus() }
      const choose = route => { onSelect(route); close() }
      const choices = []
      const terms = query.trim().toLowerCase().split(/\s+/)
      const blocks = open && groups.map(g => {
        const rows = []
        for (const m of g.models) {
          const text = [g.name, g.id, m.name, m.id].join(' ').toLowerCase()
          if (!terms.every(t => text.includes(t))) continue
          const entry = { provider: g.id, model: m.id }
          const i = choices.push(entry) - 1
          const checked = !follow && g.id === selection?.provider && m.id === selection?.model
          const active = cursor === i || (cursor < 0 && checked && !query)
          rows.push(h('button', {
            key: m.id, id: 'dsh-dp-choice-' + i, role: 'option', type: 'button', tabIndex: -1,
            'aria-selected': checked, ref: active ? activeRow : null,
            className: 'dsh-dp-choice' + (active ? ' is-active' : ''),
            title: g.id + ' / ' + m.id + ' · ' + imageLabel(m),
            onMouseDown: e => e.preventDefault(), onClick: () => choose(entry),
          },
          h('span', { className: 'dsh-dp-choice-name' }, m.name),
          h('span', { className: 'dsh-dp-modality' + (m.image === true ? ' is-vision' : '') },
            m.image === true ? (zh ? '支持图片' : 'Vision') : m.image === false ? (zh ? '仅文字' : 'Text only') : (zh ? '待测试' : 'Untested')),
          h('span', { className: 'dsh-dp-tick', 'aria-hidden': true }, checked ? '✓' : '')))
        }
        return rows.length ? h('div', { key: g.id, role: 'group', 'aria-label': g.name },
          h('div', { className: 'dsh-dp-model-group' },
            h('span', { title: g.id }, g.name), h('span', null, String(rows.length))), rows) : null
      })
      const toggle = () => {
        if (open) { close(); return }
        setQuery('')
        setCursor(-1)
        setOpen(true)
        if (!pending) void refresh()
      }
      const keys = e => {
        if (e.nativeEvent?.isComposing || e.isComposing) return
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
        if (e.target !== search.current || !choices.length) return
        if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
          e.preventDefault()
          const delta = e.key === 'ArrowDown' ? 1 : -1
          setCursor(i => ((i < 0 && delta < 0 ? 0 : i) + delta + choices.length) % choices.length)
        } else if (e.key === 'Enter') {
          e.preventDefault()
          if (!pending && (cursor >= 0 || query.trim())) choose(choices[cursor] || choices[0])
        }
      }
      const missing = groups.filter(g => g.failed).map(g => {
        const reason = g.status ? 'HTTP ' + g.status : g.reason === 'timeout' ? (zh ? '超时' : 'timeout') : ''
        return [g.name, reason, g.stale && (zh ? '显示上次结果' : 'cached')].filter(Boolean).join(' ')
      })
      const label = zh ? 'DSH 规划模型' : 'DSH planner model'
      const defaultText = zh ? '跟随 DSH 默认模型' : 'Follow DSH default'
      const node = h('div', { className: 'dsh-dp-picker', ref: root, onKeyDown: keys },
        h('span', { className: 'dsh-dp-settings-label' }, label),
        h('button', { type: 'button', className: 'dsh-dp-model-trigger', onClick: toggle,
          ref: trigger, 'aria-expanded': open, 'aria-haspopup': 'listbox', title },
          h('span', { className: 'dsh-dp-choice-name' }, name),
          h('span', { className: 'dsh-dp-model-source' }, follow ? (zh ? '跟随默认 · ' : 'Default · ') + provider : provider),
          h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', 'aria-hidden': true },
            h('path', { d: open ? 'M4 10L8 6L12 10' : 'M4 6L8 10L12 6', stroke: 'currentColor', fill: 'none', strokeWidth: 1.6 }))),
        open && h('div', { className: 'dsh-dp-model-pop' },
          h('div', { className: 'dsh-dp-model-search' },
            h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 },
              h('circle', { cx: 6.5, cy: 6.5, r: 4.75 }), h('path', { d: 'M10 10L14.5 14.5' })),
            h('input', { type: 'search', ref: search, role: 'combobox', autoComplete: 'off',
              'aria-label': zh ? '搜索模型' : 'Search models', 'aria-expanded': true,
              'aria-controls': 'dsh-dp-catalog', 'aria-activedescendant': choices[cursor] ? 'dsh-dp-choice-' + cursor : undefined,
              placeholder: zh ? '搜索模型、ID 或服务商' : 'Search models, IDs or providers',
              value: query, onChange: e => { setQuery(e.target.value); setCursor(-1) } }),
            h('button', { type: 'button', onClick: refresh, disabled: pending, className: 'dsh-dp-settings-btn' },
              pending ? SETTINGS_TEXT.loading : SETTINGS_TEXT.refresh)),
          !query.trim() && h('button', { type: 'button', className: 'dsh-dp-choice dsh-dp-follow', onClick: () => choose(null) },
            h('span', { className: 'dsh-dp-choice-name' }, defaultText), h('span', { className: 'dsh-dp-tick' }, follow ? '✓' : '')),
          h('div', { key: query, className: 'dsh-dp-model-scroll', role: 'listbox', id: 'dsh-dp-catalog', 'aria-label': label, 'aria-busy': pending }, blocks),
          h('div', { className: 'dsh-dp-settings-hint dsh-dp-model-foot', role: 'status' },
            failure ? failure + (groups.some(g => g.models.length)
              ? (zh ? ' · 显示上次结果' : ' · Showing previous results') : (zh ? ' · 请重试' : ' · Retry'))
              : pending ? (zh ? '正在读取 DSH 模型目录…' : 'Reading DSH models…')
                : choices.length ? (query.trim() ? '' : blocks.filter(Boolean).length + (zh ? ' 个服务商 · ' : ' providers · ')) +
                  (zh ? '共 ' + choices.length + ' 个模型' : choices.length + ' models')
                  : query.trim() ? (zh ? '没有匹配的模型' : 'No matching models')
                    : (zh ? '目录为空，请刷新或手动填写 ID。' : 'Empty directory. Refresh or enter IDs.'),
            missing.length ? (zh ? ' · 未载入 ' : ' · Unavailable ') + missing.join(' / ') : null)))
      const unlisted = !follow && selection?.provider && selection?.model && !picked &&
        !pending && !failure && groups.length > 0 && !group?.failed
      return { node, picked, unlisted }
    }

    function DesktopPilotSettings(props) {
      const S = SETTINGS_TEXT
      const [data, setData] = useState(null)
      const [displays, setDisplays] = useState([])
      const [draft, setDraft] = useState(null)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [loading, setLoading] = useState(true)
      const [saving, setSaving] = useState(false)
      const [keyInputs, setKeyInputs] = useState({ gemini: '', openai: '', compatible: '' })
      const [busyKey, setBusyKey] = useState('')
      const [remote, setRemote] = useState(null)
      const [probes, setProbes] = useState([])
      const [diagnostic, setDiagnostic] = useState('')
      const resetRemote = () => {
        setRemote(null)
        setDiagnostic('')
        setNotice('')
        setError('')
        setKeyInputs(prev => ({ ...prev, compatible: '' }))
      }
      const custom = !draft?.plannerFollowDefault && draft?.plannerCompatible
      const provider = draft?.plannerFollowDefault || custom ? '' : draft?.plannerProvider?.trim()
      const aliveRef = useRef(true)

      const load = useCallback(async () => {
        try {
          const response = await fetch(API + '/settings', { credentials: 'same-origin', cache: 'no-store' })
          const next = await readJsonResponse(response)
          if (!aliveRef.current) return
          setData(next)
          setDraft(next.settings || {})
          setProbes([])
          resetRemote()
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

      const imageLabel = model => model?.image === true ? S.plannerVision : model?.image === false ? S.plannerText : S.plannerUnknown
      const dshSelection = draft?.plannerFollowDefault ? data?.defaultPlanner : { provider, model: draft?.plannerModel?.trim() }
      const resetRoles = { reviewService: 'primary', fastModel: '', reviewModel: '', backupModel: '' }
      const chooseDsh = route => {
        resetRemote()
        setDraft(prev => ({ ...prev, plannerFollowDefault: !route, plannerCompatible: false,
          ...(route?.provider !== dshSelection?.provider ? resetRoles : {}),
          plannerProvider: route?.provider || '', plannerModel: route?.model || '' }))
      }
      const picker = useDshPicker({
        enabled: !!draft && !custom, source: data?.settings, selection: dshSelection, providers: data?.plannerProviders,
        follow: !!draft?.plannerFollowDefault, onSelect: chooseDsh, imageLabel,
        onDefault: current => {
          if (draft.plannerFollowDefault && (data.defaultPlanner?.provider !== current?.provider ||
              data.defaultPlanner?.model !== current?.model)) setDiagnostic('')
          setData(prev => ({ ...prev, defaultPlanner: current }))
        },
      })
      const models = remote?.models || []
      const selectedModel = models.find(item => item.id === draft?.plannerModel?.trim())
      // Discover screens separately so a cold native helper cannot block
      // model selection. Older hosts retain the numeric monitor input.
      useEffect(() => {
        if (!data?.schema?.displays) return
        let cancelled = false
        fetch(API + '/displays', { credentials: 'same-origin', cache: 'no-store' })
          .then(readJsonResponse)
          .then(result => { if (!cancelled) setDisplays(Array.isArray(result.displays) ? result.displays : []) })
          .catch(() => { if (!cancelled) setDisplays([]) })
        return () => { cancelled = true }
      }, [data])

      const field = (key, value) => {
        if (key === 'monitor') {
          setDraft(prev => ({ ...prev, monitor: Number(value), streamingConsent: false }))
          return
        }
        if (key === 'plannerCompatible') {
          resetRemote()
          setDraft(prev => ({ ...prev, ...resetRoles, plannerCompatible: value, plannerFollowDefault: !value, plannerModel: '', plannerProvider: '',
            ...(!value ? { plannerEndpoint: '' } : {}) }))
          return
        }
        if (['plannerModel', 'plannerStream'].includes(key)) setDiagnostic('')
        setDraft(prev => (prev ? { ...prev, [key]: value } : prev))
      }
      const pendingKey = custom ? keyInputs.compatible.trim() : ''
      const locked = saving || Boolean(busyKey)

      const save = async () => {
        if (!draft || locked) return
        if (custom && (!draft.plannerEndpoint?.trim() || !draft.plannerModel?.trim())) {
          setError(zh ? '请填写接口地址和模型 ID。' : 'Enter the endpoint and model ID.')
          return
        }
        if (!draft.plannerFollowDefault && !custom && (!provider || !draft.plannerModel?.trim())) {
          setError(S.plannerEmpty)
          return
        }
        if (custom && selectedModel?.image === false) {
          setError(S.plannerText)
          return
        }
        setSaving(true)
        setError('')
        setNotice('')
        try {
          const next = await postJson('/settings', { settings: draft }, 15_000, S.saveFailed)
          if (aliveRef.current) {
            setData(next)
            setDraft(next.settings || draft)
            if (pendingKey) {
              try {
                const result = await postJson('/api-key', { provider: 'compatible', apiKey: pendingKey,
                  endpoint: next.settings.plannerEndpoint, protocol: next.settings.plannerProtocol }, 15_000, S.keyFailed)
                if (!aliveRef.current) return
                setData({ ...next, credentials: result.credentials })
                setKeyInputs(prev => ({ ...prev, compatible: '' }))
              } catch (err) {
                if (aliveRef.current) setError(S.saved + ' · ' + S.keyFailed + ' ' + err.message)
                return
              }
            }
            setNotice(pendingKey ? S.saved + ' · ' + S.keySaved : S.saved)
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
          await postJson('/api-key', { provider, apiKey: value, ...(provider === 'compatible' ?
            { endpoint: data.settings.plannerEndpoint, protocol: data.settings.plannerProtocol } : {}) }, 15_000, S.keyFailed)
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
          await postJson('/api-key', { provider, clear: true, ...(provider === 'compatible' ?
            { endpoint: data.settings.plannerEndpoint, protocol: data.settings.plannerProtocol } : {}) }, 15_000, S.keyFailed)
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
          h('style', null, SETTINGS_CSS),
          h('div', { className: 'dsh-dp-settings-title' }, S.title),
          h('div', { className: 'dsh-dp-settings-hint' }, error || S.loading))
      }

      const selectField = (key, label, options, labels) => h('label', { className: 'dsh-dp-settings-field' },
        h('span', { className: 'dsh-dp-settings-label' }, label),
        h('select', {
          className: 'dsh-dp-settings-select', value: draft[key] ?? options[0],
          onChange: event => field(key, event.target.value),
        }, options.map(option => h('option', { key: option, value: option }, labels[option] || option))))

      const displayLabels = Object.fromEntries(displays.map(d => [d.index, [
        d.index === 0 ? (zh ? '0 主屏' : '0 Primary') : (zh ? '显示器 ' : 'Display ') + d.index,
        d.width + '×' + d.height, d.scale + '%',
      ].join(' · ')]))
      if (displays.length && !Object.hasOwn(displayLabels, draft.monitor)) {
        displayLabels[draft.monitor] = draft.monitor + (zh ? '（已断开，请重选）' : ' (disconnected)')
      }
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
        const info = provider === 'compatible' && !sameRoute ? {} : data.credentials?.[provider] || {}
        const busy = busyKey === provider
        return h('div', { key: provider, className: 'dsh-dp-settings-field' },
          h('span', { className: 'dsh-dp-settings-label' }, label),
          h('div', { className: 'dsh-dp-keyrow' },
            h('input', {
              className: 'dsh-dp-settings-input', type: 'password', autoComplete: 'off',
              value: keyInputs[provider] || '', placeholder: S.keyPlaceholder,
              maxLength: 4096, disabled: locked,
              onChange: event => {
                const value = event.target.value
                if (provider === 'compatible') { setProbes([]); setRemote(null); setDiagnostic('') }
                setKeyInputs(prev => ({ ...prev, [provider]: value }))
              },
            }),
            (provider !== 'compatible' || endpointSaved) && h('div', { className: 'dsh-dp-settings-actions' },
              h('button', {
                type: 'button', className: 'dsh-dp-settings-btn is-primary', disabled: locked,
                onClick: () => { void saveKey(provider) },
              }, busy ? S.saving : S.saveKey),
              h('button', {
                type: 'button', className: 'dsh-dp-settings-btn is-danger', disabled: locked || !info.configured,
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
      const sameRoute = custom && !data.settings.plannerFollowDefault && data.settings.plannerCompatible &&
        ['plannerEndpoint', 'plannerProtocol'].every(key => data.settings[key] === draft[key])
      const endpointSaved = sameRoute && ['plannerModel', 'plannerStream'].every(key => data.settings[key] === draft[key])
      const presets = data.providerPresets || []
      const preset = presets.find(p => p.protocol === draft.plannerProtocol &&
        [p.endpoint, p.normalized].includes(draft.plannerEndpoint?.trim()))
      const changeRoute = (protocol, endpoint) => {
        setDraft(prev => ({ ...prev, ...resetRoles, plannerProtocol: protocol, plannerEndpoint: endpoint, plannerModel: '' }))
        resetRemote()
      }
      const probeScope = JSON.stringify(custom ? [draft.plannerProtocol, draft.plannerEndpoint, draft.plannerStream] : ['dsh', dshSelection?.provider])
      const probeId = custom ? draft.plannerModel?.trim() : dshSelection?.model
      const ranking = probes.filter(row => row.scope === probeScope)
      const inspect = async listing => {
        if (!listing) setProbes(rows => rankProbes(rows, probeScope, probeId, null))
        if (locked) return
        setBusyKey(listing ? 'list' : 'test')
        setNotice('')
        setDiagnostic('')
        setError('')
        if (listing) setRemote(null)
        const route = { endpoint: draft.plannerEndpoint, protocol: draft.plannerProtocol }
        const temporary = { ...route, draft: true, ...(pendingKey ? { apiKey: pendingKey } : { useSaved: !!sameRoute }) }
        try {
          if (listing) {
            const result = await postJson('/models', temporary, 18_000, S.plannerUnavailable)
            if (aliveRef.current) setRemote(result)
            return
          }
          const request = !custom ? { dsh: true, ...dshSelection, followDefault: !!draft.plannerFollowDefault }
            : endpointSaved && !pendingKey ? { ...route, model: draft.plannerModel }
              : { ...temporary, stream: !!draft.plannerStream, model: draft.plannerModel }
          const r = await postJson('/probe', request, 25_000, S.loadFailed)
          if (!aliveRef.current) return
          setProbes(rows => rankProbes(rows, probeScope, probeId, r))
          const result = r.matched ? (zh ? '色块识别和 JSON 输出通过' : 'Color and JSON checks passed')
            : r.json ? (zh ? 'JSON 通过，颜色识别失败' : 'JSON passed, color mismatch')
              : (zh ? '未按要求返回 JSON，无法确认看图能力' : 'Unexpected JSON format, image support unverified')
          const transport = r.dsh ? 'DSH' : r.sse ? 'SSE' : r.streamRequested ? (zh ? '未返回 SSE，可关闭流式' : 'No SSE, try disabling streaming') : 'JSON'
          setDiagnostic([zh ? '已连接' : 'Connected', result, transport, r.elapsedMs != null && r.elapsedMs + ' ms'].filter(Boolean).join(' · '))
        } catch (err) { if (aliveRef.current) setDiagnostic(err.message) }
        finally { if (aliveRef.current) setBusyKey('') }
      }
      const saveLabel = pendingKey ? (zh ? '保存设置和 Key' : 'Save settings and key') : S.save
      const plannerPicker = h('fieldset', { disabled: locked,
        style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 10, border: 0, padding: 0, margin: 0, minWidth: 0 } },
        !custom && picker.node,
        !custom && picker.unlisted && h('div', { className: 'dsh-dp-settings-hint', role: 'status' },
          zh ? '当前 DSH 目录未列出此模型。已保留原选择，请检查服务商登录状态并刷新列表，或手动选择其他模型。'
            : 'This model is missing from the current DSH directory. Your selection is unchanged. Check provider sign-in and refresh, or choose another model.'),
        !custom && !draft.plannerFollowDefault && picker.picked && h('div', { className: 'dsh-dp-settings-hint' },
          picker.picked.name + ' · ' + imageLabel(picker.picked),
          picker.picked.image === false ? (zh ? '。可以保存，首次看屏前请先通过下方测试。' : '. Save freely. Pass the image test before a desktop task.') : null),
        !custom && h('details', { className: 'dsh-dp-manual' },
          h('summary', { className: 'dsh-dp-settings-hint' }, zh ? '手动填写 DSH 服务商和模型 ID' : 'Enter DSH provider and model IDs manually'),
          h('div', { className: 'dsh-dp-settings-grid' },
            ['provider', 'model'].map(key => h('label', { className: 'dsh-dp-settings-field', key },
              h('span', { className: 'dsh-dp-settings-label' }, key === 'provider' ? S.plannerProvider : S.plannerModel),
              h('input', { className: 'dsh-dp-settings-input', maxLength: 256, autoComplete: 'off',
                value: draft.plannerFollowDefault ? '' : key === 'provider' ? draft.plannerProvider : draft.plannerModel,
                onChange: e => chooseDsh({ provider: draft.plannerFollowDefault ? '' : draft.plannerProvider,
                  model: draft.plannerFollowDefault ? '' : draft.plannerModel, [key]: e.target.value }),
              }))))),
        checkField('plannerCompatible',
          zh ? '自定义视觉模型接口' : 'Custom vision endpoint',
          zh ? '支持 HTTPS 或本机 HTTP。每次任务单独确认，画面直发该接口。' : 'HTTPS or local HTTP. Each task asks before sharing images directly.'),
        custom && h('div', { className: 'dsh-dp-settings-grid' },
          h('label', { className: 'dsh-dp-settings-field' },
            h('span', { className: 'dsh-dp-settings-label' }, zh ? '服务商预设' : 'Provider preset'),
            h('select', { className: 'dsh-dp-settings-select', value: preset?.id || '', onChange: e => {
              const next = presets.find(p => p.id === e.target.value)
              changeRoute(next?.protocol || 'chat', next?.endpoint || '')
            } }, h('option', { value: '' }, zh ? '自定义接口' : 'Custom endpoint'),
            ...presets.map(p => h('option', { key: p.id, value: p.id }, p.name)))),
          h('label', { className: 'dsh-dp-settings-field' },
          h('span', { className: 'dsh-dp-settings-label' }, zh ? '接口协议' : 'API protocol'),
          h('select', { className: 'dsh-dp-settings-select', value: draft.plannerProtocol || 'chat',
            onChange: event => {
              changeRoute(event.target.value, '')
            },
          }, Object.entries({ chat: 'Chat Completions', responses: 'OpenAI Responses', messages: 'Claude Messages', gemini: 'Gemini GenerateContent' })
            .map(([value, label]) => h('option', { key: value, value }, label))))),
        custom && h('div', { className: 'dsh-dp-settings-grid' },
          h('label', { className: 'dsh-dp-settings-field' },
            h('span', { className: 'dsh-dp-settings-label' }, zh ? '接口地址（不含密钥）' : 'Base URL without key'),
            h('input', {
              className: 'dsh-dp-settings-input', type: 'url', autoComplete: 'off', maxLength: 512,
              placeholder: draft.plannerProtocol === 'gemini' ? 'generativelanguage.googleapis.com/v1beta (HTTPS)'
                : (zh ? '含协议的完整基础地址，如 …/v1' : 'Full base URL, e.g. …/v1'), value: draft.plannerEndpoint || '',
              onChange: event => {
                changeRoute(draft.plannerProtocol || 'chat', event.target.value)
              },
            })),
          h('label', { className: 'dsh-dp-settings-field' },
            h('span', { className: 'dsh-dp-settings-label' }, S.plannerModel),
            h('input', {
              className: 'dsh-dp-settings-input', list: 'dsh-dp-models', maxLength: 256,
              value: draft.plannerModel || '', autoComplete: 'off',
              onChange: event => field('plannerModel', event.target.value),
            }),
            h('datalist', { id: 'dsh-dp-models' }, models.map(item =>
              h('option', { key: item.id, value: item.id, label: item.name + ' · ' + imageLabel(item) }))),
            h('span', { className: 'dsh-dp-settings-hint', role: 'status' },
              draft.plannerModel ? imageLabel(selectedModel) : (zh ? '从列表选择或手动输入 ID' : 'Choose or type a model ID')))),
        h('label', { className: 'dsh-dp-settings-field' }, h('span', { className: 'dsh-dp-settings-label' }, zh ? '只读复核模型 ID（留空关闭）' : 'Review model ID (optional)'),
          h('input', { className: 'dsh-dp-settings-input', maxLength: 256, value: draft.reviewModel || '', onChange: e => field('reviewModel', e.target.value) })),
        h('label', { className: 'dsh-dp-settings-field' }, h('span', { className: 'dsh-dp-settings-label' }, zh ? '快速视觉模型 ID（同服务商，可留空）' : 'Fast vision model ID (optional)'),
          h('input', { className: 'dsh-dp-settings-input', maxLength: 256, value: draft.fastModel || '', onChange: e => field('fastModel', e.target.value) })),
        selectField('reviewService', zh ? '复核服务（本机需单独授权）' : 'Review service', ['primary', 'ollama', 'lmstudio'],
          { primary: zh ? '与主模型相同' : 'Same provider', ollama: 'Ollama · 127.0.0.1:11434', lmstudio: 'LM Studio · 127.0.0.1:1234' }),
        selectField('routeMode', zh ? '规划策略' : 'Planner strategy', ['standard', 'auto', 'fast', 'economy', 'precise'], zh ? {'standard': '标准 · 主模型', 'auto': '自动 · 短查询优先快速模型', 'fast': '极速 · 首轮优先快速模型', 'economy': '经济 · 简单操作优先快速模型', 'precise': '精准 · 独立只读复核'} : {}),
        checkField('localOnly', zh ? '仅本机接口 · 插件关停语音输入' : 'Loopback only · disables plugin voice'),
        h('label', { className: 'dsh-dp-settings-field' }, h('span', { className: 'dsh-dp-settings-label' }, zh ? '备用视觉模型 ID（同服务商，可留空）' : 'Backup vision model ID (optional)'),
          h('input', { className: 'dsh-dp-settings-input', maxLength: 256, value: draft.backupModel || '', onChange: e => field('backupModel', e.target.value) })),
        h('details', null,
          h('summary', { style: { cursor: 'pointer' } }, (zh ? '任务预算 · 请求、Token 和费用' : 'Request, token and cost budgets') +
            (draft.callLimit || draft.tokenLimit || draft.costLimit ? (zh ? ' · 已设置' : ' · configured') : '')),
          h('small', null, zh ? '按统一费率估算。阈值在下一次请求前检查，单次响应可能超额。' : 'Uses one blended rate. A response can exceed the threshold.'),
        numberField('callLimit', zh ? '请求上限（0 不限）' : 'Call limit (0 off)', 0, 1000),
        numberField('tokenLimit', zh ? 'Token 阈值（0 不限）' : 'Token threshold (0 off)', 0, 100000000),
        numberField('priceRate', zh ? '每百万 Token 估价（分）' : 'Cents per million tokens', 0, 100000000),
        numberField('costLimit', zh ? '费用阈值（分，0 不限）' : 'Cost threshold in cents (0 off)', 0, 100000000)),
        custom && checkField('plannerStream', zh ? '流式接收动作（SSE）' : 'Stream actions (SSE)',
          zh ? '只返回完整 JSON 的服务请关闭此项。' : 'Turn off for JSON-only servers.'),
        custom && h(React.Fragment, null,
          credentialRow('compatible', zh ? '此接口的专用密钥（可选）' : 'Dedicated API key (optional)'),
          h('div', { className: 'dsh-dp-settings-hint' },
            zh ? '获取列表和测试使用此接口的密钥，不读取桌面。测试会发送随机色块，可能计费。' : 'List and test use this key, never your desktop. Testing sends a test tile and may incur fees.'),
          h('div', { className: 'dsh-dp-settings-actions' },
            h('button', { type: 'button', className: 'dsh-dp-settings-btn', disabled: locked || !draft.plannerEndpoint?.trim(),
              onClick: () => inspect(true) }, busyKey === 'list' ? S.loading : zh ? '获取模型' : 'Fetch models'),
            h('button', { type: 'button', className: 'dsh-dp-settings-btn',
              disabled: locked || !draft.plannerModel?.trim() || !draft.plannerEndpoint?.trim() || selectedModel?.image === false,
              onClick: () => inspect(false) }, busyKey === 'test' ? S.loading : zh ? '测试连接与看图能力' : 'Test connection and image input')),
          remote && (models.length ? h('select', {
            'aria-label': zh ? '已获取模型' : 'Available models', className: 'dsh-dp-settings-select', value: selectedModel?.id || '',
            onChange: e => field('plannerModel', e.target.value),
          }, h('option', { value: '' }, (zh ? '请选择模型' : 'Select a model') + ' · ' + models.length + (remote.truncated ? '+' : '')),
          ...models.map(m => h('option', { key: m.id, value: m.id, disabled: m.image === false }, imageLabel(m) + ' · ' + m.id)))
            : h('span', { className: 'dsh-dp-settings-hint' }, zh ? '目录为空，请手动填写模型 ID。' : 'Empty list. Type a model ID.')),
          pendingKey && h('span', { className: 'dsh-dp-settings-hint' }, zh ? '点击「保存设置和 Key」后，密钥会保存在 DSH 凭据服务。' : 'Save settings and key stores the key in DSH credentials.')),
        !custom && h(React.Fragment, null,
          h('button', { type: 'button', className: 'dsh-dp-settings-btn', disabled: locked ||
            !dshSelection?.provider || !dshSelection?.model,
            onClick: () => inspect(false) }, busyKey === 'test' ? S.loading : zh ? '测试 DSH 模型看图能力' : 'Test DSH model vision'),
          h('div', { className: 'dsh-dp-settings-hint' }, zh ? '通过所选模型发送一张随机色块图，DSH 会保存为附件，可能消耗积分。不会读取桌面。'
            : 'Sends a synthetic test image via DSH. DSH saves the attachment. May use credits. No desktop capture.')),
        h('div', { className: 'dsh-dp-settings-hint' },
          zh ? '① 选择接口和视觉模型　② 测试看图能力　③ 对比通过的模型，保存时选择策略。单次测试可能计费。'
            : '1. Pick a vision model. 2. Test an image. 3. Compare and choose a strategy. Tests may cost credits.'),
        ranking.length > 0 && h('div', { className: 'dsh-dp-settings-hint', style: { overflowWrap: 'anywhere' } },
          h('div', null, zh ? '本次通过 · 单次耗时' : 'Passed · single sample'),
          ranking.map(row => h('div', { key: row.id }, row.id + ' · ' + row.ms + ' ms')),
          h('button', { type: 'button', className: 'dsh-dp-settings-btn', disabled: locked,
            onClick: () => field('fastModel', ranking[0].id) }, zh ? '将最快项填入快速模型' : 'Use fastest as fast model')),
        h('details', { className: 'dsh-dp-settings-hint' },
          h('summary', null, zh ? '更新与本机诊断' : 'Updates and local diagnostics'),
          h('pre', { style: { whiteSpace: 'pre-wrap', userSelect: 'text' } },
            ['Desktop Pilot ' + VERSION, 'DSH · profile v1',
              'monitor=' + Number(draft.monitor || 0), 'localOnly=' + Boolean(draft.localOnly),
              'custom=' + Boolean(draft.plannerCompatible), 'review=' + Boolean(draft.reviewModel),
              'planner=' + Boolean(draft.plannerFollowDefault || draft.plannerModel)].join(' · ')),
          h('div', null, zh ? '在 DSH 中更新插件后重启。版本记录见 GitHub 的 linkpain/dsh-desktop-pilot Releases。'
            : 'Update via DSH and restart. See linkpain/dsh-desktop-pilot Releases on GitHub.')),
        diagnostic && h('div', { className: 'dsh-dp-settings-hint', role: 'status' }, diagnostic),
        h('div', { className: 'dsh-dp-settings-hint' }, S.plannerReset),
        (!draft.plannerFollowDefault || !data.settings.plannerFollowDefault) && h('div', { className: 'dsh-dp-settings-actions' },
          h('button', { type: 'button', className: 'dsh-dp-settings-btn is-primary', disabled: locked, onClick: save },
            saving ? S.saving : saveLabel),
          (error || notice) && h('span', { className: 'dsh-dp-settings-hint', role: 'status' }, error || notice)))
      const providerNames = zh
        ? { dsh: 'DSH 套餐', gemini: 'Gemini Live', openai: 'OpenAI Realtime', compatible: '自定义接口' }
        : { dsh: 'DSH plan', gemini: 'Gemini Live', openai: 'OpenAI Realtime', compatible: 'Custom endpoint' }

      const toolbar = h('div', { className: 'dsh-dp-settings-actions' },
        h('button', {
          type: 'button', className: 'dsh-dp-settings-btn is-primary', disabled: locked,
          onClick: () => { void save() },
        }, saving ? S.saving : saveLabel),
        h('button', {
          type: 'button', className: 'dsh-dp-settings-btn', disabled: locked, onClick: () => { void load() },
        }, S.refresh),
        typeof props?.close === 'function'
          ? h('button', { type: 'button', className: 'dsh-dp-settings-btn', onClick: () => props.close() }, S.close)
          : null)

      return h('div', { className: 'dsh-dp-settings' },
        h('style', null, SETTINGS_CSS),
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
            displays.length ? selectField('monitor', S.monitor, Object.keys(displayLabels), displayLabels)
              : numberField('monitor', S.monitor, 0, 7),
            selectField('emergencyKey', S.emergencyKey, data.schema?.emergencyKeys || ['F9', 'Esc x2'],
              { F9: 'F9', 'Esc x2': 'Esc ×2' })),
          h('div', { className: 'dsh-dp-settings-hint' },
            draft.brainMode === 'planner'
              ? S.brainPlannerNote
              : (realtime.available ? S.brainReady : S.brainFallback)),
          checkField('physicalInputInterrupt', S.physicalInterrupt, S.physicalInterruptHint),
          checkField('guideAutoReview', zh ? '指引模式接管后自动申请复核' : 'Request guide review after takeover',
            zh ? '同一窗口静止 2 秒后重新申请授权。不会自动点击。' : 'Ask to review after 2 seconds idle in the same window. No automatic click.')),
        h('section', { className: 'dsh-dp-settings-card' },
          h('h3', null, S.modelsTitle),
          h('div', { className: 'dsh-dp-settings-hint' }, S.modelsHint),
          plannerPicker,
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
          checkField('ttsEnabled', S.tts, S.ttsHint),
          h('div', { className: 'dsh-dp-settings-grid' },
            credentialRow('gemini', S.geminiKey),
            credentialRow('openai', S.openaiKey))),
        h('section', { className: 'dsh-dp-settings-card' },
          h('h3', null, S.securityTitle),
          h('div', { className: 'dsh-dp-settings-hint' }, S.securityHint),
          checkField('streamingConsent', S.streamingConsent, S.streamingConsentHint),
          checkField('controlHints', zh ? 'Planner 控件定位辅助' : 'Planner control hints',
            zh ? '发送前台窗口控件的临时编号、类型和位置。控件名称和内容不会作为结构化数据发送，截图仍可能包含这些信息。'
              : 'Shares temporary IDs, roles and positions. Names and values are excluded from hints but may remain visible in the screenshot.'),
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
            h('tbody', null, ['dsh', 'gemini', 'openai', 'compatible'].map(key => {
              const row = providers[key] || {}
              return h('tr', { key },
                h('td', null, providerNames[key]),
                h('td', null, String(row.requests || 0)),
                h('td', null, String(row.frames || 0)),
                h('td', null, key === 'compatible' ? '—' : formatUsd(row.costUsd)))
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
