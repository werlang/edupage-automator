/**
 * recorder.js — record every write the EduPage UI sends (fetch + XHR to ttdoc.js / maindbi.js).
 * Use it to learn an unknown payload: install, ask the operator to do the action once by hand,
 * then read window.__eduWatch.calls.
 *
 *   node tools/cdp/cdp.mjs --pre tools/cdp/snippets/recorder.js --expr '"recording"'
 *   … operator acts in the UI …
 *   node tools/cdp/cdp.mjs --expr 'window.__eduWatch.calls'
 *
 * `fetch` ops (reads) are skipped. Survives until the page reloads (then install again).
 */
(function () {
  if (window.__eduWatch) return;
  const W = window.__eduWatch = { calls: [], startedAt: new Date().toISOString() };
  const keep = (url, body, text, via) => {
    if (!/ttdoc\.js|maindbi\.js/.test(url)) return;
    let req = null; let res = null;
    try { req = JSON.parse(body); } catch (e) { req = body; }
    try { res = JSON.parse(text); } catch (e) { res = String(text).slice(0, 2000); }
    const desc = req && req.__args ? req.__args[2] : null;
    if (desc && desc.op === 'fetch') return;
    W.calls.push({
      at: new Date().toISOString(), via, url: url.split('?')[1], desc: desc || req,
      res: res && res.e ? { e: res.e, em: res.em } : (res && res.r ? { data: res.r.data, tables: (res.r.tables || []).map((t) => t.id) } : res)
    });
  };
  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const body = init && typeof init.body === 'string' ? init.body : null;
    const p = origFetch(input, init);
    p.then((r) => r.clone().text().then((t) => keep(url, body, t, 'fetch'))).catch(() => {});
    return p;
  };
  const open = XMLHttpRequest.prototype.open;
  const sendX = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, url) { this.__wurl = url; return open.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function (body) {
    const url = this.__wurl || '';
    this.addEventListener('loadend', () => keep(url, typeof body === 'string' ? body : null, this.responseText, 'xhr'));
    return sendX.apply(this, arguments);
  };
})();
