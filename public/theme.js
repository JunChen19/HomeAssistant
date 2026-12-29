'use strict';
// Run before the first stylesheet so even the login screen starts in the saved mode.
globalThis.NestTheme = (() => {
  const key = 'nest.theme';
  const bridge = window.NestAndroid;
  const listeners = new Set();
  const bar = document.querySelector('meta[name="theme-color"]');
  let current;

  function apply(mode) {
    const next = mode === 'night' ? 'night' : 'day';
    if (current === next) return;
    current = next;
    document.documentElement.dataset.theme = current;
    bar.content = current === 'night' ? '#152823' : '#f4f7f4';
    for (const listener of listeners) listener(current);
  }

  function set(mode) {
    if (mode !== 'day' && mode !== 'night') return current;
    try {
      if (bridge) bridge.setTheme(mode);
      else localStorage.setItem(key, mode);
    } catch {
      // Storage may be unavailable in a restricted browser. Keep this page usable.
    }
    apply(mode);
    return current;
  }

  function subscribe(listener) {
    listener(current);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  let saved;
  try {
    saved = bridge ? bridge.getTheme() : localStorage.getItem(key);
  } catch {
    // Default to the original daytime appearance.
  }
  apply(saved);
  if (!bridge) window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) apply(event.newValue);
  });

  return { get: () => current, set, subscribe };
})();
