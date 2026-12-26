<h1 align="center">Desktop Pilot</h1>

<p align="center"><strong>让你选的视觉模型看懂 Windows 桌面。它可以指给你看，也可以在你监督下操作。</strong></p>
<p align="center">
  <a href="https://www.npmjs.com/package/dsh-desktop-pilot"><img alt="npm 版本" src="https://img.shields.io/npm/v/dsh-desktop-pilot?color=235bc7&amp;label=npm"></a>
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.3"><img alt="Windows x64 独立版" src="https://img.shields.io/badge/Windows_x64-2.4.3-176b60"></a>
  <a href="https://github.com/linkpain/dsh-desktop-pilot/blob/main/LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-344763"></a>
</p>
<p align="center">
  <a href="https://github.com/linkpain/dsh-desktop-pilot/blob/main/README.en.md">English</a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.4.3">DSH 插件</a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.3/DesktopPilot-2.4.3-win-x64.exe">下载 Windows EXE</a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/issues">反馈问题</a>
</p>

**Desktop Pilot 是我受 Skydive 启发，独立开发的开源 Windows 桌面助手。** 遇到不熟悉的软件，你可以直接问「下一步点哪里？」它会根据你授权共享的画面，标出该点击的位置。你可以自己操作，也可以让它在你监督下执行，随时按 F9 停止。

> **试试这条指令**　选择到店自提，开启取书提醒，打开订单预览后停下。

![本地练习页与 DSH 的只指引模式。右侧面板正在指导用户勾选取书提醒。](https://raw.githubusercontent.com/linkpain/dsh-desktop-pilot/v2.4.3/docs/images/guide.png)

*图为 2.3.1 插件界面与模拟任务。你可以用同一张[书店练习页](https://github.com/linkpain/dsh-desktop-pilot/blob/v2.4.3/docs/demo.html)试自己的模型。*

## 先选一个版本

| | DSH 插件 | Windows 独立版 |
| --- | --- | --- |
| 适合你，如果 | 已用 DeepSeek Harness，想复用现有模型 | 想直接运行 EXE，自己配置模型接口 |
| 模型来源 | DSH 默认模型、已注册的服务商与模型、自定义接口 | 自定义接口或本机模型服务 |
| 输入方式 | 文字，也可接入语音服务 | 文字 |
| 获取方式 | [npm 包](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.4.3) · [插件源码 ZIP](https://github.com/linkpain/dsh-desktop-pilot/archive/refs/tags/v2.4.3.zip) | [EXE 与 SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.3) · [独立版指南](https://github.com/linkpain/dsh-desktop-pilot/tree/standalone) |

两个版本共用桌面控制引擎。独立版是未签名的 Windows x64 便携程序，无需安装 DSH 或 Node.js。模型服务可能计费。

## 第一次使用

1. **启用插件。** 在 Windows 版 DSH 的插件管理中安装并启用 `dsh-desktop-pilot`。也可以解压上面的源码 ZIP，选择含 `package.json` 和 `cordis.patch.yml` 的目录作为本地插件加载。更新后重载插件并刷新 DSH 界面。
2. **选模型。** 打开「设置 → Desktop Pilot」，在「模型与密钥 → DSH 规划模型」按名称、ID 或服务商搜索。点击「测试 DSH 模型看图能力」。测试只发送随机色块图，可能消耗积分。
3. **选屏幕和模式。** 第一次建议把「语音决策路径」设为 Planner，「默认执行模式」设为「只指引」。选择要共享的显示器并保存设置。先关闭敏感窗口。
4. **试一遍。** 下载并打开[练习页 HTML](https://github.com/linkpain/dsh-desktop-pilot/raw/refs/tags/v2.4.3/docs/demo.html)，让它在所选屏幕上可见。在 DSH 点击可拖动的「开始」，输入上面的指令，确认共享范围。
5. **检查结果。** 每完成一步，点击「我已操作，复查」。最终的订单预览应显示 **到店自提 · 取书提醒已开启**。练习页只在浏览器中更改示例数据，不会创建订单或发送提醒。

> [!IMPORTANT]
> **按 F9 或点击「停止」可以中止任务。** 已执行的动作不会自动撤销。即使只让模型指路，它也需要看到所选屏幕。先确认哪些内容会发送给模型。

## 你决定谁来操作

| 模式 | 实际行为 | 适合的任务 |
| --- | --- | --- |
| 只指引 | 标出下一步，等你操作后再看新画面 | 「教我找到表格的筛选入口」 |
| 只规划 | 给出操作建议，不发送键鼠输入 | 「先告诉我该从哪里开始」 |
| 后台（UIA） | 通过 Windows UI Automation 读写支持的控件 | 「把练习表单中的取书方式改为自提」 |
| 真实键鼠 | 使用系统鼠标和键盘，需要你全程监督 | 在无法使用后台控件的测试窗口中点击或拖动 |

插件默认使用后台模式。后台输入可能替换整个输入框，快捷键仍可能送到前台窗口。打开物理键鼠接管后，手动操作会让任务暂停。

## 2.4.3 · 继续聊，也能改目标

**暂停后编辑目标与重新定位**　暂停后点「编辑原目标」可直接修改原文，也可以另写完整目标。输入新目标后，浮窗和面板都按「改后继续」执行。后台输入框的旧引用会在暂停后失效，程序需要重新定位再输入。已执行动作仍保留防重复检查。

**任务记忆预览与清除**　在追问前点「查看摘要」，逐轮检查将发送的目标和回答。最多保留三轮，每段最多 360 个字符，省略部分会显示省略号。未写入记忆的敏感内容或失败记录，也可以用「清除本次结果」清掉。清除只影响本地会话。

**连续追问与澄清**　模型提问后，点「回答问题」或在独立版勾选「回答上轮问题」补充细节。明确追问可以回顾旧答案，仍须用当前画面核实新操作。追问在执行动作前遇到接口问题或未获共享授权时，可在原对话基础上重试。过期的追问草稿不会覆盖其他任务。

| 想做什么 | 操作 |
| --- | --- |
| 追问刚才的结果 | 任务结束或模型提问后，选择「追问」，再输入问题。例如「上一个编号是什么？」 |
| 改变正在做的事 | 先点「暂停」，写完整的新目标，再选「改后继续」。例如「只选中文件，别打开」。直接点「继续」沿用原目标。 |
| 换一件事 | 默认发送新任务，不附带上文。「清除记忆」会清除本次对话及当前结果。 |

追问只带最近三轮的目标和模型回答或问题，每段最多 360 个字符。它们只保存在当前进程内。追问会把这部分文字发送给原来的模型。切换模型、操作模式或显示器后请新建任务。应用需要在新目标里重新点名。常见密码和密钥字段会被过滤，仍请避免输入敏感内容。清除记忆不会删除模型服务商的记录或 DSH 附件。

修改目标会丢弃旧计划，重新看屏。已经执行的操作不会撤销，步数不会归零。正在确认或只能复核上一步时，请先处理提示。此功能适用于 Planner 文字任务。

## 跨应用操作

- **一句话跨应用。** 例如「读出记事本里的票号，切换到文件资源管理器，选中同名文本文件，告诉我选中了哪一个。不要打开文件。」先让记事本和目标目录可见。模型可以传递简短编号，切换后重新看屏。
- **点名目标应用。** 支持记事本、文件资源管理器、Chrome、Edge、计算器和画图。可以启动或切到已有窗口，无法确定前台、发现多个候选或窗口在共享屏外时会请你介入。Windows 可能限制后台程序切前台。模型不能指定可执行文件路径或启动参数。
- **复杂网页与缩放。** 增加嵌套列表、弹窗和页面变化检查。屏幕布局或缩放变化使旧坐标失效。双屏混合 DPI 尚待实机验证。

## 如何处理容易出错的步骤

- **列表滚错了地方。** 优先定位网页正文，沿控件树寻找最近的可滚动区域，并读回滚动位置。可以在设置中开启「Planner 控件定位辅助」。
- **点击前突然弹窗。** 检查目标是否属于当前弹窗。弹窗移动或替换后，原确认失效。自绘遮罩可能无法识别。
- **模型断线时，按钮可能已经点过。** 已执行的动作不会因临时断线直接重放。能复核时只读检查新画面，无法确认时交给你处理。
- **切屏后坐标偏移。** 按分辨率和缩放选择显示器。检测到所选屏幕布局变化时停止使用旧画面，避免把操作发到另一块屏幕。

## 模型与数据

**能选到模型，就能看屏吗？** DSH 目录显示已注册的模型，包括只支持文字和能力未知的模型。新增服务商后点击「刷新」。模型是否能用取决于图片输入、输出格式和账号权限。标为仅文字的模型须先通过看图测试。

**能接自己的 API 吗？** 可以。勾选「自定义视觉模型接口」，选择预设或填写地址，获取模型或手填 ID。支持 Chat Completions、Responses、Claude Messages 和 Gemini GenerateContent 四种接口。10 项预设包含 Ollama 和 LM Studio。本机服务也要加载支持图片的模型。

**截图会存在哪里？**

| 路径 | 屏幕与凭据 |
| --- | --- |
| DSH 规划模型 | 发给所选模型的截图会作为 DSH 附件保存。请按需要自行清理。模型可复用 DSH 凭据。 |
| 自定义接口 | 每个任务单独请求授权，截图直接发往指定接口。插件用 DSH 凭据服务保存密钥。 |
| 实时语音 | 接通后向所选实时服务发送音频和画面。暂停操作或静音期间仍可能共享画面，点「停止」结束会话。 |

没有可用语音服务时可直接打字。实时语音仍在验证中。密码框遮罩和敏感窗口拦截存在遗漏风险，请避开密码、支付和不可撤销的操作。[隐私与设置说明](https://github.com/linkpain/dsh-desktop-pilot/blob/main/docs/DETAIL.zh.md)

## 验证与开发

**2.3 系列真实模型试跑。** 模型在 18 次记事本到资源管理器任务中读对了全部随机编号，16 次正确选中文件并通过系统复核。模型决定何时切换，测试程序只允许它打开隔离目录。Chrome、Edge、WebView2 分别通过 17 项固定浏览器检查。这个结果不能推算任意网站或日常任务的成功率。[验证方法与限制](https://github.com/linkpain/dsh-desktop-pilot/blob/main/VALIDATION.md)

使用 Node.js 20 或更高版本。插件没有第三方 npm 运行时依赖。原生执行需要 Windows 和 Windows PowerShell 5.1。

```powershell
git clone https://github.com/linkpain/dsh-desktop-pilot.git
cd dsh-desktop-pilot
npm.cmd run check
```

[架构与动作协议](https://github.com/linkpain/dsh-desktop-pilot/blob/main/docs/ARCHITECTURE.zh.md) · [双端路线图](https://github.com/linkpain/dsh-desktop-pilot/blob/main/docs/ROADMAP.zh.md) · [发布记录](https://github.com/linkpain/dsh-desktop-pilot/releases)

## 帮我们找出下一处误点

欢迎提交一个可以复现的 [Issue](https://github.com/linkpain/dsh-desktop-pilot/issues/new)。请注明应用版本、显示缩放、执行模式、模型、复现指令和实际停在哪一步。请先去掉密钥、私人数据和未脱敏的截图。

如果 Desktop Pilot 帮你学会了一项操作，欢迎给[项目点一颗 Star](https://github.com/linkpain/dsh-desktop-pilot)。我们尤其想知道，你希望它下一步能在哪个 Windows 应用里帮上忙。

[MIT License](https://github.com/linkpain/dsh-desktop-pilot/blob/main/LICENSE) · © 2026 linkpain · 独立社区项目，与 DeepSeek 或 OpenAI 无隶属或背书关系。
