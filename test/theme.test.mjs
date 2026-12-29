import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8');

function start({ storage, bridge } = {}) {
  const bar = {};
  const root = { dataset: {} };
  const handlers = {};
  const context = {
    document: {
      documentElement: root,
      querySelector: name => name === 'meta[name="theme-color"]' ? bar : null,
    },
    window: {
      NestAndroid: bridge,
      addEventListener(name, handler) { handlers[name] = handler; },
    },
    localStorage: storage,
  };
  runInNewContext(source, context);
  return { theme: context.NestTheme, bar, root, handlers };
}

test('the browser restores appearance before login and only persists valid choices', () => {
  const values = new Map([['nest.theme', 'unknown']]);
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const { theme, bar, root } = start({ storage });
  assert.equal(root.dataset.theme, 'day');
  assert.equal(bar.content, '#f4f7f4');
  assert.equal(theme.set('night'), 'night');
  assert.equal(root.dataset.theme, 'night');
  assert.equal(bar.content, '#152823');
  assert.equal(theme.set('invalid'), 'night');
  assert.deepEqual([...values], [['nest.theme', 'night']]);
  const reopened = start({ storage });
  assert.equal(reopened.theme.get(), 'night');
  reopened.theme.set('day');
  assert.equal(start({ storage }).root.dataset.theme, 'day');
});

test('mounted controls follow changes across tabs, disposed scenes stop receiving updates', () => {
  const { handlers, theme } = start();
  const updates = [];
  const dispose = theme.subscribe(mode => updates.push(mode));
  handlers.storage({ key: 'other', newValue: 'night' });
  handlers.storage({ key: 'nest.theme', newValue: 'night' });
  theme.set('night');
  assert.deepEqual(updates, ['day', 'night']);
  dispose();
  handlers.storage({ key: null, newValue: null });
  assert.equal(theme.get(), 'day');
  assert.equal(updates.length, 2);
});

test('denied web storage leaves both modes usable in memory', () => {
  const denied = () => { throw Error('Storage disabled'); };
  const { theme, root } = start({ storage: { getItem: denied, setItem: denied } });
  assert.equal(theme.get(), 'day');
  assert.equal(theme.set('night'), 'night');
  assert.equal(root.dataset.theme, 'night');
  assert.equal(theme.set('day'), 'day');
});

test('Android restores its own preference with WebView DOM storage disabled', () => {
  let value = 'night';
  const bridge = { getTheme: () => value, setTheme: next => { value = next; } };
  const { handlers, theme, root } = start({ bridge });
  assert.equal(handlers.storage, undefined);
  assert.equal(root.dataset.theme, 'night');
  theme.set('day');
  assert.equal(value, 'day');
  assert.equal(start({ bridge }).theme.get(), 'day');
  assert.equal(start({ bridge: {} }).theme.set('night'), 'night');
});
