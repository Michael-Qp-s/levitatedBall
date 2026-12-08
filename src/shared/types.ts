/** 跨进程共享的配置与状态类型（不依赖 Node/Electron，可被渲染进程复用） */

export type OverlayName = 'none' | 'settings' | 'monitor' | 'setup';

export interface WindowConfig {
  ballSize: number;
  panelWidth: number;
  panelHeight: number;
  alwaysOnTop: boolean;
  opacity: number;
}

export interface BehaviorConfig {
  launchAtLogin: boolean;
  startMinimized: boolean;
  restorePageSession: boolean;
  openExternalLinksInBrowser: boolean;
}

export interface MonitoringConfig {
  enabled: boolean;
  capturePayload: boolean;
  maxPayloadBytes: number;
  maxLogSizeMb: number;
  retentionDays: number;
  redactSensitiveFields: boolean;
}

export interface UpdatesConfig {
  channel: 'stable' | 'beta';
  autoCheck: boolean;
  /** 发布清单地址；为空表示未配置更新服务器 */
  manifestUrl: string;
}

export interface SecurityConfig {
  /** 仅开发调试用：允许 http://localhost 目标网页与清单地址 */
  allowInsecureLocalhost: boolean;
}

export interface PositionConfig {
  displayId: string;
  x: number;
  y: number;
}

export interface AppConfig {
  schemaVersion: 1;
  targetUrl: string;
  window: WindowConfig;
  behavior: BehaviorConfig;
  monitoring: MonitoringConfig;
  updates: UpdatesConfig;
  security: SecurityConfig;
  position: PositionConfig;
}

export type WebSocketEventType =
  | 'created'
  | 'open'
  | 'sent'
  | 'received'
  | 'error'
  | 'closed';

export interface WebSocketEvent {
  id: string;
  connectionId: string;
  timestamp: number;
  pageUrl: string;
  socketUrl: string;
  eventType: WebSocketEventType;
  direction?: 'outgoing' | 'incoming';
  dataType?: 'text' | 'binary';
  payloadPreview?: string;
  payloadSize?: number;
  closeCode?: number;
  closeReason?: string;
  wasClean?: boolean;
  source: 'websocket-hook' | 'devtools';
  /** DevTools Network WebSocket opcode: 1=text, 2=binary */
  opcode?: number;
  errorMessage?: string;
}

export interface WsConnectionInfo {
  id: string;
  url: string;
  state: 'connecting' | 'open' | 'closed' | 'error';
  openedAt: number | null;
  closedAt: number | null;
  lastEventAt: number;
  messagesSent: number;
  messagesReceived: number;
  error: string | null;
}

export interface MonitorStatus {
  enabled: boolean;
  available: boolean;
  reason: string | null;
  connections: WsConnectionInfo[];
}

export interface MonitorFilter {
  text?: string;
  direction?: 'all' | 'incoming' | 'outgoing';
  connectionId?: string;
  since?: number;
  limit?: number;
}

export interface WebState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error: string | null;
}

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'error';

export interface UpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  availableVersion: string | null;
  releaseNotes: string | null;
  progress: number;
  receivedBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  error: string | null;
  artifactPath: string | null;
  format: string | null;
}

export interface AppState {
  config: AppConfig;
  version: string;
  /** 构建时注入的 CDN 清单地址，用于设置页提示与留空回退 */
  builtinUpdateUrl: string;
  panelOpen: boolean;
  overlay: OverlayName;
  ballVisible: boolean;
  web: WebState;
  monitor: MonitorStatus;
  update: UpdateState;
}

export interface SaveConfigResult {
  ok: boolean;
  config?: AppConfig;
  error?: string;
}

export interface UpdateManifestPlatform {
  url: string;
  size: number;
  sha256: string;
  /** Ed25519 签名（base64），对规范化字符串签名 */
  signature: string;
  format: 'dmg' | 'zip' | 'exe' | 'appimage' | 'deb';
}

export interface UpdateManifest {
  version: string;
  channel: string;
  releaseNotes: string;
  publishedAt: string;
  platforms: Record<string, UpdateManifestPlatform>;
}

/** 目标网页与本地控制 UI 通信的最小接口，由 preload 暴露为 window.ballApi */
export interface BallApi {
  getState(): Promise<AppState>;
  getVersion(): Promise<string>;
  togglePanel(): Promise<void>;
  setOverlay(overlay: OverlayName): Promise<void>;
  dragStart(x: number, y: number): Promise<void>;
  dragEnd(): Promise<void>;
  contextMenu(): Promise<void>;
  hideBall(): Promise<void>;
  saveConfig(patch: unknown): Promise<SaveConfigResult>;
  webNavigate(url: string): Promise<{ ok: boolean; error?: string }>;
  webBack(): Promise<void>;
  webForward(): Promise<void>;
  webReload(): Promise<void>;
  webCopyUrl(): Promise<string>;
  monitorQuery(filter: MonitorFilter): Promise<WebSocketEvent[]>;
  monitorClear(): Promise<void>;
  updateCheck(): Promise<void>;
  updateDownload(): Promise<void>;
  updateCancel(): Promise<void>;
  updateInstall(): Promise<void>;
  quit(): Promise<void>;
  onState(listener: (state: AppState) => void): () => void;
  onMonitorEvent(listener: (event: WebSocketEvent) => void): () => void;
  onNotice(listener: (message: string) => void): () => void;
}
