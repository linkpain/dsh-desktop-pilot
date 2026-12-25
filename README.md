# Desktop Pilot 2.2.0 · Windows 独立版

[GitHub 发布记录](https://github.com/linkpain/dsh-desktop-pilot/releases) · [双端开发计划](docs/ROADMAP.zh.md) · [DSH 插件](https://github.com/linkpain/dsh-desktop-pilot/tree/main)

这是 `standalone` 分支的 Windows x64 便携预览版，与插件 2.2.0 共用模型目录和图片测试。无需安装 DSH、Node.js 或 npm。使用 Windows 10/11 x64、.NET Framework 4.8 和 Windows PowerShell 5.1。当前 EXE 没有代码签名。下载后用 `Get-FileHash .\DesktopPilot-2.2.0-win-x64.exe -Algorithm SHA256` 核对同名校验文件。

![独立版任务窗口](standalone/images/home.png)

## 第一次使用

1. 打开「模型设置」，选服务商预设或自定义接口。支持 Chat Completions、OpenAI Responses、Claude Messages 和 Gemini GenerateContent。核对协议和地址后填写该服务的 API Key，免鉴权服务可留空。切换地址或协议会清空待填密钥与目录。
2. 点击「获取模型」，从右侧列表选择支持图片的模型，或直接输入 ID。点击「测试看图能力」发送一张随机四色图，检查图像输入、JSON、实际响应格式和延迟，可能产生费用。能力未知时可实测。仅支持普通 JSON 的服务请关闭流式响应。测试通过不能保证桌面操作准确。
3. 保存并返回。打开目标应用，关闭不希望被模型看到的窗口，在任务页输入文字，例如「教我在这个表格里筛选数据」。首次建议使用默认的「引导」模式。
4. 点击「开始任务」或按 Ctrl + Enter。主窗口隐藏后，检查右上角浮窗中的共享目标与模型。仅在确认可以发送当前主屏幕画面后允许。拖动标题可以移动浮窗。
5. 通过浮窗暂停、继续或停止。F9 为急停键。停止不会撤销之前的操作。退出应用会结束本次运行组件。

![模型设置](standalone/images/models.png)

| 模式 | 操作方式 |
| --- | --- |
| 引导 | 标出目标，由你操作。点「我已操作，复查」再看新画面。 |
| 预览 | 只给下一步建议，不操作键鼠。 |
| 后台操作 | 优先使用 Windows UI Automation 和窗口消息。控件可能不支持，快捷键仍可能进入前台窗口。 |
| 直接控制 | 使用真实鼠标和键盘。请在测试窗口中尝试，并全程监督。 |

## 隐私与边界

- 每次任务与恢复均需确认共享。指令和主屏截图通过配置的接口直接发给模型服务。即使是引导和预览也需要看屏。使用本机模型时，HTTP 仅允许 localhost 和回环地址。
- 自动操作中的点击、拖动、按键和文本输入需要逐步确认，移动鼠标和滚动等操作可直接进行。对无法复核的操作会停止。隐私遮罩不能保证覆盖所有敏感信息。请勿用于密码、支付、生产系统或不可逆操作。
- 配置保存在 `%LOCALAPPDATA%\DesktopPilot\profile.json`。默认仅在本次打开期间使用密钥。勾选记住后采用当前 Windows 用户的 DPAPI 加密保存。取消勾选并保存即可移除已保存的密钥。任务记录保留在当前窗口中。
- 应用按需将内置运行组件释放到 `%LOCALAPPDATA%\DesktopPilot\runtime` 下独立的会话目录。截图经临时文件交给规划引擎，读入后删除。正常退出时清理会话目录。异常结束可能残留临时文件。
- 当前支持文字指令和主屏。尚未接入独立语音服务、多屏选择或 DSH 模型目录。DSH 注册的模型要通过独立可访问的兼容 API 才能接入。当前为未签名的便携预览程序，未提供安装向导或后台常驻服务。

## 开发与验证

`standalone/Main.xaml` 和 `Monitor.xaml` 定义桌面窗口，`Pilot.cs` 处理交互，`Runtime.cs` 负责配置加密和进程生命周期。界面通过子进程的标准输入输出与 `worker.mjs` 通信，无本地监听端口。规划、图像接口、风险确认和原生助手沿用 `lib/v2` 与 `native` 的实现。本分支标记为 private，避免误发至插件的 npm 包。

在 Windows x64 上使用 [Node.js 24.19.0 官方 win-x64 版本](https://nodejs.org/dist/v24.19.0/win-x64/node.exe) 构建，脚本会核验运行程序和许可证文件的 SHA-256。首次构建需联网获取许可证。若默认 Node 版本不同，可指定 `-NodePath`。在应用「关于与许可」查看 MIT 和 Node.js 第三方许可。

```powershell
npm.cmd run check
.\standalone\build.ps1
$exe = Resolve-Path .\dist\DesktopPilot-2.2.0-win-x64.exe
(Start-Process -FilePath $exe -ArgumentList '--self-test' -Wait -PassThru -WindowStyle Hidden).ExitCode
```

自检返回 0 代表解包、WPF 权限提示、DPAPI、进程通信、原生助手 ping 和拒绝看屏路径通过。自检不采集桌面。使用 `--render-test` 可在空目录离线渲染三个界面示例。模拟测试记录见 [VALIDATION.md](VALIDATION.md)。
