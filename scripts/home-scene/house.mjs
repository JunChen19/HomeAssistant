import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
// Scene-local caches: device refreshes reuse the same furniture, while tearing
// down the dashboard releases all graphics assets, including generated textures.
export function buildHouse({ outline, commands }) {
  const PI = Math.PI,
    H = PI / 2;
  let seed = 31048;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const white = 0xfffbf1,
    chalk = 0xf5ebd7,
    tan = 0xc99360,
    oak = 0xb47c50,
    dark = 0x59412e,
    brass = 0xbe8a42,
    pine = 0x33584b,
    taupe = 0xb9a893,
    clay = 0xcf6c42,
    ink = 0x324040;
  const materials = new Map();
  function mat(c) {
    if (c?.isMaterial) return c;
    if (!materials.has(c)) materials.set(c, new T.MeshLambertMaterial({ color: c }));
    return materials.get(c);
  }
  function canvas(w, h, paint) {
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const g = cv.getContext('2d');
    paint(g, w, h);
    const tx = new T.CanvasTexture(cv);
    tx.colorSpace = T.SRGBColorSpace;
    tx.anisotropy = 4;
    return tx;
  }
  const room = new T.Group(),
    actors = new T.Group();
  function group(x = 0, z = 0, a = 0, y = 0, g = room) {
    const b = new T.Group();
    b.position.set(x, y, z);
    b.rotation.y = a;
    g.add(b);
    return b;
  }
  function mesh(g, geo, c, x, y, z) {
    const obj = new T.Mesh(geo, mat(c));
    obj.position.set(x, y, z);
    g.add(obj);
    obj.castShadow = obj.receiveShadow = true;
    return obj;
  }
  const cache = new Map();
  function box(g, c, x, y, z, w, h, d, r = 0.015, seg = 1) {
    const k = [w, h, d, r, seg].join('-');
    if (!cache.has(k))
      cache.set(
        k,
        r ? new RoundedBoxGeometry(w, h, d, seg, Math.min(w / 2, h / 2, d / 2, r)) : new T.BoxGeometry(w, h, d)
      );
    return mesh(g, cache.get(k), c, x, y, z);
  }
  function cyl(g, c, x, y, z, r, h, bot = r, n = 24) {
    return mesh(g, new T.CylinderGeometry(r, bot, h, n), c, x, y, z);
  }
  function orb(g, c, x, y, z, w, h = w, d = w) {
    const o = mesh(g, new T.SphereGeometry(1, 10, 7), c, x, y, z);
    o.scale.set(w, h, d);
    return o;
  }
  function glow(c, i = 0.5) {
    return new T.MeshLambertMaterial({ color: c, emissive: c, emissiveIntensity: i });
  }
  const bulb = glow(0xffcf78, 1.2),
    led = glow(0x75bffc, 1),
    screen = glow(0x67ece0, 1);
  const softMap = canvas(128, 128, (g, w, h) => {
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, '#fff');
    grad.addColorStop(0.42, '#ffffffaa');
    grad.addColorStop(0.75, '#ffffff32');
    grad.addColorStop(1, '#ffffff00');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  });
  function contact(g, x, z, w, d, y = 0.009, k = 0.27) {
    const s = mesh(
      g,
      new T.PlaneGeometry(w, d),
      new T.MeshBasicMaterial({ map: softMap, transparent: true, color: 0x49240a, opacity: k, depthWrite: false }),
      x,
      y,
      z
    );
    s.rotation.x = -H;
    s.castShadow = s.receiveShadow = false;
    return s;
  }
  const wood = canvas(1536, 1024, (ctx, w, h) => {
    for (let j = 0; j < h; j += 22) {
      for (let i = -Math.floor(rand() * 165); i < w; ) {
        const W = Math.floor(119 + rand() * 77);
        ctx.fillStyle = 'hsl(' + (30 + rand() * 4) + ', 44%, ' + (71 + rand() * 9) + '%)';
        ctx.fillRect(i, j, W, 22);
        ctx.fillStyle = '#77432233';
        ctx.fillRect(i, j, W, 0.9);
        ctx.fillRect(i, j, 1, 22);
        ctx.fillStyle = '#fff9e451';
        ctx.fillRect(i, j + 21.15, W, 0.85);
        for (let l = 0; l < 25; l++) {
          ctx.fillStyle = rand() > 0.45 ? '#ffe9c222' : '#99693c14';
          ctx.fillRect(i + rand() * W * 0.55, j + rand() * 21, rand() * W * 0.45, rand() * 1.25);
        }
        i += W;
      }
    }
  });
  function floor() {
    const path = new T.Shape();
    const xs = outline.map(([x]) => x),
      zs = outline.map(([, z]) => z);
    const x0 = Math.min(...xs),
      z0 = Math.min(...zs);
    const w = Math.max(...xs) - x0,
      d = Math.max(...zs) - z0;
    outline.forEach(([x, z], i) => (i ? path.lineTo(x, -z) : path.moveTo(x, -z)));
    path.closePath();
    for (const [y, h, c, b] of [
      [-0.43, 0.08, 0xb99874, 0.025],
      [-0.335, 0.25, 0xf6eddc, 0.037],
      [-0.061, 0.012, oak, 0.016],
    ]) {
      const geo = new T.ExtrudeGeometry(path, {
        depth: h,
        bevelEnabled: true,
        bevelThickness: b,
        bevelSize: b,
        bevelSegments: 3,
      });
      mesh(room, geo, c, 0, y, 0).rotation.x = -H;
    }
    const top = new T.ShapeGeometry(path),
      uv = top.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) - x0) / w, 1 + (uv.getY(i) + z0) / d);
    mesh(room, top, new T.MeshLambertMaterial({ map: wood }), 0, 0, 0).rotation.x = -H;
  }
  // low sills on the open side. Integral trim makes the cut-away legible in plan.
  function wall(x1, z1, x2, z2, h = 1.48, c = chalk, w = 0.13) {
    const len = Math.hypot(x2 - x1, z2 - z1);
    const g = group((x1 + x2) / 2, (z1 + z2) / 2, -Math.atan2(z2 - z1, x2 - x1));
    box(g, c, 0, h / 2 - 0.022, 0, len + 0.012, h + 0.06, w, 0.022);
    box(g, white, 0, h + 0.016, 0, len + 0.02, 0.034, w + 0.018, 0.014);
    if (h > 0.35) {
      box(g, 0xe5cfad, 0, 0.065, 0, len + 0.015, 0.13, w + 0.043, 0.012);
      box(g, 0xfff6e1, 0, 0.134, 0, len + 0.018, 0.026, w + 0.053, 0.005);
      contact(g, 0, 0, len, 0.86, 0.006, 0.28);
    }
  }
  const sky = new T.MeshBasicMaterial({
    map: canvas(256, 180, (g, w, h) => {
      const l = g.createLinearGradient(0, 0, 0, h);
      l.addColorStop(0, '#a4ceda');
      l.addColorStop(0.83, '#fcf5dd');
      g.fillStyle = l;
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 65; i++) {
        g.fillStyle = ['#7a9c7888', '#a7b17c90', '#bcc8a381'][i % 3];
        g.beginPath();
        g.arc(rand() * w, h * (0.78 + rand() * 0.45), rand() * 19, 0, 7);
        g.fill();
      }
    }),
  });
  function windowPanel(x, z, rot, w, h = 1.06, base = 0.38) {
    const g = group(x, z, rot),
      y = base + h / 2;
    box(g, sky, 0, y, 0.075, w, 0.98 * h, 0.021);
    for (let i = -1; i <= 1; i++) box(g, white, (i * w) / 2, y, 0.114, i ? 0.059 : 0.034, h + 0.045, 0.074);
    for (const i of [-1, 1]) box(g, white, 0, y + (h * i) / 2, 0.117, w + 0.12, 0.057, 0.089);
    box(g, white, 0, y + 0.19 * h, 0.1, w, 0.026, 0.072);
    box(g, tan, 0, base - 0.035, 0.144, w + 0.22, 0.084, 0.25);
    for (const i of [-1, 1])
      for (let j = 0; j < 4; j++)
        cyl(
          g,
          j % 2 ? 0xd4bb97 : 0xe9d9b8,
          i * (w * 0.5 - 0.11 + j * 0.049),
          y - 0.036,
          0.206 - (j % 2) * 0.026,
          0.041,
          h + 0.19,
          0.058,
          10
        );
  }
  const artMaterials = [];
  function art(x, z, y, rot, w, h, style = 0) {
    const g = group(x, z, rot, y);
    box(g, oak, 0, 0, 0, w, 0.99 * h, 0.05);
    box(g, white, 0, 0, 0.023, w - 0.04, h - 0.04, 0.025);
    if (!artMaterials[style])
      artMaterials[style] = new T.MeshLambertMaterial({
        map: canvas(220, 270, (p, w, h) => {
          p.fillStyle = style ? '#d9dfc5' : '#f6deb1';
          p.fillRect(0, 0, w, h);
          p.fillStyle = style ? '#f0a357' : '#df794d';
          p.beginPath();
          p.arc(128, 85, 54, 0, 7);
          p.fill();
          for (let i = 0; i < 3; i++) {
            p.fillStyle = ['#a6ad8c', '#618472', '#324e45'][i];
            p.beginPath();
            p.moveTo(-2, 135 + i * 31);
            p.quadraticCurveTo(41, 88 + i * 63, 108, 157 + i * 34);
            p.quadraticCurveTo(160, 206 + i * 37, 225, 93 + i * 56);
            p.lineTo(225, 271);
            p.lineTo(-2, 271);
            p.fill();
          }
        }),
      });
    box(g, artMaterials[style], 0, 0, 0.038, w - 0.115, h - 0.125, 0.008, 0);
  }
  function plant(x, z, s = 1, y = 0, g = room) {
    const p = group(x, z, rand() * 6, y, g);
    p.scale.setScalar(s);
    contact(p, 0, 0, 0.87, 0.82, 0.008, 0.32);
    cyl(p, 0xe7d2ab, 0, 0.186, 0, 0.208, 0.36, 0.158);
    cyl(p, white, 0, 0.359, 0, 0.221, 0.066, 0.22);
    cyl(p, dark, 0, 0.396, 0, 0.19, 0.015);
    for (let i = 0; i < 14; i++) {
      const a = i * 2.39,
        b = group(0, 0, a, 0.4, p),
        l = 0.19 + rand() * 0.23,
        h = 0.16 + rand() * 0.51;
      cyl(b, 0x557851, l * 0.32, h * 0.52, 0, 0.009, Math.hypot(l * 0.65, h), 0.014, 6).rotation.z = -Math.atan2(
        l * 0.65,
        h
      );
      const o = orb(
        b,
        [0x4e7752, 0x588650, 0x709a52, 0x89ac58, 0x375d3e][i % 5],
        l * 0.82,
        h + 0.037,
        0,
        0.116,
        0.036,
        0.218
      );
      o.rotation.order = 'YXZ';
      o.rotation.y = H;
      o.rotation.x = -(0.22 + rand() * 0.9);
    }
  }
  function rug(x, z, w, d, c = 0xffeed3, border = 0xc09465) {
    const g = group(x, z);
    box(g, c, 0, 0.023, 0, w, 0.044, d, 0.022);
    for (const j of [-1, 1]) {
      for (const off of [0.06, 0.098]) {
        box(g, border, 0, 0.046, j * (d / 2 - off), w - 0.11, 0.004, 0.014, 0);
        box(g, border, j * (w / 2 - off), 0.046, 0, 0.014, 0.004, d - 0.11, 0);
      }
      for (let i = -d / 2 + 0.08; i < d / 2; i += 0.063) box(g, c, (j * w) / 2, 0.025, i, 0.13, 0.021, 0.022, 0);
    }
  }
  function books(p, x, y, z, n = 5, sz = 1) {
    const g = group(x, z, 0, y, p);
    g.scale.setScalar(sz);
    for (let i = 0; i < n; i++) {
      const h = 0.18 + 0.115 * rand();
      box(
        g,
        [0xb25335, 0x385d54, 0xf5d290, 0x688998, 0xe6b59b, 0x96744d][i % 6],
        i * 0.063,
        h / 2,
        0,
        0.057,
        h,
        0.155,
        0.005
      );
      box(g, white, i * 0.063, h * 0.68, 0.079, 0.045, 0.009, 0.006, 0);
    }
  }
  function lamp(x, z, y, s = 1, p = room) {
    const g = group(x, z, 0, y, p);
    g.scale.setScalar(s);
    cyl(g, brass, 0, 0.023, 0, 0.141, 0.04, 0.16);
    cyl(g, tan, 0, 0.196, 0, 0.023, 0.34);
    cyl(g, bulb, 0, 0.416, 0, 0.14, 0.245, 0.224);
    cyl(g, brass, 0, 0.55, 0, 0.029, 0.035);
  }
  function cabinet(x, z, w, h, d, a = 0) {
    const g = group(x, z, a);
    box(g, oak, 0, h / 2, 0, w, h - 0.075, d, 0.028);
    const n = Math.max(2, Math.round(w / 0.44)),
      u = (w - 0.08) / n;
    for (let i = 0; i < n; i++) {
      const dx = (i - (n - 1) / 2) * u;
      box(g, i % 2 ? 0xe1b789 : 0xebc291, dx, h / 2, d * 0.5, u - 0.014, h - 0.16, 0.045, 0.011);
      cyl(g, brass, dx, h * 0.7, d * 0.5 + 0.04, 0.022, 0.035).rotation.x = H;
    }
    box(g, tan, 0, h - 0.031, 0, w + 0.03, 0.062, d + 0.036);
    contact(g, 0, 0, w * 1.58, d * 1.96);
    return g;
  }
  function legs(g, w, d, h, c = oak, a = 0.11) {
    for (const i of [-1, 1])
      for (const j of [-1, 1]) {
        const o = cyl(g, c, i * w * 0.5, h * 0.5, j * d * 0.5, 0.04, h, 0.027, 10);
        o.rotation.z = i * a;
        o.rotation.x = -j * a;
      }
  }
  function seat(x, z, a, c, extra = 0) {
    const g = group(x, z, a),
      w = 0.45 + extra;
    legs(g, w - 0.13, 0.34, 0.396, oak, 0.092);
    box(g, c, 0, 0.399, 0, w, 0.119, 0.479, 0.054, 2);
    box(g, c, 0, 0.604, -0.213, w, 0.479, 0.107, 0.053, 2).rotation.x = -0.14;
    contact(g, 0, 0, w * 1.93, 0.89);
    return g;
  }
  function mug(g, x, y, z, c) {
    cyl(g, c, x, y + 0.062, z, 0.064, 0.124, 0.047);
    cyl(g, dark, x, y + 0.126, z, 0.053, 0.004);
    mesh(g, new T.TorusGeometry(0.042, 0.013, 6, 16), c, x + 0.063, y + 0.069, z);
  }
  function sofa(x, z, yaw) {
    const g = group(x, z, yaw);
    contact(g, 0, 0, 3.54, 1.77, 0.057, 0.4);
    legs(g, 1.82, 0.62, 0.18);
    box(g, 0x697f64, 0, 0.242, 0, 2.1, 0.254, 0.84, 0.09, 2);
    box(g, 0x7d9878, 0, 0.532, -0.332, 2.06, 0.661, 0.241, 0.104, 3).rotation.x = -0.1;
    for (const i of [-1, 1]) {
      box(g, 0x92ac88, i * 0.458, 0.407, 0.071, 0.912, 0.24, 0.723, 0.113, 2);
      box(g, 0x829e77, i * 1.019, 0.447, 0, 0.223, 0.431, 0.917, 0.104, 2);
      box(g, 0x9ab18d, i * 0.45, 0.686, -0.19, 0.88, 0.499, 0.228, 0.091, 3).rotation.x = -0.188;
      const p = box(g, i < 0 ? 0xf9e6c6 : 0xe9a14d, i * 0.704, 0.699, 0.049, 0.365, 0.382, 0.181, 0.089, 3);
      p.rotation.set(-0.37, i * -0.31, i * 0.21);
    }
    box(g, 0xf2daac, -0.523, 0.541, 0.194, 0.39, 0.035, 0.445);
    box(g, 0xe8cda4, -0.523, 0.406, 0.451, 0.39, 0.266, 0.054);
    for (let i = 0; i < 8; i++) box(g, chalk, -0.68 + i * 0.046, 0.254, 0.451, 0.024, 0.094, 0.035);
  }
  function coffee(x, z, yaw) {
    const t = group(x, z, yaw, 0.05);
    contact(t, 0, 0, 1.72, 1.09);
    cyl(t, oak, 0, 0.164, 0, 0.247, 0.298, 0.29).scale.x = 1.55;
    cyl(t, tan, 0, 0.331, 0, 0.367, 0.084, 0.359, 40).scale.x = 1.55;
    box(t, pine, -0.193, 0.395, 0, 0.31, 0.05, 0.211).rotation.y = 0.11;
    box(t, white, -0.193, 0.401, 0, 0.306, 0.029, 0.212).rotation.y = 0.11;
    mug(t, 0.122, 0.381, 0.081, white);
    plant(0.251, -0.11, 0.26, 0.38, t);
  }
  function armchair(x, z, yaw) {
    const s = seat(x, z, yaw, 0xd78b46, 0.17);
    for (const i of [-1, 1]) box(s, tan, i * 0.321, 0.523, 0, 0.081, 0.224, 0.49, 0.038);
  }
  function dining(x, z) {
    const p = group(x, z);
    contact(p, 0, 0, 2.6, 2.05);
    cyl(p, oak, 0, 0.348, 0, 0.148, 0.64, 0.19);
    cyl(p, tan, 0, 0.068, 0, 0.308, 0.085);
    cyl(p, tan, 0, 0.7, 0, 0.526, 0.072, 0.525, 40).scale.x = 1.21;
    for (let i = 0; i < 4; i++) {
      const a = i * H + PI * 0.04;
      seat(x + Math.sin(a) * 0.839, z + Math.cos(a) * 0.761, PI + a, i % 2 ? 0x628576 : 0x9ba885);
      cyl(p, white, Math.sin(a) * 0.414, 0.746, Math.cos(a) * 0.343, 0.12, 0.028, 0.098);
    }
    orb(p, 0xeee7d3, 0, 0.824, 0, 0.108, 0.122, 0.108);
    cyl(p, white, 0, 0.963, 0, 0.057, 0.097);
    for (let i = 0; i < 6; i++) {
      let f = group(0, 0, i * 1.82, 0.921, p);
      cyl(f, pine, 0.062, 0.141, 0, 0.007, 0.28, 0.006, 6).rotation.z = -0.44;
      orb(f, i % 2 ? 0xffbe30 : clay, 0.13, 0.276 + (i % 3) * 0.033, 0, 0.05, 0.07, 0.053);
    }
  }
  function nap(x, z, y, yaw) {
    const p = group(x, z, yaw, y);
    contact(p, 0, 0, 0.844, 0.637, 0.001, 0.35);
    const ginger = 0xde8742;
    orb(p, ginger, 0, 0.139, 0.012, 0.293, 0.156, 0.224);
    orb(p, white, -0.044, 0.098, 0.132, 0.188, 0.095, 0.135);
    orb(p, ginger, -0.164, 0.214, 0.114, 0.154, 0.139, 0.132);
    orb(p, white, -0.156, 0.195, 0.181, 0.116, 0.087, 0.086);
    orb(p, dark, -0.156, 0.222, 0.266, 0.017, 0.013, 0.012);
    for (let i of [-1, 1]) {
      const ear = cyl(p, ginger, -0.164 + i * 0.105, 0.344, 0.109, 0.009, 0.155, 0.069, 4);
      ear.rotation.z = i * -0.294;
      orb(p, dark, -0.158 + i * 0.06, 0.245, 0.232, 0.027, 0.008, 0.015).rotation.z = i * 0.285;
    }
    for (let i = 0; i < 4; i++)
      orb(p, 0xb56232, -0.054 + i * 0.079, 0.264 - 0.013 * i * i * 0.48, -0.046, 0.02, 0.031, 0.067);
    for (let i = 0; i < 11; i++) {
      let a = i * 0.221;
      orb(
        p,
        i > 8 ? white : ginger,
        0.103 + 0.164 * Math.cos(a),
        0.111,
        0.072 + 0.145 * Math.sin(a),
        0.052,
        0.049,
        0.049
      );
    }
  }
  function bed(x, z, yaw) {
    const g = group(x, z, yaw);
    contact(g, 0, 0, 2.67, 3.24, 0.053, 0.45);
    box(g, oak, 0, 0.226, 0, 1.63, 0.32, 2.053, 0.099, 2);
    box(g, 0xbe8f65, 0, 0.565, -1.038, 1.686, 0.987, 0.128, 0.059, 3);
    box(g, white, 0, 0.428, 0, 1.626, 0.27, 2.052, 0.112, 3);
    for (let i of [-1, 1]) {
      box(g, 0xe6d7bd, i * 0.389, 0.619, -0.749, 0.688, 0.226, 0.388, 0.108, 3).rotation.x = 0.17;
      box(g, white, i * 0.389, 0.67, -0.635, 0.625, 0.245, 0.355, 0.118, 4).rotation.set(0.21, i * 0.056, i * 0.086);
    }
    box(g, 0xa9b8ad, 0, 0.531, 0.278, 1.694, 0.316, 1.602, 0.132, 4);
    box(g, 0xe2d9c6, 0, 0.653, -0.315, 1.689, 0.132, 0.307, 0.064, 3);
    box(g, 0x638d87, 0, 0.681, 0.666, 1.732, 0.064, 0.451, 0.032);
    for (const i of [-1, 1]) {
      box(g, 0x638d87, i * 0.835, 0.549, 0.666, 0.066, 0.315, 0.45, 0.029);
      box(g, 0xf3daaa, 0, 0.716, 0.666 + i * 0.165, 1.71, 0.008, 0.024);
    }
  }
  function ottoman(x, z, yaw) {
    const g = group(x, z, yaw);
    box(g, 0x9d6949, 0, 0.202, 0, 0.932, 0.398, 0.463, 0.119, 3);
    box(g, 0xd5955c, 0, 0.41, 0, 0.956, 0.139, 0.482, 0.065, 3);
  }
  function deskChair(x, z, a, c = 0x354549, trim = 0x668d8d) {
    const g = group(x, z, a);
    contact(g, 0, 0, 1.05, 1);
    cyl(g, ink, 0, 0.239, 0, 0.054, 0.375);
    for (let i = 0; i < 5; i++) {
      const p = group(0, 0, i * PI * 0.4, 0, g);
      box(p, ink, 0, 0.106, 0.157, 0.046, 0.048, 0.3);
      orb(p, ink, 0, 0.065, 0.27, 0.046, 0.061, 0.061);
    }
    box(g, c, 0, 0.441, 0, 0.523, 0.122, 0.541, 0.059, 2);
    box(g, trim, 0, 0.727, -0.253, 0.487, 0.633, 0.118, 0.058, 3).rotation.x = -0.16;
    box(g, c, 0, 0.727, -0.286, 0.421, 0.565, 0.121, 0.06, 2).rotation.x = -0.16;
    box(g, c, 0, 1.033, -0.316, 0.371, 0.181, 0.125, 0.061, 2).rotation.x = -0.11;
    for (let i of [-1, 1]) {
      box(g, ink, i * 0.263, 0.504, 0, 0.041, 0.217, 0.071);
      box(g, ink, i * 0.263, 0.611, 0, 0.077, 0.045, 0.3);
    }
  }
  function computer(x, z, gaming, yaw) {
    const g = group(x, z, yaw);
    legs(g, 1.43, 0.523, 0.683, ink, 0.008);
    box(g, gaming ? 0x5d5655 : tan, 0, 0.724, 0, 1.704, 0.077, 0.72, 0.034);
    box(g, ink, 0, 0.79, 0, 0.527, 0.023, 0.174);
    box(g, gaming ? led : taupe, 0, 0.802, 0, 0.471, 0.009, 0.124, 0);
    box(g, ink, 0.431, 0.778, 0.017, 0.24, 0.016, 0.228);
    orb(g, white, 0.43, 0.815, 0.044, 0.055, 0.039, 0.079);
    let tex = new T.MeshLambertMaterial({
      map: canvas(256, 128, (p, w, h) => {
        const grad = p.createLinearGradient(0, 0, w, h);
        grad.addColorStop(0, gaming ? '#253779' : '#607e7c');
        grad.addColorStop(0.51, gaming ? '#977fff' : '#c4cba3');
        grad.addColorStop(1, gaming ? '#fe86a1' : '#ffd584');
        p.fillStyle = grad;
        p.fillRect(0, 0, w, h);
        for (let i = 0; i < 6; i++) {
          p.fillStyle = i % 2 ? '#ffffff30' : '#00072220';
          p.beginPath();
          p.moveTo(-2, 30 + i * 14);
          p.quadraticCurveTo(63, 189, 266, i * 14);
          p.lineTo(260, 132);
          p.lineTo(-2, 132);
          p.fill();
        }
      }),
      emissive: gamingColor(gaming),
      emissiveIntensity: 0.23,
    });
    function gamingColor(a) {
      return a ? 0x6856bf : 0x314643;
    }
    for (let i of gaming ? [-1, 1] : [0]) {
      const sg = group(i * 0.345, -0.197, -i * 0.271, 0, g),
        w = gaming ? 0.661 : 0.844;
      box(sg, ink, 0, 0.89, 0, 0.068, 0.271, 0.063);
      box(sg, ink, 0, 1.108, 0, w, 0.423, 0.058);
      box(sg, tex, 0, 1.112, 0.032, w - 0.048, 0.374, 0.019);
    }
    if (gaming) {
      box(g, led, 0, 0.665, 0.306, 1.586, 0.016, 0.019);
      box(g, 0x293043, 0.979, 0.395, 0.03, 0.324, 0.723, 0.572, 0.043);
      for (let i = 0; i < 3; i++)
        mesh(g, new T.TorusGeometry(0.093, 0.016, 8, 24), i % 2 ? led : screen, 0.977, 0.174 + 0.221 * i, 0.327);
    } else {
      lamp(-0.61, 0.083, 0.772, 0.764, g);
      mug(g, 0.609, 0.77, 0.033, clay);
    }
  }
  function shelves(x, z, yaw) {
    const p = group(x, z, yaw);
    box(p, oak, 0, 0.696, -0.103, 1.86, 1.376, 0.124);
    for (let i = 0; i <= 4; i++) {
      box(p, tan, 0, 0.084 + i * 0.319, 0, 1.838, 0.05, 0.34);
      if (i < 4) {
        books(p, -0.783, 0.109 + i * 0.319, 0, 5 + i, 0.928);
        books(p, 0.109, 0.109 + i * 0.319, 0, 8 - i, 0.89);
      }
    }
    for (const i of [-1, 0, 1]) box(p, tan, i * 0.89, 0.715, 0, 0.06, 1.369, 0.34);
  }
  function sideTable(x, z) {
    cyl(room, tan, x, 0.368, z, 0.255, 0.042);
    cyl(room, oak, x, 0.178, z, 0.102, 0.334, 0.148);
    books(room, x - 0.084, 0.409, z, 3, 0.54);
  }
  function tree(x, z, yaw) {
    const tree = group(x, z, yaw);
    contact(tree, 0, 0, 1.31, 1.306);
    box(tree, 0xe1b97e, 0, 0.049, 0, 0.773, 0.087, 0.748, 0.041, 2);
    box(tree, 0xd39861, -0.061, 0.293, 0, 0.52, 0.444, 0.496, 0.053, 2);
    cyl(tree, dark, -0.061, 0.308, 0.248, 0.152, 0.025).rotation.x = H;
    cyl(tree, 0xffdb9c, 0.21, 0.597, -0.152, 0.073, 1.011);
    for (let i = 0; i < 13; i++) cyl(tree, 0xbb8354, 0.21, 0.618 + i * 0.032, -0.152, 0.075, 0.011);
    cyl(tree, chalk, -0.109, 0.554, 0.044, 0.301, 0.082);
    cyl(tree, 0xdfb07b, 0.153, 1.112, -0.114, 0.315, 0.096);
    cyl(tree, 0xffdfb8, 0.153, 1.17, -0.114, 0.28, 0.051);
    cyl(tree, 0xad8061, -0.114, 0.966, -0.028, 0.009, 0.29);
    orb(tree, clay, -0.114, 0.802, -0.028, 0.063);
  }
  function petRug(x, z) {
    const mat = group(x, z);
    cyl(mat, 0xf7eccd, 0, 0.027, 0, 0.708, 0.047, 0.71, 48);
    cyl(mat, 0x84a388, 0, 0.053, 0, 0.645, 0.01, 0.638, 48);
    cyl(mat, 0xe2edcf, 0, 0.059, 0, 0.606, 0.009, 0.608, 48);
    // A paw woven into the mat
    orb(mat, 0xba9873, -0.17, 0.071, 0.156, 0.154, 0.011, 0.115);
    for (let i = 0; i < 4; i++) {
      const a = i * 0.89 + 0.24;
      orb(mat, 0xba9873, -0.17 + 0.201 * Math.cos(a), 0.068, 0.15 - 0.175 * Math.sin(a), 0.04, 0.012, 0.06);
    }
  }
  function kitten(x, z, yaw) {
    const k = group(x, z, yaw, 0.062, actors);
    contact(k, 0, 0, 0.757, 0.713);
    const fur = 0xfafff7,
      grey = 0x6d7376;
    orb(k, fur, 0, 0.197, 0, 0.149, 0.198, 0.177);
    orb(k, grey, 0.031, 0.194, -0.06, 0.144, 0.171, 0.144);
    const head = group(0, 0, 0, 0, k);
    orb(head, fur, 0, 0.418, 0.023, 0.174, 0.148, 0.144);
    orb(head, grey, 0.076, 0.447, 0.051, 0.081, 0.099, 0.098);
    for (let i of [-1, 1]) {
      orb(head, ink, i * 0.069, 0.436, 0.154, 0.018, 0.024, 0.016);
      orb(k, fur, i * 0.072, 0.059, 0.119, 0.056, 0.06, 0.085);
      cyl(head, i === 1 ? grey : fur, i * 0.109, 0.557, 0.018, 0.008, 0.181, 0.076, 4).rotation.z = i * -0.245;
    }
    orb(head, 0xc08670, 0, 0.393, 0.169, 0.02, 0.014, 0.013);
    const tail = group(0, 0, 0, 0, k);
    for (let i = 0; i < 12; i++) {
      const a = i * 0.232;
      orb(tail, i > 9 ? fur : grey, 0.121 + 0.134 * Math.sin(a), 0.054, -0.179 * Math.cos(a), 0.039, 0.044, 0.044);
    }
    k.userData.tick = (t) => {
      tail.rotation.y = Math.sin(t * 1.72) * 0.32;
      head.rotation.y = 0.3 * Math.sin(t * 0.89) + 0.19 * Math.sin(t * 1.3);
      head.rotation.z = 0.057 * Math.sin(t * 0.63);
      head.position.y = 0.007 * Math.sin(t * 2.7);
    };
  }
  function batch(g) {
    g.updateMatrixWorld(true);
    const batches = new Map(),
      res = new T.Group();
    g.traverse((o) => {
      if (!o.isMesh) return;
      let m = o.material;
      if (m.transparent) {
        const s = o.clone();
        s.applyMatrix4(o.parent.matrixWorld);
        res.add(s);
        return;
      }
      if (!batches.has(m)) batches.set(m, []);
      const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      geo.applyMatrix4(o.matrixWorld);
      batches.get(m).push(geo);
    });
    batches.forEach((list, m) => {
      const obj = mesh(res, mergeGeometries(list), m, 0, 0, 0);
      if (m === sky) obj.castShadow = false;
      list.forEach((geo) => geo.dispose());
    });
    return res;
  }

  // Commands select one of these constructors. No method names or scene objects
  // are resolved through the input. The cost limit also bounds tessellation.
  const catalog = new Map([
    ['wall', [wall, 5]],
    ['window', [windowPanel, 16]],
    ['art', [art, 3]],
    ['plant', [plant, 32]],
    ['rug', [rug, 160]],
    ['books', [(x, z, y, n, s) => books(room, x, y, z, n, s), 30]],
    ['lamp', [lamp, 4]],
    ['cabinet', [cabinet, 24]],
    ['box', [(x, y, z, w, h, d, c) => box(room, c, x, y, z, w, h, d), 1]],
    ['seat', [seat, 7]],
    ['armchair', [armchair, 9]],
    ['sofa', [sofa, 32]],
    ['coffee', [coffee, 48]],
    ['dining', [dining, 62]],
    ['nap', [nap, 26]],
    ['bed', [bed, 18]],
    ['ottoman', [ottoman, 2]],
    ['deskChair', [deskChair, 22]],
    ['computer', [computer, 27]],
    ['shelves', [shelves, 124]],
    ['sideTable', [sideTable, 8]],
    ['tree', [tree, 27]],
    ['petRug', [petRug, 8]],
    ['kitten', [kitten, 28]],
    ['mat', [(x, z, w, d, c) => box(room, c, x, 0.022, z, w, 0.044, d, 0.02), 1]],
    ['ball', [(x, z, r, c) => orb(room, c, x, r, z, r), 1]],
  ]);
  floor();
  let budget = 4000;
  for (const [name, ...args] of commands) {
    const [build, cost] = catalog.get(name);
    budget -= cost;
    if (budget < 0) throw new RangeError('场景过于复杂');
    build(...args);
  }
  const home = batch(room);
  home.add(actors);
  home.userData.tick = (t) => actors.children.forEach((k) => k.userData.tick(t));
  room.clear();
  cache.clear();
  return { home, contact, animated: actors.children.length > 0 };
}
