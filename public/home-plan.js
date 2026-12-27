'use strict';

// Shared by the server's placement checks and the browser's floor picking.
// Model coordinates use [x,z] on the floor, y for height and radians for yaw.
globalThis.NestPlan = (() => {
  const between = (v, a, b) => v >= a && v <= b;
  const rect = (x, z, [x1, z1, x2, z2]) => between(x, x1, x2) && between(z, z1, z2);
  function inside(plan, x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    if (!plan) return between(x, 0, 10) && between(z, 0, 7);
    const { outline, blocked = [] } = plan;
    let ok = false;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
      const [a, b] = outline[i],
        [c, d] = outline[j];
      if (b > z !== d > z && x < ((c - a) * (z - b)) / (d - b) + a) ok = !ok;
    }
    return ok && !blocked.some((box) => rect(x, z, box));
  }
  function region(plan, x, z) {
    for (let i = plan.zones.length - 1; i > 0; i--) if (rect(x, z, plan.zones[i].slice(1))) return i;
    return 0;
  }
  function position(plan, p) {
    return (
      !!p &&
      inside(plan, p.x, p.z) &&
      Number.isFinite(p.y) &&
      between(p.y, 0, 3) &&
      Number.isFinite(p.yaw) &&
      Math.abs(p.yaw) <= Math.PI * 2 + 0.00001
    );
  }
  function presets(plan, rows) {
    const placed = {},
      used = [],
      taken = new Set();
    // Prefer exact product slots. Renaming or a different API order must not
    // displace one of several devices of the same kind.
    const sorted = [...rows].sort((a, b) => a.device - b.device);
    for (const d of sorted) {
      const slot = plan.slots[d.kind];
      if (!slot || taken.has(d.kind)) continue;
      const [x, z, y, yaw] = slot;
      if (!position(plan, { x, z, y, yaw })) continue;
      placed[d.id] = { x, z, y, yaw };
      taken.add(d.kind);
      used.push({ x, z });
    }
    for (const d of sorted) {
      if (placed[d.id]) continue;
      const slot = plan.slots[d.kind];
      const zone =
        plan.zones.find(([name]) => d.area === name) ||
        (slot && plan.zones[region(plan, slot[0], slot[1])]) ||
        plan.zones[0];
      let found;
      for (const [, a, b, c, e] of [zone, plan.zones[0]]) {
        for (let z = b + 0.35; z < e && !found; z += 0.52) {
          for (let x = a + 0.35; x < c; x += 0.52) {
            if (inside(plan, x, z) && used.every((p) => Math.hypot(p.x - x, p.z - z) > 0.46)) {
              found = { x, z, y: 0, yaw: 0 };
              break;
            }
          }
        }
        if (found) break;
      }
      const spot = found || used[0] || { x: 1, z: 1 };
      placed[d.id] = { x: spot.x, z: spot.z, y: 0, yaw: 0 };
      used.push(spot);
    }
    return placed;
  }
  return { inside, region, position, presets };
})();
