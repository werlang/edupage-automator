/**
 * EduPage probe watcher — paste-in-console harness
 * ================================================
 *
 * Purpose
 * -------
 * Watches every `ttdoc.js?__func=ttuidocDBIAccessor` request (fetch + XHR), captures
 * request/response, and drives an ordered probe plan for the open gaps:
 *   Gap 0  catalog scope (read-only)
 *   Gap 4  content update/delete semantics
 *   Gap 6  registry add/update/delete semantics
 *
 * It never writes on its own. Every write step requires an explicit click plus a
 * `confirm()` showing the exact payload. Read-only steps run on demand (S0 runs once
 * automatically at install).
 *
 * Usage
 * -----
 * 1. Open the timetable page logged in:
 *      https://<school>.edupage.org/timetable/online.php?ttgpid=<ID>
 * 2. Paste this whole file into DevTools console.
 * 3. The panel appears bottom-right. Run the current step, paste responses, export.
 * 4. Console API: __ttProbe.status() / .run() / .skip() / .verify() / .reportMd()
 *
 * Safety
 * ------
 * - `__gsh` and cookies are never written to the report; `__gsh` is redacted.
 * - Writes are gated on a confirm dialog. Blocked steps (teachers, unsandboxed
 *   content ops) cannot be executed from the panel.
 * - The disposable subject (`aaaa` / highest local subject) is the only registry row
 *   the plan renames or deletes. Everything else is added and cleaned up.
 *
 * Depends on nothing. Reference patterns (gsh scan, ttgpid, endpoint) are ported
 * from reference/tt-atendimentos/create-lessons.browser.js per AGENTS.md.
 */

(function () {
  'use strict';

  const VERSION = '1.0.5';
  const ENDPOINT = '/timetable/app/server/ttdoc.js?__func=ttuidocDBIAccessor';
  const CONFIG = {
    testSubjectName: 'aaaa',
    targetClassShort: 'ECA-6AN',
    targetSubjectRe: /Instala[cç][oõ]es El[eé]tricas/i,
    targetSubjectPrefix: /^ECA6/i,
    targetDay: '00100',
    targetPeriod: '14',
    maxLog: 200
  };

  const PLAIN = {
    S0: {
      title: 'Ler o horário atual',
      action: 'Aguarde alguns segundos. A leitura começa sozinha.',
      what: 'Vou baixar a lista de disciplinas, professores, turmas, aulas e cartões. Isso NÃO altera nada.',
      good: 'Aparece um resumo com a quantidade de itens.',
      bad: 'Se aparecer erro, copie a mensagem e me envie.'
    },
    S1: {
      title: 'Comparar com outro horário (opcional)',
      action: 'Se você tiver outro horário, abra "Outros horários", cole o número e clique em "Ler agora". Se não tiver, clique em "Pular este teste".',
      what: 'Vou ler as disciplinas de outro horário e comparar com o atual. Serve para saber se as disciplinas são as mesmas em todos os horários.',
      good: 'Aparece "compartilhado" ou "separado".',
      bad: 'Sem outro horário, pule. Os outros testes continuam funcionando.'
    },
    S2: {
      title: 'Testar: mudar só o nome de uma disciplina',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou renomear a disciplina de teste "aaaa" mandando só o nome. Depois releio para ver se a abreviação e a cor continuaram.',
      good: 'Se continuarem, o EduPage aceita mudanças parciais.',
      bad: 'Se sumirem, precisamos mandar a disciplina inteira em toda mudança. O botão "Desfazer" aparece.'
    },
    S3: {
      title: 'Testar: repetir a abreviação de uma disciplina',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou criar outra disciplina com a mesma abreviação "a" e ver se o EduPage deixa.',
      good: 'Se deixar, a abreviação não serve sozinha para identificar uma disciplina.',
      bad: 'Se recusar, melhor: significa que a abreviação é única.'
    },
    S4: {
      title: 'Testar: mudar só a sala de uma aula',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou reenviar o cartão da aula de ECA-6AN com a mesma sala, sem mandar dia nem horário. Depois releio para ver se o resto continua.',
      good: 'Se continuar, mudanças parciais de aula funcionam.',
      bad: 'Se sumir, precisamos mandar o cartão inteiro. O botão "Desfazer" aparece.'
    },
    S5: {
      title: 'Testar: apagar a disciplina de teste',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou apagar a disciplina "aaaa" que criamos para teste. Ela não é usada em nenhuma aula.',
      good: 'Ela some da lista. Isso também limpa o teste.',
      bad: 'Se não sumir, me avise.'
    },
    S6: {
      title: 'Testar: criar duas disciplinas de uma vez',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou pedir duas disciplinas na mesma chamada e ver se o EduPage cria as duas e devolve os números na ordem.',
      good: 'As duas aparecem e depois eu apago.',
      bad: 'Se criar só uma, precisamos mandar uma por vez.'
    },
    S7: {
      title: 'Testar: criar uma sala',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou criar uma sala chamada "Sala Probe" e ler o que o EduPage preenche sozinho.',
      good: 'A sala aparece e depois eu apago.',
      bad: 'Se não criar, me avise.'
    },
    S8: {
      title: 'Testar: criar uma turma',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou criar uma turma vazia e ver se o EduPage cria sozinho os grupos (Turma completa, Grupo 1, Grupo 2) e as divisões.',
      good: 'Se criar, uma turma é uma operação só. Se não, precisamos criar os grupos junto.',
      bad: 'A turma de teste é apagada depois.'
    },
    S9: {
      title: 'Criar professor: NÃO fazer',
      action: 'Nada. Apenas leia e clique em "Pular este teste".',
      what: 'Criar professor por aqui gera um professor sem conta no EduPage: ele não faz login nem recebe substituição. Professor de verdade é criado no admin do EduPage.',
      good: '—',
      bad: '—'
    },
    S10: {
      title: 'Ler o horário de teste',
      action: 'Abra "Outros horários", cole o número do horário de teste e clique em "Ler agora".',
      what: 'Vou baixar os dados do horário duplicado. É nele que vamos criar e apagar aulas sem risco.',
      good: 'Aparece um resumo.',
      bad: 'Se não tiver um horário duplicado, pule os testes de aula.'
    },
    S11: {
      title: 'Testar: atualizar uma aula',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou reenviar uma aula do horário de teste mandando só os professores. Depois releio para ver se disciplina, turma e duração continuaram.',
      good: 'Se continuarem, atualização parcial de aula funciona.',
      bad: 'Se sumirem, precisamos mandar a aula inteira. O botão "Desfazer" aparece.'
    },
    S12: {
      title: 'Testar: criar um cartão de aula',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou criar um cartão solto no horário de teste e ver se o EduPage devolve o número dele.',
      good: 'O cartão é criado e depois apagado.',
      bad: 'Se não criar, me avise.'
    },
    S13: {
      title: 'Testar: apagar o cartão',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou apagar o cartão que acabamos de criar.',
      good: 'Ele some.',
      bad: 'Se não sumir, me avise.'
    },
    S14: {
      title: 'Testar: criar uma aula',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou criar uma aula mínima no horário de teste e ver se o EduPage cria o cartão junto.',
      good: 'A aula aparece e depois é apagada.',
      bad: 'Se não criar, me avise.'
    },
    S15: {
      title: 'Testar: apagar a aula',
      action: 'Clique em "Executar este teste" e confirme.',
      what: 'Vou apagar a aula criada e ver se o EduPage deixa ou bloqueia por causa do cartão.',
      good: 'A aula some.',
      bad: 'Se bloquear, precisamos apagar o cartão primeiro.'
    }
  };

  /** Technical conclusion -> short plain-Portuguese result. */
  function plainConclusion(text) {
    if (!text) return '';
    return String(text)
      .replace(/^MERGE:/, 'DEU CERTO:')
      .replace(/^REPLACE:/, 'ATENÇÃO:')
      .replace(/^OK:/, 'DEU CERTO:')
      .replace(/^PERMITIDO:/, 'DEU CERTO:')
      .replace(/^REJEITADO:/, 'O EduPage recusou:')
      .replace(/^INCONCLUSIVO:/, 'Não deu para concluir:')
      .replace(/^Falha parcial:/, 'Só parte funcionou:')
      .replace(/^Ainda presente/, 'Ainda está lá:')
      .replace(/^Card desapareceu/, 'O cartão sumiu:')
      .replace(/^Linha desapareceu/, 'A linha sumiu:')
      .replace(/^Aula desapareceu/, 'A aula sumiu:');
  }

  const SUBJECT_FIELDS = ['id', 'name', 'short', 'color', 'picture_url', 'constraints', 'timeoff',
    'customfields', 'contract_weight', 'temporary', 'temporary_key', 'edupageid', 'seminargroups'];
  const LESSON_FIELDS = ['id', 'subjectid', 'teacherids', 'groupids', 'classids', 'count',
    'durationperiods', 'daysdefid', 'weeksdefid', 'termsdefid', 'terms', 'bell'];
  const CARD_FIELDS = ['id', 'lessonid', 'locked', 'period', 'days', 'weeks', 'classroomids'];
  const BASELINE_PART = {
    globals: ['tt_name', 'tt_year', 'tt_version', 'tt_datefrom'],
    subjects: SUBJECT_FIELDS,
    teachers: ['id', 'firstname', 'lastname', 'name', 'short', 'edupageid', 'classids', 'customfields'],
    classes: ['id', 'name', 'short', 'edupageid'],
    classrooms: ['id', 'name', 'short', 'edupageid', 'classids', 'constraints', 'timeoff', 'customfields'],
    groups: ['id', 'classid', 'name', 'entireclass', 'ascttdivision'],
    divisions: ['classid', 'ascttdivision', 'groupids'],
    lessons: LESSON_FIELDS,
    cards: CARD_FIELDS,
    periods: ['id', 'period', 'short', 'starttime', 'endtime'],
    daysdefs: ['id', 'short', 'vals', 'typ'],
    weeksdefs: ['id', 'short', 'vals', 'typ'],
    termsdefs: ['id', 'short', 'vals', 'typ']
  };

  if (window.__ttProbe && window.__ttProbe.version === VERSION) {
    console.warn('[probe] already installed', VERSION);
    return;
  }
  if (window.__ttProbe) {
    const oldHost = document.getElementById('tt-probe-host');
    if (oldHost) oldHost.remove();
  }

  const S = {
    version: VERSION,
    installedAt: new Date().toISOString(),
    ttgpid: null,
    gsh: null,
    secondDocId: '',
    sandboxDocId: '',
    baseline: null,
    sandboxBaseline: null,
    testSubject: null,
    target: null,
    sandboxCard: null,
    sandboxLesson: null,
    steps: [],
    calls: [],
    findings: {},
    pendingRestore: null,
    cleanupQueue: [],
    confirm: null,
    testSubjectId: null,
    internal: false,
    minimized: false
  };

  // ---------------------------------------------------------------- utilities

  /** Console logger with a stable prefix. */
  function log() {
    const args = Array.prototype.slice.call(arguments);
    console.log.apply(console, ['%c[probe]', 'color:#8b5cf6;font-weight:bold'].concat(args));
  }

  /** Accent-insensitive lowercase for name matching. */
  function normalizeText(value) {
    return String(value == null ? '' : value)
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/\s+/g, ' ').trim();
  }

  /** True for null/''/[]/{}. */
  function isEmpty(value) {
    if (value == null || value === '') return true;
    if (Array.isArray(value)) return value.length === 0;
    if (typeof value === 'object') return Object.keys(value).length === 0;
    return false;
  }

  /** JSON with sorted keys, for stable comparison. */
  function stable(value) {
    if (value == null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
    return '{' + Object.keys(value).sort().map(function (k) {
      return JSON.stringify(k) + ':' + stable(value[k]);
    }).join(',') + '}';
  }

  /** Deep clone via JSON (payloads are plain JSON). */
  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  /** Short unique suffix for probe names. */
  function stamp() {
    return Date.now().toString(36).slice(-5);
  }

  /** Read ttgpid from URL or EduPage globals. */
  function getTtgpid() {
    const fromUrl = new URLSearchParams(window.location.search).get('ttgpid');
    if (fromUrl) return String(fromUrl);
    const fromWin = window.EduPage && (window.EduPage.ttgpid || window.EduPage.documentId);
    return fromWin ? String(fromWin) : null;
  }

  /** Candidate ttgpids found in the page DOM/storage, excluding the open one. */
  function discoverDocs() {
    const found = {};
    const add = function (value) {
      const v = String(value == null ? '' : value).trim();
      if (/^\d{5,}$/.test(v) && v !== S.ttgpid) found[v] = true;
    };
    try {
      const nodes = document.querySelectorAll('a[href], option[value], [data-ttgpid]');
      Array.prototype.forEach.call(nodes, function (node) {
        const href = node.getAttribute('href') || '';
        const value = node.getAttribute('value') || node.getAttribute('data-ttgpid') || '';
        const m = href.match(/[?&]ttgpid=(\d+)/);
        if (m) add(m[1]);
        if (/^\d{5,}$/.test(value.trim())) add(value);
      });
      const html = document.documentElement ? document.documentElement.innerHTML : '';
      const re = /ttgpid=(\d{5,})/g;
      let hit;
      while ((hit = re.exec(html))) add(hit[1]);
    } catch (e) { /* ignore */ }
    [window.localStorage, window.sessionStorage].forEach(function (store) {
      try {
        for (let i = 0; i < store.length; i += 1) {
          const key = store.key(i);
          const value = store.getItem(key) || '';
          if (/ttgpid/i.test(key) || /ttgpid/i.test(value)) {
            const m = value.match(/(?:ttgpid=)?(\d{5,})/);
            if (m) add(m[1]);
          }
        }
      } catch (e) { /* ignore */ }
    });
    return Object.keys(found);
  }

  /** Scan known EduPage namespaces for a security hash. */
  function scanWindowForGsh() {
    const spaces = [window.EduPage, window.edupage, window.ASC, window.asc,
      window.ttdoc, window.g_data, window._tt];
    for (let i = 0; i < spaces.length; i += 1) {
      const ns = spaces[i];
      if (!ns || typeof ns !== 'object') continue;
      const keys = ['gsh', 'gsechash', '__gsh', 'gshash'];
      for (let j = 0; j < keys.length; j += 1) {
        const v = ns[keys[j]];
        if (typeof v === 'string' && /^[a-f0-9]{6,32}$/i.test(v.trim())) return v.trim();
      }
    }
    return null;
  }

  /** Scrape inline scripts for a gsh literal. */
  function scanScriptsForGsh() {
    const scripts = Array.prototype.slice.call(document.scripts);
    for (let i = 0; i < scripts.length; i += 1) {
      const text = scripts[i].textContent || '';
      const m = text.match(/(?:__)?gsh["']?\s*[:=]\s*["']([a-f0-9]{6,32})["']/i);
      if (m) return m[1];
    }
    return null;
  }

  /** Resolve __gsh (cached), prompting once if absent. */
  function getGsh(force) {
    if (S.gsh && !force) return S.gsh;
    let stored = null;
    try { stored = sessionStorage.getItem('edupage_gsh'); } catch (e) { /* ignore */ }
    const found = scanWindowForGsh() || scanScriptsForGsh() ||
      (stored && /^[a-f0-9]{6,32}$/i.test(stored) ? stored : null);
    if (found) { S.gsh = found; return found; }
    const typed = window.prompt('__gsh nao detectado. Cole o valor (sessionStorage.edupage_gsh / window.ASC.gsechash):');
    if (typed && /^[a-f0-9]{6,32}$/i.test(typed.trim())) {
      S.gsh = typed.trim();
      return S.gsh;
    }
    throw new Error('__gsh ausente');
  }

  // ---------------------------------------------------------------- transport

  /** POST one op descriptor; returns {payload, json, status, docId}. */
  async function sendProbe(desc, docId) {
    const body = { __args: [null, Number(docId) || docId, desc], __gsh: getGsh() };
    S.internal = true;
    try {
      const res = await window.fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify(body)
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) {
        json = { parseError: String(e), raw: text.slice(0, 2000) };
      }
      return { ok: res.ok, status: res.status, payload: body, json: json,
        at: new Date().toISOString(), docId: String(docId) };
    } finally {
      S.internal = false;
    }
  }

  /**
   * Server error text for a ttdoc response, or null when it succeeded.
   * EduPage puts the error code in `e` ("Error: 7650338916") and often leaves `em` undefined.
   * @param {object|null} json parsed response
   * @returns {string|null}
   */
  function apiError(json) {
    if (!json) return 'resposta vazia';
    if (json.parseError) return 'resposta inválida: ' + json.parseError;
    if (!json.e) return null;
    const msg = json.em && json.em !== 'undefined' ? ' (' + json.em + ')' : '';
    return String(json.e) + msg;
  }

  /** Capture a ttdoc call from any transport. */
  function recordCall(url, bodyText, responseText, origin) {
    let payload = null;
    let json = null;
    try { payload = bodyText ? JSON.parse(bodyText) : null; } catch (e) { /* ignore */ }
    try { json = responseText ? JSON.parse(responseText) : null; } catch (e) { /* ignore */ }
    const desc = payload && Array.isArray(payload.__args) ? payload.__args[2] : null;
    const call = {
      id: 'c' + (S.calls.length + 1),
      at: new Date().toISOString(),
      origin: origin,
      docId: payload && payload.__args ? String(payload.__args[1]) : null,
      op: (desc && desc.op) || null,
      table: (desc && desc.data && desc.data.table) || null,
      // `remove` carries `data.ids` (as the EduPage UI sends it); normalize to [{id}] for matching.
      rows: (desc && desc.data && (desc.data.rows ||
        (Array.isArray(desc.data.ids) ? desc.data.ids.map(function (id) { return { id: id }; }) : null))) || null,
      needed: (desc && desc.needed_part) || null,
      payload: payload,
      response: json
    };
    S.calls.push(call);
    if (S.calls.length > CONFIG.maxLog) S.calls.shift();
    log('call', call.op, call.table || '', origin, summarizeResponse(json));
    if (origin === 'ui') {
      const step = currentStep();
      if (step && step.match && step.status !== 'done' && step.match(call)) {
        finishFromCall(step, call);
      }
    }
    renderLog();
  }

  /** Install fetch hook (idempotent). */
  function installFetchHook() {
    if (window.__ttProbeFetchHooked) return;
    window.__ttProbeFetchHooked = true;
    const orig = window.fetch.bind(window);
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (url.indexOf('ttdoc.js') === -1) return orig(input, init);
      const origin = S.internal ? 'probe' : 'ui';
      const bodyText = init && typeof init.body === 'string' ? init.body : null;
      const promise = orig(input, init);
      promise.then(function (res) {
        res.clone().text().then(function (text) {
          recordCall(url, bodyText, text, origin);
        }).catch(function () { /* ignore */ });
      }).catch(function () { /* ignore */ });
      return promise;
    };
  }

  /** Install XHR hook (idempotent) for UI requests. */
  function installXhrHook() {
    if (window.__ttProbeXhrHooked) return;
    window.__ttProbeXhrHooked = true;
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__probeUrl = url;
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      const url = this.__probeUrl || '';
      if (url.indexOf('ttdoc.js') !== -1) {
        const origin = S.internal ? 'probe' : 'ui';
        const bodyText = typeof body === 'string' ? body : null;
        this.addEventListener('loadend', function () {
          recordCall(url, bodyText, this.responseText, origin);
        });
      }
      return origSend.apply(this, arguments);
    };
  }

  // ---------------------------------------------------------------- parsing

  /** Index rows by id. */
  function indexById(rows) {
    const map = {};
    (rows || []).forEach(function (row) { if (row && row.id != null) map[row.id] = row; });
    return map;
  }

  /** Tables array -> {id: table}. */
  function tablesOf(json) {
    const out = {};
    const tables = json && json.r && Array.isArray(json.r.tables) ? json.r.tables : [];
    tables.forEach(function (table) { if (table && table.id) out[table.id] = table; });
    return out;
  }

  /** Rows for one table id. */
  function rowsOf(json, tableId) {
    const table = tablesOf(json)[tableId];
    return table && Array.isArray(table.data_rows) ? table.data_rows : [];
  }

  /** Full baseline object from a fetch response. */
  function parseBaseline(json) {
    const out = {
      globals: rowsOf(json, 'globals')[0] || null,
      subjects: rowsOf(json, 'subjects'),
      teachers: rowsOf(json, 'teachers'),
      classes: rowsOf(json, 'classes'),
      classrooms: rowsOf(json, 'classrooms'),
      groups: rowsOf(json, 'groups'),
      divisions: rowsOf(json, 'divisions'),
      lessons: rowsOf(json, 'lessons'),
      cards: rowsOf(json, 'cards'),
      periods: rowsOf(json, 'periods'),
      daysdefs: rowsOf(json, 'daysdefs'),
      weeksdefs: rowsOf(json, 'weeksdefs'),
      termsdefs: rowsOf(json, 'termsdefs'),
      cdefs: {}
    };
    Object.keys(tablesOf(json)).forEach(function (id) {
      out.cdefs[id] = tablesOf(json)[id].cdefs || [];
    });
    return out;
  }

  /** Disposable subject: exact name, else the newest edupageid-less row. */
  function findTestSubject(subjects) {
    const exact = (subjects || []).find(function (s) { return s.name === CONFIG.testSubjectName; });
    if (exact) return exact;
    const local = (subjects || []).filter(function (s) { return !s.edupageid; });
    return local.length ? local[local.length - 1] : null;
  }

  /** Resolve ECA-6AN + Instalacoes Eletricas + QUA/14 -> {klass, subject, lesson, card}. */
  function findTarget(baseline) {
    if (!baseline) return null;
    const klass = baseline.classes.find(function (c) { return c.short === CONFIG.targetClassShort; }) || null;
    const subject = baseline.subjects.find(function (s) {
      return CONFIG.targetSubjectPrefix.test(s.name || '') && CONFIG.targetSubjectRe.test(s.name || '');
    }) || null;
    const out = { klass: klass, subject: subject, lesson: null, card: null, reason: null };
    if (!klass) { out.reason = 'class ' + CONFIG.targetClassShort + ' not found'; return out; }
    if (!subject) { out.reason = 'subject not found'; return out; }
    const lessons = baseline.lessons.filter(function (l) {
      return (l.classids || []).indexOf(klass.id) !== -1 && l.subjectid === subject.id;
    });
    for (let i = 0; i < lessons.length; i += 1) {
      const cards = baseline.cards.filter(function (c) {
        return c.lessonid === lessons[i].id && c.days === CONFIG.targetDay &&
          c.period === CONFIG.targetPeriod;
      });
      if (cards.length) {
        out.lesson = lessons[i];
        out.card = cards[0];
        return out;
      }
    }
    out.reason = 'no card at days ' + CONFIG.targetDay + ' period ' + CONFIG.targetPeriod;
    return out;
  }

  /** Normalize the merge/replace outcome for a partial update. */
  function evaluateMerge(before, after, fields) {
    if (!after) return { value: 'deleted', lost: fields.slice(), changed: [] };
    const lost = fields.filter(function (f) { return !isEmpty(before[f]) && isEmpty(after[f]); });
    const changed = fields.filter(function (f) { return stable(before[f]) !== stable(after[f]); });
    return { value: (lost.length || changed.length) ? 'replace' : 'merge', lost: lost, changed: changed };
  }

  /** Compact response for logs/report. */
  function summarizeResponse(json) {
    if (!json) return null;
    if (json.e) return { error: apiError(json) };
    const r = json.r || {};
    return {
      type: r.type || null,
      dbid: r.dbid || null,
      data: r.data || null,
      tables: Array.isArray(r.tables)
        ? r.tables.map(function (t) { return { id: t.id, rows: (t.data_rows || []).length }; })
        : null,
      ce: json.ce || json.changeEvents || null
    };
  }

  /** Fetch one table's rows. */
  async function fetchRows(table, fields, docId) {
    const needed = {};
    needed[table] = fields;
    const call = await sendProbe({ op: 'fetch', needed_part: needed, needed_combos: {} },
      docId || S.ttgpid);
    return rowsOf(call.json, table);
  }

  /** Re-read the test subject so a manual UI edit is not overwritten with a stale snapshot. */
  async function refreshTestSubject() {
    const rows = await fetchRows('subjects', SUBJECT_FIELDS, S.ttgpid);
    if (S.baseline) S.baseline.subjects = rows;
    let row = null;
    if (S.testSubjectId) {
      row = rows.find(function (s) { return s.id === S.testSubjectId; }) || null;
    } else {
      row = findTestSubject(rows);
    }
    S.testSubject = row;
    if (row) S.testSubjectId = row.id;
    return row;
  }

  // ---------------------------------------------------------------- steps

  /** Build one step with mutable probe state. */
  function mk(def) {
    return Object.assign({
      status: 'pending',
      conclusion: '',
      request: null,
      data: null,
      restore: null,
      cleanupIds: null
    }, def);
  }

  /** Probe plan. Ordered; blocked steps must be skipped explicitly. */
  function defineSteps() {
    return [
      mk({
        id: 'S0',
        title: 'Baseline do documento',
        risk: 'read',
        why: 'Carrega todas as tabelas, resolve o sujeito descartavel e o card alvo (ECA-6AN / QUA 14).',
        desc: function () {
          return { op: 'fetch', needed_part: BASELINE_PART, needed_combos: {} };
        },
        verify: async function (ctx, call) {
          const b = parseBaseline(call.json);
          S.baseline = b;
          S.testSubject = findTestSubject(b.subjects);
          S.testSubjectId = S.testSubject ? S.testSubject.id : null;
          S.target = findTarget(b);
          const g = b.globals || {};
          const bits = [
            'doc "' + (g.tt_name || '?') + '" v' + (g.tt_version || '?'),
            b.subjects.length + ' subjects',
            b.teachers.length + ' teachers',
            b.classes.length + ' classes',
            b.lessons.length + ' lessons',
            b.cards.length + ' cards'
          ];
          if (S.testSubject) bits.push('test subject ' + S.testSubject.id + ' "' + S.testSubject.name + '"');
          else bits.push('NENHUM sujeito descartavel encontrado');
          if (S.target && S.target.card) {
            bits.push('target lesson ' + S.target.lesson.id + ' / card ' + S.target.card.id);
          } else {
            bits.push('target nao resolvido: ' + ((S.target && S.target.reason) || '?'));
          }
          return { ok: true, conclusion: bits.join(' | '), data: { ttgpid: S.ttgpid } };
        }
      }),

      mk({
        id: 'S1',
        title: 'Escopo do catalogo (Gap 0) - opcional',
        risk: 'read',
        why: 'Le as disciplinas de OUTRO ttgpid e compara. Sem um segundo documento, clique Pular: o resto do plano nao depende disso.',
        requires: function (ctx) { return !!ctx.second; },
        blockedReason: 'Este teste é opcional. Se não tiver outro horário, clique em "Pular este teste".',
        docId: function () { return S.secondDocId; },
        desc: function () {
          return {
            op: 'fetch',
            needed_part: { globals: ['tt_name', 'tt_year'], subjects: SUBJECT_FIELDS },
            needed_combos: {}
          };
        },
        verify: async function (ctx, call) {
          const other = rowsOf(call.json, 'subjects');
          const mine = (S.baseline && S.baseline.subjects) || [];
          const byId = indexById(mine);
          const sameIdSameName = other.filter(function (s) {
            return byId[s.id] && byId[s.id].name === s.name;
          }).length;
          const nameSet = {};
          mine.forEach(function (s) { nameSet[normalizeText(s.name)] = true; });
          const nameOverlap = other.filter(function (s) { return nameSet[normalizeText(s.name)]; }).length;
          const testVisible = !!(S.testSubject && other.some(function (s) { return s.id === S.testSubject.id; }));
          let value;
          let conclusion;
          if (testVisible) {
            value = 'shared';
            conclusion = 'Catalogo COMPARTILHADO: sujeito de teste ' + S.testSubject.id +
              ' aparece no doc ' + S.secondDocId + '. Escrita em registry tem alcance de escola.';
          } else if (other.length && sameIdSameName >= Math.max(5, Math.min(mine.length, other.length) * 0.9)) {
            value = 'shared-ids';
            conclusion = 'Ids+nomes coincidem em ' + sameIdSameName + ' linhas. Provavel catalogo compartilhado ' +
              '(o sujeito de teste pode ser local).';
          } else if (!other.length) {
            value = 'unknown';
            conclusion = 'Segundo doc retornou 0 disciplinas (ttgpid errado ou sem permissao).';
          } else {
            value = 'document';
            conclusion = 'Conjuntos independentes (' + other.length + ' vs ' + mine.length +
              '; ' + sameIdSameName + ' ids iguais; ' + nameOverlap + ' nomes iguais). Provavel por documento.';
          }
          return {
            ok: true,
            conclusion: conclusion,
            finding: {
              key: 'catalog_scope',
              value: value,
              detail: {
                secondDoc: S.secondDocId,
                mine: mine.length,
                other: other.length,
                sameIdSameName: sameIdSameName,
                nameOverlap: nameOverlap,
                testSubjectVisible: testVisible
              }
            }
          };
        }
      }),

      mk({
        id: 'S2',
        title: 'update subjects: merge ou replace?',
        risk: 'write',
        needsTestSubject: true,
        why: 'Renomeia SO o name do sujeito descartavel. Se os outros campos sumirem, update substitui a linha inteira.',
        requires: function (ctx) { return !!(ctx.testSubject && ctx.testSubject.id); },
        blockedReason: 'Sem sujeito descartavel. Rode S0 ou crie um sujeito de teste.',
        before: function (ctx) { this.snapshot = clone(ctx.testSubject); },
        desc: function (ctx) {
          if (!ctx.testSubject) return null;
          return {
            op: 'update',
            data: { table: 'subjects', rows: [{ id: ctx.testSubject.id, name: String(ctx.testSubject.name) + ' [probe]' }] }
          };
        },        match: function (call) {
          return call.op === 'update' && call.table === 'subjects' &&
            Array.isArray(call.rows) && S.testSubject &&
            call.rows.some(function (r) { return r.id === S.testSubject.id; });
        },
        verify: async function (ctx, call) {
          const before = this.snapshot;
          const afterRows = await fetchRows('subjects', SUBJECT_FIELDS, ctx.docId);
          const after = afterRows.find(function (s) { return s.id === before.id; });
          if (!after) {
            return { ok: false, conclusion: 'Linha desapareceu apos o update.', finding: { key: 'subject_update', value: 'deleted', detail: {} } };
          }
          const fields = ['short', 'color', 'picture_url', 'constraints', 'timeoff', 'customfields',
            'contract_weight', 'temporary', 'temporary_key', 'edupageid', 'seminargroups'];
          const ev = evaluateMerge(before, after, fields);
          if (ev.value === 'replace') this.restore = { table: 'subjects', row: clone(before) };
          const touched = ev.lost.concat(ev.changed);
          const conclusion = ev.value === 'merge'
            ? 'MERGE: update parcial aceito; ' + fields.length + ' campos intocados preservados.'
            : 'REPLACE: update substituiu a linha; perdidos/alterados [' + touched.join(', ') +
              ']. Payload completo necessario.' + (this.restore ? ' Restore disponivel.' : '');
          if (this.restore) S.pendingRestore = { table: 'subjects', row: clone(before), reason: 'S2 replace' };
          return {
            ok: true,
            conclusion: conclusion,
            finding: {
              key: 'subject_update',
              value: ev.value,
              detail: { lost: ev.lost, changed: ev.changed, afterName: after.name }
            }
          };
        }
      }),

      mk({
        id: 'S3',
        title: 'short duplicado e permitido?',
        risk: 'write',
        needsTestSubject: true,
        why: 'Cria outra disciplina com o mesmo short do sujeito de teste. Decide se short pode ser chave de resolver.',
        requires: function (ctx) { return !!(ctx.testSubject && ctx.testSubject.short); },
        blockedReason: 'Sujeito de teste sem short.',
        before: function () { this.name = 'probe-dup-' + stamp(); },
        desc: function (ctx) {
          if (!ctx.testSubject || !ctx.testSubject.short) return null;
          if (!this.name) this.name = 'probe-dup-' + stamp();
          return {
            op: 'add',
            data: { table: 'subjects', rows: [{ name: this.name, short: ctx.testSubject.short }] }
          };
        },
        match: function (call) {
          return call.op === 'add' && call.table === 'subjects';
        },
        verify: async function (ctx, call) {
          const ids = (call.json && call.json.r && call.json.r.data) || [];
          const rows = await fetchRows('subjects', SUBJECT_FIELDS, ctx.docId);
          const dupes = rows.filter(function (s) { return s.short === ctx.testSubject.short; });
          const value = ids.length ? (dupes.length > 1 ? 'allowed' : 'unknown') : 'rejected';
          this.cleanupIds = ids.slice();
          if (ids.length) S.cleanupQueue.push({ table: 'subjects', ids: ids, reason: 'S3 duplicate short', docId: S.ttgpid });
          return {
            ok: true,
            conclusion: value === 'allowed'
              ? 'PERMITIDO: ' + dupes.length + ' disciplinas com short "' + ctx.testSubject.short + '".'
              : value === 'rejected'
                ? 'REJEITADO: o servidor nao devolveu id.'
                : 'INCONCLUSIVO: criou id mas a contagem nao subiu.',
            finding: {
              key: 'duplicate_short',
              value: value,
              detail: { short: ctx.testSubject.short, ids: ids, rowsWithShort: dupes.map(function (s) { return s.id; }) }
            }
          };
        }
      }),

      mk({
        id: 'S4',
        title: 'update cards parcial: merge ou replace?',
        risk: 'write',
        why: 'Reenvia o card alvo com APENAS classroomids (mesmo valor). Se period/days/weeks sumirem, update substitui a linha.',
        requires: function (ctx) { return !!(ctx.target && ctx.target.card); },
        blockedReason: 'Card alvo nao resolvido (ECA-6AN / QUA / periodo 14).',
        before: function (ctx) { this.snapshot = clone(ctx.target.card); },
        desc: function (ctx) {
          if (!ctx.target || !ctx.target.card) return null;
          return {
            op: 'update',
            data: {
              table: 'cards',
              rows: [{ id: ctx.target.card.id, classroomids: clone(ctx.target.card.classroomids || []) }]
            }
          };
        },
        match: function (call) {
          return call.op === 'update' && call.table === 'cards' &&
            Array.isArray(call.rows) && S.target && S.target.card &&
            call.rows.some(function (r) { return r.id === S.target.card.id; });
        },
        verify: async function (ctx, call) {
          const before = this.snapshot;
          const cards = await fetchRows('cards', CARD_FIELDS, ctx.docId);
          const after = cards.find(function (c) { return c.id === before.id; });
          if (!after) {
            return { ok: false, conclusion: 'Card desapareceu apos o update.', finding: { key: 'card_update', value: 'deleted', detail: {} } };
          }
          const fields = ['lessonid', 'period', 'days', 'weeks', 'locked'];
          const ev = evaluateMerge(before, after, fields);
          if (ev.value === 'replace') this.restore = { table: 'cards', row: clone(before) };
          const conclusion = ev.value === 'merge'
            ? 'MERGE: update parcial de card aceito; period/days/weeks/locked preservados.'
            : 'REPLACE: card substituido; perdidos/alterados [' + ev.lost.concat(ev.changed).join(', ') +
              ']. RESTAURE AGORA.' + (this.restore ? '' : ' (sem payload de restore)');
          if (this.restore) S.pendingRestore = { table: 'cards', row: clone(before), reason: 'S4 replace' };
          return {
            ok: true,
            conclusion: conclusion,
            finding: {
              key: 'card_update',
              value: ev.value,
              detail: { lost: ev.lost, changed: ev.changed, after: clone(after) }
            }
          };
        }
      }),

      mk({
        id: 'S5',
        title: 'delete subjects: contrato e retorno',
        risk: 'write',
        needsTestSubject: true,
        why: 'Apaga o sujeito descartavel. Captura o shape da resposta e limpa o teste.',
        requires: function (ctx) { return !!(ctx.testSubject && ctx.testSubject.id); },
        blockedReason: 'Sem sujeito descartavel para apagar.',
        desc: function (ctx) {
          if (!ctx.testSubject) return null;
          return { op: 'remove', data: { table: 'subjects', ids: [ctx.testSubject.id] } };
        },
        match: function (call) {
          return call.op === 'remove' && call.table === 'subjects' &&
            Array.isArray(call.rows) && S.testSubject &&
            call.rows.some(function (r) { return r.id === S.testSubject.id; });
        },
        verify: async function (ctx, call) {
          const rows = await fetchRows('subjects', SUBJECT_FIELDS, ctx.docId);
          const still = rows.find(function (s) { return s.id === this.id; }, ctx.testSubject);
          const data = (call.json && call.json.r && call.json.r.data) || null;
          return {
            ok: !still,
            conclusion: still
              ? 'Ainda presente apos delete.'
              : 'OK: linha removida. r.data=' + JSON.stringify(data) + '.',
            finding: { key: 'subject_delete', value: still ? 'failed' : 'ok', detail: { returned: data } }
          };
        }
      }),

      mk({
        id: 'S6',
        title: 'add multi-row: ordem dos ids',
        risk: 'write',
        why: 'Cria duas disciplinas no mesmo rows[]. Verifica se r.data preserva a ordem e se e tudo-ou-nada.',
        before: function () {
          this.names = ['probe-m1-' + stamp(), 'probe-m2-' + stamp()];
        },
        desc: function () {
          const sfx = stamp();
          return {
            op: 'add',
            data: {
              table: 'subjects',
              rows: [
                { name: this.names[0], short: 'PM1' + sfx },
                { name: this.names[1], short: 'PM2' + sfx }
              ]
            }
          };
        },
        match: function (call) { return call.op === 'add' && call.table === 'subjects'; },
        verify: async function (ctx, call) {
          const ids = (call.json && call.json.r && call.json.r.data) || [];
          const rows = await fetchRows('subjects', SUBJECT_FIELDS, ctx.docId);
          const created = ids.map(function (id) { return rows.find(function (s) { return s.id === id; }); });
          const expected = this.names || [];
          const orderOk = ids.length === 2 && expected.length === 2 && created.every(Boolean) &&
            created[0].name === expected[0] && created[1].name === expected[1];
          this.cleanupIds = ids.slice();
          if (ids.length) S.cleanupQueue.push({ table: 'subjects', ids: ids, reason: 'S6 multi-row', docId: S.ttgpid });
          return {
            ok: ids.length === 2,
            conclusion: ids.length === 2
              ? 'OK: 2 ids ' + JSON.stringify(ids) + '; ordem ' + (orderOk ? 'preservada' : 'NAO preservada') + '.'
              : 'Falha parcial: r.data=' + JSON.stringify(ids) + '.',
            finding: {
              key: 'multi_row_add',
              value: ids.length === 2 ? (orderOk ? 'ok-ordered' : 'ok-unordered') : 'partial',
              detail: { ids: ids, names: this.names, created: created.map(function (r) { return r && r.name; }) }
            }
          };
        }
      }),

      mk({
        id: 'S7',
        title: 'add classrooms: defaults',
        risk: 'write',
        why: 'Cria uma sala com name+short e le os defaults (edupageid, classids, constraints, timeoff).',
        before: function () {
          const sfx = stamp();
          this.name = 'Sala Probe ' + sfx;
          this.short = 'PRB' + sfx;
        },
        desc: function () {
          if (!this.name) {
            const sfx = stamp();
            this.name = 'Sala Probe ' + sfx;
            this.short = 'PRB' + sfx;
          }
          return { op: 'add', data: { table: 'classrooms', rows: [{ name: this.name, short: this.short }] } };
        },
        match: function (call) { return call.op === 'add' && call.table === 'classrooms'; },
        verify: async function (ctx, call) {
          const ids = (call.json && call.json.r && call.json.r.data) || [];
          const rows = await fetchRows('classrooms',
            ['id', 'name', 'short', 'edupageid', 'classids', 'constraints', 'timeoff', 'customfields'],
            ctx.docId);
          const row = ids.length ? rows.find(function (r) { return r.id === ids[0]; }) : null;
          this.cleanupIds = ids.slice();
          if (ids.length) S.cleanupQueue.push({ table: 'classrooms', ids: ids, reason: 'S7 classroom add', docId: S.ttgpid });
          return {
            ok: !!row,
            conclusion: row
              ? 'OK: ' + row.id + ' "' + row.name + '", edupageid="' + (row.edupageid || '') + '".'
              : 'Sem linha criada (r.data=' + JSON.stringify(ids) + ').',
            finding: {
              key: 'classroom_add',
              value: row ? 'ok' : 'failed',
              detail: row ? clone(row) : { ids: ids }
            }
          };
        }
      }),

      mk({
        id: 'S8',
        title: 'add classes: cascata de groups/divisions?',
        risk: 'write',
        why: 'Cria uma turma minima. Depois conta groups e divisions com aquele classid: a cascata existe?',
        before: function () {
          const sfx = stamp();
          this.name = 'PRB-' + sfx;
          this.short = 'PRB-' + sfx;
        },
        desc: function () {
          if (!this.name) {
            const sfx = stamp();
            this.name = 'PRB-' + sfx;
            this.short = 'PRB-' + sfx;
          }
          return { op: 'add', data: { table: 'classes', rows: [{ name: this.name, short: this.short }] } };
        },
        match: function (call) { return call.op === 'add' && call.table === 'classes'; },
        verify: async function (ctx, call) {
          const ids = (call.json && call.json.r && call.json.r.data) || [];
          const id = ids[0];
          const classes = await fetchRows('classes', ['id', 'name', 'short', 'edupageid'], ctx.docId);
          const groups = await fetchRows('groups', ['id', 'classid', 'name', 'entireclass', 'ascttdivision'], ctx.docId);
          const divisions = await fetchRows('divisions', ['classid', 'ascttdivision', 'groupids'], ctx.docId);
          const mineGroups = id ? groups.filter(function (g) { return g.classid === id; }) : [];
          const mineDivisions = id ? divisions.filter(function (d) { return d.classid === id; }) : [];
          const created = classes.find(function (c) { return c.id === id; });
          if (id) S.cleanupQueue.push({ table: 'classes', ids: [id], reason: 'S8 class add', warn: true, docId: S.ttgpid });
          return {
            ok: !!created,
            conclusion: created
              ? 'Classe ' + id + ' criada. groups=' + mineGroups.length + ', divisions=' +
                mineDivisions.length + ' => cascata ' + (mineGroups.length || mineDivisions.length ? 'SIM' : 'NAO') + '.'
              : 'Classe nao criada (r.data=' + JSON.stringify(ids) + ').',
            finding: {
              key: 'class_cascade',
              value: !created ? 'failed' : (mineGroups.length || mineDivisions.length ? 'cascade' : 'bare'),
              detail: {
                id: id || null,
                groups: mineGroups,
                divisions: mineDivisions
              }
            }
          };
        }
      }),

      mk({
        id: 'S9',
        title: 'add teachers (bloqueado de proposito)',
        risk: 'blocked',
        why: 'Linha de teacher criada pela API nasce com edupageid="" — sem login, sem substituicoes. ' +
          'Provisionamento real fica no admin do EduPage. Nao executavel pelo watcher.',
        desc: function () { return null; }
      }),

      mk({
        id: 'S10',
        title: 'Sandbox: baseline',
        risk: 'read',
        why: 'Carrega as tabelas de um documento de teste (duplicado). Habilita os passos de conteudo.',
        requires: function (ctx) { return !!ctx.sandbox; },
        blockedReason: 'Informe um ttgpid de sandbox em "Documentos".',
        docId: function () { return S.sandboxDocId; },
        desc: function () { return { op: 'fetch', needed_part: BASELINE_PART, needed_combos: {} }; },
        verify: async function (ctx, call) {
          S.sandboxBaseline = parseBaseline(call.json);
          const b = S.sandboxBaseline;
          return {
            ok: true,
            conclusion: 'sandbox: ' + b.subjects.length + ' subjects, ' + b.lessons.length + ' lessons, ' +
              b.cards.length + ' cards.',
            data: { sandbox: S.sandboxDocId }
          };
        }
      }),

      mk({
        id: 'S11',
        title: 'Sandbox: update lessons merge/replace',
        risk: 'write',
        why: 'Reenvia uma aula com apenas teacherids (mesmo valor). Se subjectid/classids/groupids sumirem, replace.',
        requires: function (ctx) { return !!(ctx.sandboxBaseline && ctx.sandboxBaseline.lessons.length); },
        blockedReason: 'Rode S10 primeiro.',
        docId: function () { return S.sandboxDocId; },
        before: function (ctx) {
          const lessons = ctx.sandboxBaseline.lessons || [];
          const pick = lessons.find(function (l) { return (l.teacherids || []).length; }) || lessons[0];
          this.lesson = pick ? clone(pick) : null;
        },
        desc: function () {
          if (!this.lesson) return null;
          return {
            op: 'update',
            data: { table: 'lessons', rows: [{ id: this.lesson.id, teacherids: clone(this.lesson.teacherids || []) }] }
          };
        },
        match: function (call) { return call.op === 'update' && call.table === 'lessons'; },
        verify: async function (ctx, call) {
          const before = this.lesson;
          const rows = await fetchRows('lessons', LESSON_FIELDS, ctx.sandboxDocId);
          const after = rows.find(function (l) { return l.id === before.id; });
          if (!after) return { ok: false, conclusion: 'Aula desapareceu.', finding: { key: 'lesson_update', value: 'deleted', detail: {} } };
          const fields = ['subjectid', 'classids', 'groupids', 'durationperiods', 'count', 'daysdefid', 'terms', 'bell'];
          const ev = evaluateMerge(before, after, fields);
          if (ev.value === 'replace') this.restore = { table: 'lessons', row: clone(before) };
          const conclusion = ev.value === 'merge'
            ? 'MERGE: update parcial de lesson aceito; campos intocados preservados.'
            : 'REPLACE: lesson substituida; perdidos/alterados [' + ev.lost.concat(ev.changed).join(', ') + '].';
          if (this.restore) S.pendingRestore = { table: 'lessons', row: clone(before), reason: 'S11 replace' };
          return {
            ok: true,
            conclusion: conclusion,
            finding: { key: 'lesson_update', value: ev.value, detail: { lost: ev.lost, changed: ev.changed, id: before.id } }
          };
        }
      }),

      mk({
        id: 'S12',
        title: 'Sandbox: add cards',
        risk: 'write',
        why: 'Cria um card solto numa aula existente. Captura id em r.data e o shape da linha.',
        requires: function (ctx) { return !!(ctx.sandboxBaseline && ctx.sandboxBaseline.lessons.length); },
        blockedReason: 'Rode S10 primeiro.',
        docId: function () { return S.sandboxDocId; },
        before: function (ctx) {
          const lessons = (ctx.sandboxBaseline.lessons || []).filter(function (l) { return (l.classids || []).length; });
          this.lesson = lessons.length ? clone(lessons[0]) : clone((ctx.sandboxBaseline.lessons || [])[0]);
        },
        desc: function () {
          if (!this.lesson) return null;
          return {
            op: 'add',
            data: {
              table: 'cards',
              rows: [{ lessonid: this.lesson.id, period: '15', days: '00100', weeks: '1', locked: false, classroomids: [] }]
            }
          };
        },
        match: function (call) { return call.op === 'add' && call.table === 'cards'; },
        verify: async function (ctx, call) {
          const ids = (call.json && call.json.r && call.json.r.data) || [];
          const rows = await fetchRows('cards', CARD_FIELDS, ctx.sandboxDocId);
          const card = ids.length ? rows.find(function (c) { return c.id === ids[0]; }) : null;
          S.sandboxCard = card ? card.id : null;
          if (S.sandboxCard) S.cleanupQueue.push({ table: 'cards', ids: [S.sandboxCard], reason: 'S12 add card', docId: S.sandboxDocId });
          return {
            ok: !!card,
            conclusion: card
              ? 'OK: card ' + card.id + ' em lesson ' + card.lessonid + ', period ' + card.period + '.'
              : 'Card nao criado (r.data=' + JSON.stringify(ids) + ').',
            finding: { key: 'card_add', value: card ? 'ok' : 'failed', detail: card ? clone(card) : { ids: ids } }
          };
        }
      }),

      mk({
        id: 'S13',
        title: 'Sandbox: delete cards',
        risk: 'write',
        why: 'Apaga o card criado em S12. Mede o contrato de delete e a integridade referencial.',
        requires: function () { return !!S.sandboxCard; },
        blockedReason: 'Rode S12 primeiro.',
        docId: function () { return S.sandboxDocId; },
        desc: function () {
          return S.sandboxCard ? { op: 'remove', data: { table: 'cards', ids: [S.sandboxCard] } } : null;
        },
        match: function (call) { return call.op === 'remove' && call.table === 'cards'; },
        verify: async function (ctx, call) {
          const rows = await fetchRows('cards', CARD_FIELDS, ctx.sandboxDocId);
          const still = rows.find(function (c) { return c.id === S.sandboxCard; });
          const data = (call.json && call.json.r && call.json.r.data) || null;
          return {
            ok: !still,
            conclusion: still ? 'Card ainda presente.' : 'OK: card removido. r.data=' + JSON.stringify(data) + '.',
            finding: { key: 'card_delete', value: still ? 'failed' : 'ok', detail: { id: S.sandboxCard, returned: data } }
          };
        }
      }),

      mk({
        id: 'S14',
        title: 'Sandbox: add lessons',
        risk: 'write',
        why: 'Cria uma aula minima no sandbox. Verifica se um card nasce junto e qual o shape da resposta.',
        requires: function (ctx) { return !!ctx.sandboxBaseline; },
        blockedReason: 'Rode S10 primeiro.',
        docId: function () { return S.sandboxDocId; },
        before: function (ctx) {
          const b = ctx.sandboxBaseline;
          this.subject = b.subjects.find(function (s) { return s.edupageid; }) || b.subjects[0];
          this.klass = b.classes.find(function (c) { return c.edupageid; }) || b.classes[0];
          this.teacher = b.teachers[0];
          this.weeks = b.weeksdefs.find(function (w) { return w.typ === 'all'; }) || b.weeksdefs[0];
          this.terms = b.termsdefs.find(function (t) { return t.typ === 'all'; }) || b.termsdefs[0];
          this.days = b.daysdefs[0];
        },
        desc: function () {
          if (!this.subject || !this.klass) return null;
          return {
            op: 'add',
            data: {
              table: 'lessons',
              rows: [{
                subjectid: this.subject.id,
                teacherids: this.teacher ? [this.teacher.id] : [],
                groupids: [],
                classids: [this.klass.id],
                count: 1,
                durationperiods: 1,
                classroomidss: [],
                termsdefid: this.terms ? this.terms.id : null,
                weeksdefid: this.weeks ? this.weeks.id : null,
                daysdefid: this.days ? this.days.id : null,
                terms: '111',
                seminargroup: null,
                bell: '',
                groupnames: [],
                classdata: {}
              }]
            }
          };
        },
        match: function (call) { return call.op === 'add' && call.table === 'lessons'; },
        verify: async function (ctx, call) {
          const ids = (call.json && call.json.r && call.json.r.data) || [];
          const lessons = await fetchRows('lessons', LESSON_FIELDS, ctx.sandboxDocId);
          const lesson = ids.length ? lessons.find(function (l) { return l.id === ids[0]; }) : null;
          S.sandboxLesson = lesson ? lesson.id : null;
          const cards = await fetchRows('cards', CARD_FIELDS, ctx.sandboxDocId);
          const mine = S.sandboxLesson ? cards.filter(function (c) { return c.lessonid === S.sandboxLesson; }) : [];
          if (S.sandboxLesson) S.cleanupQueue.push({ table: 'lessons', ids: [S.sandboxLesson], reason: 'S14 add lesson', warn: true, docId: S.sandboxDocId });
          return {
            ok: !!lesson,
            conclusion: lesson
              ? 'OK: lesson ' + lesson.id + '. Cards criados junto: ' + mine.length + '.'
              : 'Aula nao criada (r.data=' + JSON.stringify(ids) + ').',
            finding: {
              key: 'lesson_add',
              value: lesson ? (mine.length ? 'ok-with-card' : 'ok-no-card') : 'failed',
              detail: { lesson: lesson ? clone(lesson) : null, cards: mine }
            }
          };
        }
      }),

      mk({
        id: 'S15',
        title: 'Sandbox: delete lessons',
        risk: 'write',
        why: 'Apaga a aula criada. Testa se o servidor bloqueia delete com cards ou se cascateia.',
        requires: function () { return !!S.sandboxLesson; },
        blockedReason: 'Rode S14 primeiro.',
        docId: function () { return S.sandboxDocId; },
        desc: function () {
          return S.sandboxLesson ? { op: 'remove', data: { table: 'lessons', ids: [S.sandboxLesson] } } : null;
        },
        match: function (call) { return call.op === 'remove' && call.table === 'lessons'; },
        verify: async function (ctx, call) {
          const lessons = await fetchRows('lessons', LESSON_FIELDS, ctx.sandboxDocId);
          const still = lessons.find(function (l) { return l.id === S.sandboxLesson; });
          const cards = await fetchRows('cards', CARD_FIELDS, ctx.sandboxDocId);
          const orphan = cards.filter(function (c) { return c.lessonid === S.sandboxLesson; });
          const data = (call.json && call.json.r && call.json.r.data) || null;
          return {
            ok: !still,
            conclusion: still
              ? 'Aula ainda presente (delete bloqueado?).'
              : 'OK: lesson removida. cards orfaos=' + orphan.length + '. r.data=' + JSON.stringify(data) + '.',
            finding: {
              key: 'lesson_delete',
              value: still ? 'failed' : (orphan.length ? 'ok-with-orphans' : 'ok'),
              detail: { id: S.sandboxLesson, returned: data, orphanCards: orphan.map(function (c) { return c.id; }) }
            }
          };
        }
      })
    ];
  }

  // ---------------------------------------------------------------- engine

  /** Current step: first pending/failed/running. */
  function currentStep() {
    return S.steps.find(function (s) {
      return s.status === 'pending' || s.status === 'failed' || s.status === 'running';
    }) || null;
  }

  /** Context passed to step functions. */
  function ctx() {
    return {
      docId: S.ttgpid,
      second: S.secondDocId,
      sandbox: S.sandboxDocId,
      baseline: S.baseline,
      sandboxBaseline: S.sandboxBaseline,
      testSubject: S.testSubject,
      target: S.target
    };
  }

  /** Validate one step after its write/read. */
  async function runVerify(step, call) {
    try {
      const out = await step.verify(ctx(), call);
      step.status = out.ok === false ? 'failed' : 'done';
      step.conclusion = out.conclusion || '';
      step.data = out.data || null;
      if (out.finding) S.findings[out.finding.key] = out.finding;
      log('step', step.id, step.status, step.conclusion);
    } catch (e) {
      step.status = 'failed';
      step.conclusion = 'verify error: ' + e.message;
      log('verify error', step.id, e);
    }
    render();
  }

  /** Handle a write observed from the UI (manual path). */
  async function finishFromCall(step, call) {
    step.request = call;
    step.status = 'running';
    render();
    await runVerify(step, call);
  }

  /** Execute the current step (write requires confirm). */
  async function runCurrent(silent) {
    const step = currentStep();
    if (!step) return;
    if (step.risk === 'blocked') { log('step blocked', step.id); return; }
    if (step.needsTestSubject) {
      try { await refreshTestSubject(); } catch (e) { log('refresh test subject failed', e); }
    }
    const c = ctx();
    if (step.requires && !step.requires(c)) {
      step.conclusion = step.blockedReason || 'pre-requisito ausente';
      render();
      return;
    }
    if (step.before) await step.before.call(step, c);
    let desc;
    try { desc = step.desc(c); } catch (e) {
      step.status = 'failed';
      step.conclusion = 'build error: ' + e.message;
      render();
      return;
    }
    if (!desc) {
      step.conclusion = step.blockedReason || 'payload indisponivel';
      render();
      return;
    }
    if (step.risk === 'write' && !silent) {
      const docId = step.docId ? step.docId(c) : c.docId;
      S.confirm = {
        kind: 'run',
        stepId: step.id,
        text: 'Este teste vai ALTERAR o horário ' + docId + '. Confirmar?'
      };
      render();
      return;
    }
    step.status = 'running';
    render();
    let call;
    try {
      call = await sendProbe(desc, step.docId ? step.docId(c) : c.docId);
    } catch (e) {
      step.status = 'failed';
      step.conclusion = 'request error: ' + e.message;
      render();
      return;
    }
    step.request = call;
    const err = apiError(call.json);
    if (err) {
      step.status = 'failed';
      step.conclusion = 'O EduPage recusou: ' + err + '. Nada foi alterado. Me envie o relatório.';
      render();
      return;
    }
    await runVerify(step, call);
  }

  /** Skip the current step. */
  function skipCurrent() {
    const step = currentStep();
    if (!step) return;
    step.status = 'skipped';
    step.conclusion = 'skipped by operator';
    render();
  }

  /** Reset all probe state (keeps doc ids). */
  function reset() {
    S.baseline = null;
    S.sandboxBaseline = null;
    S.testSubject = null;
    S.target = null;
    S.sandboxCard = null;
    S.sandboxLesson = null;
    S.calls = [];
    S.findings = {};
    S.pendingRestore = null;
    S.cleanupQueue = [];
    S.confirm = null;
    S.testSubjectId = null;
    S.steps.forEach(function (s) {
      s.status = 'pending';
      s.conclusion = '';
      s.request = null;
      s.data = null;
      s.restore = null;
      s.cleanupIds = null;
    });
    render();
  }

  /** Restore a row wiped by replace semantics. */
  async function applyRestore(force) {
    const pending = S.pendingRestore;
    if (!pending) return;
    if (!force) {
      S.confirm = {
        kind: 'restore',
        text: 'Desfazer a alteração em ' + pending.table + ' ' + pending.row.id + '?'
      };
      render();
      return;
    }
    const desc = { op: 'update', data: { table: pending.table, rows: [pending.row] } };
    try {
      const call = await sendProbe(desc, S.ttgpid);
      const err = apiError(call.json);
      if (err) {
        log('restore failed', pending.table, pending.row.id, err);
        S.confirm = { kind: 'info', text: 'Desfazer falhou: ' + err + '. Me envie o relatório.' };
      } else {
        S.pendingRestore = null;
        log('restored', pending.table, pending.row.id);
      }
    } catch (e) {
      log('restore failed', e);
      S.confirm = { kind: 'info', text: 'Desfazer falhou: ' + e.message };
    }
    render();
  }

  /** Delete queued probe rows. */
  async function applyCleanup(force) {
    if (!S.cleanupQueue.length) return;
    if (!force) {
      const total = S.cleanupQueue.reduce(function (n, item) { return n + item.ids.length; }, 0);
      S.confirm = {
        kind: 'cleanup',
        text: 'Apagar ' + total + ' linha(s) de teste? Elas não são usadas em aulas.'
      };
      render();
      return;
    }
    // Keep every id the server refused, so the banner stays up instead of silently forgetting it.
    const queue = S.cleanupQueue.slice();
    const left = [];
    const errors = [];
    for (let i = 0; i < queue.length; i += 1) {
      const item = queue[i];
      const failedIds = [];
      for (let j = 0; j < item.ids.length; j += 1) {
        let err = null;
        try {
          const call = await sendProbe({ op: 'remove', data: { table: item.table, ids: [item.ids[j]] } },
            item.docId || S.ttgpid);
          err = apiError(call.json);
        } catch (e) {
          err = e.message;
        }
        if (err) {
          failedIds.push(item.ids[j]);
          errors.push(item.table + ' ' + item.ids[j] + ': ' + err);
          log('cleanup failed', item.table, item.ids[j], err);
        } else {
          log('cleanup', item.table, item.ids[j], item.docId || S.ttgpid);
        }
      }
      if (failedIds.length) left.push(Object.assign({}, item, { ids: failedIds }));
    }
    S.cleanupQueue = left;
    if (errors.length) {
      S.confirm = {
        kind: 'info',
        text: 'O EduPage não deixou apagar: ' + errors.join('; ') + '. Apague pela tela do EduPage.'
      };
    }
    render();
  }

  // ---------------------------------------------------------------- report

  /** Redact secrets before export. */
  function redact(value) {
    return JSON.parse(JSON.stringify(value, function (key, val) {
      return key === '__gsh' ? '<redacted>' : val;
    }));
  }

  /** Markdown report. */
  function reportMd() {
    const lines = [];
    const g = (S.baseline && S.baseline.globals) || {};
    lines.push('# EduPage probe report');
    lines.push('');
    lines.push('- Generated: ' + new Date().toISOString());
    lines.push('- Watcher: v' + VERSION);
    lines.push('- ttgpid: ' + S.ttgpid);
    lines.push('- Document: "' + (g.tt_name || '?') + '" v' + (g.tt_version || '?') +
      ' (' + (g.tt_year || '?') + ', datefrom ' + (g.tt_datefrom || '?') + ')');
    lines.push('- Second doc: ' + (S.secondDocId || 'none') +
      ' | Sandbox: ' + (S.sandboxDocId || 'none'));
    lines.push('');
    lines.push('## Findings');
    const keys = Object.keys(S.findings);
    if (!keys.length) lines.push('_none yet_');
    keys.forEach(function (k) {
      const f = S.findings[k];
      lines.push('- **' + k + '**: `' + f.value + '` — ' +
        (typeof f.detail === 'string' ? f.detail : JSON.stringify(f.detail)));
    });
    lines.push('');
    lines.push('## Steps');
    S.steps.forEach(function (st) {
      lines.push('');
      lines.push('### ' + st.id + ' — ' + st.title + ' — `' + st.status + '`');
      lines.push('');
      lines.push(st.conclusion || '_no conclusion_');
      if (st.request) {
        lines.push('');
        lines.push('Request:');
        lines.push('```json');
        lines.push(JSON.stringify(redact(st.request.payload ? st.request.payload.__args[2] : st.request.payload), null, 2));
        lines.push('```');
        lines.push('Response:');
        lines.push('```json');
        lines.push(JSON.stringify(summarizeResponse(st.request.json), null, 2));
        lines.push('```');
      }
    });
    if (S.pendingRestore) {
      lines.push('');
      lines.push('## PENDING RESTORE');
      lines.push('```json');
      lines.push(JSON.stringify(redact(S.pendingRestore), null, 2));
      lines.push('```');
    }
    if (S.cleanupQueue.length) {
      lines.push('');
      lines.push('## PENDING CLEANUP');
      S.cleanupQueue.forEach(function (item) {
        lines.push('- ' + item.table + ' (doc ' + (item.docId || S.ttgpid) + '): ' +
          item.ids.join(', ') + ' (' + item.reason + ')');
      });
    }
    return lines.join('\n');
  }

  /** Machine-readable report. */
  function reportJson() {
    return {
      generatedAt: new Date().toISOString(),
      watcher: VERSION,
      ttgpid: S.ttgpid,
      secondDocId: S.secondDocId,
      sandboxDocId: S.sandboxDocId,
      findings: S.findings,
      pendingRestore: S.pendingRestore,
      cleanupQueue: S.cleanupQueue,
      steps: S.steps.map(function (st) {
        return {
          id: st.id,
          title: st.title,
          risk: st.risk,
          status: st.status,
          conclusion: st.conclusion,
          request: st.request ? redact(st.request.payload) : null,
          response: st.request ? summarizeResponse(st.request.json) : null,
          data: st.data
        };
      })
    };
  }

  // ---------------------------------------------------------------- UI

  const UI = {};

  /** Build the floating panel once. */
  function buildUI() {
    const host = document.createElement('div');
    host.id = 'tt-probe-host';
    document.documentElement.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = [
      '<style>',
      ':host{all:initial}',
      '.panel{position:fixed;right:16px;bottom:16px;width:430px;max-height:78vh;display:flex;flex-direction:column;',
      'background:#0f1117;color:#e5e7eb;border:1px solid #312e81;border-radius:12px;',
      'font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;box-shadow:0 12px 40px rgba(0,0,0,.55);z-index:2147483647}',
      '.hdr{display:flex;align-items:center;gap:8px;padding:9px 10px;background:#1e1b4b;border-radius:12px 12px 0 0;cursor:move}',
      '.hdr b{font-size:12px;letter-spacing:.03em}',
      '.dot{width:8px;height:8px;border-radius:50%;background:#a78bfa;box-shadow:0 0 8px #a78bfa}',
      '.prog{margin-left:auto;color:#c4b5fd;font-size:11px}',
      '.body{padding:10px;overflow:auto;display:flex;flex-direction:column;gap:8px}',
      '.meta{color:#9ca3af;font-size:10.5px;display:flex;gap:6px;align-items:center;flex-wrap:wrap}',
      '.card{border:1px solid #27272a;border-radius:8px;padding:9px;background:#12141c}',
      '.row{display:flex;align-items:center;gap:6px;margin-bottom:4px}',
      '.badge{font-size:9.5px;padding:1px 6px;border-radius:99px;text-transform:uppercase;letter-spacing:.06em}',
      '.badge.read{background:#052e16;color:#4ade80;border:1px solid #166534}',
      '.badge.write{background:#3b0764;color:#e9d5ff;border:1px solid #6b21a8}',
      '.badge.blocked{background:#450a0a;color:#fca5a5;border:1px solid #7f1d1d}',
      '.sid{color:#6b7280;font-size:10px}',
      '.title{font-size:12.5px;font-weight:700;color:#f5f3ff;margin-bottom:2px}',
      '.doit{background:#1e1b4b;border:1px solid #6d28d9;border-radius:7px;padding:7px 9px;font-size:11.5px;color:#ede9fe;font-weight:700;margin:4px 0 6px}',
      '.why{color:#9ca3af;font-size:11px;margin-bottom:6px;white-space:pre-wrap}',
      '.howto{background:#111827;border:1px solid #374151;border-radius:7px;padding:6px 8px;font-size:10.5px;color:#cbd5e1}',
      '.howto ol{margin:4px 0 0 16px;padding:0}',
      '.howto li{margin:2px 0}',
      '.hint{font-size:10px;color:#6b7280;margin:4px 0 6px;line-height:1.4}',
      'pre.payload{margin:0 0 7px;padding:7px;background:#08090d;border:1px solid #1f2937;border-radius:6px;',
      'max-height:150px;overflow:auto;white-space:pre-wrap;word-break:break-word;color:#a5f3fc;font-size:10.5px}',
      '.actions{display:flex;gap:6px;flex-wrap:wrap}',
      'button{font:inherit;font-size:10.5px;padding:4px 8px;border-radius:6px;border:1px solid #4c1d95;',
      'background:#2e1065;color:#ede9fe;cursor:pointer}',
      'button:hover{background:#3b0764}',
      'button.warn{border-color:#7f1d1d;background:#450a0a;color:#fecaca}',
      'button.ghost{border-color:#374151;background:#111827;color:#9ca3af}',
      'button:disabled{opacity:.4;cursor:not-allowed}',
      '.conclusion{margin-top:6px;padding:6px;border-radius:6px;background:#0b1220;color:#bae6fd;font-size:10.8px;white-space:pre-wrap}',
      '.banner{margin-top:4px;padding:7px;border-radius:7px;font-size:10.8px;display:flex;gap:6px;align-items:center;flex-wrap:wrap}',
      '.banner.red{background:#450a0a;border:1px solid #b91c1c;color:#fecaca}',
      '.banner.amber{background:#451a03;border:1px solid #b45309;color:#fde68a}',
      'details{border:1px solid #1f2937;border-radius:7px;padding:5px 7px;background:#0b0d13}',
      'summary{cursor:pointer;color:#9ca3af;font-size:10.5px;outline:none}',
      '.cfg label{display:flex;gap:6px;align-items:center;margin:4px 0;font-size:10.5px;color:#9ca3af}',
      '.cfg input{flex:1;min-width:0;background:#08090d;border:1px solid #1f2937;color:#e5e7eb;',
      'border-radius:5px;padding:3px 5px;font:inherit;font-size:10.5px}',
      '.steplist .s{display:flex;gap:6px;padding:2px 0;font-size:10.5px;color:#9ca3af}',
      '.steplist .s.done{color:#86efac}.steplist .s.failed{color:#fca5a5}',
      '.steplist .s.skipped{color:#6b7280;text-decoration:line-through}',
      '.steplist .s.running{color:#c4b5fd}',
      '#log{max-height:110px;overflow:auto;font-size:10px;color:#6b7280;white-space:pre-wrap}',
      '.ftr{display:flex;gap:6px;padding:8px 10px;border-top:1px solid #1f2937;background:#0b0d13;border-radius:0 0 12px 12px}',
      '.ftr button{flex:1}',
      '.min .body,.min .ftr{display:none}',
      '</style>',
      '<div class="panel" id="panel">',
      '  <div class="hdr" id="hdr">',
      '    <span class="dot"></span><b>Testes do EduPage</b>',
      '    <span class="prog" id="prog">0 de 0</span>',
      '    <button class="ghost" data-action="min" style="padding:0 6px">-</button>',
      '  </div>',
      '  <div class="body" id="body">',
      '    <div class="meta"><span id="meta"></span><button class="ghost" data-action="rebaseline">reler</button></div>',
      '    <details class="howto" open><summary>Como usar (3 passos)</summary>',
      '      <ol><li>Leia a caixa roxa "O que fazer agora".</li>',
      '      <li>Clique no botão indicado. Se abrir uma confirmação, clique OK.</li>',
      '      <li>Espere o "Resultado" e siga para o próximo teste.</li></ol>',
      '      <div class="hint">No fim, clique em "Copiar relatório" e cole no chat.</div>',
      '    </details>',
      '    <div id="banner"></div>',
      '    <div class="card" id="stepCard">',
      '      <div class="row"><span class="badge" id="risk"></span><span class="sid" id="sid"></span></div>',
      '      <div class="title" id="title"></div>',
      '      <div class="doit" id="doit"></div>',
      '      <div class="why" id="why"></div>',
      '      <pre class="payload" id="payload"></pre>',
      '      <div class="actions" id="actions"></div>',
      '      <div class="conclusion" id="conclusion"></div>',
      '    </div>',
      '    <details class="cfg"><summary>Outros horários (opcional)</summary>',
      '      <div class="hint">Só preencha se tiver. "Outro horário" serve para comparar. "Horário de teste" é uma cópia onde criamos e apagamos coisas sem risco.</div>',
      '      <label>Outro horário <input id="secondDoc" placeholder="ex.: 12345678"></label>',
      '      <label>Horário de teste <input id="sandboxDoc" placeholder="ex.: 87654321"></label>',
      '      <button data-action="applyDocs">Salvar</button>',
      '      <button class="ghost" data-action="discover">Procurar sozinho</button>',
      '    </details>',
      '    <details class="steps"><summary>Passos</summary><div class="steplist" id="stepList"></div></details>',
      '    <details class="log"><summary>Log técnico</summary><div id="log"></div></details>',
      '  </div>',
      '  <div class="ftr">',
      '    <button data-action="copyMd">Copiar relatório</button>',
      '    <button data-action="copyJson">Copiar dados</button>',
      '    <button class="ghost" data-action="reset">recomeçar</button>',
      '  </div>',
      '</div>'
    ].join('');

    UI.host = host;
    UI.shadow = shadow;
    UI.panel = shadow.getElementById('panel');
    UI.hdr = shadow.getElementById('hdr');
    UI.prog = shadow.getElementById('prog');
    UI.meta = shadow.getElementById('meta');
    UI.banner = shadow.getElementById('banner');
    UI.risk = shadow.getElementById('risk');
    UI.sid = shadow.getElementById('sid');
    UI.title = shadow.getElementById('title');
    UI.doit = shadow.getElementById('doit');
    UI.why = shadow.getElementById('why');
    UI.payload = shadow.getElementById('payload');
    UI.actions = shadow.getElementById('actions');
    UI.conclusion = shadow.getElementById('conclusion');
    UI.stepList = shadow.getElementById('stepList');
    UI.log = shadow.getElementById('log');
    UI.secondDoc = shadow.getElementById('secondDoc');
    UI.sandboxDoc = shadow.getElementById('sandboxDoc');

    shadow.addEventListener('click', function (ev) {
      const btn = ev.target.closest('[data-action]');
      if (!btn) return;
      onAction(btn.getAttribute('data-action'));
    });

    makeDraggable();
  }

  /** Drag the panel by its header. */
  function makeDraggable() {
    let drag = null;
    UI.hdr.addEventListener('mousedown', function (ev) {
      if (ev.target.closest('button')) return;
      const rect = UI.panel.getBoundingClientRect();
      drag = { x: ev.clientX, y: ev.clientY, left: rect.left, top: rect.top };
      UI.panel.style.right = 'auto';
      UI.panel.style.bottom = 'auto';
      UI.panel.style.left = rect.left + 'px';
      UI.panel.style.top = rect.top + 'px';
      ev.preventDefault();
    });
    window.addEventListener('mousemove', function (ev) {
      if (!drag) return;
      UI.panel.style.left = (drag.left + ev.clientX - drag.x) + 'px';
      UI.panel.style.top = (drag.top + ev.clientY - drag.y) + 'px';
    });
    window.addEventListener('mouseup', function () { drag = null; });
  }

  /** Dispatch panel buttons. */
  async function onAction(action) {
    switch (action) {
      case 'min':
        S.minimized = !S.minimized;
        UI.panel.classList.toggle('min', S.minimized);
        return;
      case 'run': {
        const step = currentStep();
        if (S.confirm && S.confirm.kind === 'run' && step && S.confirm.stepId === step.id) {
          S.confirm = null;
          return runCurrent(true);
        }
        return runCurrent(false);
      }
      case 'confirm': {
        const pending = S.confirm;
        S.confirm = null;
        if (!pending) return;
        if (pending.kind === 'run') return runCurrent(true);
        if (pending.kind === 'restore') return applyRestore(true);
        if (pending.kind === 'cleanup') return applyCleanup(true);
        if (pending.kind === 'rebaseline') {
          reset();
          return runCurrent(true);
        }
        if (pending.kind === 'reset') {
          S.secondDocId = '';
          S.sandboxDocId = '';
          if (UI.secondDoc) UI.secondDoc.value = '';
          if (UI.sandboxDoc) UI.sandboxDoc.value = '';
          reset();
          return runCurrent(true);
        }
        return null;
      }
      case 'cancelConfirm':
        S.confirm = null;
        return render();
      case 'skip':
        return skipCurrent();
      case 'rebaseline':
        S.confirm = { kind: 'rebaseline', text: 'Isto apaga o progresso e começa de novo. Continuar?' };
        return render();
      case 'copyPayload': {
        const step = currentStep();
        if (!step) return;
        const desc = step.desc ? step.desc(ctx()) : null;
        return copyText(JSON.stringify(desc, null, 2), 'payload');
      }
      case 'restore':
        return applyRestore(false);
      case 'cleanup':
        return applyCleanup(false);
      case 'applyDocs':
        S.secondDocId = (UI.secondDoc.value || '').trim();
        S.sandboxDocId = (UI.sandboxDoc.value || '').trim();
        log('docs', { second: S.secondDocId, sandbox: S.sandboxDocId });
        return render();
      case 'discover': {
        const list = discoverDocs();
        if (!list.length) {
          log('nenhum outro horário encontrado nesta página');
          S.confirm = {
            kind: 'info',
            text: 'Nenhum outro horário encontrado. Abra outro horário no EduPage e copie o número da URL.'
          };
          return render();
        }
        UI.secondDoc.value = list[0];
        log('horários encontrados', list);
        return render();
      }
      case 'copyMd':
        return copyText(reportMd(), 'report.md');
      case 'copyJson':
        return copyText(JSON.stringify(reportJson(), null, 2), 'report.json');
      case 'reset':
        S.confirm = {
          kind: 'reset',
          text: 'Isto apaga o progresso dos testes. Os dados de teste já criados NÃO serão apagados. Continuar?'
        };
        return render();
      default:
        return null;
    }
  }

  /** Clipboard with fallback. */
  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      log(label + ' copiado');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (err) { /* ignore */ }
      ta.remove();
      log(label + ' copiado (fallback)');
    }
  }

  /** Render everything. */
  function render() {
    if (!UI.shadow) return;
    const done = S.steps.filter(function (s) { return s.status === 'done'; }).length;
    UI.prog.textContent = done + ' de ' + S.steps.length;
    UI.meta.textContent = 'horário ' + (S.ttgpid || '?') + ' | conexão ' + (S.gsh ? 'ok' : '?');
    if (UI.secondDoc && UI.shadow.activeElement !== UI.secondDoc) UI.secondDoc.value = S.secondDocId;
    if (UI.sandboxDoc && UI.shadow.activeElement !== UI.sandboxDoc) UI.sandboxDoc.value = S.sandboxDocId;

    renderBanner();
    const step = currentStep();
    if (step && S.lastStepId !== step.id) {
      S.lastStepId = step.id;
      log('NEXT', step.id + ' — ' + ((step.plain && step.plain.title) || step.title));
    }
    if (!step) {
      UI.risk.className = 'badge read';
      UI.risk.textContent = 'fim';
      UI.sid.textContent = '';
      UI.title.textContent = 'Testes concluídos';
      UI.doit.textContent = '';
      UI.why.textContent = 'Clique em "Copiar relatório" e cole no chat.';
      UI.payload.textContent = '';
      UI.actions.innerHTML = '';
      UI.conclusion.textContent = '';
    } else {
      const p = step.plain || {};
      const riskLabel = step.risk === 'write' ? 'vai alterar'
        : step.risk === 'blocked' ? 'não fazer' : 'só leitura';
      UI.risk.className = 'badge ' + step.risk;
      UI.risk.textContent = riskLabel;
      UI.sid.textContent = step.id;
      UI.title.textContent = p.title || step.title;
      UI.doit.textContent = p.action || '';
      const lines = [];
      if (p.what || step.why) lines.push(p.what || step.why);
      if (p.good) lines.push('Se der certo: ' + p.good);
      if (p.bad) lines.push('Se não: ' + p.bad);
      UI.why.textContent = lines.join('\n');
      let payload = '';
      try {
        const desc = step.desc ? step.desc(ctx()) : null;
        payload = desc ? JSON.stringify(desc, null, 2) : '(nada a enviar neste passo)';
      } catch (e) {
        payload = 'erro ao montar: ' + e.message;
      }
      UI.payload.textContent = payload;
      UI.conclusion.textContent = step.conclusion
        ? 'Resultado: ' + plainConclusion(step.conclusion) : '';
      renderActions(step);
    }
    renderSteps();
    renderLog();
  }

  /** Banner for restore/cleanup obligations. */
  function renderBanner() {
    UI.banner.innerHTML = '';
    if (S.confirm) {
      const div = document.createElement('div');
      div.className = 'banner amber';
      const span = document.createElement('span');
      span.textContent = S.confirm.text;
      div.appendChild(span);
      if (S.confirm.kind !== 'info') {
        const yes = document.createElement('button');
        yes.className = 'warn';
        yes.setAttribute('data-action', 'confirm');
        yes.textContent = S.confirm.kind === 'run' ? 'Confirmar teste'
          : S.confirm.kind === 'restore' ? 'Confirmar desfazer'
            : S.confirm.kind === 'cleanup' ? 'Confirmar apagar'
              : 'Confirmar';
        div.appendChild(yes);
      }
      const no = document.createElement('button');
      no.className = 'ghost';
      no.setAttribute('data-action', 'cancelConfirm');
      no.textContent = S.confirm.kind === 'info' ? 'OK' : 'Cancelar';
      div.appendChild(no);
      UI.banner.appendChild(div);
    }
    if (S.pendingRestore) {
      const div = document.createElement('div');
      div.className = 'banner red';
      const span = document.createElement('span');
      span.textContent = 'Precisamos desfazer uma alteração em ' + S.pendingRestore.table + ' ' + S.pendingRestore.row.id;
      const btn = document.createElement('button');
      btn.className = 'warn';
      btn.setAttribute('data-action', 'restore');
      btn.textContent = 'Desfazer agora';
      div.appendChild(span);
      div.appendChild(btn);
      UI.banner.appendChild(div);
    }
    if (S.cleanupQueue.length) {
      const total = S.cleanupQueue.reduce(function (n, item) { return n + item.ids.length; }, 0);
      const div = document.createElement('div');
      div.className = 'banner amber';
      const span = document.createElement('span');
      span.textContent = 'Ficaram ' + total + ' linha(s) de teste para apagar.';
      const btn = document.createElement('button');
      btn.setAttribute('data-action', 'cleanup');
      btn.textContent = 'Apagar testes';
      div.appendChild(span);
      div.appendChild(btn);
      UI.banner.appendChild(div);
    }
  }

  /** Buttons for the current step. */
  function renderActions(step) {
    UI.actions.innerHTML = '';
    const add = function (label, action, cls, disabled) {
      const btn = document.createElement('button');
      btn.textContent = label;
      btn.setAttribute('data-action', action);
      if (cls) btn.className = cls;
      if (disabled) btn.disabled = true;
      UI.actions.appendChild(btn);
    };
    if (step.risk !== 'blocked') {
      add(step.risk === 'write' ? 'Executar este teste' : 'Ler agora', 'run',
        step.risk === 'write' ? 'warn' : '');
    }
    if (step.desc) add('Copiar dados', 'copyPayload', 'ghost');
    add('Pular este teste', 'skip', 'ghost');
  }

  /** Step list with status glyphs. */
  function renderSteps() {
    if (!UI.stepList) return;
    UI.stepList.innerHTML = '';
    S.steps.forEach(function (st) {
      const row = document.createElement('div');
      row.className = 's ' + st.status;
      const glyph = st.status === 'done' ? '✓' : st.status === 'failed' ? '✕' :
        st.status === 'skipped' ? '–' : st.status === 'running' ? '…' : '·';
      row.textContent = glyph + ' ' + st.id + ' ' + st.title;
      UI.stepList.appendChild(row);
    });
  }

  /** Last calls. */
  function renderLog() {
    if (!UI.log) return;
    const recent = S.calls.slice(-12).map(function (c) {
      const sum = summarizeResponse(c.response);
      const detail = sum && sum.data ? ' data=' + JSON.stringify(sum.data) :
        sum && sum.error ? ' error=' + sum.error :
          sum && sum.tables ? ' tables=' + sum.tables.map(function (t) { return t.id + ':' + t.rows; }).join(',') : '';
      return c.at.slice(11, 19) + ' ' + (c.origin === 'probe' ? 'P' : 'U') + ' ' +
        (c.op || '?') + ' ' + (c.table || '') + detail;
    });
    UI.log.textContent = recent.join('\n') || '(vazio)';
  }

  // ---------------------------------------------------------------- boot

  /** Public API. */
  const api = {
    version: VERSION,
    state: S,
    status: function () {
      const step = currentStep();
      return {
        ttgpid: S.ttgpid,
        step: step ? { id: step.id, title: step.title, risk: step.risk, status: step.status } : null,
        progress: S.steps.filter(function (s) { return s.status === 'done'; }).length + '/' + S.steps.length,
        findings: S.findings,
        pendingRestore: S.pendingRestore,
        cleanupQueue: S.cleanupQueue,
        confirm: S.confirm
      };
    },
    run: function () { return runCurrent(false); },
    runSilent: function () { return runCurrent(true); },
    confirm: function () { return onAction('confirm'); },
    cancel: function () { return onAction('cancelConfirm'); },
    discover: discoverDocs,
    skip: skipCurrent,
    verify: function () { return runCurrent(false); },
    reset: reset,
    reportMd: reportMd,
    reportJson: reportJson,
    copyMd: function () { return copyText(reportMd(), 'report.md'); },
    copyJson: function () { return copyText(JSON.stringify(reportJson(), null, 2), 'report.json'); },
    restore: applyRestore,
    cleanup: applyCleanup,
    steps: function () { return S.steps; }
  };

  /** Install hooks + panel and auto-run the baseline. */
  function init() {
    S.ttgpid = getTtgpid();
    if (!S.ttgpid) {
      console.error('[probe] ttgpid nao encontrado na URL. Abra timetable/online.php?ttgpid=<ID>.');
      return;
    }
    S.gsh = scanWindowForGsh() || scanScriptsForGsh();
    S.steps = defineSteps();
    S.steps.forEach(function (step) { step.plain = PLAIN[step.id] || null; });
    installFetchHook();
    installXhrHook();
    buildUI();
    window.__ttProbe = api;
    render();
    log('instalado', VERSION, 'doc', S.ttgpid, 'gsh', S.gsh ? 'ok' : 'pendente');
    setTimeout(function () {
      const step = currentStep();
      if (step && step.id === 'S0') runCurrent(true);
    }, 350);
  }

  init();
})();
