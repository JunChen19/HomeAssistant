import {spawnSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {isAncestor, verifyCandidate} from './release-candidate.mjs';

function parts(version) {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(version))
    throw Error('安装版本无效。');
  return version.split('.').map(Number);
}

function compare(a, b) {
  const x = parts(a), y = parts(b);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

function sameBuild(a, b) {
  return ['version', 'versionCode', 'revision', 'sha256'].every(key => a[key] === b[key]);
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

// The database is local to the release host, shared by all worktrees. Never
// hold a SQLite transaction while waiting for an install or a network call.
export function openQueue(file, ancestor = isAncestor) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = 10000;
    CREATE TABLE IF NOT EXISTS releases (
      version TEXT PRIMARY KEY, versionCode INTEGER NOT NULL, revision TEXT NOT NULL,
      sha256 TEXT NOT NULL, state TEXT NOT NULL, owner INTEGER
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_writer ON releases ((1))
      WHERE state IN ('running','blocked');
    CREATE UNIQUE INDEX IF NOT EXISTS one_waiter ON releases ((1)) WHERE state = 'pending';
  `);
  const item = version => db.prepare('SELECT * FROM releases WHERE version=?').get(version);
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function enqueue(candidate, resume = false) {
    const {version, versionCode, revision, sha256} = candidate;
    parts(version);
    if (!Number.isSafeInteger(versionCode) || versionCode < 1 ||
        !/^[a-f0-9]{40}$/.test(revision) || !/^[a-f0-9]{64}$/.test(sha256)) throw Error('候选构建无效。');
    return atomic(() => {
      const previous = item(version);
      if (resume && !(previous?.state === 'blocked' ||
          (previous?.state === 'running' && !alive(previous.owner)))) {
        throw Error('resume 仅可接续已中断的同一版发布。');
      }
      if (previous) {
        if (!sameBuild(previous, candidate)) throw Error('同版本已有不同提交或安装包。');
        return previous.state;
      }
      const latest = db.prepare('SELECT * FROM releases ORDER BY versionCode DESC LIMIT 1').get();
      let state = 'pending';
      if (latest) {
        const newer = compare(version, latest.version) > 0;
        const [low, high] = newer ? [latest, candidate] : [candidate, latest];
        if (high.versionCode <= low.versionCode) throw Error('Android versionCode 未随安装版本递增。');
        if (!ancestor(low.revision, high.revision)) throw Error('新版未包含旧版提交，请先合并并验证。');
        if (!newer) state = 'superseded';
      }
      if (state === 'pending') db.exec("UPDATE releases SET state='superseded' WHERE state='pending'");
      db.prepare('INSERT INTO releases VALUES (?,?,?,?,?,NULL)').run(version, versionCode, revision, sha256, state);
      return state;
    });
  }

  // Check again under the write lock after the read-only server probe. A newer
  // candidate can replace this one up to the instant the writer takes over.
  function next(version, resume, claim = false) {
    return atomic(() => {
      const row = item(version);
      if (['superseded', 'done'].includes(row.state)) return row.state;
      const writer = db.prepare("SELECT * FROM releases WHERE state IN ('running','blocked')").get();
      if (writer) {
        if (writer.owner && alive(writer.owner)) {
          if (resume) throw Error('原发布进程仍在运行，不能接管。');
          return 'wait';
        }
        if (writer.version !== version) return 'blocked:' + writer.version;
        if (!resume) throw Error('上次发布中断，请核对家庭端和原发布进程后使用 resume 继续。');
      }
      if (!claim) return 'inspect';
      db.prepare("UPDATE releases SET state='running',owner=? WHERE version=?").run(process.pid, version);
      return 'claimed';
    });
  }

  function finish(version, state) {
    const result = db.prepare("UPDATE releases SET state=?,owner=NULL WHERE version=? AND state='running' AND owner=?")
      .run(state, version, process.pid);
    if (!result.changes) throw Error('当前进程已失去发布权。');
  }
  return {enqueue, next, finish, list: () => db.prepare('SELECT * FROM releases ORDER BY versionCode').all(),
    close: () => db.close()};
}

function atTarget(live, target) {
  if (live?.busy !== false || !Number.isSafeInteger(live.versionCode) || live.versionCode < 1 ||
      !/^[0-9a-f]{64}$/.test(live.sha256)) throw Error('家庭端状态不完整或仍在安装。');
  const versions = [live.installed, live.config, live.android];
  if (versions.some(v => compare(v, target.version) > 0)) throw Error('家庭端已有更高版本，禁止回退。');
  if (live.android === target.version) {
    if (live.versionCode !== target.versionCode || live.sha256 !== target.sha256)
      throw Error('已生效的同版本 APK 与候选构建冲突。');
  } else if (live.versionCode >= target.versionCode) throw Error('禁止覆盖更高或相同的 Android 版本号。');
  // A partial handoff can be resumed only if it belongs to this target.
  if (new Set(versions.filter(v => v !== target.version)).size > 1 ||
      compare(live.config, live.installed) < 0 || compare(live.installed, live.android) < 0)
    throw Error('前一版 HAOS 和 APK 尚未完成交接。');
  return versions.every(v => v === target.version);
}

export async function runRelease(queue, options, {verify = verifyCandidate, inspect, publish, wait = () => delay(5000)}) {
  const {version, resume = false} = options;
  const candidate = await verify(options);
  if (candidate.version !== version) throw Error('候选版本不符。');
  queue.enqueue(candidate, resume);
  let waited = false, warned;
  for (;;) {
    const action = queue.next(version, resume);
    if (action === 'done' || action === 'superseded') return action;
    if (action.startsWith('blocked:')) {
      if (warned !== action) console.error('前序发布 ' + action.slice(8) + ' 中断，请核对后用 resume 恢复。');
      warned = action;
      waited = true;
      await wait();
      continue;
    }
    if (action === 'wait') { waited = true; await wait(); continue; }
    const baseline = await inspect();
    if (baseline?.busy === true) { waited = true; await wait(); continue; }
    const installed = atTarget(baseline, candidate);
    if (waited && !sameBuild(candidate, await verify(options))) throw Error('排队期间构建发生变化。');
    if (queue.next(version, resume, true) !== 'claimed') continue;
    try {
      if (!installed) await publish(candidate, baseline);
      if (!atTarget(await inspect(), candidate)) throw Error('安装版本或分发清单未生效。');
    } catch (error) {
      queue.finish(version, 'blocked');
      throw error;
    }
    queue.finish(version, 'done');
    return 'done';
  }
}

// Private deployment adapters handle HA authentication and SMB. Only the
// calling process supplies a command. No commands or secrets enter the queue.
function driver(command, options) {
  function call(phase, extra = {}) {
    const result = spawnSync(command[0], [...command.slice(1), phase], {
      env: {...process.env, NEST_RELEASE_VERSION: options.version,
        NEST_RELEASE_BUILD_DIR: resolve(options.buildDir), ...extra},
      encoding: 'utf8', stdio: ['ignore', phase === 'inspect' ? 'pipe' : 'inherit', 'inherit'],
    });
    if (result.status !== 0) throw Error('家庭端 ' + phase + ' 执行失败，请核对实际状态。');
    if (phase === 'inspect') {
      try { return JSON.parse(result.stdout); }
      catch { throw Error('家庭端检查未返回有效 JSON。'); }
    }
  }
  return {inspect: () => call('inspect'), publish: (candidate, baseline) => call('publish', {
    NEST_RELEASE_TARGET: JSON.stringify(candidate), NEST_RELEASE_BASELINE: JSON.stringify(baseline),
  })};
}

async function main([action, ...args]) {
  const split = args.indexOf('--');
  const command = split === -1 ? [] : args.slice(split + 1);
  const {values} = parseArgs({args: split === -1 ? args : args.slice(0, split),
    options: {version: {type: 'string'}, 'build-dir': {type: 'string'}}});
  const options = {version: values.version, buildDir: values['build-dir'], resume: action === 'resume'};
  if (!['status', 'enqueue', 'run', 'resume'].includes(action) ||
      (action !== 'status' && (!options.version || !options.buildDir)) ||
      (['run', 'resume'].includes(action) !== Boolean(command.length)))
    throw Error('用法：status 或 enqueue|run|resume --version <版本> --build-dir <快照目录> [-- <家庭发布命令>]');
  const directory = join(homedir(), '.config', 'nesthub');
  mkdirSync(directory, {recursive: true, mode: 0o700});
  const queue = openQueue(join(directory, 'release-queue.sqlite'));
  try {
    if (action === 'status') return console.log(JSON.stringify(queue.list(), null, 2));
    const state = action === 'enqueue' ? queue.enqueue(await verifyCandidate(options))
      : await runRelease(queue, options, driver(command, options));
    console.log(options.version, state);
    if (state === 'superseded') process.exitCode = 20;
  } finally { queue.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077);
  main(process.argv.slice(2)).catch(error => {
    console.error('发布队列错误。' + error.message);
    process.exitCode = 1;
  });
}
