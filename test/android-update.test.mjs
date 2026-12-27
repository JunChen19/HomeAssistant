import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {checkAndroidUpdate, inspectMountedUpdate} from '../scripts/check-android-update.mjs';

const previous = {version: '1.4.11', versionCode: 17};
const target = {version: '1.4.12', versionCode: 18};
const apkBytes = Buffer.from('new Android APK fixture');

function saveRelease(directory, release, contents) {
  const manifest = {...release, size: contents.length, sha256: createHash('sha256').update(contents).digest('hex')};
  writeFileSync(join(directory, `NestHub-${release.version}.apk`), contents);
  const pendingManifest = join(directory, '.android-update.json.tmp');
  writeFileSync(pendingManifest, JSON.stringify(manifest));
  renameSync(pendingManifest, join(directory, 'android-update.json'));
  return manifest;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'nesthub-android-update-'));
  const buildDir = join(root, 'build'), publishedDir = join(root, 'published');
  mkdirSync(buildDir);
  mkdirSync(publishedDir);
  const expected = saveRelease(buildDir, target, apkBytes);
  const current = saveRelease(publishedDir, previous, Buffer.from('previous Android APK fixture'));
  return {root, buildDir, publishedDir, current, expected};
}

test('a local Android build passes the release gate only after the published manifest and APK match', async t => {
  const {root, buildDir, publishedDir, expected} = fixture();
  t.after(() => rmSync(root, {force: true, recursive: true}));
  const check = () => checkAndroidUpdate({version: target.version, buildDir, publishedDir});

  await assert.rejects(check(), /提供 1\.4\.11，预期 1\.4\.12/);
  await assert.rejects(checkAndroidUpdate({version: target.version, buildDir, publishedDir: buildDir}), /家庭服务器的更新目录/);
  const apk = join(publishedDir, `NestHub-${target.version}.apk`);
  const manifest = join(publishedDir, 'android-update.json');
  writeFileSync(apk, apkBytes);
  await assert.rejects(check(), /提供 1\.4\.11，预期 1\.4\.12/);
  writeFileSync(manifest, JSON.stringify({...expected, versionCode: previous.versionCode}));
  await assert.rejects(check(), /Android 版本号为 17，预期 18/);
  writeFileSync(manifest, JSON.stringify(expected));
  rmSync(apk);
  await assert.rejects(check(), {code: 'ENOENT'});
  writeFileSync(apk, Buffer.alloc(apkBytes.length));
  await assert.rejects(check(), /发布目录的安装包大小或 SHA-256/);
  writeFileSync(apk, apkBytes);
  assert.deepEqual(await check(), expected);
});

test('HAOS re-reads both the staged and active APK, rejecting changed data and unsafe filenames', async t => {
  const {root, publishedDir, expected, buildDir} = fixture();
  t.after(() => rmSync(root, {force: true, recursive: true}));
  const check = () => inspectMountedUpdate(publishedDir);
  const marker = join(publishedDir, 'android-staged.json');
  const apk = `NestHub-${target.version}.apk`;
  const temp = join(publishedDir, `.${apk}.${expected.sha256.slice(0, 24)}.part`);
  const activate = data => writeFileSync(join(publishedDir, 'android-update.json'), JSON.stringify(data));
  await assert.rejects(check(), {code:'ENOENT'});
  writeFileSync(marker, JSON.stringify({...expected, version:'../other'}));
  await assert.rejects(check(), /版本无效/);
  writeFileSync(marker, JSON.stringify(expected));
  if (process.platform !== 'win32') {
    symlinkSync(join(buildDir, apk), temp);
    await assert.rejects(check());
    rmSync(temp);
  }
  writeFileSync(temp, Buffer.alloc(apkBytes.length));
  await assert.rejects(check(), /SHA-256/);
  writeFileSync(temp, apkBytes);
  assert.deepEqual(await check(), {phase:'staged', ...expected});
  renameSync(temp, join(publishedDir, apk));
  activate({...expected, versionCode: previous.versionCode});
  await assert.rejects(check(), /版本号/);
  activate(expected);
  assert.deepEqual(await check(), {phase:'active', ...expected});
  writeFileSync(join(publishedDir, apk), Buffer.alloc(apkBytes.length));
  await assert.rejects(check(), /SHA-256/);
});

test('a published Android release wakes the authenticated phone listener and becomes downloadable without a restart', {timeout: 15000}, async t => {
  const {root, buildDir, publishedDir, current, expected} = fixture();
  const password = 'android-update-demo-password';
  const entrypoint = fileURLToPath(new URL('../server.mjs', import.meta.url));
  const child = spawn(process.execPath, [entrypoint], {
    env: {...process.env, NEST_HA_APP: '0', NEST_USER: 'demo', NEST_PASSWORD: password,
      PORT: '0', HUB_HOST: '127.0.0.1', DATA_DIR: join(root, 'data'), NEST_ANDROID_RELEASE_DIR: publishedDir},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    try { await closed; } finally { rmSync(root, {force: true, recursive: true}); }
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const lines = createInterface({input: child.stdout});
  let port;
  for await (const line of lines) {
    port = /^NestHub listening on (\d+)$/.exec(line)?.[1];
    if (port) break;
  }
  assert.ok(port, stderr || 'NestHub did not start');
  const server = `http://127.0.0.1:${port}`;
  const login = await fetch(server + '/api/login', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({name: 'demo', password})});
  assert.equal(login.status, 200);
  const {token} = await login.json();
  const request = (path, authenticated = true) => fetch(`${server}/api/${path}`, {
    headers: authenticated ? {Authorization: 'Bearer ' + token} : {}, signal: AbortSignal.timeout(8000),
  });
  const check = () => checkAndroidUpdate({version: target.version, buildDir, server, token});
  const download = ({versionCode, sha256}) => 'android-update/apk?' + new URLSearchParams({versionCode, sha256});

  const updateQuery = `updates?after=0&androidVersionCode=${previous.versionCode}`;
  assert.equal((await request(updateQuery, false)).status, 401);
  assert.equal((await request('updates?after=0&androidVersionCode=-1')).status, 400);
  assert.equal((await request('android-update', false)).status, 401);
  assert.equal((await request(download(current), false)).status, 401);
  assert.equal((await request(download(current))).status, 200);

  const pendingManifest = join(publishedDir, '.android-update.json.tmp');
  writeFileSync(join(publishedDir, `NestHub-${target.version}.apk`), apkBytes);
  writeFileSync(pendingManifest, JSON.stringify(expected));
  assert.deepEqual(await (await request('android-update')).json(), current);
  assert.equal((await request(download(expected))).status, 409);
  await assert.rejects(check(), /提供 1\.4\.11，预期 1\.4\.12/);

  let delivered = false;
  const pendingUpdate = request(updateQuery).then(response => {
    delivered = true;
    return response;
  });
  // Let the notification watcher check the directory with both files staged.
  await delay(2200);
  assert.equal(delivered, false, 'staging the APK and temporary manifest must keep the listener waiting');
  renameSync(pendingManifest, join(publishedDir, 'android-update.json'));
  const notification = await pendingUpdate;
  assert.equal(notification.status, 200);
  assert.deepEqual(await notification.json(), {events: [], androidUpdate: expected});
  assert.deepEqual(await (await request('android-update')).json(), expected);
  assert.equal((await request(download(current))).status, 409);
  assert.equal((await request(download(expected), false)).status, 401);
  assert.deepEqual(await check(), expected);

  const eventsDb = new DatabaseSync(join(root, 'data', 'nesthub.sqlite'));
  try {
    const uid = eventsDb.prepare('SELECT id FROM users WHERE name=?').get('demo').id;
    eventsDb.prepare('INSERT INTO events(uid,kind,title,message,time) VALUES(?,?,?,?,?)')
      .run(uid, 'alarm', '演示设备', '演示设备需要处理。', Date.now());
  } finally {
    eventsDb.close();
  }
  const legacy = await (await request('updates?after=0')).json();
  assert.equal(legacy.events.length, 1);
  assert.equal(legacy.androidUpdate, undefined);
  assert.deepEqual(await (await request(`updates?after=0&androidVersionCode=${target.versionCode}`)).json(), legacy);
  assert.deepEqual(await (await request(`updates?after=0&androidVersionCode=${target.versionCode + 1}`)).json(), legacy);
  assert.deepEqual(await (await request(updateQuery)).json(), {...legacy, androidUpdate: expected});

  writeFileSync(join(publishedDir, `NestHub-${target.version}.apk`), Buffer.alloc(apkBytes.length));
  await assert.rejects(check(), /下载接口的安装包大小或 SHA-256/);
  rmSync(join(publishedDir, `NestHub-${target.version}.apk`));
  assert.equal((await request('android-update')).status, 503);
  assert.deepEqual(await (await request(updateQuery)).json(), legacy);
});

test('the mobile release check requires the notification to match even when the APK is downloadable', async t => {
  const {root, buildDir, current, expected} = fixture();
  let pushed;
  const server = createServer((request, response) => {
    assert.equal(request.headers.authorization, 'Bearer demo-release-token');
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/api/android-update/apk') return response.end(apkBytes);
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/api/android-update') return response.end(JSON.stringify(expected));
    assert.equal(url.pathname, '/api/updates');
    assert.equal(url.searchParams.get('after'), String(Number.MAX_SAFE_INTEGER));
    assert.equal(url.searchParams.get('androidVersionCode'), String(previous.versionCode));
    response.end(JSON.stringify({events: [], androidUpdate: pushed}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    try { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
    finally { rmSync(root, {force: true, recursive: true}); }
  });
  const check = () => checkAndroidUpdate({
    version: target.version, buildDir, server: 'http://127.0.0.1:' + server.address().port, token: 'demo-release-token',
  });
  await assert.rejects(check(), /手机更新通知接口尚未提供目标版本/);
  pushed = current;
  await assert.rejects(check(), /手机更新通知接口与目标版本不符/);
  pushed = expected;
  assert.deepEqual(await check(), expected);
});
