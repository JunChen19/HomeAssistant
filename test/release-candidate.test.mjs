import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {isAncestor, verifyCandidate} from '../scripts/release-candidate.mjs';

const version = '1.4.42', versionCode = 48;
const revision = 'a'.repeat(40), other = 'b'.repeat(40);
const apk = Buffer.from('local test apk');
const sha256 = createHash('sha256').update(apk).digest('hex');
const image = 'ghcr.io/example/homeassistant-haos';

test('only a verified image, paired annotated tags and a matching APK can supersede a release', async t => {
  const buildDir = await mkdtemp(join(tmpdir(), 'nesthub-candidate-'));
  t.after(() => rm(buildDir, {recursive: true, force: true}));
  const file = join(buildDir, `NestHub-${version}.apk`);
  await writeFile(file, apk);
  await writeFile(join(buildDir, 'android-update.json'), JSON.stringify({version, versionCode, size: apk.length, sha256}));
  const haos = `${revision}\trefs/tags/haos-v${version}^{}`;
  const android = `${revision}\trefs/tags/android-v${version}^{}`;
  const xml = `<manifest package="cn.nesthub.home" android:versionCode="${versionCode}" android:versionName="${version}">`;
  const verify = ({tag = android, manifest = xml, source = revision} = {}) => verifyCandidate({version, buildDir}, {
    run(command, ...args) {
      if (command === 'ls-remote') {
        assert.deepEqual(args, ['--tags', 'origin', `refs/tags/haos-v${version}^{}`, `refs/tags/android-v${version}^{}`]);
        return haos + '\n' + tag + '\n';
      }
      assert.equal(command, 'show');
      if (args[0] === `${revision}:android/AndroidManifest.xml`) return manifest;
      assert.deepEqual(args, [`${revision}:config.yaml`]);
      return `version: "${version}"\nslug: nesthub_monitor\nimage: ${image}\n`;
    },
    inspectImage() {
      return {config: {os: 'linux', architecture: 'amd64', config: {Labels: {
        'io.hass.arch': 'amd64', 'io.hass.type': 'app', 'io.hass.version': version,
        'org.opencontainers.image.version': version, 'org.opencontainers.image.revision': source,
      }}}};
    },
  });
  assert.deepEqual(await verify(), {version, versionCode, revision, sha256});
  await assert.rejects(verifyCandidate({version}), /build-dir/);
  for (const tag of ['', android.replace('^{}', ''), android.replace(revision, other)]) {
    await assert.rejects(verify({tag}), /同一提交/);
  }
  for (const manifest of [xml.replace(version, '1.4.41'), xml.replace('48', '47'), xml.replace('home', 'other')]) {
    await assert.rejects(verify({manifest}), /包名或版本/);
  }
  await assert.rejects(verify({source: other}), /镜像的版本或源码提交/);
  await writeFile(file, Buffer.alloc(apk.length));
  await assert.rejects(verify(), /SHA-256/);
});

test('Git ancestry distinguishes divergent history from missing commits and command failures', () => {
  assert.ok(isAncestor(revision, other, (...args) => assert.deepEqual(args, ['merge-base', '--is-ancestor', revision, other])));
  const fail = status => () => { throw Object.assign(Error('git failed'), {status}); };
  assert.equal(isAncestor(revision, other, fail(1)), false);
  assert.throws(() => isAncestor(revision, other, fail(128)), /git failed/);
  assert.throws(() => isAncestor('HEAD', other, fail(1)), /提交无效/);
});
