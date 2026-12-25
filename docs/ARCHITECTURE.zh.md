# Desktop Pilot 的执行流程

## 从一句指令到一次操作

1. `client.js` 向 DSH 的 `shell.overlay` 和 `settings.section` 注册交互面板与设置页。`index.js` 在已认证的 `/api/dsh-desktop-pilot/` 下提供 HTTP 路由和同源事件流。桌面独立版用 WPF 进程和 `standalone/worker.mjs` 之间的标准输入输出传递消息。
2. Planner 在任务开始时确定模型。每轮由 `lib/v2/perception.js` 请求新画面。`native/DesktopPilotDisplay.cs` 统一显示器编号、物理像素边界与 DPI。`native/DesktopPilotHelper.ps1` 完成捕获、敏感窗口检查和密码框遮罩。
3. 开启控件定位辅助时，`lib/v2/planning.js` 只把临时编号、类型和位置写入提示。控件名称、原生窗口句柄和运行时身份留在本机。截图本身可能包含文字。
4. `lib/v2/engine.js` 解析模型的 JSON Lines，检查坐标、前台窗口、弹窗、目标控件和风险级别。需要确认的动作在用户同意后再次检查。单次后台写入还需要本机生成的一次性引用。
5. `lib/v2/actions.js` 选择执行路径。原生助手执行后读取目标状态，任务循环再用新画面复核。操作结果不明确时，模型不能仅凭画面变化宣称成功。

## 动作协议

| 动作 | 输入与用途 |
| --- | --- |
| `move`、`click`、`double_click`、`right_click` | 用截图像素 `x`、`y` 或本轮 `controlId` 定位。后台模式仅支持单击左键。 |
| `drag` | 使用两组坐标 `x1,y1` 和 `x2,y2`。真实拖动需要直接控制模式。 |
| `scroll` | 可指定位置或本轮控件。正的 `deltaY` 向上，负值向下。 |
| `type` | 传入 `text`。后台输入依赖 UIA ValuePattern，会替换目标字段内容。 |
| `key` | 传入 `keys`，例如 `ctrl+l`。后台模式的组合键仍可能进入前台应用。 |
| `wait` | 用 `ms` 指定等待时间。 |
| `ask_user`、`finish` | 用 `question` 询问用户，或用 `summary` 报告已经核实的结果。 |

截图左上角为原点。原生助手在操作时加上所选显示器的物理偏移。负坐标副屏和缩放后的截图都使用同一套物理像素。临时控件编号只在生成它的那一轮有效。

## 模型、语音与存储

- `lib/v2/dsh-models.js` 读取宿主目录。`model-catalog.js`、`model-protocols.js`、`compatible.js` 与 `vision-probe.js` 负责兼容接口与合成图片测试。可用预设在 `provider-presets.json`。
- 插件语音入口位于 `lib/v2/voice.js`。语音识别结果可以进入 Planner。已连接的 Native Live 会话通过 `lib/v2/realtime/service.js` 接收画面和音频，执行 `act` 或 `say`。实时服务需要独立配置。
- 插件在 `~/.dsh/dsh-desktop-pilot/` 保存 `settings.json` 与 `usage.json`。可用 `DSH_DESKTOP_PILOT_SETTINGS` 和 `DSH_DESKTOP_PILOT_USAGE` 覆盖路径。用量为本地估算。密钥由 DSH 凭据服务管理。
- DSH 模型使用的图片保存为宿主附件。兼容接口直接接收图片。不要提交带有个人信息的测试材料。

## 测试入口

`npm run check` 执行包检查和 Node 测试。Windows 上的 `scripts/check-native.ps1`、`scripts/check-uia.ps1`、`scripts/check-browser.ps1` 分别验证坐标与遮罩、WPF 控件和 WebView2 表单。参见[复测步骤](../VALIDATION.md)与[双端路线图](ROADMAP.zh.md)。
