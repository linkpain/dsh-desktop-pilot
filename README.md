# Desktop Pilot · 语音看屏操控 for DeepSeek Harness

让 DSH 听你说一句，看一眼屏幕，再用鼠标和键盘一步步完成任务。

`dsh-desktop-pilot` 是一个面向 **Windows 桌面端 DeepSeek Harness（DSH）** 的独立社区插件。它在 DSH 窗口左下角提供一个开始按钮：点击后在窗口上方中央弹出语音波浪条，并可展开完整 HUD 面板。你说话或打字下指令，插件从连续抓屏缓冲中取最新画面交给 DSH 当前默认且支持图片的模型；模型按 JSON Lines 流式输出动作，**每写完一个完整的 JSON 对象就立即执行**，不等整段回复结束；本轮结束后用最新画面重新规划。

> **独立项目声明**：本项目与 OpenAI 无关，不是 Skydive 的移植、反向工程或官方产品。名字中的 Desktop Pilot 是本项目自己的命名。它也不承诺与实时音视频直驱的产品具有相同的延迟或体验。

## 当前状态（v2.0.0 · M1–M5 与 Native Live 已落地；M6 真实 API 联调未完成）

| 项目 | 状态 |
|---|---|
| 平台 | Windows 10/11；DSH Desktop `0.3.0-rc.4` |
| 屏幕输入 | 原生 helper 连续抓屏（默认 8 fps，帧差 generation）→ Host 内存环形缓冲（最多 4 帧，最新帧优先）；每轮再强制取一张最新帧 |
| 模型输出 | JSON Lines；每完成一个 JSON 动作立刻校验并执行；同一轮重复动作由 StreamGuard 丢弃；单条指令最多 50 个动作、30 轮 |
| 传输 | 同源 WebSocket `/api/dsh-desktop-pilot/stream` 推送事件；旧的 4 条 HTTP 路由保留并同样由 v2 引擎处理 |
| 语音输入 | **M2 / Native Live**：HUD 支持持续聆听 / 按住说话，16 kHz PCM 经 WebSocket 上传；Native Live 下音频直接进入 Realtime，不再先转写。没有 Realtime 时回退 Host VAD + STT（DSH `speechToText`，batch，final-only）；两者都没有时语音按钮禁用并提示打字 |
| Realtime 语音 | **M3 / Native Live**：可配置 Gemini Live（默认）或 OpenAI Realtime；实时音频 + 屏幕帧（Gemini 1fps / OpenAI 0.5fps）、服务端 VAD、语音打断、F9、usage 和重连/会话恢复。Native Live 让 Realtime 直接承担 `act` / `say` 决策，不再把长任务转交 Planner；客户端播放 Realtime 输出音频（WebAudio），可在设置页关闭。模型/Key 来自设置页和 DSH `credentials`（环境变量可回退）；没有真实 API Key 时显示回退提示 |
| Native Live 路径 | **Native Live**：新增 `brainMode`（默认 `native`）与 `ttsEnabled`（默认 `true`）；Native Live 下键入指令在 Realtime 已连接时也直接进入 Realtime，未连接时由 DSH 当前模型兜底。选择 `planner` 则不创建 Realtime 会话，继续走 STT/Planner。**真实 API 仍待 M6 验证** |
| 桌面呈现 | **M4**：原生透明覆盖层绘制虚拟光标、目标高亮/椭圆/箭头、步骤徽标、答案/确认卡；覆盖层鼠标穿透、不抢焦点，并从自身屏幕捕获中排除。默认 **background** 模式走 UI Automation / 窗口消息，不移动真实鼠标；检测到物理键鼠输入会停止当前 Planner 任务（Realtime 暂停动作，保留语音会话） |
| 设置与凭据 | **M5 / Native Live**：DSH 设置侧栏新增本插件专属「Desktop Pilot」页面（`settings.section`）：语音决策路径、运行模式、Realtime 后端、模型、API Key、隐私、显示器、急停键、用量与估算花费。非密钥设置保存到 `~/.dsh/dsh-desktop-pilot/settings.json`；`GEMINI_API_KEY` / `OPENAI_API_KEY` 走 DSH `credentials` 服务（回退环境变量），不进设置文件，也不回显明文 |
| 运行模式 | **M5**：默认 `background`，设置页可切换 `background` / `drive` / `guide` / `dry-run`；`DSH_DESKTOP_PILOT_MODE` 仍作为兼容回退。`guide` 只画不点，`dry-run` 只规划 |
| 文字输入 | HUD 内文本框，可直接输入中文或英文指令；Native Live 已连接 Realtime 时直接进入 Realtime，否则使用 DSH 当前模型 |
| 操控 | 鼠标移动/点击/双击/右键/拖动/滚轮，键盘输入与组合键 |
| 安全控制 | **M5**：显式开启语音；首次发送屏幕前必须授权；点击「停止」或按 **F9** / 连按 Esc×2 急停；L0–L3 风险分级，L3（付款、删除、外发、安装、提权、敏感窗口等）必须经过 HUD 确认，没有可确认界面时拒绝执行；密码框与敏感窗口在本机遮罩，UIA 密码字段的 Name 也脱敏。物理键鼠输入可抢占当前任务 |
| 兼容性 | 模型必须支持图片输入。没有配置语音服务时，仍可打字使用 |
| 实测状态 | 2026-12-23：`npm run check` 通过 **9 项包检查 + 98 项自动化测试**（M5 与 Native Live 增量）；原生 helper 已实测：后台按钮/文本框操作、透明覆盖层绘制/穿透/焦点、物理鼠标移动识别为 `userInput`、敏感窗口阻断截图、密码框遮罩、UIA 密码字段 Name 脱敏。**真实 STT / Gemini / OpenAI API、真实 HUD 设置页与费用账单校准留待 M6；M6 当前阻塞于用户暂不提供 Key（见下）**，详见 [VALIDATION.md](VALIDATION.md) |

**如实说明限制**：M1 已经把它从「一步一截图、等完整动作再执行」的回合制升级成**流式 Planner 内核**；M2 补上连续麦克风、VAD、按住说话、STT 边界和语音打断；M3 已落地 Realtime 后端代码（Gemini Live / OpenAI Realtime），但**没有真实 API Key 做联调**，因此不能宣传为已经可用；M4 已落地默认后台模式与原生覆盖层，但 `background` 依赖 UIA/窗口消息，部分控件或应用可能不支持；普通点击不会自动切换 `drive`，文本输入在 ValuePattern 不可用时会退回 `SendText`，键盘/组合键仍走真实输入。M5 已落地设置页、L0–L3 确认流、密码/敏感窗口遮罩、显示器选择与用量估算，但真实账单校准、FastDecider 路由、STT/TTS 提供者切换、Key 测试连接和诊断导出仍待后续工作；设置里的这些字段目前只是持久化/展示，运行行为仍受 M2/M3 适配器限制。**Native Live** 已把 Realtime 路径改为默认语音大脑（`brainMode=native`，`ttsEnabled=true`），键入指令在 Realtime 已连接时直连模型，客户端支持播放 Realtime 音频；但**没有真实 Key 做过联调**，输出音频在浏览器中的实际播放、回声、Gemini/OpenAI 的 AUDIO 模式、无 Key 回退链路都未真实端到端验证。它不是 30 FPS 连续视频或 OpenAI 内部管道的等价复刻。Planner 每轮发送给模型的帧仍会通过 `ctx.attachments.saveImage` 存为 DSH 附件（当前 `ctx.llm.stream` 的图片块只接受持久附件引用）；连续抓屏缓冲和 Realtime 推给 provider 的帧不写 DSH 附件。

## 工作方式

1. 点击窗口左下角的 **开始** 按钮；窗口上方中央会弹出语音波浪条，点击波浪条上的「面板」可以展开完整 HUD。
2. 语音可用时会直接开始持续聆听并请求麦克风权限；也可以在 HUD 中打字输入指令，例如「帮我打开显示设置」，或按住「按住说话」按钮说话。
   可在 DSH「设置 → Desktop Pilot」中切换运行模式、Realtime 后端、模型与 Key、密码遮罩/敏感应用、显示器、急停键和用量面板。首次运行尚未授权时会先询问是否允许读取并发送屏幕；L3 高风险动作会在 HUD 中弹出确认，拒绝后不会执行。
3. 插件在后台循环执行（v2 流式内核，默认 **background** 模式）：
   - 如果 Native Live 且 Realtime 已连接，语音分片和屏幕帧会进入 Gemini Live / OpenAI Realtime 会话；实时模型用 `act` / `say` 工具操作桌面，服务端 VAD 处理插话打断；Planner 兜底时可用 `task`；没有配置则走下面的 STT/Planner 路径；
   - 语音分片经 WebSocket 上传；Host 的 VAD 识别每段话，STT 把转写结果作为下一条指令；运行中再次说话会先停止当前任务，再执行新指令（语音打断）；
   - 原生 watcher 连续抓屏，Host 只在内存里保留最新几帧（最新的永远胜过旧的）；
   - 取当前最新一帧，作为 DSH 附件交给当前默认视觉模型，要求它按 **JSON Lines** 输出下一步动作；
   - 模型每写完一个完整的 JSON 对象，Host 就校验并立刻执行，**不等模型把整段话写完**；
   - 同一轮里重复的动作会被 StreamGuard 丢弃；单条指令最多 50 个动作、30 轮；
   - 本轮结束后等待界面变化（最多约 800 ms，超时则直接用最新帧），再进入下一轮。
4. 模型认为完成时给出简短总结；遇到密码、支付、删除、发送消息、安装、提权等敏感动作时，应返回 `ask_user` 停下来交给你决定；即使模型没有停下，M5 的风险网关也会对 L3 动作要求确认。
5. 任何时刻：点击 HUD 或顶部语音波浪条里的红色 **停止**，或在桌面上按 **F9** / 连按 **Esc×2** 急停（可在设置页选择显示的主急停键；两种快捷方式当前都保留为安全兜底）。已经执行的操作不会自动撤回。

HUD 和顶部语音波浪条会显示当前阶段、转写文本、最近执行的动作标签、模型名称和总结。**输入的文字不会出现在动作日志里**，只显示「输入 N 个字符」。被输入的文本仍会发送给你配置的模型。

在默认 `background` 模式下，点击/滚动/文本输入优先通过 UI Automation 或窗口消息完成，AI 不会移动系统鼠标；虚拟光标、目标高亮、步骤徽标和答案卡由独立的桌面覆盖层绘制在屏幕上，鼠标点击会穿过覆盖层。`drive` 模式会使用真实键鼠输入；`guide` 只标注不执行；`dry-run` 只规划。模式在设置页中切换，环境变量 `DSH_DESKTOP_PILOT_MODE` 仍可作回退。

## 能做的动作

| JSON 动作 | 含义 |
|---|---|
| `move` | 移动鼠标到 `(x, y)` |
| `click` / `double_click` / `right_click` | 左键单击、左键双击、右键单击 |
| `drag` | 从 `(x1,y1)` 拖到 `(x2,y2)`，可选 `duration` 毫秒 |
| `scroll` | 在当前位置或指定点滚动；`deltaY` 正数向上、负数向下 |
| `type` | 输入一段文字（≤ 2000 字符，支持 Unicode/中文） |
| `key` | 按键或组合键，如 `Enter`、`ctrl+l`、`alt+f4` |
| `wait` | 等待界面响应 100–5000 毫秒 |
| `ask_user` | 请用户确认，结束本轮 |
| `finish` | 任务完成并给出总结 |

坐标以设置所选显示器截图像素为准，原点在左上角；辅助进程已启用 DPI 感知，截图坐标与鼠标位置使用同一套物理像素。位于主屏左侧/上方的副屏可能有负坐标，真机尚未验证。

`background` 目前只保证单击左键可用；拖动、右键和双击在后台模式下会返回错误或按具体控件能力退化。遇到 UIA/窗口消息无法操作的控件时，请切换 `drive` 或由你接管。

## 安全与边界

- **不会偷听**：麦克风只在点击左下角「开始」、点击「开始聆听」或按住「按住说话」期间采集，停止/松开后释放；空闲时不会录音。连续抓屏只在一次指令运行期间启动，运行结束即停止。
- **后台模式优先不抢鼠标**：默认 `background` 不移动真实鼠标；覆盖层鼠标穿透、不抢焦点，并从自身截图/捕获中排除。但 `drive` 模式、键盘输入以及无法后台操作的控件会使用真实输入；检测到物理键鼠输入会停止 Planner 任务或暂停 Realtime 动作，已经执行的操作不会撤回。
- **只在本次指令内行动**：每条指令最多 50 个动作、30 轮；模型给出无效输出、模型请求失败、桌面操作失败都会立即结束并在 HUD 显示原因。到达上限或模型长时间没有给出动作也会停止。
- **紧急停止**：后台每 150 ms 检查 F9 / Esc×2 的物理按键状态；即使模型流式响应卡住，也会中止模型请求并忽略后续动作。输入长文本时也会检查急停键。每次运行开始时先清除此前的急停按键状态，再启用检查，避免上一轮残留状态让新指令刚启动就被取消；设置页的急停键选择目前影响显示标签，两种快捷方式都保留为安全兜底。
- **显式指令与授权才启动**：第一次看屏除了需要用户提交文字/语音，还必须在 HUD 中确认 `streamingConsent`；在空闲时不会自动看屏，也不会在确认之前启动抓屏。
- **截图与隐私**：每一轮发送给模型的最新帧会作为 **DSH 附件** 保存（`ctx.attachments.saveImage`），DSH 当前不会自动删除它们；它们可能在对话/附件目录中长期留存。截图会发送到当前 DSH 默认模型所连接的提供商；语音片段会发送给 DSH 当前配置的语音识别提供商。插件本身不额外上传到你未配置的服务器。密码框会在截图里被填充为黑色、UIA 密码字段 Name 显示为 `[password field]`；Bitwarden、1Password、KeePass、银行等敏感窗口会在发送前被阻断（无截图路径）。隐藏控件、非标准密码框、缩略图/远程画面等仍可能漏检，不要把遮罩当作唯一防线。
- **不是安全沙箱**：插件通过本机辅助进程向 Windows 发送真实输入。L3 动作（付款、删除、外发消息、安装软件、修改系统设置、敏感窗口等）必须由 HUD 确认；可选的 `confirmSideEffects` 还会要求确认 L2 动作；没有可确认界面时 L3 直接拒绝。普通点击不会逐次弹窗，安全仍依赖你全程监督、及时停止。
- **显示器**：设置页可选择要捕获/操作的显示器（默认主屏）；当前验证机只有一块屏，真实多屏和负坐标布局仍待实测。
- **可能失败的应用**：提权窗口（UAC 安全桌面）、受 DRM 保护的画面、部分全屏独占/反作弊程序无法抓取或操作；管理员权限的窗口在你以普通权限运行 DSH 时会拒绝输入。
- **需要解锁并保持交互的桌面**：锁屏、远程桌面断开时截图会失败。
- **语音服务可选，需先在 DSH 配好**：本插件使用 DSH 已有的 `speechToText` 服务作为 M2 的 batch 兜底，不内置识别引擎。如果 DSH 没有可用的语音提供商，HUD 会把语音按钮禁用并提示直接打字（不会再让你录完才报 503）。需要语音时，在 DSH 插件管理中安装并启用官方可选 Bundle `@deepseek-ai/dsh-experimental-voice-input-bundle`（安装后可能需要重启 DSH），再按 DSH 引导配置 DeepSeek 语音识别（账号/API Key）或准备本地 SenseVoice 模型。DSH `speechToText` 接收整段 16 kHz 单声道 WAV，因此 batch 模式只有 final 转写、没有 partial；真正的 streaming partial 需要流式 STT provider（M6 验证）或 M3 Realtime。开发者环境当前没有启用该服务，真实语音链路尚未实测，详见 [VALIDATION.md](VALIDATION.md)。

## 安装

要求：DSH Desktop 桌面版（本版本针对 `0.3.0-rc.4` 开发与测试）、Windows、可用的图像输入模型。

**npm**：已发布的最新版本仍是 [dsh-desktop-pilot@0.1.1](https://www.npmjs.com/package/dsh-desktop-pilot/v/0.1.1)。**v2.0.0 正在本地开发中，尚未发布到 npm**；不要从 npm 安装 2.0.0，直到发布说明更新。

**本地 checkout（开发/内测）**：在 DSH 插件管理中把本项目目录 `dsh-desktop-pilot` 作为本地 bundle 安装并启用；或使用 DSH 提供的本地 bundle 安装入口。它是一个标准的 DSH bundle 包，包含 Host 入口、Client 入口、`cordis.patch.yml`、本地化与图标。更新本地代码后，用插件管理重新启用/重载该插件；HUD 客户端代码在页面刷新后加载。

不需要 `npm install` 运行时依赖：宿主端只使用 Node 内置模块与 DSH 注入的服务；UI 端使用 DSH 浏览器模块表里的 React；原生辅助进程使用 Windows 自带的 PowerShell 5.1 与 .NET Framework 的 WinForms/GDI。

## 设置（M5 / Native Live）

打开 DSH 侧边栏「设置 → Desktop Pilot」。页面分组包括：

- **语音决策路径**：`Native Live`（默认）或 `Planner`；Native Live 下 Realtime 直接承担 `act` / `say` 决策，键入指令在已连接时也直接进入 Realtime；Planner 则走 DSH 当前视觉模型；
- **运行模式**：执行模式、Realtime 后端、目标帧率、会话时长上限、空闲断连、显示器编号、急停键、物理输入抢占；
- **模型与密钥**：Gemini / OpenAI Realtime 模型、Planner（可跟随 DSH 默认或指定 provider/model）、FastDecider、STT、Realtime 语音回放（`ttsEnabled`，默认开启）、两套 API Key；
- **隐私与安全**：首次推流授权、密码框遮罩（不可关）、敏感应用关键词、高风险确认（不可关）、普通 L2 动作也确认、物理输入抢占；
- **用量与花费**：本会话时长/请求/帧数/估算费用、本月按 DSH/Gemini/OpenAI 分列、当前配置估算 $/小时、按任务复杂度拆分。数值是**本地估算**，不是账单。

设置持久化在 `~/.dsh/dsh-desktop-pilot/settings.json`（可用 `DSH_DESKTOP_PILOT_SETTINGS` 覆盖）；写入使用临时文件 + rename（Windows 失败时回退直接写）。API Key **不写入设置文件**：通过插件路由保存到 DSH `credentials` 服务（`ctx.credentials`），读取时优先凭据服务、其次进程环境变量；设置页只显示 configured/source/masked。用量账本在 `~/.dsh/dsh-desktop-pilot/usage.json`（可用 `DSH_DESKTOP_PILOT_USAGE` 覆盖），不保存提示词、截图或音频。

没有真实 Key 时 Realtime 默认关闭；在设置页保存/清除 Key 或切换后端/语音决策路径后，Host 会刷新 Realtime 配置。Native Live 下 Realtime 的音频输出由客户端 WebAudio 播放（可在设置页关闭），文字仍显示转写；**真实 API 行为与浏览器实际播放待 M6 验证**。M3 的环境变量仍可回退，且必须对 **DSH 进程**可见：

- `DSH_DESKTOP_PILOT_REALTIME`：`gemini` / `openai` / `off`；不设置时优先选择已提供 Key 的 Gemini，其次 OpenAI，否则关闭。
- `GEMINI_API_KEY`、`OPENAI_API_KEY`：分别用于 Gemini Live 与 OpenAI Realtime。
- `DSH_DESKTOP_PILOT_BRAIN_MODE`：`native` / `planner`；设置页 `brainMode` 的兼容回退，默认 `native`。
- 可选：`DSH_DESKTOP_PILOT_GEMINI_MODEL`（默认 `gemini-live-1`）、`DSH_DESKTOP_PILOT_OPENAI_MODEL`（默认 `gpt-realtime-2.1`）、`DSH_DESKTOP_PILOT_GEMINI_URL`、`DSH_DESKTOP_PILOT_OPENAI_URL`、`DSH_DESKTOP_PILOT_OPENAI_TRANSCRIBE_MODEL`、`DSH_DESKTOP_PILOT_REALTIME_SILENCE_MS`、`DSH_DESKTOP_PILOT_REALTIME_SPEAK`。

运行模式在设置页选择，默认 `background`；`DSH_DESKTOP_PILOT_MODE` 仅作为兼容回退：

- `background`：默认。UI Automation / 窗口消息操作，虚拟光标与覆盖层标注，不移动系统鼠标；
- `drive`：真实键鼠输入（SendInput）；覆盖层仍显示；
- `guide`：只标注、不执行任何输入；
- `dry-run`：只规划、不标注、不执行。

`guide`/`dry-run` 只应在受控桌面测试时使用。设置页的 FastDecider、STT 和 Key 测试连接仍属于配置/展示层，实际运行沿用 M2/M3 的 DSH STT、Realtime 和 Planner 适配器；`ttsEnabled` 已接入 Realtime 音频输出开关；详见「已知限制」。

## 使用须知

- 当前 DSH 模型来自 profile 的 `agent-default-model`；本机开发环境为支持视觉的 `a123api / deepseek-v4.1-flash-1214`。Native Live 且 Realtime 已连接时不使用 DSH 模型；无 Realtime 或切到 `planner` 时使用 DSH 模型，如果切到不支持图片的模型，插件会在 HUD 报错；切回支持图片的模型再试。
- HUD 页面显示「模型 / provider」，方便确认当前用的是哪个模型。
- 指令最多 2000 字符；语音不再按 30 秒截断，停止聆听或松开「按住说话」即结束本段；输入文字单次最多 2000 字符。
- v2 内核默认单条指令最多 50 个动作、30 轮，模型可输出 1–3 行有把握的动作；每轮结束后等待画面变化（最多约 800 ms）。

## 架构（v2.0.0 M1 + M2 + M3 + M4 + M5 + Native Live）

```
dsh-desktop-pilot/
├─ index.js                        Host 入口：状态/转写/设置/API Key/usage/命令/停止等同源 HTTP 路由 + /api/dsh-desktop-pilot/stream 升级路由，负责把 v2 引擎的事件广播给 HUD
├─ lib/v2/
│  ├─ engine.js                    流式 PlannerLoop：按 JSON Lines 逐个执行、epoch/F9 取消、usage 累加
│  ├─ actions.js                   运行模式（background/drive/guide/dry-run）、动作执行与覆盖层几何
│  ├─ settings.js                  默认设置、JSON 持久化、DSH credentials 读取/保存与掩码
│  ├─ safety.js                    L0–L3 风险分类、敏感窗口/应用名单、确认问题
│  ├─ usage.js                     按 token 模态的本地估价、月度账本、复杂度拆分
│  ├─ perception.js                连续抓屏环形缓冲（内存，最多 4 帧）与等待画面变化
│  ├─ streaming.js                 增量 JSON 对象解析 + StreamGuard 去重
│  ├─ ws-server.js                 最小 RFC 6455 WebSocket 服务端（文本/二进制/ping/close）
│  ├─ prompt.js                    JSON Lines 规划提示词
│  ├─ audio.js                     13 字节媒体头、PCM16/WAV、RMS
│  ├─ vad.js                       能量 VAD（speech-start / speech-end）
│  ├─ stt.js                       STT 提供者边界 + DSH speechToText batch 适配器
│  ├─ voice.js                     VoiceBus：连续聆听/按住说话、pre-roll、partial/final、语音打断；Native Live 直连 Realtime，回退 DSH STT
│  ├─ ws-client.js                 支持自定义握手头的 RFC 6455 客户端（Realtime provider 使用）
│  └─ realtime/
│     ├─ config.js                 Realtime 配置（M5 设置/凭据优先，环境变量回退）
│     ├─ tools.js                  act / say（Native Live）；task 仅供旧路径兼容
│     ├─ provider-base.js          WebSocket 连接、重连、就绪与关闭生命周期
│     ├─ gemini-live.js            Gemini Live BidiGenerateContent：音频/图像/工具/恢复句柄
│     ├─ openai-realtime.js        OpenAI Realtime：音频/图像项/工具/旧图像清理
│     ├─ prompt.js                 Realtime 系统提示词
│     └─ service.js                RealtimeService：帧泵、音频转发、act/say 工具、音频输出事件、打断、F9、usage
├─ lib/protocol.js                 v1 纯协议函数（动作校验/标签/提示词；仍被 v1 控制器与测试使用）
├─ lib/helper-client.js            常驻 PowerShell 辅助进程的 JSON-lines RPC 客户端
├─ native/DesktopPilotHelper.ps1   原生辅助：DPI 感知、GDI 截图、SendInput 键鼠、F9、连续抓屏 watcher、后台 UIA/Win32 动作、物理输入检测、透明覆盖层
├─ client.js                       Client 半部：shell.overlay HUD、settings.section 设置页、WebSocket 状态流 + HTTP 回退、麦克风 PCM 采集/重采样/分片、确认卡、Realtime 输出转写与 WebAudio 回放
├─ locale/{en,zh}.json             插件元数据
├─ docs/DETAIL*.md                 插件管理器内展示的说明
├─ docs/V2-DESIGN.zh.md            v2 架构与成本设计（见第 13 节实施状态）
├─ scripts/check-package.mjs       发布前静态检查
├─ scripts/helper-smoke.mjs        原生 helper 只读冒烟（ping/capture/watch/frame/poll）
├─ VALIDATION.md                   实测环境、结果与未覆盖范围
└─ test/*.test.js                  Node 内置测试（协议 / Host 控制器 / v2 流式内核 / 感知 / 语音 / Realtime / WebSocket / Client）
```

运行期链路：

```
HUD（浏览器/Electron 渲染进程）
  ├─ 同源 WebSocket /api/dsh-desktop-pilot/stream（WS 不可用时回退到 HTTP）
  ├─ 麦克风 PCM 采集 → 降采样到 16kHz → 13 字节头 + PCM16 二进制帧 → WS
  ├─ 文本指令 → WS input.text（回退 POST /api/dsh-desktop-pilot/command）
  └─ 轮询 GET /api/dsh-desktop-pilot/status（兜底；运行时 500ms）
Host（v2 引擎，由 index.js 承载）
  ├─ VoiceBus ← WS 二进制帧 → [Realtime 已配置且 Native Live？] → RealtimeService（共享 PerceptionHub 推帧 + 音频流）
  ├─ VoiceBus ← WS 二进制帧 → [否则] VAD/按住说话 → STT provider → transcript.final → engine.startCommand
  ├─ WebSocket input.text → [Native Live 且 Realtime 已连接？] → RealtimeService.sendText；否则 engine.startCommand
  ├─ RealtimeService → Gemini Live / OpenAI Realtime → tool calls（act/say；旧路径可含 task）→ HelperClient
  ├─ Realtime 帧只来自内存环形缓冲，不写 DSH 附件；Provider 重连使用 Gemini sessionResumption
  ├─ Realtime 输出音频 → realtime.audio → Client WebAudio 播放（可关闭）；不落盘
  ├─ 运行中检测到语音 → engine.stop('voice') → 新转写完成后启动新指令
  ├─ PerceptionHub → helper watcher → 内存环形缓冲（Native Live 下 Realtime 直接消费）
  ├─ 默认 background：Helper 用 UIA/Win32 后台操作；guide/dry-run 跳过输入
  ├─ 覆盖层：Helper 原生透明窗口绘制虚拟光标/高亮/箭头/步骤/答案卡（鼠标穿透、不抢焦点）
  ├─ ctx.attachments.saveImage(最新帧) → ImageAttachmentRef
  ├─ ctx.llm.stream({ provider, model, system, messages:[文本+图片] }) → 流式文本
  ├─ StreamingObjectParser → normalizeAction → StreamGuard → HelperClient → powershell.exe
  └─ 每 150ms 通过 helper poll 检查 F9 / 物理输入 → AbortController → epoch 失效
```

所有路由都是 `exact` 且 `auth: required`（DSH 桌面 Web 壳自带凭据），路径前缀为 `/api/dsh-desktop-pilot/`。升级路由走 DSH `webServer.registerUpgrade`，不另开本地端口。插件不使用数据库，只在 `~/.dsh/dsh-desktop-pilot/` 保存 `settings.json` 与 `usage.json` 两个本地 JSON；无从远程加载代码，没有 `eval`、没有 CDN、没有第三方 npm 依赖。

## 隐私数据流

| 数据 | 去向 | 保留 |
|---|---|---|
| Planner 每一轮发送给模型的当前显示器 JPEG | 当前 DSH 默认视觉模型（`ctx.llm.stream`） | 作为 DSH 附件持久保存，不自动删除 |
| 连续帧环形缓冲 | 仅 Host 进程内存 | 随运行结束释放；只保留最近 4 帧 |
| 麦克风 PCM 分片（持续聆听/按住说话） | Native Live 且 Realtime 已连接时直接进入 Realtime；否则 Host 内存 → DSH `speechToText` 或未来 STT provider（batch 在整段结束时组 WAV） | 插件不落盘保存音频；由语音 provider 的保留策略决定 |
| Realtime 屏幕帧与音频 | 连接时发送给选定的 Gemini Live 或 OpenAI Realtime；Provider 的服务器 VAD/工具调用会处理 | 不写 DSH 附件；保留策略由 provider 决定；输出音频可在客户端播放，但不落盘 |
| 指令、模型动作 JSON、HUD 状态、WebSocket 事件 | DSH Host 进程内存 + DSH 会话日志/附件存储 | 按 DSH 自身策略；插件状态随插件重载清空 |
| 输入的文字 | 模型；动作日志只显示字符数 | 同上 |
| 设置、隐私选项、显示器/急停键 | 本机 `~/.dsh/dsh-desktop-pilot/settings.json`（路径可用 `DSH_DESKTOP_PILOT_SETTINGS` 覆盖） | 不保存截图、音频或提示词 |
| Gemini / OpenAI API Key | 保存时提交到 DSH `credentials` 服务（不写设置文件）；读取时由 Host 发给对应 provider 的鉴权头 | 仅由 DSH 凭据服务/进程环境变量保存；本插件的设置页与 API 只显示是否已配置（configured）和脱敏提示 |
| 用量与估算花费 | 本机 `~/.dsh/dsh-desktop-pilot/usage.json`（`DSH_DESKTOP_PILOT_USAGE` 可覆盖）；只保存聚合后的 token/请求/时长/费用，不含内容 | 月度账本保留；由插件自身管理，不上传 |

## 开发与验证

```powershell
node --version        # 建议 20+（开发机 Node 24.22.3）
node --test test/protocol.test.js
node --test test/pilot.test.js
node --test test/client.test.js
node --test test/v2-streaming.test.js
node --test test/v2-actions.test.js
node --test test/v2-engine.test.js
node --test test/v2-m5.test.js
node --test test/v2-host.test.js
node --test test/v2-perception.test.js
node --test test/v2-ws.test.js
node --test test/v2-voice.test.js
node --test test/v2-voice-ws.test.js
node --test test/v2-voice-realtime.test.js
node --test test/v2-ws-client.test.js
node --test test/v2-realtime-providers.test.js
node --test test/v2-realtime-service.test.js
node --test test/v2-native.test.js
npm test
node scripts/helper-smoke.mjs   # 与真实 PowerShell 辅助进程的只读往返：ping/capture/watch/frame/poll
node scripts/m6-live-smoke.mjs  # 仓库内运行；仅在设置 GEMINI_API_KEY/OPENAI_API_KEY 后连接；不带 Key 时退出码 2
npm run check                   # 静态发布检查 + 全部测试
```

`scripts/m6-live-smoke.mjs` 只读取环境变量中的 Key，不接收命令行 Key、不打印 Key；它只发一轮文本，**不覆盖**音频、画面、服务端 VAD、工具调用、打断、重连、限流或费用。当前环境没有 Key，该脚本尚未对真实 provider 执行；它不能替代 M6 验收。

`npm test` 覆盖：v1 动作解析与几何校验、Host 状态机与错误路径、Client 模块加载/槽位注册/中英文渲染；v2 增量解析与 StreamGuard、流式先执行后收尾、换帧再规划、F9/停止/epoch、动作上限、usage；PerceptionHub 环形缓冲/引用计数与画面变化等待；WebSocket 握手与事件往返；M2 的媒体头/WAV、VAD 边界、DSH batch STT 适配、连续语音与按住说话、语音打断、无语音服务降级，以及经 `apply()` 的真实 WebSocket 二进制音频集成；M3 的自研 WebSocket 客户端（自定义头/二进制）、Gemini Live 与 OpenAI Realtime provider 的消息构造/事件归一化/重连与恢复、RealtimeService 的音频转发/帧泵/工具调用/打断/F9、VoiceBus 到 Realtime 的路由与停止清理；M4 的模式归一化、background/guide/dry-run 行为、覆盖层几何、物理输入中断、Realtime 工具模式与覆盖层事件；M5 的设置归一化与持久化/凭据读取与掩码、usage 估价与月度账本、L0–L3 风险与敏感应用、首次推流授权、确认后执行/拒绝后、会话限制、隐私遮罩、设置/凭据/usage Host 路由与 HUD 设置页渲染；**Native Live** 的 `brainMode`/`ttsEnabled` 默认值、Realtime `audio` 输出事件、Gemini/OpenAI 音频输出模态、HUD 音频回放源码，以及键入指令直连 Realtime/回退 DSH 模型的集成测试。真实 PowerShell 辅助进程通过 `scripts/helper-smoke.mjs` 做只读冒烟；M4/M5 的后台操作、覆盖层、穿透/焦点、敏感窗口阻断、密码框遮罩和 UIA 密码字段脱敏在受控测试窗口上手动执行，详见 [VALIDATION.md](VALIDATION.md)。

**验证记录**：2026-12-18 在 Windows、DSH Desktop `0.3.0-rc.4`、`a123api / deepseek-v4.1-flash-1214` 上，v0.1.0 的自动化检查 8 项 + 27 个测试全过；真实 DSH 中验证了 HUD 注册和渲染、对受控文本框的「截图 → 视觉模型 → 原生键入 → 复查 → 完成」闭环（6.636 秒、2 步）、停止路由与 F9 急停。2026-12-19 v2.0.0 M1：9 项包检查 + 48 个自动化测试全过；原生 helper 的连续抓屏 watcher 与帧输出已实测；v2 主机已加载（WS 路由 401）。2026-12-21 v2.0.0 M2：9 项包检查 + 57 个自动化测试全过。2026-12-21 v2.0.0 M3：9 项包检查 + 71 个自动化测试全过（Realtime WebSocket 客户端、Gemini/OpenAI provider、RealtimeService、VoiceBus→Realtime 路由）；**没有真实 Gemini/OpenAI Key，真实 API 联调留到 M6**。2026-12-22 v2.0.0 M4：9 项包检查 + 79 个自动化测试全过；原生 helper 在受控 WinForms 窗口上验证后台按钮/文本操作、透明覆盖层绘制与像素差、鼠标穿透、不抢焦点，以及真实物理鼠标移动触发 `userInput`；**没有真实 DSH HUD 端到端操作**。2026-12-22 v2.0.0 M5：9 项包检查 + 92 个自动化测试全过；原生 helper 验证敏感窗口阻断截图、密码框遮罩、UIA 密码字段 Name 脱敏；Host 已加载（状态/设置/usage 路由需鉴权），**真实 HUD 设置页表单交互、真实 DSH 凭据保存和真实 API 计费校准仍未验证（后者属于 M6）**。2026-12-23 Native Live：9 项包检查 + 98 个自动化测试全过（`brainMode` 默认值、键入指令直连 Realtime/回退 DSH 模型、Realtime 音频输出事件与客户端 WebAudio 回放源码、Gemini/OpenAI AUDIO 模态、`ttsEnabled`）；**没有真实 Key，真实 API、浏览器实际播放、回声与打断闭环仍未验证**。完整记录、runId 与限制见 [VALIDATION.md](VALIDATION.md)。

## M6 真实 API 联调（未完成，2026-12-23）

- **状态：阻塞，不能宣称已支持。** 用户选择“暂时不提供 Key”，因此没有真实的 Gemini Live / OpenAI Realtime / STT 连接结果。未通过的供应商继续标为**未验证/实验**；M6 不能记为已完成。
- 已完成的可验证工作：对照 2026-12 官方文档复核模型名与费率（`gemini-live-1`、`gpt-realtime-2.1`；usage 费率与官方价目一致）；把 Gemini Live 的音频/屏幕帧消息从已弃用的 `realtimeInput.mediaChunks` 改为 `realtimeInput.audio` / `realtimeInput.video`，并用单元测试固定该消息形状。**这些改动尚未在真实 Gemini endpoint 上验证。**
- 新增 `scripts/m6-live-smoke.mjs`（在仓库内运行 `node scripts/m6-live-smoke.mjs`；该脚本不随 npm 包发布）：只在提供 `GEMINI_API_KEY` 或 `OPENAI_API_KEY` 时连接，执行一轮文本请求并打印 `READY/TEXT/USAGE`；没有 Key 时以退出码 2 结束，不联网。它是最小连通性冒烟，**不是** M6 的音频/画面/工具/打断/费用验收。
- 要完成 M6，仍需用户提供 Key 后逐项验证：鉴权、Gemini/OpenAI 音视频参数、服务端 VAD、act/say 工具调用（旧 Planner 路径为 act/task/say）、打断/取消、断线重连、错误/限流、usage 与账单，以及真实 STT。验证记录见 [VALIDATION.md](VALIDATION.md)。

## Native Live（代码已落地，2026-12-23；真实 API 未验证）

Native Live 是对原版 Skydive 最接近的一步：有 Realtime 时，**音频和画面直接进入实时模型，模型自己决定动作，不再先 ASR 再交给另一个 Planner**。

- 新增设置 `brainMode`（`native` 默认 / `planner`）与 `ttsEnabled`（默认 `true`）；支持环境变量 `DSH_DESKTOP_PILOT_BRAIN_MODE` 回退。
- `native` 且 Realtime 已连接时：麦克风 PCM 直送 Realtime；屏幕帧由 `PerceptionHub` 直送；工具只暴露 `act` / `say`，不再把任务转交 Planner；键入的 `input.text` 也直连 Realtime。
- 没有 Realtime 连接时：自动回退现有 STT/Planner 路径（当前环境无 DSH STT 时，语音按钮仍禁用，打字走 DSH 当前模型）。选择 `planner` 时不创建 Realtime 会话。
- Realtime 输出音频以 13 字节媒体头的二进制帧转发到客户端，HUD 用 WebAudio 播放；同时保留转写文本；`ttsEnabled=false` 时请求文本输出。音频不落盘。
- 仍未验证：真实 Gemini/OpenAI 的 AUDIO 模式与 `act`/`say` 工具、浏览器实际播放与回声、服务端 VAD 下的打断、重连和延迟。**不要把它当作已经可用；M6 仍是发布前验收门。**

## 已知限制 / 路线

- M1 是流式 Planner 路线：每轮仍是一次模型请求；不是连续视频或实时音频 token 输入。**M2** 连续语音代码已落地（当前环境无 DSH `speechToText`，真实语音尚未验证）；**M3** Realtime 后端代码已落地（Gemini Live / OpenAI Realtime，当前无真实 Key，尚未联调）；**M4** 虚拟光标、目标高亮/画圈/箭头、步骤徽标、答案卡与默认 background 已落地，但后台模式只保证单击左键，拖动/右键/双击和部分控件仍有限制；**M5** 设置页、L0–L3 风险/确认流、密码/敏感窗口遮罩、显示器选择和本地用量面板已落地，但真实账单校准、FastDecider 路由、STT 提供者切换、Key 测试连接和诊断导出仍待后续工作；**Native Live** 已落地默认语音大脑、键入直连、Realtime 音频回放代码，但没有真实 Key 验证。
- **M6 真实 API 联调（未完成）**：M2/M3 的外部 API 适配器目前仍只有 mock/fake 覆盖。已按当前文档修正 Gemini 的 `realtimeInput.audio/video` 消息并新增仓库内的 `scripts/m6-live-smoke.mjs`，但当前没有 Key，**尚未验证真实 Gemini Live / OpenAI Realtime**；音频、画面、工具调用、打断、重连、限流、usage 与费用都未校准。未通过 M6 的供应商不会标为“已支持”。**首批只验证 Gemini Live 与 OpenAI Realtime；Planner 走 DSH 默认模型，不承诺全量支持市面上所有大模型 Key。**
- 设置页中的 `deciderKind`、`sttKind` 当前只持久化/展示，尚未接入 FastDecider、STT 提供者切换；`ttsEnabled` 已接入 Realtime 音频输出开关；没有 Key 测试连接或诊断导出；`emergencyKey` 只影响设置页显示，helper 仍同时接受 F9 与 Esc×2 作为急停兜底。
- 显示器设置会传给 helper 的 watcher/截图；当前验证机只有一块显示器，真实多屏坐标与负坐标（左侧/上方副屏）尚未实测。
- 高风险确认目前经 HUD 的 `confirm.request` 完成；没有可确认的 UI 客户端时 L3 动作会被拒绝，不会超时自动执行。
- Planner 每轮送往模型的帧会作为附件持久保存，长期使用会增加 DSH 附件存储占用；连续帧环形缓冲和 Realtime 推流帧本身不写附件。
- 不包含自动更新、遥测、账号或云存储。
- 后续可做：更多等待/重试策略、UIA 控件树辅助定位、可配置步数、只读预览模式、按需清理自己创建的截图附件、多显示器支持。

## 许可与致谢

MIT License，见 [LICENSE](LICENSE)。为 DeepSeek Harness 构建；DSH 及其名称归其权利人所有。本项目与 OpenAI、DeepSeek 均无隶属或背书关系。
