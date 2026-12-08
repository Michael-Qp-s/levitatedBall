import type {
  AppConfig,
  AppState,
  MonitorFilter,
  OverlayName,
  UpdateState,
  WebSocketEvent,
} from '../../shared/types.ts';

const overlay = document.getElementById('overlay') as HTMLElement;
const addressForm = document.getElementById('address-form') as HTMLFormElement;
const addressInput = document.getElementById('address') as HTMLInputElement;
const addressDot = document.getElementById('address-dot') as HTMLSpanElement;
const backButton = document.getElementById('btn-back') as HTMLButtonElement;
const forwardButton = document.getElementById('btn-forward') as HTMLButtonElement;
const reloadButton = document.getElementById('btn-reload') as HTMLButtonElement;
const wsPill = document.getElementById('ws-pill') as HTMLButtonElement;
const wsLabel = document.getElementById('ws-label') as HTMLSpanElement;
const monitorButton = document.getElementById('btn-monitor') as HTMLButtonElement;
const settingsButton = document.getElementById('btn-settings') as HTMLButtonElement;
const collapseButton = document.getElementById('btn-collapse') as HTMLButtonElement;
const toastElement = document.getElementById('toast') as HTMLElement;

let state: AppState | null = null;
let renderedOverlay: OverlayName = 'none';
let monitorEvents: WebSocketEvent[] = [];
let selectedEventId: string | null = null;
let lastNotifiedError = '';
let toastTimer: number | null = null;
let monitorRenderTimer: number | null = null;
let searchTimer: number | null = null;

const EVENT_LABELS: Record<WebSocketEvent['eventType'], string> = {
  created: '创建',
  open: '打开',
  sent: '发送',
  received: '接收',
  error: '错误',
  closed: '关闭',
};

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function checked(value: boolean): string {
  return value ? 'checked' : '';
}

function toast(message: string, kind: 'info' | 'error' = 'info'): void {
  toastElement.textContent = message;
  toastElement.classList.toggle('error', kind === 'error');
  toastElement.classList.add('visible');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastElement.classList.remove('visible');
  }, kind === 'error' ? 6000 : 3200);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(
    date.getMilliseconds(),
    3,
  )}`;
}

function applyState(next: AppState): void {
  const previous = state;
  state = next;

  document.title = next.web.title ? `${next.web.title} · Levitated Ball` : 'Levitated Ball';
  updateToolbar();

  if (!previous || previous.overlay !== next.overlay) {
    renderOverlay(next.overlay);
  } else if (next.overlay === 'settings') {
    renderUpdatePanel();
  } else if (next.overlay === 'monitor') {
    refreshMonitorStatus();
  }

  if (next.web.error) {
    if (next.web.error !== lastNotifiedError) {
      lastNotifiedError = next.web.error;
      toast(next.web.error, 'error');
    }
  } else {
    lastNotifiedError = '';
  }

  if (document.activeElement !== addressInput) {
    addressInput.value = next.web.url || next.config.targetUrl;
  }
  addressForm.classList.toggle('has-error', Boolean(next.web.error));
  settingsButton.classList.toggle(
    'has-update',
    next.update.phase === 'available' || next.update.phase === 'ready',
  );
}

function updateToolbar(): void {
  if (!state) return;
  backButton.disabled = !state.web.canGoBack;
  forwardButton.disabled = !state.web.canGoForward;

  addressDot.className = 'address-dot';
  if (state.web.loading) addressDot.classList.add('loading');
  else if (state.web.error) addressDot.classList.add('error');
  else if (state.web.url) addressDot.classList.add('connected');

  const monitor = state.monitor;
  const openCount = monitor.connections.filter((item) => item.state === 'open').length;
  const hasError = monitor.connections.some((item) => item.state === 'error');
  wsPill.className = 'ws-pill';

  if (!monitor.enabled) {
    wsPill.classList.add('warn');
    wsLabel.textContent = 'WS 已关闭';
  } else if (!monitor.available) {
    wsPill.classList.add('warn');
    wsLabel.textContent = 'WS 未接入';
  } else {
    if (hasError) wsPill.classList.add('error');
    else if (openCount > 0) wsPill.classList.add('ok');
    wsLabel.textContent = `WS ${openCount}`;
  }

  const latest = monitor.connections.reduce((value, item) => Math.max(value, item.lastEventAt), 0);
  const pieces = [`${openCount} 个连接`];
  if (latest) pieces.push(`最近活动 ${formatTime(latest)}`);
  if (monitor.reason) pieces.push(monitor.reason);
  wsPill.title = pieces.join('\n');
}

function updateOverlayVisibility(name: OverlayName): void {
  if (name === 'none') {
    overlay.classList.add('hidden');
    overlay.innerHTML = '';
    monitorEvents = [];
    selectedEventId = null;
  } else {
    overlay.classList.remove('hidden');
  }
}

function renderOverlay(name: OverlayName): void {
  renderedOverlay = name;
  updateOverlayVisibility(name);
  if (name === 'none' || !state) return;
  overlay.scrollTop = 0;

  if (name === 'setup') {
    overlay.innerHTML = setupTemplate();
    const input = overlay.querySelector<HTMLInputElement>('input[name="targetUrl"]');
    input?.focus();
    return;
  }
  if (name === 'settings') {
    overlay.innerHTML = settingsTemplate(state.config, state.builtinUpdateUrl);
    const range = overlay.querySelector<HTMLInputElement>('#opacity-range');
    const output = overlay.querySelector<HTMLOutputElement>('#opacity-output');
    if (range && output) {
      output.textContent = `${Math.round(Number(range.value) * 100)}%`;
      range.addEventListener('input', () => {
        output.textContent = `${Math.round(Number(range.value) * 100)}%`;
      });
    }
    renderUpdatePanel();
    return;
  }
  overlay.innerHTML = monitorTemplate();
  refreshMonitorStatus();
  bindMonitorControls();
  void loadMonitorEvents();
}

function setupTemplate(): string {
  return `
    <div class="setup">
      <div class="setup-card">
        <div class="setup-logo"></div>
        <h1>欢迎使用 Levitated Ball</h1>
        <p>配置一个要常驻桌面的网页。点击悬浮球展开网页，再次点击收起，网页与 WebSocket 连接会继续在后台运行。</p>
        <form id="setup-form" class="setup-form" autocomplete="off">
          <input type="text" name="targetUrl" placeholder="https://example.com" spellcheck="false" />
          <button type="submit">保存并打开</button>
        </form>
        <p id="setup-error" class="setup-error"></p>
        <ul class="setup-points">
          <li>默认只允许 HTTPS 网址，开发调试可显式允许 localhost。</li>
          <li>收起面板不会销毁网页，登录状态和页面输入都会保留。</li>
          <li>WebSocket 事件仅记录在本机，默认不保存消息正文。</li>
        </ul>
        <div class="setup-footer">
          <span class="muted" style="font-size: 11.5px">可以稍后在设置中修改所有选项</span>
          <button class="ghost-button" type="button" data-action="open-settings">更多设置</button>
        </div>
      </div>
    </div>
  `;
}

function settingsTemplate(config: AppConfig, builtinUpdateUrl: string): string {
  const builtin = builtinUpdateUrl.trim();
  return `
    <div class="overlay-inner">
      <header class="overlay-header">
        <div>
          <h1>设置</h1>
          <p>修改后点击“保存设置”立即生效，配置保存在本机用户数据目录。</p>
        </div>
        <div class="header-actions">
          <button class="ghost-button" type="button" data-action="close-overlay">返回网页</button>
        </div>
      </header>

      <form id="settings-form" class="settings-form" autocomplete="off">
        <section class="card">
          <h2>目标网页</h2>
          <p class="card-sub">悬浮球点击后加载的站点。默认只允许 HTTPS。</p>
          <label class="field">
            <span>网址</span>
            <input type="text" name="targetUrl" value="${esc(config.targetUrl)}" placeholder="https://example.com" spellcheck="false" />
            <small>开发调试可开启 localhost HTTP，但必须显式写端口，例如 http://localhost:8787。</small>
          </label>
          <label class="check">
            <input type="checkbox" name="allowInsecureLocalhost" ${checked(config.security.allowInsecureLocalhost)} />
            <span>允许 localhost 的 HTTP 网址<small>仅用于本地开发，生产环境请保持关闭。</small></span>
          </label>
        </section>

        <div class="grid-2">
          <section class="card">
            <h2>悬浮球与面板</h2>
            <p class="card-sub">尺寸和透明度会立即应用。</p>
            <div class="row-2">
              <label class="field">
                <span>悬浮球尺寸 (px)</span>
                <input type="number" name="ballSize" min="40" max="96" value="${config.window.ballSize}" />
              </label>
              <label class="field">
                <span>透明度</span>
                <div class="range-row">
                  <input id="opacity-range" type="range" name="opacity" min="0.3" max="1" step="0.05" value="${config.window.opacity}" />
                  <output id="opacity-output">${Math.round(config.window.opacity * 100)}%</output>
                </div>
              </label>
            </div>
            <div class="row-2">
              <label class="field">
                <span>面板宽度 (px)</span>
                <input type="number" name="panelWidth" min="480" max="4000" value="${config.window.panelWidth}" />
              </label>
              <label class="field">
                <span>面板高度 (px)</span>
                <input type="number" name="panelHeight" min="360" max="4000" value="${config.window.panelHeight}" />
              </label>
            </div>
            <label class="check">
              <input type="checkbox" name="alwaysOnTop" ${checked(config.window.alwaysOnTop)} />
              <span>面板置顶<small>悬浮球始终置顶。</small></span>
            </label>
          </section>

          <section class="card">
            <h2>启动与行为</h2>
            <p class="card-sub">控制启动方式和网页跳转策略。</p>
            <label class="check">
              <input type="checkbox" name="launchAtLogin" ${checked(config.behavior.launchAtLogin)} />
              <span>开机自动启动<small>macOS / Windows 生效。</small></span>
            </label>
            <label class="check">
              <input type="checkbox" name="startMinimized" ${checked(config.behavior.startMinimized)} />
              <span>启动时仅显示悬浮球<small>关闭后启动会直接展开网页面板。</small></span>
            </label>
            <label class="check">
              <input type="checkbox" name="restorePageSession" ${checked(config.behavior.restorePageSession)} />
              <span>启动时恢复上次网页会话<small>启动后提前在后台加载页面并开始监控。</small></span>
            </label>
            <label class="check">
              <input type="checkbox" name="openExternalLinksInBrowser" ${checked(config.behavior.openExternalLinksInBrowser)} />
              <span>外部链接交给系统浏览器<small>跨站跳转与弹窗不在应用内打开。注意这可能导致第三方登录流程跳转失败。</small></span>
            </label>
          </section>
        </div>

        <section class="card">
          <h2>WebSocket 监控</h2>
          <p class="card-sub">通过 Chromium 调试协议捕获本应用网页面板中的 WebSocket 生命周期与消息元数据。</p>
          <label class="check">
            <input type="checkbox" name="monitoringEnabled" ${checked(config.monitoring.enabled)} />
            <span>启用监控<small>关闭后不会接入调试通道。</small></span>
          </label>
          <label class="check">
            <input type="checkbox" name="capturePayload" ${checked(config.monitoring.capturePayload)} />
            <span>记录消息正文<small>默认关闭，仅记录事件类型、方向和字节数。</small></span>
          </label>
          <label class="check">
            <input type="checkbox" name="redactSensitiveFields" ${checked(config.monitoring.redactSensitiveFields)} />
            <span>对常见敏感字段脱敏<small>如 Authorization、token、password。脱敏不能保证覆盖全部敏感信息。</small></span>
          </label>
          <div class="row-2">
            <label class="field">
              <span>单条正文最大字节</span>
              <input type="number" name="maxPayloadBytes" min="64" max="1048576" value="${config.monitoring.maxPayloadBytes}" />
            </label>
            <label class="field">
              <span>日志容量上限 (MB)</span>
              <input type="number" name="maxLogSizeMb" min="1" max="1024" value="${config.monitoring.maxLogSizeMb}" />
            </label>
          </div>
          <label class="field">
            <span>日志保留天数</span>
            <input type="number" name="retentionDays" min="1" max="365" value="${config.monitoring.retentionDays}" />
          </label>
          <div class="warning">网页消息可能包含 Cookie、Token 或业务机密。日志只保存在本机用户数据目录，不会上传服务器。开启正文记录前请确认风险。</div>
          <div class="update-actions">
            <button class="small-button" type="button" data-action="open-monitor">打开监控面板</button>
            <button class="small-button" type="button" data-action="clear-logs">清空监控日志</button>
          </div>
        </section>

        <section class="card">
          <h2>在线更新</h2>
          <p class="card-sub">清单与安装包必须通过 Ed25519 签名和 SHA-256 校验，校验通过的安装包才会被打开。</p>
          <label class="field">
            <span>发布清单地址</span>
            <input type="text" name="manifestUrl" value="${esc(config.updates.manifestUrl)}" placeholder="${esc(
              builtin || 'https://cdn.example.com/levitated-ball/stable.json',
            )}" spellcheck="false" />
            <small>${
              builtin
                ? `留空使用构建时内置的 CDN 清单：${esc(builtin)}`
                : '留空表示不启用在线更新。开发环境可在允许 localhost HTTP 后使用本地清单服务。'
            }</small>
          </label>
          <label class="field">
            <span>更新通道</span>
            <select name="channel">
              <option value="stable" ${config.updates.channel === 'stable' ? 'selected' : ''}>稳定版 stable</option>
              <option value="beta" ${config.updates.channel === 'beta' ? 'selected' : ''}>测试版 beta</option>
            </select>
          </label>
          <label class="check">
            <input type="checkbox" name="autoCheck" ${checked(config.updates.autoCheck)} />
            <span>启动后自动检查更新</span>
          </label>
          <div id="update-panel"></div>
        </section>

        <div class="form-footer">
          <span id="form-error" class="form-error"></span>
          <button class="danger-button" type="button" data-action="quit">退出应用</button>
          <button class="primary-button" type="submit">保存设置</button>
        </div>
      </form>
    </div>
  `;
}

function monitorTemplate(): string {
  return `
    <div class="overlay-inner monitor-inner">
      <header class="overlay-header">
        <div>
          <h1>WebSocket 监控</h1>
          <p id="monitor-sub" class="muted"></p>
        </div>
        <div class="header-actions">
          <button class="ghost-button" type="button" data-action="clear-logs">清空日志</button>
          <button class="primary-button" type="button" data-action="close-overlay">返回网页</button>
        </div>
      </header>
      <div id="monitor-banner" class="banner"></div>
      <div class="filters">
        <input id="m-search" type="search" placeholder="搜索连接地址、正文、错误信息..." />
        <select id="m-direction">
          <option value="all">全部方向</option>
          <option value="incoming">接收</option>
          <option value="outgoing">发送</option>
        </select>
        <select id="m-connection"><option value="">全部连接</option></select>
        <select id="m-range">
          <option value="0">全部时间</option>
          <option value="300000">最近 5 分钟</option>
          <option value="3600000">最近 1 小时</option>
          <option value="86400000">最近 24 小时</option>
        </select>
      </div>
      <div class="monitor-layout">
        <div id="event-list" class="event-list"></div>
        <aside id="event-detail" class="event-detail">点击左侧事件查看完整元数据。</aside>
      </div>
    </div>
  `;
}

function bindMonitorControls(): void {
  const search = document.getElementById('m-search') as HTMLInputElement | null;
  const direction = document.getElementById('m-direction') as HTMLSelectElement | null;
  const connection = document.getElementById('m-connection') as HTMLSelectElement | null;
  const range = document.getElementById('m-range') as HTMLSelectElement | null;
  const list = document.getElementById('event-list') as HTMLElement | null;
  if (!search || !direction || !connection || !range || !list) return;

  search.addEventListener('input', () => {
    if (searchTimer) window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => void loadMonitorEvents(), 260);
  });
  for (const element of [direction, connection, range]) {
    element.addEventListener('change', () => void loadMonitorEvents());
  }
  list.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-event-id]');
    if (!target) return;
    selectedEventId = target.dataset.eventId ?? null;
    for (const row of list.querySelectorAll('.event-row')) {
      row.classList.toggle('selected', (row as HTMLElement).dataset.eventId === selectedEventId);
    }
    renderEventDetail();
  });
}

function currentFilter(): MonitorFilter {
  const search = document.getElementById('m-search') as HTMLInputElement | null;
  const direction = document.getElementById('m-direction') as HTMLSelectElement | null;
  const connection = document.getElementById('m-connection') as HTMLSelectElement | null;
  const range = document.getElementById('m-range') as HTMLSelectElement | null;
  const rangeValue = Number(range?.value ?? 0);
  const filter: MonitorFilter = { limit: 500 };
  if (search?.value.trim()) filter.text = search.value.trim();
  if (direction?.value === 'incoming' || direction?.value === 'outgoing') {
    filter.direction = direction.value;
  }
  if (connection?.value) filter.connectionId = connection.value;
  if (rangeValue > 0) filter.since = Date.now() - rangeValue;
  return filter;
}

function matchesFilter(event: WebSocketEvent): boolean {
  const filter = currentFilter();
  if (filter.connectionId && event.connectionId !== filter.connectionId) return false;
  if (filter.direction && event.direction !== filter.direction) return false;
  if (filter.since !== undefined && event.timestamp < filter.since) return false;
  if (filter.text) {
    const haystack = [
      event.eventType,
      event.socketUrl,
      event.pageUrl,
      event.payloadPreview ?? '',
      event.errorMessage ?? '',
    ]
      .join('\n')
      .toLowerCase();
    if (!haystack.includes(filter.text.toLowerCase())) return false;
  }
  return true;
}

async function loadMonitorEvents(): Promise<void> {
  const filter = currentFilter();
  const events = await window.ballApi.monitorQuery(filter);
  monitorEvents = events;
  if (selectedEventId && !events.some((event) => event.id === selectedEventId)) {
    selectedEventId = null;
  }
  renderEventList();
  renderEventDetail();
}

function scheduleMonitorRender(): void {
  if (monitorRenderTimer) return;
  monitorRenderTimer = window.setTimeout(() => {
    monitorRenderTimer = null;
    renderEventList();
    renderEventDetail();
  }, 300);
}

function renderEventList(): void {
  const list = document.getElementById('event-list');
  if (!list) return;
  if (monitorEvents.length === 0) {
    list.innerHTML = '<div class="empty">暂无匹配的 WebSocket 事件。保持页面打开，连接建立后会自动出现在这里。</div>';
    return;
  }
  const rows = [...monitorEvents]
    .reverse()
    .map((event) => {
      const selected = event.id === selectedEventId ? ' selected' : '';
      const preview = event.payloadPreview
        ? event.payloadPreview
        : event.errorMessage
          ? event.errorMessage
          : event.socketUrl || event.pageUrl || '—';
      return `
        <button class="event-row${selected}" type="button" data-event-id="${esc(event.id)}" title="${esc(
          event.socketUrl,
        )}">
          <span class="event-time">${formatTime(event.timestamp)}</span>
          <span class="event-type t-${event.eventType}">${EVENT_LABELS[event.eventType]}</span>
          <span class="event-size">${event.payloadSize ? formatBytes(event.payloadSize) : '—'}</span>
          <span class="event-preview">${esc(preview)}</span>
        </button>
      `;
    })
    .join('');
  list.innerHTML = rows;
}

function renderEventDetail(): void {
  const detail = document.getElementById('event-detail');
  if (!detail) return;
  const event = monitorEvents.find((item) => item.id === selectedEventId);
  if (!event) {
    detail.textContent = '点击左侧事件查看完整元数据。';
    return;
  }
  detail.innerHTML = `
    <div><strong>${EVENT_LABELS[event.eventType]}</strong> · ${formatTime(event.timestamp)}</div>
    <pre>${esc(JSON.stringify(event, null, 2))}</pre>
  `;
}

function refreshMonitorStatus(): void {
  if (!state) return;
  const sub = document.getElementById('monitor-sub');
  const banner = document.getElementById('monitor-banner');
  if (!sub || !banner) return;

  const connections = state.monitor.connections;
  const open = connections.filter((item) => item.state === 'open').length;
  const sent = connections.reduce((total, item) => total + item.messagesSent, 0);
  const received = connections.reduce((total, item) => total + item.messagesReceived, 0);
  sub.textContent = `${open} 个连接 · 发送 ${sent} 条 · 接收 ${received} 条 · 来源 Chromium CDP`;

  let bannerClass = 'banner';
  let text: string;
  if (!state.monitor.enabled) {
    bannerClass += ' warn';
    text = '监控已在设置中关闭。';
  } else if (!state.monitor.available) {
    bannerClass += ' error';
    text = `监控尚未接入：${state.monitor.reason ?? '等待网页面板创建'}`;
  } else if (state.config.monitoring.capturePayload) {
    bannerClass += ' warn';
    text = state.config.monitoring.redactSensitiveFields
      ? '正在记录消息正文（已按常见字段脱敏）。日志仅保存在本机，请避免在共享电脑上长期开启。'
      : '正在记录完整消息正文，包含潜在敏感信息。日志仅保存在本机，请谨慎使用。';
  } else {
    text = '仅记录连接生命周期、方向和字节数，未保存消息正文。可在设置中显式开启正文记录。';
  }
  banner.className = bannerClass;
  banner.textContent = text;

  syncConnectionOptions();
}

function syncConnectionOptions(): void {
  const select = document.getElementById('m-connection') as HTMLSelectElement | null;
  if (!select || !state) return;
  const current = select.value;
  const options = ['<option value="">全部连接</option>'];
  for (const connection of state.monitor.connections) {
    const label = `${connection.state} · ${connection.url || connection.id}`;
    options.push(
      `<option value="${esc(connection.id)}">${esc(label.length > 90 ? `${label.slice(0, 90)}…` : label)}</option>`,
    );
  }
  select.innerHTML = options.join('');
  if (current && state.monitor.connections.some((item) => item.id === current)) {
    select.value = current;
  }
}

function updatePhaseLabel(update: UpdateState): string {
  switch (update.phase) {
    case 'idle':
      return '尚未检查更新';
    case 'checking':
      return '正在检查更新…';
    case 'available':
      return '发现新版本';
    case 'up-to-date':
      return '已是最新版本';
    case 'downloading':
      return '正在下载安装包…';
    case 'verifying':
      return '正在校验安装包…';
    case 'ready':
      return '安装包已下载并通过校验';
    case 'error':
      return '更新失败';
    default:
      return '';
  }
}

function renderUpdatePanel(): void {
  if (!state) return;
  const host = document.getElementById('update-panel');
  if (!host) return;
  const update = state.update;

  const blocks: string[] = [
    `<div class="update-line"><span>当前版本</span><strong>v${esc(update.currentVersion)}</strong></div>`,
    `<div class="update-line"><span class="update-phase" data-phase="${update.phase}">${updatePhaseLabel(
      update,
    )}</span>${update.availableVersion ? `<strong>v${esc(update.availableVersion)}</strong>` : ''}</div>`,
  ];

  if (update.phase === 'downloading' || update.phase === 'verifying') {
    const percent = Math.min(100, Math.max(0, update.progress));
    blocks.push(`
      <div class="progress"><span style="width: ${percent}%"></span></div>
      <div class="update-line">
        <span class="muted">${formatBytes(update.receivedBytes)} / ${formatBytes(update.totalBytes)}</span>
        <span class="muted">${update.bytesPerSecond > 0 ? `${formatBytes(update.bytesPerSecond)}/s` : ''}</span>
      </div>
    `);
  }

  if (
    update.releaseNotes &&
    ['available', 'ready', 'up-to-date'].includes(update.phase)
  ) {
    blocks.push(`<pre class="update-notes">${esc(update.releaseNotes)}</pre>`);
  }
  if (update.error) {
    blocks.push(`<div class="update-error">${esc(update.error)}</div>`);
  }

  const actions: string[] = [];
  if (update.phase === 'downloading') {
    actions.push('<button class="small-button" type="button" data-action="update-cancel">取消下载</button>');
  } else if (update.phase === 'ready') {
    actions.push('<button class="primary-button" type="button" data-action="update-install">打开安装包</button>');
    actions.push('<button class="small-button" type="button" data-action="update-check">重新检查</button>');
  } else {
    actions.push(
      `<button class="small-button" type="button" data-action="update-check" ${
        update.phase === 'checking' || update.phase === 'verifying' ? 'disabled' : ''
      }>检查更新</button>`,
    );
    if (update.phase === 'available') {
      actions.push('<button class="primary-button" type="button" data-action="update-download">下载并校验</button>');
    }
  }
  if (update.phase === 'ready') {
    blocks.push('<div class="update-note">安装包已下载并通过校验。点击“打开安装包”后按安装器提示完成升级，然后退出并重新启动应用。旧版本不会被自动删除。</div>');
  }

  blocks.push(`<div class="update-actions">${actions.join('')}</div>`);
  host.innerHTML = `<div class="update-box">${blocks.join('')}</div>`;
}

async function handleAction(action: string): Promise<void> {
  switch (action) {
    case 'close-overlay':
      await window.ballApi.setOverlay('none');
      break;
    case 'open-settings':
      await window.ballApi.setOverlay('settings');
      break;
    case 'open-monitor':
      await window.ballApi.setOverlay('monitor');
      break;
    case 'clear-logs': {
      if (!window.confirm('确定清空本机保存的所有 WebSocket 监控日志？此操作不可撤销。')) return;
      await window.ballApi.monitorClear();
      monitorEvents = [];
      selectedEventId = null;
      if (renderedOverlay === 'monitor') {
        renderEventList();
        renderEventDetail();
      }
      toast('监控日志已清空');
      break;
    }
    case 'update-check':
      await window.ballApi.updateCheck();
      break;
    case 'update-download':
      await window.ballApi.updateDownload();
      break;
    case 'update-cancel':
      await window.ballApi.updateCancel();
      break;
    case 'update-install':
      await window.ballApi.updateInstall();
      toast('已打开安装包，请完成安装后重启应用');
      break;
    case 'quit':
      await window.ballApi.quit();
      break;
    default:
      break;
  }
}

overlay.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');
  const action = target?.dataset.action;
  if (action) void handleAction(action);
});

overlay.addEventListener('submit', (event) => {
  const form = event.target as HTMLFormElement;
  if (form.id === 'setup-form') {
    event.preventDefault();
    void submitSetup(form);
  } else if (form.id === 'settings-form') {
    event.preventDefault();
    void submitSettings(form);
  }
});

async function submitSetup(form: HTMLFormElement): Promise<void> {
  const input = form.elements.namedItem('targetUrl') as HTMLInputElement;
  const errorElement = document.getElementById('setup-error');
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (errorElement) errorElement.textContent = '';
  if (submit) submit.disabled = true;
  try {
    const result = await window.ballApi.saveConfig({ targetUrl: input.value.trim() });
    if (!result.ok) {
      if (errorElement) errorElement.textContent = result.error ?? '保存失败';
      return;
    }
    await window.ballApi.setOverlay('none');
    toast('配置已保存，正在打开网页');
  } finally {
    if (submit) submit.disabled = false;
  }
}

function formString(form: HTMLFormElement, name: string): string {
  const element = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
  return element?.value?.trim() ?? '';
}

function formNumber(form: HTMLFormElement, name: string, fallback: number): number {
  const value = Number(formString(form, name));
  return Number.isFinite(value) ? value : fallback;
}

function formBool(form: HTMLFormElement, name: string): boolean {
  const element = form.elements.namedItem(name) as HTMLInputElement | null;
  return Boolean(element?.checked);
}

async function submitSettings(form: HTMLFormElement): Promise<void> {
  const errorElement = document.getElementById('form-error');
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (errorElement) errorElement.textContent = '';
  if (submit) submit.disabled = true;

  const patch = {
    targetUrl: formString(form, 'targetUrl'),
    window: {
      ballSize: formNumber(form, 'ballSize', 56),
      panelWidth: formNumber(form, 'panelWidth', 900),
      panelHeight: formNumber(form, 'panelHeight', 650),
      alwaysOnTop: formBool(form, 'alwaysOnTop'),
      opacity: formNumber(form, 'opacity', 1),
    },
    behavior: {
      launchAtLogin: formBool(form, 'launchAtLogin'),
      startMinimized: formBool(form, 'startMinimized'),
      restorePageSession: formBool(form, 'restorePageSession'),
      openExternalLinksInBrowser: formBool(form, 'openExternalLinksInBrowser'),
    },
    monitoring: {
      enabled: formBool(form, 'monitoringEnabled'),
      capturePayload: formBool(form, 'capturePayload'),
      maxPayloadBytes: formNumber(form, 'maxPayloadBytes', 4096),
      maxLogSizeMb: formNumber(form, 'maxLogSizeMb', 50),
      retentionDays: formNumber(form, 'retentionDays', 7),
      redactSensitiveFields: formBool(form, 'redactSensitiveFields'),
    },
    updates: {
      channel: formString(form, 'channel') === 'beta' ? 'beta' : 'stable',
      autoCheck: formBool(form, 'autoCheck'),
      manifestUrl: formString(form, 'manifestUrl'),
    },
    security: {
      allowInsecureLocalhost: formBool(form, 'allowInsecureLocalhost'),
    },
  };

  try {
    const result = await window.ballApi.saveConfig(patch);
    if (!result.ok) {
      if (errorElement) errorElement.textContent = result.error ?? '保存失败';
      return;
    }
    toast('设置已保存');
  } finally {
    if (submit) submit.disabled = false;
  }
}

addressForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = addressInput.value.trim();
  if (!value) return;
  const result = await window.ballApi.webNavigate(value);
  if (!result.ok) {
    toast(result.error ?? '无法打开网址', 'error');
    return;
  }
  addressInput.blur();
  await window.ballApi.setOverlay('none');
});

backButton.addEventListener('click', () => void window.ballApi.webBack());
forwardButton.addEventListener('click', () => void window.ballApi.webForward());
reloadButton.addEventListener('click', () => void window.ballApi.webReload());
collapseButton.addEventListener('click', () => void window.ballApi.togglePanel());

monitorButton.addEventListener('click', () => {
  const next = state?.overlay === 'monitor' ? 'none' : 'monitor';
  void window.ballApi.setOverlay(next);
});
settingsButton.addEventListener('click', () => {
  const next = state?.overlay === 'settings' ? 'none' : 'settings';
  void window.ballApi.setOverlay(next);
});
wsPill.addEventListener('click', () => void window.ballApi.setOverlay('monitor'));

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state?.overlay !== 'none') {
    void window.ballApi.setOverlay('none');
  }
});

window.ballApi.onState(applyState);
window.ballApi.onMonitorEvent((event) => {
  if (renderedOverlay !== 'monitor') return;
  if (!matchesFilter(event)) return;
  monitorEvents.push(event);
  if (monitorEvents.length > 500) monitorEvents.shift();
  scheduleMonitorRender();
});
window.ballApi.onNotice((message) => toast(message, 'error'));

window.ballApi
  .getState()
  .then(applyState)
  .catch((error: Error) => toast(`无法读取应用状态：${error.message}`, 'error'));
