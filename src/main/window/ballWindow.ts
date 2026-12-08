import { BrowserWindow } from 'electron';

export interface BallWindowOptions {
  size: number;
  opacity: number;
  preloadPath: string;
  htmlPath: string;
}

export class BallWindow {
  readonly window: BrowserWindow;

  constructor(options: BallWindowOptions) {
    this.window = new BrowserWindow({
      width: options.size,
      height: options.size,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      acceptFirstMouse: true,
      type: process.platform === 'darwin' ? 'panel' : undefined,
      webPreferences: {
        preload: options.preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        spellcheck: false,
        devTools: false,
      },
    });

    this.window.setAlwaysOnTop(true, 'floating');
    this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.window.setOpacity(options.opacity);
    void this.window.loadFile(options.htmlPath);
  }

  get webContents() {
    return this.window.webContents;
  }

  get id(): number {
    return this.window.webContents.id;
  }

  get visible(): boolean {
    return this.window.isVisible();
  }

  showInactive(): void {
    this.window.showInactive();
  }

  hide(): void {
    this.window.hide();
  }

  setBallSize(size: number): void {
    const position = this.window.getPosition();
    this.window.setSize(size, size);
    this.window.setPosition(position[0] ?? 0, position[1] ?? 0);
  }

  setOpacity(opacity: number): void {
    this.window.setOpacity(opacity);
  }

  moveTo(x: number, y: number): void {
    this.window.setPosition(Math.round(x), Math.round(y));
  }

  getPosition(): { x: number; y: number } {
    const position = this.window.getPosition();
    return { x: position[0] ?? 0, y: position[1] ?? 0 };
  }

  send(channel: string, payload: unknown): void {
    if (!this.window.isDestroyed()) this.window.webContents.send(channel, payload);
  }

  destroy(): void {
    if (!this.window.isDestroyed()) this.window.destroy();
  }
}
