# Levitated Ball（桌面悬浮球网页容器）

桌面常驻悬浮球：点击展开内嵌网页，再次点击收起为悬浮球；网页会话、登录态与 WebSocket 连接在收起后继续运行，并通过 Chromium 调试协议持续捕获 WebSocket 生命周期与消息元数据。

当前版本：`0.1.0`，首要支持平台 macOS（已在 macOS 上真实运行验证），Windows 提供构建配置但未在本机验证，Linux 仅提供 AppImage 构建配置。

## 功能

- 悬浮球：圆形、透明、置顶，支持拖拽、位置持久化、多显示器越界纠正。
- Windows 托盘：运行时常驻右下角，左键展开/收起面板，右键打开悬浮球同款菜单。
- 网页面板：可调整大小，包含前进/后退/刷新/地址栏/复制 URL；关闭按钮语义为“收起”，不销毁 WebView。
- 设置：目标网址、悬浮球/面板尺寸、透明度、置顶、开机启动、启动行为、外部链接策略、监控与更新配置。
- 首次配置引导：没有有效目标网址时显示配置页；仅允许 HTTPS，开发环境可显式允许 localhost HTTP。
- WebSocket 监控：基于 `webContents.debugger`（CDP），捕获 `created/open/sent/received/error/closed`，支持筛选、查看详情、清空日志。
- 日志：JSONL 落盘、容量轮转、保留天数清理、正文截断与常见敏感字段脱敏，默认不记录正文。
- 在线更新：发布清单 + Ed25519 签名 + SHA-256/大小校验、下载进度与取消、打开已校验安装包；旧版本不会被替换。
- 安全：目标网页运行在独立 `WebContentsView`，无 Node/预加载桥；本地控制 UI 仅暴露白名单 IPC；拒绝网页权限与下载；阻止不安全协议；不忽略 TLS 错误。

## 技术栈

Electron 45 + TypeScript + esbuild，无前端框架；Node 内置测试运行器 + `ws` 测试服务端。

选型与验证记录见 [docs/architecture.md](docs/architecture.md)。

## 快速开始

```bash
npm install
npm run build
npx electron .          # 或 npm start（会先构建）
```

开发调试：

```bash
npm run typecheck
npm test
npm run testserver      # 本地测试页 + WebSocket echo 服务端：http://localhost:8787
```

在应用“设置”中临时开启“允许 localhost 的 HTTP”，目标网址填 `http://localhost:8787/`，保存后即可看到 WebSocket 事件。

## 数据目录

默认位于 Electron 用户数据目录（源码运行时通常为 `levitated-ball`，打包后使用产品名 `Levitated Ball`，以实际路径为准）：

- macOS：`~/Library/Application Support/<应用名>/`
- Windows：`%APPDATA%/<应用名>/`

包含：

- `config.json`：版本化配置（原子写入，损坏时备份为 `config.json.corrupt-json-*.bak` 并恢复默认值）
- `logs/app.log`：应用日志
- `ws-logs/ws-events.jsonl`：WebSocket 监控日志（按容量轮转）
- `updates/`：已下载并通过校验的更新包

开发调试可用 `--user-data-dir=/tmp/lb-test` 隔离数据。

## 打包默认配置

编辑 [resources/default-config.json](resources/default-config.json)（字段与 `config.json` 一致），打包后会作为**新安装的初始配置**：

- 用户数据目录不存在 `config.json` 时，直接使用该文件并写入；
- 已存在用户配置时，以用户配置为准，该文件只补充缺失字段；
- 打包后也可修改应用资源目录下的 `default-config.json`（macOS 为 `.app/Contents/Resources/`，Windows 为安装目录的 `resources\`），但正式分发的签名包不建议改动。

例如想预置目标网址，把文件中的 `targetUrl` 改成：

```json
"targetUrl": "https://example.com/"
```

## 在线更新（CDN stable.json）

发布流程是“CDN 控制版本”，客户端不写死版本包地址：

1. 把安装包上传到 CDN，例如 `Levitated-Ball-0.2.0-win-x64-setup.exe`。
2. 生成并签名 `stable.json`（版本、说明、各平台下载地址、大小、SHA-256、签名）。
3. 更新 CDN 上的 `stable.json`；客户端启动后读取它决定是否更新、下载哪个包。

打包时注入清单地址：

```bash
UPDATE_MANIFEST_URL=https://cdn.example.com/levitated-ball/stable.json npm run dist:win
UPDATE_MANIFEST_URL=https://cdn.example.com/levitated-ball/stable.json npm run dist:mac
```

设置页清单地址留空即使用内置 CDN 地址，也可临时覆盖用于测试。详细格式、签名与缓存策略见 [docs/updater.md](docs/updater.md)。

## 验证状态

- 单元测试：30 / 30 通过（配置、位置、脱敏、日志轮转、semver、CDN 相对地址、Windows exe 清单、更新签名/哈希）。
- 收起 5 分钟实测（macOS arm64）：676 条事件持续写入，同一 WebSocket 连接未重建，页面计数器与输入内容保持。
- 更新集成实测：应用内完成 `check → download → SHA-256 校验 → ready`，安装包保存到用户数据目录。
- 打包实测：生成 macOS dmg/zip，并从外部工作目录启动包内 `.app` 验证资源与监控正常。
- Windows：已配置 NSIS x64 安装器与 Windows CI 构建；本机 macOS 未安装 Wine，因此未在本地实际产出/运行 exe。
- 未验证：Windows/Linux 实际运行、正式代码签名/notarization。

## 构建安装包

```bash
npm run dist:mac        # release/Levitated-Ball-<version>-mac-<arch>.dmg / .zip
npm run dist:win        # Windows NSIS x64：release/Levitated-Ball-<version>-win-x64-setup.exe
npm run dist            # 当前平台
```

- macOS 上交叉构建 Windows NSIS 需要 Wine；推荐直接使用 [Windows CI 工作流](.github/workflows/build-windows.yml)（`workflow_dispatch` 或推送 `v*` 标签）。
- Windows 安装器未签名时会出现 SmartScreen 提示；正式发布需配置证书。
- 应用图标由 `node scripts/gen-icon.mjs` 生成到 `build/icon.png`。

## 文档

- [架构与选型](docs/architecture.md)
- [WebSocket 监控](docs/websocket-monitoring.md)
- [在线更新](docs/updater.md)
- [开发与测试](docs/development.md)
- [实施计划与进度](docs/implementation-plan.md)

## 已知限制

- 仅监控本应用受控网页面板中的 WebSocket，不监控系统或其他应用。
- CDP `Network.webSocketClosed` 不提供关闭码与 wasClean，日志中对应字段为空。
- 若在页面已建立连接后才开启监控，已有连接可能缺少 `created` 事件与连接 URL（重新连接后恢复完整）。
- 收起后 Chromium 已禁用后台节流（`backgroundThrottling: false`），但操作系统睡眠、断网、远端主动断连仍会导致连接中断；应用无法承诺“永不断线”。
- 更新采用“校验后打开安装包”，不做静默覆盖安装：未签名/未公证的 macOS 应用无法安全自动替换自身。旧版本保持可启动，属于回滚兜底。
- 外部链接默认交给系统浏览器，可能影响依赖跨域跳转的第三方登录流程。
- 网页权限请求与下载默认全部拒绝，需要时需在代码层增加白名单。
- Windows / Linux 构建未在本机验证；Linux 无自动安装流程。
