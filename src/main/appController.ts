import {
  app,
  clipboard,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  AppConfig,
  AppState,
  MonitorFilter,
  MonitorStatus,
  OverlayName,
  SaveConfigResult,
  UpdateState,
  WebSocketEvent,
  WebState,
} from '../shared/types.ts';
import type { ConfigStore } from './config/store.ts';
import { mergeConfig, normalizeConfig } from './config/schema.ts';
import type { Logger } from './logging/logger.ts';
import { EventLog } from './monitor/eventLog.ts';
import { WsMonitor } from './monitor/wsMonitor.ts';
import { isSafeExternalUrl, validateManifestUrl, validateTargetUrl } from './security/url.ts';
import { BUILTIN_UPDATE_MANIFEST_URL, resolveManifestUrl } from './updater/builtin.ts';
import { Updater } from './updater/updater.ts';
import { BallWindow } from './window/ballWindow.ts';
import { PanelWindow } from './window/panelWindow.ts';
import {
  clampBallPosition,
  defaultBallPosition,
  placePanelNearBall,
  type DisplayInfo,
} from './window/position.ts';

export interface AppControllerOptions {
  configStore: ConfigStore;
  logger: Logger;
  publicKeyPem: string;
  preloadPath: string;
  ballHtmlPath: string;
  panelHtmlPath: string;
  trayIconPath: string;
}

const OVERLAYS: OverlayName[] = ['none', 'settings', 'monitor', 'setup'];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class AppController {
  private readonly configStore: ConfigStore;
  private readonly logger: Logger;
  private readonly publicKeyPem: string;
  private readonly preloadPath: string;
  private readonly ballHtmlPath: string;
  private readonly panelHtmlPath: string;
  private readonly trayIconPath: string;

  private config: AppConfig;
  private ball: BallWindow | null = null;
  private tray: Tray | null = null;
  private panel: PanelWindow | null = null;
  private panelOpen = false;
  private overlay: OverlayName = 'none';
  private webState: WebState = {
    url: '',
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    error: null,
  };
  private lastLoadedTargetUrl = '';
  private monitorStatus: MonitorStatus = {
    enabled: true,
    available: false,
    reason: null,
    connections: [],
  };
  private eventLog: EventLog | null = null;
  private monitor: WsMonitor | null = null;
  private monitorReady: Promise<void> = Promise.resolve();
  private updater: Updater | null = null;

  private drag:
    | {
        startX: number;
        startY: number;
        startedAt: number;
        moved: boolean;
        timer: NodeJS.Timeout;
        safetyTimer: NodeJS.Timeout;
      }
    | null = null;
  private panelResizeTimer: NodeJS.Timeout | null = null;
  private updateTimer: NodeJS.Timeout | null = null;
  private quitting = false;
  private shuttingDown = false;
  private shutdownDone = false;

  constructor(options: AppControllerOptions) {
    this.configStore = options.configStore;
    this.logger = options.logger;
    this.publicKeyPem = options.publicKeyPem;
    this.preloadPath = options.preloadPath;
    this.ballHtmlPath = options.ballHtmlPath;
    this.panelHtmlPath = options.panelHtmlPath;
    this.trayIconPath = options.trayIconPath;
    this.config = options.configStore.current;
  }

  async init(): Promise<void> {
    this.config = await this.configStore.load();
    this.monitorStatus = {
      enabled: this.config.monitoring.enabled,
      available: false,
      reason: null,
      connections: [],
    };

    this.eventLog = new EventLog({
      dir: path.join(app.getPath('userData'), 'ws-logs'),
      maxSizeBytes: this.config.monitoring.maxLogSizeMb * 1024 * 1024,
      retentionDays: this.config.monitoring.retentionDays,
      onError: (error) => this.logger.warn(`监控日志写入失败: ${error.message}`),
    });
    await this.eventLog.init();

    this.monitor = new WsMonitor({
      getConfig: () => this.config,
      eventLog: this.eventLog,
      logger: this.logger,
      onEvent: (event) => this.onMonitorEvent(event),
      onStatus: (status) => {
        this.monitorStatus = status;
        this.broadcast();
      },
    });

    this.updater = new Updater({
      currentVersion: app.getVersion(),
      publicKeyPem: this.publicKeyPem,
      getConfig: () => this.effectiveConfig(),
      updatesDir: path.join(app.getPath('userData'), 'updates'),
      tempDir: path.join(app.getPath('temp'), 'levitated-ball-updates'),
      openPath: async (filePath) => shell.openPath(filePath),
      logger: this.logger,
      onState: (state: UpdateState) => {
        this.logger.info(`更新状态: ${state.phase}`);
        this.broadcast();
      },
    });

    this.registerIpcHandlers();
    this.createBallWindow();
    this.createTray();
    this.applyLoginItem();
    this.registerGlobalShortcut();
    this.watchDisplays();
    this.installLifecycleHandlers();

    const hasUrl = this.hasValidTargetUrl();
    if (hasUrl && this.config.behavior.restorePageSession) {
      // 启动即在后台加载页面，使收起状态下的监控与页面生命周期连续
      this.ensurePanel();
    }
    if (!this.config.behavior.startMinimized) {
      this.showPanel(hasUrl ? 'none' : 'setup');
    }

    if (
      this.config.updates.autoCheck &&
      resolveManifestUrl(this.config.updates.manifestUrl) !== ''
    ) {
      this.updateTimer = setTimeout(() => {
        this.updateTimer = null;
        void this.updater?.check();
      }, 4000);
    }

    this.logger.info(`应用已启动 v${app.getVersion()}`);
  }

  // ---------------------------------------------------------------- 窗口与交互

  private createBallWindow(): void {
    this.ball = new BallWindow({
      size: this.config.window.ballSize,
      opacity: this.config.window.opacity,
      preloadPath: this.preloadPath,
      htmlPath: this.ballHtmlPath,
    });

    const displays = this.displays();
    const size = this.config.window.ballSize;
    const saved = this.config.position;
    const primary = displays.find((display) => display.id === String(screen.getPrimaryDisplay().id));
    const position =
      saved.x < 0 || saved.y < 0
        ? defaultBallPosition(primary ?? displays[0]!, size)
        : clampBallPosition(saved, size, displays);

    this.ball.moveTo(position.x, position.y);
    this.ball.window.once('ready-to-show', () => {
      if (!this.quitting) this.ball?.showInactive();
      this.broadcast();
    });
    this.ball.window.on('closed', () => {
      this.ball = null;
      if (!this.quitting) app.quit();
    });

    if (
      position.x !== saved.x ||
      position.y !== saved.y ||
      position.displayId !== saved.displayId
    ) {
      this.config.position = position;
      void this.saveInternalConfig();
    }
  }

  private ensurePanel(): PanelWindow | null {
    if (this.panel) return this.panel;
    const panel = new PanelWindow({
      width: this.config.window.panelWidth,
      height: this.config.window.panelHeight,
      alwaysOnTop: this.config.window.alwaysOnTop,
      preloadPath: this.preloadPath,
      htmlPath: this.panelHtmlPath,
    });
    this.panel = panel;
    this.configureTargetSession();
    this.wirePanel(panel);
    // 先初始化受控视图的渲染进程，再接入 CDP，最后加载目标页面。
    // 这样能保证页面首次建立的 WebSocket（webSocketCreated）被完整捕获。
    this.monitorReady = this.preparePanel(panel);
    return panel;
  }

  private async preparePanel(panel: PanelWindow): Promise<void> {
    try {
      // 显式加载空白页，促使 WebContentsView 创建渲染进程，
      // 否则 Network.enable 可能长时间挂起（等待渲染进程就绪）。
      await panel.targetWebContents.loadURL('about:blank');
    } catch (error) {
      this.logger.warn(`初始化网页视图失败: ${errorText(error)}`);
    }
    if (this.panel !== panel || panel.window.isDestroyed()) return;

    const attach = this.monitor?.attach(panel.targetWebContents);
    if (attach) {
      await Promise.race([
        attach.catch(() => {}),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 6000);
          timer.unref?.();
        }),
      ]);
    }
    if (this.panel !== panel || panel.window.isDestroyed()) return;

    if (this.hasValidTargetUrl()) {
      this.performTargetLoad(true);
    } else {
      this.webState = {
        url: '',
        title: '',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
      };
    }
  }

  private wirePanel(panel: PanelWindow): void {
    panel.window.on('close', (event) => {
      if (!this.quitting) {
        event.preventDefault();
        this.hidePanel();
      }
    });
    panel.window.on('closed', () => {
      this.panel = null;
      this.panelOpen = false;
    });
    panel.window.on('resize', () => {
      if (!this.panelOpen) return;
      if (this.panelResizeTimer) clearTimeout(this.panelResizeTimer);
      this.panelResizeTimer = setTimeout(() => {
        this.panelResizeTimer = null;
        if (!this.panel || this.panel.window.isDestroyed()) return;
        const size = this.panel.window.getSize();
        const width = size[0] ?? this.config.window.panelWidth;
        const height = size[1] ?? this.config.window.panelHeight;
        if (
          width !== this.config.window.panelWidth ||
          height !== this.config.window.panelHeight
        ) {
          this.config.window.panelWidth = width;
          this.config.window.panelHeight = height;
          void this.saveInternalConfig();
        }
      }, 600);
    });
    panel.window.webContents.once('did-finish-load', () => this.broadcast());

    const wc = panel.targetWebContents;
    wc.setWindowOpenHandler(({ url }) => {
      this.handlePopup(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event, url) => this.handleNavigation(event, url));
    wc.on('will-redirect', (event, url) => this.handleNavigation(event, url));
    wc.on('did-start-loading', () => {
      this.webState = { ...this.webState, loading: true, error: null };
      this.broadcast();
    });
    wc.on('did-stop-loading', () => {
      this.syncWebState({ loading: false });
      this.broadcast();
    });
    wc.on('did-navigate', (_event, url) => {
      this.lastLoadedTargetUrl = url;
      this.syncWebState({ url });
      this.broadcast();
    });
    wc.on('did-navigate-in-page', (_event, url) => {
      this.syncWebState({ url });
      this.broadcast();
    });
    wc.on('page-title-updated', (_event, title) => {
      this.syncWebState({ title });
      this.broadcast();
    });
    wc.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      this.webState = {
        ...this.webState,
        loading: false,
        url: url || this.webState.url,
        error: `页面加载失败（${description}，错误码 ${code}）`,
      };
      this.logger.warn(`页面加载失败 ${code} ${description} ${url}`);
      this.broadcast();
    });
    wc.on('render-process-gone', (_event, details) => {
      this.webState = {
        ...this.webState,
        loading: false,
        error: `网页渲染进程已退出：${details.reason}`,
      };
      this.logger.error(`网页渲染进程退出: ${details.reason}`);
      this.broadcast();
    });
  }

  private configureTargetSession(): void {
    const targetSession = session.fromPartition('persist:target');
    targetSession.setPermissionRequestHandler((_wc, permission, callback) => {
      this.logger.warn(`已拒绝网页权限请求: ${permission}`);
      this.notify(`已拒绝网页权限请求：${permission}`);
      callback(false);
    });
    targetSession.setPermissionCheckHandler(() => false);
    targetSession.on('will-download', (event, item) => {
      event.preventDefault();
      const filename = item.getFilename();
      this.logger.warn(`已阻止下载: ${filename}`);
      this.notify(`已阻止网页下载（安全策略）：${filename}`);
    });
  }

  private handlePopup(url: string): void {
    if (!isSafeExternalUrl(url)) {
      this.logger.warn(`已阻止不安全的弹窗: ${url.slice(0, 200)}`);
      return;
    }
    if (this.config.behavior.openExternalLinksInBrowser) {
      void shell.openExternal(url).catch((error) => {
        this.logger.warn(`打开系统浏览器失败: ${errorText(error)}`);
      });
      return;
    }
    const panel = this.panel;
    if (panel) {
      void panel.targetWebContents.loadURL(url).catch((error) => {
        this.logger.warn(`打开弹窗链接失败: ${errorText(error)}`);
      });
    }
  }

  private handleNavigation(event: { preventDefault(): void }, url: string): void {
    if (url.startsWith('about:') || url.startsWith('data:')) return;
    if (!isSafeExternalUrl(url)) {
      event.preventDefault();
      this.logger.warn(`已阻止不安全导航: ${url.slice(0, 200)}`);
      this.notify('已阻止不安全的网页跳转');
      return;
    }
    if (this.isMainOrigin(url)) return;

    if (this.config.behavior.openExternalLinksInBrowser) {
      event.preventDefault();
      void shell.openExternal(url).catch((error) => {
        this.logger.warn(`打开外部链接失败: ${errorText(error)}`);
      });
      this.notify('外部链接已交由系统浏览器打开');
    }
  }

  private isMainOrigin(url: string): boolean {
    try {
      return new URL(url).origin === new URL(this.config.targetUrl).origin;
    } catch {
      return false;
    }
  }

  private hasValidTargetUrl(): boolean {
    if (!this.config.targetUrl) return false;
    return validateTargetUrl(this.config.targetUrl, this.config.security).ok;
  }

  private async loadTarget(force = false): Promise<void> {
    await this.monitorReady;
    if (!this.panel) return;
    this.performTargetLoad(force);
  }

  private performTargetLoad(force: boolean): void {
    const panel = this.panel;
    if (!panel) return;
    if (!this.config.targetUrl) {
      this.webState = {
        url: '',
        title: '',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
      };
      this.lastLoadedTargetUrl = '';
      void panel.targetWebContents.loadURL('about:blank').catch(() => {});
      return;
    }
    const check = validateTargetUrl(this.config.targetUrl, this.config.security);
    if (!check.ok || !check.url) {
      this.webState = { ...this.webState, error: check.reason ?? '目标网址无效' };
      this.logger.warn(`目标网址无效: ${check.reason ?? ''}`);
      return;
    }
    if (!force && this.lastLoadedTargetUrl === check.url) return;
    this.lastLoadedTargetUrl = check.url;
    this.webState = { ...this.webState, url: check.url, error: null };
    void panel.targetWebContents.loadURL(check.url).catch((error) => {
      this.webState = { ...this.webState, error: `无法打开网页：${errorText(error)}` };
      this.logger.warn(`加载目标网页失败: ${errorText(error)}`);
      this.broadcast();
    });
  }

  private syncWebState(patch: Partial<WebState>): void {
    const wc = this.panel?.targetWebContents;
    if (!wc || wc.isDestroyed()) {
      this.webState = { ...this.webState, ...patch };
      return;
    }
    this.webState = {
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      error: this.webState.error,
      ...patch,
    };
  }

  private showPanel(overlay?: OverlayName): void {
    const panel = this.ensurePanel();
    if (!panel) return;

    if (overlay) this.overlay = overlay;
    else if (!this.hasValidTargetUrl()) this.overlay = 'setup';
    else if (this.overlay === 'setup') this.overlay = 'none';

    this.positionPanel();
    panel.setOverlay(this.overlay);
    panel.show();
    this.panelOpen = true;
    if (this.hasValidTargetUrl()) void this.loadTarget();
    this.broadcast();
  }

  private hidePanel(): void {
    if (!this.panel) return;
    this.panel.hide();
    this.panelOpen = false;
    this.overlay = 'none';
    this.panel.setOverlay('none');
    this.broadcast();
  }

  private togglePanel(): void {
    if (this.panelOpen) this.hidePanel();
    else this.showPanel();
  }

  private setOverlay(overlay: OverlayName): void {
    if (!OVERLAYS.includes(overlay)) return;
    let next = overlay;
    if (next === 'none' && !this.hasValidTargetUrl()) next = 'setup';
    this.overlay = next;
    this.panel?.setOverlay(next);
    this.broadcast();
  }

  private positionPanel(): void {
    const panel = this.panel;
    const ball = this.ball;
    if (!panel || !ball) return;
    const ballPos = ball.getPosition();
    const size = this.config.window.ballSize;
    let panelSize = panel.window.getSize();
    let width = panelSize[0] ?? this.config.window.panelWidth;
    let height = panelSize[1] ?? this.config.window.panelHeight;
    const display = screen.getDisplayNearestPoint({
      x: ballPos.x + size / 2,
      y: ballPos.y + size / 2,
    });

    // 面板尺寸超过当前屏幕时收缩到工作区，避免内容无法操作
    if (width > display.workArea.width || height > display.workArea.height) {
      width = Math.min(width, display.workArea.width);
      height = Math.min(height, display.workArea.height);
      panel.setPanelSize(width, height);
      panelSize = panel.window.getSize();
      width = panelSize[0] ?? width;
      height = panelSize[1] ?? height;
    }

    const position = placePanelNearBall(
      { x: ballPos.x, y: ballPos.y, size },
      { width, height },
      display.workArea,
    );
    panel.window.setPosition(position.x, position.y);
  }

  // ---------------------------------------------------------------- 拖拽

  private startDrag(x: number, y: number): void {
    const ball = this.ball;
    if (!ball || ball.window.isDestroyed()) return;
    this.clearDrag();

    const position = ball.getPosition();
    const startedAt = Date.now();
    const dragState = {
      startX: x,
      startY: y,
      startedAt,
      moved: false,
      timer: setInterval(() => {
        const cursor = screen.getCursorScreenPoint();
        if (Math.hypot(cursor.x - dragState.startX, cursor.y - dragState.startY) >= 5) {
          dragState.moved = true;
        }
        const clamped = clampBallPosition(
          { x: cursor.x - (x - position.x), y: cursor.y - (y - position.y), displayId: '' },
          this.config.window.ballSize,
          this.displays(),
        );
        ball.moveTo(clamped.x, clamped.y);
      }, 16),
      safetyTimer: setTimeout(() => this.clearDrag(), 20_000),
    };
    dragState.timer.unref?.();
    dragState.safetyTimer.unref?.();
    this.drag = dragState;
  }

  private endDrag(): void {
    const drag = this.drag;
    if (!drag || !this.ball) {
      this.clearDrag();
      return;
    }
    const cursor = screen.getCursorScreenPoint();
    const distance = Math.hypot(cursor.x - drag.startX, cursor.y - drag.startY);
    const duration = Date.now() - drag.startedAt;
    const moved = drag.moved || distance >= 5;
    this.clearDrag();

    if (!moved && duration < 500) {
      this.togglePanel();
      return;
    }
    this.persistBallPosition();
  }

  private clearDrag(): void {
    if (!this.drag) return;
    clearInterval(this.drag.timer);
    clearTimeout(this.drag.safetyTimer);
    this.drag = null;
  }

  private persistBallPosition(): void {
    const ball = this.ball;
    if (!ball) return;
    const position = ball.getPosition();
    const clamped = clampBallPosition(
      { ...position, displayId: '' },
      this.config.window.ballSize,
      this.displays(),
    );
    ball.moveTo(clamped.x, clamped.y);
    this.config.position = clamped;
    void this.saveInternalConfig();
  }

  private ensureBallVisible(): void {
    const ball = this.ball;
    if (!ball) return;
    const position = ball.getPosition();
    const clamped = clampBallPosition(
      { ...position, displayId: this.config.position.displayId },
      this.config.window.ballSize,
      this.displays(),
    );
    if (clamped.x !== position.x || clamped.y !== position.y) {
      ball.moveTo(clamped.x, clamped.y);
    }
    if (
      clamped.x !== this.config.position.x ||
      clamped.y !== this.config.position.y ||
      clamped.displayId !== this.config.position.displayId
    ) {
      this.config.position = clamped;
      void this.saveInternalConfig();
    }
  }

  private hideBall(): void {
    this.clearDrag();
    this.ball?.hide();
    this.broadcast();
  }

  private toggleBallVisibility(): void {
    const ball = this.ball;
    if (!ball) return;
    if (ball.visible) {
      ball.hide();
    } else {
      this.ensureBallVisible();
      ball.showInactive();
    }
    this.broadcast();
  }

  /** 第二个实例或 Dock 激活时，把悬浮球重新带到桌面。 */
  reveal(): void {
    if (!this.ball) return;
    this.ensureBallVisible();
    this.ball.showInactive();
    if (this.panelOpen) this.panel?.show();
    this.broadcast();
  }

  // ---------------------------------------------------------------- 菜单与快捷键

  private buildMenuTemplate(): MenuItemConstructorOptions[] {
    return [
      {
        label: this.panelOpen ? '收起网页面板' : '展开网页面板',
        click: () => this.togglePanel(),
      },
      { label: 'WebSocket 监控', click: () => this.showPanel('monitor') },
      { label: '设置', click: () => this.showPanel('settings') },
      { type: 'separator' },
      {
        label: '检查更新',
        click: () => {
          this.showPanel('settings');
          void this.updater?.check();
        },
      },
      {
        label: `隐藏悬浮球（${process.platform === 'darwin' ? '⌘⇧B' : 'Ctrl+Shift+B'} 恢复）`,
        click: () => this.hideBall(),
      },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ];
  }

  private showBallMenu(): void {
    const menu = Menu.buildFromTemplate(this.buildMenuTemplate());
    menu.popup({ window: this.ball?.window });
  }

  /** Windows 托盘：右下角常驻图标，左键展开/收起面板，右键打开菜单。 */
  private createTray(): void {
    if (process.platform !== 'win32') return;
    try {
      const image = nativeImage.createFromPath(this.trayIconPath);
      if (image.isEmpty()) {
        this.logger.warn(`托盘图标加载失败，已跳过托盘: ${this.trayIconPath}`);
        return;
      }
      this.tray = new Tray(image);
      this.tray.setToolTip('Levitated Ball');
      this.tray.on('click', () => {
        this.reveal();
        this.togglePanel();
      });
      this.tray.on('right-click', () => {
        this.tray?.popUpContextMenu(Menu.buildFromTemplate(this.buildMenuTemplate()));
      });
    } catch (error) {
      this.logger.warn(`创建托盘图标失败: ${errorText(error)}`);
    }
  }

  private registerGlobalShortcut(): void {
    try {
      const ok = globalShortcut.register('CommandOrControl+Shift+B', () =>
        this.toggleBallVisibility(),
      );
      if (!ok) {
        this.logger.warn('全局快捷键 CommandOrControl+Shift+B 注册失败，可能已被占用');
      }
    } catch (error) {
      this.logger.warn(`注册全局快捷键失败: ${errorText(error)}`);
    }
  }

  private watchDisplays(): void {
    const handler = () => this.ensureBallVisible();
    screen.on('display-added', handler);
    screen.on('display-removed', handler);
    screen.on('display-metrics-changed', handler);
  }

  // ---------------------------------------------------------------- 配置

  /** 更新清单地址：设置项优先，留空回退到构建时注入的 CDN 地址。 */
  private effectiveConfig(): AppConfig {
    const manifestUrl = resolveManifestUrl(this.config.updates.manifestUrl);
    if (manifestUrl === this.config.updates.manifestUrl) return this.config;
    return {
      ...this.config,
      updates: { ...this.config.updates, manifestUrl },
    };
  }

  private async saveConfig(patch: unknown): Promise<SaveConfigResult> {
    const previous = this.config;
    const merged = mergeConfig(previous, patch);
    const { config } = normalizeConfig(merged);

    if (config.targetUrl) {
      const check = validateTargetUrl(config.targetUrl, config.security);
      if (!check.ok || !check.url) {
        return { ok: false, error: check.reason ?? '目标网址无效' };
      }
      config.targetUrl = check.url;
    } else {
      config.targetUrl = '';
    }

    if (config.updates.manifestUrl) {
      const check = validateManifestUrl(config.updates.manifestUrl, config.security);
      if (!check.ok || !check.url) {
        return { ok: false, error: check.reason ?? '更新清单地址无效' };
      }
      config.updates.manifestUrl = check.url;
    }

    try {
      await this.configStore.save(config);
    } catch (error) {
      return { ok: false, error: `保存配置失败：${errorText(error)}` };
    }

    this.config = config;
    try {
      await this.applyConfig(previous);
    } catch (error) {
      this.logger.warn(`应用配置时出错: ${errorText(error)}`);
    }
    this.broadcast();
    this.logger.info('配置已更新');
    return { ok: true, config };
  }

  private async applyConfig(previous: AppConfig): Promise<void> {
    const ball = this.ball;
    if (ball) {
      if (previous.window.ballSize !== this.config.window.ballSize) {
        ball.setBallSize(this.config.window.ballSize);
        this.ensureBallVisible();
      }
      if (previous.window.opacity !== this.config.window.opacity) {
        ball.setOpacity(this.config.window.opacity);
      }
    }

    const panel = this.panel;
    if (panel) {
      if (
        previous.window.panelWidth !== this.config.window.panelWidth ||
        previous.window.panelHeight !== this.config.window.panelHeight
      ) {
        panel.setPanelSize(this.config.window.panelWidth, this.config.window.panelHeight);
      }
      if (previous.window.alwaysOnTop !== this.config.window.alwaysOnTop) {
        panel.setAlwaysOnTop(this.config.window.alwaysOnTop);
      }
    }

    if (
      previous.monitoring.maxLogSizeMb !== this.config.monitoring.maxLogSizeMb ||
      previous.monitoring.retentionDays !== this.config.monitoring.retentionDays
    ) {
      await this.eventLog?.setLimits(
        this.config.monitoring.maxLogSizeMb * 1024 * 1024,
        this.config.monitoring.retentionDays,
      );
    }
    if (previous.monitoring.enabled !== this.config.monitoring.enabled) {
      this.monitor?.reconfigure();
    }

    if (
      previous.behavior.launchAtLogin !== this.config.behavior.launchAtLogin ||
      previous.behavior.startMinimized !== this.config.behavior.startMinimized
    ) {
      this.applyLoginItem();
    }

    const targetChanged =
      previous.targetUrl !== this.config.targetUrl ||
      previous.security.allowInsecureLocalhost !== this.config.security.allowInsecureLocalhost;

    if (targetChanged) {
      if (!this.config.targetUrl) {
        void this.loadTarget(true);
        if (this.panelOpen) this.setOverlay('setup');
      } else if (this.panel) {
        void this.loadTarget(true);
        if (this.overlay === 'setup') this.setOverlay('none');
      }
    }
  }

  private applyLoginItem(): void {
    // 开发环境下 Electron 没有稳定的登录项身份，调用会报权限错误；打包后生效
    if (!app.isPackaged) return;
    if (process.platform !== 'darwin' && process.platform !== 'win32') return;
    try {
      if (app.getLoginItemSettings().openAtLogin === this.config.behavior.launchAtLogin) {
        return;
      }
      app.setLoginItemSettings({
        openAtLogin: this.config.behavior.launchAtLogin,
      });
    } catch (error) {
      this.logger.warn(`设置开机启动失败: ${errorText(error)}`);
    }
  }

  private async saveInternalConfig(): Promise<void> {
    const { config } = normalizeConfig(this.config);
    this.config = config;
    try {
      await this.configStore.save(config);
    } catch (error) {
      this.logger.warn(`保存配置失败: ${errorText(error)}`);
    }
    this.broadcast();
  }

  // ---------------------------------------------------------------- 监控与更新

  private onMonitorEvent(event: WebSocketEvent): void {
    this.panel?.send('monitor:event', event);
  }

  private async queryMonitor(filter: MonitorFilter): Promise<WebSocketEvent[]> {
    if (!this.eventLog) return [];
    return this.eventLog.query(filter);
  }

  private notify(message: string): void {
    this.logger.info(`通知: ${message}`);
    this.panel?.send('ui:notice', message);
  }

  // ---------------------------------------------------------------- 状态与 IPC

  private displays(): DisplayInfo[] {
    return screen.getAllDisplays().map((display) => ({
      id: String(display.id),
      workArea: {
        x: display.workArea.x,
        y: display.workArea.y,
        width: display.workArea.width,
        height: display.workArea.height,
      },
    }));
  }

  getState(): AppState {
    return {
      config: this.config,
      version: app.getVersion(),
      builtinUpdateUrl: BUILTIN_UPDATE_MANIFEST_URL,
      panelOpen: this.panelOpen,
      overlay: this.overlay,
      ballVisible: this.ball?.visible ?? false,
      web: this.webState,
      monitor: this.monitorStatus,
      update: this.updater?.getState() ?? {
        phase: 'idle',
        currentVersion: app.getVersion(),
        availableVersion: null,
        releaseNotes: null,
        progress: 0,
        receivedBytes: 0,
        totalBytes: 0,
        bytesPerSecond: 0,
        error: null,
        artifactPath: null,
        format: null,
      },
    };
  }

  private broadcast(): void {
    const state = this.getState();
    this.ball?.send('app:state', state);
    this.panel?.send('app:state', state);
  }

  private isTrustedSender(event: IpcMainInvokeEvent): boolean {
    const senderId = event.sender.id;
    return Boolean(
      (this.ball && this.ball.id === senderId) || (this.panel && this.panel.id === senderId),
    );
  }

  private handle<T extends unknown[]>(
    channel: string,
    listener: (...args: T) => unknown,
  ): void {
    ipcMain.handle(channel, (event, ...args) => {
      if (!this.isTrustedSender(event)) {
        throw new Error('未授权的 IPC 调用来源');
      }
      return listener(...(args as T));
    });
  }

  private registerIpcHandlers(): void {
    this.handle('app:getState', () => this.getState());
    this.handle('app:getVersion', () => app.getVersion());
    this.handle('panel:toggle', () => this.togglePanel());
    this.handle('panel:setOverlay', (overlay: OverlayName) => this.setOverlay(overlay));
    this.handle('ball:dragStart', (x: number, y: number) => this.startDrag(x, y));
    this.handle('ball:dragEnd', () => this.endDrag());
    this.handle('ball:contextMenu', () => this.showBallMenu());
    this.handle('ball:hide', () => this.hideBall());
    this.handle('config:save', (patch: unknown) => this.saveConfig(patch));
    this.handle('web:navigate', (url: string) => this.navigateFromAddressBar(url));
    this.handle('web:back', () => {
      const wc = this.panel?.targetWebContents;
      if (wc && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    });
    this.handle('web:forward', () => {
      const wc = this.panel?.targetWebContents;
      if (wc && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    });
    this.handle('web:reload', () => {
      this.panel?.targetWebContents.reload();
    });
    this.handle('web:copyUrl', () => {
      const url = this.webState.url;
      if (url) clipboard.writeText(url);
      return url;
    });
    this.handle('monitor:query', (filter: MonitorFilter) => this.queryMonitor(filter));
    this.handle('monitor:clear', async () => {
      await this.eventLog?.clear();
    });
    this.handle('update:check', async () => {
      this.showPanel('settings');
      await this.updater?.check();
    });
    this.handle('update:download', async () => {
      await this.updater?.download();
    });
    this.handle('update:cancel', () => this.updater?.cancel());
    this.handle('update:install', async () => {
      await this.updater?.install();
    });
    this.handle('app:quit', () => app.quit());
  }

  private async navigateFromAddressBar(
    input: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const check = validateTargetUrl(input, this.config.security);
    if (!check.ok || !check.url) {
      return { ok: false, error: check.reason ?? '网址无效' };
    }
    const panel = this.panel ?? this.ensurePanel();
    if (!panel) return { ok: false, error: '网页面板尚未就绪' };
    await this.monitorReady;
    this.lastLoadedTargetUrl = check.url;
    this.webState = { ...this.webState, url: check.url, error: null };
    void panel.targetWebContents.loadURL(check.url).catch((error) => {
      this.webState = { ...this.webState, error: `无法打开网页：${errorText(error)}` };
      this.broadcast();
    });
    return { ok: true };
  }

  // ---------------------------------------------------------------- 生命周期

  private installLifecycleHandlers(): void {
    app.on('before-quit', (event) => {
      if (this.shutdownDone) return;
      event.preventDefault();
      void this.shutdown();
    });
  }

  private async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.quitting = true;

    this.clearDrag();
    if (this.panelResizeTimer) clearTimeout(this.panelResizeTimer);
    if (this.updateTimer) clearTimeout(this.updateTimer);
    this.updater?.cancel();

    if (this.ball) {
      const position = this.ball.getPosition();
      const clamped = clampBallPosition(
        { ...position, displayId: '' },
        this.config.window.ballSize,
        this.displays(),
      );
      this.config.position = clamped;
    }

    try {
      await this.configStore.save(this.config);
    } catch (error) {
      this.logger.warn(`退出时保存配置失败: ${errorText(error)}`);
    }
    try {
      await this.eventLog?.close();
    } catch {
      // 忽略
    }
    this.monitor?.dispose();
    this.tray?.destroy();
    this.tray = null;
    globalShortcut.unregisterAll();
    this.shutdownDone = true;
    app.quit();
  }
}
