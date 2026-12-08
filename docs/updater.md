# 在线更新

## 策略

- 客户端只内置 **Ed25519 公钥**，私钥仅存在于发布环境（本仓库 `.dev-keys/` 已被 gitignore）。
- 每个平台产物的下载地址、大小、SHA-256、格式都参与签名；任一字段被篡改都会验签失败。
- 下载完成后再次校验文件大小、SHA-256 与签名，任一失败立即拒绝。
- **不做静默覆盖安装**：校验通过后打开 dmg/zip/exe 安装器，由用户完成安装。旧版本文件不被修改，安装失败仍可启动旧版本。
- 稳定版通道拒绝预发布版本号；beta 通道可接收。

## 发布清单（CDN 上的 stable.json）

CDN 上的 `stable.json` 是唯一的版本控制入口：客户端只读取它，版本号、更新说明、安装包地址都由它决定。发布新版本时先上传安装包，再更新 `stable.json`。

```json
{
  "version": "0.2.0",
  "channel": "stable",
  "releaseNotes": "修复若干问题",
  "publishedAt": "2026-12-08T00:00:00.000Z",
  "platforms": {
    "win32-x64": {
      "url": "Levitated-Ball-0.2.0-win-x64-setup.exe",
      "size": 12345678,
      "sha256": "64位小写十六进制",
      "signature": "base64(Ed25519 签名)",
      "format": "exe"
    },
    "darwin-arm64": {
      "url": "https://cdn.example.com/levitated-ball/Levitated-Ball-0.2.0-mac-arm64.dmg",
      "size": 12000000,
      "sha256": "64位小写十六进制",
      "signature": "base64(Ed25519 签名)",
      "format": "dmg"
    }
  }
}
```

- `url` 可以是绝对地址，也可以是**相对于 stable.json 的地址**；客户端用 `new URL(url, manifestUrl)` 解析。
  例如 `https://cdn.example.com/levitated-ball/stable.json` + `Levitated-Ball-0.2.0-win-x64-setup.exe` → 同目录安装包。
- 平台键：`<process.platform>-<process.arch>`，Windows x64 为 `win32-x64`。
- 格式：`dmg`、`zip`、`exe`、`appimage`、`deb`。
- `channel` 必须与客户端通道一致：稳定版读 `stable.json`，测试版读 `beta.json`。
- 签名覆盖版本、通道、平台键、大小、SHA-256 和最终 `url`；任一字段被篡改都会验签失败。

签名规范化字符串（客户端与签名脚本必须一致）：

```text
levitated-ball-update-v1
<version>
<channel>
<publishedAt>
<platformKey>
<size>
<sha256 小写>
<url>
```

## 生成密钥

```bash
node scripts/gen-update-keys.mjs
```

- 公钥：`resources/update-public-key.pem`（随应用打包到 `Resources/update-public-key.pem`）
- 私钥：`.dev-keys/update-private-key.pem`（仅本地，权限 600，不提交）

正式发布前应替换为自己生成的密钥，并妥善离线保存私钥。更换密钥会使旧清单全部失效。

## 构建时内置 CDN 清单地址

推荐在打包时注入 CDN 上的稳定版清单地址：

```bash
UPDATE_MANIFEST_URL=https://cdn.example.com/levitated-ball/stable.json npm run dist:win
UPDATE_MANIFEST_URL=https://cdn.example.com/levitated-ball/stable.json npm run dist:mac
```

- 该地址通过 esbuild `define` 写入主进程包，运行时不依赖环境变量。
- 设置页“发布清单地址”留空时，客户端自动使用内置地址；填写后以设置为准（便于测试或私有部署）。
- 如需测试版，构建时注入 `.../beta.json`，并在设置中选择 beta 通道。

## CDN 目录与发布流程

推荐的 CDN 布局：

```text
https://cdn.example.com/levitated-ball/
├── stable.json
├── beta.json
├── Levitated-Ball-0.2.0-win-x64-setup.exe
├── Levitated-Ball-0.2.0-mac-arm64.dmg
└── Levitated-Ball-0.2.0-mac-arm64.zip
```

发布步骤：

1. 在目标平台构建安装包（Windows：`npm run dist:win`，macOS：`npm run dist:mac`）。
2. 将安装包上传到 CDN；文件名可用 electron-builder 的 `artifactName` 保持稳定可预测。
3. 编写 `updates/manifest-input.json`，`baseUrl` 指向 CDN 目录，列出各平台 `file` 与 `format`。
4. 生成并签名清单（默认输出 `updates/stable.json`）：

```bash
node scripts/sign-manifest.mjs --input updates/manifest-input.json --output updates/stable.json
```

5. 先确认安装包 URL 可访问，再上传 `stable.json`，避免客户端读到新清单但下载 404。
6. 缓存建议：`stable.json` 使用 `Cache-Control: no-cache` 或很短 TTL；安装包使用带版本号的文件名并长期缓存（immutable）。

更换版本只需更新 CDN 上的 `stable.json` 与安装包，不需要重新发布客户端。签名私钥必须由发布系统保管，不能放入 CDN 或客户端。

## 本地测试 stable.json

1. 准备安装包（或任意测试文件）放入 `updates/`。
2. 编写 `updates/manifest-input.json`：

```json
{
  "version": "0.2.0",
  "channel": "stable",
  "releaseNotes": "本地更新测试",
  "publishedAt": "2026-12-08T00:00:00.000Z",
  "baseUrl": "http://localhost:8790",
  "artifacts": {
    "darwin-arm64": { "file": "Levitated-Ball-0.2.0-mac-arm64.dmg", "format": "dmg" },
    "win32-x64": { "file": "Levitated-Ball-0.2.0-win-x64-setup.exe", "format": "exe" }
  }
}
```

3. 签名并生成清单：

```bash
node scripts/sign-manifest.mjs
```

4. 启动本地更新服务器：

```bash
npm run updates:serve     # http://localhost:8790/stable.json
```

5. 应用设置：

- 开启“允许 localhost 的 HTTP”（`security.allowInsecureLocalhost`）
- 发布清单地址：`http://localhost:8790/stable.json`
- 当前应用版本需小于清单版本（`package.json` 的 `version`）。

## Windows 安装包

- `npm run dist:win` 生成 NSIS 安装器 `release/Levitated-Ball-<version>-win-x64-setup.exe`。
- 在 macOS 上交叉构建 NSIS 需要 Wine；没有 Wine 时使用 `.github/workflows/build-windows.yml` 在 Windows Runner 上构建。
- Windows 产物未签名时，首次运行会出现 SmartScreen 提示；正式发布需配置代码签名证书。
- 清单平台键为 `win32-x64`，`format` 为 `exe`；应用下载后打开安装器，需用户确认安装。

## 更新生命周期

1. 启动 4 秒后自动检查（`updates.autoCheck`，且设置或构建时内置了清单地址），或手动“检查更新”。
2. 校验清单地址协议 → 拉取 JSON → 结构校验 → 通道匹配 → 平台存在 → 验签 → semver 比较。
3. 展示版本与更新说明。
4. 下载到临时目录，进度/速度实时展示，可取消；超过声明大小立即中止。
5. 校验大小、SHA-256；通过后移动到 `<userData>/updates/`。
6. 点击“打开安装包”时再次校验大小、SHA-256 与签名，然后交给系统打开安装器。
7. 完成后提示用户退出并重启；旧版本保持可启动。

## 失败与回滚

- 网络中断、哈希不匹配、签名不匹配、大小不符：状态置为错误，展示可理解原因，临时文件删除。
- 安装器启动失败：错误提示；已验证的安装包保留，可重试。
- 不覆盖当前应用文件，因此不存在“更新到一半无法启动”的情况；旧版本即回滚兜底。
- 清单可重复使用；若新版本有问题，可发布更高版本回退功能，或将清单地址指向旧版清单（客户端不会自动降级）。

## 生产建议

- 使用 HTTPS 托管清单与安装包；不要在生产环境开启 localhost HTTP。
- 对 macOS 应用进行签名与 notarization；否则系统会拦截打开。
- 在 CI 中保存私钥于密钥管理系统，不写入仓库或构建日志。
- 发布前在干净机器验证：成功升级、哈希错误、签名错误、网络中断、取消下载、安装器失败。
