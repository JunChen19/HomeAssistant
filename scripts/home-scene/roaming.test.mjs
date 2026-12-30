import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoPlan } from './plan.mjs';
import { makeRoaming } from './roaming.mjs';
import '../../public/home-plan.js';

function random(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}

function example() {
  const plan = demoPlan();
  const devices = Object.entries(plan.slots).map(([kind, [x, z, y, yaw]]) => ({ kind, x, y, z, yaw }));
  return { plan, devices };
}

function split() {
  return {
    outline: [
      [0, 0],
      [8, 0],
      [8, 5],
      [0, 5],
    ],
    zones: [
      ['all', 0, 0, 8, 5],
      ['left', 0, 0, 4, 5],
      ['right', 4, 0, 8, 5],
    ],
    commands: [
      ['wall', 4, 0, 4, 2, 1.1],
      ['wall', 4, 3, 4, 5, 1.1],
    ],
  };
}

test('two independent cats can reach every demo area with the original appliance positions', () => {
  const { plan, devices } = example();
  const copy = JSON.stringify({ plan, devices }),
    scene = makeRoaming(plan, devices, random(42));
  const seen = [new Set(), new Set()];
  let staggered = false;
  for (let i = 0; i < 6000; i++) {
    const prev = scene.poses.map((p) => ({ ...p }));
    scene.tick(0.05, 0);
    const [a, b] = scene.poses;
    if (a.speed > 0.1 && b.distance === 0) staggered = true;
    assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 0.76);
    scene.poses.forEach((p, k) => {
      const last = prev[k];
      const moved = Math.hypot(last.x - p.x, last.z - p.z);
      assert.ok(NestPlan.inside(plan, p.x, p.z));
      assert.ok(moved <= p.distance - last.distance + 1e-8);
      assert.ok(p.distance - last.distance < (p.jump || last.jump ? 0.16 : 0.1));
      assert.ok(Math.abs(p.yaw - last.yaw) <= 0.201);
      assert.ok(p.rest >= 0 && p.rest <= 1 && Math.abs(p.bend) <= 1 && p.twist >= 0 && p.twist <= 3);
      assert.ok(Math.hypot(p.x - 4.42, p.z - 2.6) > 0.31);
      assert.ok(Math.hypot(p.x - 6.26, p.z - 3.47) > 0.225);
      if (Math.abs(p.x - 5.9) < 0.09) assert.ok(p.z > 3.05);
      if (Math.abs(p.x - 3.1) < 0.09) assert.ok(p.z < 3.96 || p.z > 5.65);
      if (Math.abs(p.x - 6.5) < 0.09 && p.z >= 4) assert.ok(p.z > 5.74 && p.z < 6.65);
      seen[k].add(NestPlan.region(plan, p.x, p.z));
    });
  }
  assert.ok(staggered);
  for (const rooms of seen) assert.deepEqual([...rooms].sort(), [1, 2, 3, 4, 5]);
  assert.equal(JSON.stringify({ plan, devices }), copy);
});

test('a rotated bed supports an unobstructed jump, a nap and a return to the same floor point', () => {
  const plan = split();
  plan.commands = [
    ['bed', 2.2, 2.4, Math.PI / 2],
    ['wall', 0, 1.3, 4, 1.3, 1.5],
    ['wall', 0, 3.5, 4, 3.5, 1.5],
  ];
  const scene = makeRoaming(plan, [], random(33));
  const starts = [null, null];
  let slept = false,
    returned = false;
  for (let i = 0; i < 5000 && !returned; i++) {
    scene.tick(0.04, 0);
    assert.ok(scene.poses.filter((p) => p.lift > 0).length <= 1);
    scene.poses.forEach((p, k) => {
      assert.ok(p.jump >= 0 && p.jump <= 1 && p.lift >= 0 && p.lift < 1.05);
      if (p.lift > 0) {
        starts[k] ??= { x: p.x, z: p.z };
        assert.ok(Math.abs(p.z - 2.4) < 0.03);
        if (p.rest === 1) {
          assert.equal(p.lift, 0.715);
          assert.equal(p.jump, 0);
          assert.ok(Math.abs(p.x - 2.47) < 0.01);
          slept = true;
        }
      } else if (starts[k]) {
        assert.ok(Math.hypot(p.x - starts[k].x, p.z - starts[k].z) < 0.01);
        returned = true;
      }
    });
  }
  assert.ok(slept && returned);

  // An appliance on the covers obstructs the jump even though it doesn't
  // obstruct the walking map. Relocating it must invalidate the old path.
  scene.relocate([{ kind: 'washer', x: 2.5, z: 2.4, y: 0.715, yaw: 0 }]);
  for (let i = 0; i < 2500; i++) {
    scene.tick(0.1, 0);
    assert.ok(scene.poses.every((p) => p.lift === 0 && p.jump === 0));
  }
});

test('paths stay inside a concave floor and pass through the opening around rotated furniture and blocked cells', () => {
  const plan = split();
  plan.outline.splice(2, 1, [8, 3.8], [6, 3.8], [6, 5]);
  plan.blocked = [[0.1, 0.1, 1.75, 2.1]];
  plan.commands.push(['cabinet', 2.4, 2.6, 2, 0.8, 0.44, Math.PI / 2], ['box', 6, 0.35, 1.5, 1.2, 0.7, 0.7, 0]);
  const scene = makeRoaming(plan, [], random(7));
  let crossings = 0;
  for (let i = 0; i < 2500; i++) {
    const from = scene.poses.map((p) => p.x);
    scene.tick(0.05, 0);
    for (const [k, p] of scene.poses.entries()) {
      assert.ok(NestPlan.inside(plan, p.x, p.z));
      assert.ok(Math.abs(p.x - 2.4) > 0.3 || Math.abs(p.z - 2.6) > 1.08);
      assert.ok(Math.abs(p.x - 6) > 0.68 || Math.abs(p.z - 1.5) > 0.43);
      if (from[k] < 4 !== p.x < 4) {
        assert.ok(p.z > 2.08 && p.z < 2.92);
        crossings++;
      }
    }
  }
  assert.ok(crossings > 2);
});

test('relocating a floor appliance closes a passage, raising it makes the route available again', () => {
  const plan = split();
  const scene = makeRoaming(plan, [], random(18));
  const device = { kind: 'heater3', x: 4, z: 2.5, yaw: Math.PI / 2, y: 0 };
  scene.relocate([device]);
  const sides = scene.poses.map((p) => p.x < 4);
  for (let i = 0; i < 800; i++) {
    scene.tick(0.1, 0);
    assert.deepEqual(
      scene.poses.map((p) => p.x < 4),
      sides
    );
  }
  scene.relocate([{ ...device, y: 1.5 }]);
  let crossed = false;
  for (let i = 0; i < 800; i++) {
    scene.tick(0.1, 0);
    if (scene.poses.some((p, k) => p.x < 4 !== sides[k])) crossed = true;
  }
  assert.ok(crossed);
});

test('no valid floor hides cats and a tiny isolated floor cannot create a path', () => {
  const plan = split();
  plan.blocked = [[0, 0, 8, 5]];
  const empty = makeRoaming(plan);
  empty.tick(20, 1);
  assert.deepEqual(empty.poses, [null, null]);
  const tiny = makeRoaming(
    {
      outline: [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
      zones: [['all', 0, 0, 1, 1]],
      commands: [],
    },
    [],
    random(11)
  );
  for (let i = 0; i < 100; i++) tiny.tick(0.1, 1);
  assert.equal(tiny.poses[0].distance, 0);
  assert.equal(tiny.poses[1], null);
});

test('different random seeds vary the route and the night schedule allows longer naps', () => {
  function run(seed, night) {
    const { plan, devices } = example();
    const scene = makeRoaming(plan, devices, random(seed));
    let naps = 0;
    for (let i = 0; i < 3000; i++) {
      scene.tick(0.1, night);
      for (const p of scene.poses)
        if (p.rest > 0.5) {
          assert.equal(p.speed, 0);
          naps++;
        }
    }
    return { naps, travel: scene.poses.map((p) => p.distance) };
  }
  const day = run(4, 0),
    night = run(4, 1);
  assert.notDeepEqual(day.travel, run(3, 0).travel);
  assert.ok(night.naps > day.naps);
});
