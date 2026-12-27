import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {checkAndroidUpdate} from './check-android-update.mjs';

const [server, publishedDir] = process.argv.slice(2);
assert.ok(server && publishedDir, 'Expected a local HAOS smoke server and its temporary release directory');
assert.equal(new URL(server).hostname, '127.0.0.1');
assert.deepEqual(await readdir(publishedDir), [], 'Smoke release directory must start empty');

const manifestName = 'android-update.json';
const oldApk = Buffer.from('HAOS smoke APK, previous version');
const newApk = Buffer.from('HAOS smoke APK, target version');
const manifestFor = (version, versionCode, apk) => ({
  version, versionCode, size: apk.length, sha256: createHash('sha256').update(apk).digest('hex'),
});
const previous = manifestFor('1.0.0', 1, oldApk);
const expected = manifestFor('1.0.1', 2, newApk);
const write = (dir, filename, content) => writeFile(join(dir, filename), content, {flag: 'wx'});
const buildDir = await mkdtemp(join(tmpdir(), 'nesthub-haos-apk-build-'));
try {
  await write(publishedDir, 'NestHub-1.0.0.apk', oldApk);
  await write(publishedDir, manifestName, JSON.stringify(previous));
  await write(buildDir, 'NestHub-1.0.1.apk', newApk);
  await write(buildDir, manifestName, JSON.stringify(expected));

  const api = server + '/api/';
  const login = await fetch(api + 'login', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({name: 'smoke', password: 'local-smoke-password'}),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(login.status, 200, 'HAOS smoke login failed');
  const {token} = await login.json();
  const request = async path => {
    const response = await fetch(api + path, {
      headers: {Authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(9000),
    });
    assert.equal(response.status, 200, 'Unexpected response for ' + path);
    return response.json();
  };

  assert.deepEqual(await request('android-update'), previous, 'HAOS must read the mounted release directory');
  const pendingName = '.android-update.pending';
  const stagedName = `.NestHub-1.0.1.apk.${expected.sha256.slice(0, 24)}.part`;
  await write(publishedDir, stagedName, newApk);
  await write(publishedDir, 'android-staged.json', JSON.stringify(expected));
  await write(publishedDir, pendingName, JSON.stringify(expected));
  assert.deepEqual(await request('android-update'), previous, 'Staging must preserve the active release');

  // Ignore unrelated device events when testing the APK-specific long poll.
  const waiting = request(`updates?after=${Number.MAX_SAFE_INTEGER}&androidVersionCode=${previous.versionCode}`);
  assert.equal(await Promise.race([waiting.then(() => false), delay(5900, true)]), true,
    'The old client should keep waiting while the APK is staged');
  await rename(join(publishedDir, stagedName), join(publishedDir, 'NestHub-1.0.1.apk'));
  assert.deepEqual(await request('android-update'), previous);
  await rename(join(publishedDir, pendingName), join(publishedDir, manifestName));
  assert.deepEqual((await waiting).androidUpdate, expected, 'The waiting client must receive the new release');
  assert.deepEqual(await checkAndroidUpdate({version: expected.version, server, token, buildDir}), expected);
  console.log('HAOS APK smoke passed for the mounted release directory, old-client push and verified download.');
} finally {
  await rm(buildDir, {recursive: true, force: true});
}
