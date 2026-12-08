# 实施计划与进度

## Phase 0：仓库检查与技术验证 — 完成

- 仓库初始仅有任务说明文件，无既有技术栈。
- 对比 Wails / Tauri / Electron：系统 WebView 无法统一提供 CDP，WebSocket 帧级监控不可靠；选择 Electron。
- 验证：`webContents.debugger` 成功捕获 `webSocketCreated / open / sent / received`，包含连接 URL、方向、字节数与正文。
- 关键修复：先加载 `about:blank` 初始化渲染进程，再 `Network.enable`，最后加载目标页，避免错过首次 `webSocketCreated`。

## Phase 1：桌面窗口 MVP — 完成

- 悬浮球透明无边框窗口、置顶、拖拽、短按点击判定、位置持久化。
- 网页面板 BrowserWindow + WebContentsView，收起仅隐藏窗口。
- 已验证：收起/展开后页面计数器与输入框内容保留、连接未重建。

## Phase 2：配置与基础交互 — 完成

- 版本化配置、原子写入、损坏备份恢复、默认值/夹紧。
- 首次配置引导、URL 协议校验、设置页。
- 多显示器夹紧、面板尺寸超屏收缩、外部链接/弹窗/权限/下载策略。
- 单元测试覆盖配置与位置逻辑。

## Phase 3：WebSocket 监控 — 完成

- CDP 事件接入、连接状态、收发帧、二进制元数据、错误与关闭。
- 正文记录开关、截断、脱敏、JSONL 轮转与保留策略。
- 监控面板筛选、详情、清空日志；悬浮球/工具栏状态指示。
- 监控与网页隔离：调试通道异常不影响页面；超时重试。
- 验证：`npm test` 覆盖事件日志与脱敏；真实页面持续收发。
- **后台验证**：收起面板 5 分钟，事件持续写入，`connectionId` 未变化；展开后无重连、输入框内容保留（见下方记录）。

## Phase 4：在线更新 — 完成（CDN stable.json 控制版本）

- 支持 CDN 托管 `stable.json`：版本、说明、各平台安装包地址由清单控制；安装包地址可使用绝对或相对 URL。
- 打包时通过 `UPDATE_MANIFEST_URL` 注入内置清单地址；设置页留空即使用内置 CDN 地址，可覆盖用于测试。
- 清单结构校验、Ed25519 签名、SHA-256/大小校验、semver、通道匹配。
- 下载进度/速度/取消、临时文件清理、失败原因展示。
- 安装入口再次校验后打开安装器；旧版本不替换，保留启动与回滚能力。
- 单元测试覆盖成功、哈希不匹配、签名不匹配、无新版本、CDN 相对地址与 Windows exe 条目。

## Phase 5：打包、发布与文档 — 完成

- 应用图标生成（`build/icon.png`）。
- 文档：README、architecture、websocket-monitoring、updater、development。
- 已实际生成 macOS 产物：
  - `release/Levitated-Ball-0.1.0-mac-arm64.zip`
  - `release/Levitated-Ball-0.1.0-mac-arm64.dmg`
- 已从 `/tmp` 工作目录启动打包后的 `.app`，确认资源从 `app.asar` 加载、监控接入成功、首次 `webSocketCreated` 被捕获。
- 已配置 Windows NSIS x64 安装器（`Levitated-Ball-<version>-win-x64-setup.exe`）与 Windows CI 工作流。
- 本机 macOS 未安装 Wine，未在本地实际产出并运行 Windows exe；需通过 Windows Runner 构建验证。

## 验证记录

### 单元测试

```text
npm test → tests 30 / pass 30 / fail 0
```

### 真实运行（macOS arm64，Electron 45.6.1）

```text
运行环境: appRoot=/Users/qp/dev/workspace/action/levitatedBall
正在接入 WebSocket 调试通道…
WebSocket 监控已接入 CDP 网络层
created → ws://localhost:8787/ws
open
sent / received 每 2 秒持续出现
```

### 收起 5 分钟（实测通过）

- 收起时间：2026-12-08T06:04:09Z（UTC）
- 收起前：连接 1 个、状态 `open`，输入框标记“自动测试-会话保持”。
- 收起 5.21 分钟后展开：
  - 监控事件共 676 条，`created` 事件 1 次、`closed` 事件 0 次，`connectionId` 始终为同一个；
  - 最后一条事件时间与展开时间一致，后台期间每 2 秒收发持续落盘；
  - 页面运行时长 608 秒、会话序号 305，输入框标记仍在，连接状态“已连接”；
  - 展开后 `panelOpen=true`、目标 URL 未变化，未发生页面重建。

### 真实应用内更新集成验证

- 本地 HTTPS 之外的开发模式：`127.0.0.1:8790` 清单 + Ed25519 签名。
- 应用内状态：`checking → available(v0.2.0) → downloading → verifying → ready`。
- 下载文件通过大小（36 字节）与 SHA-256 校验，保存到 `<userData>/updates/`；未执行打开安装包（测试文件为占位内容）。
- 更新 UI 正确显示版本、更新说明、状态与“打开安装包/重新检查”按钮。

### 已打包产物验证

- macOS `zip` 与 `dmg` 均成功生成；从 `/tmp` 工作目录启动包内 `.app`：`appRoot=.../app.asar`，悬浮球/面板从 asar 加载，CDP 监控接入并捕获 `created`。
- Windows NSIS 安装器配置与 CI 工作流已加入；本地 macOS 缺少 Wine，未实际构建 exe。
- 未做代码签名/notarization；macOS/Windows 首次打开可能需要手动允许。

### 已知未验证项

- Windows/Linux 的实际运行与 Windows exe 构建（需 Windows Runner 或本地 Wine）。
- macOS 代码签名与 notarization 后的更新安装体验（当前策略为打开已校验安装器）。
- 真实业务站点（需要登录/复杂权限）的兼容性。
