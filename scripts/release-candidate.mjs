import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {checkAndroidBuild} from './check-android-update.mjs';
import {checkHaosRelease} from './check-haos-release.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const commit = /^[0-9a-f]{40}$/;

function git(...args) {
  return execFileSync('git', args, {cwd: repo, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe']});
}

export function isAncestor(olderRevision, newerRevision, run = git) {
  if (!commit.test(olderRevision) || !commit.test(newerRevision)) throw Error('发布提交无效。');
  try {
    run('merge-base', '--is-ancestor', olderRevision, newerRevision);
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

export async function verifyCandidate({version, buildDir}, {run = git, inspectImage} = {}) {
  if (!buildDir) throw Error('请指定该版本独立的 --build-dir。');
  const {versionCode, sha256} = await checkAndroidBuild({version, buildDir});

  // Only annotated tags have a peeled ref. Read both in one remote snapshot.
  const refs = ['haos', 'android'].map(name => `refs/tags/${name}-v${version}^{}`);
  const tags = new Map(run('ls-remote', '--tags', 'origin', ...refs).trim().split('\n')
    .map(line => line.split('\t').reverse()));
  const revision = tags.get(refs[0]);
  if (!commit.test(revision) || revision !== tags.get(refs[1])) {
    throw Error('远端 HAOS 和 Android 需要指向同一提交的带说明标签。');
  }

  const xml = run('show', `${revision}:android/AndroidManifest.xml`);
  const root = xml.match(/<manifest\s[^>]*>/)?.[0];
  const attribute = name => root?.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`))?.[1];
  if (attribute('package') !== 'cn.nesthub.home' || attribute('android:versionName') !== version ||
      attribute('android:versionCode') !== String(versionCode)) {
    throw Error('发布提交的 Android 包名或版本与本地构建不符。');
  }
  await checkHaosRelease({version}, {
    lookupTag: () => revision,
    loadConfig: sha => run('show', `${sha}:config.yaml`),
    inspectImage,
  });
  return {version, versionCode, revision, sha256};
}
