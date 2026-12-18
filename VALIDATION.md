# Desktop Pilot v0.1.0 验证记录

核对日期：2026-12-18（Asia/Shanghai）。本文记录 v0.1.0 的实测；v0.1.1 仅更新版本号与发布后的安装说明，功能代码与 v0.1.0 相同。

本文件只记录实际执行过的检查，以及仍未被覆盖的部分。「源码已实现」「单元测试通过」「在真实 DSH 中观察到」分开写，不互相替代。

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

- 将 `D:\corsurCode\workDay\me\dsh-desktop-pilot` 作为本地 bundle 安装到 DSH `desktop` profile。插件管理器报告包 `dsh-desktop-pilot@0.1.0` 已启用（`application:"applied"`），profile 中该包是本地 link。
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
