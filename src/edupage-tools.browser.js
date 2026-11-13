/**
 * EduPage tools — paste-in-console panel
 * =====================================
 *
 * Usage
 * -----
 * 1. Open the timetable editor logged in:
 *      https://<school>.edupage.org/timetable/online.php?ttgpid=<ID>
 * 2. Paste this whole file into the DevTools console. A panel opens bottom-right.
 * 3. Console API: __eduTools.status() / .refresh() / .reportJson()
 *
 * Layout: one tab per tool (Professores). Each tab is numbers → one primary action;
 * lists and warnings are collapsed; confirmations and messages live in the footer.
 *
 * Tools
 * -----
 * 1. Professores disponíveis: sets `teachers.timeoff` to `[[["1"]]]` (available in every
 *    period) for every teacher that has a blocked slot.
 *
 * Safety (AGENTS.md §2)
 * ---------------------
 * - Nothing is written until the operator clicks the in-panel confirm button. The panel never
 *   uses window.confirm/prompt (EduPage blocks them).
 * - Before writing, the before-state of every touched row is kept in memory and downloaded as
 *   `audit-teachers-timeoff-before-*.json`. "Desfazer" restores it.
 * - After writing, rows are re-fetched and every touched teacher is verified: `timeoff` fully
 *   available and every other field unchanged. A success envelope is never trusted alone
 *   (docs/api-behavior.md §1).
 * - Fails closed on any API error (`5096273150` document closed, `2500673596` session).
 * - `__gsh` and cookies are never written to the audit file.
 *
 * Wire behavior used here is proven in docs/api-behavior.md (§3 merge, §7 teachers, §8 timeoff).
 * See docs/edupage-api.md for the accessor and document identifier.
 */

(function () {
  'use strict';

  const VERSION = '1.0.1';
  const ENDPOINT = '/timetable/app/server/ttdoc.js?__func=ttuidocDBIAccessor';
  /** Fields re-read to prove that only `timeoff` changed. */
  const TEACHER_FIELDS = ['id', 'firstname', 'lastname', 'name', 'short', 'color', 'timeoff',
    'constraints', 'customfields', 'edupageid', 'classids', 'bell'];
  const ALL_AVAILABLE = [[['1']]];
  const CHUNK = 50;

  if (window.__eduTools) {
    if (window.__eduTools.version === VERSION) {
      console.warn('[edu-tools] already installed', VERSION);
      return;
    }
    const old = document.getElementById('edu-tools-host');
    if (old) old.remove();
  }

  const S = {
    ttgpid: null,
    gsh: null,
    docName: '',
    teachers: [],
    loading: false,
    busy: false,
    confirm: null,
    message: null,
    backup: null,
    audit: [],
    tab: 'teachers'
  };

  // ---------------------------------------------------------------- page context

  /** Read ttgpid from the URL or EduPage globals. */
  function getTtgpid() {
    const fromUrl = new URLSearchParams(window.location.search).get('ttgpid');
    if (fromUrl) return String(fromUrl);
    const fromWin = window.EduPage && (window.EduPage.ttgpid || window.EduPage.documentId);
    return fromWin ? String(fromWin) : null;
  }

  /** Find the `__gsh` security hash in EduPage namespaces, inline scripts or sessionStorage. */
  function findGsh() {
    const isHash = function (v) { return typeof v === 'string' && /^[a-f0-9]{6,32}$/i.test(v.trim()); };
    const spaces = [window.EduPage, window.edupage, window.ASC, window.asc, window.ttdoc, window.g_data, window._tt];
    for (let i = 0; i < spaces.length; i += 1) {
      const ns = spaces[i];
      if (!ns || typeof ns !== 'object') continue;
      const keys = ['gsh', 'gsechash', '__gsh', 'gshash'];
      for (let j = 0; j < keys.length; j += 1) if (isHash(ns[keys[j]])) return ns[keys[j]].trim();
    }
    const scripts = document.scripts;
    for (let i = 0; i < scripts.length; i += 1) {
      const m = (scripts[i].textContent || '').match(/(?:__)?gsh["']?\s*[:=]\s*["']([a-f0-9]{6,32})["']/i);
      if (m) return m[1];
    }
    try {
      const stored = sessionStorage.getItem('edupage_gsh');
      if (isHash(stored)) return stored.trim();
    } catch (e) { /* ignore */ }
    return null;
  }

  // ---------------------------------------------------------------- transport

  /**
   * Error text for a ttdoc response, or null on success. The code lives in `e`;
   * `em` is often the literal string "undefined".
   * @param {object|null} json
   * @returns {string|null}
   */
  function apiError(json) {
    if (!json) return 'resposta vazia';
    if (!json.e) return null;
    const code = String(json.e);
    if (/5096273150/.test(code)) return 'o documento foi fechado (5096273150). Recarregue a página.';
    if (/2500673596/.test(code)) return 'sessão expirada (2500673596). Faça login de novo.';
    return code + (json.em && json.em !== 'undefined' ? ' (' + json.em + ')' : '');
  }

  /**
   * POST one descriptor to the accessor. Throws on HTTP or API error (fail closed).
   * @param {object} desc op descriptor (`__args[2]`)
   * @returns {Promise<object>} parsed response
   */
  async function send(desc) {
    if (!S.gsh) throw new Error('__gsh não encontrado');
    const res = await window.fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ __args: [null, Number(S.ttgpid), desc], __gsh: S.gsh })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    const err = apiError(json);
    if (err) throw new Error(err);
    return json;
  }

  /**
   * Fetch several tables at once.
   * @param {object} neededPart {table: fields[]}
   * @returns {Promise<object>} {table: rows[]}
   */
  async function fetchTables(neededPart) {
    const json = await send({ op: 'fetch', needed_part: neededPart, needed_combos: {} });
    const out = {};
    ((json.r && json.r.tables) || []).forEach(function (t) { out[t.id] = t.data_rows || []; });
    return out;
  }

  // ---------------------------------------------------------------- timeoff logic

  /** True when every slot of a timeoff value is available ("1"). */
  function isAllAvailable(timeoff) {
    if (!Array.isArray(timeoff) || !timeoff.length) return false;
    return timeoff.every(function (w) {
      return Array.isArray(w) && w.every(function (d) {
        return Array.isArray(d) && d.every(function (s) { return /^1+$/.test(String(s)); });
      });
    });
  }

  /** Number of blocked ("0") slots in a timeoff value. */
  function blockedSlots(timeoff) {
    return JSON.stringify(timeoff || []).split('0').length - 1;
  }

  /** Teachers with at least one blocked slot. */
  function restrictedTeachers() {
    return S.teachers.filter(function (t) { return !isAllAvailable(t.timeoff); });
  }

  /** Deep-compare two rows on every field except `timeoff`. */
  function otherFieldsChanged(before, after) {
    return TEACHER_FIELDS.filter(function (f) {
      return f !== 'timeoff' && JSON.stringify(before[f]) !== JSON.stringify(after[f]);
    });
  }

  // ---------------------------------------------------------------- actions

  /** Re-read document name and teachers. */
  async function refresh() {
    S.loading = true;
    render();
    try {
      const t = await fetchTables({ globals: ['tt_name', 'tt_version'], teachers: TEACHER_FIELDS });
      S.docName = (t.globals && t.globals[0] && t.globals[0].tt_name) || '';
      S.teachers = t.teachers || [];
    } catch (e) {
      S.message = { kind: 'error', text: 'Erro ao ler os professores: ' + e.message };
    } finally {
      S.loading = false;
      render();
    }
  }

  /** Ask for confirmation before making every teacher available. */
  function askAllAvailable() {
    const rows = restrictedTeachers();
    if (!rows.length) {
      S.message = { kind: 'ok', text: 'Todos os professores já estão disponíveis em todos os períodos.' };
      return render();
    }
    S.confirm = {
      kind: 'apply',
      text: 'Vai marcar ' + rows.length + ' professor(es) como disponíveis em todos os períodos no horário "' +
        S.docName + '" (' + S.ttgpid + '). Um backup é baixado antes. Confirmar?'
    };
    return render();
  }

  /**
   * Write `timeoff` for the given rows in chunks, then re-fetch and verify each one.
   * @param {Array<{id:string,timeoff:any}>} target rows with the desired timeoff
   * @param {object} beforeById snapshot of full rows by id
   * @param {string} action audit label
   * @returns {Promise<{ok:boolean, failed:string[]}>}
   */
  async function writeTimeoff(target, beforeById, action) {
    for (let i = 0; i < target.length; i += CHUNK) {
      const rows = target.slice(i, i + CHUNK).map(function (r) { return { id: r.id, timeoff: r.timeoff }; });
      await send({ op: 'update', data: { table: 'teachers', rows: rows } });
    }
    const now = (await fetchTables({ teachers: TEACHER_FIELDS })).teachers || [];
    const byId = {};
    now.forEach(function (t) { byId[t.id] = t; });
    const failed = [];
    target.forEach(function (r) {
      const before = beforeById[r.id];
      const after = byId[r.id];
      const ok = !!after && JSON.stringify(after.timeoff) === JSON.stringify(r.timeoff) &&
        otherFieldsChanged(before, after).length === 0;
      if (!ok) failed.push((before && before.short) || r.id);
      S.audit.push({
        at: new Date().toISOString(),
        action: action,
        ttgpid: S.ttgpid,
        doc: S.docName,
        teacherId: r.id,
        short: before && before.short,
        before: before && before.timeoff,
        after: after ? after.timeoff : null,
        verifyOk: ok
      });
    });
    S.teachers = now;
    return { ok: failed.length === 0, failed: failed };
  }

  /** Confirmed: back up, write, verify. */
  async function applyAllAvailable() {
    const rows = restrictedTeachers();
    if (!rows.length) return;
    S.busy = true;
    S.message = { kind: 'info', text: 'Gravando ' + rows.length + ' professor(es)…' };
    render();
    const beforeById = {};
    S.teachers.forEach(function (t) { beforeById[t.id] = JSON.parse(JSON.stringify(t)); });
    S.backup = {
      at: new Date().toISOString(),
      ttgpid: S.ttgpid,
      doc: S.docName,
      teachers: rows.map(function (t) { return beforeById[t.id]; })
    };
    downloadJson('audit-teachers-timeoff-before-' + fileStamp() + '.json', S.backup);
    try {
      const res = await writeTimeoff(rows.map(function (t) { return { id: t.id, timeoff: ALL_AVAILABLE }; }),
        beforeById, 'all-available');
      S.message = res.ok
        ? { kind: 'ok', text: 'Pronto: ' + rows.length + ' professor(es) agora disponíveis em todos os períodos. Conferido relendo do EduPage.' }
        : { kind: 'error', text: 'Gravado, mas a conferência falhou para: ' + res.failed.join(', ') + '. Use "Desfazer" ou me envie o relatório.' };
    } catch (e) {
      S.message = { kind: 'error', text: 'Parou com erro: ' + e.message + '. Clique em "Reler" antes de tentar de novo.' };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Confirmed: restore the backed-up timeoff values. */
  async function applyUndo() {
    if (!S.backup) return;
    S.busy = true;
    S.message = { kind: 'info', text: 'Desfazendo…' };
    render();
    try {
      const current = {};
      S.teachers.forEach(function (t) { current[t.id] = JSON.parse(JSON.stringify(t)); });
      const res = await writeTimeoff(S.backup.teachers.map(function (t) { return { id: t.id, timeoff: t.timeoff }; }),
        current, 'undo');
      S.message = res.ok
        ? { kind: 'ok', text: 'Desfeito: o tempo livre anterior de ' + S.backup.teachers.length + ' professor(es) foi restaurado.' }
        : { kind: 'error', text: 'Desfazer não conferiu para: ' + res.failed.join(', ') + '.' };
      if (res.ok) S.backup = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Desfazer parou com erro: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  // ---------------------------------------------------------------- files

  /** YYYYMMDD-HHMMSS for file names. */
  function fileStamp() {
    return new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  }

  /** Trigger a JSON download. */
  function downloadJson(name, data) {
    try {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    } catch (e) {
      console.warn('[edu-tools] download failed', e);
    }
  }

  /** Audit report (no secrets). */
  function reportJson() {
    return { tool: 'edupage-tools', version: VERSION, ttgpid: S.ttgpid, doc: S.docName, audit: S.audit, backup: S.backup };
  }

  // ---------------------------------------------------------------- UI

  const UI = {};

  /** Tabs, in workflow order. */
  const TABS = [
    { id: 'teachers', label: 'Professores' }
  ];

  const CSS = [
    ':host{all:initial}',
    '*{box-sizing:border-box}',
    '.panel{position:fixed;right:16px;bottom:16px;width:440px;max-height:82vh;display:flex;flex-direction:column;',
    'background:#0f1117;color:#e5e7eb;border:1px solid #273449;border-radius:14px;z-index:2147483646;',
    'font:12.5px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 16px 48px rgba(0,0,0,.5);overflow:hidden}',
    '.hdr{display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:move;border-bottom:1px solid #1f2937}',
    '.title{font-weight:650;font-size:13px;color:#f8fafc}',
    '.doc{font-size:11.5px;color:#93c5fd;background:#0c1a33;border:1px solid #1e3a8a;border-radius:99px;padding:1px 9px;',
    'max-width:190px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.doc.bad{color:#fecaca;background:#450a0a;border-color:#7f1d1d}',
    '.spin{width:12px;height:12px;border:2px solid #334155;border-top-color:#93c5fd;border-radius:50%;animation:s .8s linear infinite;visibility:hidden}',
    '.spin.on{visibility:visible}@keyframes s{to{transform:rotate(360deg)}}',
    '.icon{margin-left:auto;background:none;border:none;color:#9ca3af;font-size:16px;line-height:1;padding:2px 6px;cursor:pointer;border-radius:6px}',
    '.icon:hover{background:#1f2937;color:#e5e7eb}',
    '.tabs{display:flex;gap:2px;padding:6px 8px 0;border-bottom:1px solid #1f2937}',
    '.tab{flex:1;background:none;border:none;border-bottom:2px solid transparent;color:#9ca3af;padding:7px 4px 8px;',
    'font:inherit;font-size:12px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:5px;white-space:nowrap}',
    '.tab:hover{color:#e5e7eb}.tab.on{color:#f8fafc;border-bottom-color:#3b82f6}',
    '.badge{font-size:10.5px;min-width:17px;padding:0 5px;border-radius:99px;background:#1f2937;color:#cbd5e1;text-align:center}',
    '.badge.warn{background:#78350f;color:#fde68a}.badge.ok{background:#052e16;color:#86efac}',
    '.body{padding:14px 14px 10px;overflow:auto;display:flex;flex-direction:column;gap:12px}',
    '.lede{margin:0;color:#9ca3af;font-size:12px}',
    '.file{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.lbl{font-size:11px;color:#9ca3af;margin:8px 0 2px}.in>.lbl:first-child{margin-top:0}',
    '.chip{font-size:11.5px;background:#111827;border:1px solid #273449;border-radius:99px;padding:2px 9px;color:#cbd5e1}',
    '.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(86px,1fr));gap:8px}',
    '.kpi{background:#12151d;border:1px solid #1f2937;border-radius:10px;padding:8px 10px}',
    '.kpi b{display:block;font-size:19px;line-height:1.2;color:#f8fafc;font-weight:650}',
    '.kpi span{font-size:11px;color:#9ca3af}',
    '.kpi.warn b{color:#fbbf24}.kpi.ok b{color:#4ade80}',
    '.callout span{flex:1}',
    '.done{color:#86efac;font-size:12.5px;padding:2px 0}',
    '.empty{color:#6b7280;font-size:12px;padding:6px 0}',
    'details{border:1px solid #1f2937;border-radius:10px;background:#0c0e14}',
    'summary{cursor:pointer;padding:7px 10px;color:#cbd5e1;font-size:12px;list-style:none;display:flex;justify-content:space-between}',
    'summary::-webkit-details-marker{display:none}summary::after{content:"▸";color:#6b7280}details[open]>summary::after{content:"▾"}',
    'details>.in{padding:0 10px 8px;max-height:240px;overflow:auto}',
    'ul{margin:0;padding-left:16px;color:#cbd5e1;font-size:12px}li{margin:2px 0}',
    'table{width:100%;border-collapse:collapse;font-size:11.5px;table-layout:fixed}',
    'th{position:sticky;top:0;background:#0c0e14;text-align:left;color:#6b7280;font-weight:500;padding:4px 6px;border-bottom:1px solid #1f2937}',
    'td{padding:4px 6px;border-bottom:1px solid #161b26;vertical-align:top;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    'td.k{color:#fde68a;font-weight:600}tr.mute td{color:#6b7280}',
    'pre{margin:0;max-height:220px;overflow:auto;color:#a5f3fc;font:11px/1.45 ui-monospace,Menlo,monospace;white-space:pre-wrap}',
    'button{font:inherit;cursor:pointer}',
    '.primary{width:100%;padding:9px 12px;border-radius:9px;border:1px solid #b45309;background:#92400e;color:#fffbeb;font-weight:600;font-size:12.5px}',
    '.primary:hover{background:#b45309}',
    '.secondary{padding:6px 11px;border-radius:8px;border:1px solid #1d4ed8;background:#172554;color:#dbeafe;font-size:12px}',
    '.secondary:hover{background:#1e3a8a}',
    'button:disabled{opacity:.45;cursor:not-allowed}',
    '.links{display:flex;flex-wrap:wrap;gap:4px 14px}',
    '.link{background:none;border:none;padding:0;color:#93c5fd;font-size:12px}.link:hover{text-decoration:underline}',
    '.link.danger{color:#fca5a5}',
    'button:focus-visible,summary:focus-visible,select:focus-visible{outline:2px solid #60a5fa;outline-offset:2px}',
    '.foot{border-top:1px solid #1f2937;padding:10px 12px}',
    '.foot:empty{display:none}',
    '.bar{display:flex;align-items:flex-start;gap:8px;font-size:12px;border-radius:9px;padding:8px 10px}',
    '.bar span{flex:1}',
    '.bar.confirm{background:#1c1405;border:1px solid #b45309;color:#fde68a;flex-wrap:wrap}',
    '.bar.confirm .row{display:flex;gap:6px;width:100%;justify-content:flex-end}',
    '.bar.ok{background:#052e16;border:1px solid #166534;color:#bbf7d0}',
    '.bar.error{background:#450a0a;border:1px solid #b91c1c;color:#fecaca}',
    '.bar.info{background:#0c1a33;border:1px solid #1e3a8a;color:#bfdbfe}',
    '.bar .x{background:none;border:none;color:inherit;opacity:.7;font-size:14px;line-height:1;padding:0 2px}',
    '.ghost{padding:6px 11px;border-radius:8px;border:1px solid #374151;background:#111827;color:#cbd5e1;font-size:12px}',
    '.min .tabs,.min .body,.min .foot{display:none}',
  ].join('');

  /** Build the floating panel once; tab contents are re-rendered by render(). */
  function buildUI() {
    const host = document.createElement('div');
    host.id = 'edu-tools-host';
    document.documentElement.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<style>' + CSS + '</style>' +
      '<div class="panel" id="panel">' +
      '<div class="hdr" id="hdr"><span class="title" title="Ferramentas EduPage v' + VERSION + '">EduPage</span>' +
      '<span class="doc" id="doc"></span><span class="spin" id="spin"></span>' +
      '<button class="icon" data-action="min" title="Minimizar">–</button></div>' +
      '<div class="tabs" id="tabs"></div>' +
      '<div class="body" id="body"></div>' +
      '<div class="foot" id="foot"></div>' +
      '</div>';
    UI.shadow = shadow;
    UI.panel = shadow.getElementById('panel');
    UI.hdr = shadow.getElementById('hdr');
    UI.doc = shadow.getElementById('doc');
    UI.spin = shadow.getElementById('spin');
    UI.tabs = shadow.getElementById('tabs');
    UI.body = shadow.getElementById('body');
    UI.foot = shadow.getElementById('foot');
    shadow.addEventListener('click', function (ev) {
      const btn = ev.target.closest('[data-action]');
      if (btn && !btn.disabled) onAction(btn.getAttribute('data-action'), btn);
    });
    try { S.tab = localStorage.getItem('edu-tools-tab') || 'teachers'; } catch (e) { S.tab = 'teachers'; }
    if (!TABS.some(function (t) { return t.id === S.tab; })) S.tab = 'teachers';
    makeDraggable();
  }

  /** Drag the panel by its header. */
  function makeDraggable() {
    let drag = null;
    UI.hdr.addEventListener('mousedown', function (ev) {
      if (ev.target.closest('button')) return;
      const r = UI.panel.getBoundingClientRect();
      drag = { x: ev.clientX, y: ev.clientY, left: r.left, top: r.top };
      UI.panel.style.right = 'auto';
      UI.panel.style.bottom = 'auto';
      ev.preventDefault();
    });
    window.addEventListener('mousemove', function (ev) {
      if (!drag) return;
      UI.panel.style.left = (drag.left + ev.clientX - drag.x) + 'px';
      UI.panel.style.top = (drag.top + ev.clientY - drag.y) + 'px';
    });
    window.addEventListener('mouseup', function () { drag = null; });
  }

  /** Ask for confirmation in the footer, next to the actions. */
  function ask(kind, text) {
    S.confirm = { kind: kind, text: text };
    return render();
  }
  /** Dispatch panel buttons. */
  function onAction(action, btn) {
    if (action.indexOf('tab:') === 0) {
      S.tab = action.slice(4);
      try { localStorage.setItem('edu-tools-tab', S.tab); } catch (e) { /* ignore */ }
      return render();
    }
    if (action.indexOf('pick:') === 0) {
      const input = UI.shadow.getElementById(action.slice(5));
      if (input) input.click();
      return null;
    }
    switch (action) {
      case 'min':
        UI.panel.classList.toggle('min');
        return null;
      case 'dismiss':
        S.message = null;
        return render();
      case 'refresh':
        S.message = null;
        return refresh();
      case 'allAvailable':
        S.message = null;
        return askAllAvailable();
      case 'undo':
        return ask('undo', 'Restaurar o tempo livre anterior de ' + S.backup.teachers.length + ' professor(es)?');
      case 'confirm': {
        const pending = S.confirm;
        S.confirm = null;
        const run = { apply: applyAllAvailable, undo: applyUndo }[pending && pending.kind];
        return run ? run() : render();
      }
      case 'cancel':
        S.confirm = null;
        return render();
      case 'backup':
        return S.backup && downloadJson('audit-teachers-timeoff-before-' + fileStamp() + '.json', S.backup);
      case 'audit':
        return downloadJson('audit-edupage-tools-' + fileStamp() + '.json', reportJson());
      default:
        return null;
    }
  }

  // ---------------------------------------------------------------- UI building blocks

  /** Create an element with optional class and text. */
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  /** Create a button. */
  function button(label, action, cls, disabled) {
    const b = el('button', cls || 'secondary', label);
    b.setAttribute('data-action', action);
    if (disabled) b.disabled = true;
    return b;
  }

  /** Row of number tiles: [[value, label, tone?], …]. */
  function kpis(list) {
    const box = el('div', 'kpis');
    list.forEach(function (k) {
      const tile = el('div', 'kpi' + (k[2] ? ' ' + k[2] : ''));
      tile.appendChild(el('b', null, String(k[0])));
      tile.appendChild(el('span', null, k[1]));
      box.appendChild(tile);
    });
    return box;
  }

  /** Collapsible block; `fill(container)` adds its content. Hidden when count is 0. */
  function fold(title, count, fill, open) {
    if (!count) return null;
    const d = el('details');
    if (open) d.open = true;
    const s = el('summary');
    s.appendChild(el('span', null, title + ' (' + count + ')'));
    d.appendChild(s);
    const inner = el('div', 'in');
    fill(inner);
    d.appendChild(inner);
    return d;
  }

  /** Table with header; rows are arrays of cells ({text, cls} or string); rowCls(row) optional. */
  function table(head, rows, widths) {
    const t = el('table');
    if (widths) {
      const cg = el('colgroup');
      widths.forEach(function (w) { const c = el('col'); c.style.width = w; cg.appendChild(c); });
      t.appendChild(cg);
    }
    const tr = el('tr');
    head.forEach(function (h) { tr.appendChild(el('th', null, h)); });
    t.appendChild(tr);
    rows.forEach(function (r) {
      const row = el('tr', r.cls || null);
      r.cells.forEach(function (c) {
        const td = el('td', c && c.cls ? c.cls : null);
        if (c && c.node) td.appendChild(c.node);
        else td.textContent = c && c.text != null ? c.text : c;
        td.title = td.textContent;
        row.appendChild(td);
      });
      t.appendChild(row);
    });
    return t;
  }

  /** Small text-link actions. */
  function links(items) {
    const box = el('div', 'links');
    items.filter(Boolean).forEach(function (i) { box.appendChild(button(i[0], i[1], 'link' + (i[2] ? ' ' + i[2] : ''), i[3])); });
    return box.childNodes.length ? box : null;
  }

  /** Append non-null nodes. */
  function add(parent) {
    Array.prototype.slice.call(arguments, 1).forEach(function (n) { if (n) parent.appendChild(n); });
  }

  // ---------------------------------------------------------------- render

  /** Is any write/plan action currently allowed? */
  function locked() {
    return S.busy || S.loading || !!S.confirm || !S.gsh;
  }

  /** Badge per tab: what still needs attention. */
  function tabBadge(id) {
    if (id === 'teachers') { const n = restrictedTeachers().length; return S.teachers.length ? [n || '✓', n ? 'warn' : 'ok'] : null; }
    return null;
  }

  /** Render header, tabs, the active tab and the footer. */
  function render() {
    if (!UI.shadow) return;
    UI.doc.textContent = S.docName || 'carregando…';
    UI.doc.title = 'Horário "' + (S.docName || '?') + '" · ttgpid ' + (S.ttgpid || '?') + ' · ' + (S.gsh ? 'conexão ok' : 'sem __gsh');
    UI.doc.className = 'doc' + (S.gsh ? '' : ' bad');
    UI.spin.className = 'spin' + (S.busy || S.loading ? ' on' : '');

    UI.tabs.innerHTML = '';
    TABS.forEach(function (t) {
      const b = el('button', 'tab' + (S.tab === t.id ? ' on' : ''));
      b.setAttribute('data-action', 'tab:' + t.id);
      b.appendChild(el('span', null, t.label));
      const badge = tabBadge(t.id);
      if (badge) b.appendChild(el('span', 'badge ' + badge[1], String(badge[0])));
      UI.tabs.appendChild(b);
    });

    UI.body.innerHTML = '';
    ({ teachers: renderTeachers })[S.tab]();
    renderFooter();
  }

  /** Footer: confirmation (blocks other actions) or the last message. */
  function renderFooter() {
    UI.foot.innerHTML = '';
    if (S.confirm) {
      const bar = el('div', 'bar confirm');
      bar.appendChild(el('span', null, S.confirm.text));
      const row = el('div', 'row');
      row.appendChild(button('Cancelar', 'cancel', 'ghost'));
      row.appendChild(button('Confirmar', 'confirm', 'primary'));
      row.lastChild.style.width = 'auto';
      bar.appendChild(row);
      UI.foot.appendChild(bar);
      return;
    }
    if (S.message) {
      const bar = el('div', 'bar ' + S.message.kind);
      bar.appendChild(el('span', null, S.message.text));
      const x = button('×', 'dismiss', 'x');
      x.title = 'Fechar';
      bar.appendChild(x);
      UI.foot.appendChild(bar);
    }
  }

  /** Tab "Professores". */
  function renderTeachers() {
    const restricted = restrictedTeachers();
    add(UI.body, el('p', 'lede', 'Deixa todos os professores disponíveis em todos os períodos.'));
    if (S.loading && !S.teachers.length) { add(UI.body, el('div', 'empty', 'Lendo professores…')); return; }
    add(UI.body,
      kpis([[S.teachers.length, 'professores'], [restricted.length, 'com restrição', restricted.length ? 'warn' : 'ok']]),
      fold('Com restrição', restricted.length, function (c) {
        c.appendChild(table(['Professor', 'Bloqueados'], restricted.map(function (t) {
          return { cells: [{ text: t.short || t.name || t.id, cls: 'k' }, blockedSlots(t.timeoff) + ' horário(s)'] };
        }), ['60%', '40%']));
      }),
      restricted.length
        ? button('Marcar ' + restricted.length + ' como disponíveis', 'allAvailable', 'primary', locked())
        : el('div', 'done', '✓ Todos disponíveis em todos os períodos'),
      links([
        ['Reler', 'refresh', null, S.busy || S.loading],
        S.backup ? ['Desfazer', 'undo', 'danger', locked()] : null,
        S.backup ? ['Baixar backup', 'backup'] : null,
        S.audit.length ? ['Relatório', 'audit'] : null
      ]));
  }

  // ---------------------------------------------------------------- boot

  /** Install the panel and load teachers. */
  function init() {
    S.ttgpid = getTtgpid();
    if (!S.ttgpid) {
      console.error('[edu-tools] ttgpid não encontrado. Abra timetable/online.php?ttgpid=<ID>.');
      return;
    }
    S.gsh = findGsh();
    buildUI();
    window.__eduTools = {
      version: VERSION,
      state: S,
      status: function () {
        return { ttgpid: S.ttgpid, doc: S.docName, gsh: !!S.gsh, teachers: S.teachers.length,
          restricted: restrictedTeachers().map(function (t) { return t.short; }), hasBackup: !!S.backup };
      },
      refresh: refresh,
      reportJson: reportJson,
    };
    if (!S.gsh) {
      S.message = { kind: 'error', text: '__gsh não encontrado nesta página. Recarregue o editor e cole o script de novo.' };
      render();
      return;
    }
    render();
    refresh();
  }

  init();
})();
