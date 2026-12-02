/** Assemble the unpacked Chrome extension from an allowlist of runtime files and the license. */
import { copyFile, mkdir, readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const output = new URL('build/chrome-extension/', root);
const packageFiles = [
  'LICENSE',
  'extension/background.js',
  'extension/edupage-bridge.mjs',
  'extension/sidepanel.css',
  'extension/sidepanel.html',
  'extension/sidepanel.mjs',
  'src/edupage-tools.browser.js'
];

await mkdir(new URL('extension/', output), { recursive: true });
await mkdir(new URL('src/', output), { recursive: true });
await Promise.all(packageFiles.map((path) => copyFile(new URL(path, root), new URL(path, output))));
await copyFile(new URL('extension/manifest.json', root), new URL('manifest.json', output));

const manifest = JSON.parse(await readFile(new URL('manifest.json', output), 'utf8'));
console.log('EduPage Automator ' + manifest.version + ' → ' + decodeURIComponent(output.pathname));
