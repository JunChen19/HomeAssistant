import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

test('Android keeps the active WebView on rotation and resizes for the keyboard', () => {
  const manifest = readFileSync(new URL('./AndroidManifest.xml', import.meta.url), 'utf8');
  const activity = manifest.match(/<activity\b[^>]*\bandroid:name="\.Main"[^>]*>/)?.[0];
  assert.ok(activity, 'Missing Main activity');
  const changes = activity.match(/\bandroid:configChanges="([^"]*)"/)?.[1].split('|') ?? [];
  for (const change of ['orientation', 'screenSize', 'smallestScreenSize', 'screenLayout']) {
    assert.ok(changes.includes(change), `Main should handle ${change} without recreation`);
  }
  assert.doesNotMatch(activity, /\bandroid:screenOrientation="(?:portrait|landscape|locked|nosensor)"/i);
  assert.match(activity, /\bandroid:windowSoftInputMode="[^"]*adjustResize/);
});
