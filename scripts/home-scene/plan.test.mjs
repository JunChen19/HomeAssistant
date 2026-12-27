import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPlan, demoPlan } from './plan.mjs';
import '../../public/home-plan.js';
import '../../public/vendor/home-scene.js';

// This file runs with the regular Node suite and the HAOS image smoke tests.
// The checked-in bundle is self-contained, so no npm install is required.
test('packaged example is fresh JSON and each device fits its own slot', () => {
  const plan = demoPlan();
  assert.deepEqual(NestScene.demoPlan(), plan);
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan);
  assert.doesNotThrow(() => checkPlan(plan));
  const rows = Object.keys(plan.slots).map((kind, i) => ({ kind, id: 'd' + i, device: i + 1 }));
  const positions = NestPlan.presets(plan, rows);
  for (const { kind, id } of rows) {
    const [x, z, y, yaw] = plan.slots[kind];
    assert.deepEqual(positions[id], { x, z, y, yaw }, kind);
    assert.ok(NestPlan.region(plan, x, z) > 0, kind);
  }
  const changed = NestScene.demoPlan();
  changed.commands.pop();
  changed.slots.generic[0] += 2;
  assert.deepEqual(NestScene.demoPlan(), plan);
});

test('malformed scene data is rejected before creating a graphics context', () => {
  const base = demoPlan();
  for (const invalid of [
    { commands: [['constructor', 1, 1]] },
    { commands: [['__proto__', 1, 1]] },
    { commands: [['plant', '10', 1]] },
    { commands: [['bed', 1, 1, 1, 1]] },
    { commands: [['books', 1, 1, 1, 9999999]] },
    { commands: [['rug', 1, 1, 1, 1e9]] },
    { commands: [['art', 0, 1, 1, 0, 1, 1, 0xffffff]] },
    {
      outline: [
        [0, 0],
        [1, 1],
        [1, NaN],
      ],
    },
    {
      outline: [
        [0, 0],
        [1, 1],
        [2, 2],
      ],
    },
    { zones: [['example', 10, 11, 0, 0]] },
    { lights: Array(20).fill([0, 2, 0, 0]) },
  ]) {
    assert.throws(() => NestScene.makeScene(null, null, { ...base, ...invalid }, []), /户型参数无效/);
  }
});
