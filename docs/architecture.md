# 架构与选型

## 1. 技术选型

需求核心是“WebView 收起后长期存活 + 完整捕获 WebSocket 收发帧”。因此评估重点是网络层可观测性，而不是体积。

| 方案 | 优势 | 关键问题 | 结论 |
| --- | --- | --- | --- |
| Wails（Go + 系统 WebView） | 体积小、Go 后端、打包简单 | macOS WKWebView / Windows WebView2 / Linux WebKitGTK 内核差异大；无法统一使用 CDP；只能注入 JS hook，页面 CSP、时序与二进制帧处理不可控；后台隐藏时系统 WebView 可能被节流 | 不作为首选 |
| Tauri（Rust + 系统 WebView） | 轻量、安全模型好 | 与 Wails 相同的系统 WebView 差异；缺少稳定的跨平台网络调试协议；更新/窗口生态可用但监控能力不足 | 不选 |
| **Electron（Chromium）** | 三平台同一 Chromium；`webContents.debugger` 直接使用 CDP `Network` 域，覆盖 WebSocket 创建、握手、收发帧、错误、关闭；`backgroundThrottling: false` 保证隐藏窗口中的页面继续运行；更新、窗口、打包生态成熟 | 包体与内存较高；仍需处理 DevTools 连接冲突与平台节流 | **选用** |

最终方案：Electron 45 + TypeScript，主进程负责窗口/配置/监控/更新，渲染进程仅负责本地控制 UI；目标网页放入独立 `WebContentsView`（`persist:target` 分区），不注入桌面桥。

### 实际验证证据（macOS arm64 / Electron 45.6.1）

1. 加载 `http://localhost:8787/` 本地测试页，页面每 2 秒发送 WebSocket 消息。
2. CDP 监控日志捕获到完整序列：
   - `Network.webSocketCreated` → `created`（含 `ws://localhost:8787/ws`）
   - `webSocketHandshakeResponseReceived` → `open`
   - `webSocketFrameSent/Received` → `sent` / `received`（含正文与字节数）
3. 收起面板后连接保持，事件持续落盘（详见 `docs/implementation-plan.md` 的验证记录）。
4. 再次展开，页面计数器未归零、输入框内容保留、连接 ID 未变化，证明未重建 WebView。

> 说明：`electron .` 运行源码时 Electron 在本机报告 `app.isPackaged=true`，因此启动日志会打印实际解析出的 `appRoot`，以此为准。

## 2. 进程与窗口结构

```text
主进程（src/main）
├── main.ts                 单实例、启动、应用根目录/公钥解析
├── appController.ts        IPC、状态、窗口编排、导航策略、生命周期
├── window/
│   ├── ballWindow.ts       透明无边框悬浮球窗口
│   ├── panelWindow.ts      BrowserWindow（本地 UI）+ WebContentsView（目标网页）
│   └── position.ts         多显示器夹紧与面板落点（纯函数，可单测）
├── config/
│   ├── defaults.ts         默认配置
│   ├── schema.ts           校验/规范化/深合并
│   └── store.ts            原子写入、损坏备份恢复
├── monitor/
│   ├── wsMonitor.ts        CDP Network 域 → 统一事件模型
│   ├── eventLog.ts         内存查询缓冲 + JSONL 轮转/保留
│   └── redact.ts           脱敏、UTF-8 截断、二进制预览
├── updater/
│   ├── manifest.ts         清单结构、签名规范化字符串、验签
│   ├── semver.ts           semver 2.0.0 比较
│   └── updater.ts          检查/下载/校验/安装入口
├── security/url.ts         目标与清单 URL 协议校验
└── logging/logger.ts       应用日志

预加载（src/preload/control.ts）
└── contextBridge 暴露最小 ballApi（仅本地控制 UI 可用）

渲染进程（src/ui）
├── ball/                   悬浮球状态与拖拽手势
└── panel/                  工具栏、首次配置、设置、监控视图
```

### 窗口与收起语义

- 悬浮球：`BrowserWindow`，`transparent/frame:false/alwaysOnTop`。拖拽由主进程按屏幕坐标跟随鼠标实现，短按（<5px、<500ms）才触发展开/收起。
- 网页面板：`BrowserWindow` 加载本地 UI，`WebContentsView` 叠加在工具栏下方。收起 = `window.hide()`，WebContents 不销毁、不导航、不断网。
- 设置/监控页：通过 `WebContentsView.setVisible(false)` 隐藏网页层，由本地 UI 覆盖，避免目标网页与设置页面共享权限或相互影响。
- 面板尺寸超过当前屏幕时自动收缩，避免无法操作。

## 3. 状态与 IPC

- 主进程维护唯一状态 `AppState`（配置、窗口、网页、监控、更新），通过 `app:state` 广播；UI 不自行猜测后台状态。
- 所有 IPC 使用 `ipcMain.handle`，并校验 sender 必须是悬浮球或面板的本地 UI；目标网页没有 preload，无法调用任何桌面 API。
- 监控事件通过 `monitor:event` 增量推送；连接状态变化 300ms 节流后合并进 `AppState`。

## 4. 安全边界

- 目标网页：`nodeIntegration:false`、`contextIsolation:true`、`sandbox:true`、无 preload。
- 控制 UI：本地文件 + 最小 `ballApi`，不暴露任意命令执行。
- 导航：仅允许 `http(s)`；同源跳转在应用内，跨域跳转交由系统浏览器（可配置），弹窗一律由主进程决定去向。
- 权限请求全部拒绝；下载一律阻止并提示；不处理/忽略证书错误，维持 Chromium 默认拒绝策略。
- 更新：HTTPS（开发环境仅 localhost HTTP）+ Ed25519 签名 + SHA-256/大小校验；客户端仅内置公钥，私钥只存在发布环境。

## 5. 平台差异

| 能力 | macOS | Windows | Linux |
| --- | --- | --- | --- |
| 悬浮球/面板/拖拽 | 已验证 | 代码同构，未验证 | 未验证 |
| WebSocket CDP 监控 | 已验证 | 预期一致（同一 Chromium） | 预期一致 |
| 开机启动 | `setLoginItemSettings`（仅打包后调用） | 同 API | 未支持 |
| 更新安装 | 打开已校验 dmg/zip，手动安装 | 打开 exe/NSIS 安装器 | 仅定位文件，无自动安装 |
| 后台节流 | 已关闭 Chromium 节流；系统睡眠/断网仍可能断连 | 同上 | 同上 |

未验证平台不会被描述为“已完成”。`electron-builder` 配置已包含 Windows NSIS 与 Linux AppImage，需在目标平台实际构建与验证。
