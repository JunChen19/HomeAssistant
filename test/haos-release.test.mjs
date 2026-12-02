import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {checkHaosRelease} from '../scripts/check-haos-release.mjs';

const version = '1.4.9';
const revision = 'a'.repeat(40);
const image = 'ghcr.io/example/homeassistant-haos';
const source = `version: "${version}"\nslug: nesthub_monitor\nimage: ${image}\narch:\n  - amd64\n`;
const config = {os: 'linux', architecture: 'amd64', config: {Labels: {
  'io.hass.arch': 'amd64', 'io.hass.type': 'app', 'io.hass.version': version,
  'org.opencontainers.image.version': version, 'org.opencontainers.image.revision': revision,
}}};
const digest = 'sha256:' + 'b'.repeat(64);
const ready = {
  lookupTag(tag) { assert.equal(tag, `haos-v${version}`); return revision; },
  loadConfig(sha) { assert.equal(sha, revision); return source; },
  inspectImage(name, tag) { assert.equal(name, image); assert.equal(tag, version); return {digest, config}; },
};

test('a local HAOS version bump fails verification until the remote publication tag and image exist', async () => {
  await assert.rejects(checkHaosRelease({version}, {...ready, lookupTag: () => undefined}), /缺少发布标签 haos-v1\.4\.9/);
  await assert.rejects(checkHaosRelease({version}, {...ready, loadConfig: () => source.replace(version, '1.4.8')}), /GHCR 镜像配置无效/);
  await assert.rejects(checkHaosRelease({version}, {...ready, inspectImage: () => { throw Error('GHCR 镜像无法匿名拉取'); }}), /无法匿名拉取/);
});

test('HAOS cannot advertise an image built for a different CPU or from another revision', async () => {
  await assert.rejects(checkHaosRelease({version}, {...ready,
    inspectImage: () => ({digest, config: {...config, architecture: 'arm64'}}),
  }), /linux\/amd64/);
  const mismatchedLabels = {...config.config.Labels, 'org.opencontainers.image.revision': 'c'.repeat(40)};
  await assert.rejects(checkHaosRelease({version}, {...ready,
    inspectImage: () => ({digest, config: {...config, config: {Labels: mismatchedLabels}}}),
  }), /版本或源码提交与远端发布标签不一致/);
});

test('a published HAOS image becomes ready for handoff only after the live add-on manifest is synchronized', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'nesthub-haos-release-'));
  t.after(() => rm(folder, {recursive: true, force: true}));
  const publishedConfig = join(folder, 'config.yaml');
  const check = () => checkHaosRelease({version, publishedConfig}, ready);

  await writeFile(publishedConfig, source.replace(version, '1.4.8'));
  await assert.rejects(check(), /清单仍提供 1\.4\.8，预期 1\.4\.9/);
  await writeFile(publishedConfig, source.replace(image, 'ghcr.io/example/other'));
  await assert.rejects(check(), /清单与发布标签的 config.yaml 不一致/);
  await writeFile(publishedConfig, source.replaceAll('\n', '\r\n'));
  assert.deepEqual(await check(), {tag: `haos-v${version}`, revision, image: `${image}:${version}`, digest, checkedSharedConfig: true});
});
