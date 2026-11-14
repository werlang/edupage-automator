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
 *   --status               show persistent connection status (does not connect to Chrome)
 *   --stop                 close the persistent connection and release consent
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
 * Commands reuse a background connection: approve Chrome once until 30 minutes idle, --stop, disconnect, or restart.
 * Endpoint discovery: $CDP_WS, else http://127.0.0.1:$CDP_PORT/json/version (Chrome started with
 * --remote-debugging-port), else the DevToolsActivePort file of the default Chrome profile.
 *
 * Exit codes: 0 ok · 1 page threw / API error · 2 cannot connect (see the printed hint).
 */
import fs from 'node:fs';
import path from 'node:path';
import { openConnection, readMessages } from './connection.mjs';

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
  if (a === '--status') opt.status = true;
  else if (a === '--stop') opt.stop = true;
  else if (a === '--list') opt.list = true;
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

let connection;
try {
  connection = await openConnection({ start: !opt.status && !opt.stop });
} catch (error) { console.error(error.message); process.exit(2); }
if (!connection) {
  console.log(JSON.stringify({ running: false, connected: false }));
  process.exit(0);
}

let seq = 0;
const pending = new Map();
/** Report transport loss promptly; never reconnect/replay a possibly executed page mutation. */
function fail(message) { console.error(message + '\n' + HINT); process.exit(2); }
connection.on('error', (error) => fail(error.message));
connection.on('close', () => fail('CDP relay disconnected. Command outcome may be unknown.'));
readMessages(connection, (response) => {
  if (opt.stop && response.fatal) { console.log('CDP connection stopped.'); process.exit(0); }
  if (response.fatal) { fail(response.fatal); return; }
  if (opt.status) { console.log(JSON.stringify(response)); process.exit(0); }
  if (!pending.has(response.id)) return;
  const { resolve, reject } = pending.get(response.id);
  pending.delete(response.id);
  response.error ? reject(new Error(JSON.stringify(response.error))) : resolve(response.result);
});
if (opt.status || opt.stop) {
  connection.write(JSON.stringify({ control: opt.stop ? 'stop' : 'status' }) + '\n');
  await new Promise(() => {});
}
/** Send once via the relay; IDs and target sessions remain private to this command. */
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  connection.write(JSON.stringify({ id, method, params, sessionId }) + '\n');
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
