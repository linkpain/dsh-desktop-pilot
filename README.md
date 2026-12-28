<p align="center">
  <a href="https://github.com/user-attachments/assets/15dba4bd-09f7-4431-8a3d-8ee101220ffe"><img src="https://raw.githubusercontent.com/linkpain/dsh-desktop-pilot/standalone/docs/images/desktop-pilot-2.5.2-video.png" alt="播放 Desktop Pilot 2.5.2 中文宣传片，时长 48 秒" width="800"></a>
</p>
<p align="center">
  <a href="https://github.com/user-attachments/assets/15dba4bd-09f7-4431-8a3d-8ee101220ffe"><strong>▶ 播放宣传片 · 48 秒 · 中文配音及字幕</strong></a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/download/v2.5.2/Desktop-Pilot-2.5.2-CN.mp4">下载 1080p 原片</a>
</p>

<h1 align="center">Desktop Pilot for Windows</h1>

<p align="center"><strong>打开一个 EXE，选好视觉模型，就能让它在桌面上指引你完成下一步。</strong></p>
<p align="center">
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.5.8/DesktopPilot-2.5.8-win-x64.exe"><strong>下载 2.5.8 · Windows x64</strong></a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.5.8">发布说明和校验文件</a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/tree/main">DSH 插件</a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/blob/main/README.en.md">English</a>
</p>

**v2.5.8 · 跨应用语音任务与长时稳定性**　新增模拟语音转写入口，覆盖记事本、文件资源管理器和表单验收。可在独立版源码运行 `./scripts/check-speech.ps1 -Wav sample.wav`，用自备录音离线自测。自动播报默认关闭。

**Desktop Pilot 是我受 Skydive 启发，独立开发的开源 Windows 桌面助手。** 遇到不熟悉的软件，你可以直接问「下一步点哪里？」它会根据你授权共享的画面，标出该点击的位置。按 F9 可以停止任务。

![Windows 版任务窗口，可输入指令、选择模式及共享屏幕](standalone/images/home.png)

这是 `standalone` 分支。Windows 独立版支持打字和本机听写，可以引导你操作，也可以在你监督下点击、滚动、输入并核对结果。无需安装 DSH、Node.js 或 npm。想复用 DSH 模型目录、账号凭据或语音服务，请使用 [DSH 插件](https://github.com/linkpain/dsh-desktop-pilot#readme)。

## 下载与校验

支持 Windows 10 / 11 x64，需要 .NET Framework 4.8 和 Windows PowerShell 5.1。2.5.8 是**未签名**的便携程序。请从本仓库的 [GitHub Release](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.5.8) 下载 EXE 和同名 `.sha256` 文件。在下载目录运行以下命令核对文件，值不一致时请勿运行。

```powershell
$file = 'DesktopPilot-2.5.8-win-x64.exe'
$expected = (Get-Content -LiteralPath "$file.sha256" -Raw).Split(' ')[0]
(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $expected
```

## 第一次运行

1. **连接模型。** 打开「模型设置」，选预设或自定义接口。填写服务商要求的 API Key，免鉴权的本机服务可留空。点击「获取模型」或手动填写模型 ID。
2. **测试看图。** 测试发送随机色块图，检查模型是否能读图并按要求返回 JSON，可能产生费用。服务只支持普通 JSON 时请关闭流式响应。
3. **选择模式和显示器。** 保存配置，回到任务页。按分辨率和缩放找到目标屏幕，第一次保留默认的「引导」模式。
4. **运行练习。** 下载并打开[书店练习页](https://github.com/linkpain/dsh-desktop-pilot/raw/refs/tags/standalone-v2.5.8/docs/demo.html)。输入下面的指令，按 Ctrl + Enter，核对浮窗里显示的模型接口与共享范围，再决定是否授权。

> 选择到店自提，开启取书提醒，打开订单预览后停下。

看到「到店自提 · 取书提醒已开启」就是练习的终点。示例页面只修改本地界面，不会下单或发消息。

<details>
<summary>查看模型配置界面与兼容协议</summary>

![模型配置窗口](standalone/images/models.png)

支持 Chat Completions、Responses、Claude Messages、Gemini GenerateContent。10 项接口预设包含 Ollama 和 LM Studio。本机模型同样需要支持图片输入。HTTP 仅允许回环地址。切换服务商前请检查地址，确认将截图发送到哪里。

</details>

## 四种操作方式

| 模式 | 你会看到什么 |
| --- | --- |
| 引导 | 标出目标。你操作后点「我已操作，复查」，模型重新看屏。 |
| 预览 | 只给下一步建议，不向桌面发送操作。 |
| 后台操作 | 使用 Windows UI Automation 或窗口消息。部分控件无法操作，快捷键仍可能进入前台窗口。 |
| 直接控制 | 使用真实鼠标和键盘，请全程监督。 |

## 2.5.8 · 打断并听写

1. 任务执行中，在监控浮窗点「**打断并听写**」。应用立即请求暂停，并开启一次听写。
2. 说「补充，先核对总价」或「改为，只看取书地点」。收到识别结果后自动关麦。等浮窗确认已暂停，再核对任务和草稿。
3. 听清后点「改后继续」。如果只显示候选，说明这句话没有被采用。点「重试听写」再说一遍，或直接打字。留空点「继续」会沿用原目标。

| 开始打断 | 等待任务暂停 |
| --- | --- |
| ![运行中点打断并听写](standalone/images/interrupt.png) | ![浮窗显示正在打断，等待暂停确认](standalone/images/interrupting.png) |

**没听清时**　候选只用于提示，不会写入任务或作为控制口令执行。已经发出的操作可能生效。需要急停时请直接按 **F9**。

![语音候选没有被采用，任务仍暂停，可重试听写](standalone/images/voice-retry.png)

### 连续补充与自动播报

任务暂停后，可以再次点「开启麦克风」，说「再加一条，按时间排序」。文字会追加到未手动修改的补充或替换草稿。点「撤销末句」可以保留之前的内容，点「改后继续」才会执行。首页听写满 90 秒没有收到新句子时会自动关麦并保留文字。

首页勾选「关麦时自动播报进度」后，每三步进入检查时、结束或出错时会听到简短提示。默认关闭，只读步数和状态。手动点「朗读结果」会读出结果正文。

### 用自己的录音自测

在独立版源码根目录打开 Windows PowerShell 5.1。先构建当前版本，或将同版 EXE 放入 `dist`，保留下载时的文件名。用自己的短录音替换 `sample.wav`，文件不超过 16 MB。此脚本只检查第一句，不开麦、不上传、不执行指令。

```powershell
.\scripts\check-speech.ps1 -Wav .\sample.wav -Language zh-CN
```

查看 `Transcript` 是否符合原意。若 `ReviewOnly` 为真，请重新录制或手动输入。置信度只用于识别筛选，不能代替人工授权。

### 本机听写、插话与朗读

听错一句，可以点「撤销末句」保留之前的文字。任务执行中，语音草稿会标明 **补充要求、替换目标或交接说明**。选择「撤销语音草稿」可以回到听写前的修订方式。手动编辑后，旧的撤销记录会失效，避免删掉新内容。

![首页听写任务草稿，支持逐句撤销](standalone/images/dictation.png)

- **开始任务前**　点「开始听写」，说出目标。文字会追加到任务框，核对后手动开始。应用启动时麦克风默认关闭。
- **执行中改要求**　在监控浮窗点「开启麦克风」。检测到说话会先请求暂停。说「补充，先核对总价」「改为，找取书地点」或「交接，我已经选好门店」。核对草稿和当前画面，再手动继续。已有手输内容会保留。
- **暂停和结束**　「暂停」保留可继续的任务，「停止任务」结束任务。「继续」不会代替手动确认。遇到写入状态不明，请先核实。需要立即停止时，使用浮窗的「停止」或 F9。
- **听取进度**　点「朗读进度」或「朗读结果」，最多朗读前 600 个字符。朗读会关闭听写，可点「停止朗读」或重新开启麦克风打断。朗读结束后麦克风保持关闭。

语音使用 Windows 本机识别器和语音包。检查系统语言包、默认录音设备与麦克风权限。如果本机识别器不可用，仍可输入文字。独立版不会将录音上传给模型。提交任务后，文字和已授权的屏幕画面会发到你配置的接口。需要云端实时语音时可以使用 DSH 插件。

| 开启麦克风 | 暂停后核对草稿 |
| --- | --- |
| ![正在聆听，显示暂停和停止按钮](standalone/images/listening.png) | ![检查新增要求后再继续](standalone/images/voice-draft.png) |

[查看本机语音测试记录](VALIDATION.md) · 本机识别表现取决于语音包和说话方式，紧急情况请按 F9。

## 连续任务与人工接管

**2.4.12 历史试跑**　全轮共发起 106 次 DSH 推理，完成并通过 26/32 组任务。其中 2.4.12 候选代码通过 16/21 组，共用 78 次推理。跨应用完整核验在插件引擎上为 0/4，在独立版引擎上为 4/4，建议手动复核文件操作。[查看按场景拆分的结果、失败样本与测试边界](https://github.com/linkpain/dsh-desktop-pilot/blob/main/VALIDATION.md)

**试一次分阶段任务**　打开记事本，输入一行测试文字。选中「分阶段」，把下面两行作为同一个任务发送。插件里按 Shift + Enter 换行，独立版按 Enter 换行。

```text
读取当前记事本的第一行，告诉我它写了什么。不要修改内容。
查看记事本当前窗口的标题，只回答文档名，不保存文件。
```

每次填写 2～5 个独立目标。第一段完成后，你可以核对结果、修改下一段目标或停止。点「继续」并再次确认共享后，下一段才会开始。所有阶段合计最多 30 轮推理、50 步操作。关闭进程会丢失暂停进度。

<details>
<summary>查看分阶段浮窗与任务历史（2.4.12 EXE，演示数据）</summary>

![暂停时核对上一段结果和下一段目标](standalone/images/stages.png)

![任务历史与本机保存设置](standalone/images/archive.png)

</details>

| 想做什么 | 操作 |
| --- | --- |
| 回答模型的提问 | 勾选「回答上轮问题」，再补充细节。 |
| 追问刚才的结果 | 先查看将附带的摘要，勾选「追问上次任务」，再输入问题，例如「上一个编号是什么？」。 |
| 修改正在执行的任务 | 点「暂停」→「编辑原目标」，改好后点「改后继续」。也可以直接输入完整新目标。留空点「继续」会沿用原目标。 |
| 只补充限制 | 暂停后选择「补充要求」，例如「只看标题，不打开文件」。原目标会保留。 |
| 我已做了一部分 | 暂停后选择「交接」，写下手动操作。再次授权后，助手比较前台窗口与画面，按原目标复核。 |
| 回看操作 | 打开「任务历史」查看动作时间线。能复用的简单目标可载入草稿，需手动启动。 |
| 换一件事 | 默认发送新任务，不带上文。点「清除记忆」可清空当前对话。没有存入记忆的结果也能清除。 |

**历史和记忆分开管理。** 历史保留最近 30 条，主要记录动作类别、时间和用量。默认只存在内存中。开启本地保存后，新记录以明文写入当前用户的配置目录，关闭时清除。时间线不保存截图、输入内容或模型回答。清除追问记忆不会删除单独保存的历史，反之亦然。

**追问会发送什么**　只有主动追问才会将最近三轮目标和回复摘要随新请求发送给同一模型。每段最多 360 个字符。摘要只保存在当前进程中。常见敏感字段会被过滤，仍请避免输入隐私信息。清除不会删除服务商的记录。

**遇到失败时**　对明确没有派发的三类后台控件错误，助手最多调整两次。如果同一画面重复失败或写入结果不确定，它会停下来让你核实。

[查看逐版变更](https://github.com/linkpain/dsh-desktop-pilot/blob/main/docs/ROADMAP.zh.md) · [阅读实机验收记录和限制](https://github.com/linkpain/dsh-desktop-pilot/blob/main/VALIDATION.md)

**改目标后会发生什么**　Planner 会丢弃旧计划、重新看屏，在输入前重新选定控件。已经执行的操作不会撤销，步数不会归零。若新目标需要打开应用，请重新点名。正在确认或只读复核时，请先处理提示。

**什么时候需要重新开始**　切换模型来源、执行模式或显示器后，即使切回原配置，也要新建任务。独立版每次任务都要确认共享范围。更换接口密钥后，无法追问上个账号的对话。

## 跨应用操作

- **一句话跨应用。** 例如「读出记事本里的票号，切换到文件资源管理器，选中同名文本文件，告诉我选中了哪一个。不要打开文件。」先让记事本和目标目录可见。模型可以传递简短编号，切换后重新看屏。
- **点名目标应用。** 支持记事本、文件资源管理器、Chrome、Edge、计算器和画图。可以启动或切到已有窗口，无法确定前台、发现多个候选或窗口在共享屏外时会请你介入。Windows 可能限制后台程序切前台。模型不能指定可执行文件路径或启动参数。
- **复杂网页与缩放。** 增加嵌套列表、弹窗和页面变化检查。屏幕布局或缩放变化使旧坐标失效。双屏混合 DPI 尚待实机验证。

选定支持后台输入的控件后，无需等光标移动就能继续。程序会检查弹窗身份和目标控件，避免点击背后的页面。后台输入会替换目标框里的完整内容。遇到结果不明的写入，程序会停下请你检查。已确认执行后发生临时断线时，程序优先复核新画面，避免重复提交。

## 共享范围与停止

- **按 F9 或点击「停止」** 可以结束任务。已执行的动作不会自动撤销。点击、输入、拖动和按键需逐步确认，滚动和移动可能直接执行。
- 每次任务和恢复均需确认看屏。引导与预览也会把指令和所选屏幕截图发送给配置的接口。请先关闭敏感窗口。密码遮罩可能遗漏自绘控件。
- 密钥默认仅供本次运行使用。勾选记住后，使用当前 Windows 用户的 DPAPI 加密保存。取消勾选并保存可移除密钥。配置位于 `%LOCALAPPDATA%\DesktopPilot\profile.json`。
- 运行组件按需解压到 `%LOCALAPPDATA%\DesktopPilot\runtime` 下的会话目录。读取临时截图后会删除文件。异常退出时可能有残留。

## 构建与验证

使用 [Node.js 24.19.0 官方 Windows x64 版本](https://nodejs.org/dist/v24.19.0/win-x64/node.exe) 构建。脚本核对 Node 和许可证文件的 SHA-256，首次构建需要联网获取许可证。其他版本的 Node 可通过 `-NodePath` 指定所需的 24.19.0 可执行文件。

```powershell
git clone --branch standalone https://github.com/linkpain/dsh-desktop-pilot.git
cd dsh-desktop-pilot
npm.cmd run check
.\standalone\build.ps1
$exe = Resolve-Path .\dist\DesktopPilot-2.5.8-win-x64.exe
(Start-Process -FilePath $exe -ArgumentList '--self-test' -Wait -PassThru -WindowStyle Hidden).ExitCode
```

两端源码使用同一 DSH 视觉模型验收。模型从记事本读出编号，决定何时切到资源管理器，测试程序只允许打开隔离目录。18 轮中 16 轮选对文件并通过系统复核。下载的 EXE 已单独离线自检，使用时需要自行配置模型接口。

自检退出码 0 表示资源解包、凭据保护、原生助手启动与拒绝看屏流程通过。自检不会采集桌面。真实视觉模型和混合 DPI 多屏的验收范围见[验证记录](VALIDATION.md)。

[双端路线图](docs/ROADMAP.zh.md) · [提交问题](https://github.com/linkpain/dsh-desktop-pilot/issues/new) · [MIT License](LICENSE)

如果这个工具帮到了你，欢迎在仓库右上角点一颗 **Star**。反馈时请带上应用名、模型、显示缩放和可复现的操作步骤，记得移除私人信息。
