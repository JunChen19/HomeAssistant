import {fileURLToPath} from 'node:url';
import {installVoiceComponent} from './voice-component-install.mjs';

const messages = {
  installed: 'installed. Restart Home Assistant to load the integration.',
  upgraded: 'updated. Restart Home Assistant to load the new version.',
  adopted: 'verified the existing installation.',
  unchanged: 'already installed.',
  unavailable: 'skipped because the Home Assistant configuration mount is unavailable.',
  conflict: 'kept the existing integration files because they differ from the managed copy.',
};

if (process.env.NEST_HA_APP === '1') {
  try {
    const source = fileURLToPath(new URL('./voice-component/', import.meta.url));
    const status = installVoiceComponent('/homeassistant', source);
    console.log(`NestHub Voice: ${messages[status]}`);
  } catch (error) {
    const code = error?.code ?? 'installation error';
    console.warn(`NestHub Voice: setup could not finish (${code}).`);
  }
}

await import('./server.mjs');
