# 开发与测试

## 环境

- Node.js ≥ 22（已在 Node 24.15 验证）
- macOS 12+ / Windows 10+（Electron 45）
- npm 10+

## 常用命令

```bash
npm install            # 安装依赖（会下载 Electron 二进制）
npm run typecheck      # TypeScript 严格类型检查
npm test               # node:test 单元测试（30 个）
npm run build          # esbuild 构建主进程、preload、悬浮球与面板
npm start              # 构建后启动应用
npm run testserver     # 本地测试页 + WebSocket echo（http://localhost:8787）
npm run updates:serve  # 本地更新清单服务器（http://localhost:8790/stable.json）
npm run dist:mac       # macOS dmg + zip
npm run dist:win       # Windows NSIS x64 安装器（需 Windows 或 Wine）
npm run dist:win:dir   # 仅生成 Windows 解包目录（不制作 NSIS 安装器）
npm run dist           # 当前平台
```

开发隔离数据目录：

```bash
npx electron . --user-data-dir=/tmp/lb-test
```

## 自动化测试覆盖

`npm test` 覆盖：

- 配置规范化、越界夹紧、损坏文件备份恢复、原子写入
- URL 协议白名单（https / localhost / javascript / file / 凭据）
- 多显示器位置夹紧、面板落点
- 脱敏、UTF-8 截断、二进制预览
- 事件日志查询、容量轮转、保留天数清理
- semver 比较
- 更新清单解析、Ed25519 验签、下载→哈希校验→安装入口、哈希不匹配、签名不匹配、无新版本
- CDN 清单地址回退、嵌套目录下 stable.json 的相对安装包地址、Windows exe 平台条目

测试不依赖 GUI；更新测试使用本地 HTTP 服务端与运行时生成的密钥。

## 本地 WebSocket 验证

1. `npm run testserver`
2. 启动应用，在设置中开启“允许 localhost 的 HTTP”。
3. 目标网址填 `http://localhost:8787/` 并保存。
4. 打开“监控”：

- 应出现 `created`（含 `ws://localhost:8787/ws`）、`open`、每 2 秒 `sent` / `received`。
- 发送/接收正文可在设置开启“记录消息正文”后查看。

测试页包含：连接状态、发送/接收计数、页面运行时长、输入框（会话状态标记），用于验证收起/展开不重建页面。

## 收起后持续监控验证（5 分钟）

### 手工步骤

1. 让测试页的“会话序号”持续增长，在输入框写入一个标记。
2. 点击悬浮球收起面板。
3. 等待 ≥ 5 分钟。
4. 观察 `<userData>/ws-logs/ws-events.jsonl` 时间戳持续增长，`connectionId` 不变。
5. 再次点击悬浮球展开：
   - 输入框标记仍在；
   - 会话序号未归零；
   - 没有新的 `created` 事件（说明 WebSocket 未重建）。

### 使用 CDP 自动化（macOS 实测方式）

启动时加 `--remote-debugging-port=9223`，通过 `http://localhost:9223/json` 找到面板 UI 与目标页，使用 `Runtime.evaluate`：

```js
// 面板 UI 中收起（window.ballApi 由 preload 暴露）
await window.ballApi.togglePanel()
// 再次调用即展开
```

本仓库验证记录（见 `docs/implementation-plan.md`）使用了这种方式：收起 5 分钟后事件仍持续写入，同一 `connectionId` 未重建，展开后页面计数器与输入框内容保持。

## 打包

macOS：

```bash
npm run dist:mac
```

产物：`release/Levitated-Ball-<version>-mac-<arch>.dmg` / `.zip`。当前未配置代码签名与 notarization；正式分发需配置 `CSC_LINK` / `CSC_KEY_PASSWORD` 或使用 `electron-builder` 的签名配置。

Windows：

```bash
npm run dist:win
```

产物：`release/Levitated-Ball-<version>-win-x64-setup.exe`（NSIS 安装器）。

- 在 Windows 上直接构建即可。
- 在 macOS 上交叉构建需要 Wine；本机未安装 Wine 时，使用 `.github/workflows/build-windows.yml`（Windows Runner）构建，产物通过 Actions Artifacts 下载。
- 未签名 exe 会有 SmartScreen 提示。

Linux：

```bash
npx electron-builder --linux AppImage
```

### 内置更新清单地址

```bash
UPDATE_MANIFEST_URL=https://cdn.example.com/levitated-ball/stable.json npm run dist:win
```

该值写入主进程包；设置页清单地址留空时使用它。

## 目录速览

```text
src/main/         主进程：窗口、配置、监控、更新、IPC、日志
src/preload/      最小桥接 API
src/shared/       跨进程类型
src/ui/ball       悬浮球
src/ui/panel      工具栏、设置、监控、首次配置
scripts/          构建、测试服务、更新签名/服务、图标生成
test/             单元测试
testpage/         本地 WebSocket 测试页
docs/             架构、监控、更新、开发文档
```

## 常见问题

- **Electron 下载慢/失败**：设置镜像后重新安装，例如 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install`。
- **监控显示“未接入”**：查看 `logs/app.log` 是否有调试通道错误；打开 DevTools 会占用调试通道，关闭后自动重试。
- **localhost 网址被拒绝**：设置中开启“允许 localhost 的 HTTP”，且网址需带端口（如 `http://localhost:8787`）。
- **更新签名失败**：确认 `resources/update-public-key.pem` 与签名私钥匹配；更换密钥后旧清单全部失效。
- **Windows exe 构建失败（macOS）**：安装 Wine，或改用 GitHub Actions 的 Windows Runner；`dist:win:dir` 可用于先验证打包内容。
- **开机启动无效**：开发模式不调用登录项 API，需打包后验证。
- **截图失败**：macOS 终端需要屏幕录制权限；可用 CDP 检查 DOM 状态代替。
