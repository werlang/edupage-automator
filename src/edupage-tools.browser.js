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
 * Layout: one tab per tool (Professores · Disciplinas · Salas). Each tab is file → numbers →
 * one primary action; lists and warnings are collapsed; confirmations and messages live in
 * the footer. Loading a file runs the read-only comparison automatically.
 *
 * Tools
 * -----
 * 1. Professores disponíveis: sets `teachers.timeoff` to `[[["1"]]]` (available in every
 *    period) for every teacher that has a blocked slot.
 * 2. Distribuição (CSV): reads one or more "DISTRIBUIÇÃO DISCIPLINAS - Planejamento" exports
 *    (merged into one batch) and returns
 *    JSON {disciplina, turma, grupo?, professorS1, professorS2, totalPeriodosSemanais, duracaoEad}
 *    from columns C, F, Q, V, AG, AJ. Read-only; never touches EduPage.
 *    Column D "Turma conjunta A/B" binds rows of both courses with the same discipline name:
 *    `turmaConjunta = {cursos, turmas, prefixo:"TSI1/ECA8"}` (lower year first).
 * 3. Criar disciplinas: from that JSON, adds one `subjects` row per distinct (turma prefix,
 *    discipline): name "ECA1 - Cálculo I", short "ECA1-CalI" (initials, or first 3 letters for
 *    one word, plus Roman numerals, no accents; prefix = course + year of the turma), then sets
 *    `constraints.distributionlevel = "off"` (no weekly distribution). Skips names
 *    that already exist; preview + confirm + verify + undo.
 * 4. Salas (CSV "Alocação Salas de Aula - Salas"): adds one `classrooms` row per real room —
 *    name "<Bloco> - <Sala>", short "Abreviação". Aggregation rows ("Agrega …") are not created;
 *    they are expanded into their member rooms for the subject-room mapping.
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
    csv: null,
    subjectPlan: null,
    createdSubjects: null,
    roomsCsv: null,
    roomPlan: null,
    createdRooms: null,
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

  // ---------------------------------------------------------------- CSV: distribuição de disciplinas

  /**
   * Columns read from the "DISTRIBUIÇÃO DISCIPLINAS - Planejamento" sheet export, by column
   * letter. `expect` must match the header cell; a mismatch is reported as a warning.
   */
  const DIST_COLUMNS = [
    { key: 'disciplina', col: 'C', expect: /^Disciplina$/ },
    { key: 'turmaGrupo', col: 'F', expect: /^Turma\s*\/\s*Grupo$/ },
    { key: 'professorS1', col: 'Q', expect: /^Professor \(S1\)/ },
    { key: 'professorS2', col: 'V', expect: /^Professor \(S2\)/ },
    { key: 'totalPeriodosSemanais', col: 'AG', expect: /^Total de Per[ií]odos semanais/ },
    { key: 'duracaoEad', col: 'AJ', expect: /Per[ií]odos semanais EAD/ }
  ];

  /**
   * Parse RFC 4180 CSV (quoted fields, "" escapes, newlines inside quotes).
   * @param {string} text
   * @returns {string[][]}
   */
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    const s = String(text).replace(/^﻿/, '');
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (quoted) {
        if (ch === '"' && s[i + 1] === '"') { field += '"'; i += 1; }
        else if (ch === '"') quoted = false;
        else field += ch;
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ',') {
        row.push(field); field = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && s[i + 1] === '\n') i += 1;
        row.push(field); rows.push(row); row = []; field = '';
      } else {
        field += ch;
      }
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  /** Spreadsheet column letter ("A", "AG") -> 0-based index. */
  function colIndex(letters) {
    return letters.toUpperCase().split('').reduce(function (n, c) { return n * 26 + (c.charCodeAt(0) - 64); }, 0) - 1;
  }

  /**
   * pt-BR number ("7,00", "4,0", "2") -> Number, or null when not a plain number.
   * @param {string} value
   * @returns {number|null}
   */
  function parseNumberPt(value) {
    const v = String(value == null ? '' : value).trim();
    if (!/^-?\d+(,\d+)?$/.test(v)) return null;
    return Number(v.replace(',', '.'));
  }

  /** EAD duration: the cell value when it is an integer ("1", "1,0"), else 0 ("1,6", "8s", ""). */
  function eadDuration(value) {
    const n = parseNumberPt(value);
    return n !== null && Number.isInteger(n) ? n : 0;
  }

  /**
   * Discipline name without the curriculum prefix:
   * "Matriz 451/2024-1 - Física - Mecânica" -> "Física - Mecânica".
   * @param {string} value
   * @returns {string}
   */
  function disciplineName(value) {
    return String(value).replace(/^Matriz\s+\S+\s+-\s+/i, '').trim();
  }

  /**
   * Split "INF-1AM/G1" into {turma:"INF-1AM", grupo:"G1"}; grupo is omitted when absent.
   * @param {string|null} value
   * @returns {{turma:string|null, grupo?:string}}
   */
  function splitTurmaGrupo(value) {
    const v = textOrNull(value);
    if (!v) return { turma: null };
    const idx = v.indexOf('/');
    if (idx === -1) return { turma: v };
    const out = { turma: v.slice(0, idx).trim() || null };
    const grupo = v.slice(idx + 1).trim();
    if (grupo) out.grupo = grupo;
    return out;
  }

  /** Trimmed cell, or null when empty. */
  function textOrNull(value) {
    const v = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return v ? v : null;
  }

  /**
   * Extract the important fields of every discipline row.
   * Rows without "Disciplina" (formula filler rows) are skipped and counted.
   * @param {string} text CSV content
   * @param {string} [source] file name, echoed in the output
   * @returns {{source:string|null, headerRow:number, total:number, skippedRows:number,
   *   warnings:string[], disciplinas:object[]}}
   */
  function parseDistribution(text, source) {
    const rows = parseCsv(text);
    const cIdx = colIndex('C');
    const headerIdx = rows.findIndex(function (r) { return String(r[cIdx] || '').trim() === 'Disciplina'; });
    if (headerIdx === -1) throw new Error('cabeçalho não encontrado (nenhuma linha com "Disciplina" na coluna C)');
    const header = rows[headerIdx];
    const warnings = [];
    DIST_COLUMNS.forEach(function (c) {
      const h = String(header[colIndex(c.col)] || '').replace(/\s+/g, ' ').trim();
      if (!c.expect.test(h)) warnings.push('Coluna ' + c.col + ' (' + c.key + ') tem o cabeçalho "' + h + '", não o esperado.');
    });
    const disciplinas = [];
    let skipped = 0;
    for (let i = headerIdx + 1; i < rows.length; i += 1) {
      const r = rows[i];
      const disciplina = textOrNull(r[cIdx]);
      if (!disciplina) { skipped += 1; continue; }
      const totalRaw = r[colIndex('AG')];
      const total = parseNumberPt(totalRaw);
      if (total === null) warnings.push('Linha ' + (i + 1) + ': total de períodos "' + totalRaw + '" não é número.');
      const tg = splitTurmaGrupo(r[colIndex('F')]);
      if (!tg.turma || !/^[A-Z]+-\d+[A-Z]+$/.test(tg.turma)) {
        warnings.push('Linha ' + (i + 1) + ': turma "' + (tg.turma || '') + '" incompleta na planilha.');
      }
      const item = { disciplina: disciplineName(disciplina), turma: tg.turma };
      if (tg.grupo) item.grupo = tg.grupo;
      // Column D "Turma conjunta ECA/TSI": the pair is bound later by bindJointClasses().
      const joint = String(r[colIndex('D')] || '').match(/turma\s+conjunta\s+([A-Za-z]+)\s*\/\s*([A-Za-z]+)/i);
      if (joint) item.turmaConjunta = { cursos: [joint[1].toUpperCase(), joint[2].toUpperCase()] };
      disciplinas.push(Object.assign(item, {
        professorS1: textOrNull(r[colIndex('Q')]),
        professorS2: textOrNull(r[colIndex('V')]),
        totalPeriodosSemanais: total,
        duracaoEad: eadDuration(r[colIndex('AJ')])
      }));
    }
    return {
      source: source || null,
      headerRow: headerIdx + 1,
      total: disciplinas.length,
      skippedRows: skipped,
      warnings: warnings,
      disciplinas: disciplinas
    };
  }

  /**
   * Accept a previously exported distribution JSON ({disciplinas:[…]} or a bare array).
   * @param {string} text
   * @param {string} source
   */
  function distributionFromJson(text, source) {
    const data = JSON.parse(text);
    const list = Array.isArray(data) ? data : data && data.disciplinas;
    if (!Array.isArray(list)) throw new Error('JSON sem lista "disciplinas"');
    const bad = list.filter(function (d) { return !d || typeof d.disciplina !== 'string' || !d.disciplina.trim(); });
    if (bad.length) throw new Error(bad.length + ' item(ns) sem "disciplina"');
    return { source: source, headerRow: null, total: list.length, skippedRows: 0,
      warnings: (data && data.warnings) || [], disciplinas: list };
  }

  /** Read one File as UTF-8 text. */
  function readText(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { reject(new Error('não consegui ler o arquivo')); };
      reader.readAsText(file, 'utf-8');
    });
  }

  /**
   * Merge several parsed distributions into one batch. Warnings are prefixed with their file.
   * @param {object[]} parts outputs of parseDistribution / distributionFromJson
   * @returns {object}
   */
  function mergeDistributions(parts) {
    if (parts.length === 1) return parts[0];
    return {
      source: parts.length + ' arquivos',
      files: parts.map(function (p) { return { source: p.source, total: p.total, warnings: p.warnings.length }; }),
      headerRow: null,
      total: parts.reduce(function (n, p) { return n + p.total; }, 0),
      skippedRows: parts.reduce(function (n, p) { return n + p.skippedRows; }, 0),
      warnings: [].concat.apply([], parts.map(function (p) {
        return p.warnings.map(function (w) { return p.source + ': ' + w; });
      })),
      disciplinas: [].concat.apply([], parts.map(function (p) { return p.disciplinas; }))
    };
  }

  /**
   * Bind "Turma conjunta A/B" rows: rows of courses A and B with the same discipline name are
   * one joint class. Each bound row gets
   *   turmaConjunta = {cursos:[A,B], turmas:[…both turmas…], prefixo:"TSI1/ECA8"}
   * (prefix order: lower year first, then the label order). A row whose partner is missing
   * keeps {cursos, turmas:[own]} without `prefixo` and gets a warning — it must not be created
   * as a single-course subject.
   * @param {object} dist distribution (mutated)
   * @returns {object} dist
   */
  function bindJointClasses(dist) {
    const groups = {};
    dist.disciplinas.forEach(function (d) {
      if (!d.turmaConjunta) return;
      const key = matchKey(d.disciplina) + '|' + d.turmaConjunta.cursos.join('/');
      (groups[key] = groups[key] || []).push(d);
    });
    Object.keys(groups).forEach(function (key) {
      const rows = groups[key];
      const cursos = rows[0].turmaConjunta.cursos;
      const prefixByCourse = {};
      const turmas = [];
      let conflict = false;
      rows.forEach(function (d) {
        const prefix = turmaPrefix(d.turma);
        const course = prefix ? prefix.replace(/\d+$/, '') : null;
        if (d.turma && turmas.indexOf(d.turma) === -1) turmas.push(d.turma);
        if (!course || cursos.indexOf(course) === -1) { conflict = true; return; }
        if (prefixByCourse[course] && prefixByCourse[course] !== prefix) conflict = true;
        prefixByCourse[course] = prefix;
      });
      const complete = !conflict && cursos.every(function (c) { return prefixByCourse[c]; });
      let prefixo = null;
      if (complete) {
        prefixo = cursos.map(function (c, i) { return { p: prefixByCourse[c], year: Number(prefixByCourse[c].replace(/^\D+/, '')), i: i }; })
          .sort(function (a, b) { return a.year - b.year || a.i - b.i; })
          .map(function (x) { return x.p; }).join('/');
      } else {
        dist.warnings.push('Turma conjunta ' + cursos.join('/') + ' "' + rows[0].disciplina + '" (' + turmas.join(', ') +
          '): ' + (conflict ? 'turmas inconsistentes' : 'par não encontrado nos arquivos carregados') + ' — não será criada.');
      }
      rows.forEach(function (d) {
        d.turmaConjunta = { cursos: cursos, turmas: turmas.slice() };
        if (prefixo) d.turmaConjunta.prefixo = prefixo;
      });
    });
    return dist;
  }

  /**
   * Read one or more CSV (or exported JSON) files and store the merged distribution.
   * Fails closed: if any file cannot be parsed, nothing is loaded.
   * @param {FileList|File[]} files
   */
  async function onCsvFiles(files) {
    const list = Array.prototype.slice.call(files || []);
    if (!list.length) return;
    S.subjectPlan = null;
    const parts = [];
    const errors = [];
    for (let i = 0; i < list.length; i += 1) {
      const file = list[i];
      try {
        const text = await readText(file);
        parts.push(/\.json$/i.test(file.name) ? distributionFromJson(text, file.name) : parseDistribution(text, file.name));
      } catch (e) {
        errors.push(file.name + ': ' + e.message);
      }
    }
    if (errors.length) {
      S.csv = null;
      S.message = { kind: 'error', text: 'Nada carregado. ' + errors.join(' · ') };
    } else {
      S.csv = bindJointClasses(mergeDistributions(parts));
      S.message = null;
    }
    render();
    // Read-only comparison right away, so the tab shows what would be created.
    if (S.csv && S.gsh) await planSubjects();
  }

  // ---------------------------------------------------------------- subjects from the distribution JSON

  /** `constraints.distributionlevel` for created subjects ("off" = no weekly distribution). */
  const SUBJECT_DISTRIBUTION = 'off';

  /** Portuguese connectors that do not count as words in an abbreviation. */
  const STOPWORDS = ['a', 'à', 'ao', 'aos', 'as', 'às', 'o', 'os', 'e', 'de', 'da', 'das', 'do', 'dos',
    'em', 'na', 'nas', 'no', 'nos', 'para', 'por', 'com', 'um', 'uma', 'seu', 'seus', 'sua', 'suas'];

  /** True for an uppercase Roman numeral token (I, II, IV, IX, …). */
  function isRoman(token) {
    return /^(?=[IVXLCDM]+$)M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(token);
  }

  /**
   * Subject abbreviation.
   * - Several words: first letter of each word ("Eletrônica Digital" -> "ED").
   * - One word: its first three letters ("Eletromagnetismo" -> "Ele").
   * - Roman numerals do not count as words and are appended ("Educação Física I" -> "EFI",
   *   "Matemática II" -> "MatII").
   * - Connectors (de, da, à, e, para, …) and punctuation are ignored; "Pré-Cálculo" is one word.
   * - Accents are removed ("Cálculo I" -> "CalI").
   * @param {string} name
   * @returns {string}
   */
  function subjectShort(name) {
    const tokens = String(name).split(/\s+/)
      .map(function (t) { return t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''); })
      .filter(Boolean);
    const romans = tokens.filter(isRoman);
    const words = tokens.filter(function (t) {
      return !isRoman(t) && STOPWORDS.indexOf(t.toLowerCase()) === -1;
    });
    let base;
    if (words.length === 1) {
      const letters = words[0].replace(/[^\p{L}\p{N}]/gu, '');
      // An all-caps word is already an acronym ("TCC I" -> "TCCI").
      base = /^\p{Lu}{2,}$/u.test(letters)
        ? letters
        : letters.charAt(0).toUpperCase() + letters.slice(1, 3).toLowerCase();
    } else {
      base = words.map(function (w) { return w.charAt(0).toUpperCase(); }).join('');
    }
    // Abbreviations carry no accents ("Cálculo I" -> "CalI").
    return (base + romans.join('')).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  /** Accent-insensitive lowercase for name matching. */
  function normalizeText(value) {
    return String(value == null ? '' : value).normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/\s+/g, ' ').trim();
  }

  /**
   * Tolerant comparison key for subject names: no case, accents, punctuation ("," "_" ":" "-")
   * or connectors ("e", "os", "de", …). "Automação, Hidráulica e Pneumática" and
   * "Automação Hidráulica e Pneumática" share a key; Roman numerals are kept, so "I" ≠ "II".
   * @param {string} value
   * @returns {string}
   */
  function matchKey(value) {
    return normalizeText(value).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(function (w) {
      return w && STOPWORDS_PLAIN.indexOf(w) === -1;
    }).join(' ');
  }

  /** STOPWORDS without accents, for matchKey. */
  const STOPWORDS_PLAIN = STOPWORDS.map(function (w) { return normalizeText(w); });

  /**
   * Index rows by matchKey(name). Lookups return a row only when the key is unique,
   * so a tolerant match never picks one of two candidates at random.
   * @param {object[]} rows
   * @param {function(object):string} nameOf
   */
  function keyIndex(rows, nameOf) {
    const map = {};
    rows.forEach(function (r) { const k = matchKey(nameOf(r)); (map[k] = map[k] || []).push(r); });
    return {
      get: function (name) { const hit = map[matchKey(name)]; return hit && hit.length === 1 ? hit[0] : null; },
      count: function (name) { return (map[matchKey(name)] || []).length; },
      add: function (name, row) { const k = matchKey(name); if (!map[k]) map[k] = [row]; }
    };
  }

  /** Dice similarity of character bigrams (0..1) between two match keys. */
  function similarity(a, b) {
    const grams = function (x) { const out = {}; for (let i = 0; i < x.length - 1; i += 1) { const g = x.substr(i, 2); out[g] = (out[g] || 0) + 1; } return out; };
    const ga = grams(a), gb = grams(b);
    let inter = 0, total = 0;
    Object.keys(ga).forEach(function (g) { total += ga[g]; if (gb[g]) inter += Math.min(ga[g], gb[g]); });
    Object.keys(gb).forEach(function (g) { total += gb[g]; });
    return total ? (2 * inter) / total : 0;
  }

  /**
   * Closest subject name with the same prefix ("ECA3 - …"), for a suggestion only — never
   * applied automatically.
   * @returns {object|null} subject row
   */
  function suggestSubject(name, subjects) {
    const prefix = String(name).split(' - ')[0];
    const target = matchKey(String(name).slice(prefix.length));
    let best = null, score = 0;
    subjects.forEach(function (s) {
      const parts = String(s.name).split(' - ');
      if (parts[0].split('/').indexOf(prefix) === -1) return;
      const sc = similarity(target, matchKey(parts.slice(1).join(' - ')));
      if (sc > score) { score = sc; best = s; }
    });
    return score >= 0.75 ? best : null;
  }

  /**
   * Course + year prefix of a turma, without the shift letters:
   * "ECA-1AN" -> "ECA1", "INF-1AM" -> "INF1", "ECA-5" -> "ECA5". Null when there is no year
   * ("ECA--", "TSI--AN").
   * @param {string|null} turma
   * @returns {string|null}
   */
  function turmaPrefix(turma) {
    const m = String(turma || '').trim().match(/^([A-Za-z]+)-(\d+)/);
    return m ? m[1].toUpperCase() + m[2] : null;
  }

  /**
   * Plan: one subject per distinct (turma prefix, discipline name), with its abbreviation and whether a
   * subject with the same name (accent/case-insensitive) already exists in the document.
   */
  async function planSubjects() {
    if (!S.csv || !S.csv.disciplinas.length) return;
    S.busy = true;
    S.message = { kind: 'info', text: 'Lendo as disciplinas que já existem no EduPage…' };
    render();
    try {
      const existing = (await fetchTables({ subjects: ['id', 'name', 'short'] })).subjects || [];
      const byKey = keyIndex(existing, function (s) { return s.name; });
      const seen = {};
      const items = [];
      const skipped = [];
      S.csv.disciplinas.forEach(function (d) {
        const tc = d.turmaConjunta;
        if (tc && !tc.prefixo) {
          skipped.push(d.disciplina + ' (turma conjunta ' + tc.cursos.join('/') + ' sem par)');
          return;
        }
        const prefix = tc ? tc.prefixo : turmaPrefix(d.turma);
        if (!prefix) {
          skipped.push(d.disciplina + ' (turma "' + (d.turma || '') + '")');
          return;
        }
        // "ECA1 - Cálculo I" / "ECA1-CalI"
        const name = prefix + ' - ' + d.disciplina;
        const key = matchKey(name);
        if (seen[key]) return;
        seen[key] = true;
        const hit = byKey.get(name);
        // Joint class: the single-course subjects ("TSI1 - …", "ECA8 - …") would be duplicates.
        const separate = tc ? prefix.split('/').map(function (p) { return byKey.get(p + ' - ' + d.disciplina); })
          .filter(Boolean).map(function (x) { return x.id + ' "' + x.name + '"'; }) : [];
        items.push({ name: name, short: prefix + '-' + subjectShort(d.disciplina),
          existingId: hit ? hit.id : null, existingShort: hit ? hit.short : null,
          joint: !!tc, separate: separate });
      });
      const shortCount = {};
      items.forEach(function (it) { shortCount[it.short] = (shortCount[it.short] || 0) + 1; });
      S.subjectPlan = {
        separateDuplicates: items.filter(function (it) { return it.separate && it.separate.length; })
          .map(function (it) { return it.name + ' ← já existem separadas: ' + it.separate.join(', '); }),
        items: items,
        toCreate: items.filter(function (it) { return !it.existingId; }),
        duplicateShorts: Object.keys(shortCount).filter(function (k) { return shortCount[k] > 1; }),
        skipped: skipped
      };
      S.message = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Erro ao ler disciplinas: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Ask for confirmation before creating the planned subjects. */
  function askCreateSubjects() {
    const n = S.subjectPlan ? S.subjectPlan.toCreate.length : 0;
    if (!n) {
      S.message = { kind: 'ok', text: 'Todas as disciplinas já existem no EduPage. Nada a criar.' };
      return render();
    }
    S.confirm = {
      kind: 'createSubjects',
      text: 'Vai criar ' + n + ' disciplina(s) no horário "' + S.docName + '" (' + S.ttgpid + '). Confirmar?'
    };
    return render();
  }

  /** Confirmed: add subjects in chunks, then re-fetch and verify name + short of each new id. */
  async function applyCreateSubjects() {
    const items = S.subjectPlan.toCreate.slice();
    S.busy = true;
    S.message = { kind: 'info', text: 'Criando ' + items.length + ' disciplina(s)…' };
    render();
    const created = [];
    try {
      for (let i = 0; i < items.length; i += CHUNK) {
        const chunk = items.slice(i, i + CHUNK);
        const json = await send({ op: 'add', data: { table: 'subjects',
          rows: chunk.map(function (it) { return { name: it.name, short: it.short }; }) } });
        const ids = (json.r && json.r.data) || [];
        if (ids.length !== chunk.length) {
          throw new Error('o EduPage devolveu ' + ids.length + ' id(s) para ' + chunk.length + ' disciplina(s)');
        }
        chunk.forEach(function (it, k) { created.push({ id: ids[k], name: it.name, short: it.short }); });
        // New subjects have no weekly distribution. Same payload the EduPage UI sends; the server
        // merges the `constraints` subobject, so the other constraint keys are kept.
        await send({ op: 'update', data: { table: 'subjects', rows: ids.map(function (id) {
          return { id: id, constraints: { distributionlevel: SUBJECT_DISTRIBUTION } };
        }) } });
      }
    } catch (e) {
      S.message = { kind: 'error', text: 'Parou com erro: ' + e.message + '. ' + created.length +
        ' foram criadas antes do erro (veja "Desfazer criação").' };
    }
    try {
      const now = (await fetchTables({ subjects: ['id', 'name', 'short', 'constraints'] })).subjects || [];
      const byId = {};
      now.forEach(function (s) { byId[s.id] = s; });
      const failed = [];
      created.forEach(function (c) {
        const row = byId[c.id];
        const ok = !!row && row.name === c.name && row.short === c.short &&
          !!row.constraints && row.constraints.distributionlevel === SUBJECT_DISTRIBUTION;
        if (!ok) failed.push(c.name);
        S.audit.push({ at: new Date().toISOString(), action: 'create-subject', ttgpid: S.ttgpid, doc: S.docName,
          subjectId: c.id, name: c.name, short: c.short, after: row || null, verifyOk: ok });
      });
      S.createdSubjects = { at: new Date().toISOString(), ttgpid: S.ttgpid, doc: S.docName, subjects: created };
      if (created.length) downloadJson('audit-subjects-created-' + fileStamp() + '.json', S.createdSubjects);
      if (!S.message || S.message.kind !== 'error') {
        S.message = failed.length
          ? { kind: 'error', text: 'Criadas, mas a conferência falhou para: ' + failed.join(', ') }
          : { kind: 'ok', text: 'Pronto: ' + created.length + ' disciplina(s) criada(s), sem distribuição, e conferidas relendo do EduPage.' };
      }
      S.subjectPlan = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Criadas, mas não consegui conferir: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /**
   * Confirmed: remove the subjects created in this session. Refuses when any lesson uses one,
   * because removing a referenced subject also deletes its lessons (docs/api-behavior.md §7).
   */
  async function undoCreateSubjects() {
    const ids = S.createdSubjects.subjects.map(function (s) { return s.id; });
    S.busy = true;
    S.message = { kind: 'info', text: 'Desfazendo…' };
    render();
    try {
      const lessons = (await fetchTables({ lessons: ['id', 'subjectid'] })).lessons || [];
      const used = lessons.filter(function (l) { return ids.indexOf(l.subjectid) !== -1; });
      if (used.length) {
        S.message = { kind: 'error', text: 'Não desfiz: ' + used.length + ' aula(s) já usam essas disciplinas. ' +
          'Apagar a disciplina apagaria essas aulas junto.' };
        return;
      }
      await send({ op: 'remove', data: { table: 'subjects', ids: ids } });
      const now = (await fetchTables({ subjects: ['id'] })).subjects || [];
      const left = now.filter(function (s) { return ids.indexOf(s.id) !== -1; });
      ids.forEach(function (id) {
        S.audit.push({ at: new Date().toISOString(), action: 'undo-create-subject', ttgpid: S.ttgpid,
          subjectId: id, verifyOk: !left.some(function (s) { return s.id === id; }) });
      });
      S.message = left.length
        ? { kind: 'error', text: left.length + ' disciplina(s) continuam lá depois de desfazer.' }
        : { kind: 'ok', text: 'Desfeito: ' + ids.length + ' disciplina(s) removida(s).' };
      if (!left.length) S.createdSubjects = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Desfazer parou com erro: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  // ---------------------------------------------------------------- rooms (CSV "Alocação Salas de Aula - Salas")

  /**
   * CSV with a header in its first row -> array of {header: value}.
   * @param {string} text
   * @returns {object[]}
   */
  function csvObjects(text) {
    const rows = parseCsv(text).filter(function (r) { return r.some(function (c) { return String(c).trim(); }); });
    if (!rows.length) return [];
    const header = rows[0].map(function (h) { return String(h).replace(/\s+/g, ' ').trim(); });
    return rows.slice(1).map(function (r) {
      const o = {};
      header.forEach(function (h, i) { o[h] = String(r[i] == null ? '' : r[i]).replace(/\s+/g, ' ').trim(); });
      return o;
    });
  }

  /** Trailing integer of a room abbreviation ("S01" -> 1, "Lab 7" -> 7, "S04(U)" -> 4). */
  function trailingNumber(short) {
    const m = String(short).match(/(\d+)\D*$/);
    return m ? Number(m[1]) : null;
  }

  /**
   * Expand an aggregation ("Agrega salas 1, 2, 3") into real room abbreviations.
   * Numbers match the trailing number of a room in the same block (any block when the
   * aggregation has none); "salas"/"labs" restricts to rooms named "Sala…"/"Laboratório…";
   * uppercase words ("CAD") match that word in the abbreviation. Every token must match
   * exactly one room, else it is reported.
   * @param {object} agg aggregation row
   * @param {object[]} realRooms non-aggregation rows
   * @returns {{shorts:string[], problems:string[]}}
   */
  function expandAggregation(agg, realRooms) {
    const text = agg.obs.replace(/^agrega\s*/i, '');
    let scope = realRooms.filter(function (r) { return !agg.block || r.block === agg.block; });
    if (/\bsalas?\b/i.test(text)) scope = scope.filter(function (r) { return /^Sala\b/i.test(r.sala); });
    else if (/\blabs?\b/i.test(text)) scope = scope.filter(function (r) { return /^Laborat/i.test(r.sala); });
    const tokens = text.split(/[\s,]+/).filter(Boolean);
    const shorts = [];
    const problems = [];
    tokens.forEach(function (t) {
      let hits = null;
      if (/^\d+$/.test(t)) {
        hits = scope.filter(function (r) { return trailingNumber(r.short) === Number(t); });
      } else if (/^[A-Z]{2,}$/.test(t)) {
        hits = scope.filter(function (r) { return new RegExp('\\b' + t + '\\b').test(r.short); });
      }
      if (!hits) return;
      if (hits.length === 1) shorts.push(hits[0].short);
      else problems.push('"' + agg.short + '": "' + t + '" casa com ' + hits.length + ' sala(s)');
    });
    if (!shorts.length) problems.push('"' + agg.short + '": não consegui expandir "' + agg.obs + '"');
    return { shorts: shorts, problems: problems };
  }

  /**
   * Parse the rooms sheet. Aggregation rows (Observações "Agrega …") are not rooms: they are
   * expanded into the rooms they group, for use by the subject-room assignment.
   * Room name: "<Bloco> - <Sala>" (just "<Sala>" without a block); short: "Abreviação".
   * @param {string} text CSV
   * @param {string} [source]
   */
  function parseRooms(text, source) {
    const rows = csvObjects(text);
    if (!rows.length || !('Sala' in rows[0]) || !('Abreviação' in rows[0])) {
      throw new Error('cabeçalho esperado: Bloco, Sala, Abreviação, …, Observações');
    }
    const all = rows.filter(function (r) { return r['Sala'] && r['Abreviação']; }).map(function (r) {
      return { block: r['Bloco'] || '', sala: r['Sala'], short: r['Abreviação'], obs: r['Observações'] || '' };
    });
    const isAgg = function (r) { return /^agrega\b/i.test(r.obs); };
    const real = all.filter(function (r) { return !isAgg(r); });
    const warnings = [];
    const aggregations = {};
    all.filter(isAgg).forEach(function (a) {
      const ex = expandAggregation(a, real);
      aggregations[a.short] = ex.shorts;
      ex.problems.forEach(function (p) { warnings.push(p); });
    });
    const seen = {};
    const rooms = [];
    real.forEach(function (r) {
      const key = normalizeText(r.short);
      if (seen[key]) { warnings.push('Abreviação repetida no CSV: "' + r.short + '" (ignorada a segunda)'); return; }
      seen[key] = true;
      rooms.push({ name: (r.block ? r.block + ' - ' : '') + r.sala, short: r.short });
    });
    return { source: source || null, rooms: rooms, aggregations: aggregations, warnings: warnings };
  }

  /**
   * Find the EduPage classroom for a CSV room: same abbreviation, or same "Bloco - Sala" name.
   * Used by both room creation and subject-room assignment so they agree.
   * @param {{name:string, short:string}} csvRoom
   * @param {object[]} classrooms
   * @returns {object|null}
   */
  function matchClassroom(csvRoom, classrooms) {
    return classrooms.find(function (e) { return normalizeText(e.short) === normalizeText(csvRoom.short); }) ||
      classrooms.find(function (e) { return normalizeText(e.name) === normalizeText(csvRoom.name); }) || null;
  }

  /** Plan room creation against the classrooms that already exist (same short or same name). */
  async function planRooms() {
    if (!S.roomsCsv) return;
    S.busy = true;
    render();
    try {
      const existing = (await fetchTables({ classrooms: ['id', 'name', 'short'] })).classrooms || [];
      const items = S.roomsCsv.rooms.map(function (r) {
        return { name: r.name, short: r.short, existing: matchClassroom(r, existing) };
      });
      S.roomPlan = { items: items, toCreate: items.filter(function (i) { return !i.existing; }) };
      S.message = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Erro ao ler salas: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Confirmed: add classrooms in chunks, then verify name + short of each new id. */
  async function applyCreateRooms() {
    const items = S.roomPlan.toCreate.slice();
    S.busy = true;
    S.message = { kind: 'info', text: 'Criando ' + items.length + ' sala(s)…' };
    render();
    const created = [];
    try {
      for (let i = 0; i < items.length; i += CHUNK) {
        const chunk = items.slice(i, i + CHUNK);
        const json = await send({ op: 'add', data: { table: 'classrooms',
          rows: chunk.map(function (it) { return { name: it.name, short: it.short }; }) } });
        const ids = (json.r && json.r.data) || [];
        if (ids.length !== chunk.length) throw new Error('o EduPage devolveu ' + ids.length + ' id(s) para ' + chunk.length + ' sala(s)');
        chunk.forEach(function (it, k) { created.push({ id: ids[k], name: it.name, short: it.short }); });
      }
    } catch (e) {
      S.message = { kind: 'error', text: 'Parou com erro: ' + e.message + '. ' + created.length + ' foram criadas antes do erro.' };
    }
    try {
      const now = (await fetchTables({ classrooms: ['id', 'name', 'short'] })).classrooms || [];
      const failed = created.filter(function (c) {
        const row = now.find(function (r) { return r.id === c.id; });
        const ok = !!row && row.name === c.name && row.short === c.short;
        S.audit.push({ at: new Date().toISOString(), action: 'create-classroom', ttgpid: S.ttgpid, doc: S.docName,
          classroomId: c.id, name: c.name, short: c.short, after: row || null, verifyOk: ok });
        return !ok;
      });
      S.createdRooms = { at: new Date().toISOString(), ttgpid: S.ttgpid, doc: S.docName, classrooms: created };
      if (created.length) downloadJson('audit-classrooms-created-' + fileStamp() + '.json', S.createdRooms);
      if (!S.message || S.message.kind !== 'error') {
        S.message = failed.length
          ? { kind: 'error', text: 'Criadas, mas a conferência falhou para: ' + failed.map(function (f) { return f.short; }).join(', ') }
          : { kind: 'ok', text: 'Pronto: ' + created.length + ' sala(s) criada(s) e conferidas relendo do EduPage.' };
      }
      S.roomPlan = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Criadas, mas não consegui conferir: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /**
   * Confirmed: remove the classrooms created in this session. Refuses when a subject already
   * lists one of them (removing a room also strips it from pools and cards).
   */
  async function undoCreateRooms() {
    const ids = S.createdRooms.classrooms.map(function (c) { return c.id; });
    S.busy = true;
    render();
    try {
      const subs = (await fetchTables({ subjects: ['id', 'metaclassroomids'] })).subjects || [];
      const used = subs.filter(function (s) { return (s.metaclassroomids || []).some(function (x) { return ids.indexOf(x) !== -1; }); });
      if (used.length) {
        S.message = { kind: 'error', text: 'Não desfiz: ' + used.length + ' disciplina(s) já usam essas salas.' };
        return;
      }
      await send({ op: 'remove', data: { table: 'classrooms', ids: ids } });
      const now = (await fetchTables({ classrooms: ['id'] })).classrooms || [];
      const left = now.filter(function (r) { return ids.indexOf(r.id) !== -1; });
      S.message = left.length
        ? { kind: 'error', text: left.length + ' sala(s) continuam lá depois de desfazer.' }
        : { kind: 'ok', text: 'Desfeito: ' + ids.length + ' sala(s) removida(s).' };
      if (!left.length) S.createdRooms = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Desfazer parou com erro: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Read a rooms CSV chosen in its card. */
  function onRoomFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function () {
      try {
        const text = String(reader.result);
        S.roomsCsv = parseRooms(text, file.name);
        S.roomPlan = null;
        S.message = null;
      } catch (e) {
        S.message = { kind: 'error', text: file.name + ': ' + e.message };
        render();
        return;
      }
      render();
      // Read-only comparison right away, so the tab shows what would be created.
      (async function () {
        if (!S.gsh) return;
        await planRooms();
      })();
    };
    reader.readAsText(file, 'utf-8');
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
    { id: 'teachers', label: 'Professores' },
    { id: 'subjects', label: 'Disciplinas' },
    { id: 'rooms', label: 'Salas' }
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
    '.tag{font-size:10.5px;padding:0 6px;border-radius:99px;background:#1f2937;color:#9ca3af}.tag.new{background:#0c1a33;color:#93c5fd}',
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
      '</div>' +
      // Hidden file inputs, triggered by the visible buttons.
      '<input type="file" id="fileDist" multiple accept=".csv,text/csv,.json,application/json" hidden>' +
      '<input type="file" id="fileRooms" accept=".csv,text/csv" hidden>';
    UI.shadow = shadow;
    UI.panel = shadow.getElementById('panel');
    UI.hdr = shadow.getElementById('hdr');
    UI.doc = shadow.getElementById('doc');
    UI.spin = shadow.getElementById('spin');
    UI.tabs = shadow.getElementById('tabs');
    UI.body = shadow.getElementById('body');
    UI.foot = shadow.getElementById('foot');
    const bindFile = function (id, handler) {
      const input = shadow.getElementById(id);
      input.addEventListener('change', function () { handler(input.files); input.value = ''; });
    };
    bindFile('fileDist', function (files) { onCsvFiles(files); });
    bindFile('fileRooms', function (files) { onRoomFile(files && files[0]); });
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
        const run = {
          apply: applyAllAvailable, undo: applyUndo,
          createSubjects: applyCreateSubjects, undoSubjects: undoCreateSubjects,
          createRooms: applyCreateRooms, undoRooms: undoCreateRooms
        }[pending && pending.kind];
        return run ? run() : render();
      }
      case 'cancel':
        S.confirm = null;
        return render();
      case 'backup':
        return S.backup && downloadJson('audit-teachers-timeoff-before-' + fileStamp() + '.json', S.backup);
      case 'audit':
        return downloadJson('audit-edupage-tools-' + fileStamp() + '.json', reportJson());
      case 'csvCopy':
        return copyText(JSON.stringify(S.csv, null, 2), 'JSON copiado.');
      case 'csvDownload':
        return S.csv && downloadJson(S.csv.files ? 'distribuicao-' + fileStamp() + '.json'
          : String(S.csv.source || 'distribuicao.csv').replace(/\.csv$/i, '') + '.json', S.csv);
      case 'planSubjects':
        S.message = null;
        return planSubjects();
      case 'createSubjects':
        S.message = null;
        return askCreateSubjects();
      case 'undoSubjects':
        return ask('undoSubjects', 'Apagar as ' + S.createdSubjects.subjects.length +
          ' disciplina(s) criadas agora? Só funciona se nenhuma aula usar elas.');
      case 'planRooms':
        S.message = null;
        return planRooms();
      case 'createRooms':
        return ask('createRooms', 'Criar ' + S.roomPlan.toCreate.length + ' sala(s) em "' + S.docName + '"?');
      case 'undoRooms':
        return ask('undoRooms', 'Apagar as ' + S.createdRooms.classrooms.length + ' sala(s) criadas agora?');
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

  /** Bullet list of strings. */
  function list(items) {
    const ul = el('ul');
    items.forEach(function (x) { ul.appendChild(el('li', null, x)); });
    return ul;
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

  /**
   * File picker. Empty: one button. Loaded: the file chips plus a quiet "trocar" link.
   * @param {string} inputId hidden <input type=file>
   * @param {string} emptyLabel button text when nothing is loaded
   * @param {string[]} chips what is loaded (empty = nothing)
   */
  function picker(inputId, emptyLabel, chips) {
    const box = el('div', 'file');
    if (!chips || !chips.length) {
      box.appendChild(button(emptyLabel, 'pick:' + inputId, 'secondary', S.busy));
      return box;
    }
    chips.forEach(function (c) { box.appendChild(el('span', 'chip', c)); });
    box.appendChild(button('trocar', 'pick:' + inputId, 'link', S.busy));
    return box;
  }

  /** Small text-link actions. */
  function links(items) {
    const box = el('div', 'links');
    items.filter(Boolean).forEach(function (i) { box.appendChild(button(i[0], i[1], 'link' + (i[2] ? ' ' + i[2] : ''), i[3])); });
    return box.childNodes.length ? box : null;
  }

  /** One "Avisos (N)" block with a small heading per non-empty group: [[title, items[]], …]. */
  function warningsFold(groups) {
    const used = groups.filter(function (g) { return g[1] && g[1].length; });
    const total = used.reduce(function (n, g) { return n + g[1].length; }, 0);
    return fold('Avisos', total, function (c) {
      used.forEach(function (g) {
        c.appendChild(el('div', 'lbl', g[0] + ' · ' + g[1].length));
        c.appendChild(list(g[1]));
      });
    });
  }

  /** Append non-null nodes. */
  function add(parent) {
    Array.prototype.slice.call(arguments, 1).forEach(function (n) { if (n) parent.appendChild(n); });
  }

  /** Short label for a distribution file ("…(EDIÇÃO) - INF.csv" -> "INF"). */
  function shortFile(name) {
    return String(name || '').replace(/^.* - /, '').replace(/\.(csv|json)$/i, '');
  }

  // ---------------------------------------------------------------- render

  /** Is any write/plan action currently allowed? */
  function locked() {
    return S.busy || S.loading || !!S.confirm || !S.gsh;
  }

  /** Badge per tab: what still needs attention. */
  function tabBadge(id) {
    if (id === 'teachers') { const n = restrictedTeachers().length; return S.teachers.length ? [n || '✓', n ? 'warn' : 'ok'] : null; }
    if (id === 'subjects' && S.subjectPlan) { const n = S.subjectPlan.toCreate.length; return [n || '✓', n ? 'warn' : 'ok']; }
    if (id === 'rooms' && S.roomPlan) { const n = S.roomPlan.toCreate.length; return [n || '✓', n ? 'warn' : 'ok']; }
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
    ({ teachers: renderTeachers, subjects: renderSubjectsTab, rooms: renderRooms })[S.tab]();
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

  /** Tab "Disciplinas": distribution CSVs -> JSON -> create subjects. */
  function renderSubjectsTab() {
    add(UI.body, el('p', 'lede', 'Cria as disciplinas da planilha de distribuição que ainda não existem.'));
    const chips = !S.csv ? [] : (S.csv.files ? S.csv.files.map(function (f) { return shortFile(f.source) + ' · ' + f.total; })
      : [shortFile(S.csv.source) + ' · ' + S.csv.total]);
    add(UI.body, picker('fileDist', 'Escolher CSVs…', chips));
    if (!S.csv) { add(UI.body, el('div', 'empty', 'Selecione um ou vários CSVs (Ctrl/⌘ para marcar vários).')); return; }

    const p = S.subjectPlan;
    if (!p) {
      add(UI.body, kpis([[S.csv.total, 'linhas'], [S.csv.warnings.length, 'avisos', S.csv.warnings.length ? 'warn' : null]]),
        el('div', 'empty', S.busy ? 'Comparando com o EduPage…' : ''),
        button('Comparar com o EduPage', 'planSubjects', 'secondary', locked()));
    } else {
      add(UI.body,
        kpis([
          [p.toCreate.length, 'novas', p.toCreate.length ? 'warn' : 'ok'],
          [p.items.length - p.toCreate.length, 'já existem'],
          [p.skipped.length, 'fora', p.skipped.length ? 'warn' : null]
        ]),
        fold('Disciplinas', p.items.length, function (c) {
          c.appendChild(table(['Abrev.', 'Nome', ''], p.items.map(function (it) {
            return { cls: it.existingId ? 'mute' : null, cells: [{ text: it.short, cls: 'k' }, it.name,
              { node: el('span', 'tag' + (it.existingId ? '' : ' new'), it.existingId ? 'existe' : 'nova') }] };
          }), ['26%', '58%', '16%']));
        }),
        warningsFold([
          ['Fora da criação', p.skipped],
          ['Conjuntas com versões separadas já cadastradas', p.separateDuplicates],
          ['Abreviações repetidas', p.duplicateShorts],
          ['Planilha', S.csv.warnings]
        ]));
      add(UI.body, p.toCreate.length
        ? button('Criar ' + p.toCreate.length + ' disciplina(s)', 'createSubjects', 'primary', locked())
        : el('div', 'done', '✓ Todas as disciplinas já existem'));
    }
    add(UI.body,
      p ? null : warningsFold([['Planilha', S.csv.warnings]]),
      fold('Prévia do JSON', S.csv.total, function (c) {
        c.appendChild(el('pre', null, JSON.stringify(S.csv.disciplinas.slice(0, 30), null, 2) +
          (S.csv.total > 30 ? '\n… +' + (S.csv.total - 30) : '')));
      }),
      links([
        p ? ['Comparar de novo', 'planSubjects', null, locked()] : null,
        ['Copiar JSON', 'csvCopy'], ['Baixar JSON', 'csvDownload'],
        S.createdSubjects ? ['Desfazer criação', 'undoSubjects', 'danger', locked()] : null
      ]));
  }

  /** Tab "Salas": rooms CSV -> create classrooms. */
  function renderRooms() {
    add(UI.body, el('p', 'lede', 'Cria as salas da planilha como "Bloco - Sala". Agrupamentos não viram sala.'));
    const R = S.roomsCsv;
    add(UI.body, picker('fileRooms', 'Escolher CSV de salas…', R ? [shortFile(R.source) + ' · ' + R.rooms.length + ' salas'] : []));
    if (!R) { add(UI.body, el('div', 'empty', 'Planilha "Alocação Salas de Aula - Salas".')); return; }
    const p = S.roomPlan;
    add(UI.body, kpis([
      [p ? p.toCreate.length : '–', 'novas', p && p.toCreate.length ? 'warn' : (p ? 'ok' : null)],
      [p ? p.items.length - p.toCreate.length : '–', 'já existem'],
      [Object.keys(R.aggregations).length, 'agrupamentos']
    ]));
    if (p) {
      add(UI.body, fold('Salas', p.items.length, function (c) {
        c.appendChild(table(['Abrev.', 'Nome', ''], p.items.map(function (it) {
          return { cls: it.existing ? 'mute' : null, cells: [{ text: it.short, cls: 'k' }, it.name,
            { node: el('span', 'tag' + (it.existing ? '' : ' new'), it.existing ? 'existe' : 'nova') }] };
        }), ['24%', '60%', '16%']));
      }));
    }
    add(UI.body,
      fold('Agrupamentos', Object.keys(R.aggregations).length, function (c) {
        c.appendChild(table(['Agrupamento', 'Salas'], Object.keys(R.aggregations).map(function (k) {
          return { cells: [{ text: k, cls: 'k' }, R.aggregations[k].join(', ')] };
        }), ['32%', '68%']));
      }),
      fold('Avisos', R.warnings.length, function (c) { c.appendChild(list(R.warnings)); }, true));
    if (!p) add(UI.body, button('Comparar com o EduPage', 'planRooms', 'secondary', locked()));
    else add(UI.body, p.toCreate.length
      ? button('Criar ' + p.toCreate.length + ' sala(s)', 'createRooms', 'primary', locked())
      : el('div', 'done', '✓ Todas as salas já existem'));
    add(UI.body, links([
      p ? ['Comparar de novo', 'planRooms', null, locked()] : null,
      S.createdRooms ? ['Desfazer criação', 'undoRooms', 'danger', locked()] : null
    ]));
  }

  /** Copy text to the clipboard, with a textarea fallback. */
  async function copyText(text, done) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (err) { /* ignore */ }
      ta.remove();
    }
    S.message = { kind: 'ok', text: done || 'Copiado.' };
    render();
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
      parseDistribution: parseDistribution,
      subjectShort: subjectShort,
      turmaPrefix: turmaPrefix,
      parseRooms: parseRooms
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
