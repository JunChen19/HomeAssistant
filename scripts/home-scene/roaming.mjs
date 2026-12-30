// Floor coordinates and dimensions in metres, as in house.mjs and devices.mjs.
// Rugs and mats are walkable. Raised decorations do not block the floor.
const furniture = {
  sofa: [2.26, 0.94],
  coffee: [1.14, 0.74],
  armchair: [0.73, 0.56],
  ottoman: [0.96, 0.49],
  deskChair: [0.64, 0.75],
  shelves: [1.86, 0.34],
  tree: [0.78, 0.76],
  sideTable: [0.52, 0.52],
};
const appliances = {
  washer: [0.65, 0.66],
  vacuum: [0.41, 0.41],
  dock: [0.5, 0.49],
  camera: [0.17, 0.17],
  dryer: [0.32, 0.26],
  heater1: [0.72, 0.25],
  heater2: [0.52, 0.26],
  heater3: [0.87, 0.21],
  fan: [0.3, 0.3],
  plug: [0.08, 0.06],
  speaker: [0.19, 0.19],
  tv: [0.98, 0.22],
  doorbell: [0.09, 0.05],
  litter: [0.61, 0.54],
  fountain: [0.28, 0.25],
  feeder: [0.37, 0.36],
  ac: [0.9, 0.3],
};
// This radius represents the paws/torso in narrow passages. Turning and
// lying down need a wider patch of floor than walking straight through.
const radius = 0.135,
  separation = 0.92;
const clamp = (n, l, h) => Math.max(l, Math.min(h, n));
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const angle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function floorMap({ outline, commands, blocked = [], zones }) {
  const xx = outline.map((p) => p[0]),
    zz = outline.map((p) => p[1]);
  const x0 = Math.min(...xx),
    z0 = Math.min(...zz),
    dx = Math.max(...xx) - x0,
    dz = Math.max(...zz) - z0;
  // Bound memory even for very large outlines. A blocked border lets the
  // flood fill use four neighbours without wrapping from one row to another.
  const unit = Math.max(0.05, dx / 360, dz / 360),
    w = Math.ceil(dx / unit) + 1,
    h = Math.ceil(dz / unit) + 1;
  const x = (i) => x0 + (i % w) * unit,
    z = (i) => z0 + Math.floor(i / w) * unit;
  const cell = (p) => Math.round((p.x - x0) / unit) + w * Math.round((p.z - z0) / unit);
  const point = (i) => ({ x: x(i), z: z(i) });
  const fixed = new Float32Array(w * h),
    clear = new Float32Array(w * h);
  const area = new Uint8Array(w * h);
  for (let row = 1; row < h - 1; row++) {
    const v = z0 + row * unit,
      cuts = [];
    for (let i = 0; i < outline.length; i++) {
      const [a, b] = outline[i],
        [c, d] = outline[(i + 1) % outline.length];
      if (b > v !== d > v) cuts.push(a + ((v - b) * (c - a)) / (d - b));
    }
    cuts.sort((a, b) => a - b);
    for (let j = 1; j < cuts.length; j += 2) {
      const start = Math.max(1, Math.ceil((cuts[j - 1] - x0) / unit));
      for (let k = start; k < w - 1 && x0 + k * unit < cuts[j]; k++) fixed[row * w + k] = 0.65;
    }
  }
  for (let i = 1; i < zones.length; i++) {
    const [, left, back, right, front] = zones[i];
    for (let j = 0; j < area.length; j++)
      if (fixed[j] && x(j) >= left && x(j) <= right && z(j) >= back && z(j) <= front) area[j] = i;
  }
  // Rasterise just the clearance band around each oriented footprint.
  function box(cx, cz, width, depth, yaw = 0, map = fixed, round = 0) {
    const c = Math.cos(yaw),
      s = Math.sin(yaw),
      a = width / 2,
      b = depth / 2;
    const rx = Math.abs(a * c) + Math.abs(b * s) + 0.65 + round,
      rz = Math.abs(a * s) + Math.abs(b * c) + 0.65 + round;
    const left = Math.max(0, Math.ceil((cx - x0 - rx) / unit)),
      right = Math.min(w - 1, Math.floor((cx - x0 + rx) / unit));
    for (let j = Math.max(0, Math.ceil((cz - z0 - rz) / unit)); j < h && j <= (cz - z0 + rz) / unit; j++) {
      const v = z0 + j * unit - cz;
      for (let k = left; k <= right; k++) {
        const i = j * w + k,
          u = x0 + k * unit - cx;
        if (!map[i]) continue;
        const l = Math.max(0, Math.abs(c * u - s * v) - a),
          m = Math.max(0, Math.abs(s * u + c * v) - b);
        map[i] = Math.min(map[i], Math.max(0, Math.sqrt(l * l + m * m) - round));
      }
    }
  }
  function edge(a, b, c, d, thickness) {
    box((a + c) / 2, (b + d) / 2, Math.hypot(c - a, d - b), thickness, -Math.atan2(d - b, c - a));
  }
  outline.forEach(([a, b], i) => edge(a, b, ...outline[(i + 1) % outline.length], 0));
  for (const [a, b, c, d] of blocked) box((a + c) / 2, (b + d) / 2, Math.abs(c - a), Math.abs(d - b));
  for (const [kind, u, v, a, b, c, d, e] of commands) {
    if (furniture[kind]) box(u, v, ...furniture[kind], a);
    else if (kind === 'wall') edge(u, v, a, b, e ?? 0.13);
    else if (kind === 'cabinet') box(u, v, a, c, d);
    else if (kind === 'box' && v - c / 2 < 0.5 && v + c / 2 > 0.075) box(u, a, b, d);
    else if (kind === 'plant' && (b ?? 0) < 0.42) box(u, v, 0, 0, 0, fixed, 0.23 * (a ?? 1));
    else if (kind === 'lamp' && a < 0.35) box(u, v, 0.32 * (b ?? 1), 0.32 * (b ?? 1));
    else if (kind === 'seat') box(u, v, 0.45 + (c ?? 0), 0.55, a);
    else if (kind === 'ball') box(u, v, 0, 0, 0, fixed, a);
    else if (kind === 'computer') box(u, v, a ? 2.3 : 1.71, 0.72, b);
    else if (kind === 'dining') {
      // The top clears both cats. Only the pedestal and chairs touch the floor.
      box(u, v, 0, 0, 0, fixed, 0.308);
      for (let i = 0; i < 4; i++) {
        const yaw = Math.PI * (0.5 * i + 0.04);
        box(u + 0.759 * Math.sin(yaw), v + 0.761 * Math.cos(yaw), 0.45, 0.54, yaw);
      }
    }
  }
  const beds = commands.filter(([kind]) => kind === 'bed'),
    landings = [];
  function place(devices) {
    clear.set(fixed);
    // Test the whole jump before adding the bed itself as a floor obstacle.
    // The local +Z edge is the foot of the bed. Never jump over the headboard.
    landings.length = 0;
    if (beds.length) {
      for (const d of devices)
        if ((d.y ?? 0) < 1.65) box(d.x, d.z, ...(appliances[d.kind] ?? [0.3, 0.3]), d.yaw, clear);
      for (const [kind, u, v, a, b, c, d] of commands) {
        if (kind === 'box' && v - c / 2 < 1.65 && v + c / 2 > 0.075) box(u, a, b, d, 0, clear);
        if (kind === 'lamp' && a < 1.65) box(u, v, 0.34, 0.34, 0, clear);
        if (kind === 'plant' && (b ?? 0) < 1.65) box(u, v, 0, 0, 0, clear, 0.26 * (a ?? 1));
      }
      for (const bed of beds) {
        const [, cx, cz, yaw = 0] = bed;
        const top = { x: cx + 0.27 * Math.sin(yaw), z: cz + 0.27 * Math.cos(yaw) };
        for (const offset of [0, Math.PI / 2, -Math.PI / 2]) {
          const dx = Math.sin(yaw + offset),
            dz = Math.cos(yaw + offset);
          const samples = Array.from({ length: 19 }, (_, j) => ({
            x: top.x + dx * j * 0.075,
            z: top.z + dz * j * 0.075,
          }));
          if (
            !samples.every(
              (p) =>
                clear[cell(p)] >= 0.42 &&
                dist(point(cell(p)), p) < unit &&
                beds.every((b) => b === bed || Math.hypot(p.x - b[1], p.z - b[2]) > 1.8)
            )
          )
            continue;
          const entry = cell(samples[18]);
          landings.push({ entry, from: point(entry), top, yaw: yaw + offset });
        }
      }
      clear.set(fixed);
      for (const [, u, v, a] of beds) box(u, v, 1.74, 2.18, a, clear);
    }
    for (const d of devices) if ((d.y ?? 0) <= 0.48) box(d.x, d.z, ...(appliances[d.kind] ?? [0.3, 0.3]), d.yaw, clear);
  }
  return { x, z, cell, point, unit, w, clear, area, place, landings };
}

export function makeRoaming(plan, devices = [], random = Math.random) {
  const { x, z, cell, point, unit, w, clear, area, place, landings } = floorMap(plan);
  const queue = new Int32Array(clear.length),
    steps = new Int32Array(clear.length);
  const dirs = [1, -1, w, -w],
    poses = [null, null],
    cats = [{}, {}];
  const choose = (list) => list[Math.floor(random() * list.length)];
  // The same search finds reachable destinations and supplies a distance
  // field to trace the path back. Never cut diagonally across blocked cells.
  function flood(start, other) {
    let n = 1;
    queue[0] = start;
    steps[start] = 1;
    for (let k = 0; k < n; k++) {
      const i = queue[k];
      for (const delta of dirs) {
        const j = i + delta;
        if (steps[j] || clear[j] < radius) continue;
        if (other && (x(j) - other.x) ** 2 + (z(j) - other.z) ** 2 < separation ** 2) continue;
        steps[j] = steps[i] + 1;
        queue[n++] = j;
      }
    }
    return n;
  }
  function relocate(rows) {
    place(rows);
    steps.fill(0);
    let island = [];
    for (let i = 0; i < clear.length; i++)
      if (clear[i] >= radius && !steps[i]) {
        const n = flood(i);
        if (n > island.length) island = queue.slice(0, n);
      }
    const mat = plan.commands.find(([kind]) => kind === 'petRug');
    const [, a, b, c, d] = plan.zones[0],
      middle = { x: (a + c) / 2, z: (b + d) / 2 };
    for (let k = 0; k < 2; k++) {
      const prev = poses[k],
        other = poses[1 - k];
      const anchor = prev ?? (!k && mat ? { x: mat[1] + 1, z: mat[2] + 0.3 } : middle);
      let best = -1,
        score = Infinity;
      if (prev && clear[cell(prev)] >= radius) best = cell(prev);
      else
        for (const i of island) {
          if (clear[i] < 0.36 || (other && dist(point(i), other) < 1)) continue;
          const cost = dist(point(i), anchor) - 0.5 * clear[i];
          if (cost < score) {
            best = i;
            score = cost;
          }
        }
      poses[k] =
        best < 0
          ? null
          : {
              ...point(best),
              yaw: prev?.yaw ?? (k ? -1.5 : 1.5),
              distance: prev?.distance ?? 0,
              speed: 0,
              turn: 0,
              bend: 0,
              twist: 0,
              rest: 0,
              lift: 0,
              jump: 0,
            };
      cats[k] = { wait: k ? 0.95 : 0.2, path: [] };
    }
  }
  relocate(devices);

  function route(p, other, k) {
    steps.fill(0);
    const start = cell(p),
      n = flood(start, other);
    // Pick a room first so a large lounge does not dominate smaller rooms.
    const goals = new Map();
    for (let j = 0; j < n; j++) {
      const i = queue[j];
      if (clear[i] < 0.405 || steps[i] * unit < 1.2) continue;
      if (!goals.has(area[i])) goals.set(area[i], []);
      goals.get(area[i]).push(i);
    }
    if (!goals.size) return [];
    if (goals.size > 1) goals.delete(area[start]);
    const leader = cats[1 - k].path,
      lead = leader[leader.length - 1];
    const room = lead && goals.has(area[cell(lead)]) && random() < 0.25 ? area[cell(lead)] : choose([...goals.keys()]);
    const spots = landings.filter((s) => steps[s.entry] > 1 && area[s.entry] === room);
    const bed = spots.length && !cats[1 - k].bed && random() < 0.58 ? choose(spots) : null;
    let i = bed?.entry ?? choose(goals.get(room));
    const path = [point(i)];
    while (i !== start) {
      let next = -1;
      for (const d of dirs) {
        const j = i + d;
        if (steps[j] === steps[i] - 1 && (next < 0 || clear[j] > clear[next])) next = j;
      }
      if (next < 0) return [];
      i = next;
      path.push(point(i));
    }
    path.reverse();
    // Round bends without crossing the inflated wall or device footprint.
    // Keep the samples dense so a curved shortcut cannot cross a thin wall.
    for (let pass = 0; pass < 14; pass++) {
      for (let j = 1; j < path.length - 1; j++) {
        const a = path[j - 1],
          b = path[j],
          c = path[j + 1];
        const q = { x: (a.x + 2 * b.x + c.x) / 4, z: (a.z + 2 * b.z + c.z) / 4 };
        // Bias the curve towards the middle of corridors, including where
        // there is room on only one side of a chair or a door jamb.
        const m = cell(q);
        if (clear[m] < 0.32) {
          q.x += (clear[m + 1] - clear[m - 1]) * 0.08;
          q.z += (clear[m + w] - clear[m - w]) * 0.08;
        }
        if (other && dist(q, other) < separation) continue;
        if (clear[cell(q)] >= Math.min(0.26, clear[cell(b)]) && dist(q, a) < unit * 1.35 && dist(q, c) < unit * 1.35)
          path[j] = q;
      }
    }
    cats[k].bed = bed;
    return path;
  }

  function pause(cat, night, sleep) {
    cat.sleep = sleep;
    cat.wait = sleep ? (3.2 + random() * 5) * (1 + night * 2) : 0.5 + random() * 1.8;
  }
  // Face the landing before pushing off. The return reverses the arc and
  // uses the same reserved spot on the floor, even if the other cat moves.
  function leap(cat, p, dt, night) {
    const { from, top, yaw } = cat.bed,
      down = cat.sleep;
    const turn = angle(yaw + (down ? 0 : Math.PI) - p.yaw);
    if (Math.abs(turn) > 0.01) {
      p.yaw += clamp(turn, -4 * dt, 4 * dt);
      p.twist = Math.min(3, Math.abs(turn) / dt);
      return;
    }
    const t = (cat.flight = clamp(cat.flight + (down ? -dt : dt) / 0.76, 0, 1));
    const u = clamp((t - 0.12) / 0.88, 0, 1),
      mix = u * u * (3 - 2 * u);
    const next = { x: from.x + (top.x - from.x) * mix, z: from.z + (top.z - from.z) * mix };
    p.distance += dist(p, next);
    Object.assign(p, next);
    p.jump = 4 * t * (1 - t);
    p.lift = 0.715 * t + 0.56 * p.jump;
    if (t === 1) pause(cat, night, true);
    if (t === 0) {
      cat.bed = null;
      pause(cat, night, false);
    }
  }

  function advance(k, dt, night) {
    const p = poses[k],
      neighbor = cats[1 - k],
      other = neighbor.bed && !neighbor.path.length ? neighbor.bed.from : poses[1 - k],
      cat = cats[k];
    if (!p) return;
    const { path } = cat;
    const resting = cat.sleep && cat.wait > 0.65;
    p.rest = clamp(p.rest + (resting ? dt : -dt) * 1.8, 0, 1);
    p.bend *= Math.exp(-dt * 5);
    p.turn = p.twist = 0;
    if (!path.length) {
      cat.wait -= dt;
      p.speed = 0;
      if (cat.wait > 0 || p.rest > 0) return;
      if (cat.bed) return leap(cat, p, dt, night);
      cat.path = route(p, other, k);
      cat.cursor = 1;
      cat.speed = (1.14 + random() * 0.72) * (1 - night * 0.27);
      cat.wait = 2;
      cat.sleep = !cat.path.length;
      return;
    }
    const j = cat.cursor,
      goal = path[path.length - 1];
    const ahead = path[Math.min(path.length - 1, j + Math.ceil(0.18 / unit))];
    const look = path[Math.min(path.length - 1, j + Math.ceil(0.45 / unit))];
    const delta = angle(Math.atan2(ahead.x - p.x, ahead.z - p.z) - p.yaw);
    const rotation = clamp(delta, -4 * dt, 4 * dt);
    p.yaw += rotation;
    p.bend = clamp(p.bend + rotation, -1, 1);
    p.turn = clamp(angle(Math.atan2(look.x - p.x, look.z - p.z) - p.yaw), -1, 1);
    p.twist = Math.min(3, Math.abs(rotation) / dt) * Math.max(0, 1 - p.speed * 2);
    const stop = dist(p, goal);
    const limit =
      Math.min(cat.speed, Math.sqrt(5 * stop), 0.62 + 2.2 * clear[cell(p)]) * clamp(1.2 - Math.abs(delta), 0, 1);
    p.speed += clamp(limit - p.speed, -5 * dt, 3.8 * dt);
    let remaining = p.speed * dt;
    while (remaining > 0 && cat.cursor < path.length) {
      const q = path[cat.cursor],
        len = dist(p, q),
        step = Math.min(remaining, len);
      if (other && dist(q, other) < separation && dist(q, other) < dist(p, other)) {
        // Yield and pick another reachable route around the other cat.
        cat.path = [];
        cat.bed = null;
        cat.wait = 0.4 + random();
        p.speed = 0;
        return;
      }
      if (len > 0) {
        p.x += ((q.x - p.x) * step) / len;
        p.z += ((q.z - p.z) * step) / len;
        p.distance += step;
        remaining -= step;
      }
      if (step === len) cat.cursor++;
    }
    if (cat.cursor === path.length) {
      cat.path = [];
      p.speed = 0;
      if (cat.bed) {
        cat.flight = 0;
        cat.wait = 0.14;
        return;
      }
      const soft = plan.commands.some(([kind, x, z, w, d]) =>
        kind === 'petRug'
          ? Math.hypot(p.x - x, p.z - z) < 0.66
          : (kind === 'rug' || kind === 'mat') && Math.abs(p.x - x) < w / 2 && Math.abs(p.z - z) < d / 2
      );
      pause(cat, night, random() < 0.22 + night * 0.61 + (soft ? 0.38 : 0));
    }
  }
  function tick(dtSeconds, night = 0) {
    // Background tabs and clock changes must not skip through obstacles.
    let left = Math.min(dtSeconds, 0.25);
    while (left > 0) {
      const dt = Math.min(0.04, left);
      for (let k = 0; k < 2; k++) advance(k, dt, night);
      left -= dt;
    }
  }
  return { poses, tick, relocate };
}
