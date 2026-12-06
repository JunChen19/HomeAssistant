import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const repo = fileURLToPath(new URL('../', import.meta.url));
const digest = value => 'sha256:' + createHash('sha256').update(value).digest('hex');

function git(...args) {
  return execFileSync('git', args, {cwd: repo, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe']});
}

function remoteRevision(tag) {
  const ref = `refs/tags/${tag}`;
  const refs = new Map(git('ls-remote', '--tags', 'origin', ref, ref + '^{}').trim().split('\n')
    .map(line => line.split('\t').reverse()));
  return refs.get(ref + '^{}') ?? refs.get(ref);
}

function field(config, key) {
  const raw = config.match(new RegExp(`^${key}:[ \\t]*(.+)$`, 'm'))?.[1].trim();
  return raw?.replace(/^(?:"(.*)"|'(.*)')$/, '$1$2');
}

async function inspectGhcr(image, version) {
  const repository = image.slice('ghcr.io/'.length);
  async function get(url, headers = {}) {
    return fetch(url, {headers, signal: AbortSignal.timeout(20000)});
  }
  const scope = new URLSearchParams({service: 'ghcr.io', scope: `repository:${repository}:pull`});
  const auth = await get('https://ghcr.io/token?' + scope);
  if (!auth.ok) throw Error(`GHCR 拒绝匿名拉取 ${image}（HTTP ${auth.status}）。`);
  const {token} = await auth.json();
  if (typeof token !== 'string' || !token) throw Error('GHCR 未返回匿名拉取令牌。');
  const headers = {Authorization: 'Bearer ' + token};
  const base = `https://ghcr.io/v2/${repository}`;
  const manifest = await get(`${base}/manifests/${version}`, {...headers,
    Accept: 'application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json'});
  if (!manifest.ok) throw Error(`GHCR 镜像 ${image}:${version} 无法匿名拉取（HTTP ${manifest.status}）。`);
  const bytes = Buffer.from(await manifest.arrayBuffer());
  const configDigest = JSON.parse(bytes).config?.digest;
  if (!/^sha256:[a-f0-9]{64}$/.test(configDigest)) throw Error('GHCR 标签未指向单个可验证的镜像。');
  const config = await get(`${base}/blobs/${configDigest}`, headers);
  if (!config.ok) throw Error(`GHCR 镜像配置无法匿名拉取（HTTP ${config.status}）。`);
  const configBytes = Buffer.from(await config.arrayBuffer());
  if (digest(configBytes) !== configDigest) throw Error('GHCR 镜像配置的 SHA-256 不匹配。');
  return {digest: digest(bytes), config: JSON.parse(configBytes)};
}

function liveBase(value, label) {
  let base;
  try { base = new URL(value); } catch { throw Error(label + '地址无效。'); }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw Error(label + '地址无效。');
  }
  return base.href.replace(/\/+$/, '');
}

async function liveResponse(base, path, label, headers = {}) {
  let result;
  try {
    result = await fetch(base + path, {headers, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000)});
  } catch {
    throw Error(label + '无法访问。');
  }
  if (!result.ok) throw Error(`${label}返回 HTTP ${result.status}。`);
  return result;
}

async function supervisorInfo(base, path, label, token, slug) {
  const response = await liveResponse(base, path, label, {Authorization: 'Bearer ' + token});
  const payload = await response.json().catch(() => null);
  if (payload?.result !== 'ok' || payload.data?.slug !== slug) throw Error(label + '未返回正确的应用记录。');
  return payload.data;
}

async function checkWebAssets(server, revision, loadWebFile) {
  const base = liveBase(server, '栖家服务');
  const index = await loadWebFile(revision, 'index.html');
  const assets = [...String(index).matchAll(/(?:src|href)="([a-z0-9_/-]+\.(?:js|css))"/gi)]
    .map(match => match[1]);
  if (!assets.includes('app.js')) throw Error('发布标签的首页未引用 app.js。');

  await Promise.all(['index.html', ...new Set(assets)].map(async file => {
    const expected = file === 'index.html' ? index : await loadWebFile(revision, file);
    const label = `运行中栖家网页资源 ${file}`;
    const response = await liveResponse(base, file === 'index.html' ? '/' : '/' + file, label);
    if (digest(Buffer.from(await response.arrayBuffer())) !== digest(expected)) {
      throw Error(label + ' 与目标发布标签不一致。');
    }
  }));
}

export async function checkHaosRelease({version, publishedConfig, supervisor, supervisorToken, server}, {
  lookupTag = remoteRevision, loadConfig = revision => git('show', `${revision}:config.yaml`), inspectImage = inspectGhcr,
  loadWebFile = (revision, file) => git('show', `${revision}:public/${file}`),
} = {}) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('请指定目标 --version。');
  const tag = `haos-v${version}`;
  const revision = await lookupTag(tag);
  if (!/^[a-f0-9]{40}$/.test(revision)) throw Error(`远端缺少发布标签 ${tag}。`);
  const source = (await loadConfig(revision)).replaceAll('\r\n', '\n');
  const image = field(source, 'image');
  const slug = field(source, 'slug');
  if (field(source, 'version') !== version || slug !== 'nesthub_monitor' ||
      !/^ghcr\.io\/[a-z0-9_-]+\/[a-z0-9_-]+$/.test(image)) {
    throw Error(`发布标签 ${tag} 的版本、应用标识或 GHCR 镜像配置无效。`);
  }

  const publishedImage = await inspectImage(image, version);
  const {os, architecture, config} = publishedImage.config;
  const labels = config?.Labels ?? {};
  if (os !== 'linux' || architecture !== 'amd64' || labels['io.hass.arch'] !== 'amd64' || labels['io.hass.type'] !== 'app') {
    throw Error('GHCR 镜像不符合 HAOS linux/amd64 应用要求。');
  }
  if (labels['io.hass.version'] !== version || labels['org.opencontainers.image.version'] !== version ||
      labels['org.opencontainers.image.revision'] !== revision) {
    throw Error('GHCR 镜像的版本或源码提交与远端发布标签不一致。');
  }
  if (publishedConfig) {
    const shared = (await readFile(publishedConfig, 'utf8')).replaceAll('\r\n', '\n');
    if (field(shared, 'version') !== version) {
      throw Error(`家庭服务器清单仍提供 ${field(shared, 'version') ?? '未知版本'}，预期 ${version}。`);
    }
    if (digest(shared) !== digest(source)) throw Error('家庭服务器清单与发布标签的 config.yaml 不一致。');
  }
  const result = {tag, revision, image: `${image}:${version}`, digest: publishedImage.digest, checkedSharedConfig: Boolean(publishedConfig)};
  if (supervisor) {
    if (!supervisorToken) throw Error('请通过 SUPERVISOR_TOKEN 提供已授权的 Supervisor 令牌。');
    const base = liveBase(supervisor, 'Supervisor');
    const app = 'local_' + slug;
    const catalog = await supervisorInfo(base, '/store/addons/' + app, 'Supervisor 更新目录', supervisorToken, app);
    if (catalog.version_latest !== version) {
      throw Error(`Supervisor 更新目录最新版本为 ${catalog.version_latest ?? '未知'}，预期 ${version}。`);
    }
    if (catalog.build !== false || catalog.available === false) {
      throw Error('Supervisor 更新目录未提供可安装的预构建镜像（需要 build: false）。');
    }
    if (catalog.installed === true && catalog.version !== version && catalog.update_available !== true) {
      throw Error('Supervisor 已识别目标版本，但尚未向已安装应用提供更新。');
    }
    result.catalogVersion = catalog.version_latest;
    if (server) {
      const installed = await supervisorInfo(base, `/addons/${app}/info`, 'Supervisor 已安装应用', supervisorToken, app);
      if (installed.version !== version) {
        throw Error(`Supervisor 已安装版本为 ${installed.version ?? '未知'}，预期 ${version}。`);
      }
      if (installed.state !== 'started') throw Error('Supervisor 显示目标应用尚未运行。');
      result.installedVersion = installed.version;
    }
  }
  if (server) {
    await checkWebAssets(server, revision, loadWebFile);
    result.checkedWebAssets = true;
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const {values} = parseArgs({options: {
      version: {type: 'string'}, 'published-config': {type: 'string'},
      supervisor: {type: 'string'}, server: {type: 'string'},
    }});
    const checked = await checkHaosRelease({
      version: values.version, publishedConfig: values['published-config'],
      supervisor: values.supervisor, supervisorToken: process.env.SUPERVISOR_TOKEN, server: values.server,
    });
    console.log(`HAOS ${checked.tag} · ${checked.revision} · ${checked.image} · ${checked.digest}`);
    if (checked.checkedSharedConfig) console.log('家庭服务器清单与发布标签一致。');
    if (checked.catalogVersion) console.log(`Supervisor 更新目录提供 ${checked.catalogVersion}（build: false）。`);
    if (checked.installedVersion) console.log(`Supervisor 已安装并运行 ${checked.installedVersion}。`);
    if (checked.checkedWebAssets) console.log('运行中的栖家网页内容与发布标签一致。');
  } catch (error) {
    console.error('HAOS 发布验收失败。' + error.message);
    process.exitCode = 1;
  }
}
