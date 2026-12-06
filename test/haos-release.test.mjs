import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {once} from 'node:events';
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

test('HAOS delivery distinguishes a stale catalog, an older or stopped installation and stale web assets', async t => {
  const slug = 'local_nesthub_monitor';
  const webFiles = {
    'index.html': '<link rel="stylesheet" href="style.css"><script src="app.js"></script>',
    'style.css': 'body { color: black; }',
    'app.js': 'const version = "1.4.9";',
  };
  const expected = {...webFiles};
  const catalog = {slug, version: '1.4.8', version_latest: '1.4.8', installed: true, update_available: false, build: false};
  const installed = {slug, version: '1.4.8', version_latest: version, state: 'started'};
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({url: req.url, authorization: req.headers.authorization, method: req.method});
    const endpoint = req.url === '/supervisor/store/addons/' + slug ? catalog :
      req.url === '/supervisor/addons/' + slug + '/info' ? installed : null;
    if (endpoint) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({result: 'ok', data: endpoint}));
      return;
    }
    const asset = req.url === '/nesthub/' ? 'index.html' : req.url.slice('/nesthub/'.length);
    if (req.url.startsWith('/nesthub/') && Object.hasOwn(webFiles, asset)) res.end(webFiles[asset]);
    else res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const inputs = {version, supervisor: origin + '/supervisor/', supervisorToken: 'test-token'};
  const runtime = {...inputs, server: origin + '/nesthub/'};
  const dependencies = {...ready, loadWebFile: (sha, file) => {
    assert.equal(sha, revision);
    return expected[file];
  }};
  const check = () => checkHaosRelease(runtime, dependencies);

  await assert.rejects(check(), /更新目录最新版本为 1\.4\.8，预期 1\.4\.9/);
  catalog.version_latest = version;
  catalog.build = true;
  await assert.rejects(check(), /需要 build: false/);
  delete catalog.build;
  await assert.rejects(check(), /需要 build: false/);
  catalog.build = false;
  await assert.rejects(checkHaosRelease(inputs, dependencies), /尚未向已安装应用提供更新/);
  catalog.update_available = true;
  assert.equal((await checkHaosRelease(inputs, dependencies)).catalogVersion, version);

  await assert.rejects(check(), /已安装版本为 1\.4\.8，预期 1\.4\.9/);
  installed.version = version;
  catalog.version = version;
  catalog.update_available = false;
  installed.state = 'stopped';
  await assert.rejects(check(), /尚未运行/);
  installed.state = 'started';
  webFiles['app.js'] = 'const version = "1.4.8";';
  await assert.rejects(check(), /运行中栖家网页资源 app\.js 与目标发布标签不一致/);
  webFiles['app.js'] = expected['app.js'];
  assert.deepEqual(await check(), {
    tag: 'haos-v1.4.9', revision, image: image + ':' + version, digest, checkedSharedConfig: false,
    catalogVersion: version, installedVersion: version, checkedWebAssets: true,
  });
  assert.equal((await checkHaosRelease({version, server: runtime.server}, dependencies)).checkedWebAssets, true);
  assert.ok(requests.every(({url, authorization, method}) =>
    method === 'GET' && authorization === (url.startsWith('/supervisor/') ? 'Bearer test-token' : undefined)));
});
