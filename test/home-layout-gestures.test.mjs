import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { demoPlan } from '../scripts/home-scene/plan.mjs';
import '../public/home-plan.js';

const source = readFileSync(new URL('../public/home-layout.js', import.meta.url), 'utf8');

// Drive the handlers installed by mount without requiring a browser or GPU in CI.
function overview() {
  const nodes = new Map();
  function node(selector) {
    if (selector === '.zones button.active') return null;
    if (!nodes.has(selector)) nodes.set(selector, {
      listeners: {},
      addEventListener(type, fn) { this.listeners[type] = fn; },
      classList: { toggle() {} },
      querySelector: node, querySelectorAll: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100 }),
      setPointerCapture() {}, showModal() { this.open = true; }, close() { this.open = false; },
      clientWidth: 400,
    });
    return nodes.get(selector);
  }
  const goal = { yaw: 0, dx: 0, dy: 0, zoom: 1 };
  const scene = {
    goal, p: { ...goal }, redraw() {}, pick() {},
    // The renderer refits the room on an orientation change.
    focus() { Object.assign(goal, { zoom: 2, dx: Math.sin(goal.yaw), dy: Math.cos(goal.yaw) }); },
    setMode({ yaw }) {
      if (yaw === undefined) return;
      goal.yaw = yaw;
      this.focus();
    },
    zoom(scale) { goal.zoom *= scale; },
    pan(dx, dy) { goal.dx += dx; goal.dy += dy; },
  };
  const context = {
    NestScene: { makeScene: () => scene, demoPlan, restYaw: 0 },
    NestPlan, NestTheme: { subscribe() {}, get: () => 'day' }, homeIcons: { Box: [] },
    esc: String, performance, homeStatus: () => ({ placeable: true, kind: 'fan' }),
    deviceSummary: () => ({}), deviceThumbnail: () => 'demo.svg',
  };
  runInNewContext(source, context);
  const host = node('host');
  host.attachShadow = () => node('shadow');
  context.NestHome.mount(host, {
    devices: [{ id: 1, name: '风扇' }], rules: [], events: [], layout: { positions: [] },
  }, false, {});
  function pointer(type, pointerId, clientX, clientY, extra = {}) {
    node('#canvas').listeners[type]({
      type, pointerId, clientX, clientY, pointerType: 'touch', button: 0,
      target: { closest: () => null }, ...extra,
    });
  }
  return { goal, node, pointer };
}

test('one finger rotates the house, two fingers zoom and pan, surviving finger resumes from its own location', () => {
  const { pointer, goal, node } = overview();
  assert.doesNotMatch(node('.toolbar').innerHTML, /data-fn="(left|right)"/);
  pointer('pointerdown', 1, 50, 50);
  pointer('pointermove', 1, 52, 50);
  assert.equal(goal.yaw, 0);
  pointer('pointermove', 1, 150, 70);
  assert.deepEqual(goal, { yaw: -Math.PI / 4, dx: 0, dy: 0, zoom: 1 });
  pointer('pointerdown', 2, 200, 70);
  pointer('pointermove', 2, 250, 70);
  pointer('pointermove', 1, 150, 145);
  pointer('pointermove', 2, 250, 145);
  assert.deepEqual(goal, { yaw: -Math.PI / 4, dx: 25, dy: 75, zoom: 2 });
  pointer('pointerup', 1);
  pointer('lostpointercapture', 1);
  pointer('pointermove', 2, 150, 145);
  assert.deepEqual(goal, { yaw: 0, dx: 25, dy: 75, zoom: 2 });
  pointer('pointercancel', 2);
  pointer('pointermove', 2, 250, 90);
  assert.equal(goal.yaw, 0);
});

test('turning a focused room follows its projected centre and preserves the manual zoom and offset', () => {
  const { node, pointer, goal } = overview();
  node('shadow').listeners.click({ target: { closest: () => ({ dataset: { fn: 'zone:1' } }) } });
  Object.assign(goal, { zoom: 3, dx: 0.1, dy: 1.7 });
  pointer('pointerdown', 1, 250, 50);
  pointer('pointermove', 1, 50, 50);
  pointer('pointerup', 1);
  assert.equal(goal.zoom, 3);
  assert.equal(goal.yaw, Math.PI / 2);
  assert.ok(Math.abs(goal.dx - 1.6) < 1e-8);
  assert.ok(Math.abs(goal.dy - 0.2) < 1e-8);
});

test('dragging a marker rotates without opening it, a tap opens it and ignores the trailing touch click', () => {
  const { node, pointer, goal } = overview();
  const pin = { target: { closest: () => ({ dataset: { id: 'd1' } }) } };
  const dialog = node('dialog');
  pointer('pointerdown', 1, 180, 90, pin);
  pointer('pointermove', 1, 90, 90);
  pointer('pointerup', 1);
  assert.ok(goal.yaw > 0);
  assert.ok(!dialog.open);
  pointer('pointerdown', 2, 180, 90, pin);
  pointer('pointerup', 2);
  assert.equal(dialog.open, true);
  const backdropClick = { detail: 1, target: dialog, clientX: 180, clientY: 90, stopPropagation() {} };
  dialog.listeners.click(backdropClick);
  assert.equal(dialog.open, true);
  dialog.listeners.pointerdown();
  dialog.listeners.click(backdropClick);
  assert.equal(dialog.open, false);
});

test('a mouse retains access to pan with Shift and the keyboard can still turn the model', () => {
  const { node, pointer, goal } = overview();
  const mouse = { pointerType: 'mouse', shiftKey: true };
  pointer('pointerdown', 1, 50, 50, mouse);
  pointer('pointermove', 1, 70, 90, mouse);
  pointer('pointerup', 1);
  assert.deepEqual(goal, { yaw: 0, dx: 20, dy: 40, zoom: 1 });
  node('shadow').listeners.keydown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(goal.yaw, Math.PI / 4);
});
