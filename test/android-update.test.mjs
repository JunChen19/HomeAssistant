import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {checkAndroidUpdate} from '../scripts/check-android-update.mjs';

const previous = {version: '1.4.11', versionCode: 17};
const target = {version: '1.4.12', versionCode: 18};
const apkBytes = Buffer.from('new Android APK fixture');

function saveRelease(directory, release, contents) {
  const manifest = {...release, size: contents.length, sha256: createHash('sha256').update(contents).digest('hex')};
  writeFileSync(join(directory, `NestHub-${release.version}.apk`), contents);
  writeFileSync(join(directory, 'android-update.json'), JSON.stringify(manifest));
  return manifest;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'nesthub-android-update-'));
  const buildDir = join(root, 'build'), publishedDir = join(root, 'published');
  mkdirSync(buildDir);
  mkdirSync(publishedDir);
  const expected = saveRelease(buildDir, target, apkBytes);
  saveRelease(publishedDir, previous, Buffer.from('previous Android APK fixture'));
  return {root, buildDir, publishedDir, expected};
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

test('the phone update API switches from the old Android release to the new manifest and download without a restart', {timeout: 15000}, async t => {
  const {root, buildDir, publishedDir, expected} = fixture();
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
  const check = () => checkAndroidUpdate({version: target.version, buildDir, server, token});

  await assert.rejects(check(), /提供 1\.4\.11，预期 1\.4\.12/);
  saveRelease(publishedDir, target, apkBytes);
  assert.deepEqual(await check(), expected);
  writeFileSync(join(publishedDir, `NestHub-${target.version}.apk`), Buffer.alloc(apkBytes.length));
  await assert.rejects(check(), /下载接口的安装包大小或 SHA-256/);
});
