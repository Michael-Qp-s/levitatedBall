import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampBallPosition,
  defaultBallPosition,
  placePanelNearBall,
  type DisplayInfo,
} from '../src/main/window/position.ts';

const displays: DisplayInfo[] = [
  { id: '1', workArea: { x: 0, y: 0, width: 1920, height: 1080 } },
  { id: '2', workArea: { x: 1920, y: 0, width: 1280, height: 720 } },
];

test('越界坐标被夹紧到最近的可见工作区', () => {
  const result = clampBallPosition({ x: -500, y: -500, displayId: '' }, 56, displays);
  assert.deepEqual(result, { x: 0, y: 0, displayId: '1' });
});

test('右侧第二块屏幕的越界坐标被夹紧', () => {
  const result = clampBallPosition({ x: 9000, y: 5000, displayId: '' }, 56, displays);
  assert.equal(result.displayId, '2');
  assert.equal(result.x, 1920 + 1280 - 56);
  assert.equal(result.y, 720 - 56);
});

test('保存的显示器仍存在时优先使用它', () => {
  const result = clampBallPosition({ x: 10, y: 10, displayId: '2' }, 56, displays);
  assert.equal(result.displayId, '2');
  assert.equal(result.x, 1920);
  assert.equal(result.y, 10);
});

test('保存的显示器被移除后回退到最近屏幕', () => {
  const result = clampBallPosition({ x: 2000, y: 100, displayId: 'ghost' }, 56, displays);
  assert.equal(result.displayId, '2');
});

test('首次启动位置在主屏右上角', () => {
  const result = defaultBallPosition(displays[0]!, 56, 24);
  assert.equal(result.x, 1920 - 56 - 24);
  assert.equal(result.y, 24);
  assert.equal(result.displayId, '1');
});

test('面板优先放在悬浮球左侧，空间不足时放到右侧', () => {
  const area = displays[0]!.workArea;
  const left = placePanelNearBall({ x: 1200, y: 100, size: 56 }, { width: 600, height: 500 }, area);
  assert.equal(left.x, 1200 - 600 - 12);

  const right = placePanelNearBall({ x: 100, y: 100, size: 56 }, { width: 600, height: 500 }, area);
  assert.equal(right.x, 168);
});

test('面板位置始终完整限制在工作区内', () => {
  const area = displays[0]!.workArea;
  const result = placePanelNearBall({ x: 5, y: 1000, size: 56 }, { width: 1800, height: 900 }, area);
  assert.ok(result.x >= area.x);
  assert.ok(result.y >= area.y);
  assert.ok(result.x + 1800 <= area.x + area.width);
  assert.ok(result.y + 900 <= area.y + area.height);
});
