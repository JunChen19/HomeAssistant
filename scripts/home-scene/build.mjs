import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const license = await readFile(new URL('./node_modules/three/LICENSE', import.meta.url), 'utf8');
const { outputFiles } = await build({
  write: false,
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: ['scene.mjs'],
  outfile: '../../public/vendor/home-scene.js',
  banner: { js: '/*! Three.js r180\n' + license.trim() + '\n*/' },
  platform: 'browser',
  target: 'es2020',
  format: 'iife',
  legalComments: 'none',
  minify: true,
  bundle: true,
});
// Three.js includes GLSL template literals with trailing whitespace.
for (const { path, text } of outputFiles) await writeFile(path, text.replace(/[ \t]+$/gm, ''));
