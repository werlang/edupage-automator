#!/usr/bin/env node
/**
 * cdp.mjs — drive the operator's real, logged-in Chrome tab over the Chrome DevTools Protocol.
 *
 * No MCP, no Playwright, no new browser: it attaches to the Chrome the operator already uses
 * (remote debugging enabled in chrome://inspect/#remote-debugging), finds the EduPage editor tab,
 * runs JavaScript *inside that page* (same cookies, same __gsh) and prints the result as JSON.
 *
 * Usage (Node >= 22, no dependencies):
 *   node tools/cdp/cdp.mjs --list
 *   node tools/cdp/cdp.mjs --expr 'location.href'
 *   node tools/cdp/cdp.mjs --pre tools/cdp/snippets/accessor.js --expr 'window.__ttx.rows("subjects",["id","name"]).then(r => r.length)'
 *   node tools/cdp/cdp.mjs --pre src/edupage-tools.browser.js --wait 3000 --eval my-check.js
 *   node tools/cdp/cdp.mjs --attach filePrefs="csv/Formulário….csv" --wait 6000 --expr 'window.__eduTools.state.prefPlan.issues'
 *   node tools/cdp/cdp.mjs --expr '1' --shot /tmp/panel.png --clip panel
 *
 * Options
 *   --list                 list open pages and exit
 *   --tab <regex>          page to use (default: online\.php — the EduPage timetable editor)
 *   --pre <file>           evaluate this script first (repeatable, in order). Use it to inject
 *                          src/edupage-tools.browser.js or tools/cdp/snippets/*.js
 *   --attach id=path[,path]  put local files into <input type=file id=…> inside the panel's
 *                          shadow root (#edu-tools-host) and fire "change" (repeatable)
 *   --wait <ms>            sleep after --pre/--attach, before --expr/--eval (default 0)
 *   --expr '<js>'          expression to evaluate (promises are awaited)
 *   --eval <file>          same, read from a file (or "-" for stdin)
 *   --shot <out.png>       screenshot after evaluating
 *   --clip panel|x,y,w,h   crop the screenshot (panel = the tools panel's bounding box)
 *   --timeout <ms>         whole-run limit (default 60000)
 *
 * Endpoint discovery: $CDP_WS, else http://127.0.0.1:$CDP_PORT/json/version (Chrome started with
 * --remote-debugging-port), else the DevToolsActivePort file of the default Chrome profile.
 *
 * Exit codes: 0 ok · 1 page threw / API error · 2 cannot connect (see the printed hint).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--help') || !args.length) {
  const src = fs.readFileSync(new URL(import.meta.url), 'utf8');
  console.log(src.slice(src.indexOf('/**') + 3, src.indexOf('*/')).replace(/^ \* ?/gm, ''));
  process.exit(0);
}
const opt = { pre: [], attach: [], tab: 'online\\.php', wait: 0, timeout: 60000 };
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  const next = () => args[++i];
  if (a === '--list') opt.list = true;
  else if (a === '--tab') opt.tab = next();
  else if (a === '--pre') opt.pre.push(next());
  else if (a === '--attach') opt.attach.push(next());
  else if (a === '--wait') opt.wait = Number(next());
  else if (a === '--expr') opt.expr = next();
  else if (a === '--eval') opt.evalFile = next();
  else if (a === '--shot') opt.shot = next();
  else if (a === '--clip') opt.clip = next();
  else if (a === '--timeout') opt.timeout = Number(next());
  else { console.error('unknown option ' + a); process.exit(2); }
}

const HINT = [
  'Chrome did not answer. Check, in this order:',
  '  1. Chrome is open and remote debugging is enabled: chrome://inspect/#remote-debugging',
  '  2. Chrome shows an "Allow remote debugging?" prompt — ask the operator to click Allow',
  '     (it appears for each new connection and blocks until answered)',
  '  3. A modal dialog is open in the EduPage tab (alert/confirm) — ask the operator to close it',
  '  4. Your sandbox may block reading DevToolsActivePort — set CDP_WS=ws://127.0.0.1:<port>/devtools/browser/<id>'
].join('\n');

const killer = setTimeout(() => { console.error('TIMEOUT after ' + opt.timeout + ' ms\n' + HINT); process.exit(2); }, opt.timeout);

/** Find the browser WebSocket endpoint. */
async function endpoint() {
  if (process.env.CDP_WS) return process.env.CDP_WS;
  const port = process.env.CDP_PORT || '9222';
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) });
    if (r.ok) { const j = await r.json(); if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl; }
  } catch { /* fall through */ }
  const home = os.homedir();
  const candidates = [
    path.join(home, 'Library/Application Support/Google/Chrome/DevToolsActivePort'),
    path.join(home, '.config/google-chrome/DevToolsActivePort'),
    path.join(home, '.config/chromium/DevToolsActivePort'),
    path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/User Data/DevToolsActivePort')
  ];
  const denied = [];
  for (const f of candidates) {
    try {
      const [p, wsPath] = fs.readFileSync(f, 'utf8').split('\n');
      if (p && wsPath) return `ws://127.0.0.1:${p.trim()}${wsPath.trim()}`;
    } catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') denied.push(f); }
  }
  if (denied.length) {
    throw new Error('Permission denied reading ' + denied[0] + ' (agent sandbox).\n' +
      'Read it outside the sandbox (or ask the operator to run: cat "' + denied[0] + '") and export\n' +
      '  CDP_WS=ws://127.0.0.1:<line 1><line 2>');
  }
  throw new Error('no CDP endpoint found\n' + HINT);
}

if (typeof WebSocket === 'undefined') { console.error('Node >= 22 is required (global WebSocket).'); process.exit(2); }

let ws;
try {
  ws = new WebSocket(await endpoint());
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('WebSocket error\n' + HINT)); });
} catch (e) { console.error(e.message); process.exit(2); }

let seq = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) {
    const { resolve, reject } = pending.get(d.id);
    pending.delete(d.id);
    d.error ? reject(new Error(JSON.stringify(d.error))) : resolve(d.result);
  }
};
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});

const { targetInfos } = await send('Target.getTargets');
const pages = targetInfos.filter((t) => t.type === 'page');
if (opt.list) {
  pages.forEach((t) => console.log(t.targetId + '  ' + t.url.slice(0, 120) + '  | ' + t.title.slice(0, 50)));
  process.exit(0);
}
const re = new RegExp(opt.tab);
const tab = pages.find((t) => re.test(t.url));
if (!tab) { console.error('no open page matches /' + opt.tab + '/ — open the EduPage editor (timetable/online.php) first. Use --list.'); process.exit(2); }
const { sessionId } = await send('Target.attachToTarget', { targetId: tab.targetId, flatten: true });

/** Evaluate in the page; throws with the page's exception text. */
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error((d.exception && d.exception.description) || d.text || JSON.stringify(d));
  }
  return r.result.value;
}

try {
  for (const f of opt.pre) await evaluate(fs.readFileSync(f, 'utf8') + '\n;undefined');
  for (const spec of opt.attach) {
    const [id, list] = [spec.slice(0, spec.indexOf('=')), spec.slice(spec.indexOf('=') + 1)];
    const files = list.split(',').map((p) => ({ name: path.basename(p), b64: fs.readFileSync(p).toString('base64') }));
    await evaluate(`(() => {
      const host = document.getElementById('edu-tools-host');
      const input = host && host.shadowRoot.getElementById(${JSON.stringify(id)});
      if (!input) throw new Error('file input #${id} not found in the tools panel — inject src/edupage-tools.browser.js first');
      const dt = new DataTransfer();
      for (const f of ${JSON.stringify(files)}) dt.items.add(new File([Uint8Array.from(atob(f.b64), c => c.charCodeAt(0))], f.name, { type: 'text/csv' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change'));
      return true;
    })()`);
  }
  if (opt.wait) await new Promise((r) => setTimeout(r, opt.wait));
  let expr = opt.expr;
  if (opt.evalFile) expr = opt.evalFile === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(opt.evalFile, 'utf8');
  console.log('# ' + tab.url);
  if (expr) console.log(JSON.stringify(await evaluate(expr), null, 1));
  if (opt.shot) {
    let clip;
    if (opt.clip === 'panel') {
      const r = await evaluate(`(() => { const h = document.getElementById('edu-tools-host'); const p = h && h.shadowRoot.getElementById('panel'); if (!p) return null; const b = p.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
      if (r) clip = { ...r, scale: 1 };
    } else if (opt.clip) {
      const [x, y, width, height] = opt.clip.split(',').map(Number);
      clip = { x, y, width, height, scale: 1 };
    }
    const shot = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) }, sessionId);
    fs.writeFileSync(opt.shot, Buffer.from(shot.data, 'base64'));
    console.log('# screenshot ' + opt.shot);
  }
  await send('Target.detachFromTarget', { sessionId });
  clearTimeout(killer);
  process.exit(0);
} catch (e) {
  console.error('ERROR ' + e.message);
  process.exit(1);
}
