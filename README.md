# Desktop Pilot · 语音看屏操控 for DeepSeek Harness

让 DSH 听你说一句，看一眼屏幕，再用鼠标和键盘一步步完成任务。

`dsh-desktop-pilot` 是一个面向 **Windows 桌面端 DeepSeek Harness（DSH）** 的独立社区插件。它采用「现有视觉模型 + 分段语音识别 + 按需截图 + 鼠标键盘操作」的务实路线：在 DSH 页面右下角提供一个可见的 HUD，说话或打字下指令，插件会截取当前屏幕交给已配置的 DSH 模型，由模型选择下一步操作并立即执行，然后再次看屏。

> **独立项目声明**：本项目与 OpenAI 无关，不是 Skydive 的移植、反向工程或官方产品。名字中的 Desktop Pilot 是本项目自己的命名。它也不承诺与实时音视频直驱的产品具有相同的延迟或体验。

## 当前状态（v0.1.1 · Windows MVP）

| 项目 | 状态 |
|---|---|
| 平台 | Windows 10/11；DSH Desktop `0.3.0-rc.4` |
| 屏幕输入 | 主屏幕截图，每一步自动重新看屏 |
| 语音输入 | 浏览器录音 → 16 kHz 单声道 PCM16 WAV → DSH 已配置的语音转文字服务；最长 30 秒 |
| 文字输入 | HUD 内文本框，可直接输入中文或英文指令 |
| 操控 | 鼠标移动/点击/双击/右键/拖动/滚轮，键盘输入与组合键 |
| 安全控制 | 显式点击开始录音；随时点「停止」；运行中可随时按 **F9** 急停；不可逆/敏感动作模型应停下来询问 |
| 兼容性 | 模型必须支持图片输入。没有配置语音服务时，仍可打字使用 |
| 实测状态 | 2026-12-18：27 项自动化测试通过；在真实 DSH 中验证了 HUD 加载、截图→视觉模型→原生输入闭环、停止与 F9 急停。**真实麦克风/语音转写尚未实测**，需重启 DSH 并配置官方语音 Provider 后再验证。详见 [VALIDATION.md](VALIDATION.md) |

**如实说明限制**：这是「一步一截图、一步一次模型推理」的 MVP。它不是 30 FPS 的连续视频流，也不是把麦克风原始音频直接喂给模型的实时多模态架构。每一步之间会有模型网络延迟与操作后的界面等待；适合「语音下达小任务，监督下完成多步操作」，不适合高速游戏、精细绘图或需要毫秒级反应的场景。

## 工作方式

1. 点击右下角 **Desktop Pilot** 胶囊展开 HUD。
2. 点击「开始说话」并授权麦克风，说完再点一次，或直接打字输入指令，例如「帮我打开显示设置」。
3. 插件在后台循环执行：
   - 抓取一张主屏幕截图（JPEG），作为 DSH 附件交给当前默认模型；
   - 模型只返回一个 JSON 动作，例如 `点击 (820, 460)`；
   - 原生 Windows 辅助进程真的移动鼠标/点击/输入；
   - 再抓下一张截图确认结果。单条指令最多 10 步。
4. 模型认为完成时给出简短总结；遇到密码、支付、删除、发送消息、安装、提权等敏感动作时，应返回 `ask_user` 停下来交给你决定。
5. 任何时刻：点击 HUD 里的红色 **停止**，或在桌面上按 **F9** 急停。已经执行的操作不会自动撤回。

除了说话和打字，HUD 会显示当前阶段、语音转写文本、最近执行的动作标签、模型名称和总结。**输入的文字不会出现在动作日志里**，只显示「输入 N 个字符」。被输入的文本仍会发送给你配置的模型。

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

坐标以主屏幕截图像素为准，原点在左上角；辅助进程已启用 DPI 感知，截图坐标与鼠标位置使用同一套物理像素。

## 安全与边界

- **不会偷听**：麦克风只在点击「开始说话」之后录制，再次点击或满 30 秒就停止并释放；不运行时不会录音。
- **只在本次指令内行动**：每条指令独立运行，最多 10 步；模型给出无效输出、模型请求失败、桌面操作失败都会立即结束并在 HUD 显示原因。
- **紧急停止**：后台每 150 ms 检查 F9 的物理按键状态；即使模型流式响应卡住，也会中止模型请求并忽略后续动作。输入长文本时也会检查 F9。每次运行开始时先清除此前的 F9 按键状态，再启用急停检查，避免上一轮残留状态让新指令刚启动就被取消。
- **显式指令才启动**：第一次看屏只在你提交文字或语音转写成功后发生；在空闲时不会自动看屏。
- **截图与隐私**：每一步截图会作为 **DSH 附件** 保存（`ctx.attachments.saveImage`），DSH 当前不会自动删除它们；它们可能在对话/附件目录中长期留存。截图会发送给当前 DSH 默认模型所连接的提供商；语音片段会发送给 DSH 当前配置的语音识别提供商。插件本身不额外上传到你未配置的服务器。不要在敏感屏幕（密码管理器、银行、私密消息）上启动任务。
- **不是安全沙箱**：插件通过本机辅助进程向 Windows 发送真实输入，当前没有审批弹窗拦截每一次点击；安全边界依赖模型遵守提示词（`ask_user`）以及你随时监督、及时停止。对高风险操作（付款、删除、外发消息、安装软件、修改系统设置），请自己确认后再执行。
- **仅主屏幕**：当前只捕获并操作主显示器；多显示器扩展设置暂不支持。
- **可能失败的应用**：提权窗口（UAC 安全桌面）、受 DRM 保护的画面、部分全屏独占/反作弊程序无法抓取或操作；管理员权限的窗口在你以普通权限运行 DSH 时会拒绝输入。
- **需要解锁并保持交互的桌面**：锁屏、远程桌面断开时截图会失败。
- **语音服务可选，需先在 DSH 配好**：本插件使用 DSH 已有的 `speechToText` 服务，不内置识别引擎。如果 DSH 没有可用的语音提供商，HUD 会显示语音不可用并提示改用打字。需要语音时，在 DSH 插件管理中安装并启用官方可选 Bundle `@deepseek-ai/dsh-experimental-voice-input-bundle`（安装后可能需要重启 DSH），再按 DSH 引导配置 DeepSeek 语音识别（账号/API Key）或准备本地 SenseVoice 模型。音频以 16 kHz 单声道 WAV 整段提交，不是流式识别。开发者环境在验证时没有启用该服务；之后安装官方 Bundle 时 DSH 提示需要重启，因此真实语音链路尚未实测，详见 [VALIDATION.md](VALIDATION.md)。

## 安装

要求：DSH Desktop 桌面版（本版本针对 `0.3.0-rc.4` 开发与测试）、Windows、可用的图像输入模型。

**npm（已发布）**：[dsh-desktop-pilot@0.1.1](https://www.npmjs.com/package/dsh-desktop-pilot/v/0.1.1)（`latest`）。在 DSH 插件管理中安装 `dsh-desktop-pilot` 并启用，DSH 页面右下角会出现 Desktop Pilot 胶囊（`shell.overlay` 插槽）。v0.1.1 相对 v0.1.0 仅更新版本号与发布后的安装说明，功能代码相同。

**本地 checkout（开发/内测）**：在 DSH 插件管理中把本项目目录 `dsh-desktop-pilot` 作为本地 bundle 安装并启用；或使用 DSH 提供的本地 bundle 安装入口。它是一个标准的 DSH bundle 包，包含 Host 入口、Client 入口、`cordis.patch.yml`、本地化与图标。

不需要 `npm install` 运行时依赖：宿主端只使用 Node 内置模块与 DSH 注入的服务；UI 端使用 DSH 浏览器模块表里的 React；原生辅助进程使用 Windows 自带的 PowerShell 5.1 与 .NET Framework 的 WinForms/GDI。

## 使用须知

- 当前模型来自 DSH 的默认模型选择（profile 的 `agent-default-model`）；本机开发环境为支持视觉的 `a123api / deepseek-v4.1-flash-1214`。如果切到不支持图片的模型，插件会在 HUD 报错；切回支持图片的模型再试。
- HUD 页面显示「模型 / provider」，方便确认当前用的是哪个模型。
- 指令最多 2000 字符，录音最长 30 秒；输入文字单次最多 2000 字符。
- 操作后的等待时间固定约 450 ms（模型可用 `wait` 主动再等）。慢网页可能需要模型多执行一次 `wait` 或再看一步。

## 架构

```
dsh-desktop-pilot/
├─ index.js                        Host 半部：LLM 循环、动作校验、HTTP 路由、F9 watchdog
├─ lib/protocol.js                 纯函数：提示词、动作白名单/几何校验、JSON 解析、标签
├─ lib/helper-client.js            常驻 PowerShell 辅助进程的 JSON-lines RPC 客户端
├─ native/DesktopPilotHelper.ps1   原生辅助：DPI 感知、主屏 JPEG 截图、SendInput/keybd_event 键鼠
├─ client.js                       Client 半部：shell.overlay HUD、WebAudio/MediaRecorder 录音、状态轮询
├─ locale/{en,zh}.json             插件元数据
├─ docs/DETAIL*.md                 插件管理器内展示的说明
├─ scripts/check-package.mjs       发布前静态检查
├─ VALIDATION.md                   实测环境、结果与未覆盖范围
└─ test/*.test.js                  Node 内置测试（协议 / Host 控制器 / Client 加载）
```

运行期链路：

```
HUD（浏览器/Electron 渲染进程）
  ├─ 麦克风录制 → PCM16 WAV 16kHz → POST /api/dsh-desktop-pilot/transcribe
  ├─ 文本或转写结果 → POST /api/dsh-desktop-pilot/command
  └─ 状态轮询 GET /api/dsh-desktop-pilot/status（运行时 500ms）
Host（插件 index.js）
  ├─ ctx.attachments.saveImage(截图) → ImageAttachmentRef
  ├─ ctx.llm.stream({ provider, model, system, messages:[文本+图片] }) → 解析 JSON 动作
  ├─ HelperClient → powershell.exe → DesktopPilotNative（截图/鼠标/键盘）
  └─ 每 150ms 通过 helper poll 检查 F9 → AbortController → 忽略后续动作
```

所有路由都是 `exact` 且 `auth: required`（DSH 桌面 Web 壳自带凭据），路径前缀为 `/api/dsh-desktop-pilot/`。插件没有自己的数据库，也无从远程加载代码；没有 `eval`、没有 CDN、没有第三方 npm 依赖。

## 隐私数据流

| 数据 | 去向 | 保留 |
|---|---|---|
| 每一步的主屏 JPEG 截图 | 当前 DSH 默认视觉模型（`ctx.llm.stream`） | 作为 DSH 附件持久保存，不自动删除 |
| 麦克风录音 WAV（≤30s） | DSH `speechToText` 已配置的提供商 | 由该语音服务决定；插件不落盘保存音频 |
| 指令、模型动作 JSON、HUD 状态 | DSH Host 进程内存 + DSH 会话日志/附件存储 | 按 DSH 自身策略；插件状态随插件重载清空 |
| 输入的文字 | 模型；动作日志只显示字符数 | 同上 |

## 开发与验证

```powershell
node --version        # 建议 20+（开发机 Node 24.19.0）
node --test test/protocol.test.js
node --test test/pilot.test.js
node --test test/client.test.js
npm test
node scripts/helper-smoke.mjs   # 与真实 PowerShell 辅助进程的只读往返：ping/capture/poll
npm run check                   # 静态发布检查 + 全部测试
```

`npm test` 覆盖：动作解析与几何校验、Host 状态机与错误路径（含 F9 中止挂起模型、停止按钮、STOP_PRESSED、无效 JSON、模型 error、ask_user、步骤上限、转写成功/失败）、Client 模块加载/槽位注册/中英文渲染。真实 PowerShell 辅助进程通过 `scripts/helper-smoke.mjs` 做只读冒烟；写操作（点击/输入）请只在你能看见并恢复的桌面环境运行测试。

**验证记录**：2026-12-18 在 Windows、DSH Desktop `0.3.0-rc.4`、`a123api / deepseek-v4.1-flash-1214` 上，自动化检查 8 项 + 27 个测试全过；真实 DSH 中验证了 HUD 注册和渲染、对受控文本框的「截图 → 视觉模型 → 原生键入 → 复查 → 完成」闭环（6.636 秒、2 步）、停止路由与 F9 急停。语音真实链路（麦克风采集、真实转写）当时因 DSH 语音服务未配置而未实测；受控验证只覆盖单窗口与 ASCII 键入。完整记录、runId 与限制见 [VALIDATION.md](VALIDATION.md)。这些实测基于功能代码相同的 v0.1.0；v0.1.1 仅更新版本号与发布说明。

## 已知限制 / 路线

- 不是连续视频流，也不是实时音频 token 输入；无法达到实时多模态产品的连续感知速度。需要更低延迟时应切换到流式多模态后端，而不是在这套截屏循环上过度优化。
- 仅主屏、单用户交互桌面；没有多屏/远程会话支持。
- 没有对单个点击的审批对话；依赖显式指令、提示词 `ask_user`、HUD、F9 和用户监督。
- 截图附件不会自动清理，长期使用会增加 DSH 附件存储占用（上游行为）。
- 不包含自动更新、遥测、账号或云存储。
- 后续可做：更多等待/重试策略、UIA 控件树辅助定位、可配置步数、只读预览模式、按需清理自己创建的截图附件、多显示器支持。

## 许可与致谢

MIT License，见 [LICENSE](LICENSE)。为 DeepSeek Harness 构建；DSH 及其名称归其权利人所有。本项目与 OpenAI、DeepSeek 均无隶属或背书关系。
