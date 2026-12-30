import * as T from 'three';
import { buildHouse } from './house.mjs';
import { makeDevice } from './devices.mjs';
import { cat } from './cats.mjs';
import { makeRoaming } from './roaming.mjs';
import { demoPlan, checkPlan } from './plan.mjs';
const v = (...p) => new T.Vector3(...p);
const clamp = T.MathUtils.clamp;
const restYaw = globalThis.innerWidth > 760 ? -0.313 : -0.487,
  restTilt = globalThis.innerWidth > 760 ? 0.747 : 0.802;

function makeScene(host, onFrame, plan, devices) {
  checkPlan(plan);
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, powerPreference: 'low-power' });
  if (!gl) throw new Error('WebGL 2 不可用');
  const renderer = new T.WebGLRenderer({ canvas, context: gl, alpha: true, antialias: false });
  renderer.debug.onShaderError = () => {
    throw new Error('当前图形设备不支持立体效果');
  };
  try {
    return mount(host, onFrame, plan, devices, renderer);
  } catch (error) {
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
    throw error;
  }
}

function mount(host, onFrame, plan, devices, renderer) {
  const { outline, zones, lights = [] } = plan;
  const [, minX, minZ, maxX, maxZ] = zones[0];
  const middleX = (minX + maxX) / 2,
    middleZ = (minZ + maxZ) / 2;
  const houseWidth = maxX - minX,
    houseDepth = maxZ - minZ;
  const mobile = matchMedia('(pointer:coarse)').matches;
  const canvas = renderer.domElement;
  const scene = new T.Scene(),
    camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 65);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  const hemi = new T.HemisphereLight(0xfff9f4, 0xffdeb7, 1.96);
  const sun = new T.DirectionalLight(0xfff2d9, 2.1);
  sun.target.position.set(middleX, 0, middleZ);
  sun.position.copy(sun.target.position).add(v(7, 13, 5));
  sun.castShadow = true;
  const extent = Math.hypot(houseWidth, houseDepth) * 0.55;
  Object.assign(sun.shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: 0.1, far: 48 });
  sun.shadow.camera.updateProjectionMatrix();
  const shadowRes = mobile ? 1024 : 2048;
  sun.shadow.mapSize.set(shadowRes, shadowRes);
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.018;
  const rim = new T.DirectionalLight(0xffedcd, 0.59);
  rim.position.set(-5, 5, -4);
  scene.add(hemi, sun, sun.target, rim);
  const lamps = lights.map(([x, y, z, c]) => {
    let l = new T.PointLight(c, 0.18, 4, 1.65);
    l.position.set(x, y, z);
    scene.add(l);
    return l;
  });
  const { home, contact } = buildHouse(plan);
  scene.add(home);
  // Keep the cats out of the device raycaster and the cached static shadow map.
  const roaming = makeRoaming(plan, devices);
  const cats = [cat(scene, 0, contact), cat(scene, 1, contact)];
  const rugs = plan.commands.filter(([kind]) => ['rug', 'mat', 'petRug'].includes(kind));
  function floorHeight({ x, z }) {
    let height = 0;
    for (const [kind, u, v, w, d] of rugs) {
      const round = kind === 'petRug';
      const edge = round ? Math.hypot(x - u, z - v) - 0.71 : Math.max(Math.abs(x - u) - w / 2, Math.abs(z - v) - d / 2);
      height = Math.max(height, (round ? 0.065 : 0.046) * (1 - T.MathUtils.smoothstep(edge, -0.1, 0.12)));
    }
    return height;
  }
  let floorDirty = false,
    catTime = 0,
    catsPaused = false,
    posed = false;
  function updateCats(dt) {
    if (edit || (!floorDirty && !dt && posed)) return;
    if (floorDirty) {
      roaming.relocate(devices);
      floorDirty = false;
    }
    catTime += dt;
    posed = true;
    if (dt) roaming.tick(dt, p.night);
    for (const [index, model] of cats.entries()) {
      const pose = roaming.poses[index];
      model.outer.visible = !!pose;
      if (pose) model.update(catTime, pose, Math.max(pose.lift || 0, floorHeight(pose)));
    }
  }
  // Soft translucent shadow on the work surface follows the plan's stepped edges.
  const cv = document.createElement('canvas'),
    g = cv.getContext('2d');
  const sw = houseWidth + 4,
    sd = houseDepth + 4;
  const density = Math.min(100, (mobile ? 800 : 1400) / Math.max(sw, sd));
  cv.width = Math.round(sw * density);
  cv.height = Math.round(sd * density);
  g.beginPath();
  for (let [x, z] of outline) g.lineTo((x - minX + 2) * density, (z - minZ + 2) * density);
  g.closePath();
  for (const [blur, y, k] of [
    [90, 25, 0.32],
    [38, 16, 0.21],
    [12, 7, 0.13],
  ]) {
    g.shadowColor = 'rgba(23,51,36,' + k + ')';
    g.shadowBlur = (blur * density) / 100;
    g.shadowOffsetX = -0.08 * density;
    g.shadowOffsetY = (y * density) / 100;
    g.fill();
  }
  const shadowTex = new T.CanvasTexture(cv);
  shadowTex.colorSpace = T.SRGBColorSpace;
  const shadow = new T.Mesh(
    new T.PlaneGeometry(sw, sd),
    new T.MeshBasicMaterial({ map: shadowTex, transparent: true, opacity: 0.88, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(middleX, -0.488, middleZ);
  scene.add(shadow);
  const models = Object.create(null),
    spots = Object.create(null);
  const ring = new T.Mesh(
    new T.RingGeometry(0.24, 0.27, 48),
    new T.MeshBasicMaterial({ color: 0x299e76, transparent: true, opacity: 0.8, depthWrite: false })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.visible = false;
  scene.add(ring);
  for (let d of devices) {
    const b = makeDevice(d.kind);
    b.rotation.y = d.yaw;
    b.position.set(d.x, d.y, d.z);
    const bounds = new T.Box3().setFromObject(b);
    const s = bounds.getSize(v());
    b.userData.h = s.y;
    b.userData.ringScale = Math.max(0.55, Math.hypot(s.x, s.z) * 2.1);
    b.traverse((n) => (n.userData.did = d.id));
    models[d.id] = b;
    scene.add(b);
    spots[d.id] = contact(scene, d.x, d.z, s.x * 1.98, s.z * 1.94, 0.051, 0.37);
    spots[d.id].visible = d.y < 0.01;
  }
  // Orthographic ambient occlusion in screen space, using the same camera depth for both views.
  const depth = new T.DepthTexture(1, 1, T.UnsignedIntType);
  const target = new T.WebGLRenderTarget(1, 1, { depthTexture: depth, samples: mobile ? 2 : 4 });
  const post = new T.Scene(),
    flat = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const shader = new T.ShaderMaterial({
    defines: { SAMPLES: mobile ? 8 : 16 },
    uniforms: {
      base: { value: target.texture },
      dep: { value: depth },
      px: { value: new T.Vector2(0.03, 0.03) },
      strength: { value: mobile ? 2 : 1 },
      bounds: { value: new T.Vector4() },
      inversePV: { value: new T.Matrix4() },
      fade: { value: 0 },
    },
    vertexShader: 'varying vec2 v; void main(){v=uv; gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `varying vec2 v;
   uniform sampler2D base,dep;
   uniform vec2 px;
   uniform float strength,fade;uniform mat4 inversePV;uniform vec4 bounds;
   void main(){
    vec4 c=texture2D(base,v); float center=texture2D(dep,v).x;
    if(center<.95){
     float oc=0.;
     float a=6.28*fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
     vec2 dir=vec2(cos(a),sin(a));
     for(int i=0;i<SAMPLES;i++){
      float r=.016+.292*pow(float(i)/float(SAMPLES-1),1.64);
      vec2 p=dir*r*px;
      float f=(center-texture2D(dep,v+p).x)*64.9;
      float b=(center-texture2D(dep,v-p).x)*64.9;
      vec2 h=vec2(f,b);
      vec2 t=h*inversesqrt(vec2(r*r)+h*h);
      float fade=1.-smoothstep(.085,.67, min(abs(f),abs(b)));
      float diff=clamp(t.x+t.y-.085,0.,1.);
      oc+=diff*fade*(1.-smoothstep(.63,1.2,max(f,b))*.65);
      dir=mat2(-.7374,.6755,-.6755,-.7374)*dir;
     }
     c.rgb *= max(vec3(.18),1.-vec3(.078,.087,.094)*strength*oc);
    }
    gl_FragColor=vec4(c.rgb/max(c.a,.001),c.a);
    #include <colorspace_fragment>
    if(fade>.01&&center<.95){
     vec4 w=inversePV*vec4(v*2.-1.,center*2.-1.,1.);
     vec2 outside=max(bounds.xy-w.xz,w.xz-bounds.zw);
     gl_FragColor.a*=1.-fade*smoothstep(.086,.7,max(outside.x,outside.y));
    }
    gl_FragColor.rgb*=gl_FragColor.a;
   }`,
  });
  post.add(new T.Mesh(new T.PlaneGeometry(2, 2), shader));
  const p = { yaw: restYaw, tilt: restTilt, zoom: 1, dx: 0, dy: 0, night: 0 },
    goal = { ...p };
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let width,
    height,
    scale = 1,
    last = 0,
    active = 0,
    drag = false,
    edit = false,
    focusedId = null,
    selected = null;
  const projected = (position) => {
    const t = position.clone().project(camera);
    return [(width * (1 + t.x)) / 2, (height * (1 - t.y)) / 2];
  };
  function resize() {
    // When the app detaches the overview to show device details, a 0 × 0
    // observer entry must not refit a manually panned room on return.
    if (width && (!host.clientWidth || !host.clientHeight)) return;
    if (width === host.clientWidth && height === host.clientHeight) return;
    width = Math.max(1, host.clientWidth);
    height = Math.max(1, host.clientHeight);
    const factor = Math.min(
      window.devicePixelRatio > 1 ? window.devicePixelRatio : 1.5,
      2,
      2200 / Math.max(width, height),
      Math.sqrt((mobile ? 720000 : 1700000) / (width * height))
    );
    renderer.setPixelRatio(factor);
    renderer.setSize(width, height, false);
    target.setSize(Math.max(1, canvas.width), Math.max(1, canvas.height));
    if (active) focus(active, focusedId, true);
    redraw();
  }
  function fit(s) {
    const sin = Math.sin(s.yaw),
      cos = Math.cos(s.yaw),
      el = Math.sin(s.tilt),
      ce = Math.cos(s.tilt);
    let minX = 100,
      maxX = -100,
      minY = 100,
      maxY = -100;
    for (let [x, z] of outline) {
      const tx = x * cos - z * sin,
        ty = -(x * sin + z * cos) * el;
      minX = Math.min(minX, tx);
      maxX = Math.max(maxX, tx);
      minY = Math.min(minY, ty - 0.47 * ce);
      maxY = Math.max(maxY, ty + (z >= maxZ - 0.8 ? 0.32 : 1.62) * ce);
    }
    const compact = width < 620;
    const scale0 = Math.min(
      (width * (compact ? 0.949 : 0.939)) / (maxX - minX),
      (height * (compact ? 0.88 : 0.903)) / (maxY - minY)
    );
    return { scale0, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, sin, cos, el, ce };
  }
  function position() {
    const { scale0, cx, cy, sin, cos, el, ce } = fit(p);
    scale = scale0 * p.zoom;
    camera.position.set(sin * ce * 29, el * 29, cos * ce * 29);
    camera.lookAt(0, 0, 0);
    camera.left = cx - (width * (0.5 + p.dx)) / scale;
    camera.right = camera.left + width / scale;
    camera.top = cy + (height * (0.5 + p.dy)) / scale;
    camera.bottom = camera.top - height / scale;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    shader.uniforms.px.value.set(scale / width, scale / height);
    shader.uniforms.inversePV.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    shader.uniforms.bounds.value.fromArray(zones[active].slice(1));
    shader.uniforms.fade.value = active && !edit ? 0.78 * clamp((p.zoom - 1) * 1.5, 0, 1) : 0;
  }
  function focus(index, id = null, instant = false) {
    active = zones[index] ? index : 0;
    focusedId = models[id] ? id : null;
    index = active;
    id = focusedId;
    goal.dx = goal.dy = 0;
    goal.zoom = 1;
    if (index || id) {
      let [, x1, z1, x2, z2] = zones[index];
      const { scale0, cx, cy, sin, cos, el, ce } = fit(goal);
      const sx = x2 - x1,
        sz = z2 - z1;
      const x = id ? models[id].position.x : (x1 + x2) / 2,
        z = id ? models[id].position.z : (z1 + z2) / 2;
      const tx = x * cos - z * sin,
        ty = -(x * sin + z * cos) * el + (id ? models[id].position.y + 0.54 : 0.59) * ce;
      const sw = Math.abs(sx * cos) + Math.abs(sz * sin),
        sh = (Math.abs(sz * cos) + Math.abs(sx * sin)) * el + 1.42 * ce;
      goal.zoom = id
        ? Math.max(goal.zoom, 2.42)
        : clamp((0.84 * Math.min(width / sw, height / sh)) / scale0, 1.35, 3.9);
      goal.dx = ((cx - tx) * scale0 * goal.zoom) / width;
      goal.dy = ((ty - cy) * scale0 * goal.zoom) / height;
    }
    if (instant) Object.assign(p, goal);
    redraw();
  }
  function setMode(opt) {
    if (opt.active !== undefined) {
      active = zones[opt.active] ? opt.active : 0;
      focusedId = null;
    }
    if (opt.selected !== undefined) selected = opt.selected;
    if (opt.edit !== undefined) {
      edit = opt.edit;
      posed = false;
      for (const model of cats) model.outer.visible = !edit;
    }
    if (opt.night !== undefined) goal.night = Number(opt.night);
    if (opt.drag !== undefined) {
      if (drag && !opt.drag) renderer.shadowMap.needsUpdate = true;
      drag = opt.drag;
    }
    if (opt.catsPaused !== undefined) catsPaused = opt.catsPaused;
    if (opt.tilt !== undefined) goal.tilt = opt.tilt;
    if (opt.yaw !== undefined) goal.yaw = opt.yaw;
    if (opt.reset) {
      goal.tilt = restTilt;
      goal.yaw = restYaw;
      active = 0;
    }
    if (opt.tilt !== undefined || opt.yaw !== undefined || opt.reset) focus(active);
    redraw();
  }
  function zoom(mult, x = width / 2, y = height / 2, instant = false) {
    const k = clamp(goal.zoom * mult, 0.73, 4.35) / goal.zoom;
    goal.dx = goal.dx * k + (x / width - 0.5) * (1 - k);
    goal.dy = goal.dy * k + (y / height - 0.5) * (1 - k);
    goal.zoom *= k;
    pan(0, 0, instant);
  }
  function pan(u, w, instant = true) {
    goal.dx = clamp(goal.dx + u / width, -0.46 * goal.zoom, 0.46 * goal.zoom);
    goal.dy = clamp(goal.dy + w / height, -0.47 * goal.zoom, 0.47 * goal.zoom);
    if (instant) Object.assign(p, goal);
    redraw();
  }
  const caster = new T.Raycaster();
  function ray(x, y) {
    caster.setFromCamera({ x: (x / width) * 2 - 1, y: 1 - (y / height) * 2 }, camera);
    return caster.ray;
  }
  function ground(x, y, h = 0) {
    return ray(x, y).intersectPlane(new T.Plane(v(0, 1, 0), -h), v());
  }
  function pick(x, y) {
    ray(x, y);
    return caster.intersectObjects(Object.values(models), true)[0]?.object.userData.did;
  }
  function locate(id, pos) {
    const b = models[id];
    if (b.position.x !== pos.x || b.position.z !== pos.z || b.position.y !== pos.y || b.rotation.y !== pos.yaw)
      floorDirty = true;
    b.position.set(pos.x, pos.y, pos.z);
    b.rotation.y = pos.yaw;
    spots[id].visible = pos.y < 0.01;
    spots[id].position.set(pos.x, 0.052, pos.z);
    if (!drag) renderer.shadowMap.needsUpdate = true;
    redraw();
  }
  // Sleep when idle, hidden or offscreen. Animated ornaments use a capped
  // cadence; direct interaction and camera transitions wake on the next frame.
  let frame = 0,
    timer = 0,
    disposed = false,
    visible = true;
  const keys = Object.keys(goal);
  const coolSky = new T.Color(0x9cb6ed),
    moon = new T.Color(0xa6c9ff);
  const canDraw = () => !disposed && visible && !document.hidden && !renderer.getContext().isContextLost();
  function redraw() {
    if (!canDraw() || frame) return;
    clearTimeout(timer);
    frame = requestAnimationFrame(draw);
  }
  function render(now) {
    const reduce = motion.matches;
    const elapsed = last ? Math.min(0.125, (now - last) * 0.001) : 0;
    const dt = Math.min(60, now - last);
    const f = reduce ? 1 : 1 - Math.exp(-dt / 104);
    last = now;
    let moving = false;
    for (const k of keys) {
      const diff = goal[k] - p[k];
      if (!reduce && Math.abs(diff) > 0.0001) {
        p[k] += diff * f;
        moving = true;
      } else p[k] = goal[k];
    }
    position();
    const n = p.night;
    hemi.intensity = 2.05 - 1.37 * n;
    hemi.color.set(0xfffafa).lerp(coolSky, n);
    sun.intensity = 1.87 - 1.42 * n;
    sun.color.set(0xfff2d9).lerp(moon, n);
    rim.intensity = 0.48 - 0.23 * n;
    lamps.forEach((l) => {
      l.intensity = 0.1 + n * (l.color.b > l.color.r ? 3.5 : 6.25);
    });
    const t = now * 0.001;
    const animate = !edit && !reduce;
    updateCats(animate && !catsPaused ? elapsed : 0);
    const current = models[selected];
    ring.visible = edit && !!current;
    if (ring.visible) {
      ring.position.set(current.position.x, 0.07, current.position.z);
      ring.scale.setScalar(current.userData.ringScale);
    }
    const centers = Object.create(null);
    let working = false;
    for (const d of devices) {
      const b = models[d.id];
      b.userData.setOnline(d.online);
      if (animate && d.online && d.working && b.userData.tick) {
        b.userData.tick(t);
        working = true;
      }
      centers[d.id] = projected(b.position.clone().add(v(0, b.userData.h * 0.87, 0)));
    }
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.render(post, flat);
    const roamingNow = !catsPaused && roaming.poses.some(Boolean);
    return { moving, animate: animate && (roamingNow || working), centers };
  }
  function draw(now) {
    frame = 0;
    if (!canDraw()) return;
    const result = render(now);
    onFrame(result.centers, p, scale, catMotion());
    if (result.moving) redraw();
    else if (result.animate && !disposed) timer = setTimeout(redraw, mobile ? 48 : 32);
  }
  function stop() {
    last = 0;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function visibility() {
    if (canDraw()) redraw();
    else stop();
  }
  function recover() {
    renderer.shadowMap.needsUpdate = true;
    redraw();
  }
  const sizeObserver = new ResizeObserver(resize);
  const screenObserver =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(([entry]) => {
          visible = entry.isIntersecting;
          visibility();
        })
      : null;
  function dispose() {
    if (disposed) return;
    disposed = true;
    stop();
    sizeObserver.disconnect();
    screenObserver?.disconnect();
    motion.removeEventListener?.('change', redraw);
    document.removeEventListener('visibilitychange', visibility);
    canvas.removeEventListener('webglcontextrestored', recover);
    const resources = new Set([target, depth, sun.shadow]);
    for (const root of [post, scene]) {
      root.traverse((o) => {
        if (!o.isMesh) return;
        if (o.isInstancedMesh) resources.add(o);
        resources.add(o.geometry);
        resources.add(o.material);
        if (o.material.map) resources.add(o.material.map);
      });
    }
    for (const resource of resources) resource.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }
  // Compile and render synchronously so unsupported devices can immediately
  // switch to the dashboard's fallback. Marker callbacks start after return.
  try {
    host.prepend(canvas);
    resize();
    render(performance.now());
    sizeObserver.observe(host);
    screenObserver?.observe(host);
    motion.addEventListener?.('change', redraw);
    document.addEventListener('visibilitychange', visibility);
    canvas.addEventListener('webglcontextrestored', recover);
  } catch (error) {
    stop();
    throw error;
  }
  function catMotion() {
    if (!roaming.poses.some(Boolean)) return 'unavailable';
    if (motion.matches) return 'reduced';
    return catsPaused ? 'paused' : 'running';
  }
  return { p, goal, focus, setMode, zoom, pan, ground, pick, models, locate, redraw, dispose, catMotion };
}
globalThis.NestScene = { makeScene, demoPlan, restYaw, restTilt };
