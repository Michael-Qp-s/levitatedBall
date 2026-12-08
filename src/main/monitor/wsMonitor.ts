import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import type {
  AppConfig,
  MonitorStatus,
  WebSocketEvent,
  WsConnectionInfo,
} from '../../shared/types.ts';
import type { Logger } from '../logging/logger.ts';
import type { EventLog } from './eventLog.ts';
import { binaryPreview, redactPayload, truncateUtf8 } from './redact.ts';

interface WsMonitorOptions {
  getConfig: () => AppConfig;
  eventLog: EventLog;
  logger: Logger;
  onEvent: (event: WebSocketEvent) => void;
  onStatus: (status: MonitorStatus) => void;
}

interface CreatedParams {
  requestId?: string;
  url?: string;
}

interface FrameParams {
  requestId?: string;
  response?: {
    opcode?: number;
    mask?: boolean;
    payloadData?: string;
  };
}

interface ErrorParams {
  requestId?: string;
  errorMessage?: string;
}

interface ClosedParams {
  requestId?: string;
}

const MAX_CONNECTIONS = 100;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 基于 Electron `webContents.debugger`（Chromium DevTools Protocol）的 WebSocket 监控。
 * 只监控本应用受控 WebContents 的网络层事件，不涉及系统中其他应用。
 */
export class WsMonitor {
  private readonly getConfig: () => AppConfig;
  private readonly eventLog: EventLog;
  private readonly logger: Logger;
  private readonly onEvent: (event: WebSocketEvent) => void;
  private readonly onStatus: (status: MonitorStatus) => void;

  private wc: WebContents | null = null;
  private available = false;
  private reason: string | null = null;
  private disposed = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private statusTimer: NodeJS.Timeout | null = null;
  private readonly connections = new Map<string, WsConnectionInfo>();

  private readonly handleMessage = (
    _event: unknown,
    method: string,
    params: unknown,
  ): void => {
    try {
      this.processCdpEvent(method, params);
    } catch (error) {
      this.logger.warn(`处理 WebSocket 调试事件失败: ${(error as Error).message}`);
    }
  };

  private readonly handleDetach = (): void => {
    if (this.disposed) return;
    this.available = false;
    this.reason = '调试通道已断开（可能打开了开发者工具），正在尝试恢复';
    this.emitStatus();
    this.scheduleRetry(3000);
    this.logger.warn('WebSocket 监控调试通道断开，稍后重试');
  };

  constructor(options: WsMonitorOptions) {
    this.getConfig = options.getConfig;
    this.eventLog = options.eventLog;
    this.logger = options.logger;
    this.onEvent = options.onEvent;
    this.onStatus = options.onStatus;
  }

  attach(webContents: WebContents): Promise<void> {
    if (this.wc === webContents) return Promise.resolve();
    this.detachFromCurrent();
    this.wc = webContents;
    webContents.once('destroyed', () => {
      if (this.wc === webContents) {
        this.wc = null;
        this.available = false;
        this.reason = '受控网页已销毁';
        this.emitStatus();
      }
    });
    return this.tryAttach();
  }

  /** 配置变化后重新评估是否启用监控。 */
  reconfigure(): void {
    if (!this.getConfig().monitoring.enabled) {
      this.detachFromCurrent();
      this.available = false;
      this.reason = '监控已在设置中关闭';
      this.emitStatus();
      return;
    }
    if (this.wc) {
      this.reason = null;
      void this.tryAttach(true);
    }
  }

  getStatus(): MonitorStatus {
    const enabled = this.getConfig().monitoring.enabled;
    const connections = [...this.connections.values()]
      .sort((a, b) => b.lastEventAt - a.lastEventAt)
      .slice(0, MAX_CONNECTIONS);
    return {
      enabled,
      available: enabled && this.available,
      reason: enabled ? this.reason : '监控已在设置中关闭',
      connections,
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.statusTimer) clearTimeout(this.statusTimer);
    this.retryTimer = null;
    this.statusTimer = null;
    this.detachFromCurrent();
    this.wc = null;
    this.connections.clear();
  }

  private async tryAttach(force = false): Promise<void> {
    const wc = this.wc;
    if (!wc || wc.isDestroyed() || this.disposed) return;
    if (!this.getConfig().monitoring.enabled) {
      this.available = false;
      this.reason = '监控已在设置中关闭';
      this.emitStatus();
      return;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }

    const debuggerApi = wc.debugger;
    try {
      this.logger.info('正在接入 WebSocket 调试通道…');
      if (!debuggerApi.isAttached()) {
        debuggerApi.attach('1.3');
      } else if (!force && this.available) {
        return;
      }

      debuggerApi.removeListener('message', this.handleMessage);
      debuggerApi.removeListener('detach', this.handleDetach);
      debuggerApi.on('message', this.handleMessage);
      debuggerApi.on('detach', this.handleDetach);
      await withTimeout(debuggerApi.sendCommand('Network.enable'), 6000, '启用 Network 域超时');
      this.available = true;
      this.reason = null;
      this.logger.info('WebSocket 监控已接入 CDP 网络层');
    } catch (error) {
      this.available = false;
      this.reason = `无法接入调试通道：${(error as Error).message}`;
      this.logger.warn(this.reason);
      try {
        if (debuggerApi.isAttached()) debuggerApi.detach();
      } catch {
        // 忽略
      }
      this.scheduleRetry(4000);
    }
    this.emitStatus();
  }

  private scheduleRetry(delay: number): void {
    if (this.disposed) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.tryAttach();
    }, delay);
    this.retryTimer.unref?.();
  }

  private detachFromCurrent(): void {
    const wc = this.wc;
    if (!wc || wc.isDestroyed()) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    try {
      wc.debugger.removeListener('message', this.handleMessage);
      wc.debugger.removeListener('detach', this.handleDetach);
      if (wc.debugger.isAttached()) wc.debugger.detach();
    } catch {
      // 页面销毁时忽略
    }
    this.available = false;
  }

  private processCdpEvent(method: string, rawParams: unknown): void {
    const params = (rawParams ?? {}) as Record<string, unknown>;
    switch (method) {
      case 'Network.webSocketCreated': {
        const { requestId, url } = params as CreatedParams;
        if (!requestId) return;
        const info = this.ensureConnection(requestId, url ?? '');
        info.state = 'connecting';
        this.emitEvent({
          connectionId: requestId,
          socketUrl: info.url,
          eventType: 'created',
        });
        this.scheduleStatus();
        return;
      }
      case 'Network.webSocketHandshakeResponseReceived': {
        const { requestId } = params as CreatedParams;
        if (!requestId) return;
        const info = this.ensureConnection(requestId, '');
        info.state = 'open';
        info.openedAt = Date.now();
        info.lastEventAt = info.openedAt;
        this.emitEvent({
          connectionId: requestId,
          socketUrl: info.url,
          eventType: 'open',
        });
        this.scheduleStatus();
        return;
      }
      case 'Network.webSocketFrameSent': {
        this.processFrame(params as FrameParams, 'outgoing');
        return;
      }
      case 'Network.webSocketFrameReceived': {
        this.processFrame(params as FrameParams, 'incoming');
        return;
      }
      case 'Network.webSocketFrameError': {
        const { requestId, errorMessage } = params as ErrorParams;
        if (!requestId) return;
        const info = this.ensureConnection(requestId, '');
        info.state = 'error';
        info.error = errorMessage ?? 'WebSocket 帧错误';
        info.lastEventAt = Date.now();
        this.emitEvent({
          connectionId: requestId,
          socketUrl: info.url,
          eventType: 'error',
          errorMessage: info.error,
        });
        this.scheduleStatus();
        return;
      }
      case 'Network.webSocketClosed': {
        const { requestId } = params as ClosedParams;
        if (!requestId) return;
        const info = this.ensureConnection(requestId, '');
        info.state = 'closed';
        info.closedAt = Date.now();
        info.lastEventAt = info.closedAt;
        this.emitEvent({
          connectionId: requestId,
          socketUrl: info.url,
          eventType: 'closed',
        });
        this.scheduleStatus();
        return;
      }
      default:
        return;
    }
  }

  private processFrame(params: FrameParams, direction: 'outgoing' | 'incoming'): void {
    const requestId = params.requestId;
    if (!requestId) return;
    const response = params.response ?? {};
    const opcode = typeof response.opcode === 'number' ? response.opcode : 1;
    const payloadData = typeof response.payloadData === 'string' ? response.payloadData : '';
    const config = this.getConfig();
    const info = this.ensureConnection(requestId, '');

    let payloadSize: number;
    let dataType: 'text' | 'binary';
    let payloadPreview: string | undefined;

    if (opcode === 2) {
      const buffer = Buffer.from(payloadData, 'base64');
      payloadSize = buffer.length;
      dataType = 'binary';
      if (config.monitoring.capturePayload) {
        payloadPreview = binaryPreview(buffer, config.monitoring.maxPayloadBytes);
      }
    } else {
      payloadSize = Buffer.byteLength(payloadData, 'utf8');
      dataType = 'text';
      if (config.monitoring.capturePayload) {
        const redacted = config.monitoring.redactSensitiveFields
          ? redactPayload(payloadData)
          : payloadData;
        payloadPreview = truncateUtf8(redacted, config.monitoring.maxPayloadBytes);
      }
    }

    info.lastEventAt = Date.now();
    if (direction === 'outgoing') info.messagesSent += 1;
    else info.messagesReceived += 1;
    if (info.state === 'connecting') info.state = 'open';

    this.emitEvent({
      connectionId: requestId,
      socketUrl: info.url,
      eventType: direction === 'outgoing' ? 'sent' : 'received',
      direction,
      dataType,
      opcode,
      payloadSize,
      payloadPreview,
    });
    this.scheduleStatus();
  }

  private ensureConnection(connectionId: string, url: string): WsConnectionInfo {
    let info = this.connections.get(connectionId);
    if (!info) {
      info = {
        id: connectionId,
        url,
        state: 'connecting',
        openedAt: null,
        closedAt: null,
        lastEventAt: Date.now(),
        messagesSent: 0,
        messagesReceived: 0,
        error: null,
      };
      this.connections.set(connectionId, info);
    } else if (url && !info.url) {
      info.url = url;
    }
    if (this.connections.size > MAX_CONNECTIONS) {
      const oldest = [...this.connections.values()]
        .filter((item) => item.state === 'closed' || item.state === 'error')
        .sort((a, b) => a.lastEventAt - b.lastEventAt)[0];
      if (oldest) this.connections.delete(oldest.id);
    }
    return info;
  }

  private emitEvent(partial: {
    connectionId: string;
    socketUrl: string;
    eventType: WebSocketEvent['eventType'];
    direction?: 'outgoing' | 'incoming';
    dataType?: 'text' | 'binary';
    payloadPreview?: string;
    payloadSize?: number;
    opcode?: number;
    errorMessage?: string;
  }): void {
    let pageUrl = '';
    try {
      pageUrl = this.wc && !this.wc.isDestroyed() ? this.wc.getURL() : '';
    } catch {
      pageUrl = '';
    }
    const event: WebSocketEvent = {
      id: randomUUID(),
      connectionId: partial.connectionId,
      timestamp: Date.now(),
      pageUrl,
      socketUrl: partial.socketUrl,
      eventType: partial.eventType,
      source: 'devtools',
      ...(partial.direction ? { direction: partial.direction } : {}),
      ...(partial.dataType ? { dataType: partial.dataType } : {}),
      ...(partial.payloadPreview !== undefined
        ? { payloadPreview: partial.payloadPreview }
        : {}),
      ...(partial.payloadSize !== undefined ? { payloadSize: partial.payloadSize } : {}),
      ...(partial.opcode !== undefined ? { opcode: partial.opcode } : {}),
      ...(partial.errorMessage ? { errorMessage: partial.errorMessage } : {}),
    };
    this.eventLog.append(event);
    try {
      this.onEvent(event);
    } catch (error) {
      this.logger.warn(`转发 WebSocket 事件失败: ${(error as Error).message}`);
    }
  }

  private scheduleStatus(): void {
    if (this.statusTimer) return;
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null;
      this.emitStatus();
    }, 300);
  }

  private emitStatus(): void {
    try {
      this.onStatus(this.getStatus());
    } catch {
      // UI 更新失败不影响监控
    }
  }
}
