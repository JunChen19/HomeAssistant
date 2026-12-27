import {retireVoiceComponent} from './voice-component-retire.mjs';
import {execFile} from 'node:child_process';
import {watchFile} from 'node:fs';
import {lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

await import('./server.mjs');

if (process.env.NEST_HA_APP === '1') {
  if (process.env.NEST_ANDROID_RELEASE_DIR) watchRelease(process.env.NEST_ANDROID_RELEASE_DIR);
  const messages = {
    retired: 'removed the old Home Assistant integration. Its files are preserved in a hidden backup.',
    entries_removed: 'removed the old Home Assistant integration entries.',
    unavailable: 'could not verify removal through Home Assistant. The existing files were kept.',
    conflict: 'found manually managed or modified integration files and left them unchanged.',
  };
  void retireVoiceComponent({configRoot: '/homeassistant', token: process.env.SUPERVISOR_TOKEN})
    .then(status => {
      if (status === 'unchanged') return;
      const log = status === 'unavailable' || status === 'conflict' ? console.warn : console.log;
      log(`NestHub Voice: ${messages[status]}`);
    })
    .catch(() => console.warn('NestHub Voice: removal could not finish. Check Home Assistant and the configuration mount.'));
}

// An optional staged manifest requests an independent readback on the HAOS
// host. This never changes the release or exposes a new HTTP endpoint.
function watchRelease(directory) {
  const marker = join(directory, 'android-staged.json');
  const script = fileURLToPath(new URL('./scripts/check-android-update.mjs', import.meta.url));
  let busy = false, pending = false;
  async function check() {
    if (busy) { pending = true; return; }
    busy = true;
    try {
      if (!(await lstat(marker).catch(() => null))?.isFile()) return;
      await new Promise(resolve => {
        execFile(process.execPath, [script, '--inspect-mounted', '--published-dir', directory],
          {env: {}, timeout: 30000, maxBuffer: 4096}, (error, stdout) => {
            if (error) console.warn('NestHub APK: mounted files could not be verified.');
            else console.log(stdout.trim());
            resolve();
          });
      });
    } finally {
      busy = false;
      if (pending) { pending = false; void check(); }
    }
  }
  for (const file of [marker, join(directory, 'android-update.json')])
    watchFile(file, {persistent: false, interval: 5000}, check);
  void check();
}
