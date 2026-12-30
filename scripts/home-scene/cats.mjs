import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const { sin, cos, abs, min, max, hypot, PI } = Math;
const tau = PI * 2;
const smooth = (a, b, x) => T.MathUtils.smoothstep(x, a, b);
const cream = 0xfff5e1;

// Build the ruff and the tail as rings of vertices along a curved spine.
function tube(rows, sides) {
  const geo = new T.BufferGeometry();
  const triangles = [];
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < sides; j++) {
      const a = i * sides + j,
        b = i * sides + ((j + 1) % sides);
      triangles.push(a, b, b + sides, a, b + sides, a + sides);
    }
  }
  geo.setIndex(triangles);
  geo.setAttribute('position', new T.BufferAttribute(new Float32Array((rows + 1) * sides * 3), 3));
  return geo;
}

function lock(p, q, r, width, depth) {
  const curve = new T.QuadraticBezierCurve3(new T.Vector3(...p), new T.Vector3(...q), new T.Vector3(...r));
  const rows = 6,
    sides = 8,
    geo = tube(rows, sides);
  const a = new T.Vector3(),
    b = new T.Vector3(),
    v = new T.Vector3();
  for (let i = 0; i <= rows; i++) {
    const u = i / rows,
      center = curve.getPoint(u),
      dir = curve.getTangent(u);
    a.set(dir.y, -dir.x, 0).normalize();
    b.crossVectors(dir, a);
    const w = 1.44 * (1 - u) ** 0.82 * (0.075 + u) ** 0.39;
    for (let j = 0; j < sides; j++) {
      const angle = (j * tau) / sides;
      v.copy(center)
        .addScaledVector(a, width * w * cos(angle))
        .addScaledVector(b, depth * w * sin(angle));
      geo.attributes.position.setXYZ(i * sides + j, v.x, v.y, v.z);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

// Bake the colours and the many small locks of fur into one mesh per joint.
// All rendering resources belong to this cat's scene and are disposed with it.
function coatParts(material) {
  const pieces = [];
  const color = new T.Color();
  function paint(geo, base, pattern) {
    const p = geo.attributes.position;
    const colors = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const c = pattern?.(p.getX(i), p.getY(i), p.getZ(i)) ?? base;
      color.setHex(c).toArray(colors, i * 3);
    }
    geo.setAttribute('color', new T.BufferAttribute(colors, 3));
    geo.deleteAttribute('uv');
    pieces.push(geo);
    return geo;
  }
  function oval(c, x, y, z, w, h, d, pattern) {
    const geo = pattern ? new T.SphereGeometry(1, 72, 44) : new T.SphereGeometry(1, 12, 8);
    return paint(geo, c, pattern).scale(w, h, d).translate(x, y, z);
  }
  function tuft(c, p, q, r, width, depth) {
    paint(lock(p, q, r, width, depth), c);
  }
  function finish(parent) {
    const mesh = new T.Mesh(pieces.length === 1 ? pieces[0] : mergeGeometries(pieces), material);
    mesh.receiveShadow = true;
    parent.add(mesh);
    pieces.length = 0;
    return mesh;
  }
  return { oval, tuft, finish };
}

function torso(outer, material, { coat, dark }) {
  const { oval, tuft, finish } = coatParts(material);
  oval(coat, 0, 0, -1.7, 12.6, 12.6, 26.8, (x, y, z) => {
    const a = z + 0.175 * (1 - y) + 0.079 * sin(y * 4.5);
    if (y < -0.49 + 0.11 * sin(z * 5)) return cream;
    if (y > -0.19 && min(abs(a - 0.38), abs(a + 0.06), abs(a + 0.5)) < 0.092 * (0.68 + y * 0.53)) return dark;
  });
  const body = finish(outer);
  oval(cream, 0, -0.8, 16.3, 12.1, 13.8, 12.1);
  for (const i of [-1, 1]) {
    tuft(cream, [i * 6, 7, 17], [i * 12, 1, 18], [i * 16, -7, 15], 5.3, 6.1);
    tuft(cream, [i * 4, 7, 21], [i * 9, -3, 25], [i * 9, -12, 19], 5.5, 4.2);
    tuft(cream, [i * 1.6, 6, 23], [i * 4, -5, 28], [i * 3.47, -15, 22], 5.5, 4.8);
  }
  tuft(cream, [0, 3, 24], [0, -4, 30], [1, -12, 24.5], 5.7, 3.8);
  const neck = finish(body);
  neck.scale.set(1.08, 1.07, 1.03);
  return { body, neck };
}

function face(body, material, { orange, coat, dark, tip, cheek }) {
  const { oval, tuft, finish } = coatParts(material);
  oval(coat, 0, 0, 0, 14.7, 12.4, 13.1, (x, y, z) => {
    if (orange && z > 0.25 && y < 0.93 && abs(x) < 0.197 * (1 - y * 0.67)) return cream;
    if (
      y > 0.37 + 0.18 * abs(x) &&
      z > -0.5 &&
      (abs(abs(x) - (0.45 - 0.16 * y)) < 0.088 * min(1, (y - 0.44) * 4) || (!orange && abs(x) < 0.088))
    )
      return dark;
    if (y < -0.28 && z > 0.21) return cheek;
    if (abs(x) > 0.65 && z > -0.4 && (abs(y - (z * 0.29 + 0.042)) < 0.087 || abs(y - (z * 0.33 - 0.32)) < 0.069))
      return dark;
  });
  for (const i of [-1, 1]) {
    // Ear shells, lynx tips and cheek ruffs tapering back toward the shoulders.
    tuft(coat, [i * 8.6, 4, -1], [i * 12, 13, -2], [i * 15.3, 21, -4.5], 8.74, 5.2);
    tuft(0xdf8d7f, [i * 9.5, 7, 2.4], [i * 12.1, 13.4, 2.15], [i * 14.6, 19.5, -2.8], 4.78, 1.58);
    tuft(tip, [i * 13.39, 16.6, -2.92], [i * 15.25, 20.8, -4.3], [i * 16.1, 25.9, -5.7], 1.54, 1.34);
    tuft(tip, [i * 13.6, 16.4, -3], [i * 14.95, 19, -4.5], [i * 17.53, 22.94, -5.5], 1.13, 1.01);
    for (let j = 0; j < 2; j++)
      tuft(
        0xffe6c6,
        [i * 8.1, 8.5 + j * 1.65, 3.1],
        [i * 10, 10 + j * 1.7, 4.7],
        [i * 12.54, 9.5 + j * 2, 3.4],
        1.36,
        0.97
      );
    for (let j = 0; j < 3; j++) {
      const y = 3.1 - j * 4.52;
      tuft(
        j === 2 ? cheek : coat,
        [i * 8.3, y + 1.4, 1.8],
        [i * 15, y + 0.5, 0.8],
        [i * (j === 1 ? 20 : 18.6), y - 3.85, -6 - j],
        4.65,
        6.1
      );
    }
    tuft(dark, [i * 9, 2, 7.8], [i * 12, 3, 7], [i * 16.78, 0.53, 1.4], 1.45, 1.33);
    tuft(dark, [i * 8.4, -1.8, 8.1], [i * 13, -0.85, 7], [i * 17.55, -4.4, 1.45], 1.62, 1.46);
    tuft(cheek, [i * 6, -4.3, 7], [i * 12, -4.5, 5], [i * 15.8, -10.9, 0.45], 4, 3);
    tuft(cream, [i * 5.7, -6.4, 4], [i * 11, -10, 3], [i * 12, -14, -2], 4.25, 3.45);
    oval(cream, 0, 0, 0, 4.29, 3.77, 4.26)
      .rotateZ(i * 0.36)
      .translate(i * 3.13, -3.47, 13.22);
  }
  oval(cream, 0, -5.15, 10.43, 6.93, 5.53, 5.94);
  oval(0xc96a62, 0, -0.27, 16.65, 2.21, 1.14, 1.32);
  tuft(0xc96a62, [0, -0.12, 16.63], [0, -1.22, 17.04], [0, -2.32, 17], 1.79, 1);
  const head = finish(body);
  head.scale.set(1.11, 1.09, 1.05);
  for (const i of [-1, 1]) {
    for (const part of [
      oval(0x382526, 0, 0.2, -0.33, 2.95, 3.11, 1.64),
      oval(0x171421, 0, 0, 0.18, 2.53, 2.86, 1.75),
      oval(0xffffff, -0.6, 1.03, 1.79, 0.65, 0.65, 0.4),
      oval(0xb18361, 0.49, -1.46, 1.5, 0.58, 0.35, 0.15),
    ])
      part.rotateY(0.36 * i).translate(i * 6.28, 0, 0);
  }
  const eyes = finish(head);
  eyes.position.set(0, 1.43, 11.44);
  return { head, eyes };
}

// Cache the brush's local cross sections. Only bend the spine and update the
// existing vertex buffer as the cat moves. The stripe colours stay attached.
function plume(body, material, { orange, coat, dark }) {
  const rows = 28,
    sides = 12,
    geo = tube(rows, sides);
  const pos = geo.attributes.position.setUsage(T.DynamicDrawUsage);
  const colors = new Float32Array(pos.count * 3),
    offsets = new Float32Array(pos.count * 3);
  const color = new T.Color();
  for (let i = 0; i <= rows; i++) {
    const u = i / rows;
    const rad = (4.8 + 5.88 * smooth(0.06, 0.68, u)) * (1 - smooth(0.68, 1, u)) ** 0.47;
    for (let j = 0; j < sides; j++) {
      const angle = (j * tau) / sides,
        k = 3 * (i * sides + j);
      const ring = u + 0.032 * cos(angle * 3 + u * 3) + 0.038 * sin(angle * 2);
      const stripe = ring > 0.73 || (ring > 0.21 && ring < 0.31) || (ring > 0.48 && ring < 0.618);
      color.setHex(orange && ring > 0.682 ? cream : stripe ? dark : coat).toArray(colors, k);
      const ridge = cos(6 * angle + 2 * u);
      const r = rad * (1 + (0.043 + 0.046 * smooth(0.25, 0.68, u)) * ridge + 0.055 * sin(u * tau * 3.1 + 2 * ridge));
      offsets[k] = r * 0.93 * cos(angle);
      offsets[k + 1] = r * 1.085 * sin(angle);
      offsets[k + 2] = 2.1 * ridge * sin(u * PI) * u;
    }
  }
  geo.setAttribute('color', new T.BufferAttribute(colors, 3));
  const mesh = new T.Mesh(geo, material);
  mesh.receiveShadow = true;
  geo.boundingSphere = new T.Sphere(new T.Vector3(0, 16, -35), 62);
  body.add(mesh);
  const path = new T.CubicBezierCurve3();
  path.v0.set(0, 3.3, -20);
  const center = new T.Vector3(),
    dir = new T.Vector3(),
    a = new T.Vector3(),
    b = new T.Vector3(),
    v = new T.Vector3();
  return function poseTail(t, run, bend, stride, rest) {
    const up = max(1 - run, smooth(0.08, 0.94, abs(bend)) * 0.52);
    path.v1.set(0, 3.8 + up * 2 - rest * 6, -42 + up * 5);
    path.v2.set(3.1 * sin(t * 2.6) + bend * 8, 17 + 14 * up + 3.6 * sin(t * 2.17), -52 + up * 6);
    path.v3.set(
      (10 - 5 * up) * sin(t * 2.6 - 1.11) + bend * 14,
      10 + 34 * up + 5 * sin(t * 2.14 - 1.14) + 2.05 * run * sin(stride),
      -77 + 38 * up
    );
    // Curl the tail alongside the flank when lying down.
    if (rest > 0) {
      path.v2.lerp(a.set(24, -3, -39), rest);
      path.v3.lerp(a.set(19, -4, 1 + 2 * sin(t)), rest);
    }
    // Transport the last ring's axes along the curve to avoid a twist
    // when the tail folds sideways during the transition to rest.
    a.set(1, 0, 0);
    for (let i = 0; i <= rows; i++) {
      const u = i / rows;
      path.getPoint(u, center);
      path
        .getPoint(min(1, u + 0.001), dir)
        .sub(path.getPoint(max(0, u - 0.001), v))
        .normalize();
      b.crossVectors(dir, a).normalize();
      a.crossVectors(b, dir);
      for (let j = 0; j < sides; j++) {
        const index = i * sides + j,
          k = 3 * index;
        v.copy(center)
          .addScaledVector(a, offsets[k])
          .addScaledVector(b, offsets[k + 1])
          .addScaledVector(dir, offsets[k + 2]);
        pos.setXYZ(index, v.x, v.y, v.z);
      }
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  };
}

// Four legs with independent hips, knees, ankles and paws in one draw.
function legs(outer, coat) {
  const mesh = new T.InstancedMesh(new T.SphereGeometry(1, 10, 7), new T.MeshLambertMaterial(), 16);
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  mesh.receiveShadow = true;
  mesh.boundingSphere = new T.Sphere(new T.Vector3(0, 15, 0), 49);
  const color = new T.Color();
  for (let i = 0; i < 16; i++) mesh.setColorAt(i, color.setHex(i % 4 < 2 ? coat : cream));
  outer.add(mesh);
  const matrix = new T.Matrix4(),
    scale = new T.Vector3();
  function joint(i, x, y, z, w, h, d, angle) {
    matrix
      .makeRotationX(angle)
      .scale(scale.set(w, h, d))
      .setPosition(x, y, z);
    mesh.setMatrixAt(i, matrix);
  }
  function segment(i, x, ay, az, by, bz, w, d, extra) {
    joint(
      i,
      x,
      (ay + by) / 2,
      (az + bz) / 2,
      w,
      hypot(az - bz, ay - by) * 0.5 + extra,
      d,
      Math.atan2(az - bz, ay - by)
    );
  }
  return function poseLegs(t, body, stride, run, step, twist, rest, jump) {
    for (let i = 0; i < 16; i += 4) {
      const front = i < 8,
        s = i % 8 === 0 ? -1 : 1;
      const x = s * (6.47 + rest * (front ? 1.2 : 2.9));
      const phase = stride + (front ? 0 : PI + 0.29) + (s === 1 ? PI : 0);
      const arc = step * max(0, -cos(phase)) ** 2;
      const reach = step * (-11.85 * sin(phase) + 1.55 * arc) + 0.63 * twist * sin(t * 15) * s;
      const hipZ = (front ? 14.8 : -15.3) * body.scale.z;
      const hipY = body.position.y + (front ? -0.52 : 0) - body.rotation.x * hipZ;
      const footZ = hipZ + (front ? 2 : -2) + reach + rest * (front ? 13 : 10) + jump * (front ? 12 : -7);
      const footY =
        3.45 +
        jump * (front ? 10 : 7) +
        (6.85 * run + 1.2 * step) * arc +
        twist * max(0, sin(t * 15 + s * 1.57 + (front ? PI : 0)));
      const jointY = footY + (hipY - footY) * (front ? 0.59 : 0.54);
      const jointZ = (hipZ + footZ) * 0.5 + (front ? -1 : 1) * (3.08 + (1 - run) * 1.62 + arc * 4.15);
      const ankleY = footY + (jointY - footY) * 0.54;
      const ankleZ = footZ + (jointZ - footZ) * 0.54 - (front ? 0 : 2.33);
      segment(i, x, hipY + 1, hipZ, jointY, jointZ, front ? 4.1 : 5.7, front ? 4.65 : 7.7, front ? 4.5 : 6.25);
      segment(i + 1, x, jointY, jointZ, ankleY, ankleZ, 3.58, 3.7, 3.45);
      segment(i + 2, x, ankleY + 1, ankleZ, footY, footZ, 3.61, 3.8, 2.79);
      joint(i + 3, x, footY, footZ + 1.42, 4.03, 3.45, 5.24, arc * 0.48);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
}

// Local coordinates are centimetres, +Z is forward. The orange cat is a
// little smaller. Distance controls stride so slowing down also slows the paws.
export function cat(scene, index, contact) {
  const orange = index === 1;
  const colors = orange
    ? { orange, coat: 0xe8883c, dark: 0xb75c2b, tip: 0x753820, cheek: 0xfda953 }
    : { orange, coat: 0x868997, dark: 0x373746, tip: 0x232433, cheek: 0x9ca0ab };
  const outer = new T.Group(),
    scale = orange ? 0.0095 : 0.0101;
  outer.scale.setScalar(scale);
  scene.add(outer);
  const material = new T.MeshLambertMaterial({ vertexColors: true });
  const { body, neck } = torso(outer, material, colors);
  const { head, eyes } = face(body, material, colors);
  const poseTail = plume(body, material, colors);
  const poseLegs = legs(outer, colors.coat);
  const shadow = contact(outer, -2, -1, 50, 94, 1.46, 0.39);
  const diffuse = contact(outer, -6, -12, 64, 126, 1.31, 0.24);

  function update(t, { x, z, yaw, speed, distance, turn = 0, bend = 0, twist = 0, rest = 0, jump = 0 }, lift = 0) {
    outer.position.set(x, lift, z);
    outer.rotation.y = yaw;
    const time = t + index * 2.32,
      run = smooth(0.03, 0.94, speed),
      step = smooth(0.05, 0.46, speed);
    const stride = (distance / (scale * 77)) * tau + index * 2.52;
    const beat = cos(2 * stride),
      breath = (1 - rest) * sin(time * 2.91) + rest * sin(time * 1.76);
    body.position.y = 24.12 + run * (1.72 * beat + 0.25) + 0.38 * breath - rest * 10;
    body.scale.z = 1 + run * (0.037 * beat + 0.032) + 0.1 * jump;
    body.rotation.x = 0.016 * breath + run * 0.061 * sin(stride);
    head.position.set(0, 12.91 - 4.1 * run + breath * 0.31 - 10 * rest, 21.91 + run * 4.1 + 4 * rest);
    head.rotation.set(
      -0.192 - 0.11 * (1 - step) + 0.044 * run * sin(stride) + 0.11 * (1 - run) * sin(time * 1.76) + rest * 0.38,
      turn * 0.5 + (1 - step) * (1 - rest) * (0.39 * sin(time * 1.74) + 0.33 * sin(time * 0.8)),
      0.077 * sin(time * 2.14) * (1 - run) + 0.03 * run * sin(stride),
      'YXZ'
    );
    const blink = min(1, abs(((time + 1.9) % 4.21) - 2.1) * 12);
    eyes.scale.y = 0.068 + 0.932 * blink * (1 - rest);
    neck.rotation.x = -0.06 + run * 0.17;
    neck.scale.y = 1.07 - 0.38 * rest;
    poseLegs(time, body, stride, run, step, twist, rest, jump);
    poseTail(time, run, bend, stride, rest);
    shadow.visible = diffuse.visible = jump === 0;
    shadow.material.opacity = 0.43 - 0.058 * beat * run + 0.06 * rest;
  }
  return { outer, update };
}
