import {createHash} from 'node:crypto';
import {constants, createReadStream} from 'node:fs';
import {open, readFile, realpath} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const defaultBuildDir = fileURLToPath(new URL('../release/', import.meta.url));
const versionPattern = /^\d+\.\d+\.\d+$/;

async function manifest(directory, label) {
  try {
    return JSON.parse(await readFile(join(directory, 'android-update.json'), 'utf8'));
  } catch (error) {
    throw Error(label + '的更新清单无法读取或解析。', {cause: error});
  }
}

function matchManifest(actual, expected) {
  if (actual?.version !== expected.version) {
    throw Error(`发布目标提供 ${actual?.version ?? '未知版本'}，预期 ${expected.version}。`);
  }
  if (actual.versionCode !== expected.versionCode) {
    throw Error(`发布目标的 Android 版本号为 ${actual.versionCode ?? '未知'}，预期 ${expected.versionCode}。`);
  }
  if (actual.size !== expected.size || actual.sha256 !== expected.sha256) {
    throw Error('发布目标的安装包大小或 SHA-256 与本地发布清单不一致。');
  }
}

async function checkApk(stream, expected, label) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > expected.size) break;
    hash.update(chunk);
  }
  if (bytes !== expected.size || hash.digest('hex') !== expected.sha256) {
    throw Error(label + '的安装包大小或 SHA-256 与发布清单不一致。');
  }
}

function validate(expected) {
  if (typeof expected?.version !== 'string' || !versionPattern.test(expected.version) || expected.version.length > 32)
    throw Error('Android 版本无效。');
  if (!Number.isSafeInteger(expected.versionCode) || expected.versionCode <= 0 ||
      !Number.isSafeInteger(expected.size) || expected.size <= 0 || expected.size > 32 * 1024 * 1024 ||
      typeof expected.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expected.sha256)) {
    throw Error('本地构建的更新清单无效。');
  }
}

// The HAOS mount is read-only. Report the full digest for comparison with the
// separately signed local build. Never accept a path or a command from a manifest.
async function mountedFile(filename, limit, read) {
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > limit || before.size < 1) throw Error('文件无效。');
    const result = await read(file);
    const after = await file.stat();
    if (before.size !== after.size || before.ctimeMs !== after.ctimeMs) throw Error('校验期间文件有变化。');
    return result;
  } finally {
    await file.close();
  }
}

export async function inspectMountedUpdate(directory) {
  const read = name => mountedFile(join(directory, name), 4096, async file => JSON.parse(await file.readFile('utf8')));
  const expected = await read('android-staged.json');
  validate(expected);
  const {version, versionCode, size, sha256} = expected;
  const active = await read('android-update.json');
  validate(active);
  const staged = active.version !== version;
  if (staged && active.versionCode >= versionCode) throw Error('暂存版本未递增。');
  if (!staged) matchManifest(active, expected);
  const apk = `NestHub-${version}.apk`;
  const name = staged ? `.${apk}.${sha256.slice(0, 24)}.part` : apk;
  await mountedFile(join(directory, name), size, file =>
    checkApk(file.createReadStream({autoClose: false}), expected, '只读挂载'));
  matchManifest(await read('android-staged.json'), expected);
  matchManifest(await read('android-update.json'), active);
  return {phase: staged ? 'staged' : 'active', version, versionCode, size, sha256};
}

export async function checkAndroidBuild({version, buildDir}) {
  const expected = await manifest(buildDir, '本地构建');
  if (expected?.version !== version) throw Error(`本地构建为 ${expected?.version ?? '未知版本'}，预期 ${version}。`);
  validate(expected);
  await checkApk(createReadStream(join(buildDir, `NestHub-${version}.apk`)), expected, '本地构建');
  return expected;
}

export async function checkAndroidUpdate({version, buildDir = defaultBuildDir, publishedDir, server, token}) {
  if (!versionPattern.test(version) || Boolean(publishedDir) === Boolean(server)) {
    throw Error('请指定目标 --version，并选择 --published-dir 或 --server。');
  }
  const expected = await checkAndroidBuild({version, buildDir});
  const apk = `NestHub-${version}.apk`;

  if (publishedDir) {
    const [buildPath, publishedPath] = await Promise.all([realpath(buildDir), realpath(publishedDir)]);
    if (buildPath === publishedPath || (process.platform === 'win32' && buildPath.toLowerCase() === publishedPath.toLowerCase())) {
      throw Error('发布目录必须指向家庭服务器的更新目录。');
    }
    matchManifest(await manifest(publishedDir, '发布目录'), expected);
    await checkApk(createReadStream(join(publishedDir, apk)), expected, '发布目录');
  } else {
    if (!token) throw Error('请通过 NEST_ANDROID_UPDATE_TOKEN 提供已授权的栖家会话令牌。');
    const base = new URL(server);
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
      throw Error('栖家服务地址无效。');
    }
    const api = base.href.replace(/\/+$/, '') + '/api';
    const endpoint = api + '/android-update';
    const request = async (url, label) => {
      const response = await fetch(url, {headers: {Authorization: 'Bearer ' + token}, redirect: 'error', signal: AbortSignal.timeout(30000)});
      if (!response.ok) throw Error(`${label}返回 HTTP ${response.status}。`);
      return response;
    };
    const info = await request(endpoint, '更新清单接口');
    matchManifest(await info.json(), expected);
    const query = new URLSearchParams({versionCode: expected.versionCode, sha256: expected.sha256});
    const download = await request(endpoint + '/apk?' + query, '安装包下载接口');
    await checkApk(download.body, expected, '下载接口');
    if (expected.versionCode > 1) {
      const params = new URLSearchParams({
        after: String(Number.MAX_SAFE_INTEGER),
        androidVersionCode: String(expected.versionCode - 1),
      });
      const alerts = await request(api + '/updates?' + params, '手机更新通知接口');
      const {androidUpdate} = await alerts.json();
      if (!androidUpdate) throw Error('手机更新通知接口尚未提供目标版本。');
      try {
        matchManifest(androidUpdate, expected);
      } catch (error) {
        throw Error('手机更新通知接口与目标版本不符。' + error.message, {cause: error});
      }
    }
  }
  return expected;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const {values} = parseArgs({options: {
      version: {type: 'string'}, 'build-dir': {type: 'string'}, 'published-dir': {type: 'string'}, server: {type: 'string'},
      'inspect-mounted': {type: 'boolean'},
    }});
    if (values['inspect-mounted']) {
      if (!values['published-dir'] || Object.keys(values).length !== 2) throw Error('挂载核对仅接受 --published-dir。');
      const report = await inspectMountedUpdate(values['published-dir']);
      console.log('NestHub APK ' + JSON.stringify(report));
    } else {
      const release = await checkAndroidUpdate({version: values.version, buildDir: values['build-dir'],
        publishedDir: values['published-dir'], server: values.server, token: process.env.NEST_ANDROID_UPDATE_TOKEN});
      const checked = values.server && release.versionCode > 1 ? '发布清单、APK 大小、SHA-256 和手机更新通知' : '发布清单、APK 大小和 SHA-256';
      console.log(`Android ${release.version}（版本号 ${release.versionCode}）的${checked}验收通过。`);
    }
  } catch (error) {
    console.error('Android 更新验收失败。' + error.message);
    process.exitCode = 1;
  }
}
