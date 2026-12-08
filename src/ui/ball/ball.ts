import type { AppState } from '../../shared/types.ts';

const ball = document.getElementById('ball') as HTMLButtonElement;
const badge = document.getElementById('badge') as HTMLSpanElement;

let state: AppState | null = null;
let dragging = false;

function applyState(next: AppState): void {
  state = next;
  const connections = next.monitor.connections;
  const openCount = connections.filter((item) => item.state === 'open').length;
  const hasError = connections.some((item) => item.state === 'error');
  const lastActivity = connections.reduce(
    (latest, item) => Math.max(latest, item.lastEventAt),
    0,
  );
  const active = lastActivity > 0 && Date.now() - lastActivity < 3000;

  ball.classList.toggle('state-unconfigured', !next.config.targetUrl);
  ball.classList.toggle('state-connected', openCount > 0 && !hasError);
  ball.classList.toggle('state-error', hasError);
  ball.classList.toggle('state-active', active && !hasError);

  const updateReady = next.update.phase === 'available' || next.update.phase === 'ready';
  badge.classList.toggle('hidden', !updateReady);

  const parts = [
    next.config.targetUrl ? `目标：${next.config.targetUrl}` : '未配置目标网址，点击悬浮球开始配置',
    `WebSocket：${openCount} 个连接`,
  ];
  if (next.monitor.reason) parts.push(next.monitor.reason);
  if (next.update.availableVersion) parts.push(`可更新至 ${next.update.availableVersion}`);
  ball.title = parts.join('\n');
}

document.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  if (dragging) return;
  dragging = true;
  try {
    document.documentElement.setPointerCapture(event.pointerId);
  } catch {
    // 某些平台不支持指针捕获
  }
  void window.ballApi.dragStart(event.screenX, event.screenY);
});

function finishDrag(): void {
  if (!dragging) return;
  dragging = false;
  void window.ballApi.dragEnd();
}

document.addEventListener('pointerup', (event) => {
  if (event.button !== 0) return;
  finishDrag();
});
document.addEventListener('pointercancel', finishDrag);

document.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  void window.ballApi.contextMenu();
});

window.ballApi.getState().then(applyState);
window.ballApi.onState(applyState);

// 让活跃指示随时间自然消退
setInterval(() => {
  if (state) applyState(state);
}, 1500);
