<h1 align="center">Desktop Pilot for Windows</h1>

<p align="center"><strong>打开一个 EXE，选好视觉模型，就能让它在桌面上指引你完成下一步。</strong></p>
<p align="center">
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.11/DesktopPilot-2.4.11-win-x64.exe"><strong>下载 2.4.11 · Windows x64</strong></a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.11">发布说明和校验文件</a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/tree/main">DSH 插件</a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/blob/main/README.en.md">English</a>
</p>

**Desktop Pilot 是我受 Skydive 启发，独立开发的开源 Windows 桌面助手。** 遇到不熟悉的软件，你可以直接问「下一步点哪里？」它会根据你授权共享的画面，标出该点击的位置。按 F9 可以停止任务。

![Windows 版任务窗口，可输入指令、选择模式及共享屏幕](standalone/images/home.png)

这是 `standalone` 分支。Windows 独立版接收文字指令，可以引导你操作，也可以在你监督下点击、滚动、输入并核对结果。无需安装 DSH、Node.js 或 npm。想复用 DSH 模型目录、账号凭据或语音服务，请使用 [DSH 插件](https://github.com/linkpain/dsh-desktop-pilot#readme)。

## 下载与校验

支持 Windows 10 / 11 x64，需要 .NET Framework 4.8 和 Windows PowerShell 5.1。2.4.11 是**未签名**的便携程序。请从本仓库的 [GitHub Release](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.11) 下载 EXE 和同名 `.sha256` 文件。在下载目录运行以下命令核对文件，值不一致时请勿运行。

```powershell
$file = 'DesktopPilot-2.4.11-win-x64.exe'
$expected = (Get-Content -LiteralPath "$file.sha256" -Raw).Split(' ')[0]
(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $expected
```

## 第一次运行

1. **连接模型。** 打开「模型设置」，选预设或自定义接口。填写服务商要求的 API Key，免鉴权的本机服务可留空。点击「获取模型」或手动填写模型 ID。
2. **测试看图。** 测试发送随机色块图，检查模型是否能读图并按要求返回 JSON，可能产生费用。服务只支持普通 JSON 时请关闭流式响应。
3. **选择模式和显示器。** 保存配置，回到任务页。按分辨率和缩放找到目标屏幕，第一次保留默认的「引导」模式。
4. **运行练习。** 下载并打开[书店练习页](https://github.com/linkpain/dsh-desktop-pilot/raw/refs/tags/standalone-v2.4.11/docs/demo.html)。输入下面的指令，按 Ctrl + Enter，核对浮窗里显示的模型接口与共享范围，再决定是否授权。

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

## 2.4.11 · 继续聊，也能改目标

**2.4.11 本机任务历史和时间线**　在任务历史中回看最近 30 条记录的动作类别和用量。少量简单目标可以载入新草稿，需手动开始。历史默认只在内存里，选择明文保存后仅写入后续记录，关闭时清空。

**2.4.10 手动接管后协作继续**　暂停时选择「交接」，说明你做了什么。确认共享后，助手会比对接管前后的画面和前台窗口，按原目标复核。交接说明不会追加到任务目标里。

**2.4.9 分阶段执行长任务**　选择分阶段任务，每行一个完整目标，共 2～5 行。每段完成后停下供你核实，继续时重新确认共享。阶段进度仅在当前进程保存，全程合计最多 30 轮、50 步。

**2.4.8 识别操作失败和重复循环**　对后台控件不支持操作、值不可写或滚动到边界，最多重新规划两次。遇到相同画面的重复操作会停止。已派发但结果不明的操作仍需人工核实。

**2.4.7 暂停后补充要求**　暂停时选择「补充要求」，只输入变化的部分。继续时按最新要求重新规划，保留已经执行的步骤和总预算。默认仍可替换整个目标。

**2.4.6 压缩摘要并保留任务线索**　最近三轮去重后按长度压缩，优先保留新一轮。长文中省略的短编号或文件名可在追问前检查，最多每轮两项。

**2.4.5 识别对话意图**　输入时在本机识别追问、回答、补充要求或新任务。需要上文时请主动选择追问。暂停后输入「取消任务」可直接结束该任务。

| 想做什么 | 操作 |
| --- | --- |
| 回答模型的提问 | 勾选「回答上轮问题」，再补充细节。 |
| 追问刚才的结果 | 先查看将附带的摘要，勾选「追问上次任务」，再输入问题，例如「上一个编号是什么？」。 |
| 修改正在执行的任务 | 点「暂停」→「编辑原目标」，改好后点「改后继续」。也可以直接输入完整新目标。留空点「继续」会沿用原目标。 |
| 换一件事 | 默认发送新任务，不带上文。点「清除记忆」可清空当前对话。没有存入记忆的结果也能清除。 |

**追问会发送什么**　只有主动追问才会将最近三轮目标和回复摘要随新请求发送给同一模型。每段最多 360 个字符。摘要只保存在当前进程中。常见敏感字段会被过滤，仍请避免输入隐私信息。清除不会删除服务商的记录。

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
$exe = Resolve-Path .\dist\DesktopPilot-2.4.11-win-x64.exe
(Start-Process -FilePath $exe -ArgumentList '--self-test' -Wait -PassThru -WindowStyle Hidden).ExitCode
```

两端源码使用同一 DSH 视觉模型验收。模型从记事本读出编号，决定何时切到资源管理器，测试程序只允许打开隔离目录。18 轮中 16 轮选对文件并通过系统复核。下载的 EXE 已单独离线自检，使用时需要自行配置模型接口。

自检退出码 0 表示资源解包、凭据保护、原生助手启动与拒绝看屏流程通过。自检不会采集桌面。真实视觉模型和混合 DPI 多屏的验收范围见[验证记录](VALIDATION.md)。

[双端路线图](docs/ROADMAP.zh.md) · [提交问题](https://github.com/linkpain/dsh-desktop-pilot/issues/new) · [MIT License](LICENSE)

如果这个工具帮到了你，欢迎在仓库右上角点一颗 **Star**。反馈时请带上应用名、模型、显示缩放和可复现的操作步骤，记得移除私人信息。
