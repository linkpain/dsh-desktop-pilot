# Desktop Pilot 双端开发计划

`main` 提供 DSH 插件，`standalone` 提供 Windows x64 便携程序。自 2.2.0 起按相同的小版本推进共享功能。修复某一端独有的问题时允许单独发补丁。插件用 `vX.Y.Z` 标签和 npm 包，独立版用 `standalone-vX.Y.Z` 标签和 Release 附件。

## 2.2 系列模型接入

DSH 插件从本地开发版 2.2.0 升至 2.2.1，包含模型分组搜索和目录刷新修复。独立版单独发布。

| 能力 | DSH 插件 | Windows 独立版 |
| --- | --- | --- |
| 服务商预设 | 同一份 10 项预设，可自定义地址 | 同左 |
| 获取模型 | 手动触发目录请求，支持分页和手填 ID | 同左 |
| 探测图片和 JSON | 随机四条色带，显示返回格式、传输方式与耗时 | 同左 |
| 复用宿主服务商 | 可选默认或注册模型，使用 DSH 的凭据和图片附件 | 需可直接访问的兼容 API，不读取 DSH 的登录状态 |
| 凭据持久化 | DSH 凭据服务，按地址和协议隔离 | 默认只留在进程内，可选 Windows DPAPI |
| 实测范围 | 真实公开目录与模拟图片接口 | 真实公开目录与模拟图片接口 |

共享代码位于 `lib/v2` 中的 `provider-presets.json`、`model-catalog.js`、`model-protocols.js`、`compatible.js` 和 `vision-probe.js`。变更后两端都要运行 `npm run check`。独立版还需要检查嵌入资源、文件版本和打包后自检。

### 模型验收

1. 使用预设或自定义接口获取目录，检查无密钥、错误密钥、空目录、服务不支持列举和手动填写路径。目录元数据缺失时保留“未知”。
2. 用户点击测试后，只发送合成图和固定请求。按原协议解析响应，核对颜色顺序与 JSON，记录耗时以及是否实际收到 SSE。不要记录密钥、账户、原始响应或屏幕内容。
3. 用已授权的视觉模型对照两端结果。目录访问成功不能证明账号可以推理。测试图通过后，还需验证真实桌面中的文字定位、动作和结果复核。当前实测范围见 [验证记录](../VALIDATION.md)。

## 2.3.1 控件定位与结果复核

2.3.1 同步发布 DSH 插件和 Windows 独立版。插件在设置中开启「Planner 控件定位辅助」后使用候选列表，独立版默认开启。独立版继续使用单独配置的兼容接口。两端共用后台控件核验，插件的实时语音路径遇到未确认的写入结果时会结束该会话。

| 场景 | 当前实现 | 还需在真实应用验证 |
| --- | --- | --- |
| 网页嵌套滚动 | 优先枚举可见正文，核对最近滚动容器的位置变化 | 真实长表格、虚拟列表、多层 iframe |
| 网页与系统弹窗 | 对照弹窗身份、位置和控件归属。弹窗变化时重新观察，废弃旧确认或完成结论 | 自绘遮罩、嵌套弹窗、浏览器权限提示 |
| 多屏 | 两端按编号、分辨率和缩放选屏，任务和恢复沿用物理像素布局 | 双屏混合 DPI、拔插、休眠唤醒和跨屏移动 |
| 模型只给坐标 | 命中唯一候选时复核控件身份。重叠时要求重新定位，保留原点击点 | 嵌套按钮、缩放、弹窗与滚动后位置变化 |
| 后台输入、勾选、选择和展开 | 一次性目标检查，操作后连续读取两次匹配状态。原生调用报错后不向父控件补点 | 真实表单格式化、延迟选中和虚拟化列表 |
| 模型重复点击或输入 | 画面相同时拦截相邻点击。可识别同一控件时，防止局部刷新导致重复操作 | 光标闪烁、动画、用户确实要求连续点击的场景 |
| 动作已执行，模型连接中断 | 临时连接错误后重新取图，只允许复核和询问用户。原生执行结果不明确时停止 | 慢响应和断线期间的手动接管 |
| 模型报告完成时切窗 | 丢弃旧结论，最多再看两轮。两端显示只读复核轮数 | 区分任务本身切窗与无关通知，验证成功提示是否可信 |

已用隔离的 Edge WebView2 页面验证原生执行层，三档网页缩放共 39/39 项通过。

## 2.3.2 真实视觉模型与跨应用验收

插件引擎跑通了记事本、Edge WebView2 表单和资源管理器三段测试。独立版引擎复测了记事本和资源管理器。脚本衔接窗口并传递已核对的结果。模型读取测试截图、决定各段动作，网页和系统回读实际状态。详见[验证记录](../VALIDATION.md)。

## 2.3.3 至 2.3.6

- 2.3.3 · 增加限定应用的启动与窗口切换，切换后核实目标身份。
- 2.3.4 · 实测 Chrome、Edge 和 WebView2 的控件、嵌套滚动与弹窗。
- 2.3.5 · 屏幕布局变化使旧坐标失效。单屏实测和混合 DPI 模拟通过，双屏仍需实测。
- 2.3.6 · 加入有调用上限的批量验收，记录模型报告与应用回读是否一致。两端源码共用 DSH 路径测试。打包 EXE 接入用户真实接口仍待验证。

## 2.4.0 连续任务首版

两端的 Planner 文字任务支持主动追问、三轮进程内文字记忆、清除记忆和暂停后替换完整目标。保留已经执行的步数、重复操作保护和只读复核限制。使用两个不同的随机编号实测了跨画面追问与清除后更改目标，详见[验证记录](../VALIDATION.md)。

## 2.4.1 连续追问与澄清

模型提问后，点「回答问题」或在独立版勾选「回答上轮问题」补充细节。明确追问可以回顾旧答案，仍须用当前画面核实新操作。追问在执行动作前遇到接口问题或未获共享授权时，可在原对话基础上重试。过期的追问草稿不会覆盖其他任务。

## 2.4.2 任务记忆预览与清除

在追问前点「查看摘要」，逐轮检查将发送的目标和回答。最多保留三轮，每段最多 360 个字符，省略部分会显示省略号。未写入记忆的敏感内容或失败记录，也可以用「清除本次结果」清掉。清除只影响本地会话。

## 2.4.3 暂停后编辑目标与重新定位

暂停后点「编辑原目标」可直接修改原文，也可以另写完整目标。输入新目标后，浮窗和面板都按「改后继续」执行。后台输入框的旧引用会在暂停后失效，程序需要重新定位再输入。已执行动作仍保留防重复检查。

## 2.4.4 隔离不同模型、屏幕和执行模式的任务

切换模型来源、执行模式或显示器后，请新建任务。即使切回原配置，旧对话与暂停进度也不会恢复。DSH 默认模型在任务开始时锁定，下一项任务改用新默认模型时会重新询问看屏授权。独立版更换接口密钥后，不能再追问上个密钥下的对话。

## 2.4.5 至 2.4.12 下载索引

| 版本 | 更新 | DSH 插件 | Windows x64 |
| --- | --- | --- | --- |
| 2.4.12 | 多阶段与跨应用稳定性验收 | [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.4.12) · [npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.4.12) | [EXE](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.12/DesktopPilot-2.4.12-win-x64.exe) · [SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.12/DesktopPilot-2.4.12-win-x64.exe.sha256) · [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.12) |
| 2.4.11 | 本机任务历史和时间线 | [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.4.11) · [npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.4.11) | [EXE](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.11/DesktopPilot-2.4.11-win-x64.exe) · [SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.11/DesktopPilot-2.4.11-win-x64.exe.sha256) · [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.11) |
| 2.4.10 | 手动接管后协作继续 | [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.4.10) · [npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.4.10) | [EXE](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.10/DesktopPilot-2.4.10-win-x64.exe) · [SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.10/DesktopPilot-2.4.10-win-x64.exe.sha256) · [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.10) |
| 2.4.9 | 分阶段执行长任务 | [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.4.9) · [npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.4.9) | [EXE](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.9/DesktopPilot-2.4.9-win-x64.exe) · [SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.9/DesktopPilot-2.4.9-win-x64.exe.sha256) · [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.9) |
| 2.4.8 | 识别操作失败和重复循环 | [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.4.8) · [npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.4.8) | [EXE](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.8/DesktopPilot-2.4.8-win-x64.exe) · [SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.8/DesktopPilot-2.4.8-win-x64.exe.sha256) · [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.8) |
| 2.4.7 | 暂停后补充要求 | [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.4.7) · [npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.4.7) | [EXE](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.7/DesktopPilot-2.4.7-win-x64.exe) · [SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.7/DesktopPilot-2.4.7-win-x64.exe.sha256) · [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.7) |
| 2.4.6 | 压缩摘要并保留任务线索 | [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.4.6) · [npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.4.6) | [EXE](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.6/DesktopPilot-2.4.6-win-x64.exe) · [SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.6/DesktopPilot-2.4.6-win-x64.exe.sha256) · [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.6) |
| 2.4.5 | 识别对话意图 | [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.4.5) · [npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.4.5) | [EXE](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.5/DesktopPilot-2.4.5-win-x64.exe) · [SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/download/standalone-v2.4.5/DesktopPilot-2.4.5-win-x64.exe.sha256) · [发布说明](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.5) |

独立版为未签名的便携程序。请核对同一行的 SHA-256 文件。各版本固定链接对应当时的代码。

## 2.4.5 识别对话意图

输入时在本机识别追问、回答、补充要求或新任务。需要上文时请主动选择追问。暂停后输入「取消任务」可直接结束该任务。

## 2.4.6 压缩摘要并保留任务线索

最近三轮去重后按长度压缩，优先保留新一轮。长文中省略的短编号或文件名可在追问前检查，最多每轮两项。

## 2.4.7 暂停后补充要求

暂停时选择「补充要求」，只输入变化的部分。继续时按最新要求重新规划，保留已经执行的步骤和总预算。默认仍可替换整个目标。

## 2.4.8 识别操作失败和重复循环

对后台控件不支持操作、值不可写或滚动到边界，最多重新规划两次。遇到相同画面的重复操作会停止。已派发但结果不明的操作仍需人工核实。

## 2.4.9 分阶段执行长任务

选择分阶段任务，每行一个完整目标，共 2～5 行。每段完成后停下供你核实，继续时重新确认共享。阶段进度仅在当前进程保存，全程合计最多 30 轮、50 步。

## 2.4.10 手动接管后协作继续

暂停时选择「交接」，说明你做了什么。确认共享后，助手会比对接管前后的画面和前台窗口，按原目标复核。交接说明不会追加到任务目标里。

## 2.4.11 本机任务历史和时间线

在任务历史中回看最近 30 条记录的动作类别和用量。少量简单目标可以载入新草稿，需手动开始。历史默认只在内存里，选择明文保存后仅写入后续记录，关闭时清空。

## 2.4.12 多阶段与跨应用稳定性验收

新增可重复的五阶段视觉验收，逐段核对新画面、授权和剩余额度。两个分支统一检查任务边界，发布记录分别列出模型实测、离线回归与 EXE 自检。

阶段间暂停会在界面中列出上一阶段的结果和下一阶段目标。时间线保留跨阶段动作类别与时间，后续阶段的模型请求不包含先前阶段的回答。后台点击按钮、菜单项、链接和列表项时再次检查控件身份，目标变更则放弃本次派发。

## 2.5.0 语音打断和操作协同

- DSH 插件在 Planner 模式可以用持续聆听或按住说话打断当前操作。先暂停，收到识别结果后再生成草稿。仅手动确认才能继续。
- 插件的 Native Live 支持打断播报、丢弃上一轮迟到的动作和音频。实时会话的操作暂停与屏幕共享分开控制。
- Windows 独立版新增可选的本机听写和朗读。按需启用麦克风，可口述补充、替换或交接。未安装语音包时可继续打字。
- 两端共同核验任务身份、显示器和授权状态。外部服务中断复核时不再把未核实的结果记为完成。

[插件](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.5.0) · [npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.5.0) · [Windows EXE 和 SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.5.0)

## 2.5.1 语音预览与撤销

DSH Planner 支持在新任务执行前核对识别结果。草稿和转写仅回到发起识别的窗口。实时模型在被打断后仍要检查已派发操作的结果。独立版可以逐句撤销听写，核对语音修改方式，手动编辑或切换任务时清除旧的撤销记录。

[插件](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.5.1) · [npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.5.1) · [Windows EXE 和 SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.5.1)

## 2.5.2 语音识别与实时打断

插件可以选择中英文识别语言，缩短了开口检测时间。Native Live 新增「打断回复」，暂停期间也可使用。独立版增加「打断并听写」，识别不确定时可以核对候选并重试。两端保留手动急停。合成短句的测试方法和漏识别样本见 [验证记录](../VALIDATION.md)。

[插件](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/v2.5.2) · [npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.5.2) · [Windows EXE 和 SHA-256](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.5.2)

## 3.x 双端路线图

插件和 Windows EXE 从 2.6.9 直接进入 3.0.0，跳过 2.7 系列。两个分支保持版本号同步，分别测试插件和打包后的 EXE。3.0 系列按下表分版，3.1 与 3.2 双端同步迭代。各项实际覆盖范围与限制见[验证记录](../VALIDATION.md)。

### 3.0 系列 · 实时桌面协作

| 版本 | 开发重点 | 验收场景 |
| --- | --- | --- |
| 3.0.0 | 持续感知、局部截图与动态帧率 | 空闲时减少采集，画面变化后及时更新，停止共享后不再发送画面 |
| 3.0.1 | 控件快速定位与低风险连续操作 | 窗口或弹窗变化时放弃旧坐标，重新定位 |
| 3.0.2 | 流式转写与语音文字切换 | 在同一任务内切换输入方式，避免重复执行 |
| 3.0.3 | 边说边操作 | 提前绘制四角与中央的区域指引。未完成的转写不触发键鼠操作 |
| 3.0.4 | 实时打断与修改目标 | 插话后丢弃过期决策，保留已完成步骤 |
| 3.0.5 | 手动接管与恢复 | 用户调整表格后继续，保留手动修改，双端避免争抢控制权 |
| 3.0.6 | 自主跨应用操作 | 覆盖窗口切换、复杂网页、嵌套弹窗和结果复核 |
| 3.0.7 | 长任务拆分与恢复 | 在中断后核实已执行的动作，避免重复创建或提交 |
| 3.0.8 | 悬浮助手、动态标注与操作轨迹 | 指引跟随控件移动，清楚显示当前操作者和暂停状态 |
| 3.0.9 | 双端综合验收 | 分端报告样本、首个动作耗时、模拟接管延迟、请求次数和失败记录 |

### 3.1 系列 · 桌面协作

本轮覆盖到 3.1.5。跨服务商组合先支持本机视觉复核，长期记忆只保存用户主动开启的本机历史与模板。安装更新仍需手动操作。多设备采用单机实测与模拟组合，物理双屏混合缩放和第二台机器待实测。详见[双端验证记录](../VALIDATION.md)。

| 版本 | 开发重点 |
| --- | --- |
| 3.1.0 | 统一语音、文字、屏幕指引和执行流程 |
| 3.1.1 | 跨服务商模型组合、本地与云端协作，按数据接收方授权 |
| 3.1.2 | 任务模板、任务历史和可选长期记忆 |
| 3.1.3 | Office、浏览器和开发工具专项优化 |
| 3.1.4 | 安装更新、配置迁移和诊断工具 |
| 3.1.5 | 多设备回归、性能与安全验收 |

### 3.2 系列 · 实时桌面协作与自主执行

| 版本 | 实现范围 | 边界 |
| --- | --- | --- |
| 3.2.0 | 分段耗时、重复画面等待上限、极速模式附件复用 | 性能受接口和网络影响 |
| 3.2.1 | 控件变化标记、原生图像分块比对 | 未切换为增量视频传输 |
| 3.2.2 | 清理重复识别片段、本机播报回声过滤 | 插件可用实时服务，独立版保留 Windows 听写 |
| 3.2.3 | 插话时预览替换、补充、交接意图 | 片段不会发出输入或同意审批 |
| 3.2.4 | 系统级 Office 和 VS Code 探测，多窗口暂停选择 | 仅受控应用，禁止传入启动参数 |
| 3.2.5 | Chrome 和 Edge 页面身份复核、滚动后重新定位 | 同标题页面仍需核对控件 |
| 3.2.6 | 经核对的工单号跨阶段复用 | 禁止传递自由文本或凭据 |
| 3.2.7 | 同屏标记主目标和最多三个对照控件 | 取决于控件定位能力和模型返回 |
| 3.2.8 | 显式顺序分段与连续定位失败后的暂停恢复 | 复杂条件请自行分行，逐段核对 |
| 3.2.9 | 跨应用验收与稳定性回归 | 见[双端验证记录](../VALIDATION.md) |

### 3.3 系列 · 实时交互和长任务

| 版本 | 实现范围 | 边界 |
| --- | --- | --- |
| 3.3.0 | 助手预热、冷启动握手复用、进程变化后重配隐私遮罩 | 只在已有授权的 DSH 会话中并行预热 |
| 3.3.1 | 新增、消失、移动控件的变化区域提示，复用相同画面的附件 | 保留完整画面核对，非视频增量编码 |
| 3.3.2 | 控件本机计数和多目标指引 | 只处理匹配的查询语句和可识别控件 |
| 3.3.3 | 实时回复去重、独立版可选云端听写与本机朗读 | 专用临时密钥，仅生成草稿 |
| 3.3.4 | 临时语音触发预热、顺序位置提示 | 未确认文字不触发输入 |
| 3.3.5 | 组合目标提纲与模型细化 | 不增加应用权限 |
| 3.3.6 | 跨阶段传递日期和普通文件名，检查引用目标窗口 | 切换阶段仍需确认 |
| 3.3.7 | 字母标记、简短教学提示和换页撤标 | 依赖可唯一定位的控件 |
| 3.3.8 | 模型流读取超时、迟到事件丢弃、写后只读复核 | 外部服务可能仍计费 |
| 3.3.9 | 启动耗时、双端组合测试和跨应用回归 | 真实结果与限制见[验收记录](../VALIDATION.md) |
