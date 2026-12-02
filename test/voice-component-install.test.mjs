import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {installVoiceComponent} from '../voice-component-install.mjs';

const source = [
  '../voice-component/', '../ha/custom_components/nesthub_voice/',
].map(path => fileURLToPath(new URL(path, import.meta.url))).find(existsSync);
assert.ok(source, 'voice integration payload must be present in repo and image tests');

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'nesthub-voice-install-'));
  t.after(() => rmSync(directory, {force: true, recursive: true}));
  const config = join(directory, 'configuration.yaml');
  const components = join(directory, 'custom_components');
  const target = join(components, 'nesthub_voice');
  writeFileSync(config, '# unchanged\n');
  return {directory, config, components, target};
}

test('HAOS installs the complete bundled integration and leaves HA configuration alone', t => {
  const {directory, config, target} = fixture(t);
  assert.equal(installVoiceComponent(join(directory, 'unmounted'), source), 'unavailable');
  assert.equal(installVoiceComponent(directory, source), 'installed');
  assert.equal(readFileSync(config, 'utf8'), '# unchanged\n');
  for (const name of [
    '__init__.py', 'client.py', 'config_flow.py', 'const.py', 'conversation.py',
    'manifest.json', 'strings.json', 'translations/en.json', 'translations/zh-Hans.json',
  ]) {
    assert.deepEqual(readFileSync(join(target, name)), readFileSync(join(source, name)), name);
  }
  assert.equal(JSON.parse(readFileSync(join(target, 'manifest.json'), 'utf8')).domain, 'nesthub_voice');
  assert.equal(existsSync(join(target, '__pycache__')), false);
  const cache = join(target, '__pycache__');
  mkdirSync(cache);
  writeFileSync(join(cache, 'client.cpython-314.pyc'), 'compiled file');
  assert.equal(installVoiceComponent(directory, source), 'unchanged');
  assert.equal(existsSync(join(cache, 'client.cpython-314.pyc')), true);
});

test('HAOS recognizes a matching manual installation and keeps modified files', t => {
  const {directory, target} = fixture(t);
  cpSync(source, target, {recursive: true});
  assert.equal(installVoiceComponent(directory, source), 'adopted');
  assert.equal(installVoiceComponent(directory, source), 'unchanged');

  const localFile = join(target, 'client.py');
  writeFileSync(localFile, '# local changes\n');
  assert.equal(installVoiceComponent(directory, source), 'conflict');
  assert.equal(readFileSync(localFile, 'utf8'), '# local changes\n');
});

test('HAOS recovers a moved managed bundle and upgrades its files as a unit', t => {
  const {directory, components, target} = fixture(t);
  assert.equal(installVoiceComponent(directory, source), 'installed');
  const backup = join(components, '.nesthub-voice-previous');
  renameSync(target, backup);

  const update = join(directory, 'test-update');
  cpSync(source, update, {recursive: true});
  const updatedCode = '# new version\n';
  writeFileSync(join(update, 'client.py'), updatedCode);
  assert.equal(installVoiceComponent(directory, update), 'upgraded');
  assert.equal(readFileSync(join(target, 'client.py'), 'utf8'), updatedCode);
  assert.equal(existsSync(backup), false);
  assert.equal(installVoiceComponent(directory, update), 'unchanged');
});

test('the HAOS image entrypoint starts the existing NestHub web server', {timeout: 10000}, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'nesthub-voice-boot-'));
  const entrypoint = fileURLToPath(new URL('../haos-entrypoint.mjs', import.meta.url));
  const server = spawn(process.execPath, [entrypoint], {
    env: {
      ...process.env,
      DATA_DIR: join(directory, 'nesthub-data'),
      HUB_HOST: '127.0.0.1',
      NEST_HA_APP: '0',
      NEST_USER: 'demo',
      NEST_PASSWORD: 'mock-demo-password',
      PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null && server.pid) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    rmSync(directory, {force: true, recursive: true});
  });
  let errors = '';
  server.stderr.setEncoding('utf8').on('data', chunk => errors += chunk);
  const port = await new Promise((resolve, reject) => {
    let output = '';
    server.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      const match = output.match(/NestHub listening on (\d+)/);
      if (match) resolve(Number(match[1]));
    });
    server.once('error', reject);
    server.once('exit', code => reject(new Error(`NestHub exited before it reported its port (${code}): ${errors}`)));
  });
  const page = await fetch(`http://127.0.0.1:${port}/`, {signal: AbortSignal.timeout(2000)});
  assert.equal(page.status, 200);
  assert.match(await page.text(), /栖家/);
});
