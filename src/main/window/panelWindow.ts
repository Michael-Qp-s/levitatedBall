import { BrowserWindow, WebContentsView } from 'electron';
import type { OverlayName } from '../../shared/types.ts';

export const PANEL_TOOLBAR_HEIGHT = 46;

export interface PanelWindowOptions {
  width: number;
  height: number;
  alwaysOnTop: boolean;
  preloadPath: string;
  htmlPath: string;
}

/**
 * 网页面板：本地控制 UI（工具栏 + 设置/监控页）+ 长期存活的 WebContentsView。
 * 收起时只隐藏窗口，不销毁 WebView，页面 JS 与 WebSocket 继续运行。
 */
export class PanelWindow {
  readonly window: BrowserWindow;
  readonly view: WebContentsView;
  private overlay: OverlayName = 'none';

  constructor(options: PanelWindowOptions) {
    this.window = new BrowserWindow({
      width: options.width,
      height: options.height,
      minWidth: 480,
      minHeight: 360,
      frame: false,
      show: false,
      backgroundColor: '#0d1016',
      maximizable: false,
      fullscreenable: false,
      webPreferences: {
        preload: options.preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        devTools: true,
      },
    });
    this.window.setAlwaysOnTop(options.alwaysOnTop, 'floating');
    if (process.platform === 'darwin') {
      this.window.setVisibleOnAllWorkspaces(options.alwaysOnTop, {
        visibleOnFullScreen: options.alwaysOnTop,
      });
    }

    this.view = new WebContentsView({
      webPreferences: {
        partition: 'persist:target',
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        // 关键：窗口隐藏后不要让 Chromium 节流页面定时器/网络
        backgroundThrottling: false,
      },
    });
    this.window.contentView.addChildView(this.view);
    this.view.setVisible(false);

    this.window.on('resize', () => this.layout());
    this.window.on('closed', () => {
      try {
        this.window.contentView.removeChildView(this.view);
      } catch {
        // 忽略
      }
    });
    void this.window.loadFile(options.htmlPath);
  }

  get webContents() {
    return this.window.webContents;
  }

  get targetWebContents() {
    return this.view.webContents;
  }

  get id(): number {
    return this.window.webContents.id;
  }

  get visible(): boolean {
    return this.window.isVisible();
  }

  show(): void {
    this.window.show();
    this.window.focus();
    this.layout();
  }

  hide(): void {
    this.window.hide();
  }

  close(): void {
    this.window.close();
  }

  destroy(): void {
    if (!this.window.isDestroyed()) this.window.destroy();
  }

  setOverlay(overlay: OverlayName): void {
    this.overlay = overlay;
    this.layout();
  }

  setAlwaysOnTop(alwaysOnTop: boolean): void {
    this.window.setAlwaysOnTop(alwaysOnTop, 'floating');
    if (process.platform === 'darwin') {
      this.window.setVisibleOnAllWorkspaces(alwaysOnTop, {
        visibleOnFullScreen: alwaysOnTop,
      });
    }
  }

  setPanelSize(width: number, height: number): void {
    const size = this.window.getSize();
    if (size[0] !== width || size[1] !== height) {
      this.window.setSize(width, height);
    }
  }

  /** 根据窗口内容尺寸摆放 WebContentsView；遮罩页打开时隐藏网页视图。 */
  layout(): void {
    if (this.window.isDestroyed()) return;
    const size = this.window.getContentSize();
    const width = size[0] ?? 0;
    const height = size[1] ?? 0;
    const showWeb = this.overlay === 'none';
    this.view.setVisible(showWeb);
    if (!showWeb) return;
    this.view.setBounds({
      x: 0,
      y: PANEL_TOOLBAR_HEIGHT,
      width: Math.max(0, width),
      height: Math.max(0, height - PANEL_TOOLBAR_HEIGHT),
    });
  }

  send(channel: string, payload: unknown): void {
    if (!this.window.isDestroyed()) this.window.webContents.send(channel, payload);
  }
}
