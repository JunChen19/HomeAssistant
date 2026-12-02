import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {retireVoiceComponent} from '../voice-component-retire.mjs';

const marker = '.nesthub-voice.sha256';
const token = 'mock-supervisor-token';
const entriesUrl = 'http://supervisor/core/api/config/config_entries/entry';
const oldEntry = {domain: 'nesthub_voice', entry_id: '01ARZ3NDEKTSV4RRFFQ69G5FAV'};
const otherEntry = {domain: 'hue', entry_id: '11111111111111111111111111111111'};
const digest = value => createHash('sha256').update(value).digest('hex');

function fixture(t) {
  const configRoot = mkdtempSync(join(tmpdir(), 'nesthub-voice-retire-'));
  t.after(() => rmSync(configRoot, {force: true, recursive: true}));
  const config = join(configRoot, 'configuration.yaml');
  const components = join(configRoot, 'custom_components');
  const target = join(components, 'nesthub_voice');
  const other = join(components, 'other_integration');
  const source = '{"domain":"nesthub_voice","version":"0.1.0"}\n';
  const translation = '{"title":"示例语音"}\n';
  mkdirSync(join(target, 'translations'), {recursive: true});
  mkdirSync(other);
  mkdirSync(join(target, '__pycache__'));
  writeFileSync(config, '# unchanged\n');
  writeFileSync(join(target, '__pycache__', 'client.cpython-314.pyc'), 'compiled file');
  writeFileSync(join(target, 'manifest.json'), source);
  writeFileSync(join(target, 'translations', 'zh-Hans.json'), translation);
  writeFileSync(join(target, marker), digest(JSON.stringify([
    ['manifest.json', digest(source)], ['translations/', null], ['translations/zh-Hans.json', digest(translation)],
  ])) + '\n');
  return {configRoot, config, target, other, source, translation};
}

test('HAOS removes only the owned legacy entry and preserves its whole component in one hidden backup', async t => {
  const {configRoot, config, target, other, source, translation} = fixture(t);
  const calls = [];
  let entries = [oldEntry, otherEntry];
  const fetchImpl = async (url, init) => {
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer ' + token);
    calls.push([init.method, url]);
    if (init.method === 'GET') return Response.json(entries);
    assert.equal(url, entriesUrl + '/' + oldEntry.entry_id);
    assert.ok(existsSync(target), 'component is available while Core unloads it');
    entries = [otherEntry];
    return Response.json({require_restart: false});
  };

  assert.equal(await retireVoiceComponent({configRoot, token, fetchImpl}), 'retired');
  assert.deepEqual(calls, [
    ['GET', entriesUrl + '?domain=nesthub_voice'],
    ['DELETE', entriesUrl + '/' + oldEntry.entry_id],
    ['GET', entriesUrl + '?domain=nesthub_voice'],
  ]);
  assert.equal(readFileSync(config, 'utf8'), '# unchanged\n');
  assert.equal(existsSync(other), true);
  assert.equal(existsSync(target), false);
  const backups = readdirSync(configRoot).filter(name => name.startsWith('.nesthub-voice-retired-'));
  assert.equal(backups.length, 1);
  const saved = join(configRoot, backups[0], 'nesthub_voice');
  assert.equal(readFileSync(join(saved, 'manifest.json'), 'utf8'), source);
  assert.equal(readFileSync(join(saved, 'translations', 'zh-Hans.json'), 'utf8'), translation);
  assert.equal(existsSync(join(saved, '__pycache__', 'client.cpython-314.pyc')), true);
  assert.equal(await retireVoiceComponent({configRoot, token, fetchImpl}), 'unchanged');
  assert.equal(readdirSync(configRoot).filter(name => name.startsWith('.nesthub-voice-retired-')).length, 1);
});

test('manual modifications keep both the legacy component and its config entry', async t => {
  const {configRoot, target} = fixture(t);
  const manual = '# intentionally managed by the user\n';
  const customFile = join(target, 'client.py');
  writeFileSync(customFile, manual);
  const fetchImpl = async () => assert.fail('must not change the manually modified integration');
  assert.equal(await retireVoiceComponent({configRoot, token, fetchImpl}), 'conflict');
  assert.equal(readFileSync(customFile, 'utf8'), manual);
});

test('retirement leaves files in place when the Core API denies, fails, or does not confirm removal', async t => {
  const {configRoot, target, source} = fixture(t);
  for (const fetchImpl of [
    async () => Response.json({message: 'Unauthorized'}, {status: 401}),
    async () => { throw new Error('test connection refused'); },
    async (_url, init) => init.method === 'GET' ? Response.json([oldEntry]) : new Response(null, {status: 403}),
    async (_url, init) => init.method === 'GET' ? Response.json([oldEntry]) : Response.json({require_restart: false}),
    async (_url, init) => {
      assert.equal(init.method, 'GET');
      return Response.json([{...oldEntry, entry_id: '../other-integration'}]);
    },
  ]) {
    assert.equal(await retireVoiceComponent({configRoot, token, fetchImpl}), 'unavailable');
    assert.equal(readFileSync(join(target, 'manifest.json'), 'utf8'), source);
  }
});

test('the HAOS entrypoint still starts the existing NestHub web server', {timeout: 10000}, async t => {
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
