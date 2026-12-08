import type { PositionConfig } from '../../shared/types.ts';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayInfo {
  id: string;
  workArea: Rect;
}

export interface BallPosition {
  x: number;
  y: number;
  displayId: string;
}

function distanceSquaredToRect(x: number, y: number, rect: Rect): number {
  const clampedX = Math.min(Math.max(x, rect.x), rect.x + rect.width);
  const clampedY = Math.min(Math.max(y, rect.y), rect.y + rect.height);
  const dx = x - clampedX;
  const dy = y - clampedY;
  return dx * dx + dy * dy;
}

/**
 * 把悬浮球位置约束到可见工作区。
 * - 优先使用保存的显示器
 * - 找不到时选择距离最近的显示器
 * - 越界自动夹紧，保证可找回
 */
export function clampBallPosition(
  position: Pick<PositionConfig, 'x' | 'y' | 'displayId'>,
  ballSize: number,
  displays: DisplayInfo[],
): BallPosition {
  if (displays.length === 0) {
    const x = Number.isFinite(position.x) ? position.x : 0;
    const y = Number.isFinite(position.y) ? position.y : 0;
    return { x, y, displayId: position.displayId ?? '' };
  }

  let target =
    displays.find((display) => display.id === position.displayId) ?? displays[0]!;

  if (!displays.some((display) => display.id === position.displayId)) {
    let best = distanceSquaredToRect(position.x, position.y, displays[0]!.workArea);
    target = displays[0]!;
    for (const display of displays.slice(1)) {
      const distance = distanceSquaredToRect(position.x, position.y, display.workArea);
      if (distance < best) {
        best = distance;
        target = display;
      }
    }
  }

  const area = target.workArea;
  const maxX = area.x + Math.max(0, area.width - ballSize);
  const maxY = area.y + Math.max(0, area.height - ballSize);
  const x = Math.min(Math.max(position.x, area.x), maxX);
  const y = Math.min(Math.max(position.y, area.y), maxY);
  return { x, y, displayId: target.id };
}

/** 首次启动或位置无效时，放到主屏右上角的安全位置。 */
export function defaultBallPosition(display: DisplayInfo, ballSize: number, margin = 24): BallPosition {
  const x = display.workArea.x + display.workArea.width - ballSize - margin;
  const y = display.workArea.y + margin;
  return clampBallPosition({ x, y, displayId: display.id }, ballSize, [display]);
}

/** 面板围绕悬浮球展开时的落点，并保证完整可见。 */
export function placePanelNearBall(
  ball: { x: number; y: number; size: number },
  panel: { width: number; height: number },
  area: Rect,
  gap = 12,
): { x: number; y: number } {
  let x = ball.x - panel.width - gap;
  if (x < area.x) x = ball.x + ball.size + gap;
  if (x + panel.width > area.x + area.width) x = area.x + area.width - panel.width;
  x = Math.max(area.x, x);

  let y = ball.y + ball.size / 2 - panel.height / 2;
  const maxY = area.y + area.height - panel.height;
  y = Math.min(Math.max(y, area.y), Math.max(area.y, maxY));

  return { x: Math.round(x), y: Math.round(y) };
}
