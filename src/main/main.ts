import { app } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../shared/types.ts';
import { AppController } from './appController.ts';
import { DEFAULT_CONFIG } from './config/defaults.ts';
import { mergeConfig, normalizeConfig } from './config/schema.ts';
import { ConfigStore } from './config/store.ts';
import { Logger } from './logging/logger.ts';

let controller: AppController | null = null;

async function loadPublicKey(appRoot: string, logger: Logger): Promise<string> {
  const candidates = [
    path.join(process.resourcesPath, 'update-public-key.pem'),
    path.join(appRoot, 'resources', 'update-public-key.pem'),
    path.join(app.getAppPath(), 'resources', 'update-public-key.pem'),
    path.join(process.cwd(), 'resources', 'update-public-key.pem'),
  ];
  for (const candidate of candidates) {
    try {
      return await fs.readFile(candidate, 'utf8');
    } catch {
      // 尝试下一个位置
    }
  }
  logger.warn(
    `未找到更新公钥 resources/update-public-key.pem，在线更新将无法通过签名校验（已尝试：${candidates.join(', ')}）`,
  );
  return '';
}

/** 兼容源码运行与打包运行，找到包含 dist 资源的应用根目录。 */
async function resolveAppRoot(): Promise<string> {
  // 打包后 app.getAppPath() 指向 app.asar，必须优先使用，
  // 否则可能错误地读取启动时工作目录下的 dist。
  const candidates = [app.getAppPath(), process.cwd()];
  for (const candidate of candidates) {
    try {
      await fs.access(path.join(candidate, 'dist', 'renderer', 'panel', 'index.html'));
      return candidate;
    } catch {
      // 继续尝试
    }
  }
  return app.getAppPath();
}

/** 按优先级查找随应用打包的资源文件（打包后 extraResources 优先）。 */
async function resolveResourcePath(appRoot: string, fileName: string): Promise<string> {
  const candidates = [
    path.join(process.resourcesPath, fileName),
    path.join(appRoot, 'resources', fileName),
    path.join(app.getAppPath(), 'resources', fileName),
    path.join(process.cwd(), 'resources', fileName),
  ];
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // 继续尝试
    }
  }
  return candidates[0]!;
}

/** 读取打包时内置的默认配置（resources/default-config.json）。 */
async function loadBundledDefaults(appRoot: string, logger: Logger): Promise<AppConfig> {
  const candidates = [
    path.join(process.resourcesPath, 'default-config.json'),
    path.join(appRoot, 'resources', 'default-config.json'),
    path.join(app.getAppPath(), 'resources', 'default-config.json'),
    path.join(process.cwd(), 'resources', 'default-config.json'),
  ];
  for (const candidate of candidates) {
    try {
      const text = await fs.readFile(candidate, 'utf8');
      const { config, warnings } = normalizeConfig(mergeConfig(DEFAULT_CONFIG, JSON.parse(text)));
      for (const warning of warnings) logger.warn(`默认配置: ${warning}`);
      logger.info(`已加载打包默认配置: ${candidate}`);
      return config;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`读取打包默认配置失败 ${candidate}: ${message}`);
    }
  }
  return structuredClone(DEFAULT_CONFIG);
}

async function bootstrap(): Promise<void> {
  if (process.platform === 'win32') {
    // 与 build.appId 保持一致，保证任务栏分组与通知身份正确
    app.setAppUserModelId('com.levitatedball.app');
  }

  const userData = app.getPath('userData');
  const logger = new Logger({ dir: path.join(userData, 'logs') });

  const appRoot = await resolveAppRoot();
  logger.info(
    `运行环境: isPackaged=${app.isPackaged} appPath=${app.getAppPath()} cwd=${process.cwd()} appRoot=${appRoot}`,
  );

  const configStore = new ConfigStore({
    filePath: path.join(userData, 'config.json'),
    defaults: await loadBundledDefaults(appRoot, logger),
    onWarning: (message) => logger.warn(message),
  });

  const preloadPath = path.join(appRoot, 'dist', 'preload', 'control.js');
  const ballHtmlPath = path.join(appRoot, 'dist', 'renderer', 'ball', 'index.html');
  const panelHtmlPath = path.join(appRoot, 'dist', 'renderer', 'panel', 'index.html');

  controller = new AppController({
    configStore,
    logger,
    publicKeyPem: await loadPublicKey(appRoot, logger),
    preloadPath,
    ballHtmlPath,
    panelHtmlPath,
    trayIconPath: await resolveResourcePath(appRoot, 'tray.png'),
  });
  await controller.init();

  app.on('second-instance', () => controller?.reveal());
  app.on('activate', () => controller?.reveal());
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('window-all-closed', () => {
    // 悬浮球是本应用的常驻窗口，这里不退出；退出由菜单/快捷键触发
  });

  app
    .whenReady()
    .then(bootstrap)
    .catch((error: Error) => {
      console.error('应用启动失败', error);
      app.quit();
    });
}

process.on('uncaughtException', (error) => {
  console.error('未捕获异常', error);
});
process.on('unhandledRejection', (reason) => {
  console.error('未处理的 Promise 拒绝', reason);
});
