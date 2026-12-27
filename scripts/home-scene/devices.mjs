import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const porcelain = 0xf9f8f3,
  milk = 0xecece7,
  seam = 0xc4cacb,
  mist = 0x9ca9ad,
  steel = 0x64737c,
  coal = 0x343c46,
  ink = 0x20262f,
  glass = 0x131d29,
  water = 0x8dd5dd,
  brass = 0xcb9e70;
export function makeDevice(id) {
  const materials = new Map();
  function finish(color, emissive = 0) {
    const key = color + ':' + emissive;
    if (!materials.has(key))
      materials.set(
        key,
        new T.MeshStandardMaterial({
          color,
          emissive: color,
          emissiveIntensity: emissive,
          roughness: color === glass ? 0.23 : color === steel ? 0.38 : 0.66,
          metalness: color === steel ? 0.34 : color === glass ? 0.18 : 0.025,
        })
      );
    return materials.get(key);
  }
  const led = finish(0x5feacc, 0.65),
    lit = finish(0xc8f2ff, 0.48);

  const g = new T.Group();
  g.name = id;
  const part = (geo, color, x, y, z, parent = g) => {
    const mesh = new T.Mesh(geo, color.isMaterial ? color : finish(color));
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };
  const box = (c, w, h, d, x, y, z, r = 0.012, p = g) =>
    part(r ? new RoundedBoxGeometry(w, h, d, 1, r) : new T.BoxGeometry(w, h, d), c, x, y, z, p);
  const drum = (c, r, h, x, y, z, bottom = r, n = 24, p = g) =>
    part(new T.CylinderGeometry(r, bottom, h, n), c, x, y, z, p);
  const disk = (c, r, d, x, y, z, n = 24, p = g) => {
    const m = drum(c, r, d, x, y, z, r, n, p);
    m.rotation.x = Math.PI / 2;
    return m;
  };
  const oval = (c, w, h, d, x, y, z, p = g) => {
    const m = part(new T.SphereGeometry(1, 16, 10), c, x, y, z, p);
    m.scale.set(w / 2, h / 2, d / 2);
    return m;
  };
  const arc = (c, r, t, x, y, z, angle = Math.PI * 2, p = g) =>
    part(new T.TorusGeometry(r, t, 6, 28, angle), c, x, y, z, p);
  const pair = (fn) => {
    fn(-1);
    fn(1);
  };
  switch (id) {
    case 'washer': {
      box(ink, 0.61, 0.09, 0.55, 0, 0.045, -0.012);
      box(coal, 0.65, 0.855, 0.592, 0, 0.475, -0.012, 0.025);
      box(ink, 0.649, 0.03, 0.591, 0, 0.905, -0.012);
      box(glass, 0.632, 0.121, 0.023, 0, 0.818, 0.284);
      box(steel, 0.156, 0.009, 0.008, -0.199, 0.84, 0.298);
      disk(mist, 0.046, 0.026, -0.036, 0.819, 0.299);
      disk(coal, 0.038, 0.03, -0.036, 0.819, 0.303);
      box(lit, 0.064, 0.017, 0.007, 0.155, 0.821, 0.297);
      disk(led, 0.008, 0.006, 0.258, 0.821, 0.298, 10);
      disk(ink, 0.267, 0.047, 0, 0.417, 0.289, 36);
      disk(steel, 0.248, 0.041, 0, 0.417, 0.302, 36);
      disk(glass, 0.227, 0.039, 0, 0.417, 0.311, 36);
      disk(0x293d53, 0.178, 0.017, 0, 0.417, 0.326, 32);
      const load = new T.Group();
      load.position.set(0, 0.417, 0.336);
      g.add(load);
      for (let i = 0; i < 3; i++) {
        arc(i === 1 ? 0x768999 : 0x4f677b, 0.126, 0.024, 0, 0, 0, 1.37, load).rotation.z = i * 2.094;
      }
      arc(mist, 0.192, 0.005, 0, 0.417, 0.339, 1.05).rotation.z = 1.46;
      box(ink, 0.137, 0.004, 0.006, 0.196, 0.134, 0.285, 0);
      g.userData.tick = (t) => {
        load.rotation.z = t * 0.94;
      };
      break;
    }
    case 'vacuum': {
      drum(steel, 0.191, 0.047, 0, 0.0235, 0, 0.182, 32);
      drum(milk, 0.205, 0.065, 0, 0.066, 0, 0.205, 36);
      drum(porcelain, 0.198, 0.012, 0, 0.103, 0, 0.204, 36);
      box(ink, 0.13, 0.043, 0.018, 0, 0.061, 0.195);
      box(steel, 0.054, 0.022, 0.005, 0, 0.061, 0.205);
      disk(glass, 0.011, 0.006, 0, 0.061, 0.208, 12);
      drum(seam, 0.055, 0.024, 0, 0.12, -0.045);
      drum(porcelain, 0.06, 0.012, 0, 0.138, -0.045);
      drum(brass, 0.031, 0.003, 0, 0.145, -0.045);
      box(mist, 0.053, 0.004, 0.021, 0, 0.11, 0.094);
      drum(led, 0.006, 0.004, 0.012, 0.113, 0.094, 0.006, 12);
      break;
    }
    case 'dock': {
      box(seam, 0.5, 0.035, 0.49, 0, 0.0175, 0, 0.017);
      box(milk, 0.5, 0.555, 0.33, 0, 0.31, -0.08, 0.04);
      box(glass, 0.41, 0.178, 0.045, 0, 0.132, 0.076, 0.02);
      box(ink, 0.41, 0.019, 0.287, 0, 0.041, 0.09);
      box(porcelain, 0.486, 0.346, 0.065, 0, 0.408, 0.074, 0.032);
      box(mist, 0.076, 0.009, 0.006, 0, 0.49, 0.108);
      box(led, 0.05, 0.007, 0.006, 0, 0.302, 0.109);
      box(seam, 0.473, 0.016, 0.316, 0, 0.589, -0.079);
      pair((s) => box(porcelain, 0.245, 0.052, 0.326, 0.124 * s, 0.614, -0.08, 0.021));
      break;
    }
    case 'camera': {
      drum(milk, 0.071, 0.033, 0, 0.0165, 0, 0.064);
      drum(seam, 0.063, 0.01, 0, 0.037, 0);
      oval(porcelain, 0.161, 0.163, 0.161, 0, 0.119, 0);
      oval(glass, 0.101, 0.129, 0.054, 0, 0.123, 0.06);
      disk(coal, 0.034, 0.01, 0, 0.127, 0.085);
      disk(0x233d58, 0.023, 0.009, 0, 0.127, 0.091);
      disk(lit, 0.005, 0.005, -0.009, 0.136, 0.096, 10);
      disk(led, 0.004, 0.004, 0, 0.082, 0.084, 10);
      break;
    }
    case 'dryer': {
      box(mist, 0.27, 0.04, 0.203, 0, 0.02, 0);
      box(milk, 0.32, 0.217, 0.255, 0, 0.133, 0, 0.029);
      box(seam, 0.309, 0.016, 0.245, 0, 0.239, 0);
      box(porcelain, 0.32, 0.356, 0.255, 0, 0.422, 0, 0.032);
      box(steel, 0.26, 0.012, 0.105, 0, 0.597, -0.036, 0.006);
      for (let i = 0; i < 5; i++) box(seam, 0.25, 0.006, 0.008, 0, 0.605, -0.076 + i * 0.02, 0.003);
      box(ink, 0.091, 0.008, 0.042, 0, 0.602, 0.062);
      box(lit, 0.033, 0.004, 0.013, 0, 0.607, 0.062);
      box(mist, 0.021, 0.106, 0.007, 0, 0.123, 0.129);
      box(water, 0.012, 0.046, 0.005, 0, 0.099, 0.133);
      disk(seam, 0.018, 0.004, 0, 0.498, 0.128, 12);
      break;
    }
    case 'heater1':
    case 'heater3': {
      const low = id === 'heater3',
        w = low ? 0.87 : 0.72,
        h = low ? 0.184 : 0.393,
        d = low ? 0.107 : 0.149;
      pair((s) => box(mist, 0.051, 0.056, d + 0.102, s * w * 0.363, 0.028, 0));
      box(porcelain, w, h, d, 0, 0.043 + h / 2, 0, 0.022);
      box(steel, w - 0.081, 0.009, d * 0.58, 0, 0.043 + h, 0, 0.004);
      for (let i = -1; i <= 1; i++) box(seam, w - 0.1, 0.006, 0.007, 0, 0.05 + h, i * d * 0.135, 0.003);
      if (!low) for (let i = 0; i < 4; i++) box(seam, w - 0.139, 0.009, 0.004, -0.022, 0.119 + i * 0.018, d / 2, 0.002);
      disk(ink, 0.029, 0.006, w / 2 - 0.063, h - 0.015, d / 2);
      box(lit, 0.022, 0.009, 0.003, w / 2 - 0.063, h - 0.015, d / 2 + 0.004);
      break;
    }
    case 'heater2': {
      pair((s) => box(steel, 0.051, 0.06, 0.266, s * 0.173, 0.03, 0));
      box(seam, 0.451, 0.389, 0.099, 0, 0.293, 0);
      for (let i = 0; i < 9; i++) box(milk, 0.036, 0.506, 0.207, i * 0.048 - 0.242, 0.31, 0, 0.018);
      box(porcelain, 0.092, 0.493, 0.213, 0.214, 0.312, 0, 0.032);
      box(ink, 0.062, 0.141, 0.008, 0.214, 0.441, 0.106);
      disk(seam, 0.021, 0.02, 0.214, 0.414, 0.115, 16);
      box(led, 0.024, 0.009, 0.004, 0.214, 0.484, 0.111);
      break;
    }
    case 'fan': {
      drum(seam, 0.143, 0.022, 0, 0.011, 0, 0.147);
      drum(porcelain, 0.126, 0.024, 0, 0.033, 0, 0.144);
      drum(milk, 0.055, 0.123, 0, 0.102, 0, 0.071);
      const head = new T.Group();
      g.add(head);
      drum(porcelain, 0.095, 0.786, 0, 0.552, 0, 0.095, 24, head);
      box(steel, 0.101, 0.659, 0.034, 0, 0.555, 0.078, 0.017, head);
      for (let i = -2; i <= 2; i++) box(seam, 0.006, 0.633, 0.009, i * 0.018, 0.555, 0.096, 0.003, head);
      for (let i = -1; i <= 1; i++) box(mist, 0.09, 0.008, 0.005, 0, 0.555 + i * 0.179, 0.101, 0.002, head);
      drum(milk, 0.089, 0.009, 0, 0.945, 0, 0.095, 24, head);
      drum(ink, 0.047, 0.005, 0, 0.95, 0, 0.047, 20, head);
      drum(led, 0.012, 0.004, 0, 0.953, 0, 0.012, 12, head);
      g.userData.tick = (t) => {
        head.rotation.y = 0.56 * Math.sin(t * 0.83);
      };
      break;
    }
    case 'plug': {
      box(milk, 0.15, 0.15, 0.067, 0, 0.075, 0, 0.018);
      box(porcelain, 0.141, 0.141, 0.026, 0, 0.075, 0.028, 0.013);
      pair((s) => {
        box(ink, 0.009, 0.025, 0.005, s * 0.023, 0.113, 0.041, 0.003);
        box(ink, 0.01, 0.028, 0.005, s * 0.028, 0.045, 0.041, 0.003).rotation.z = s * 0.48;
      });
      box(ink, 0.01, 0.026, 0.005, 0, 0.071, 0.041, 0.003);
      disk(led, 0.005, 0.004, 0, 0.016, 0.041, 10);
      break;
    }
    case 'speaker': {
      drum(ink, 0.086, 0.016, 0, 0.008, 0, 0.08);
      drum(coal, 0.091, 0.126, 0, 0.078, 0, 0.091);
      drum(finish(0x759ddb, 0.44), 0.089, 0.007, 0, 0.143, 0);
      drum(ink, 0.086, 0.009, 0, 0.151, 0, 0.09);
      for (let i = -1; i <= 1; i++) drum(mist, 0.009, 0.003, 0.038 * i, 0.156, 0, 0.009, 10);
      break;
    }
    case 'tv': {
      pair((s) => (box(ink, 0.027, 0.014, 0.207, s * 0.319, 0.007, 0, 0.005).rotation.y = -s * 0.42));
      pair((s) => (box(ink, 0.023, 0.064, 0.024, s * 0.31, 0.038, 0, 0.004).rotation.z = s * 0.42));
      box(ink, 0.98, 0.545, 0.057, 0, 0.3275, 0, 0.011);
      // A one-way infrared remote cannot establish what is on screen.
      box(glass, 0.944, 0.506, 0.004, 0, 0.328, 0.03, 0.002);
      break;
    }
    case 'doorbell': {
      box(coal, 0.081, 0.19, 0.042, 0, 0.095, 0, 0.018);
      box(ink, 0.073, 0.181, 0.019, 0, 0.095, 0.017, 0.01);
      disk(steel, 0.028, 0.006, 0, 0.142, 0.028);
      disk(glass, 0.023, 0.007, 0, 0.142, 0.032);
      disk(0x314460, 0.014, 0.007, 0, 0.142, 0.034);
      disk(lit, 0.004, 0.003, -0.006, 0.148, 0.037, 10);
      disk(coal, 0.022, 0.007, 0, 0.048, 0.028);
      arc(lit, 0.02, 0.002, 0, 0.048, 0.032);
      break;
    }
    case 'litter': {
      box(ink, 0.53, 0.071, 0.446, 0, 0.0355, 0, 0.031);
      box(coal, 0.61, 0.221, 0.505, 0, 0.143, 0, 0.052);
      box(steel, 0.49, 0.13, 0.034, 0, 0.136, 0.244, 0.017);
      box(ink, 0.159, 0.024, 0.017, 0, 0.174, 0.26);
      pair((s) => {
        box(coal, 0.089, 0.286, 0.368, s * 0.26, 0.282, -0.023, 0.044);
        disk(ink, 0.027, 0.007, s * 0.262, 0.323, 0.162, 18);
        disk(s > 0 ? led : mist, 0.008, 0.004, s * 0.262, 0.323, 0.167, 12);
      });
      // Open litter drum, with the two cheeks facing outwards.
      const tub = part(
        new T.CylinderGeometry(0.244, 0.244, 0.461, 22, 1, true, Math.PI, Math.PI),
        steel,
        0,
        0.443,
        -0.02
      );
      tub.rotation.z = Math.PI / 2;
      tub.material = tub.material.clone();
      tub.material.side = T.DoubleSide;
      pair((s) => {
        const side = part(
          new T.CylinderGeometry(0.244, 0.244, 0.032, 20, 1, false, Math.PI, Math.PI),
          coal,
          s * 0.23,
          0.443,
          -0.02
        );
        box(coal, 0.034, 0.015, 0.485, s * 0.23, 0.444, -0.02, 0.007);
        side.rotation.z = Math.PI / 2;
        const axle = drum(steel, 0.09, 0.046, s * 0.247, 0.419, -0.02, 0.09, 18);
        axle.rotation.z = Math.PI / 2;
        box(mist, 0.464, 0.018, 0.022, 0, 0.442, s * 0.24 - 0.02, 0.009);
      });
      box(0xc6b7a9, 0.422, 0.045, 0.364, 0, 0.301, -0.021, 0.022);
      break;
    }
    case 'fountain': {
      box(mist, 0.245, 0.021, 0.209, 0, 0.0105, 0);
      box(porcelain, 0.28, 0.181, 0.234, 0, 0.104, 0, 0.043);
      box(seam, 0.266, 0.022, 0.22, 0, 0.193, 0, 0.011);
      box(water, 0.224, 0.011, 0.178, 0, 0.201, 0);
      box(mist, 0.022, 0.089, 0.007, 0, 0.108, 0.117);
      box(water, 0.012, 0.054, 0.006, 0, 0.095, 0.121);
      drum(porcelain, 0.033, 0.023, 0, 0.216, -0.037);
      const bubble = oval(0x9ddfe8, 0.035, 0.045, 0.035, 0, 0.229, -0.037);
      const ripple = arc(lit, 0.052, 0.003, 0, 0.208, -0.037);
      ripple.rotation.x = Math.PI / 2;
      g.userData.tick = (t) => {
        bubble.scale.y = 0.022 + 0.005 * Math.sin(t * 5);
        ripple.scale.setScalar(1 + 0.12 * Math.sin(t * 3));
      };
      break;
    }
    case 'feeder': {
      box(seam, 0.365, 0.035, 0.358, 0, 0.0175, 0, 0.017);
      box(porcelain, 0.368, 0.329, 0.2, 0, 0.193, -0.078, 0.04);
      box(ink, 0.102, 0.136, 0.034, 0, 0.196, 0.018, 0.017);
      disk(steel, 0.032, 0.011, 0, 0.223, 0.037);
      disk(glass, 0.024, 0.013, 0, 0.223, 0.04);
      disk(lit, 0.006, 0.005, -0.009, 0.23, 0.047, 12);
      disk(led, 0.006, 0.004, 0, 0.166, 0.037, 12);
      box(seam, 0.361, 0.017, 0.193, 0, 0.355, -0.078);
      pair((s) => {
        box(milk, 0.181, 0.032, 0.2, s * 0.093, 0.373, -0.078, 0.016);
        box(steel, 0.072, 0.045, 0.031, s * 0.102, 0.083, 0.023, 0.015);
        drum(mist, 0.082, 0.045, s * 0.09, 0.057, 0.094, 0.065);
        drum(steel, 0.067, 0.009, s * 0.09, 0.079, 0.094);
        drum(0x977153, 0.052, 0.005, s * 0.09, 0.084, 0.094, 0.052, 14);
      });
      break;
    }
    case 'ac': {
      box(seam, 0.851, 0.279, 0.159, 0, 0.14, -0.035, 0.035);
      box(porcelain, 0.9, 0.268, 0.192, 0, 0.151, 0.009, 0.034);
      box(steel, 0.786, 0.06, 0.055, 0, 0.049, 0.089, 0.022);
      box(milk, 0.778, 0.019, 0.07, 0, 0.036, 0.114, 0.008).rotation.x = 0.26;
      box(mist, 0.046, 0.013, 0.005, -0.344, 0.205, 0.106);
      box(led, 0.041, 0.012, 0.005, 0.338, 0.145, 0.106);
      for (let i = 0; i < 3; i++) box(seam, 0.756, 0.004, 0.008, 0, 0.285, -0.048 + i * 0.021, 0.002);
      break;
    }
    default:
      box(milk, 0.31, 0.31, 0.31, 0, 0.155, 0, 0.04);
      box(steel, 0.12, 0.02, 0.018, 0, 0.16, 0.154, 0.009);
      break;
  }
  // A stale or disconnected model is passive. Device text supplies the
  // authoritative status rather than interpreting these decorative LEDs.
  g.userData.setOnline = (online) => {
    led.color.set(online ? 0x5feacc : mist);
    lit.color.set(online ? 0xc8f2ff : mist);
    led.emissiveIntensity = online ? 0.65 : 0;
    lit.emissiveIntensity = online ? 0.48 : 0;
  };
  return g;
}
