/**
 * accessor.js — read/write helper for the EduPage ttdoc accessor, injected into the editor tab.
 *   node tools/cdp/cdp.mjs --pre tools/cdp/snippets/accessor.js --expr '<uses window.__ttx>'
 *
 * window.__ttx = {
 *   ttgpid, gsh,
 *   send(desc, ttgpid?)  -> response JSON; THROWS on {e:…} (fail closed)
 *   rows(table, fields)  -> data_rows of one table
 *   fetch(neededPart)    -> {table: rows}
 *   short(json)          -> compact response summary
 * }
 * Read-only by itself: only `send` with op add/update/remove writes. See docs/api-behavior.md.
 */
(function () {
  const ENDPOINT = '/timetable/app/server/ttdoc.js?__func=ttuidocDBIAccessor';
  const isHash = (v) => typeof v === 'string' && /^[a-f0-9]{6,32}$/i.test(v.trim());
  function findGsh() {
    if (window.__eduTools && window.__eduTools.state && window.__eduTools.state.gsh) return window.__eduTools.state.gsh;
    for (const ns of [window.EduPage, window.edupage, window.ASC, window.asc, window.ttdoc, window.g_data, window._tt]) {
      if (!ns || typeof ns !== 'object') continue;
      for (const k of ['gsh', 'gsechash', '__gsh', 'gshash']) if (isHash(ns[k])) return ns[k].trim();
    }
    for (const s of document.scripts) {
      const m = (s.textContent || '').match(/(?:__)?gsh["']?\s*[:=]\s*["']([a-f0-9]{6,32})["']/i);
      if (m) return m[1];
    }
    return null;
  }
  const ttgpid = new URLSearchParams(location.search).get('ttgpid');
  const gsh = findGsh();
  if (!ttgpid || !gsh) throw new Error('accessor: ttgpid=' + ttgpid + ' gsh=' + (gsh ? 'ok' : 'missing') + ' — is this the EduPage editor tab?');
  async function send(desc, doc) {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ __args: [null, Number(doc || ttgpid), desc], __gsh: gsh })
    });
    const json = await res.json();
    if (json.e) throw new Error('EduPage error ' + json.e + (json.em && json.em !== 'undefined' ? ' (' + json.em + ')' : '') + ' for ' + JSON.stringify(desc).slice(0, 200));
    return json;
  }
  async function fetchTables(neededPart) {
    const j = await send({ op: 'fetch', needed_part: neededPart, needed_combos: {} });
    const out = {};
    ((j.r && j.r.tables) || []).forEach((t) => { out[t.id] = t.data_rows || []; });
    return out;
  }
  async function rows(table, fields) {
    const np = {}; np[table] = fields;
    return (await fetchTables(np))[table] || [];
  }
  const short = (j) => ({ type: j.r && j.r.type, data: j.r && j.r.data, tables: ((j.r && j.r.tables) || []).map((t) => t.id + ':' + (t.data_rows || []).length) });
  window.__ttx = { ttgpid, gsh, send, rows, fetch: fetchTables, short };
})();
