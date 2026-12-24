# Desktop Pilot v2 · 架构与成本设计（草案）

> 状态：**M1 流式内核、M2 连续语音、M3 Realtime 后端代码、M4 默认后台模式与原生覆盖层、M5 安全设置与用量面板、Native Live 默认实时大脑已落地（2026-12-19/23）；M6 真实外部 API 联调已启动但未完成（2026-12-23，用户暂不提供 Key）**。架构与成本为设计基线，实施状态见文末 §13。
> 范围：以「尽量接近 OpenAI Skydive 的连续交互体验」为目标，给出 v2 的目标架构、技术选型、延迟预算、安全边界，以及一套可核算的**成本/定价模型**。
> 关联：v0.1.1 的现状说明见 [README](../README.md) 与 [VALIDATION](../VALIDATION.md)。

---

## 0. 一页结论

| 决策项 | 结论 |
|---|---|
| 总体方案 | **方案 B：实时多模态会话（Realtime）为主 + 视觉规划器（Planner）为辅** |
| 实时后端首选 | **Gemini Live**（唯一原生同时吃视频流 + 音频流 + 支持 function calling 的公开接口，且最便宜） |
| 实时后端切换 | **设置页可切换**到 OpenAI Realtime（见 §10） |
| 执行模式默认 | **background**（UIA 后台静默），设置页可切 drive / guide / dry-run |
| 长任务 | 交给 Planner（DSH 默认视觉模型），可后台跑、可暂停、可多轮 |
| 传输 | DSH `webServer.registerUpgrade` 同源 WebSocket（自带鉴权，不另开端口） |
| 抓屏 | 连续抓屏 + 帧差检测 + 环形缓冲，只推变化区域，按 provider 上限降频 |
| 执行 | 元素优先（UI Automation），坐标兜底；默认 background，按需 drive |
| 版本策略 | **直接覆盖升级 v0.1.1**，同包名 `dsh-desktop-pilot` 升到 **`2.0.0`**，不新建包、不新建仓库 |
| 设置入口 | 侧边栏 **设置 → Desktop Pilot**（本插件专属条目，注册 `settings.section`），与现有插件设置页并列 |
| 模型配置 | 涉及 4 类模型 + 2 类密钥，全部在设置页配置（见 §11） |
| 单机 1 小时连续会话成本 | **约 $1.2–2.0（Gemini Live）**；对照 Skydive 官方 $4.62/小时 |
| 单任务成本 | 简单 $0.002–0.02；中等 $0.02–0.08；复杂 $0.08–0.30 |
| 与 Skydive 的真实差距 | 帧率 1fps vs 30fps；首击 ~0.5–0.9s vs ~0.5s；做不到云端 30fps 连续视频推理管道 |

### 0.1 已确认的决策（2026-12-19）

1. **Realtime 首选 Gemini Live**，设置页提供切换到 OpenAI Realtime 的选项。
2. **默认执行模式 background**（UIA 后台静默），设置页可切换。
3. **直接覆盖升级**，不新建 `v2/` 目录、不新建包名；`dsh-desktop-pilot` 从 `0.1.1` 升到 **`2.0.0`**，旧内核代码由新内核替换，git 历史保留可回退。
4. **设置页放在 DSH 侧边栏**：注册本插件专属的 `settings.section` 条目「Desktop Pilot」，与已有的「桌面控制」等条目并列，但相互独立（见 §10）。
5. **确认牵扯模型配置**：Realtime、Planner、FastDecider、STT 四类模型 + Gemini/OpenAI 两类密钥，都需要在设置页管理（见 §11）。

---

## 1. 为什么必须重做，而不是在 v0.1.1 上打补丁

v0.1.1 的内核是**回合制状态机**：

```
截一张图 → 等模型完整返回一个 JSON 动作 → 执行 → 固定等 450ms → 再截一张图 → …
```

它有三个结构性限制，无法靠参数调整绕过：

1. **模型输出必须完整才能执行**：一次回复只允许一个动作，等整段生成完才解析。
2. **感知是离散的**：每步一张全屏 JPEG，没有「最新帧」概念，画面在等待期间发生的变化会丢失。
3. **交互是单向的**：一条指令跑完即止，运行中麦克风和输入框都被锁死，不能插话改方向。

Skydive 的核心不是「更聪明的模型」，而是**把回合制换成连续流**。因此 v2 必须换内核。

**v0.1.1 不保留为并列模式**：新内核直接替换旧内核，需要回退时通过 git 历史恢复旧的 `index.js` / `client.js` / `lib/`（见 §12）。

---

## 2. 目标架构

```
┌─────────────────────────── DSH Client（HUD / Overlay） ───────────────────────────┐
│  麦克风 PCM 采集(16/24kHz)  │  实时转写 partial/final  │  虚拟光标/目标高亮/画圈  │
│  任务卡片、答案卡、确认按钮 │  Stop / Esc×2 / 按住说话  │  屏幕标注不落盘           │
└───────────────────────────────────┬───────────────────────────────────────────────┘
                                    │ 同源 WebSocket
                                    │   文本帧 = 事件 JSON
                                    │   二进制帧 = 媒体（13 字节头 + payload）
┌───────────────────────────────────┴────────────────── DSH Host Brain ────────────┐
│  SessionOrchestrator   会话 / epoch(代际) / 取消 / 任务队列 / 物理输入抢占          │
│  PerceptionHub         环形帧缓冲(只留最新) / 帧差检测 / 裁剪 / 画面稳定检测        │
│  VoiceBus              音频上行 / VAD / barge-in / 流式 STT(兜底) / TTS(可选)       │
│  RealtimeBackend ──►   Gemini Live │ OpenAI Realtime │ (Qwen Omni，实验)          │
│  PlannerLoop   ──►   DSH 默认视觉模型 + 逐行流式执行 + StreamGuard                │
│  FastDecider           小视觉模型：yes/no 校验、目标定位、安全预判                 │
│  SafetyGate            风险分级 / 确认 / 密码框遮罩 / 急停 / 人动键鼠即取消排队    │
│  ActionExecutor        统一命令语法 → 元素优先、坐标兜底                          │
└───────────────────────────────────┬───────────────────────────────────────────────┘
                                    │ JSON-lines RPC（常驻原生进程）
┌───────────────────────────────────┴──────────── Windows Native Helper ───────────┐
│  连续抓屏：Windows.Graphics.Capture / DXGI（10–30fps，按需降采样）                │
│  元素层：UI Automation 树（增量、精简、只读绑定目标）                             │
│  执行层：background=UIA Invoke/Value/SetFocus │ drive=SendInput │ guide=只画不点   │
│  急停：F9 / Esc×2 / 物理键鼠抢占检测（低级钩子）                                   │
└──────────────────────────────────────────────────────────────────────────────────┘
```

### 2.1 组件职责

| 组件 | 职责 | 关键约束 |
|---|---|---|
| **SessionOrchestrator** | 会话生命周期、epoch 递增（每次取消/转向 +1）、任务队列、把「物理输入抢占」变成一次 epoch 失效 | 任何排队中的动作在 epoch 失效后一律丢弃，不得「补发」 |
| **PerceptionHub** | 连续抓屏接入、环形缓冲（只保留最新 N 帧）、帧差检测、区域裁剪、画面稳定判定 | **新帧永远胜过旧帧**；模型拿到的一定是当前屏幕，不是 3 秒前的 |
| **VoiceBus** | 麦克风上行、VAD、barge-in、流式 STT 兜底、可选 TTS | 无 Realtime 时才走独立 STT；有 Realtime 时模型直接听音频 |
| **RealtimeBackend** | 与实时多模态模型的持久会话：音频流 + 画面流进，转写/语音/工具调用出 | 按 provider 上限推流；会话时长与上下文要压缩/续连 |
| **PlannerLoop** | 复杂任务的多轮规划：取最新帧 → 模型流式输出 → **每写完整一行命令就派发执行** | 必须有 StreamGuard 防重复/乱序导致重复点击 |
| **FastDecider** | 小模型回答 yes/no：「按钮亮了吗」「弹窗还在吗」「目标是这个吗」 | 便宜、快，用来替代大模型每步重看全屏 |
| **SafetyGate** | 风险分级、确认、密码框/敏感窗口遮罩、急停、人机共控 | 同步判定，不能等离线审核 |
| **ActionExecutor** | 统一命令语法解析 → 元素优先、坐标兜底 → 下发 helper | 一条命令一个语义，不允许多义 |

### 2.2 传输协议草案

一条 WebSocket，文本帧承载事件，二进制帧承载媒体：

```jsonc
// 事件信封
{ "type": "session.create", "id": "e1", "session": "s1", "ts": 1797670000000,
  "data": { "platform": "windows", "mode": "background", "caps": ["draw", "ax"] } }

// 媒体帧：13 字节头 + JPEG/Opus
//  1B kind(1=video,2=audio) | 4B session 序号 | 4B frame 序号 | 4B 时间戳ms
```

主要事件（`client → brain`）：`session.create`、`frame`、`audio`、`input.text`、`input.cancel`、`confirm.answer`、`stop`
主要事件（`brain → client`）：`session.created`、`plan`、`act`、`draw`、`say`、`answer`、`confirm.request`、`task.updated`、`usage`

规则：
- 未知字段一律拒绝（`additionalProperties: false`），避免两端漂移。
- 所有事件带 `epoch`，epoch 不匹配的动作直接丢弃。
- 二进制媒体帧不参与 JSON 校验，只有 13 字节头受约束。

---

## 3. 技术选型与理由

### 3.1 实时后端对比

| | Gemini Live | OpenAI Realtime | Qwen Omni Realtime |
|---|---|---|---|
| 原生视频输入 | ✅ 视频流 | ❌ 只能塞 `input_image` 静态图 | ⚠️ `input_image_buffer`，≤2 帧/秒 |
| 视频帧率上限 | **1 fps** | 0.5 fps（操作后 2.5 fps burst） | 1 fps |
| 音频输入 | 16 kHz PCM | 24 kHz PCM | 16 kHz PCM |
| 服务端 VAD / 打断 | ✅ | ✅ 最成熟 | ✅ |
| function calling | ✅ | ✅ | ⚠️ 文档未确认 |
| 上下文处理 | 2 分钟音视频窗口 + 压缩 | 128K，需主动删旧图 | 同 OpenAI 形状 |
| 成本 | **最低** | 最贵 | 最便宜 |
| 成熟度 | 生产可用 | 生产可用 | 实验（作者标注未测） |

**结论：Gemini Live 为主，OpenAI Realtime 为备选。** 理由不是「最强」，而是**只有 Gemini Live 原生把画面当视频流吃**，最接近 Skydive 的形态；OpenAI Realtime 的「每帧一张图 + 删旧图」是在没有视频输入时的工程妥协。

### 3.2 帧策略

| 场景 | 抓屏 | 推给模型 |
|---|---|---|
| 画面静止 | 15 fps 本地抓，只做帧差 | 不推 |
| 小范围变化（菜单、光标旁） | 同上 | 推**裁剪区域** |
| 大范围变化（切窗口、翻页） | 同上 | 推整帧 |
| 刚执行完动作后 1–2 秒 | 同上 | 短时提帧（按 provider 上限） |
| 长任务空转 | 降到 2–5 fps | 不推 |

**目标：模型看到的永远是「当前屏幕」**，而不是队列里积压的旧帧。

### 3.3 执行策略

| 模式 | 手段 | 是否抢鼠标 | 用途 |
|---|---|---|---|
| `background` | UI Automation Invoke/Value/SetFocus | ❌ 不抢 | **默认**，后台静默操作 |
| `drive` | SendInput 真实键鼠 | ✅ 抢 | 需要真实鼠标轨迹、拖拽、游戏/画布 |
| `guide` | 只画圈/箭头/标注 | ❌ | 教用户怎么做，AI 不动手 |
| `dry-run` | 只规划不执行 | ❌ | 首次体验、演示、测试 |

---

## 4. 延迟预算

以「用户说完话」为零点，目标值（p50）：

| 阶段 | 目标 | 说明 |
|---|---|---|
| 语音端点判定 | 200–400 ms | VAD 静音阈值 |
| 上行 + 模型首响应 | 200–400 ms | Realtime 会话常连，无需建连 |
| 首个动作下发 | 100–200 ms | 模型直接给工具调用 |
| helper 执行确认 | 20–60 ms | UIA 元素操作比 SendInput 快 |
| **首击合计** | **0.5–0.9 s** | Skydive 官方实测 ~0.5 s |
| 首条文字答复 | 0.6–1.2 s | |
| Planner 路线首击 | 1.0–2.0 s | 取决于模型首 token |

**诚实说明**：Planner 路线（v0.1.1 的演进版）首击无法进 1 秒内，因为它每次都要等一次完整模型请求的首 token。要做到 0.5–0.9 s，必须走 Realtime。

---

## 5. 安全与隐私

### 5.1 分级

| 级别 | 例子 | 处理 |
|---|---|---|
| L0 只读 | 看屏、找元素、回答 | 直接做 |
| L1 可逆 | 滚动、移动、聚焦、开关 UI | 直接做，记日志 |
| L2 有副作用 | 点击、输入、提交表单 | 默认做，可配置为确认 |
| L3 不可逆/对外 | 付款、删除、发送消息、安装、提权、改账号 | **必须确认** |

### 5.2 硬性规则

- **人机共控**：检测到物理键鼠输入 → epoch+1 → 丢弃所有排队动作。已发出的动作可能跑完，但不再补发。
- **急停**：F9；Esc 连按两次；HUD 红色停止按钮。三者在 helper 层实现，不依赖模型。
- **隐私遮罩**：密码框、支付页、系统凭据窗口在**离开本机前**涂黑；无法确认时**不推帧**。
- **模式护栏**：`guide` 模式由客户端自己拒绝任何输入注入命令，不管 brain 发什么；无 UI 的客户端拒绝所有 `confirm.request`。
- **不落盘**：连续帧只存在内存环形缓冲，不写 DSH 附件（与 v0.1.1 的「每步截图存附件」相反）。
- **首次授权**：第一次推流前明确告知「屏幕画面、麦克风、前台应用名会发给 X」，用户接受一次。

---

## 6. 成本模型

> 所有价格取自公开价目表（2026-12 口径），token 换算为**估算假设**，实际以 provider 计费为准。

### 6.1 单价表（USD / 1M tokens）

| 模型 | 文本入 | 音频入 | 图像入 | 文本出 | 音频出 |
|---|---:|---:|---:|---:|---:|
| gemini-live-1 | 0.75 | 3.00 | 1.00 | 4.50 | 12.00 |
| gemini-live-duplex-1 | 1.50 | — | — | 7.50 | — |
| gpt-realtime-2.1 | 4.00 | 32.00 | 5.00 | 24.00 | 64.00 |
| gpt-realtime-2.1-mini | 0.60 | 10.00 | 0.80 | 2.40 | 20.00 |
| qwen3.8-omni-flash-realtime | 0.23 | 0.93 | 0.23 | 0.70 | 1.87 |
| gemini-3.5-flash-lite（判定用） | 0.30 | 0.30 | 0.30 | 2.50 | 2.50 |

按分钟计费的模型：`gemini-live-duplex-1` = **$0.105/分钟**（$6.3/小时）。
语音转写（兜底路线）：`gpt-4o-mini-transcribe` = $0.003/分钟；`gpt-4o-transcribe` = $0.006/分钟。

### 6.2 换算假设

| 量 | 假设值 | 依据 |
|---|---|---|
| 音频 token | **32 tokens / 秒**（≈1,920 / 分钟） | 实时音频接口的常见换算 |
| 视频 token | **66 tokens / 帧**（低分辨率） | 低 media resolution |
| 视频帧率 | **1 fps**（Gemini Live 上限） | provider 限制 |
| 用户说话占比 | 20% | 常态对话 |
| 助手语音输出占比 | 5% | 只回短句 |
| 上下文计费 | 每轮按当前上下文窗口整段计费 | 实时接口的计费方式 |
| 上下文窗口 | 压缩后约 60 秒音视频 ≈ 5,900 tokens | 2 分钟上限的一半，留余量 |

### 6.3 场景成本：1 小时连续会话

**Gemini Live（推荐配置）**

| 项 | 用量 | 单价 | 成本 |
|---|---|---:|---:|
| 音频输入 | 0.2 × 3600 × 32 = 23,040 tok | $3.00/M | $0.069 |
| 视频输入 | 3,600 帧 × 66 = 237,600 tok | $1.00/M | $0.238 |
| 上下文重复计费（音频） | 120 轮 × 1,920 = 230,400 tok | $3.00/M | $0.691 |
| 上下文重复计费（图像） | 120 轮 × 3,960 = 475,200 tok | $1.00/M | $0.475 |
| 语音输出 | 0.05 × 3600 × 32 = 5,760 tok | $12.00/M | $0.069 |
| 文本（提示 + 工具） | ≈ 60,000 tok | 混合 | ≈ $0.10 |
| **合计** | | | **≈ $1.65 / 小时** |

**对照：**

| 方案 | 1 小时成本 | 备注 |
|---|---:|---|
| Gemini Live | **$1.65** | 1 fps 视频 + 音频 |
| gpt-realtime-2.1-mini | ≈ $3.0–4.0 | 0.5 fps 静态图，图按张计费 |
| gpt-realtime-2.1 | ≈ $12–20 | 音频 $32/M + 图 $5/M，最贵 |
| gemini-live-duplex-1 | $6.30 | 按分钟 $0.105 |
| **Skydive（官方，Default 档）** | **$4.62** | Pro 100/200/500 折算均为 $4.62/h |
| **Skydive（官方，Fastest 档）** | **$42.74** | Pro 500 每周额度从 25h 降到 2.7h |

> 结论：**用 Gemini Live 能做到比 Skydive Default 档便宜约 2.8 倍**，代价是帧率只有 1 fps。这不是「更省钱」，而是「买不到 30 fps 管道，只能买 1 fps」。

### 6.4 场景成本：单个任务

Planner 路线（DSH 默认视觉模型）成本按「模型调用次数 × 每次一张图 + 文本」计：

| 任务类型 | 调用次数 | 图 | 成本区间 |
|---|---:|---|---:|
| 简单（滚动、聚焦、查找） | 1–2 | 1–2 张 | $0.002–0.02 |
| 中等（点输入框 + 输入 + 提交 + 确认） | 3–6 | 3–6 张 | $0.02–0.08 |
| 复杂（跨应用多步 + 反复确认） | 10–30 | 10–30 张 | $0.08–0.30 |

Realtime 路线按「会话分钟数」计：一个 2 分钟任务 ≈ **$0.055**（Gemini Live）。

### 6.5 月度成本场景

按每天使用 30 分钟、每月 22 个工作日：

| 使用强度 | 月会话时长 | Gemini Live | Skydive Default 折算 |
|---|---:|---:|---:|
| 轻度（每天 10 分钟） | 3.7 小时 | **$6.1** | $17 |
| 中度（每天 30 分钟） | 11 小时 | **$18.2** | $51 |
| 重度（每天 2 小时） | 44 小时 | **$72.6** | $203 |

> Skydive 的 $4.62/h 是「订阅折算」，不是可自由购买的按量价；上表只是同口径对比。

### 6.6 成本控制策略（必须实现）

| 策略 | 效果 | 实现位置 |
|---|---|---|
| 静止不推帧 | 静止场景视频成本 → 0 | PerceptionHub |
| 只推变化区域 | 小变化场景图像 token 降 5–20 倍 | PerceptionHub |
| 自适应帧率 | 空闲降到 2 fps，操作后短时提帧 | PerceptionHub |
| 上下文压缩 | 避免上下文线性膨胀（最大的成本杀手） | RealtimeBackend |
| 小模型做判定 | 用 flash-lite 替代大模型重看全屏 | FastDecider |
| 会话时长上限 | 单次会话默认 10 分钟，超时提示续费/继续 | SessionOrchestrator |
| 空闲自动断连 | 无语音无动作 60 秒断开实时会话 | SessionOrchestrator |
| 本地模型可选 | Ollama 本地视觉模型做判定，零边际成本 | FastDecider |
| 用量面板 | 实时显示本会话已花多少、折算多少分钟 | HUD |

### 6.7 商业化定价设计（若做成产品，待定）

参照 Skydive 的「额度池」而非 token 计费，用户更容易理解：

| 档位 | 价格 | 含时长 | 折合 | 目标用户 |
|---|---:|---:|---:|---|
| 免费 | $0 | 每周 30 分钟（Default） | — | 试用 |
| 标准 | $12/月 | 每月 10 小时 | $1.2/h | 个人日常 |
| 专业 | $39/月 | 每月 40 小时 | $0.98/h | 重度个人 |
| 团队 | $99/月 | 每月 150 小时（共享） | $0.66/h | 小团队 |

说明：
- 毛利率按 Gemini Live 实测成本 $1.65/h 与定价 $0.66–1.2/h 对比，**标准/专业档在成本价以下**，需要靠「静止不推帧 + 裁剪 + 空闲断连」把实际成本压到 $0.3–0.5/h 才有毛利。这是这套产品最大的商业风险。
- 更稳妥的做法是**不自建计费**，让用户自带 API Key（BYOK），产品只收订阅费；这样成本风险转移给用户，也符合开源/开发者工具的定位。
- 如果做 BYOK，定价可以是 $5–15/月 的软件订阅，或一次性买断。

> **建议：v2 先做 BYOK + 用量面板，不做自有计费。** 等实际使用数据出来再决定是否做额度池。

---

## 7. 里程碑与验收

| 里程碑 | 内容 | 验收标准 |
|---|---|---|
| **M1 流式内核** | WebSocket 事件协议、连续抓屏环形缓冲、PlannerLoop 逐行执行、epoch 取消、F9 | 打字下指令，模型边生成边执行；首击 < 1.2 s；连续 50 次无重复执行 |
| **M2 连续语音** | 麦克风流、VAD、按住说话、流式转写接口、插话打断（当前 DSH 批量 STT 作为兜底；真实 streaming provider 在 M6 验证） | 说话中途改口能立即转向；说完 1 s 内开始动作 |
| **M3 Realtime 后端** | Gemini Live 接入、工具调用、上下文压缩、会话续连（代码已落地；真实 API 验证在 M6） | 纯语音连续完成 3 个跨应用小任务，无需打字 |
| **M4 Skydive 式交互** | 虚拟光标、目标高亮、画圈/箭头/步骤徽标/答案卡、background 模式 | AI 操作时用户鼠标不被抢走，可随时接管 |
| **M5 安全与打磨** | 风险分级、确认流、密码框遮罩、敏感应用黑名单、四种运行模式、多屏、成本面板 | 红队用例不通过不允许执行；成本面板先给本地估算，真实账单误差 < 15% 留到 M6 校准 |
| **M6 真实 API 联调（发布前）** | 功能全部完成（M1–M5）后，用真实 API Key 联调外接适配器；不是新功能，而是发布前的真实验收门 | 真实 Key 下验证鉴权、音视频参数、工具调用、打断/取消、错误与限流、usage 与费用；未通过的供应商明确标记为未验证/实验，不对外宣称已支持 |

> **M6 的边界**：M1–M5 的功能开发不等待外部语音/Realtime 的 Key，先用 mock/fake provider 做自动化测试；真实的 Gemini Live / OpenAI Realtime / STT 联调统一放到 M6，等用户配好 Key 后再做。M6 不改 M1–M5 的接口，只负责用真实供应商校准适配器、延迟与成本。**首批只验证 Gemini Live 与 OpenAI Realtime**；Planner 继续跟随 DSH 默认模型，不对「市面上所有大模型 API Key」作一次性全量支持承诺，其他供应商按适配器逐步扩展。

---

## 8. 风险与待决

| 风险 | 影响 | 缓解 |
|---|---|---|
| 拿不到 30 fps 连续视频推理管道 | 体验天花板低于 Skydive | 接受差距；用 1 fps + 帧差 + 小模型判定逼近 |
| Realtime 成本失控 | 长会话烧钱 | 静止不推帧、裁剪、空闲断连、时长上限 |
| 连续推流的隐私风险 | 整个屏幕实时外发 | 首次授权、遮罩、暂停开关、本地模型选项 |
| Windows 抓屏性能 | GDI 撑不住 15 fps | 换 Windows.Graphics.Capture / DXGI |
| 实时安全没有人工窗口 | 误操作不可逆 | 同步安全网关 + L3 强制确认 + 人机共控 |
| 第三方 key 依赖 | 用户配置门槛 | 支持 BYOK + 本地模型降级 |

**已拍板（2026-12-19）：**

1. Realtime 首选 **Gemini Live**，设置页可切换到 OpenAI Realtime。
2. 默认执行模式 **background**，设置页可切换 drive / guide / dry-run。
3. **直接覆盖升级** v0.1.1（同包名升版本号），不新建目录/包/仓库。
4. **版本号直接升到 `2.0.0`**（破坏性重构，用大版本号表达）。
5. **设置入口**：在 DSH 侧边栏「设置」里新增一条**本插件专属的侧边栏条目**，点进去就是这个插件的全部配置页（模型切换也在这里），见 §10。
6. **设置页要做「用量/花费」面板**（已确认要），见 §10.2 第 4 组。
7. **`docs/V2-DESIGN.zh.md` 只随 GitHub 仓库发布，不进入 npm 包**；npm 包内只保留插件详情页需要的 `docs/DETAIL.md` 与 `docs/DETAIL.zh.md`（见 §12）。

**待确认：无。** 设计阶段的所有决策已闭环。

---

## 9. 附录：与 Skydive 的能力对照

| 能力 | Skydive | 本方案 v2 | 差距 |
|---|---|---|---|
| 连续视频流 | 30 fps H.264 | 1 fps（Gemini Live） | 帧率差 30 倍 |
| 音频 | 48 kHz Opus 实时 | 16 kHz PCM 实时 | 采样率差异，语音够用 |
| 传输 | WebRTC（LiveKit） | WebSocket | 延迟略高，局域网可接受 |
| 全双工 | ✅ 边听边说边做 | ✅（Realtime） | 接近 |
| 中途改指令 | ✅ | ✅ | 接近 |
| 首击延迟 | ~0.5 s | 0.5–0.9 s | 慢 0.0–0.4 s |
| 长任务 | 依赖云端连续流 | Planner 补齐 | 更稳，但更慢 |
| 屏幕标注 | ✅ 画圈/箭头/答案卡 | ✅ 计划支持 | 接近 |
| 后台静默操作 | ❌ 抢鼠标 | ✅ UIA 可选 | **我们更强** |
| 平台 | macOS / Windows | Windows 优先 | — |
| 计费 | 订阅额度池 | BYOK / 用量面板 | — |


---

## 10. 设置页设计

> **一句话：本插件在 DSH 的「设置」里拥有自己独立的一条侧边栏条目，点进去就是本插件的完整配置页。**
> 所有配置——包括 Realtime 后端在 Gemini Live 与 OpenAI Realtime 之间的切换、各类模型选择、API Key、运行模式、隐私与安全、用量——**全部集中在这一个页面里**，不再分散到别处。

### 10.1 放在哪里

DSH 侧边栏「设置」里已有的条目（账号与余额、通用设置、模型、电脑操控、Agent 预设、视频皮肤、Trae、桌宠配置、WorkBuddy、豆包、回忆重建、桌面控制、MCP 连接器、bili 设置、侧边卡片）由**不同插件各自注册**，属于各自的插件，互不覆盖。

本插件要做的，就是在这一列里**再加一条自己的**（例如显示为「Desktop Pilot」），点进去是下图这个插件自己的配置页。

本插件通过 Client 侧的 `settings.section` 槽位注册自己的页面：

```js
ctx.slots.inject('settings.section', () => ctx.slots.register({
  name: 'settings.section',
  id: 'dsh-desktop-pilot-settings',
  order: 120,          // 排在「桌面控制」之后
  label: () => locale.settingsTitle,   // 「Desktop Pilot」
}, DesktopPilotSettings))
```

说明：
- `settings.section` 是 list 型槽位，`id` 必填、`order` 可选、`label` 可以是函数（跟随语言切换）。
- 现有「桌面控制」条目属于 `dsh-computer-use-win`，是另一个插件；本插件注册自己的一条，**不要试图复用或覆盖它**。
- 图标可选：通过 `settings.section.icon` 槽位按同名 id 提供。
- **模型切换是这一页里的一个分组**（§10.2 第 2 组），不是单独再开一个入口。

### 10.2 页面结构（四个分组）

```
Desktop Pilot 设置
├─ 1. 运行模式
│   ├─ 语音决策路径：Native Live（默认，Realtime 直连）/ Planner（只用 DSH 模型）
│   ├─ 执行模式：background（默认）/ drive / guide / dry-run
│   ├─ 默认帧率：自适应（默认）/ 1 fps / 2 fps
│   ├─ 会话时长上限：10 分钟（默认，可改 5–30）
│   └─ 空闲断连：60 秒（默认，可改 30–300）
├─ 2. 模型与密钥
│   ├─ Realtime 后端：Gemini Live（默认）/ OpenAI Realtime / 关闭（只用 Planner）
│   ├─ Gemini API Key：输入框 + 测试连接
│   ├─ OpenAI API Key：输入框 + 测试连接
│   ├─ Planner 模型：跟随 DSH 默认（默认）/ 指定 provider+model
│   ├─ FastDecider 模型：Gemini Flash-Lite（默认）/ 本地 Ollama / 关闭
│   ├─ 语音识别（STT）：跟随 DSH speechToText / 指定 Provider / 关闭
│   └─ Realtime 语音回放：开启（默认）/ 关闭
├─ 3. 隐私与安全
│   ├─ 首次推流授权：已授权 / 撤销
│   ├─ 密码框遮罩：开（默认，不可关）
│   ├─ 敏感应用黑名单：文本框（每行一个进程名）
│   ├─ 高风险动作确认：L3 必确认（默认不可关）
│   ├─ 物理输入抢占：暂停 AI（默认）/ 忽略
│   └─ 急停键：F9（默认）/ Esc×2 / 自定义
└─ 4. 用量与诊断
    ├─ 用量/花费面板（已确认要做）
    │   ├─ 本会话：已用时长、估算花费、请求次数、帧数
    │   ├─ 本月累计：按 provider 分列（DSH 套餐 / Gemini / OpenAI）
    │   ├─ 当前配置的估算 $/小时（随模型与帧率联动）
    │   └─ 按次任务拆分（简单 / 中等 / 复杂）
    ├─ 连接状态：helper 运行中 / 屏幕权限 / 麦克风权限
    └─ 导出诊断报告（不含密钥与屏幕内容）
```

> 「用量/花费」面板：已确认要做。数据来源是各 provider 返回的 usage 字段实时累加；DSH 套餐与 Gemini/OpenAI 分列显示，避免用户误以为都算在 DSH 里。

### 10.3 配置持久化

> **实施说明（M5）**：本轮把非密钥设置保存到插件自己的 `~/.dsh/dsh-desktop-pilot/settings.json`（可用 `DSH_DESKTOP_PILOT_SETTINGS` 覆盖），避免设置变更触发整插件重启；API Key 仍走 DSH `credentials` 服务（回退环境变量），不写进该文件。设置页通过同源 `/settings`、`/api-key` 路由读写，没有直接改写 profile 的 `cordis.patch.yml`。后续若把这些字段并入 DSH 插件配置体系，再迁移到 `configEditor`。

按 DSH 规范，**不直接改写 profile 的 `cordis.patch.yml`**，可用配置编辑器：

```js
const entry = ctx.fiber.entry
const editor = ctx.get('configEditor')
if (!entry || !editor) throw new Error('当前 profile 不支持保存配置')
await editor.edit(entry, current => ({ ...current, realtimeBackend: 'openai' }))
```

- 普通字段改动会**重启本插件**，由 `apply` 重建状态；
- 高频变动字段（如当前会话帧率）用 `.volatile()` 声明，原地生效；
- **API Key 不进 config**，存 `ctx.credentials.modifyRecord()` 记录（`credentials` 需在 `inject` 里声明或 `ctx.get('credentials')` 读取）。

### 10.4 配置 Schema（草案）

```ts
export const Config = Schema.object({
  mode: Schema.union(['background', 'drive', 'guide', 'dry-run']).default('background'),
  brainMode: Schema.union(['native', 'planner']).default('native'),
  realtimeBackend: Schema.union(['gemini', 'openai', 'off']).default('gemini'),
  geminiModel: Schema.string().default('gemini-live-1'),
  openaiModel: Schema.string().default('gpt-realtime-2.1'),
  plannerFollowDefault: Schema.boolean().default(true),
  plannerProvider: Schema.string().default(''),
  plannerModel: Schema.string().default(''),
  deciderKind: Schema.union(['gemini-flash-lite', 'ollama', 'off']).default('gemini-flash-lite'),
  sttKind: Schema.union(['dsh', 'provider', 'off']).default('dsh'),
  ttsEnabled: Schema.boolean().default(true),
  targetFps: Schema.number().default(0),        // 0 = 自适应
  sessionLimitMinutes: Schema.number().default(10),
  idleDisconnectSeconds: Schema.number().default(60),
  redactPasswords: Schema.boolean().default(true),
  sensitiveApps: Schema.array(Schema.string()).default([]),
  confirmHighRisk: Schema.boolean().default(true),
  physicalInputInterrupt: Schema.boolean().default(true),
  emergencyKey: Schema.string().default('F9'),
})
```

---

## 11. 模型配置：到底牵扯多少东西

**是的，确实牵扯模型配置，而且是这套架构里最容易让人踩坑的部分。** 一共涉及 **4 类模型 + 2 类密钥 + 1 个可选本地模型**。

### 11.1 四类模型的角色分工

| 角色 | 用途 | 候选 | 是否必需 |
|---|---|---|---|
| **Realtime 模型** | 连续听音频 + 看画面，直接调工具、直接说话 | Gemini Live / OpenAI Realtime | 可选（关掉就退化成 Planner 模式） |
| **Planner 模型** | 复杂多步任务的规划，流式输出命令 | DSH 默认视觉模型 | **必需**（长任务靠它） |
| **FastDecider 模型** | 快速 yes/no：「按钮亮了吗」「弹窗还在吗」 | Gemini Flash-Lite / 本地 Qwen3-VL 2B | 可选（关掉就每步都问大模型，变慢变贵） |
| **STT 模型** | 把语音转成文字（Realtime 关闭时才需要） | DSH `speechToText` 已配置的 Provider | 可选（关闭则只能打字） |
| **TTS 模型** | 让 AI 说话（Realtime 自带语音时可不用） | 系统语音 / 云端 TTS | 可选 |

### 11.2 两类密钥

| 密钥 | 用途 | 存在哪 |
|---|---|---|
| `GEMINI_API_KEY` | Gemini Live + Flash-Lite 判定 | `ctx.credentials` 记录，不进 config |
| `OPENAI_API_KEY` | OpenAI Realtime | 同上 |
| （DSH 默认模型的 key） | Planner | 已在 DSH 模型设置里，本插件不碰 |

### 11.3 三种可选的模型组合

| 组合 | Realtime | Planner | Decider | 体验 | 成本/h |
|---|---|---|---|---|---:|
| **推荐（默认）** | Gemini Live | DSH 默认 | Gemini Flash-Lite | 最接近 Skydive | ≈$1.65 |
| 省钱 | 关闭 | DSH 默认 | 关闭 | 回合制，比 v0.1.1 快但不够连续 | ≈$0.1 |
| 全本地 | 关闭 | 本地视觉模型 | 本地 Qwen3-VL | 隐私最好，速度最慢 | ≈$0 |

**默认策略**：装了 Gemini Key 就自动启用 Realtime；没装就退到 Planner 模式并在设置页提示「配置 Gemini Key 可获得连续交互」。**不允许因为缺 Key 就无法使用**——这跟现在语音不可用时仍能打字是同一个原则。

### 11.4 与 DSH 模型体系的冲突点

这是必须提前想清楚的：

1. **Planner 用 DSH 默认模型**：`ctx.agentDefaultModel.currentSelection()` 拿到当前 provider/model，走 `ctx.llm.stream()`。好处是不额外要 key；坏处是用户切到不支持图片的模型就会失败，需要在设置页显示「当前 Planner 模型是否支持视觉」的检测结果。
2. **Realtime 不走 DSH 模型体系**：Gemini Live / OpenAI Realtime 都是独立 API，DSH 的 `ctx.llm.stream()` 不支持连续音视频流。所以这是**第二套模型配置**，必须在设置页单独管，且要明确告知用户「这部分费用不在 DSH 套餐内」。
3. **两套 key 的计费是分开的**：DSH 套餐 + Gemini/OpenAI 直付。用量面板要把两者分开显示，避免用户误以为都算在 DSH 里。
4. **模型能力差异**：Gemini Live 视频上限 1 fps、音频 16 kHz；OpenAI Realtime 不吃视频、只能塞静态图、音频 24 kHz。切换后端时**帧策略、音频重采样、上下文管理都要跟着变**，不能只换 URL。

### 11.5 设置页需要做的模型相关交互

| 交互 | 说明 |
|---|---|
| 测试连接 | 每个 Key 旁一个「测试」按钮，调一次最轻量的请求验证有效性 |
| 能力探测 | Planner 模型选中后，检测是否支持图片输入，不支持则红字提示 |
| 后端切换确认 | 从 Gemini 切 OpenAI 时提示「视频将从 1 fps 流改为静态图，体验会变化」 |
| 缺 Key 降级提示 | 未配 Gemini Key 时，Realtime 选项置灰并显示「配置后可启用连续交互」 |
| 用量分列 | 用量面板按「DSH 套餐 / Gemini / OpenAI」三列显示 |
| 成本预估 | 显示当前配置下的大致 $/小时，帮用户理解选择代价 |

---

## 12. 版本与发布策略（已定）

- **包名不变**：`dsh-desktop-pilot`，npm 上直接发新版本。
- **版本号**：**`2.0.0`**（已拍板；破坏性重构用大版本号表达）。
- **不新建目录**：v2 代码直接替换现有 `index.js` / `client.js` / `lib/`，git 历史保留，需要时可 `git revert` 或 `git checkout 6937ae3` 回到 v0.1.1。
- **设置入口**：在 DSH 设置侧边栏新增一条本插件专属条目（§10），模型切换等全部配置集中在该页。
- **文档发布范围（已拍板）**：`docs/V2-DESIGN.zh.md` **只进 GitHub 仓库，不进 npm 包**；npm 包里只保留插件详情页需要的 `docs/DETAIL.md`、`docs/DETAIL.zh.md`。实现方式：`package.json` 的 `files` 中 `"docs"` 改为显式的 `"docs/DETAIL.md"`、`"docs/DETAIL.zh.md"`，并在 `scripts/check-package.mjs` 加一条断言防止回归。
- **发布前检查**：`npm run check` 必须全绿；`npm pack --dry-run` 的文件清单中不得出现 `V2-DESIGN.zh.md`。
- **迁移影响**：v0.1.1 的 4 条 HTTP 路由（`/status`、`/transcribe`、`/command`、`/stop`）在 v2 中会变为 WebSocket + 少量 HTTP 并存，属于破坏性变更，需要在 README 写清升级说明。

---

## 13. 实施状态（M1–M5 与 Native Live 已落地；M6 未完成，2026-12-23）

- **M1 已落地**：`lib/v2/` 下的 `engine.js`（PlannerLoop 流式逐行执行、epoch/F9 取消、usage 累加）、`perception.js`（连续抓屏环形缓冲）、`streaming.js`（增量 JSON 对象解析 + StreamGuard 去重）、`ws-server.js`（最小 RFC 6455 服务端）、`prompt.js`（JSON Lines 提示词）；`native/DesktopPilotHelper.ps1` 增加 `watch.start` / `watch.stop` / `frame` 与帧差 generation；`index.js` 通过同源 WebSocket `/api/dsh-desktop-pilot/stream` 广播事件；`client.js` 通过该 WebSocket 提交指令、停止并接收状态。
- **M2 已落地（代码）**：`audio.js`（13 字节媒体头 + PCM16/WAV + RMS）、`vad.js`（能量 VAD 分段）、`stt.js`（STT 提供者边界 + DSH `speechToText` 批量适配器）、`voice.js`（VoiceBus：连续聆听/按住说话、pre-roll、partial/final 转写事件、语音打断、命令启动）；HUD 通过 WebSocket 上传 16 kHz PCM 分片，`status.voice` 在无语音服务时禁用麦克风并提示打字。
- **M3 已落地（代码，真实 API 未验证）**：`lib/v2/realtime/` 下的 `config.js`（M3 环境变量配置，M5 起接入设置/凭据）、`prompt.js`、`tools.js`（act/task/say）、`provider-base.js`、`gemini-live.js`、`openai-realtime.js`、`service.js`，以及 `lib/v2/ws-client.js`（支持 Authorization 头的自研 WebSocket 客户端）。VoiceBus 在 Realtime 可用时把音频路由到 provider；RealtimeService 共享 `PerceptionHub`（引用计数）、按 provider 上限推屏帧、执行工具调用、处理语音打断与 F9、转发 transcript/usage/reconnect 事件；Gemini Live 配置 `sessionResumption` 与 `contextWindowCompression`，OpenAI Realtime 用 `keep_images` 删除旧图像项。M3 时后端/模型/Key 走环境变量；M5 已将主路径迁到设置页 + `ctx.credentials`，环境变量保留为回退。
- **M4 已落地（helper 级验证，真实 DSH HUD 端到端未验证）**：`lib/v2/actions.js` 定义 `background`（默认）/`drive`/`guide`/`dry-run` 与覆盖层几何；`native/DesktopPilotHelper.ps1` 增加 UI Automation / Win32 后台点击与文本输入、物理输入检测（`poll.userInput`）、独立 STA 线程的透明鼠标穿透覆盖层（虚拟光标、目标高亮/椭圆/箭头、步骤徽标、答案/确认卡；`WDA_EXCLUDEFROMCAPTURE`，不抢焦点）。默认 `background` 不移动真实鼠标；检测到物理键鼠输入会停止 Planner 任务，Realtime 侧暂停动作但保留语音会话。**未验证**：真实 DSH HUD 经默认视觉模型完成端到端 tasks、真实 Gemini/OpenAI、真实 STT、多屏、安全确认流；`background` 目前只保证单击左键，拖动/右键/双击会返回错误，部分控件可能需要切到 `drive`。
- **M5 已落地（代码、自动化与真实 helper 隐私/多屏参数验证）**：`lib/v2/settings.js`（默认值、原子 JSON 持久化、DSH `credentials` 优先/环境变量回退、掩码状态）、`lib/v2/safety.js`（L0–L3 风险分类、L3 强制确认、敏感窗口/应用名单）、`lib/v2/usage.js`（按 token 模态本地估价、月度账本、任务复杂度拆分）；设置页注册在 `settings.section`（id `dsh-desktop-pilot-settings`，order 120），通过同源 `/api/dsh-desktop-pilot/settings`、`/api-key`、`/usage` 读写。`engine.js` 增加首次推流授权、确认答复、风险提示与审批后执行；`realtime/service.js` 增加相同确认流、会话时长/空闲断连；`native/DesktopPilotHelper.ps1` 增加多屏选择、密码框/敏感窗口遮罩和 `privacy.configure`。真实 helper 测试已验证敏感窗口阻断截图、Win32/UIA 密码框遮罩和 UIA 密码字段 Name 脱敏。设置页/模式切换已替换原来的环境变量主路径，环境变量仍作为兼容回退。
- **Native Live 已落地（代码与自动化，真实 API 未验证）**：`settings.brainMode` 默认 `native`、`ttsEnabled` 默认 `true`；`realtime/service.js` 在 audio 输出时把 `realtime.audio` 二进制帧转发给客户端；`voice.js` 在 Native Live 且 Realtime 连接时直接把 PCM 路由到 Realtime；`index.js` 的 `input.text` 已连接 Realtime 时走 `sendText`，否则回退 DSH 当前模型；Native Live 工具列表只保留 `act` / `say`，不再转交 Planner；`client.js` 用 WebAudio 播放输出音频（可在设置页关闭）。**未验证**：真实 Gemini/OpenAI 的 AUDIO 模态与工具调用、浏览器实际播放/回声、服务端 VAD 打断、重连和延迟；无 Key 时保留 STT/Planner 回退（当前环境无 DSH STT，语音按钮会禁用，打字正常）。
- **HTTP 兼容**：旧的命令/转写/状态/停止同源路由保留并改由 v2 引擎处理；v2 引擎同时提供 WebSocket 事件流，M5 再增加设置/凭据/usage 路由。
- **已知偏差**：M1 仍通过 `ctx.attachments.saveImage` 把每一轮送往模型的帧存为 DSH 附件——当前 `ctx.llm.stream` 的图片块只接受 `ImageAttachmentRef`（持久附件）。连续帧环形缓冲本身只存在内存；「默认不落盘」需要 DSH 提供内存图或附件清理能力后再达成。
- **M2 的真实边界**：本次环境没有可用的 DSH `speechToText`（官方语音 Bundle 未启用/未配置），所以 HUD 的语音按钮会禁用；M2 的 streaming partial 路径由测试中的 mock streaming provider 覆盖，DSH 批量适配器仅有单元测试。真实 STT / streaming provider 的联调与延迟验收统一放到 M6；M3 Realtime 提供另一条原生音频路径，但同样需要真实 Key 验证。
- **M3 的真实边界**：没有真实 Gemini/OpenAI Key，未做真实 API 连接；模型名/endpoint/`responseModalities`、工具调用、音频输出与会话续连行为都需在 M6 验证。Native Live 后默认 `ttsEnabled=true`（请求 AUDIO 输出并由客户端 WebAudio 播放）；**真实播放、回声和 provider 对 AUDIO 模式的行为尚未验证**。
- **M5 的边界**：真实 API 费用校准（M6）、FastDecider 路由、STT 提供者切换、Key 测试连接、诊断报告导出尚未实现；相关设置项已持久化/显示，但当前运行行为仍受 M2/M3 适配器限制；`ttsEnabled` 已接入 Realtime 音频开关。多屏已验证参数传递与 `watch.start(monitor)`，真实第二块显示器、负坐标布局尚未接入测试。
- **M6 未完成（缺 Key）**：用户选择“暂时不提供 Key”，因此真实 Gemini Live / OpenAI Realtime / STT 联调、真实账单校准均未执行。已对照 2026-12 文档复核默认模型与 usage 费率，并把 Gemini provider 的 `realtimeInput.mediaChunks` 修正为 `realtimeInput.audio` / `realtimeInput.video`（单元测试通过，真实 endpoint 未验证）。新增仓库内的 `scripts/m6-live-smoke.mjs`（运行 `node scripts/m6-live-smoke.mjs`，不随 npm 包发布）：仅在环境变量提供 Key 时执行一轮文本连通性冒烟；无 Key 退出码 2。该脚本不覆盖音频/画面/工具/VAD/断线/限流/费用，不能替代 M6 验收。未通过 M6 的供应商继续标为未验证/实验。
- **M1 验收**：自动化测试覆盖「流式先执行后收尾」、同一轮流内去重、换帧再规划、F9 中止、停止后不再执行、动作上限、usage；真实模型与 HUD 的端到端冒烟待做。
- **M6**：真实 API 联调（Gemini Live / OpenAI Realtime / STT）是发布前验收门；当前缺 Key，已完成协议修正、文本冒烟脚本和 Native Live 代码，真实连接、音视频、工具调用、打断、重连、限流与费用仍未验证。无 Key 阶段仍以 mock/fake provider 覆盖自动化测试。
- **自动化测试**：当前为 **9 项包检查 + 98 个测试**（M2 音频/VAD/STT/VoiceBus/WS 语音集成、M3 WebSocket 客户端/两种 Realtime provider/RealtimeService、M4 运行模式/覆盖层投影/物理输入接管、M5 设置/凭据/风险/usage/确认流/隐私与多屏、Native Live 的默认设置/键入直连与回退/音频输出与客户端回放/输出模态）。
