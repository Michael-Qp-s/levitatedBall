import type { AppConfig } from '../../shared/types.ts';

export const DEFAULT_CONFIG: AppConfig = {
  schemaVersion: 1,
  targetUrl: '',
  window: {
    ballSize: 56,
    panelWidth: 900,
    panelHeight: 650,
    alwaysOnTop: true,
    opacity: 1,
  },
  behavior: {
    launchAtLogin: false,
    startMinimized: true,
    restorePageSession: true,
    openExternalLinksInBrowser: true,
  },
  monitoring: {
    enabled: true,
    capturePayload: false,
    maxPayloadBytes: 4096,
    maxLogSizeMb: 50,
    retentionDays: 7,
    redactSensitiveFields: true,
  },
  updates: {
    channel: 'stable',
    autoCheck: true,
    manifestUrl: '',
  },
  security: {
    allowInsecureLocalhost: false,
  },
  position: {
    displayId: '',
    x: -1,
    y: -1,
  },
};
