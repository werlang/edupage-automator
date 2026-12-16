/** Assemble the unpacked Chrome extension from an allowlist of runtime files and the license. */
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const output = new URL('build/chrome-extension/', root);
const packageFiles = [
  'LICENSE',
  'extension/background.js',
  'extension/edupage-bridge.mjs',
  'extension/sidepanel.css',
  'extension/sidepanel.html',
  'extension/sidepanel.mjs',
  'extension/trocaaula-bridge.js',
  'extension/executor.html',
  'extension/executor.mjs',
  'extension/executor.css',
  'src/edupage-tools.browser.js',
  'src/proposal/normalizer.mjs',
  'src/proposal/resolver.mjs',
  'src/proposal/executor.mjs'
];

/** Parse supported CLI flags without external dependencies. */
function parseFlags(args) {
  const flags = { dev: false, trocaaulaOrigin: null };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--dev') {
      flags.dev = true;
      continue;
    }
    if (arg.startsWith('--trocaaula-origin=')) {
      flags.trocaaulaOrigin = arg.slice('--trocaaula-origin='.length);
      continue;
    }
    if (arg === '--trocaaula-origin' && index + 1 < args.length) {
      flags.trocaaulaOrigin = args[index + 1];
      index += 1;
    }
  }
  return flags;
}

/** Normalize a custom TrocaAula origin into a host match origin, or throw when invalid. */
function normalizeOrigin(value) {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('invalid protocol');
    return url.origin;
  } catch {
    throw new Error('Origem TrocaAula inválida: ' + value);
  }
}

const flags = parseFlags(process.argv.slice(2));
await mkdir(new URL('extension/', output), { recursive: true });
await mkdir(new URL('src/proposal/', output), { recursive: true });
await Promise.all(packageFiles.map((path) => copyFile(new URL(path, root), new URL(path, output))));
await copyFile(new URL('extension/manifest.json', root), new URL('manifest.json', output));

const manifestPath = new URL('manifest.json', output);
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const hostPermissions = new Set(Array.isArray(manifest.host_permissions) ? manifest.host_permissions : []);
const contentScripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
const matches = new Set(Array.isArray(contentScripts[0]?.matches) ? contentScripts[0].matches : []);

/** Inject a TrocaAula origin into host permissions and /admin content script matches. */
function addTrocaAulaOrigin(origin) {
  if (!origin) return;
  hostPermissions.add(origin + '/*');
  matches.add(origin + '/admin*');
}

if (flags.dev) {
  addTrocaAulaOrigin('http://localhost');
  addTrocaAulaOrigin('http://127.0.0.1');
}
const customOrigin = normalizeOrigin(flags.trocaaulaOrigin);
if (customOrigin) addTrocaAulaOrigin(customOrigin);

manifest.host_permissions = [...hostPermissions];
if (contentScripts.length > 0) {
  contentScripts[0].matches = [...matches];
  manifest.content_scripts = contentScripts;
}
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

console.log('EduPage Automator ' + manifest.version + ' → ' + decodeURIComponent(output.pathname));
