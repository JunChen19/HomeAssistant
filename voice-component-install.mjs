import {createHash} from 'node:crypto';
import {
  chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync,
  rmSync, writeFileSync,
} from 'node:fs';
import {join} from 'node:path';

const component = 'nesthub_voice';
const marker = '.nesthub-voice.sha256';
const backupName = '.nesthub-voice-previous';

function statIfPresent(path) {
  return lstatSync(path, {throwIfNoEntry: false});
}

function readTree(directory, prefix = '') {
  const contents = [];
  const names = readdirSync(directory).sort();
  for (const name of names) {
    if (!prefix && name === marker) continue;
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (name === '__pycache__' && stat.isDirectory() && readdirSync(path).every(entry =>
      entry.endsWith('.pyc') && lstatSync(join(path, entry)).isFile()
    )) continue;
    if (stat.isDirectory()) {
      contents.push([prefix + name + '/', null]);
      const children = readTree(path, prefix + name + '/');
      if (children === null) return null;
      contents.push(...children);
    } else if (stat.isFile()) {
      contents.push([prefix + name, readFileSync(path)]);
    } else {
      return null;
    }
  }
  return contents;
}

function digest(contents) {
  const records = contents.map(([path, bytes]) => [
    path,
    bytes === null ? null : createHash('sha256').update(bytes).digest('hex'),
  ]);
  return createHash('sha256').update(JSON.stringify(records)).digest('hex') + '\n';
}

function inspect(path) {
  const info = statIfPresent(path);
  if (!info) return null;
  if (!info.isDirectory()) return {owned: false};
  const files = readTree(path);
  if (!files) return {owned: false};
  const hash = digest(files);
  const markerPath = join(path, marker);
  const markerInfo = statIfPresent(markerPath);
  return {
    hash,
    marked: Boolean(markerInfo),
    owned: Boolean(markerInfo?.isFile() && readFileSync(markerPath, 'utf8') === hash),
  };
}

export function installVoiceComponent(configRoot, source) {
  if (!statIfPresent(configRoot)?.isDirectory()) return 'unavailable';

  const files = statIfPresent(source)?.isDirectory() && readTree(source);
  if (!files || !files.some(([name, bytes]) => name === 'manifest.json' && bytes)) {
    throw new Error('Invalid bundled integration');
  }
  const hash = digest(files);
  const components = join(configRoot, 'custom_components');
  const root = statIfPresent(components);
  if (root && !root.isDirectory()) return 'conflict';
  if (!root) mkdirSync(components);

  const target = join(components, component);
  const backup = join(components, backupName);
  let previous = inspect(target);
  const interrupted = inspect(backup);
  if (interrupted) {
    if (!interrupted.owned || (previous && !previous.owned)) return 'conflict';
    if (previous) {
      rmSync(backup, {recursive: true});
    } else {
      renameSync(backup, target);
      previous = interrupted;
    }
  }

  if (previous?.owned && previous.hash === hash) return 'unchanged';
  if (previous && !previous.owned) {
    if (previous.marked || previous.hash !== hash) return 'conflict';
    writeFileSync(join(target, marker), hash, {flag: 'wx'});
    return 'adopted';
  }

  const staging = mkdtempSync(join(components, '.nesthub-voice-stage-'));
  try {
    for (const [name, bytes] of files) {
      const path = join(staging, name);
      if (bytes === null) mkdirSync(path);
      else writeFileSync(path, bytes, {flag: 'wx'});
    }
    writeFileSync(join(staging, marker), hash, {flag: 'wx'});
    // mkdtemp creates a private directory. Home Assistant must be able to read it.
    chmodSync(staging, 0o755);

    if (previous) renameSync(target, backup);
    try {
      renameSync(staging, target);
    } catch (error) {
      if (previous && !statIfPresent(target)) renameSync(backup, target);
      throw error;
    }
    if (previous) rmSync(backup, {recursive: true});
    return previous ? 'upgraded' : 'installed';
  } finally {
    rmSync(staging, {force: true, recursive: true});
  }
}
