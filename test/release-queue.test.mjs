import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openQueue, runRelease} from '../scripts/release-queue.mjs';

function candidate(patch) {
  const hex = patch.toString(16);
  return {version: '1.4.' + patch, versionCode: patch + 6, revision: hex.padStart(40, '0'), sha256: hex.padStart(64, '0')};
}

function installed({version, versionCode, sha256}) {
  return {busy: false, installed: version, config: version, android: version, versionCode, sha256};
}

function fixture(t) {
  const buildDir = mkdtempSync(join(tmpdir(), 'nesthub-queue-'));
  const connections = [];
  t.after(() => {
    for (const queue of connections) queue.close();
    rmSync(buildDir, {recursive: true, force: true});
  });
  function connect(ancestor = (older, newer) => older < newer) {
    const queue = openQueue(join(buildDir, 'queue.sqlite'), ancestor);
    connections.push(queue);
    return queue;
  }
  let live = installed(candidate(39));
  const writes = [];
  function publish(target, baseline) {
    writes.push([baseline.installed, target.version]);
    live = installed(target);
  }
  function run(queue, patch, hooks = {}, resume = false) {
    const target = candidate(patch);
    return runRelease(queue, {version: target.version, buildDir, resume}, {
      verify: () => target, inspect: () => live, publish,
      wait: () => assert.fail('Unexpected wait'), ...hooks,
    });
  }
  return {connect, run, publish, writes};
}

test('a running installation finishes, its waiting successor exits, and the newest release uses the actual baseline', async t => {
  const {connect, run, publish, writes} = fixture(t);
  const first = connect(), waiting = connect(), latest = connect();
  const result = await run(first, 40, {async publish(target, baseline) {
    const skipped = await run(waiting, 41, {wait() {
      assert.equal(latest.list().at(-1).version, '1.4.41');
      assert.equal(latest.enqueue(candidate(42)), 'pending');
    }});
    assert.equal(skipped, 'superseded');
    assert.deepEqual(latest.list().map(row => row.state), ['running', 'superseded', 'pending']);
    publish(target, baseline);
  }});
  assert.equal(result, 'done');
  assert.equal(await run(latest, 42), 'done');
  assert.equal(await run(waiting, 41), 'superseded');
  assert.equal(await run(first, 42), 'done');
  assert.deepEqual(writes, [['1.4.39', '1.4.40'], ['1.4.40', '1.4.42']]);
});

test('a busy home server delays publishing and the build is rechecked before taking over', async t => {
  const {connect, run, writes} = fixture(t);
  let busy = true;
  await assert.rejects(run(connect(), 42, {
    inspect: () => busy ? {busy} : installed(candidate(40)),
    wait() { assert.ok(busy); busy = false; },
    verify: () => busy ? candidate(42) : {...candidate(42), sha256: candidate(41).sha256},
  }));
  assert.equal(busy, false);
  assert.deepEqual(writes, []);
});

test('live versions prevent rollback, unfinished handoffs and duplicate installs even with an empty queue', async t => {
  const {connect, run, writes} = fixture(t);
  const queue = connect();
  for (const live of [installed(candidate(43)), {...installed(candidate(40)), config: '1.4.41'}]) {
    await assert.rejects(run(queue, 42, {inspect: () => live}));
  }
  assert.equal(await run(queue, 42, {inspect: () => installed(candidate(42))}), 'done');
  assert.deepEqual(writes, []);
});

test('a newer candidate arriving during the live check prevents a stale write', async t => {
  const {connect, run, writes} = fixture(t);
  const current = connect(), newer = connect();
  assert.equal(await run(current, 41, {inspect() {
    newer.enqueue(candidate(42));
    return installed(candidate(40));
  }}), 'superseded');
  assert.deepEqual(writes, []);
});

test('late arrivals, conflicting builds, divergent history and failed verification cannot displace a ready build', async t => {
  const {connect, run} = fixture(t);
  const queue = connect(), divergent = connect(() => false);
  const ready = candidate(41);
  assert.equal(queue.enqueue(ready), 'pending');
  assert.equal(queue.enqueue(ready), 'pending');
  assert.equal(queue.enqueue(candidate(9)), 'superseded');
  assert.throws(() => queue.enqueue({...ready, sha256: candidate(42).sha256}));
  assert.throws(() => queue.enqueue({...candidate(42), versionCode: ready.versionCode}));
  assert.throws(() => divergent.enqueue(candidate(42)));
  await assert.rejects(run(queue, 42, {verify() { throw Error('missing image'); }}), /missing image/);
  assert.deepEqual(queue.list().filter(row => row.state === 'pending').map(row => row.version), [ready.version]);
});

test('a failed installation stays blocked across connections until the same release resumes', async t => {
  const {connect, run, writes} = fixture(t);
  await assert.rejects(run(connect(), 40, {publish() { throw Error('connection lost'); }}), /connection lost/);
  const other = connect();
  assert.equal(other.enqueue(candidate(42)), 'pending');
  assert.deepEqual(other.list().map(row => row.state), ['blocked', 'pending']);
  assert.equal(await run(other, 40, {}, true), 'done');
  assert.equal(await run(other, 42), 'done');
  assert.deepEqual(writes, [['1.4.39', '1.4.40'], ['1.4.40', '1.4.42']]);
});

test('a successful command with a mismatched live APK digest cannot mark a release done', async t => {
  const {connect, run} = fixture(t);
  const queue = connect();
  let live = installed(candidate(40));
  await assert.rejects(run(queue, 42, {
    inspect: () => live,
    publish(target) { live = {...installed(target), sha256: candidate(40).sha256}; },
  }));
  assert.equal(queue.list()[0].state, 'blocked');
});

test('resume cannot register a new version, replace a waiting build or take over a live writer', async t => {
  const {connect, run, publish, writes} = fixture(t);
  const a = connect(), b = connect();
  a.enqueue(candidate(40));
  await assert.rejects(run(b, 42, {}, true), /resume/);
  await assert.rejects(run(b, 40, {}, true), /resume/);
  assert.deepEqual(a.list().map(row => row.state), ['pending']);
  await run(a, 40, {async publish(target, baseline) {
    await assert.rejects(run(b, 40, {}, true), /resume/);
    publish(target, baseline);
  }});
  assert.deepEqual(writes, [['1.4.39', '1.4.40']]);
});

test('reject out-of-order activation but allow a validated HAOS install to finish Android delivery', async t => {
  const {connect, run, publish, writes} = fixture(t);
  const queue = connect(), older = installed(candidate(40)), target = installed(candidate(42));
  for (const live of [{...target, installed: older.installed}, {...older, installed: target.installed}]) {
    await assert.rejects(run(queue, 42, {inspect: () => live}), /尚未完成交接/);
  }
  let live = {...older, config: target.config, installed: target.installed};
  await run(queue, 42, {inspect: () => live, publish(next, baseline) {
    assert.equal(baseline.android, older.android);
    publish(next, baseline);
    live = target;
  }});
  assert.equal(writes.length, 1);
});
