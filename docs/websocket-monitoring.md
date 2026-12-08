# WebSocket 监控

## 采集方式：Chromium CDP（Network 域）

`WsMonitor` 对目标 `WebContentsView` 调用：

1. `webContents.debugger.attach('1.3')`
2. `Network.enable`
3. 监听 `Network.webSocket*` 事件

不使用 DOM 监听，也不只依赖页面内 hook。监控对象仅限本应用受控的网页面板。

### 事件映射

| CDP 事件 | 应用事件 | 关键字段 |
| --- | --- | --- |
| `Network.webSocketCreated` | `created` | `requestId` → `connectionId`，`url` → `socketUrl` |
| `Network.webSocketHandshakeResponseReceived` | `open` | `openedAt` |
| `Network.webSocketFrameSent` | `sent` | `direction: outgoing`，opcode、字节数、正文预览 |
| `Network.webSocketFrameReceived` | `received` | `direction: incoming`，opcode、字节数、正文预览 |
| `Network.webSocketFrameError` | `error` | `errorMessage` |
| `Network.webSocketClosed` | `closed` | `closedAt` |

统一事件结构（见 `src/shared/types.ts`）：

```ts
type WebSocketEvent = {
  id: string;
  connectionId: string;
  timestamp: number;
  pageUrl: string;
  socketUrl: string;
  eventType: 'created' | 'open' | 'sent' | 'received' | 'error' | 'closed';
  direction?: 'outgoing' | 'incoming';
  dataType?: 'text' | 'binary';
  payloadPreview?: string;
  payloadSize?: number;
  source: 'websocket-hook' | 'devtools';
  opcode?: number;
  errorMessage?: string;
};
```

`source` 当前固定为 `devtools`。没有同时启用页面 hook，避免重复事件与去重歧义。

### 接入时序

`WebContentsView` 首次创建时，先显式加载 `about:blank` 促使渲染进程创建，再 `Network.enable`，最后加载目标 URL。否则 `sendCommand` 可能等待渲染进程而挂起，或错过页面首次建立的 `webSocketCreated`。监控接入最多等待 6 秒，失败会重试且不阻塞网页打开。

### 断线恢复

- CDP `detach`（例如打开开发者工具）后标记“监控不可用”，每 3 秒重试，页面不受影响。
- 页面刷新/导航后 CDP 仍保持启用；新连接会重新出现 `created`。
- 渲染进程退出、面板销毁时停止监控并更新状态。

## 正文记录、截断与脱敏

默认 `capturePayload: false`：只记录事件类型、方向、字节数，不保存正文。

开启后：

- 文本帧：按 UTF-8 字节截断到 `maxPayloadBytes`（默认 4096），不会截出半个汉字。
- 二进制帧：CDP 以 base64 传递，应用解码后记录长度，并生成最多 256 字节的十六进制预览。
- `redactSensitiveFields: true`（默认）：尝试解析 JSON 并递归替换 `authorization/cookie/token/password/secret/apiKey/...`；非 JSON 文本使用正则替换常见键值与 `Bearer/Basic` 凭据。
- 脱敏不是绝对保证：自定义字段名、编码后的内容、业务自定义格式可能无法识别。UI 会明确提示敏感信息风险。

## 日志与容量

- 位置：`<userData>/ws-logs/ws-events.jsonl`，本机保存，不上传。
- 内存环形缓冲最多 5000 条，供监控面板查询/筛选。
- 写入按 150ms 批量落盘。
- 当前文件超过 `maxLogSizeMb` 后重命名为 `ws-events-<时间戳>.jsonl`。
- 初始化与轮转时按 `retentionDays` 删除过期文件；总容量超限时从最旧轮转文件开始删除，至少保留最新一个便于排查。
- “清空日志”会删除当前与全部轮转文件，并清空内存缓冲。

## 监控面板

- 工具栏 WS 胶囊显示连接数与异常状态；悬浮球颜色反映已连接/活动/异常/未配置。
- 监控页支持关键字（URL、正文、错误）、方向、连接、时间范围筛选。
- 事件列表实时增量更新（300ms 合并渲染），点击查看完整事件 JSON。
- 来源与可见性边界在页面顶部明确标注：仅监控本应用受控网页，来源为 CDP 网络层。

## 已知限制

1. `Network.webSocketClosed` 不含关闭码与 `wasClean`，因此这两项为空。
2. 帧时间戳使用主进程接收时间，而不是页面内墙钟时间；顺序可靠，绝对时间有毫秒级偏差。
3. 在连接已建立后才开启监控，已有连接可能缺少 `created` 与 `socketUrl`；重连后恢复完整。
4. CDP 是网络层视角：可能包含被页面过滤/未处理的帧，不能等同于页面 JS 实际业务处理结果。
5. 后台运行不等于永不掉线：系统睡眠、网络切换、远端主动关闭都会断开；应用不通过高频空转规避系统策略。
6. 二进制正文不转码为文本，避免无上限解码与语义误判。
