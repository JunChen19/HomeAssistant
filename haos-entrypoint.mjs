import {retireVoiceComponent} from './voice-component-retire.mjs';

await import('./server.mjs');

if (process.env.NEST_HA_APP === '1') {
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
