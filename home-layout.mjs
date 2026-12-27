import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import './public/home-plan.js';
import { checkPlan } from './scripts/home-scene/plan.mjs';

const vector = (row, n) => Array.isArray(row) && row.length === n && row.every(Number.isFinite);
function loadPlan(file) {
  if (!file) return null;
  try {
    if (statSync(file).size > 65536) throw Error();
    const { outline, zones, commands, slots, lights = [], blocked = [] } = JSON.parse(readFileSync(file, 'utf8'));
    checkPlan({ outline, zones, commands, lights });
    if (
      !Array.isArray(commands) ||
      zones.some((a) => a[0].length > 40) ||
      !slots ||
      typeof slots !== 'object' ||
      !Object.values(slots).every((a) => vector(a, 4)) ||
      !Array.isArray(blocked) ||
      !blocked.every((a) => vector(a, 4))
    )
      throw Error();
    return { outline, zones, commands, slots, lights, blocked };
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('无法加载家庭户型，使用示意户型。');
    return null;
  }
}

// Keep the private, read-only plan separate from each user's editable positions.
// A plan change must not let an old client write stale coordinates onto a new floor.
export function createHomeLayout(db, file, owner) {
  const plan = loadPlan(file);
  const scope = plan ? createHash('sha256').update(JSON.stringify(plan)).digest('hex') : 'example-v1';
  db.exec(`CREATE TABLE IF NOT EXISTS home_positions(
    device INTEGER REFERENCES devices ON DELETE CASCADE,
    plan TEXT NOT NULL, x REAL, z REAL, y REAL, yaw REAL,
    PRIMARY KEY(device,plan));
    CREATE TABLE IF NOT EXISTS home_revisions(
      uid INTEGER REFERENCES users ON DELETE CASCADE, plan TEXT, rev INTEGER NOT NULL,
      PRIMARY KEY(uid,plan));`);
  const version = db.prepare('SELECT rev FROM home_revisions WHERE uid=? AND plan=?');
  const bump = db.prepare('INSERT INTO home_revisions VALUES(?,?,1) ON CONFLICT(uid,plan) DO UPDATE SET rev=rev+1');
  const list = db.prepare(`SELECT p.device,p.x,p.z,p.y,p.yaw FROM home_positions p
    JOIN devices d ON p.device=d.id WHERE d.uid=? AND p.plan=?`);
  const upsert = db.prepare(`INSERT INTO home_positions(device,plan,x,z,y,yaw) VALUES(?,?,?,?,?,?)
    ON CONFLICT(device,plan) DO UPDATE SET x=excluded.x,z=excluded.z,y=excluded.y,yaw=excluded.yaw`);
  const reset = db.prepare('DELETE FROM home_positions WHERE device=? AND plan=?');
  const key = (uid) => (uid === owner ? scope : 'example-v1');
  const revision = (uid) => key(uid) + ':' + (version.get(uid, key(uid))?.rev ?? 0);
  function read(uid, devices) {
    const visible = new Set(devices.filter((d) => !d.hidden && d.service !== 'cloud_session').map((d) => d.id));
    return {
      revision: revision(uid),
      plan: uid === owner ? plan : null,
      positions: list.all(uid, key(uid)).filter((p) => visible.has(p.device)),
    };
  }
  function save(uid, request, devices, fail) {
    if (request.revision !== revision(uid)) fail(409, '布局已在另一端更新，请取消编辑并刷新后再试。');
    const changes = request.changes;
    if (!Array.isArray(changes) || !changes.length || changes.length > 200) fail(400, '请检查要修改的设备位置。');
    const allowed = new Set(devices.filter((d) => !d.hidden && d.service !== 'cloud_session').map((d) => d.id));
    for (const p of changes) {
      if (!allowed.delete(p?.device) || !(p.reset === true || NestPlan.position(uid === owner ? plan : null, p)))
        fail(400, '设备不可用、位置超出户型或设备重复。');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const { device, x, z, y, yaw, reset: remove } of changes) {
        if (remove === true) reset.run(device, key(uid));
        else upsert.run(device, key(uid), x, z, y, yaw);
      }
      bump.run(uid, key(uid));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return read(uid, devices);
  }
  return { read, save };
}
