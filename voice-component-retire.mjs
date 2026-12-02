import {createHash} from 'node:crypto';
import {lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync} from 'node:fs';
import {join} from 'node:path';

const domain = 'nesthub_voice';
const marker = '.nesthub-voice.sha256';
const entriesUrl = 'http://supervisor/core/api/config/config_entries/entry';
const entryIdPattern = /^(?:[0-9A-HJKMNP-TV-Z]{26}|[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

function statIfPresent(path) {
  return lstatSync(path, {throwIfNoEntry: false});
}

function addHashes(directory, records, prefix = '') {
  // Match the installer used in HAOS 1.4.7. A normal Python cache is excluded.
  for (const name of readdirSync(directory).sort()) {
    if (!prefix && name === marker) continue;
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (name === '__pycache__' && stat.isDirectory() && readdirSync(path).every(entry =>
      entry.endsWith('.pyc') && lstatSync(join(path, entry)).isFile()
    )) continue;
    if (stat.isDirectory()) {
      records.push([prefix + name + '/', null]);
      if (!addHashes(path, records, prefix + name + '/')) return false;
    } else if (stat.isFile()) {
      records.push([prefix + name, createHash('sha256').update(readFileSync(path)).digest('hex')]);
    } else {
      return false;
    }
  }
  return true;
}

function isManaged(directory) {
  if (!statIfPresent(directory)?.isDirectory()) return false;
  const markerPath = join(directory, marker);
  const markerInfo = statIfPresent(markerPath);
  if (!markerInfo?.isFile() || markerInfo.size !== 65) return false;
  const expected = readFileSync(markerPath, 'utf8');
  if (!/^[a-f0-9]{64}\n$/.test(expected)) return false;
  const records = [];
  return addHashes(directory, records) &&
    createHash('sha256').update(JSON.stringify(records)).digest('hex') + '\n' === expected;
}

function componentState(components, target) {
  const root = statIfPresent(components);
  if (root && !root.isDirectory()) return 'conflict';
  if (!statIfPresent(target)) return 'absent';
  return isManaged(target) ? 'managed' : 'conflict';
}

export async function retireVoiceComponent({configRoot, token, fetchImpl = fetch, signal}) {
  if (!statIfPresent(configRoot)?.isDirectory() || !token) return 'unavailable';
  const components = join(configRoot, 'custom_components');
  const target = join(components, domain);
  if (componentState(components, target) === 'conflict') return 'conflict';

  const request = async (url, method) => {
    const timeout = AbortSignal.timeout(8000);
    return fetchImpl(url, {
      method,
      headers: {Authorization: 'Bearer ' + token, Accept: 'application/json'},
      redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  };
  const listEntries = async () => {
    const response = await request(entriesUrl + '?domain=' + domain, 'GET');
    if (!response.ok) return null;
    const entries = await response.json();
    if (!Array.isArray(entries) || entries.some(entry => typeof entry?.domain !== 'string')) return null;
    const matching = entries.filter(entry => entry.domain === domain);
    return matching.every(entry => typeof entry.entry_id === 'string' && entryIdPattern.test(entry.entry_id))
      ? [...new Set(matching.map(entry => entry.entry_id))]
      : null;
  };

  let entries;
  try {
    entries = await listEntries();
    if (!entries) return 'unavailable';
    if (componentState(components, target) === 'conflict') return 'conflict';
    for (const id of entries) {
      const response = await request(entriesUrl + '/' + id, 'DELETE');
      if (!response.ok) return 'unavailable';
    }
    const remaining = await listEntries();
    if (!remaining || remaining.length) return 'unavailable';
  } catch {
    return 'unavailable';
  }

  const state = componentState(components, target);
  if (state === 'absent') return entries.length ? 'entries_removed' : 'unchanged';
  if (state === 'conflict') return 'conflict';
  const backupDirectory = mkdtempSync(join(configRoot, '.nesthub-voice-retired-'));
  renameSync(target, join(backupDirectory, domain));
  return 'retired';
}
