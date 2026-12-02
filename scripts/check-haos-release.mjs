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

export async function checkHaosRelease({version, publishedConfig}, {
  lookupTag = remoteRevision, loadConfig = revision => git('show', `${revision}:config.yaml`), inspectImage = inspectGhcr,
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
  return {tag, revision, image: `${image}:${version}`, digest: publishedImage.digest, checkedSharedConfig: Boolean(publishedConfig)};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const {values} = parseArgs({options: {version: {type: 'string'}, 'published-config': {type: 'string'}}});
    const checked = await checkHaosRelease({version: values.version, publishedConfig: values['published-config']});
    console.log(`HAOS ${checked.tag} · ${checked.revision} · ${checked.image} · ${checked.digest}`);
    if (checked.checkedSharedConfig) console.log('家庭服务器清单与发布标签一致。');
  } catch (error) {
    console.error('HAOS 发布验收失败。' + error.message);
    process.exitCode = 1;
  }
}
