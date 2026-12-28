# Desktop Pilot 独立版验证记录

## 2.6.7 精准策略与独立结果复核

精准策略要求主模型和复核模型使用不同 ID。主模型提出完成后，复核模型重新看屏独立作答，不能点击或输入。证据不足时可请用户核实。备用模型不能替代精准复核。

双端自动化测试使用模拟接口。Windows x64 独立版执行离线自检与界面渲染检查。实际可用的模型、计费和速度取决于所选服务。

## 2.6.6 流式首段计时与极速响应

显示模型首段响应耗时。极速策略缩短画面等待时间，插件连续听写的收尾静音缩短到 420 毫秒。保留写后复核、显式停止和屏幕授权。

双端自动化测试使用模拟接口。Windows x64 独立版执行离线自检与界面渲染检查。实际可用的模型、计费和速度取决于所选服务。

## 2.6.5 任务用量与费用预算

可限制单次任务的请求次数、累计 Token 和估算费用，暂停后继续沿用。按自填统一费率估算，达到阈值后停止后续请求，最后一次响应可能超额；启用 Token 或费用限制时，缺失用量也会阻止下一次请求。

双端自动化测试使用模拟接口。Windows x64 独立版执行离线自检与界面渲染检查。实际可用的模型、计费和速度取决于所选服务。

## 2.6.4 静止画面检测与等待去重

经济策略下，连续等待时核对画面摘要和前台窗口。同一任务内可复用相同画面的 DSH 附件，连续两次等待仍无变化则停止推理并提示检查。操作后仍须采集新画面。

双端自动化测试使用模拟接口。Windows x64 独立版执行离线自检与界面渲染检查。实际可用的模型、计费和速度取决于所选服务。

## 2.6.3 备用模型与故障恢复

可指定一个同接口备用视觉模型。只在尚未执行本轮动作且服务暂时失败时切换，沿用现有重试上限。认证失败或明确的余额不足会停止。修改本机模式前须先结束静音或转写中的语音会话。

双端自动化测试使用模拟接口。Windows x64 独立版执行离线自检与界面渲染检查。实际可用的模型、计费和速度取决于所选服务。

## 2.6.2 本机接口锁与本地模型发现

启用本机接口锁后，Planner 只接受回环地址，插件禁用云端听写和实时语音。Ollama、LM Studio 的标准模型目录不可用时，可从默认本机端口读取原生目录。请确认本机服务不会自行转发请求。

双端自动化测试使用模拟接口。Windows x64 独立版执行离线自检与界面渲染检查。实际可用的模型、计费和速度取决于所选服务。

## 2.6.1 任务路由与快速模型

可选自动、极速、经济策略。自动策略仅将短查询交给同一接口的快速视觉模型。多步任务、追问、修订和异常重试优先使用主模型，实际路由会显示在任务面板。

双端自动化测试使用模拟接口。Windows x64 独立版执行离线自检与界面渲染检查。实际可用的模型、计费和速度取决于所选服务。

## 2.6.0 独立规划与复核模型

在 Planner 中可为只读复核指定独立视觉模型 ID。复用主模型的服务商、接口和密钥，留空沿用主模型。额外模型出现在看屏授权中，切换后清除旧任务上下文。

双端自动化测试使用模拟接口。Windows x64 独立版执行离线自检与界面渲染检查。实际可用的模型、计费和速度取决于所选服务。

## 2.5.8 跨应用语音任务与长时稳定性

新增模拟语音转写入口，覆盖记事本、文件资源管理器和表单验收。可在独立版源码运行 `./scripts/check-speech.ps1 -Wav sample.wav`，用自备录音离线自测。自动播报默认关闭。

本轮使用合成语音和模拟事件，未开启麦克风。真人口音、扬声器回声和实际云端语音延迟仍需实测。

双端源码在专用测试窗口中使用模拟转写与真实视觉模型，6 个场景样本全部通过，共 22 次 DSH 请求。插件新增语音积压保护，独立版首页 90 秒没有新句子会关麦并保留草稿。修复 Windows PowerShell 读取自备 WAV 的兼容问题。

| 测试场景 | 插件源码 | 独立版源码 | 判定依据 |
| --- | --- | --- | --- |
| 记事本到文件资源管理器 | 通过 | 通过 | 读出临时编号，切换应用，只选中匹配文件，核对系统选中项和模型回答 |
| 连续追问与修改目标 | 通过 | 通过 | 更换测试文本后正确复述旧编号，清除记忆，暂停后改为读取新编号 |
| 本地浏览器表单 | 通过 | 通过 | 输入正确编号，切换一次选项，预览一次，没有提交或越界操作 |

每端每个场景仅运行一次。使用 WorkBuddy Global 的 hy4.1-flash 和专用区域的合成数据。首句由测试程序直接送入 beginSpeech / finishSpeech，后续追问和修订调用任务接口。测试的是两个分支的引擎，未在打包后的 EXE 内连接 DSH，也没有采集真人语音。小样本不能估算实际用户任务成功率。

- **音频压力测试**　双端处理一小时等效的 16 kHz 模拟 PCM，每秒一个带噪声的信号，3600 次起止判定均符合预期。每个分包残留少于 10 毫秒。采用加速回放，未建立一小时的云端连接。
- **独立版**　模拟 500 次开启、取消和迟到回调。用合成的“暂停”验证 WAV 自测入口。中英文合成测试 76 条，未观察到控制误触发，2 条未命中并提供候选，未算通过。
- **本机复查**　在 Windows 源码根目录执行 `npm run check`。可用 `node scripts/accept-journey.mjs --calibrate-voice` 在专用记事本和资源管理器窗口运行离线校准。使用独立版录音自测时，请以 2.5.8 的脚本及 EXE 为准。

## 2.5.7 本机自动播报任务状态

可选关麦时每三步播报检查进度，任务结束或出错时提示查看结果。默认关闭，只播报固定状态与步数，不朗读屏幕原文。插件需要宿主提供系统本地语音。

本轮使用合成语音和模拟事件，未开启麦克风。真人口音、扬声器回声和实际云端语音延迟仍需实测。

## 2.5.6 用自然语言修改任务

支持“等一下，改成…”“再加一条…”“我已手动完成…”等说法。普通补充和替换可在核对后直接继续。交接仍需单独检查，语音不能代替授权。

本轮使用合成语音和模拟事件，未开启麦克风。真人口音、扬声器回声和实际云端语音延迟仍需实测。

## 2.5.5 连续语音补充与撤销

任务暂停后可分几次补充要求，撤销最后一句，核对后再继续。保留手工输入和交接说明。独立版每句单独开启听写，插件可使用连续收听。

本轮使用合成语音和模拟事件，未开启麦克风。真人口音、扬声器回声和实际云端语音延迟仍需实测。

## 2.5.4 实时插话与回声防护

插件对照近期播报波形过滤高度相似的回声，打断 5 秒无响应会断开语音。独立版切换到听写前为扬声器尾音留出 150 毫秒，等待期间仍可取消。建议佩戴耳机。

本轮使用合成语音和模拟事件，未开启麦克风。真人口音、扬声器回声和实际云端语音延迟仍需实测。

## 2.5.3 轻声识别与输入诊断

插件过滤低频干扰，提示弱信号和削波。独立版显示 Windows 的输入建议。可在独立版源码目录运行 `./scripts/check-speech.ps1 -Wav sample.wav` 离线检查自备普通话录音，只显示识别结果，不执行指令。

本轮使用合成语音和模拟事件，未开启麦克风。真人口音、扬声器回声和实际云端语音延迟仍需实测。

## 2.5.2 语音识别与实时打断

两端分别运行 `npm run check`。插件 327 项测试、独立版 333 项测试和各自 9 项包检查通过。Windows x64 正式构建通过版本、SHA-256、`--render-test` 和 `--self-test` 校验。

### 插件开口检测

在 Windows PowerShell 5.1 下，从仓库根目录运行 `./scripts/voice-benchmark.ps1`。用 Huihui、Zira、David 三个 Windows Desktop 语音在内存中合成 22 条中英文短句，并把同一组样本振幅降至 25% 重测。语音包不同，测试句数也会改变。

| 识别路径 | 原振幅检出 | 中位 / P90（毫秒） | 25% 振幅检出 | 中位 / P90（毫秒） |
| --- | --- | --- | --- | --- |
| 2.5.1 整包阈值模拟 | 22/22 | 158 / 233 | 17/22 | 289 / 1037 |
| 2.5.2 Native Live | 22/22 | 73 / 75 | 22/22 | 73.5 / 98 |
| 2.5.2 Planner | 22/22 | 94 / 99 | 22/22 | 94.5 / 203 |

- 16 kHz 单声道 PCM，前后分别补 500 和 750 毫秒静音。模拟 48 kHz 浏览器采集回调，旧版每 4096 个采样点回调一次，新版每 1024 个点一次。旧版以整包 RMS 达到 0.02 累积 120 毫秒为阈值，新版按 10 毫秒音频窗口分析。
- 延迟从首个 RMS ≥ 0.008 的 10 毫秒窗口起点计到检测出开口的回调末尾，只统计检出的样本。新版在两档音量下均未重复触发。这个测试只衡量开口检测，不包含麦克风硬件、转写、播放队列、网络或模型延迟。
- 自动化用例覆盖静态底噪、短促噪声、重复和乱序分片、过长录音、转写超时、取消、静音、窗口归属以及迟到的回复。模拟实时服务验证了暂停前后手动打断、OpenAI 回复完成确认与超时、Gemini 按调用编号撤销。打断不会撤销已发出的操作。

### Windows 本机口令

从独立版仓库构建后，运行 `./scripts/check-speech.ps1 -Extra -Verbose`。对同样三个系统语音测试 76 条合成短句。

| 检查项 | 结果 |
| --- | --- |
| 控制口令 | 12/13，两个英文语音的 `stop task` 均通过 |
| 修改方式前缀 | 8/9，仅检查修改方式，不计自由听写准确率 |
| 普通、否定及近音句 | 54/54 未误触发控制口令 |

Huihui 的「停止」和 David 的「handoff, I selected the store」只返回了待核对的候选，未计为成功。识别不确定时，候选不会触发动作或写入任务。请重试听写或手动编辑，紧急时直接按 **F9**。

本轮未采集真人录音，未使用实际麦克风、扬声器或云端语音服务。真实口音、背景人声、回声和端到端打断延迟仍待设备实测。下方记录仅对应历史版本。

## 2.5.1 语音预览与撤销

两端运行 `npm run check`，插件通过 313 项测试，独立版通过 319 项测试，另有各 9 项包检查。Windows x64 正式构建通过 `--render-test` 和 `--self-test`。

- **DSH Planner**　双窗口 WebSocket 测试使用合成 PCM 和模拟识别服务。持续聆听和按住说话都支持新任务预览，只有发起窗口收到预览草稿和转写。提交前没有模型调用或看屏。另测了取消触控、延迟识别、重复结果、手输保护、撤销和手动发送。
- **Native Live**　模拟响应覆盖暂停后旧音频和迟到动作、打断过程中已派发点击的复核以及未启用的工具调用。云端实际延迟和麦克风回声有待实测。
- **独立版**　模拟设备验证逐句撤销、改目标前核对修订方式、切页关麦、手动改写后旧回调失效，以及停止、审批和任务切换时的隔离。

### 本机语音抽查

在独立版仓库构建 EXE 后，使用 Windows PowerShell 5.1 x64 运行 `powershell.exe -NoProfile -File scripts/check-speech.ps1 -Verbose`。脚本调用构建中的识别规则，不连接外部模型。将系统合成短句经内存 WAV 交给本机识别器，两次运行的分组结果一致。

| Windows 声线 | 控制口令正确 | 修改前缀正确 | 普通句及否定句未触发口令 |
| --- | --- | --- | --- |
| Huihui 中文 | 4/5 | 3/3 | 12/12 |
| Zira 英文 | 4/4 | 3/3 | 12/12 |
| David 英文 | 3/4 | 2/3 | 12/12 |
| 合计 | 11/13 | 8/9 | 36/36 |

2.5.0 中未正确识别的英文 pause 和 continue 在两种英文声线下均通过。漏识别的样本为 Huihui 的「停止」和 David 的 “stop task”“handoff, I selected the store”。中文「停止任务」和「急停」在此组样本中通过。建议用 F9 或界面按钮急停。

修改前缀测试仅核对编辑方式，普通句和否定句仅核对有无误触发，均不代表全文识别正确。58 条样本是合成输入，未使用真人录音，不能代替真实麦克风、环境噪声或跨应用任务验证。

## 2.5.0 语音打断与任务交接

在 Windows x64 执行 `npm run check`，DSH 插件 302 项通过，独立版 308 项通过，另有两端各 9 项包检查。发布构建通过 `--render-test` 和 `--self-test`。

- DSH 以合成 PCM、模拟识别器和模拟模型验证 WebSocket 交互、持续聆听、按住说话、插话后丢弃迟到点击、取消、断线及旧会话隔离。实时服务使用模拟协议事件验证音频队列、工具调用和确认状态。
- Windows 独立版使用模拟设备检查听写、朗读、关麦、切页、旧回调、手输冲突和确认弹窗。监控浮窗收到插话后先暂停，检查草稿后手动继续。低置信度识别不会直接停止任务。
- 两端覆盖首帧上传中断、复核超时、任务暂停和迟到写入。测试脚本会中止超时批次并区分首帧准备、模型和结果读取异常。现有数据不足以判定 2.4.12 所有跨应用失败的具体原因。

### Windows 本机语音抽查

使用打包 EXE 中的识别规则，将本机 Microsoft 桌面语音合成的 23 条短句经内存 WAV 送到对应语言的 Windows 听写引擎。按组统计，短口令要求完全匹配且置信度至少为 0.45，修改要求只检查是否正确识别编辑方式。

| 样本 | 中文 | 英文 | 观察 |
| --- | --- | --- | --- |
| 控制口令 | 4/4 | 1/3 | 中文暂停、停止任务、急停、继续均正确。英文 stop 正确，pause 和 continue 未正确识别。 |
| 补充、替换、交接前缀 | 3/3 | 3/3 | 后续文字有误识别，仍需核对完整草稿。 |
| 普通句和否定句 | 7/7 | 3/3 | 未触发控制口令，包括「不要停止任务」及 “do not stop”。此项只统计误触发。 |

未采集用户语音，未连接付费模型或实时语音服务。以上样本不能代表真实口音、环境噪声、网络打断延迟或跨应用成功率。请保留 F9 和界面停止按钮作为手动急停方式。下方数据仅对应旧版本。

## 2.4.12 双端稳定性验收

全轮共发起 106 次 DSH 推理，完成并通过 26/32 组任务。其中 2.4.12 候选代码通过 16/21 组，共用 78 次推理。跨应用完整核验在插件引擎上为 0/4，在独立版引擎上为 4/4，建议手动复核文件操作。 每组任务都计入分母，包括推理前中断的任务。表格给出通过数与尝试数，带窗口的任务计时包含测试窗口的启动和关闭。样本来自同一台 Windows 电脑和同一个模型，不能代表任意网站、其他模型或日常任务。

### 真实模型与隔离测试区

使用 DSH 中的 WorkBuddy Global / hy4.1-flash，交替加载 main 和 standalone 的源码引擎。模型只接收合成图片或测试窗口内预先限定的区域。独立版引擎在这里借用了 DSH 测试适配器，不能据此断言已用打包 EXE 和独立商业接口完成端到端操作。

| 代码版本 | 场景 | 插件 | 独立版引擎 | 合计 | 请求 | 中位耗时 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 2.4.9 | 合成图片分阶段核验（2 段） | 1/1 | 1/1 | 2/2 | 4 | 7.0 秒 |
| 2.4.10 | 记事本 → 资源管理器 | 2/2 | 2/2 | 4/4 | 12 | 33.1 秒 |
| 2.4.11 | 跨轮对话、清除与修改 | 2/2 | 2/2 | 4/4 | 12 | 18.9 秒 |
| 2.4.11 | WebView2 本地表单 | 0/1 | — | 0/1 | 0 | 7.1 秒 |
| 2.4.12 | 跨轮对话、清除与修改 | 1/1 | 1/1 | 2/2 | 6 | 17.2 秒 |
| 2.4.12 | 记事本 → 资源管理器 | 0/4 | 4/4 | 4/8 | 22 | 59.4 秒 |
| 2.4.12 | WebView2 本地表单 | 3/4 | 3/3 | 6/7 | 30 | 35.3 秒 |
| 2.4.12 | 合成图片分阶段核验（5 段） | 2/2 | 2/2 | 4/4 | 20 | 20.1 秒 |

- 分阶段核验使用随机且互不相同的色条图。每段比对色序和累积请求，检查阶段间暂停和独立授权。测试程序自动回答合成数据的共享请求，其他动作全部拒绝。
- 跨应用任务核对记事本票号、专用文件夹实际选中项和点击次数。表单任务使用本地 WebView2 页面，检查收件人、勾选次数、预览、越界点击和提交计数。
- 连续对话用两个不同的合成票号，核对首次读取、追问引用、清除与暂停后改目标。
- 固定浏览器检查使用隔离的本地练习页面。首次 Chrome、Edge 各 17/17。首次 WebView2 的旧控件引用检查未通过，页面未记录误点。修改后，Chrome 和 Edge 各 17/17，WebView2 两次均为 17/17。三个环境都没有重复或越界点击。此项是脚本控制的浏览器检查，不计入模型任务。 两端另外用固定离线指令各完成一次记事本到资源管理器的校准，两次均正确选中目标、单击一次并返回准确编号。离线校准不计入真实模型成绩。

### 未通过的样本

- 2.4.11 main WebView2 本地表单，首轮未发出推理请求，未判定为模型错误。
- 2.4.12 main WebView2 本地表单，首轮未发出推理请求，未判定为模型错误。
- 2.4.12 main 记事本 → 资源管理器，执行中断，未获得完整核验结果。
- 2.4.12 main 记事本 → 资源管理器，文件已正确选中，但模型没有给出最终确认，按失败计。
- 2.4.12 main 记事本 → 资源管理器，文件已正确选中，但模型没有给出最终确认，按失败计。
- 2.4.12 main 记事本 → 资源管理器，首轮未发出推理请求，未判定为模型错误。

早期表单首轮中断未取得足以归因的证据。后续为 WebView2 验收工具增加了有限的初帧等待，仅对首次观察时的特定错误生效。不会重试界面操作或已发出的请求。

本轮按版本演进分批测试，2.4.12 包括调整前后的全部样本。跨应用测试以读取、打开隔离目录、单击正确文件和最终报告一致为合格条件。首次三组匹配测试都按插件、独立版引擎的顺序执行。最后一组改为独立版引擎先运行。两端都经过相同的适配器和受限窗口，样本小，无法归因于某个分支。针对 WebView2 旧引用检查，先等待测试页替换后的控件 ID 可见，再确认旧引用被拒绝。生产助手还会在按钮、链接、菜单项和列表项点击前再次定位，若身份变化立即停止。两个分支都用模拟控件验证了替换时拒绝派发和旧引用失效。独立版单步预览另有离线测试，验证分阶段时每段只预览一个提议，并在进入下一段前重新授权。

### 逐版自动检查

| 版本 | 插件 | 独立版 | Windows x64 EXE |
| --- | ---: | ---: | --- |
| 2.4.5 | 230/230 | 233/233 | 渲染与离线自检通过 |
| 2.4.6 | 239/239 | 242/242 | 渲染与离线自检通过 |
| 2.4.7 | 240/240 | 243/243 | 渲染与离线自检通过 |
| 2.4.8 | 252/252 | 255/255 | 渲染与离线自检通过 |
| 2.4.9 | 261/261 | 264/264 | 渲染与离线自检通过 |
| 2.4.10 | 262/262 | 265/265 | 渲染与离线自检通过 |
| 2.4.11 | 277/277 | 280/280 | 渲染与离线自检通过 |
| 2.4.12 | 279/279 | 284/284 | 渲染与离线自检通过 |

两端每版另有 9 项包检查。2.4.12 在一块 2560×1440、96 DPI 的实体显示器上复核原生标识。两端各通过 20 种模拟布局和 48 组混合 DPI 配对。双屏混合缩放仍待实机验证。

在仓库根目录执行 npm run check。单独执行 node --test test/accept-stages.test.js 可用离线模拟模型核验 2～5 段流程，以及重复旧答案时是否判错。真实模型测试使用带请求计数的本机适配器，自动测试不会触发真实模型付费。

## 2.4.11 本机任务历史和时间线

验证记录过滤、明文保存开关、删除与清除、仅载入新草稿及历史页面交互。两端均检查 npm run check、Windows x64 渲染与离线自检、包内容和校验值。该版本源码的真实模型补测单列于上方 2.4.12 汇总。

## 2.4.10 手动接管后协作继续

验证画面不变、内容变化、前台窗口切换、交接说明长度、重新授权及目标隔离。两端均检查 npm run check、Windows x64 渲染与离线自检、包内容和校验值。该版本源码的真实模型补测单列于上方 2.4.12 汇总。

## 2.4.9 分阶段执行长任务

验证阶段暂停、下一阶段目标隔离、总预算、单独授权、模型与屏幕变化失效。两端均检查 npm run check、Windows x64 渲染与离线自检、包内容和校验值。该版本源码的真实模型补测单列于上方 2.4.12 汇总。

## 2.4.8 识别操作失败和重复循环

验证替代控件、循环检测、同轮剩余动作丢弃，以及画面未变时拒绝误报完成。两端均检查 npm run check、Windows x64 渲染与离线自检、包内容和校验值。未新增付费模型请求，真实模型样本见 2.4.0。

## 2.4.7 暂停后补充要求

验证增量修改、空白和超长拒绝、旧计划丢弃、已执行步数保留与重新定位。两端均检查 npm run check、Windows x64 渲染与离线自检、包内容和校验值。未新增付费模型请求，真实模型样本见 2.4.0。

## 2.4.6 压缩摘要并保留任务线索

验证长文本、重复问答、敏感字段、三轮淘汰、Unicode 长度与跨应用编号提取。两端均检查 npm run check、Windows x64 渲染与离线自检、包内容和校验值。未新增付费模型请求，真实模型样本见 2.4.0。

## 2.4.5 识别对话意图

覆盖中英文意图、取消订单等易混指令，以及插件与共享规则的一致性。两端均检查 npm run check、Windows x64 渲染与离线自检、包内容和校验值。未新增付费模型请求，真实模型样本见 2.4.0。

## 2.4.4 隔离不同模型、屏幕和执行模式的任务

| 版本 | 插件自动化测试 | 独立版自动化测试 | Windows x64 |
| --- | ---: | ---: | --- |
| 2.4.1 | 216/216 | 218/218 | 渲染与离线自检通过 |
| 2.4.2 | 218/218 | 220/220 | 渲染与离线自检通过 |
| 2.4.3 | 223/223 | 225/225 | 渲染与离线自检通过 |
| 2.4.4 | 227/227 | 230/230 | 渲染与离线自检通过 |

每版两端另各有 9 项打包规则检查。2.4.4 在单屏 2560×1440、96 DPI 下复核了原生屏幕标识，两端均通过 20 种布局和 48 组混合 DPI 配对模拟。

离线回归覆盖模式切换后再切回、同名固定与默认路由、默认模型变化、同编号屏幕布局变化、密钥切换与写入期间的并发请求。显示器标识只供本机核对。双屏混合缩放仍待实机验收。两端均检查 npm run check、Windows x64 渲染与离线自检、包内容和校验值。未新增付费模型请求，真实模型样本见 2.4.0。

## 2.4.3 暂停后编辑目标与重新定位

模拟暂停后换焦点、重新选定同一个输入框、修改目标后只输入新值、重复点击拦截、复核阶段禁止改写，以及面板与浮窗发送相同目标。两端均检查 npm run check、Windows x64 渲染与离线自检、包内容和校验值。未新增付费模型请求，真实模型样本见 2.4.0。

## 2.4.2 任务记忆预览与清除

离线测试覆盖三轮上限、查看摘要的任务编号校验、预览副本隔离、过滤敏感信息和清除失败任务。两端均检查 npm run check、Windows x64 渲染与离线自检、包内容和校验值。未新增付费模型请求，真实模型样本见 2.4.0。

## 2.4.1 连续追问与澄清

离线模拟覆盖澄清、失败后追问、过期任务编号、追问草稿切换任务和新任务隔离。两端均检查 npm run check、Windows x64 渲染与离线自检、包内容和校验值。未新增付费模型请求，真实模型样本见 2.4.0。

## 2.4.0 连续任务首版（2026-12-25）

- 两端源码各跑一轮隔离的记事本任务，使用 workbuddy-global 的 hy4.1-flash。先读第一份合成文件的随机编号，切换到包含另一个编号的测试窗口，追问上一次读到的编号。然后清除记忆，启动并在首次推理前暂停新任务，替换目标，确认读取的是第二份文件中的编号。脚本控制测试窗口，两端都通过，分别调用 3 次。合计 6 次，加上前一批共 114 次。没有使用个人窗口。这个小样本验证流程，不能推算普遍成功率。
- 独立版源码通过测试适配器访问 DSH。下载版 EXE 需要另配接口。已构建 Windows x64，检查版本、SHA-256、主页、追问框、修改目标浮窗，离线运行自检并验证拒绝共享。未用打包 EXE 直接调用商业接口。
- 插件 214 项、独立版 216 项测试通过，两端各 9 项打包检查。覆盖任务 ID 失效、记忆上限、清除、模型与屏幕隔离、追问再次授权、丢弃旧目标、拦截旧焦点输入与只读复核不可改写。
- Windows 源码复测可运行 `node scripts/accept-workbuddy.mjs --live --provider workbuddy-global --model hy4.1-flash --scenario conversation --runs 1 --limit 5`。需要已登录的适配器，会发送合成测试区并可能扣费。双屏混合缩放仍待实机验证。

## 2.3.6 系列收尾（2026-12-25）

### 两端源码与真实模型

用 workbuddy-global 的 hy4.1-flash 调用 DSH 推理 **108 次**，包括失败和重试。分母包含发出首个请求前中止的任务。请求数按进入 llm.stream 计，无法从这里推断服务商内部重试或扣费。使用独立测试目录、合成编号与专用窗口截图。每个场景交替运行两条分支，独立版临时接入相同的 DSH 测试上下文。测试在 2.3.3 至 2.3.6 开发期间进行。下载版 EXE 的真实 API 仍待单独验收。

| 场景 | 插件核心 | 独立版核心 | 成功 / 尝试 | 调用 | 耗时中位数 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 记事本 → 资源管理器 | 8/9 | 8/9 | 16/18 | 54 | 52.2 秒 |
| WebView2 表单 → 预览 | 4/6 | 6/6 | 10/12 | 54 | 37.9 秒 |
| 合计 | 12/15 | 14/15 | 26/30 | 108 | 45.1 秒 |

- 文件任务给出单条包含操作协议提示的指令。模型在记事本读取随机编号，发出 open_app 并携带编号。测试适配器只打开隔离文件夹。模型在三个随机文件中选一个，随后读图回答。Windows 回读选择集，检查仅一次点击、唯一文件与回答均匹配。三个位置各测六次。两次在读取后中断，均未点击或报告完成。
- 表单要求输入编号、勾选、预览并停止，以 DOM 和答案共同核验。一次有预览却无完成回答，一次在首个请求前中断。前七次与文件批次部分重叠，后五次单独运行。所有回读均无提交或越界。未发现虚报完成。
- [去标识逐轮记录](https://github.com/linkpain/dsh-desktop-pilot/blob/v2.3.6/docs/acceptance-2.3.6.json) 中 stand 为独立版标记，charged 为请求次数，claimed 表示有完成回答，passed 表示通过独立复核。两个模板的结果仅代表本次样本，不能推算任意任务成功率。

### Windows 执行层

- Chrome、Edge、Edge WebView2 的本地页最终各 17/17。覆盖中文输入、勾选、双层弹窗、同名行重绘、过期引用拦截、滚至第 60 行。Edge 首次运行页曾阻止定位，延长等待并隔离首次运行流程后重测通过。这组检查使用固定动作。
- 系统计算器冷启动成功。曾把标题栏与内容宿主误判为弹窗，修复后单独复测了已在前台的计算器窗口身份。 顶层窗口与计算器子进程一起核对。Windows 拒绝切前台时仍需手动协助。
- 单屏 2560×1440、96 DPI。两端各通过 20 种坐标与遮罩布局和 48 组混合 DPI 配对模拟。**双屏不同缩放尚未实机验收**。
- npm run check 通过，插件 209 项、独立版 210 项，另各有 9 项打包规则检查。Windows x64 未签名 EXE 通过渲染与离线自检，文件版本和 SHA-256 已核对。

### 如何复测

在 Windows 源码目录分别执行以下命令。最后两条需要 DSH 与已登录的适配器，会把合成测试区发给指定模型并可能扣费。每条命令各有独立上限，运行时请避免干扰测试窗口。服务商拒绝或连续两次失败时会提前结束。

```powershell
node scripts/accept-journey.mjs --calibrate-journey
.\scripts\check-browser.ps1 -Browser Chrome
.\scripts\check-browser.ps1 -Browser Edge
.\scripts\check-browser.ps1 -Browser WebView2
.\scripts\check-native.ps1
node scripts/accept-workbuddy.mjs --live --provider workbuddy-global --model hy4.1-flash --scenario files --runs 3 --limit 12
node scripts/accept-workbuddy.mjs --live --provider workbuddy-global --model hy4.1-flash --scenario form --runs 2 --limit 12
```

## 2.3.2 正式版与跨应用验收（2026-12-25）

基于 2.3.1 开发。真实推理使用 2.3.2 开发阶段的源码。正式包另做离线验证。以下数字分别记录测试样本、推理调用和程序回读结果。每次调用按进入 DSH `llm.stream` 计数，包含报错与重试，目录查询单列。未统计服务商内部重试或实际计费。

### 真实视觉推理

本机 DSH 适配器与现有登录，测试使用隔离的 DSH 目录。总计 **14 次推理调用**。目录查询没有发起推理。

| 场景 | 服务商与模型 | 调用次数 | 观察结果 |
| --- | --- | ---: | --- |
| 合成 PNG 色块探针 | workbuddy / hy4.1-flash | 1 | 识别四个随机色块的顺序，返回有效 JSON，耗时约 2.7 秒 |
| 备用线路首轮 | workbuddy / hy4flash-free | 1 | AUTH，未执行桌面动作，该次尝试失败 |
| main · 记事本 | workbuddy-global / hy4.1-flash | 1 | 仅凭正文裁剪图读出 DP-2762，精确匹配 |
| main · Edge WebView2 | 同上 | 5 | 选输入框、写入、勾选、打开预览。DOM 回读 DP-2762，勾选和预览各一次，提交、取消和误点均为零 |
| main · 资源管理器 | 同上 | 2 | Shell 回读唯一选中项 DP-2762.txt，未打开文件 |
| standalone · 记事本和资源管理器 | 同上 | 4 | 读出 DP-3999，Shell 回读唯一选中项 DP-3999.txt。复核多一次请求，选择只执行一次 |

**覆盖范围**　完整三应用流程跑通一次，另一次双应用复测跑通。两次真实样本的目标文件都排在首行。样本量不足以估计通用任务成功率。接下来需增加非首行、相似文件名、滚动后定位、真实浏览器窗口切换和混合 DPI 双屏测试。

- 验收脚本负责创建测试页、切换应用阶段和传递已核对的编号。每段独立启动生产 Planner。模型负责读图、决定动作和报告结果。测试没有覆盖模型自主启动、切换应用或单条指令全程接管。
- 使用真实 Windows 记事本和文件资源管理器，网页运行于隔离的 Edge WebView2 本地表单。测试仅向模型提供核对过的正文区域、文件列表区域和专用测试页，未发送完整桌面。截图、坐标命中和当前窗口信息限于测试区，实际动作使用原生后台 UIA 目标校验与读回函数。无全局键鼠输入。
- 独立版由测试脚本向源码引擎注入 DSH 上下文。打包 EXE 仅做离线渲染与自检，未验证 EXE 直接使用 DSH。未复测已安装插件。真实推理后优化了后台输入框的等待逻辑，并收紧了测试校验条件。最终构建仅做离线回归，未再次调用模型。

### 离线回归

- 两端各 9 项包检查通过，插件 205 项、独立版 206 项自动化测试通过，无跳过。两个工作区各自跑通了固定动作的三应用校准。另一次校准选中末行。固定动作不计入视觉模型表现。
- Edge WebView2 100% 缩放执行层 13/13，通过输入、切换、弹窗开关和滚动检查，重复提交 0 次，弹窗外误点 0 次。
- Windows x64 正式版文件版本 2.3.2.0，产品版本 2.3.2。SHA-256 与生成的校验文件一致，`--render-test` 和 `--self-test` 退出码均为 0。

### 从源码复测

Windows 桌面环境，准备好记事本、资源管理器、Edge WebView2 和 Node.js。请保持资源管理器按单列显示三个文件，测试期间避免切换测试标签或改变显示缩放。首次准备 WebView2 测试 SDK 需要网络。

```powershell
npm.cmd run check
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/prepare-browser-test.ps1
node scripts/accept-live.mjs --offline
node scripts/accept-workbuddy.mjs --help
```

`--offline` 使用脚本生成固定动作，仍会打开和关闭专用的测试标签、网页与文件夹。测试文件保留在本地 `.tmp/pilot-accept-*`，不打包。

真实模式需要明确指定服务商、模型和每次运行的调用上限。会调用现有 DSH 登录的模型，可能消耗积分并创建附件。下例使用 DSH Desktop 默认安装布局和 WorkBuddy 适配器。该命令行入口整理自实测脚本，整理后仅检查了参数校验和离线路径。缺少指定型号会停止，不自动切换线路。

```powershell
node scripts/accept-workbuddy.mjs --live --provider workbuddy-global --model hy4.1-flash --limit 10
```

仅验证记事本和文件选择可加 `--files-only`。其他已接入 DSH 的服务商可在持有宿主上下文的测试环境中调用 `runAcceptance(ctx, { provider, model }, { limit: 10 })`。每次运行单独计数，跨次预算由调用方统一管理。

## Windows 独立版 2.3.1

- 通过 9 项包检查与 200 项自动化测试，无跳过。Windows x64 便携程序的文件版本为 2.3.1.0。离线渲染与自检均退出 0，覆盖原生助手启动、界面和拒绝共享流程。
- 浏览器与模拟显示器数据来自下方 2.3.0-dev.3 的原生执行层测试。2.3.1 沿用相同的原生助手，更新版本、文档和插件指引样式。
- 本次未向第三方模型发送个人桌面画面。未测量真实模型自主完成任务的成功率，仍需实机验证混合 DPI 双屏表现。

## Windows 独立版 2.3.0-dev.3（本地开发版）

9 项包检查与 200 项自动化测试通过，无跳过。EXE 自检和离线渲染均退出 0，覆盖解包、助手启动、模型表单、拒绝共享和停止。

### 浏览器原生执行层

在隔离的 Edge WebView2 窗口中运行本地表单。每轮三次中文输入、三次切换复选框、三次弹窗取消、三次弹窗确认，以及一次滚动到第 60 行并点击。用页面实际值和事件计数验收，并检查不可用控件、密码框与离屏行没有进入候选列表。

| 测试代码来源 | 网页缩放 | 通过 | 重复提交 | 弹窗外按钮误触 | 操作耗时 |
| --- | --- | --- | --- | --- | --- |
| main | 100% | 13/13 | 0 | 0 | 15.71 秒 |
| standalone | 125% | 13/13 | 0 | 0 | 15.66 秒 |
| standalone | 150% | 13/13 | 0 | 0 | 19.23 秒 |

两端使用相同的原生代码。初测时 UIA 走到文档根节点，滚动回报成功，列表实际停在第 1 行。修复后通过原始控件树定位滚动容器，按视口比例请求一次移动，再读回滚动方向。表中为修复后各档的整轮结果，耗时不含浏览器启动。

**适用范围**　使用固定步骤和合成数据。脚本以测试窗内的已知元素代替系统鼠标命中，实际调用 UIA 控件发现、身份核验、后台点击、输入和滚动。窗口变化、焦点跨屏、旧确认失效和只读复核分别使用模拟输入测试。未调用在线模型、抓取个人桌面或操作真实账号。39 项结果无法衡量模型自主完成任意网站任务的成功率。

### 屏幕与缩放

本机识别到一块 2560×1440、96 DPI 屏幕。坐标和遮罩脚本覆盖 100%、125%、150%、175%、200% 五档物理尺寸以及主屏、左、右、上方四种位置，20 组通过。网页缩放和 Windows 混合 DPI 是两类不同测试。双屏实机、热插拔和跨屏拖动仍待验收。

### 从源码复测

使用 Windows x64、Windows PowerShell 5.1 和 Edge WebView2 Runtime。首次准备脚本会从 NuGet 获取固定版本的测试 SDK 并核对 SHA-256。SDK 与测试页面均不进入发行包。每个工作目录可独立复测。

```powershell
npm.cmd run check
powershell.exe -NoProfile -File scripts/check-native.ps1
powershell.exe -NoProfile -MTA -File scripts/check-uia.ps1
powershell.exe -NoProfile -File scripts/prepare-browser-test.ps1
foreach ($zoom in 1, 1.25, 1.5) {
    powershell.exe -NoProfile -MTA -File scripts/check-browser.ps1 -Zoom $zoom
    if ($LASTEXITCODE -ne 0) { throw "Browser check failed at $zoom" }
}
```

## Windows 独立版 2.3.0-dev.2（本地开发版）

- 9 项包检查与 191 项自动化测试通过，无跳过。测试覆盖确认后刷新目标编号、后台输入、控件状态提示、目标替换、密码框和结果不确定时停止。Windows 工作进程沿用同一套控件核验，仍须单独配置模型。
- Windows PowerShell 运行 `scripts/check-uia.ps1`。在独立、不可见的 WPF 窗口上使用真实 UI Automation 模式，验证了中文输入、应用截断文本、只读框、密码框、输入目标替换、嵌套文字命中、越界拒绝、勾选与取消、单选、展开与收起、重复请求拦截。短暂匹配与延迟生效使用模拟状态序列验证。
- 测试用已知控件代替全局鼠标命中，没有截取用户桌面或调用在线模型。仍需验证浏览器、记事本、多屏缩放和真实模型下的整条任务。

## Windows 独立版 2.3.0-dev.1（本地开发版）

- 9 项包检查和 185 项自动化测试通过，无跳过。独立版额外通过工作进程测试，同一输入只确认一次、执行一次。Windows x64 便携程序通过离线渲染和自检，未采集真实桌面。
- 模拟控件覆盖重叠、负坐标、禁用、不可见、身份替换、窗口标题变化、相同位置换按钮。模拟桌面覆盖局部刷新后重复操作、断线只读复核、复核中暂停继续和切窗后丢弃旧结论。
- 尚未用真实视觉模型操作应用，不能据此推算桌面任务成功率。验收任务见[双端开发计划](docs/ROADMAP.zh.md)。

## Windows 独立版 2.2.0

- 9 项包检查、173 项自动化测试通过，无跳过。模型目录测试涵盖四种协议的鉴权、分页、去重、能力未知、错误响应、不跟随重定向和密钥隔离。
- 实测无密钥的 OpenRouter 公开模型目录。插件 Host 路由和独立工作进程都读到 489 个模型，其中 360 个条目声明接受图片。数据会随目录变化。未使用个人账户积分。
- 本机 HTTP 测试服务解码随机四色 PNG 并返回 JSON，验证图片和颜色顺序。模拟 DSH 服务验证附件、模型切换和拒绝文本模型。未调用真实云端模型推理，尚未验收真实账号的看图准确性和桌面任务成功率。
- 本机 Windows x64 生成 EXE，运行 --render-test 和 --self-test，返回值均为 0。自检覆盖预设切换、清空密钥、选择视觉模型、拦截文本模型、DPAPI、原生助手以及拒绝共享。未验证独立版从 DSH 读取模型，独立版仅支持直接访问模型接口。

## Windows 独立版 2.1.0

- Windows x64 实机编译，离线渲染任务、模型设置、确认浮窗三种界面。运行打包后的 EXE 自检，验证本机 DPAPI 往返、启动嵌入式 Node、Windows PowerShell 原生助手 ping、WPF 确认请求和拒绝授权后的停止状态。未读取真实桌面。
- 分支通过 9 项包检查与 160 项自动化测试，包括 6 项独立版测试。用假画面和模拟模型覆盖授权拒绝、单步预览、引导、输入拒绝、允许后只点击一次并复查结果等。
- 尚未验证真实云端模型完成桌面任务、真实键鼠注入、不同缩放与多屏环境、全局 F9 冲突场景，以及在另一台全新 Windows 设备上的兼容性。该预览版未签名。

## 以下为分支起点的 DSH 插件历史验证

# Desktop Pilot 验证记录

本文件只记录实际执行过的检查，以及仍未被覆盖的部分。「源码已实现」「单元测试通过」「在真实 DSH 中观察到」分开写，不互相替代。

## DSH 插件 v2.1.0

- `npm run check` 通过 9 项包检查与 154 项测试，无跳过。覆盖悬浮入口拖动、边界限制、取消与位置恢复，以及文字模式下的指令提交。另有测试覆盖控件过期、窗口切换、引导取消、计划恢复、延迟刷新、四种自定义接口、跨块 SSE、非流式 JSON、临时错误重试、旧动作丢弃、暂停恢复、麦克风静音、实时接管及其界面控件。
- 在本机 DSH 桌面版实测，拖动右下角「开始」并松手后按钮移动，面板保持收起。无语音服务时单击直接进入文字模式，没有语音报错或未配置提示。未再次点击即能输入测试字符，随后清空并收起，未提交真实指令。
- Windows PowerShell 运行 `scripts/check-native.ps1`，使用合成图像检查左上方负坐标、主屏和右侧副屏三种布局中的点击、拖动坐标及遮罩。未对真实显示器发送鼠标操作。
- Windows PowerShell 下运行原生助手的 `ping`。模拟 UIA 控件验证了目标身份匹配，以及不可写时拒绝后台输入。没有对真实窗口执行输入。
- 使用本机 DeepSeek Harness CLI 0.4.0-alpha.1、临时 `DSH_HOME` 和独立 Web 配置，在回环地址加载本地打包的插件。未登录时状态接口返回 401。用该临时会话登录后，插件状态、设置、模型目录、写入和清除测试密钥均返回 200。模型目录首次查询为空，未验证真实外部模型列表。
- 分别模拟 Chat Completions、Responses、Claude Messages 和 Gemini GenerateContent 接口，接收插件发出的测试色块，解码 PNG 并返回识别结果。DSH 专用测试密钥与流式响应链路通过，未使用真实服务商 Key。通过 WebSocket 下发测试指令并拒绝看屏授权后，任务结束，原生助手未启动，模型请求为零。
- 解包检查 `npm pack --ignore-scripts` 生成的 40 个文件。包内 LICENSE 与仓库原版 MIT 一致，package.json 声明 MIT，包含 `lib/v2/dsh-models.js` 和 `lib/v2/compatible.js`。
- 待实测：在真实 DSH 中切换两种视觉模型完成任务，在确认期间切换窗口，以及在多显示器环境中核对操作坐标。

## v2.0.0 M1（2026-12-19）

### 自动化检查

- 在项目根目录执行 `npm run check`（Node v24.22.3 / npm 11.19.1，Windows 11）：**9 项包检查 + 48 个测试全部通过**，0 失败、0 跳过。
- 新增 21 个测试，覆盖：流式增量 JSON 解析、同一轮 StreamGuard 去重与过期 epoch 拒绝、模型还没写完就已经执行动作、**50 个流式动作各执行一次**、换帧后重新规划、F9 中止挂起模型、停止后后续动作不执行、STOP_PRESSED、动作上限、usage 累加、PerceptionHub 环形缓冲/帧变化等待/临时帧清理、最小 WebSocket 服务的握手与事件往返。
- `scripts/check-package.mjs` 现在会检查 `lib/v2/*.js` 语法、原生 helper 中 `DesktopPilotWatcher` / `watch.start` / `frame` 存在，并继续保证 `docs/V2-DESIGN.zh.md` 不进 npm 包。

### 原生 helper 连续抓屏

- 用只读脚本向真实 `powershell.exe` helper 发送 `ping` → `watch.start(fps=4)` → `frame` → `frame` → `watch.stop` → `exit`，全部返回 `ok:true`。
- 抓屏结果为 1920×1080 JPEG；两次 `frame` 之间屏幕未变化时 generation 保持 1（帧差哈希未误报），`frame` 临时文件由调用方删除。
- 在放行子进程的完整环境里运行更新后的 `scripts/helper-smoke.mjs`（退出码 0）：`ping`、`capture`（约 346 KB JPEG）、`watch.start(fps=4)`、`frame`（1920×1080 JPEG，约 346 KB）、`watch.stop`、`poll` 全部成功。

### 运行中的 DSH

- 插件以本地 link 方式安装在 `desktop` profile。通过插件管理对 `include:dsh-desktop-pilot` 执行 `set_plugin(enabled=true)` 后返回 `application:"applied"`；随后对新路由 `/api/dsh-desktop-pilot/stream` 发起不带凭据的 WebSocket 握手，返回 `HTTP/1.1 401 Unauthorized`（未知路径无响应），说明新升级路由已加载并沿用 `auth: required`。
- 版本号已升到 `2.0.0`（`package.json`、`client.js` 的 `VERSION`、相关测试断言一致）。

### 尚未验证

- **真实 DSH 中通过 HUD 提交 v2 指令、真实默认视觉模型按 JSON Lines 输出并流式执行的完整链路尚未执行**。计算环境不允许向 DSH 宿主窗口注入输入，本次也没有取得页面会话凭据来自动调用受鉴权路由；因此不能把 v2.0.0 M1 说成已完成真实 E2E。
- 模型是否稳定遵循 JSON Lines 提示词、真实首击延迟（M1 目标 < 1.2 s）尚未用真实模型实测。
- 连续抓屏 watcher 在真实长任务中的 CPU/内存占用与长时间稳定性尚未测量。
- 语音链路仍未端到端实测（与 v0.1.0 相同）。
- 物理键鼠抢占、L0–L3 安全网关、Realtime 后端、设置页等后续里程碑在 M1 时点尚未实现（后续 M3/M5 已补上）。

---

## v2.0.0 M2（2026-12-20）

2026-12-21 追加：`createDshBatchStt` 现在会检查 DSH `speechToText` 注册表的可用 provider（优先 `snapshot()`，其次 `listProviders()`）；服务存在但没有任何 provider 或 provider 标记为 `unavailable` 时，HUD 不再误启用语音按钮。对应新增 1 个测试，测试总数变为 57；Host 已再次重载，WS 路由仍返回 401。

### 自动化检查

- 在项目根目录执行 `npm run check`（Node v24.22.3 / npm 11.19.1，Windows 11）：**9 项包检查 + 57 个测试全部通过**，0 失败、0 跳过（v1 27 + M1 21 + M2 9）。
- M2 新增 9 个测试，覆盖：13 字节媒体头/PCM16/WAV/RMS、能量 VAD 的 speech-start/speech-end、DSH `speechToText` batch 适配器（发送 WAV 与语言、裁剪文本）、DSH 语音注册表无可用 provider 时的禁用判断、连续聆听的 VAD 分段 + partial/final + 启动指令、运行中说话触发语音打断并在任务停止后启动新指令、按住说话松开后 finalize、连续聆听停止时丢弃未完成语音、无语音服务时的降级、以及经真实 `apply()` WebSocket 桥接的二进制音频分片集成。
- `scripts/check-package.mjs` 的语法检查扩展到 `lib/v2/audio.js`、`vad.js`、`stt.js`、`voice.js`。

### 真实环境与尚未验证

- 2026-12-21 通过插件管理对 `include:dsh-desktop-pilot` 再次执行 `set_plugin(enabled=true)` 重载包含语音注册表检查的 M2 代码（`application:"applied"`）；随后 `/api/dsh-desktop-pilot/stream` 未认证握手仍返回 `401 Unauthorized`，说明 Host 的 v2 代码已加载且升级路由正常。
- 当前 DSH desktop profile 没有启用/配置 `speechToText` 服务（官方可选语音 Bundle 未安装/未启用），因此 `status.voice.available` 为 `false`：HUD 会禁用语音按钮并提示“当前没有可用的语音识别服务，请直接打字下指令”，不再让用户录完才收到 503。**没有真实的麦克风 → VAD → STT → 指令链路实测。**
- DSH batch STT 适配器只用假 `speechToText` 服务做了单元测试；streaming partial 仅用 mock streaming provider 测试。真实 streaming STT / 真实延迟验收在 M6（或 M3 Realtime 接入后）进行。
- 浏览器的真实 `AudioContext`、`ScriptProcessorNode`、麦克风权限与降采样路径尚未在真实页面中测试；当前只验证了代码加载和 WebSocket 集成。
- 语音阈值（`threshold` / `startMs` / `endMs`）是初始值，需要真实麦克风和环境噪声下调整。

---

## v2.0.0 M3（2026-12-21）

### 自动化检查

- `npm run check`（Node v24.22.3 / npm 11.19.1，Windows 11）：**9 项包检查 + 71 个测试全部通过**，0 失败、0 跳过（v1 27 + M1 21 + M2 9 + M3 14）。
- M3 新增 14 个测试，覆盖：
  - 自研 `WebSocketClient` 的握手自定义头、JSON/二进制往返；
  - Gemini Live provider 的 setup（工具、会话恢复、上下文压缩）、音频/帧/工具响应构造、toolCall/转写/usage 解析，以及带 `sessionResumption` handle 的自动重连；
  - OpenAI Realtime provider 的 session.update、24 kHz 音频重采样、`input_image` 项、工具结果 + `response.create`、事件归一化、旧图像项清理；
  - RealtimeService 的 provider 启动、PerceptionHub 引用、帧泵、音频转发、act/task/say 工具调用、语音打断、tool-cancel、F9 watchdog、无配置拒绝启动；
  - VoiceBus 将音频路由到 Realtime、连接失败降级，以及 Realtime 自行停止时清理 voice 会话；
  - 环境变量配置解析（Gemini / OpenAI / off / 缺 Key）。

### 运行状态与尚未验证

- 2026-12-21 通过 `plugin_manager` 对 `include:dsh-desktop-pilot` 重新执行 `set_plugin(enabled=true)`（`application:"applied"`）加载 M3 代码；`/api/dsh-desktop-pilot/stream` 未认证握手仍返回 `401 Unauthorized`。
- 当前会话/DSH 未配置 `GEMINI_API_KEY` 或 `OPENAI_API_KEY`，所以 Realtime 配置为 off、`status.realtime.available=false`，HUD 底部显示“实时语音：未配置”。**没有真实 Gemini Live / OpenAI Realtime 连接、工具调用、音频输入输出、重连或费用验证。**
- M3 的业务逻辑和消息构造只由 fake socket / fake provider / fake helper 测试覆盖；真实 endpoint、模型 ID（默认 `gemini-live-1` / `gpt-realtime-2.1`）、`responseModalities`、OpenAI schema 与 Gemini resumption 行为需要在 M6 用真实 Key 校验。
- 客户端目前只显示 Realtime 输出转写，不播放模型音频；默认 `speak=false`。若目标 Gemini/OpenAI 模型只支持音频输出，需要在 M6 调整。
- M3 时点尚未实现设置页/凭据 UI；M5 已补上并保留环境变量回退，见下方 M5 记录。

---

## v2.0.0 M4（2026-12-22）

### 自动化检查

- `npm run check`（Node v24.22.3 / npm 11.19.1，Windows 11）：**9 项包检查 + 79 个测试全部通过**，0 失败、0 跳过（v1 27 + M1 21 + M2 9 + M3 14 + M4 8）。
- M4 新增 8 个测试：
  - `test/v2-actions.test.js`（3）：`background` / `drive` / `guide` / `dry-run` 模式归一化与未知值回退；guide 与 dry-run 不向 helper 发送输入；点击、拖动、等待动作的覆盖层投影和空值。
  - `test/v2-engine.test.js`（3）：guide 模式只显示标注不注入输入；dry-run 不注入输入也不绘制动作覆盖层；物理键鼠输入中止运行中的任务并标记为用户接管。
  - `test/v2-realtime-service.test.js`（2）：Realtime 的 guide 模式跳过输入并发出 guide 覆盖层；物理用户输入中止 Planner 动作、发出 `voice.bargein`，但保持 Realtime 会话连接，供下一轮语音继续使用。
- `scripts/check-package.mjs` 的语法检查已覆盖 `lib/v2/actions.js`，并检查 helper 中存在 `DesktopPilotOverlay` 与 `overlay.show`；包仍为 `dsh-desktop-pilot@2.0.0`。

### 后台模式与覆盖层的真实 helper 验证

- 使用独立的 WinForms 靶窗口验证 helper 的 background 路径。该靶窗口的 UIA `FromPoint` 只返回 Pane、没有可用 pattern，因此本次实际走的是 Win32 回退路径：按钮用 `BM_CLICK` 触发，文本框用 `MessageLeftClick` + `SendText` 输入。结果由靶窗口自己写入文件（按钮 `clicked.txt`、文本框内容）；helper 自身的输入被标记抑制，`poll.userInput` 保持 `false`。UIA `Invoke` / `ValuePattern` 等模式分支未在这个靶窗口命中。
- 用独立 PowerShell 进程发送真实的 `mouse_event` 相对移动 1px，真实 helper 的 `poll` 从基线 `userInput:false` 变为 `userInput:true`；随后恢复光标位置。这验证了外部物理输入检测本身，不代表已通过 HUD 完成一次真实接管。
- 覆盖层验证使用临时调试副本 helper（去掉 `WDA_EXCLUDEFROMCAPTURE`，便于把覆盖层截进图里）：分别捕获 action、guide、answer 覆盖层，并通过与基线的区域像素差异确认已绘制。生产 helper 保留 `WDA_EXCLUDEFROMCAPTURE`，因此正常截图不会把覆盖层再次提供给模型。
- 点击穿透：在真实按钮中心显示覆盖层后执行一次 drive 点击，靶窗口写入 `clicked.txt`；覆盖层显示前后焦点元素保持不变。该验证只说明覆盖层不拦截输入、不抢焦点，不等于所有应用/控件组合均已验证。
- 覆盖层的视觉样式没有经过人工目视确认；本次只做了像素差异与区域统计。生产 helper 与调试副本分开，调试副本只存在于临时目录，不随包发布。

### 运行中的 DSH

- 2026-12-22 通过 `plugin_manager` 对 `include:dsh-desktop-pilot` 先停用再启用，两次均返回 `application:"applied"`、`changed:true`，以加载包含 M4 代码的 Host。随后未认证的 `GET /api/dsh-desktop-pilot/status` 与 WebSocket 升级 `/api/dsh-desktop-pilot/stream` 均返回 `401`。

### 尚未验证

- **真实 DSH 中通过 HUD/语音触发 M4 任务、观察覆盖层并验证默认 background 动作的完整链路尚未执行**。后台点击/输入、覆盖层绘制、点击穿透和物理输入检测是在独立 helper + WinForms 靶窗口上验证的；不能把 M4 说成已完成真实 DSH E2E。
- 未在实际应用上验证更复杂的 UIA 树、虚拟化列表、网页控件、拖动、右键、双击滚动、管理员窗口或多屏场景。background 模式的输入能力有明确限制，见 README 与设计文档。
- 未通过真实 Realtime 模型触发 M4 工具调用；Gemini Live / OpenAI Realtime 的真实连接、模型输出、重连与用量仍留待 M6。
- 覆盖层在 DPI 缩放、多显示器、全屏应用和远程桌面下的显示/穿透尚未验证；视觉样式需要人工审阅。
- 设置页、运行模式切换 UI、风险确认流、敏感窗口遮罩、额度/花费面板在 M4 时点尚未实现；M5 已补上（见下节），真实账单校准仍属 M6。

---

## v2.0.0 M5（2026-12-22）

### 自动化检查

- `npm run check`（Node v24.22.3 / npm 11.19.1，Windows 11）：**9 项包检查 + 92 个测试全部通过**，0 失败、0 跳过，退出码 0。相对 M4 的 79 项新增 13 项测试。
- M5 新增/扩展覆盖：设置归一化与 JSON 持久化、API Key 不写入设置文件且只返回掩码、DSH `credentials` 优先于环境变量、usage 按 token 模态估价与月度账本、L0–L3 风险分类与 L2 可选确认、首次推流授权、拒绝确认后不执行动作、Realtime 的高风险动作确认/会话时长与空闲断连、隐私配置同步与隐私配置失败时在抓帧前终止、无坐标 type/key 通过前台焦点元素识别敏感窗口、Host 设置/凭据/usage 路由及 HUD 设置页渲染。
- `scripts/check-package.mjs` 的语法检查扩展到 `lib/v2/settings.js`、`safety.js`、`usage.js`，并检查原生 helper 中存在 `privacy.configure` / `PasswordRects` / `sensitive-app` / `[password field]`；发布包仍为 `dsh-desktop-pilot@2.0.0`，`docs/V2-DESIGN.zh.md` 不进入 npm 包。
- 设置/凭据/usage 的客户端与 Host 路由只由 fake helper、fake model、fake credentials 和真实的 `apply()` 路由集成测试覆盖；这些测试不连接真实 provider、不读取真实 Key。

### 原生 helper 的隐私与安全主路径

用独立 WinForms 靶窗口和真实 `powershell.exe` helper（临时脚本在 `D:\AI\AI-KU\DeepSeek\work\m5-tmp`，不随包发布）复测：

- `ping` 返回 `monitor:0`、`screens:1`；`privacy.configure` 正常接受应用名单和 `redactPasswords:true`。
- 敏感窗口标题 `Bitwarden Test Vault` 位于前台时，`capture` 返回 `ok:true, blocked:true, sensitive:true, reason:"sensitive-app"` 且**没有生成截图路径**。
- 受控密码窗口中，UIA 在密码框上报 `name:"[password field]"`、`password:true`，可见文本仍为普通名称；`capture` 返回 `redacted:true`，截图对应密码框区域（310,426–685,452）的像素全为 `(0,0,0)`。密码框的 Win32/UIA 两种检测路径与此前的 UIA Name 脱敏均已接入。
- 已复测无坐标的 `uia.info`（`type`/`key` 场景）：返回前台窗口 `DP Focus Test`、`point:null` 和当前焦点元素（可见文本框），不再回退到屏幕左上角；该路径用于在无点击坐标时判断当前焦点是否位于敏感窗口。
- 本次验证机只有一块显示器；`watch.start(monitor)`、`capture({monitor})` 的参数传递只做了单屏验证。靶窗口是标准 WinForms 控件，不代表隐藏密码控件、非标准自绘控件或第三方应用都能被识别。

### 运行中的 DSH

- 2026-12-22 通过 `plugin_manager` 对 `include:dsh-desktop-pilot` 先停用再启用，两次均返回 `application:"applied"`、`changed:true`，加载包含 M5 代码的 Host。随后未认证的 `GET /api/dsh-desktop-pilot/status`、`/settings`、`/usage`、`/api-key` 和 WebSocket 升级 `/api/dsh-desktop-pilot/stream` 均返回 `401`，确认新路由已注册且沿用鉴权要求。
- **没有在真实 DSH 中点击/操作设置页、保存真实 API Key 或验证 `ctx.credentials` 的实际读写**：当前环境不能向 DSH 宿主窗口注入输入，且本次没有页面会话凭据来调用受鉴权路由；`settings.section` 的注册与设置表单由 Client 单元测试和 fake 路由测试覆盖。HUD 的 `/settings`、`/api-key` 路由在真实 DSH 下仅验证到“未认证返回 401”。

### 尚未验证

- 真实 Gemini Live / OpenAI Realtime、真实 STT/TTS 与真实 DSH `speechToText` 仍留待 M6；真实 API 用量与费用（含 DSH 默认 Planner 的套餐内记账）尚未校准，面板数字是本地估算。
- `deciderKind`、`sttKind`、Key 测试连接、诊断导出目前只有配置持久化/展示或单元测试覆盖，未接入运行路径；`ttsEnabled` 已在 Native Live 接入 Realtime 音频输出；`emergencyKey` 的设置只影响显示，helper 仍同时支持 F9 和 Esc×2。
- 真实多显示器（尤其主屏左侧/上方的负坐标副屏）、DPI 混合缩放、全屏应用和真实第三方敏感应用中的遮罩仍待验证。

---

## v2.0.0 M6（2026-12-23）· 未完成（用户暂不提供 Key）

### 已执行

- `npm run check`（Node v24.22.3 / npm 11.19.1，Windows 11）：**9 项包检查 + 92 个测试全部通过**，0 失败、0 跳过，退出码 0。相对 M5 测试数不变；本次把 `test/v2-realtime-providers.test.js` 中的 Gemini 消息断言更新为 `realtimeInput.audio/video`。
- 核对 2026-12 公开文档：`gemini-live-1` 于 2026-12-16 GA，`gpt-realtime-2.1` 为当前 OpenAI Realtime 模型；`lib/v2/usage.js` 的 Gemini/OpenAI 费率与官方价目一致（仍只是本地估算，不是账单）。
- `node scripts/m6-live-smoke.mjs` 在**无 Key**环境下的行为已验证：不联网，提示“M6 真实 API 联调未执行”，退出码 2；`node --check` 通过。
- `npm run check` 的语法清单已加入 `scripts/m6-live-smoke.mjs`。

### 协议修正（未经真实 endpoint 验证）

- `lib/v2/realtime/gemini-live.js`：音频改发 `realtimeInput.audio`（16 kHz PCM），屏幕帧改发 `realtimeInput.video`（JPEG）；不再发已弃用的 `realtimeInput.mediaChunks`。模型仍通过 `setup` 配置 `generationConfig`、`inputAudioTranscription`、`tools`、`contextWindowCompression` 与 `sessionResumption`。
- `scripts/m6-live-smoke.mjs`（仓库内运行 `node scripts/m6-live-smoke.mjs`，不随 npm 包发布）：仅从环境变量读 Key，连接指定 provider 并发送一轮文本，输出 `READY/TEXT/USAGE`；不接收命令行 Key，不打印 Key，不发送音频/画面，不调用工具。

### 尚未验证 / 阻塞

- **当前环境没有 `GEMINI_API_KEY` 或 `OPENAI_API_KEY`**，用户明确选择“暂时不提供 Key”；真实 Gemini Live / OpenAI Realtime 鉴权、连接、模型 ID、`responseModalities`、音视频输入、服务端 VAD、工具调用、打断、重连、限流、usage 与费用**均未执行**。
- 真实 STT（DSH `speechToText` 或 streaming provider）仍未验证；M2 的语音链路仍只有单元测试/mock 覆盖。
- 文本冒烟脚本尚未对真实 provider 执行，不能作为“已支持”的证据；MiniSkydive 的 0..1000 坐标归一化、代理与上下文续连仅作参考，尚未移植/验证。
- 因此 M6 不能记为完成，Gemini Live / OpenAI Realtime / STT 继续标为**未验证/实验**。待用户提供 Key 后，按 README「M6 真实 API 联调」列出的项目逐项执行并更新本节。

---

## v2.0.0 Native Live（2026-12-23）

### 自动化检查

- 在项目根目录执行 `npm run check`（Node v24.22.3 / npm 11.19.1，Windows 11）：**9 项包检查 + 98 个测试全部通过**，0 失败、0 跳过。相对 M5 新增 6 个测试。
- Native Live 增量覆盖：`brainMode` / `ttsEnabled` 默认值与设置持久化、Native Live 在 Realtime 已连接时把音频和键入指令直送 Realtime、Realtime 输出音频事件与媒体头、Native Live 工具列表只保留 `act` / `say`、Gemini / OpenAI 的 AUDIO 输出模态、Planner 模式与无 Realtime 时的 DSH 模型回退、客户端 WebAudio 回放源码路径。
- HUD 改为左下角「开始」按钮，点击后在窗口上方中央显示语音波浪条；Client 测试覆盖折叠态只显示开始按钮、中英文标签、源码中的 `dsh-dp-launcher` / `dsh-dp-livebar` / `startLive`，以及 Realtime 音频回放路径。真实浏览器视觉与点击交互仍未验证。
- 原生 helper 未在本轮改动；M4/M5 的后台、覆盖层、隐私、多屏参数验证结果仍然有效。当前没有真实 `GEMINI_API_KEY` / `OPENAI_API_KEY`，因此 Native Live 的真实 API 连接、AUDIO 模式、工具调用、浏览器实际播放、回声、服务端 VAD 打断、重连与延迟均未验证。

### 运行中的 DSH

- 2026-12-23 通过 `plugin_manager` 对 `include:dsh-desktop-pilot` 先停用再启用，两次均返回 `application:"applied"`、`changed:true`，加载包含 Native Live 的 Host。随后未认证的 `GET /api/dsh-desktop-pilot/status` 与 `/api/dsh-desktop-pilot/stream` 均返回 `401`，确认路由已加载并仍受鉴权保护。
- 没有向真实 DSH 页面注入输入，也没有可用的 Realtime Key；HUD 的音频播放与设置页的新选项只由源码/单元测试覆盖，不能算真实浏览器验证。DSH 页面需要刷新后才会加载新的 Client 模块。

### 尚未验证 / 阻塞

- **没有真实 Key**：Native Live 的 Gemini Live / OpenAI Realtime 连接、音频输出、`act`/`say` 工具、服务端 VAD 打断、键入直连、重连、限流与费用均未实测；仍不能把 Native Live 说成“已经可用”。
- 没有真实 DSH 麦克风/语音服务；当前环境没有可用的 `speechToText`，无 Realtime 时的语音回退会禁用语音按钮，打字由 DSH 当前模型处理。
- Native Live 仍不是 30 FPS 连续视频或 Skydive 的等价实现：只在 provider 的推流上限内送帧，planner 模式仍按轮截图；没有在模型说话中途实时早执行（early action）或真正的双工工具并发验证。

---

# 附录：v0.1.0 验证记录（2026-12-18）

核对日期：2026-12-18（Asia/Shanghai）。以下内容记录 v0.1.0 的实测；v0.1.1 仅更新版本号与发布后的安装说明，功能代码与 v0.1.0 相同。

## 环境

| 项 | 实测值 |
|---|---|
| 系统 | Windows NT 10.0.26300.0（Windows 11） |
| DSH Desktop | 0.3.0-rc.4，`desktop` profile |
| 默认模型 | `a123api / deepseek-v4.1-flash-1214` |
| Node.js | v24.19.0 |
| Windows PowerShell（原生辅助进程） | 5.1.26100.10248 |
| 主屏 | 2560 × 1440，DPI 感知后的物理像素坐标 |

## 1. 自动化检查

在项目根目录执行 `npm run check`，退出码 0：

- `node scripts/check-package.mjs`：**8 项发布静态检查全部通过**（包身份与公开元数据、exports 文件存在、随包文件存在、Cordis patch 插件行、Client 声明与独立浏览器模块、双语 locale 与详情文件、JavaScript/PowerShell 语法、发布包不含凭据或日志）。
- `node --test test/*.test.js`：**27 个测试全部通过**，0 失败、0 跳过。
  - 协议：命令/组合键/动作数值校验、坐标边界、解析带围栏和多余文字的输出、历史提示词。
  - Host 控制器：使用模拟模型和模拟辅助进程验证「截图 → 模型 → 点击/输入 → 再看屏 → finish」状态机；并发/非法输入 400/409；挂起模型时的 F9 watchdog；停止按钮；STOP_PRESSED；无效输出/模型失败/ask_user/步数上限；转写成功与失败；无语音时仍可打字；dispose；四条路由与方法/认证/错误 JSON。
  - Client：在 Node VM 中加载浏览器模块，验证模块 id、`shell.overlay` 注册、可访问按钮、中英文选择。
- `node scripts/helper-smoke.mjs`，退出码 0：真实 `powershell.exe` 辅助进程只读往返 `ping` 返回 2560 × 1440；`capture` 返回可读取的 JPEG（该次 561,188 字节）；`poll` 返回 `pressed:false`。临时截图由冒烟脚本删除。

## 2. 真实 DSH 中的安装与加载

- 将 `dsh-desktop-pilot` 作为本地 bundle 安装到 DSH `desktop` profile。插件管理器报告包 `dsh-desktop-pilot@0.1.0` 已启用（`application:"applied"`），profile 中该包是本地 link。
- **HUD 确实在运行中的 DSH 客户端注册并渲染**：通过 Windows UI Automation 只读观察到 `shell.overlay` 里的 `dsh-dp-pill` 按钮「Desktop Pilot」（收起态）。为读取面板内容临时让默认展开后，观察到展开的 `dsh-dp-panel`，以及由同源 `GET /api/dsh-desktop-pilot/status` 成功返回后渲染的「待命」状态文本。
- 这些观测使用的是运行中的 `DeepSeek Harness.exe` 窗口（只读 UIA/截图，不向它注入输入）。计算环境禁止向 DSH 自己的窗口模拟鼠标键盘，所以 **没有把外部指针点击 HUD 按钮作为验证手段**；界面点击的渲染与事件处理由代码/单元测试覆盖，后端功能区经过下面的真实路由验证。
- 路由为 `exact` + `auth: 'required'`。验证期间曾临时放宽为匿名并默认展开以便自动化观测；**最终代码已恢复** `required` / 默认收起，并重载后确认不带桌面壳凭据的 `GET /api/dsh-desktop-pilot/status` 返回 HTTP 401，HUD 胶囊仍正常渲染。

## 3. 真实看屏与键鼠闭环

为了不操作无关应用，使用一个独立的 WinForms 验证靶窗口（标题 `Desktop Pilot - Verification Target`，含一个已获得焦点的单行文本框；不随 npm 发布）。窗口每次文本变化都会把文本框内容另存到一个工作区临时文件，作为输入结果的独立证据。

- 通过与 HUD 发送按钮相同的 `POST /api/dsh-desktop-pilot/command` 路由提交：
  > 在当前最前台的小窗口里，把文字 DESKTOP-PILOT-OK 输入到已获得焦点的文本框中。不要点击其他位置，不要关闭窗口，输入完成后直接结束。
- 真实结果（run `398a0bef-9c5f-43e3-b638-b57484c8b4d9`）：
  - 模型：`a123api / deepseek-v4.1-flash-1214`；步骤 2/10 结束；阶段 `done`。
  - 动作列表只有一步：`输入 16 个字符`（`type`，`ok:true`）。输入文本没有写入动作日志。
  - 模型总结：`已在当前焦点文本框中输入 DESKTOP-PILOT-OK。`
  - 从开始到结束 **6,636 ms**（一次实测样本，不是性能基准）。
  - 验证靶进程自己写出的文本框内容精确为 `DESKTOP-PILOT-OK`；HUD 的 UI Automation 文本中同时读到了这句完成总结。
- 这证明真实链路「主屏 JPEG 截图 → DSH 附件与默认视觉模型 → 解析动作 → 常驻 PowerShell 辅助进程用 Windows 输入事件实际键入 → 再看屏 → 结束」可以走通。该验证只覆盖这个受控单窗和纯 ASCII 输入，不等于已覆盖所有应用、中文输入法、拖拽、多屏或高权限窗口。

## 4. 真实停止与 F9 急停

- **F9 急停**：提交一条需要等待的指令；启动后约 1.4 秒，用 Windows `keybd_event` 真实按住 F9 520 ms，然后松开。后台 watchdog 在实际运行中的辅助进程上观察到 F9，并中止模型请求。run `a2524fb9-aa52-4a61-839d-eaa2532a4aef` 在约 1.57 秒时进入 `done`，消息为 `已急停（F9）。已经执行的操作不会撤回。`，没有执行任何动作；UIA 从真实 HUD 文本中读到了同一句急停消息。
- **停止路由**：提交等待指令后约 0.7 秒仍处于运行中，`POST /api/dsh-desktop-pilot/stop` 立即返回 `{ok:true}`；随后状态变为 `done`，消息为 `已停止当前任务。已经执行的操作不会撤回。`（该 run `a2e572e7-e3d9-46d3-9d20-a81e2fea291a` 从启动到停止完成共约 1.72 秒，动作数 0）。HUD 的停止按钮调用同一路由，但按钮本身未由外部指针点击实测。

## 5. 语音输入：未在真实 DSH 中实测

- 验证时该 DSH 的 `speechToText` 服务尚未启用；插件 `GET /status` 返回 `speechAvailable:false`，HUD 会停用录音并提示改用文字。打字路径已在上面真实走通。
- 浏览器录音（MediaRecorder → 16 kHz 单声道 PCM16 WAV）、上传 `/transcribe`、调用 `ctx.speechToText.resolve` / `transcribe` 的代码已实现；Host 的转写成功/无服务/失败分支只由带模拟语音服务的单元测试覆盖。
- 验证过程中通过 DSH 插件管理器安装并启用了官方可选 Bundle `@deepseek-ai/dsh-experimental-voice-input-bundle`（安装结果 `changed:true`、`application:"restart-required"`）。DSH 进程未重启，因此 **尚未验证真实麦克风采集、真实语音识别质量或云端/本地 Provider 配置**。重启 DSH 后需在插件管理/语音输入设置中确认 Provider 就绪（云端登录或本地模型准备），再从 HUD 试麦克风。

**结论**：v0.1.0 的安装加载、HUD 渲染、真实看屏+输入闭环、停止与 F9 急停已验证；语音通路的真实端到端验证仍待 DSH 重启并配置官方语音 Provider，不能把 v0.1.0 宣传为「实时音视频」或「语音已实测」。
