<p align="center">
  <a href="https://github.com/user-attachments/assets/15dba4bd-09f7-4431-8a3d-8ee101220ffe"><img src="https://raw.githubusercontent.com/linkpain/dsh-desktop-pilot/main/docs/images/desktop-pilot-2.5.2-video.png" alt="播放 Desktop Pilot 2.5.2 中文宣传片，时长 48 秒" width="800"></a>
</p>
<p align="center">
  <a href="https://github.com/user-attachments/assets/15dba4bd-09f7-4431-8a3d-8ee101220ffe"><strong>▶ 播放宣传片 · 48 秒 · 中文配音及字幕</strong></a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/download/v2.5.2/Desktop-Pilot-2.5.2-CN.mp4">下载 1080p 原片</a>
</p>

<h1 align="center">Desktop Pilot</h1>

<p align="center"><strong>让你选的视觉模型看懂 Windows 桌面。它可以指给你看，也可以在你监督下操作。</strong></p>
<p align="center">
  <a href="https://www.npmjs.com/package/dsh-desktop-pilot"><img alt="npm 版本" src="https://img.shields.io/npm/v/dsh-desktop-pilot?color=235bc7&amp;label=npm"></a>
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v3.1.4"><img alt="Windows x64 独立版" src="https://img.shields.io/badge/Windows_x64-3.1.4-176b60"></a>
  <a href="https://github.com/linkpain/dsh-desktop-pilot/blob/main/LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-344763"></a>
</p>
<p align="center">
  <a href="https://github.com/linkpain/dsh-desktop-pilot/blob/main/README.en.md">English</a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v3.1.4">DSH 插件</a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v3.1.4/DesktopPilot-3.1.4-win-x64.exe">下载 Windows EXE</a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/issues">反馈问题</a>
</p>

**v3.1.4 · 配置升级与本机诊断**　旧配置在保存时升级。检测到新版格式或 JSON 损坏时阻止覆盖。设置页新增本机配置摘要和手动更新指引，摘要不含地址参数、密钥或任务内容。

**Desktop Pilot 是我受 Skydive 启发，独立开发的开源 Windows 桌面助手。** 遇到不熟悉的软件，你可以直接问「下一步点哪里？」它会根据你授权共享的画面，标出该点击的位置。你可以自己操作，也可以让它在你监督下执行，随时按 F9 停止。

> **试试这条指令**　选择到店自提，开启取书提醒，打开订单预览后停下。

![本地练习页与 DSH 的只指引模式。右侧面板正在指导用户勾选取书提醒。](https://raw.githubusercontent.com/linkpain/dsh-desktop-pilot/v3.1.4/docs/images/guide.png)

*图为 2.3.1 插件界面与模拟任务。你可以用同一张[书店练习页](https://github.com/linkpain/dsh-desktop-pilot/blob/v3.1.4/docs/demo.html)试自己的模型。*

## 先选一个版本

| | DSH 插件 | Windows 独立版 |
| --- | --- | --- |
| 适合你，如果 | 已用 DeepSeek Harness，想复用现有模型 | 想直接运行 EXE，自己配置模型接口 |
| 模型来源 | DSH 默认模型、已注册的服务商与模型、自定义接口 | 自定义接口或本机模型服务 |
| 输入方式 | 文字、DSH 语音识别或实时语音服务 | 文字、Windows 本机听写与朗读 |
| 获取方式 | [npm 包](https://www.npmjs.com/package/dsh-desktop-pilot/v/3.1.4) · [插件源码 ZIP](https://github.com/linkpain/dsh-desktop-pilot/archive/refs/tags/v3.1.4.zip) | [EXE 与 SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v3.1.4) · [独立版指南](https://github.com/linkpain/dsh-desktop-pilot/tree/standalone) |

两个版本共用桌面控制引擎。独立版是未签名的 Windows x64 便携程序，无需安装 DSH 或 Node.js。模型服务可能计费。

## 第一次使用

1. **启用插件。** 在 Windows 版 DSH 的插件管理中安装并启用 `dsh-desktop-pilot`。也可以解压上面的源码 ZIP，选择含 `package.json` 和 `cordis.patch.yml` 的目录作为本地插件加载。更新后重载插件并刷新 DSH 界面。
2. **选模型。** 打开「设置 → Desktop Pilot」，在「模型与密钥 → DSH 规划模型」按名称、ID 或服务商搜索。点击「测试 DSH 模型看图能力」。测试只发送随机色块图，可能消耗积分。
3. **选屏幕和模式。** 第一次建议把「语音决策路径」设为 Planner，「默认执行模式」设为「只指引」。选择要共享的显示器并保存设置。先关闭敏感窗口。
4. **试一遍。** 下载并打开[练习页 HTML](https://github.com/linkpain/dsh-desktop-pilot/raw/refs/tags/v3.1.4/docs/demo.html)，让它在所选屏幕上可见。在 DSH 点击可拖动的「开始」，输入上面的指令，确认共享范围。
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

## 3.0 桌面协作

| 想做的事 | 使用方式 |
| --- | --- |
| 让助手指路 | 选择「只指引」，启用控件定位辅助。可识别的控件移动时，标记会跟随位置。窗口、弹窗或控件身份变化后请重新观察。 |
| 填写普通输入框 | 选择「极速」和「后台」。如果模型连续给出选框和输入，只有虚拟选框和控件复核都成功才会继续写入。请先用练习页测试。 |
| 说话时提前指位置 | 插件用 Native Live，独立版在暂停任务时听写。试说「先标出右上角，然后……」。识别服务必须能返回中间转写。提前执行只限四角和中央的标记。 |
| 修改正在执行的要求 | 在规划模式中说「先停一下，把任务改成核对金额」。核对替换草稿，再手动继续。F9 可以急停。 |
| 了解耗时 | 首段耗时从发起模型请求开始。首次操作从任务开始或恢复计时，包含授权和模型等待，直到第一个有效桌面操作成功返回。 |
| 在插件和 EXE 之间切换 | 两端升级到 3.0.5 或更高版本后，先结束另一端的共享，释放控制权，再开始任务。 |

**关于截图**　目标帧率为 0 时，原生采集会在空闲时减少整屏刷新，改用指针附近的小块画面检查变化。局部画面只用于本机比较。需要模型看屏时仍可能发送所选显示器的完整画面。请先关闭无关敏感窗口。

[查看测试结果和已知限制](VALIDATION.md) · [阅读版本路线图](docs/ROADMAP.zh.md)

## 模型策略与预算

单模型用户保留「标准」，其余模型 ID 留空即可。多模型配置仅用于 **Planner**。先用随机色块测试看图能力，通过后再把模型 ID 填入对应角色。每次手动测试都可能消耗额度。设置页只比较当前接口上最近测试通过的结果，耗时不代表长期性能。

| 规划策略 | 适用任务 | 模型选择 |
| --- | --- | --- |
| 标准 | 单模型使用 | 主模型规划，已有的只读检查可交给复核模型 |
| 自动 | 查标题、读编号 | 短查询首轮优先快速模型，多步任务使用主模型 |
| 极速 | 需要尽快得到第一步 | 普通新任务首轮优先快速模型，缩短画面等待 |
| 经济 | 简单操作与等待 | 尽量使用快速模型，连续等待且画面未变时停止重复推理 |
| 精准 | 需要第二个模型检查结果 | 主模型提出完成后重新看屏，复核模型只能给出结果或询问用户 |

**同一接口内分工。** 快速、复核、备用模型都要支持图片，沿用主模型的服务商、协议和凭据。精准策略要求复核模型 ID 与主模型、备用模型不同。不同 ID 也可能指向同一底层模型。备用模型仅处理部分临时故障，认证失败和明确的余额不足不会自动切换。确认看屏前请核对所有接收方。

**仅本机接口。** 选择 Ollama 或 LM Studio 预设，获取模型列表，选择已安装的视觉模型，启用本机限制。默认使用回环地址上的兼容接口，不能自动转到其他服务商。插件须使用 Planner 和自定义接口，本机限制会停用插件语音输入。独立版的 Windows 本地听写仍可使用。本机服务是否转发数据取决于它自身的设置。

**任务预算。** 请求上限包含重试、复核和同一任务的后续阶段，暂停继续不会重置。Token 和费用阈值在下一次请求前检查，最后一次响应可能超额。费用使用自填的统一费率。例如输入每百万 Token 估价 500 分，累计 20,000 Token 时显示约 10 分。未报告完整用量时，开启 Token 或费用限制会阻止后续请求。不同服务的积分、图片和缓存价格可能不同，请以服务商账单为准。

## 语音与打断

| 你想做什么 | 操作 | 接下来会怎样 |
| --- | --- | --- |
| 让实时模型先别说了 | 在 Native Live 中插话，或点「打断回复」 | 停止当前播报，放弃这轮待执行的动作。麦克风和屏幕共享状态不变，已暂停的操作仍保持暂停。 |
| 改用英文发指令 | 在 DSH 语音识别面板关麦，切换「识别语言」 | 下次开麦会使用中文、English 或跟随界面。识别服务需要支持所选语言。 |
| 在独立版临时改目标 | 在浮窗点「打断并听写」，说「改为，只核对总价」 | 先请求暂停，再听一句。核对文字后手动继续。没听清时只显示候选，可重试或打字。 |

![独立版运行中的打断并听写入口](https://raw.githubusercontent.com/linkpain/dsh-desktop-pilot/standalone-v3.1.4/standalone/images/interrupt.png)

### 先看文字，再决定是否执行

1. 在 DSH 中选择 **Planner** 并接入语音识别。右键点击悬浮入口，或按住 Shift 点击，可以先打开面板，麦克风保持关闭。
2. 勾选「**语音先看文字再执行**」，再按住说话或开始聆听。空闲时说出的指令会生成新任务草稿。检查内容，点「使用草稿」，修改后手动发送。手动输入前可以撤销。默认仍沿用直接下达语音指令的方式。
3. 如果识别时间过长，点「取消识别并关麦」。DSH 单次录音超过 120 秒或转写等待超过 45 秒，会丢弃这条指令，避免执行不完整的要求。按住说话期间，触控取消或指针捕获中断会放弃本次录音。切换预览选项也会关闭麦克风。

预览选项保存在本机。语音仍由配置的识别服务转写，草稿只发回开麦的窗口。提交前，草稿本身不会启动看屏或模型规划。**Native Live** 会把音频发到实时模型，使用独立的控制方式。

### 边说边改

例如先说「等一下，改成只看今天的订单」，暂停后再说「再加一条，按时间排序」。两句会合在同一份草稿里。点「撤销末句」可以去掉最后一句。普通补充或替换可以点「按此草稿继续」，交接说明仍需单独核对。手写文字不会被听写覆盖。

**关麦后播报**　如果 DSH 提供本地语音，可勾选「本机播报进度和结束状态」。每执行三步并进入检查时播报一次，完成或出错也会提醒。不会读屏幕原文。打开麦克风会停止播报。Native Live 的语音回复由实时服务单独处理。

**连接卡顿**　待发送音频积压超过约两秒或播放队列异常增长时，插件关闭麦克风和播报。请先检查当前任务，需要暂停操作时点「暂停」，紧急情况按 F9。

### 修改正在执行的任务

例如，让助手打开订单预览时，你想先核对金额。在 **Planner** 模式接入 DSH 语音识别，打开持续聆听或按住说话，说「**补充，先核对总价，停在预览页**」。检测到插话时，助手会先请求暂停当前操作。等草稿出现，点「使用草稿」，核对文字后再点「改后继续」。

| 想做什么 | 可以这样说 | 接下来会发生什么 |
| --- | --- | --- |
| 补充条件 | 补充，只看总价 | 保留原目标，追加要求 |
| 更换目标 | 改为，告诉我取书地点 | 草稿将替换当前目标 |
| 告知手动操作 | 交接，我已经选好门店 | 继续前重新看屏核对 |
| 暂停或停止 | 暂停 / 停止任务 | 暂停后手动继续，停止会结束任务 |

未开启预览时，空闲状态的 DSH 语音识别可以直接提交新指令。运行中识别到的「继续」不会替你确认。已经发出的操作可能生效，遇到写入状态不明请先核实。没有语音服务时直接打字。

**Native Live** 使用单独配置的实时模型和持续聆听。需要按住说话时，选择 Planner 和 DSH 语音识别。打断后，新的对话轮次仍可执行操作。若想暂停操作，请点「暂停」，要结束共享请点「停止」。**Windows 独立版** 可用本机听写和朗读，详见[语音使用指南](https://github.com/linkpain/dsh-desktop-pilot/blob/standalone-v3.1.4/README.md)。

**独立版语音修订示例**

![Windows 独立版中核对补充要求，可以撤销听写或改后继续](https://raw.githubusercontent.com/linkpain/dsh-desktop-pilot/standalone-v3.1.4/standalone/images/voice-draft.png)

[查看 3.1.4 语音测试记录](https://github.com/linkpain/dsh-desktop-pilot/blob/v3.1.4/VALIDATION.md) · 口令和自由听写都可能出错。紧急情况请按 F9。

## 连续任务与人工接管

**2.4.12 历史试跑**　全轮共发起 106 次 DSH 推理，完成并通过 26/32 组任务。其中 2.4.12 候选代码通过 16/21 组，共用 78 次推理。跨应用完整核验在插件引擎上为 0/4，在独立版引擎上为 4/4，建议手动复核文件操作。[查看按场景拆分的结果、失败样本与测试边界](https://github.com/linkpain/dsh-desktop-pilot/blob/main/VALIDATION.md)

**试一次分阶段任务**　打开记事本，输入一行测试文字。选中「分阶段」，把下面两行作为同一个任务发送。插件里按 Shift + Enter 换行，独立版按 Enter 换行。

```text
读取当前记事本的第一行，告诉我它写了什么。不要修改内容。
查看记事本当前窗口的标题，只回答文档名，不保存文件。
```

每次填写 2～5 个独立目标。第一段完成后，你可以核对结果、修改下一段目标或停止。点「继续」并再次确认共享后，下一段才会开始。所有阶段合计最多 30 轮推理、50 步操作。关闭进程会丢失暂停进度。

<details>
<summary>查看独立版分阶段浮窗与任务历史（2.4.12 EXE，演示数据）</summary>

![暂停时核对上一段结果和下一段目标](https://raw.githubusercontent.com/linkpain/dsh-desktop-pilot/standalone-v2.4.12/standalone/images/stages.png)

![任务历史与本机保存设置](https://raw.githubusercontent.com/linkpain/dsh-desktop-pilot/standalone-v2.4.12/standalone/images/archive.png)

</details>

| 想做什么 | 操作 |
| --- | --- |
| 回答模型的提问 | 选择「回答问题」，或在独立版勾选「回答上轮问题」，再补充细节。 |
| 追问刚才的结果 | 先查看将附带的摘要，选择「追问」，再输入问题，例如「上一个编号是什么？」。 |
| 修改正在执行的任务 | 点「暂停」→「编辑原目标」，改好后点「改后继续」。也可以直接输入完整新目标。留空点「继续」会沿用原目标。 |
| 只补充限制 | 暂停后选择「补充要求」，例如「只看标题，不打开文件」。原目标会保留。 |
| 我已做了一部分 | 暂停后选择「交接」，写下手动操作。再次授权后，助手比较前台窗口与画面，按原目标复核。 |
| 回看操作 | 打开「任务历史」查看动作时间线。能复用的简单目标可载入草稿，需手动启动。 |
| 换一件事 | 默认发送新任务，不带上文。点「清除记忆」可清空当前对话。没有存入记忆的结果也能清除。 |

**历史和记忆分开管理。** 历史保留最近 30 条，主要记录动作类别、时间和用量。默认只存在内存中。开启本地保存后，新记录以明文写入当前用户的配置目录，关闭时清除。时间线不保存截图、输入内容或模型回答。清除追问记忆不会删除单独保存的历史，反之亦然。

**追问会发送什么**　只有主动追问才会将最近三轮目标和回复摘要随新请求发送给同一模型。每段最多 360 个字符。摘要只保存在当前进程中。常见敏感字段会被过滤，仍请避免输入隐私信息。清除不会删除服务商的记录或 DSH 附件。

**遇到失败时**　对明确没有派发的三类后台控件错误，助手最多调整两次。如果同一画面重复失败或写入结果不确定，它会停下来让你核实。

[查看逐版变更](https://github.com/linkpain/dsh-desktop-pilot/blob/main/docs/ROADMAP.zh.md) · [阅读实机验收记录和限制](https://github.com/linkpain/dsh-desktop-pilot/blob/main/VALIDATION.md)

**改目标后会发生什么**　Planner 会丢弃旧计划、重新看屏，在输入前重新选定控件。已经执行的操作不会撤销，步数不会归零。若新目标需要打开应用，请重新点名。正在确认或只读复核时，请先处理提示。

**什么时候需要重新开始**　切换模型来源、执行模式或显示器后，即使切回原配置，也要新建任务。DSH 当前任务使用启动时的模型。宿主重启、默认模型或屏幕布局变化后，下一次共享需要重新授权。独立版更换接口密钥后，无法追问上个账号的对话。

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

### 云端规划与本机复核

设置里选择复核服务，填写支持看图的本机模型 ID，使用精准策略可强制独立复核。Ollama 使用 127.0.0.1 的 11434 端口，LM Studio 使用 1234，均需自行启动兼容接口且无需密钥。任务开始前分别核对主模型和本机接收方。拒绝任一请求会取消任务。仅回环限制不保证本机服务不会再转发数据。

### 更新与诊断

从[正式版本列表](https://github.com/linkpain/dsh-desktop-pilot/releases)选择对应渠道。插件在 DSH 中更新并重启，独立版退出旧进程后使用校验通过的 EXE。设置中的「更新与本机诊断」提供可复制的摘要。旧版无版本号配置在下次保存时升级。若提示版本不兼容，请备份原文件并改用匹配的版本，不要公开配置原文。
