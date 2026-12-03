/**
 * EduPage tools — paste-in-console panel
 * =====================================
 *
 * Usage
 * -----
 * 1. Open the timetable editor logged in:
 *      https://<school>.edupage.org/timetable/online.php?ttgpid=<ID>
 * 2. Open the unpacked Chrome extension, or paste this file into DevTools for a floating panel.
 * 3. Console API: __eduTools.status() / .refresh() / .reportJson()
 *
 * Layout: one tab per tool, including Aulas → Atendimentos (CSV do formulário ou grade manual). Each tab is
 * file or selection → preview → one primary action; lists and warnings are collapsed; confirmations and
 * messages live in the footer. Loading a file runs the read-only comparison automatically.
 *
 * Tools
 * -----
 * 1. Professores disponíveis: sets `teachers.timeoff` to `[[["1"]]]` (available in every
 *    period) for every teacher that has a blocked slot.
 * 2. Distribuição (CSV): reads one or more "DISTRIBUIÇÃO DISCIPLINAS - Planejamento" exports
 *    (merged into one batch) and returns
 *    JSON {disciplina, turma, grupo?, professorS1, professorS2, totalPeriodosSemanais, duracaoEad, oferta}
 *    from columns C, F, Q, V, AG, AJ, P/U (oferta = ["S1","S2"] where the column holds "V"). Read-only; never touches EduPage.
 *    Column D "Turma conjunta A/B" binds rows of both courses with the same discipline name:
 *    `turmaConjunta = {cursos, turmas, prefixo:"TSI1/ECA8"}` (lower year first).
 *    Column D "2 pres./1 semi-pres." → `periodosPresenciais: 2, periodosSemiPresenciais: 1`; only
 *    the presential periods become lesson duration (tool 7).
 * 3. Criar disciplinas: from that JSON, adds one `subjects` row per distinct (turma prefix,
 *    discipline): name "ECA1 - Cálculo I", short "ECA1-CalI" (initials, or first 3 letters for
 *    one word, plus Roman numerals, no accents; prefix = course + year of the turma), then sets
 *    `constraints.distributionlevel = "off"` (no weekly distribution). Skips names
 *    that already exist; preview + confirm + verify + undo.
 * 4. Salas (CSV "Alocação Salas de Aula - Salas"): adds one `classrooms` row per real room —
 *    name "<Bloco> - <Sala>", short "Abreviação". Aggregation rows ("Agrega …") are not created;
 *    they are expanded into their member rooms for tool 5.
 * 6. Preferências (CSV do formulário): Regra Geral 1/2 (+ jornada 8h, blocos), Capacitação (2 dias livres)
 *    e dia de preparação → `cardrelationships.teacherids` das relações com essas notas
 *    ("Garantia de 1 dia Livre" não é gerenciada: fica como está no EduPage);
 *    Regra Geral 3 → `teachers.timeoff` com os turnos indisponíveis, exceto quarta T5–T6
 *    (Reunião Docente). docs/teacher-preferences.md.
 * 5. Salas das disciplinas (CSV "… - Disciplinas"): maps rows to subjects "<Curso><Ano> - <Disciplina>"
 *    and writes `subjects.metaclassroomids = [...Preferenciais, "*normal", ...Viáveis]`
 *    (Optimal before the marker, Normal after). Subjects no CSV row matches get the "Qualquer Sala"
 *    rooms as Optimal. Reports every mismatch; backup + verify + undo.
 * 7. Aulas: rows offered in the document's semester ("… 2027-1" → P/Q) → `add lessons`, one per
 *    subject × group, cut into blocks (cards): presential periods = total − EAD (or the "N pres." of
 *    column D); up to 3 stay one block, more is split in half (4 → 2+2, 5 → 3+2); "Blocos…" sets
 *    the blocks per discipline (saved per timetable). Same-size blocks = one lesson with count N;
 *    different sizes (3+2) = one lesson per size, the semester's teacher(s) (several rows
 *    = decided in the "Decidir…" modal: co-teaching, G1/G2 split or separate), classids/groupids of the turma (joint subject → both classes), rooms
 *    `[["*subject"]]`, plus a 2nd slot from the "(Simultânea)" columns of the subject-rooms CSV
 *    (also added to existing lessons via "Gravar sala simultânea"). The server creates the unplaced cards.
 * 8. Reuniões: "Reunião Docente" (quarta T5–T6, Auditório; teachers = todos, menos quem
 *    respondeu Não no formulário F/K/P) and
 *    "Reunião de Ensino" (terça M5–M6, S05; teachers ticked in the panel, saved per timetable):
 *    subject without class + one lesson whose card is placed and locked. Backup + verify + undo. Unresolved rows are pendências;
 *    audit file + verify (fields + card count) + undo (remove lessons).
 * 9. Anterior (XML "aSc Timetables 2012" do horário anterior): compara cada disciplina × turma/grupo
 *    com as aulas deste horário (nome, turma, carga, blocos) num painel comparativo. Onde só a divisão
 *    em blocos mudou, o operador escolhe manter ou voltar para a antiga → `update/add/remove lessons`
 *    (não troca: cartão alocado, ou aulas do par com professor/sala/termo diferentes). Relê o par antes de
 *    gravar; backup com progresso por bloco de envio; verify relendo o par inteiro; undo repetível.
 * 10. Atendimentos: converte o CSV legado ou a seleção manual em cartões individuais de um período,
 *     após conferir a grade, conflitos e atendimentos existentes. Ao escolher o professor, a grade
 *     já vem marcada com os atendimentos que ele tem no horário aberto; ao aplicar, os períodos
 *     marcados são criados e os desmarcados são removidos (professor do cartão ou aula, se for só dele).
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

  const VERSION = '1.31.3';
  const SIDE_PANEL = window.location.protocol === 'chrome-extension:' ? window.__eduToolsSidePanel : null;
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
    renameBackup: null,
    roomsCsv: null,
    roomPlan: null,
    createdRooms: null,
    subjectRoomsCsv: null,
    subjectRoomPlan: null,
    subjectRoomsBackup: null,
    tab: 'teachers',
    prefsCsv: null,
    prefPlan: null,
    prefBackup: null,
    manualMap: { subjects: {}, rooms: {}, lessons: {}, blocks: {} },
    resolverOpen: false,
    lessonPlan: null,
    createdLessons: null,
    lessonRoomsBackup: null,
    meetingPlans: {},
    meetingBackups: {},
    meetingData: null,
    attendanceMode: 'csv',
    attendanceFile: null,
    attendanceInput: { csv: null, teacherId: '', slots: [], teacherOverrides: Object.create(null) },
    attendanceData: null,
    attendancePlan: null,
    attendanceBackup: null,
    attendanceMappingOpen: false,
    prevXml: null,
    prevPlan: null,
    prevChoices: {},
    prevAdds: {},
    prevBackups: [],
    prevBackupsKey: null,
    prevBackupsDropped: {},
    prevSaveOk: true,
    groupTab: {},
    reblockPick: {}
  };

  // ---------------------------------------------------------------- page context

  /** Isolate stored timetable preferences by school when running from the extension origin. */
  function scopedKey(key) {
    return SIDE_PANEL ? SIDE_PANEL.origin + '|' + key : key;
  }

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
    let json;
    if (SIDE_PANEL) {
      json = await SIDE_PANEL.send(desc);
    } else {
      const res = await window.fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ __args: [null, Number(S.ttgpid), desc], __gsh: S.gsh })
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      json = await res.json();
    }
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
      ensurePrevBackups();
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
    { key: 'duracaoEad', col: 'AJ', expect: /Per[ií]odos semanais EAD/ },
    { key: 'ofertaS1', col: 'P', expect: /^S1$/ },
    { key: 'ofertaS2', col: 'U', expect: /^S2$/ }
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
   * Column D "A pres./B semi-pres." (e.g. "2 pres./1 semi-pres."): presential and semi-presential
   * weekly periods. Only the presential ones enter the timetable.
   * @param {string} value
   * @returns {{presenciais:number, semiPresenciais:number}|null} null when D has no such mark
   */
  function semiPresentialSplit(value) {
    const m = String(value == null ? '' : value).match(/(\d+)\s*pres[a-z]*\.?\s*\/\s*(\d+)\s*semi[\s-]*pres/i);
    return m ? { presenciais: Number(m[1]), semiPresenciais: Number(m[2]) } : null;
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
      // Course + year is enough (the shift is not used); without a year the subject keeps only the
      // course ("TSI--AN" -> "TSI - …"); without a course it cannot be created.
      const tp = turmaPrefix(tg.turma);
      if (!tp) warnings.push('Linha ' + (i + 1) + ': turma "' + (tg.turma || '') + '" sem curso — a disciplina não será criada.');
      else if (!/\d/.test(tp)) warnings.push('Linha ' + (i + 1) + ': turma "' + tg.turma + '" sem ano — criada como "' + tp + ' - ' + disciplineName(disciplina) + '".');
      const item = { disciplina: disciplineName(disciplina), turma: tg.turma };
      if (tg.grupo) item.grupo = tg.grupo;
      // Column D "Turma conjunta ECA/TSI": the pair is bound later by bindJointClasses().
      const joint = String(r[colIndex('D')] || '').match(/turma\s+conjunta\s+([A-Za-z]+)\s*\/\s*([A-Za-z]+)/i);
      if (joint) item.turmaConjunta = { cursos: [joint[1].toUpperCase(), joint[2].toUpperCase()] };
      // Column D "2 pres./1 semi-pres.": only the presential periods become the lesson.
      const split = semiPresentialSplit(r[colIndex('D')]);
      if (split) {
        item.periodosPresenciais = split.presenciais;
        item.periodosSemiPresenciais = split.semiPresenciais;
        const ead = eadDuration(r[colIndex('AJ')]);
        if (ead) {
          warnings.push('Linha ' + (i + 1) + ': coluna D "' + String(r[colIndex('D')]).trim() + '" e EAD (AJ) = ' + ead +
            ' ao mesmo tempo — usados ' + split.presenciais + ' presenciais da coluna D; confira.');
        }
        if (total !== null && split.presenciais + split.semiPresenciais !== total) {
          warnings.push('Linha ' + (i + 1) + ': coluna D "' + String(r[colIndex('D')]).trim() + '" soma ' +
            (split.presenciais + split.semiPresenciais) + ', mas o total de períodos é ' + total + ' — usados ' + split.presenciais + ' presenciais.');
        }
      }
      // Columns P / U hold "V" when the row is offered in semester 1 / 2 (both = whole year).
      const oferta = [];
      if (/^v$/i.test(String(r[colIndex('P')] || '').trim())) oferta.push('S1');
      if (/^v$/i.test(String(r[colIndex('U')] || '').trim())) oferta.push('S2');
      disciplinas.push(Object.assign(item, {
        professorS1: textOrNull(r[colIndex('Q')]),
        professorS2: textOrNull(r[colIndex('V')]),
        totalPeriodosSemanais: total,
        duracaoEad: eadDuration(r[colIndex('AJ')]),
        oferta: oferta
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
        prefixo = cursos.map(function (c, i) { return { p: prefixByCourse[c], year: Number(prefixByCourse[c].replace(/^\D+/, '')) || 0, i: i }; })
          .sort(function (a, b) { return a.year - b.year || a.i - b.i; })
          .map(function (x) { return x.p; }).join('/');
      } else {
        dist.warnings.push('Turma conjunta ' + cursos.join('/') + ' "' + rows[0].disciplina + '" (' + turmas.join(', ') +
          '): ' + (conflict ? 'turmas inconsistentes' : 'par não encontrado nos arquivos carregados') +
          ' — será criada como disciplina de um curso só.');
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
    S.lessonPlan = null;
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
   * - `ext` = {wordIndex: letters} uses more letters of one word, to break ties
   *   ("Equações Diferenciais" with {1: 3} -> "EDif").
   * @param {string} name
   * @param {Object<number, number>} [ext]
   * @returns {string}
   */
  function subjectShort(name, ext) {
    ext = ext || {};
    const tokens = String(name).split(/\s+/)
      .map(function (t) { return t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''); })
      .filter(Boolean);
    const romans = tokens.filter(isRoman);
    const words = tokens.filter(function (t) {
      return !isRoman(t) && STOPWORDS.indexOf(t.toLowerCase()) === -1;
    });
    // Letters taken from word i: 1 for several words, 3 for a single word, more when tie-breaking.
    const take = function (w, i) {
      const letters = w.replace(/[^\p{L}\p{N}]/gu, '');
      if (/^\p{Lu}{2,}$/u.test(letters)) return letters;   // acronym ("TCC I" -> "TCCI")
      const n = ext[i] || (words.length === 1 ? 3 : 1);
      return letters.charAt(0).toUpperCase() + letters.slice(1, n).toLowerCase();
    };
    const base = words.map(take).join('');
    // Abbreviations carry no accents ("Cálculo I" -> "CalI").
    return (base + romans.join('')).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  /**
   * Break abbreviation ties among planned subjects. For each group sharing a short (existing
   * subjects keep theirs), give the NEW ones more letters of one word — last word first, then the
   * previous ones — until every short in the plan is unique: "ECA3-ED" ×2 -> "ECA3-EDif", "ECA3-EDig".
   * Mutates `items[].short`; returns ["old → new (name)", …] for the report.
   */
  function disambiguateShorts(items) {
    const eff = function (it) { return it.existingId ? (it.existingShort || it.short) : it.short; };
    const groups = {};
    items.forEach(function (it) { const k = normalizeText(eff(it)); (groups[k] = groups[k] || []).push(it); });
    const changes = [];
    Object.keys(groups).forEach(function (k) {
      const group = groups[k];
      const fresh = group.filter(function (it) { return it.base && (!it.existingId || it.renamable); });
      if (group.length < 2 || !fresh.length) return;
      const others = {};
      items.forEach(function (it) { if (group.indexOf(it) === -1) others[normalizeText(eff(it))] = true; });
      group.filter(function (it) { return fresh.indexOf(it) === -1; }).forEach(function (it) { others[normalizeText(eff(it))] = true; });
      const wordsOf = function (it) {
        return String(it.base).split(/\s+/).map(function (t) { return t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''); })
          .filter(function (t) { return t && !isRoman(t) && STOPWORDS.indexOf(t.toLowerCase()) === -1; }).length;
      };
      // Try the same word position in every name, from the last position they all have back to the
      // first ("Equações Diferenciais"/"Eletrônica Digital" -> position 1: Dif/Dig;
      // "Fundamentos … infantil"/"Filosofia … I" -> position 0: Fu/Fi).
      const minWords = Math.min.apply(null, fresh.map(wordsOf));
      for (let idx = minWords - 1; idx >= 0; idx -= 1) {
        for (let n = 2; n <= 8; n += 1) {
          const cand = fresh.map(function (it) {
            const ext = {};
            ext[idx] = wordsOf(it) === 1 ? 3 + n - 1 : n;
            return it.prefix + '-' + subjectShort(it.base, ext);
          });
          const keys = cand.map(normalizeText);
          const unique = keys.every(function (x, i) { return keys.indexOf(x) === i && !others[x]; });
          if (unique) {
            fresh.forEach(function (it, i) {
              const from = it.existingId ? it.existingShort : it.short;
              if (cand[i] === from) return;
              changes.push(from + ' → ' + cand[i] + ' (' + it.name + (it.existingId ? ', já cadastrada' : '') + ')');
              it.short = cand[i];
              if (it.existingId) it.rename = { from: from, to: cand[i] };
            });
            return;
          }
        }
      }
    });
    return changes;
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
   * "ECA-1AN" -> "ECA1", "INF-1AM" -> "INF1", "ECA-5" -> "ECA5". Without a year only the course
   * is kept ("TSI--AN" -> "TSI", "ECA--" -> "ECA"). Null when there is not even a course.
   * @param {string|null} turma
   * @returns {string|null}
   */
  function turmaPrefix(turma) {
    const t = String(turma || '').trim();
    const m = t.match(/^([A-Za-z]+)-(\d+)/);
    if (m) return m[1].toUpperCase() + m[2];
    const c = t.match(/^([A-Za-z]+)-/);
    return c ? c[1].toUpperCase() : null;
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
        // Joint class without a partner: create it as a single-course subject (own turma prefix).
        const prefix = tc && tc.prefixo ? tc.prefixo : turmaPrefix(d.turma);
        if (!prefix) {
          skipped.push(d.disciplina + ' (turma "' + (d.turma || '') + '" sem curso)');
          return;
        }
        // "ECA1 - Cálculo I" / "ECA1-CalI"
        const name = prefix + ' - ' + d.disciplina;
        const key = matchKey(name);
        if (seen[key]) return;
        seen[key] = true;
        const hit = byKey.get(name);
        // Joint class: the single-course subjects ("TSI1 - …", "ECA8 - …") would be duplicates.
        const paired = !!(tc && tc.prefixo);
        const separate = paired ? prefix.split('/').map(function (p) { return byKey.get(p + ' - ' + d.disciplina); })
          .filter(Boolean).map(function (x) { return x.id + ' "' + x.name + '"'; }) : [];
        const defaultShort = prefix + '-' + subjectShort(d.disciplina);
        items.push({ name: name, short: defaultShort, base: d.disciplina, prefix: prefix,
          // An existing subject whose short is still the one this tool generates may be renamed.
          renamable: !!hit && normalizeText(hit.short) === normalizeText(defaultShort),
          existingId: hit ? hit.id : null, existingShort: hit ? hit.short : null,
          joint: paired, separate: separate });
      });
      const renamed = disambiguateShorts(items);
      const shortCount = {};
      items.forEach(function (it) { const k = it.existingId && !it.rename ? it.existingShort : it.short; shortCount[k] = (shortCount[k] || 0) + 1; });
      S.subjectPlan = {
        separateDuplicates: items.filter(function (it) { return it.separate && it.separate.length; })
          .map(function (it) { return it.name + ' ← já existem separadas: ' + it.separate.join(', '); }),
        items: items,
        renamedShorts: renamed,
        toRename: items.filter(function (it) { return it.rename; }),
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

  /** Confirmed: rename tool-generated abbreviations that collided; backup, verify, keep undo. */
  async function applyRenameShorts() {
    const items = S.subjectPlan.toRename.map(function (it) { return { id: it.existingId, name: it.name, from: it.rename.from, to: it.rename.to }; });
    S.busy = true;
    render();
    S.renameBackup = { at: new Date().toISOString(), ttgpid: S.ttgpid, doc: S.docName, subjects: items };
    downloadJson('audit-subject-shorts-before-' + fileStamp() + '.json', S.renameBackup);
    try {
      const failed = await writeSubjectShorts(items.map(function (i) { return { id: i.id, name: i.name, short: i.to }; }), 'rename-short');
      S.message = failed.length
        ? { kind: 'error', text: 'Gravado, mas a conferência falhou para: ' + failed.join(', ') }
        : { kind: 'ok', text: 'Pronto: ' + items.length + ' abreviação(ões) corrigida(s) e conferida(s).' };
      if (!failed.length) await planSubjects();
    } catch (e) {
      S.message = { kind: 'error', text: 'Parou com erro: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Confirmed: restore the abbreviations from before the rename. */
  async function undoRenameShorts() {
    S.busy = true;
    render();
    try {
      const failed = await writeSubjectShorts(S.renameBackup.subjects.map(function (i) { return { id: i.id, name: i.name, short: i.from }; }), 'undo-rename-short');
      S.message = failed.length
        ? { kind: 'error', text: 'Desfazer não conferiu para: ' + failed.join(', ') }
        : { kind: 'ok', text: 'Desfeito: abreviações anteriores restauradas.' };
      if (!failed.length) { S.renameBackup = null; await planSubjects(); }
    } catch (e) {
      S.message = { kind: 'error', text: 'Desfazer parou com erro: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** update subjects {id, short} (field merge) and verify each by re-fetch. Returns failed names. */
  async function writeSubjectShorts(items, action) {
    for (let i = 0; i < items.length; i += CHUNK) {
      await send({ op: 'update', data: { table: 'subjects', rows: items.slice(i, i + CHUNK).map(function (it) {
        return { id: it.id, short: it.short };
      }) } });
    }
    const now = (await fetchTables({ subjects: ['id', 'name', 'short'] })).subjects || [];
    const failed = [];
    items.forEach(function (it) {
      const row = now.find(function (r) { return r.id === it.id; });
      const ok = !!row && row.short === it.short && row.name === it.name;
      if (!ok) failed.push(it.name);
      S.audit.push({ at: new Date().toISOString(), action: action, ttgpid: S.ttgpid, doc: S.docName,
        subjectId: it.id, name: it.name, short: it.short, after: row || null, verifyOk: ok });
    });
    return failed;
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

  // ---------------------------------------------------------------- subject rooms (CSV "Alocação Salas de Aula - Disciplinas")

  /** Manual-map value meaning "ignore this row / this room". */
  const SKIP = '__skip';

  /**
   * localStorage key for the operator's manual matches, per timetable name (the ttgpid changes
   * every time the document is reopened). Values are subject names / room abbreviations, not ids.
   */
  function manualMapKey() { return scopedKey('edu-tools-manual-map-' + (S.docName || S.ttgpid)); }

  /** Load the manual map once the timetable name is known. */
  function ensureManualMap() {
    const key = manualMapKey();
    if (S.manualMapKey !== key) { S.manualMap = loadManualMap(); S.manualMapKey = key; }
  }

  /** Load manual matches saved for this document (never throws). */
  function loadManualMap() {
    try {
      const raw = localStorage.getItem(manualMapKey());
      const m = raw ? JSON.parse(raw) : null;
      if (m && m.subjects && m.rooms) { m.lessons = m.lessons || {}; m.blocks = m.blocks || {}; return m; }
    } catch (e) { /* ignore */ }
    return { subjects: {}, rooms: {}, lessons: {}, blocks: {} };
  }

  /** Persist manual matches for this document (never throws). */
  function saveManualMap() {
    try { localStorage.setItem(manualMapKey(), JSON.stringify(S.manualMap)); } catch (e) { /* ignore */ }
  }

  /** Aggregation used as the Optimal default for subjects that no CSV row matched. */
  const COMMON_ROOMS = 'Qualquer Sala';

  /** Marker in `subjects.metaclassroomids`: rooms before it are Optimal, after it Normal. */
  const NORMAL_MARKER = '*normal';

  /** Split "Salas B18, S16" into room tokens. */
  function roomTokens(cell) {
    return String(cell || '').split(',').map(function (t) { return t.trim(); }).filter(Boolean);
  }

  /**
   * Resolver of room cells ("Lab MA, Labs B17", aggregations, manual room choices) into
   * classroom ids, using the loaded rooms CSV. `unresolved` collects {short: reason}.
   * @param {object[]} classrooms EduPage rows {id, name, short}
   * @returns {{resolve: function(string, string[]): string[], unresolved: object}}
   */
  function roomResolver(classrooms) {
    const unresolvedRooms = {};
    const csvRoom = {};
    S.roomsCsv.rooms.forEach(function (r) { csvRoom[normalizeText(r.short)] = r; });
    const aggs = {};
    Object.keys(S.roomsCsv.aggregations).forEach(function (k) { aggs[normalizeText(k)] = S.roomsCsv.aggregations[k]; });
    // Resolve one CSV cell into classroom ids; `missing` collects what could not be resolved.
    const resolve = function (cell, missing) {
      const ids = [];
      // A manual room choice (or "ignorar") wins over automatic matching.
      const take = function (sh, reason, auto) {
        const manual = S.manualMap.rooms[normalizeText(sh)];
        if (manual === SKIP) return;
        const room = manual ? classrooms.find(function (c) { return normalizeText(c.short) === normalizeText(manual); }) || null : auto;
        if (!room) {
          missing.push('"' + sh + '" ' + reason);
          unresolvedRooms[sh] = reason;
          return;
        }
        if (ids.indexOf(room.id) === -1) ids.push(room.id);
      };
      roomTokens(cell).forEach(function (tok) {
        const key = normalizeText(tok);
        const shorts = aggs[key] || (csvRoom[key] ? [csvRoom[key].short] : null);
        if (!shorts) { take(tok, 'não está no CSV de salas', null); return; }
        shorts.forEach(function (sh) { take(sh, 'não existe no EduPage', matchClassroom(csvRoom[normalizeText(sh)], classrooms)); });
      });
      return ids;
    };
    return { resolve: resolve, unresolved: unresolvedRooms };
  }

  /** Columns of the simultaneous (second) room of a lesson in "Alocação Salas de Aula - Disciplinas". */
  const SIM_OPTIMAL = 'Salas Preferenciais (Simultânea)';
  const SIM_NORMAL = 'Salas Viáveis (Simultânea)';

  /**
   * Second room slot per subject from the simultaneous columns: [optimal…, "*normal", normal…].
   * Rows map to subjects like planSubjectRooms (manual matches included); a joint subject takes
   * the union of its course parts. A row with an unresolved room gives no slot (fail closed).
   * @returns {{bySubject: object, issues: string[]}}
   */
  function simultaneousSlots(subjects, classrooms) {
    const resolve = roomResolver(classrooms).resolve;
    const subIndex = keyIndex(subjects, function (x) { return x.name; });
    const issues = [];
    const parts = {};   // subjectId -> [{row, label}]
    const jointOf = {};
    subjects.forEach(function (x) {
      const m = String(x.name).match(/^([A-Z]+\d+(?:\/[A-Z]+\d+)+) - (.+)$/);
      if (m) m[1].split('/').forEach(function (p) { jointOf[matchKey(p + ' - ' + m[2])] = x; });
    });
    S.subjectRoomsCsv.rows.forEach(function (r) {
      if (!roomTokens(r[SIM_OPTIMAL]).length && !roomTokens(r[SIM_NORMAL]).length) return;
      const name = String(r['Curso'] || '').toUpperCase() + String(r['Sem / Ano'] || '') + ' - ' + r['Disciplina'];
      const manual = S.manualMap.subjects[matchKey(name)];
      if (manual === SKIP) return;
      const subject = (manual ? subIndex.get(manual) : subIndex.get(name)) || jointOf[matchKey(name)];
      const label = name + ' (linha ' + r.__line + ')';
      if (!subject) { issues.push(label + ': sala simultânea sem disciplina no EduPage (resolva em Cadastros → Salas × Disciplinas).'); return; }
      (parts[subject.id] = parts[subject.id] || []).push({ row: r, label: label });
    });
    const bySubject = {};
    Object.keys(parts).forEach(function (id) {
      const missing = [], optimal = [], normalAll = [];
      parts[id].forEach(function (x) {
        resolve(x.row[SIM_OPTIMAL], missing).forEach(function (rid) { if (optimal.indexOf(rid) === -1) optimal.push(rid); });
        resolve(x.row[SIM_NORMAL], missing).forEach(function (rid) { if (normalAll.indexOf(rid) === -1) normalAll.push(rid); });
      });
      if (missing.length) { issues.push(parts[id].map(function (x) { return x.label; }).join(' + ') + ': sala simultânea não resolvida — sala ' + missing.join(', sala ')); return; }
      const normal = normalAll.filter(function (rid) { return optimal.indexOf(rid) === -1; });
      const slot = optimal.concat(normal.length ? [NORMAL_MARKER].concat(normal) : []);
      if (slot.length) bySubject[id] = slot;
    });
    return { bySubject: bySubject, issues: issues };
  }

  /**
   * Build the assignment plan: map every CSV row to a subject ("<Curso><Ano> - <Disciplina>"),
   * expand aggregations, resolve room abbreviations to classroom ids, and build
   * metaclassroomids = [...optimal, "*normal", ...normal]. Every mismatch is reported.
   */
  async function planSubjectRooms() {
    if (!S.subjectRoomsCsv) return;
    ensureManualMap();
    if (!S.roomsCsv) {
      S.message = { kind: 'error', text: 'Carregue antes o CSV de salas (cartão 4): ele define os agrupamentos.' };
      return render();
    }
    S.busy = true;
    render();
    try {
      const t = await fetchTables({ subjects: ['id', 'name', 'short', 'metaclassroomids'], classrooms: ['id', 'name', 'short'] });
      const subjects = t.subjects || [];
      const classrooms = t.classrooms || [];
      const subIndex = keyIndex(subjects, function (s) { return s.name; });
      const unmatchedRows = [];
      subjects.forEach(function (s) {
        // Joint subject "TSI1/ECA8 - X" also answers to "TSI1 - X" and "ECA8 - X" (unless those exist).
        const m = String(s.name).match(/^([A-Z]+\d+(?:\/[A-Z]+\d+)+) - (.+)$/);
        if (m) m[1].split('/').forEach(function (p) { subIndex.add(p + ' - ' + m[2], s); });
      });
      const resolver = roomResolver(classrooms);
      const resolve = resolver.resolve;
      const unresolvedRooms = resolver.unresolved;
      const issues = [];
      const info = [];
      const byId = {};

      const matched = {};
      const csvByKey = {};   // matchKey("<Curso><Ano> - <Disciplina>") -> CSV row (for joint subjects)
      S.subjectRoomsCsv.rows.forEach(function (r) {
        const prefix = String(r['Curso'] || '').toUpperCase() + String(r['Sem / Ano'] || '');
        const name = prefix + ' - ' + r['Disciplina'];
        const label = name + ' (linha ' + r.__line + ')';
        if (!csvByKey[matchKey(name)]) csvByKey[matchKey(name)] = { row: r, label: label };
        const manual = S.manualMap.subjects[matchKey(name)];
        if (manual === SKIP) { issues.push(label + ': ignorada pelo operador'); return; }
        const subject = manual ? subIndex.get(manual) : subIndex.get(name);
        if (manual && !subject) { issues.push(label + ': o casamento manual aponta para uma disciplina que não existe mais'); }
        if (subject) matched[subject.id] = true;
        if (!subject) {
          if (subIndex.count(name) > 1) { issues.push(label + ': mais de uma disciplina com esse nome no EduPage'); return; }
          const hint = suggestSubject(name, subjects);
          issues.push(label + ': disciplina não cadastrada no EduPage' + (hint ? ' — parecida com "' + hint.name + '"?' : ''));
          unmatchedRows.push({ key: name, label: label, hintId: hint ? hint.id : null });
          return;
        }
        if (!roomTokens(r['Salas Preferenciais']).length && !roomTokens(r['Salas Viáveis']).length) {
          issues.push(label + ': sem salas no CSV (não alterada)');
          return;
        }
        const missing = [];
        const optimal = resolve(r['Salas Preferenciais'], missing);
        const normal = resolve(r['Salas Viáveis'], missing).filter(function (id) { return optimal.indexOf(id) === -1; });
        if (missing.length) {
          // Fail closed: never write a partial room list.
          issues.push(label + ': não alterada — sala ' + missing.join(', sala '));
          return;
        }
        if (byId[subject.id]) { issues.push(label + ': disciplina repetida no CSV (vale a primeira linha)'); return; }
        const next = optimal.concat(normal.length ? [NORMAL_MARKER].concat(normal) : []);
        byId[subject.id] = {
          id: subject.id, name: subject.name, before: subject.metaclassroomids || [], after: next,
          optimal: optimal.length, normal: normal.length,
          same: JSON.stringify(subject.metaclassroomids || []) === JSON.stringify(next)
        };
      });
      // Joint subjects ("MCT4/INF4 - Geografia II") have no row of their own: their rooms come
      // from the rows of each course part ("MCT4 - …", "INF4 - …"), merged — Optimal = union of
      // the parts' Optimal, Normal = union of the parts' Normal minus Optimal. Fail closed.
      subjects.forEach(function (s) {
        if (matched[s.id]) return;
        const m = String(s.name).match(/^([A-Z]+\d+(?:\/[A-Z]+\d+)+) - (.+)$/);
        if (!m) return;
        const parts = m[1].split('/');
        const found = parts.map(function (p) { return csvByKey[matchKey(p + ' - ' + m[2])] || null; });
        const rows = found.filter(Boolean);
        if (!rows.length) return;   // no part row -> common rooms below
        matched[s.id] = true;
        const label = s.name + ' (conjunta: ' + rows.map(function (x) { return x.label; }).join(' + ') + ')';
        if (rows.length < parts.length) {
          info.push(label + ': só ' + rows.length + ' de ' + parts.length + ' cursos têm linha no CSV — usei a(s) que existe(m)');
        }
        const missing = [];
        const optimal = [];
        const normalAll = [];
        rows.forEach(function (x) {
          resolve(x.row['Salas Preferenciais'], missing).forEach(function (id) { if (optimal.indexOf(id) === -1) optimal.push(id); });
          resolve(x.row['Salas Viáveis'], missing).forEach(function (id) { if (normalAll.indexOf(id) === -1) normalAll.push(id); });
        });
        if (missing.length) { issues.push(label + ': não alterada — sala ' + missing.join(', sala ')); return; }
        if (!optimal.length && !normalAll.length) { issues.push(label + ': sem salas no CSV (não alterada)'); return; }
        const normal = normalAll.filter(function (id) { return optimal.indexOf(id) === -1; });
        const next = optimal.concat(normal.length ? [NORMAL_MARKER].concat(normal) : []);
        byId[s.id] = {
          id: s.id, name: s.name, before: s.metaclassroomids || [], after: next,
          optimal: optimal.length, normal: normal.length, isJoint: true,
          same: JSON.stringify(s.metaclassroomids || []) === JSON.stringify(next)
        };
      });
      // Subjects that no CSV row matched get the common rooms as Optimal.
      const unmatched = subjects.filter(function (s) { return !matched[s.id]; });
      let defaults = 0;
      if (unmatched.length) {
        const commonMissing = [];
        const common = resolve(COMMON_ROOMS, commonMissing);
        if (commonMissing.length || !common.length) {
          issues.push(unmatched.length + ' disciplina(s) sem linha no CSV não receberam salas comuns: "' + COMMON_ROOMS +
            '" — sala ' + (commonMissing.join(', sala ') || 'nenhuma resolvida'));
        } else {
          unmatched.forEach(function (s) {
            byId[s.id] = {
              id: s.id, name: s.name, before: s.metaclassroomids || [], after: common.slice(),
              optimal: common.length, normal: 0, isDefault: true,
              same: JSON.stringify(s.metaclassroomids || []) === JSON.stringify(common)
            };
            defaults += 1;
          });
        }
      }
      const items = Object.keys(byId).map(function (k) { return byId[k]; });
      const roomShort = {};
      classrooms.forEach(function (c) { roomShort[c.id] = c.short; });
      S.subjectRoomPlan = {
        items: items,
        defaults: defaults,
        unmatchedRows: unmatchedRows,
        unresolvedRooms: unresolvedRooms,
        defaultIds: items.filter(function (i) { return i.isDefault; }).map(function (i) { return i.id; }),
        subjects: subjects.map(function (x) { return { id: x.id, name: x.name }; }),
        classrooms: classrooms.map(function (x) { return { id: x.id, name: x.name, short: x.short }; }),
        toUpdate: items.filter(function (i) { return !i.same; }),
        issues: issues,
        info: info,
        roomShort: roomShort
      };
      S.message = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Erro ao preparar: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Confirmed: back up, write metaclassroomids, verify, keep undo. */
  async function applySubjectRooms() {
    const items = S.subjectRoomPlan.toUpdate.slice();
    S.busy = true;
    S.message = { kind: 'info', text: 'Gravando salas de ' + items.length + ' disciplina(s)…' };
    render();
    S.subjectRoomsBackup = { at: new Date().toISOString(), ttgpid: S.ttgpid, doc: S.docName,
      subjects: items.map(function (i) { return { id: i.id, name: i.name, metaclassroomids: i.before }; }) };
    downloadJson('audit-subject-rooms-before-' + fileStamp() + '.json', S.subjectRoomsBackup);
    try {
      const res = await writeSubjectRooms(items.map(function (i) { return { id: i.id, name: i.name, value: i.after, before: i.before }; }), 'assign-subject-rooms');
      S.message = res.failed.length
        ? { kind: 'error', text: 'Gravado, mas a conferência falhou para: ' + res.failed.join(', ') }
        : { kind: 'ok', text: 'Pronto: salas de ' + items.length + ' disciplina(s) gravadas e conferidas relendo do EduPage.' };
      S.subjectRoomPlan = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Parou com erro: ' + e.message + '. Use "Desfazer salas".' };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Confirmed: restore metaclassroomids from the backup. */
  async function undoSubjectRooms() {
    S.busy = true;
    render();
    try {
      const res = await writeSubjectRooms(S.subjectRoomsBackup.subjects.map(function (s) {
        return { id: s.id, name: s.name, value: s.metaclassroomids, before: null };
      }), 'undo-subject-rooms');
      S.message = res.failed.length
        ? { kind: 'error', text: 'Desfazer não conferiu para: ' + res.failed.join(', ') }
        : { kind: 'ok', text: 'Desfeito: salas anteriores de ' + S.subjectRoomsBackup.subjects.length + ' disciplina(s) restauradas.' };
      if (!res.failed.length) S.subjectRoomsBackup = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Desfazer parou com erro: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /**
   * Write `subjects.metaclassroomids` in chunks and verify each row by re-fetch.
   * @param {Array<{id:string,name:string,value:string[],before:string[]|null}>} items
   * @param {string} action audit label
   * @returns {Promise<{failed:string[]}>}
   */
  async function writeSubjectRooms(items, action) {
    for (let i = 0; i < items.length; i += CHUNK) {
      await send({ op: 'update', data: { table: 'subjects', rows: items.slice(i, i + CHUNK).map(function (it) {
        return { id: it.id, metaclassroomids: it.value };
      }) } });
    }
    const now = (await fetchTables({ subjects: ['id', 'metaclassroomids'] })).subjects || [];
    const failed = [];
    items.forEach(function (it) {
      const row = now.find(function (s) { return s.id === it.id; });
      const ok = !!row && JSON.stringify(row.metaclassroomids || []) === JSON.stringify(it.value);
      if (!ok) failed.push(it.name);
      S.audit.push({ at: new Date().toISOString(), action: action, ttgpid: S.ttgpid, doc: S.docName,
        subjectId: it.id, name: it.name, before: it.before, after: row ? row.metaclassroomids : null, verifyOk: ok });
    });
    return { failed: failed };
  }

  /** Read a rooms CSV or subject-rooms CSV chosen in its card. */
  function onRoomFile(kind, file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function () {
      try {
        const text = String(reader.result);
        if (kind === 'rooms') {
          S.roomsCsv = parseRooms(text, file.name);
          S.roomPlan = null;
          S.subjectRoomPlan = null;
          S.message = null;
        } else {
          const rows = csvObjects(text);
          if (!rows.length || !('Disciplina' in rows[0]) || !('Salas Preferenciais' in rows[0])) {
            throw new Error('cabeçalho esperado: Disciplina, Curso, Sem / Ano, …, Salas Preferenciais, Salas Viáveis');
          }
          rows.forEach(function (r, i) { r.__line = i + 2; });
          S.subjectRoomsCsv = { source: file.name, rows: rows.filter(function (r) { return r['Disciplina']; }) };
          S.subjectRoomPlan = null;
          S.message = null;
        }
      } catch (e) {
        S.message = { kind: 'error', text: file.name + ': ' + e.message };
        render();
        return;
      }
      render();
      // Read-only comparisons right away (rooms first: they define the aggregations).
      (async function () {
        if (!S.gsh) return;
        if (kind === 'rooms') await planRooms();
        if (S.roomsCsv && S.subjectRoomsCsv) await planSubjectRooms();
        // The lesson plan uses the simultaneous rooms: refresh it when it exists.
        if (S.lessonPlan && S.csv) await planLessons();
      })();
    };
    reader.readAsText(file, 'utf-8');
  }

  // ---------------------------------------------------------------- teacher preferences (form CSV → card relationships)
  // Mapping documented in docs/teacher-preferences.md.

  /** Relation notes managed by the preferences tool (compared with matchKey). */
  const PREF_RULES = {
    r1: 'Regra Geral 1: Tentativa segundo dia livre (efetivo)',
    r2: 'Regra Geral 2: Máximo de 4 Períodos Consecutivos',
    r2h8: 'Regra Geral 2: Jornada máxima 8h',
    r2blocks: 'Regra 2: Evita mais de 3 perídos (blocos de 4+ da mesma disciplina)',
    // Capacitação = like Regra 1, but with two free days instead of "Regra Geral 1".
    cap: 'Capacitação: 2 dias Livres'
    // "Garantia de 1 dia Livre" is deliberately not managed (left as it is in EduPage).
  };
  const WEEKDAYS = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'];

  /** "Segunda, Sexta" / "Seg, Qui" -> [0, 4] (sorted weekday indexes). */
  function parseWeekdays(cell) {
    const map = { segunda: 0, seg: 0, terca: 1, ter: 1, quarta: 2, qua: 2, quinta: 3, qui: 3, sexta: 4, sex: 4 };
    const out = [];
    String(cell || '').split(/[,;\s]+/).forEach(function (t) {
      const d = map[normalizeText(t)];
      if (d != null && out.indexOf(d) === -1) out.push(d);
    });
    return out.sort();
  }

  /** Period ranges (period numbers = timeoff string index; index 0 is unused). */
  const SHIFT_PERIODS = { manha: [1, 6], tarde: [7, 12], noite: [13, 18] };

  /**
   * Slots Regra 3 never blocks: Wednesday T5–T6 (periods 11–12), the "Reunião Docente".
   * Even a teacher who picked "Quarta à tarde" stays available there.
   */
  const ALWAYS_FREE = [{ day: 2, periods: [11, 12], label: 'quarta T5–T6 (reunião docente)' }];

  /**
   * Regra Geral 3 → teacher timeoff: everything available except the chosen shifts, and never
   * the ALWAYS_FREE slots (Wednesday T5–T6).
   * Grid: [[[mon, tue, wed, thu, fri]]], each a 19-char string, char i = period i ("1" free, "0" blocked).
   * @param {{manha:number[], tarde:number[], noite:number[]}} shifts weekday indexes per shift
   */
  function shiftsTimeoff(shifts) {
    const days = WEEKDAYS.map(function () { return '1'.repeat(19).split(''); });
    Object.keys(SHIFT_PERIODS).forEach(function (k) {
      (shifts[k] || []).forEach(function (d) {
        for (let p = SHIFT_PERIODS[k][0]; p <= SHIFT_PERIODS[k][1]; p += 1) days[d][p] = '0';
      });
    });
    ALWAYS_FREE.forEach(function (f) { f.periods.forEach(function (p) { days[f.day][p] = '1'; }); });
    return [[days.map(function (d) { return d.join(''); })]];
  }

  /** Human summary of chosen shifts: "Manhã Seg, Qui · Noite Sex". */
  function shiftsLabel(shifts) {
    return [['manha', 'Manhã'], ['tarde', 'Tarde'], ['noite', 'Noite']].filter(function (k) { return shifts[k[0]].length; })
      .map(function (k) { return k[1] + ' ' + shifts[k[0]].map(function (d) { return WEEKDAYS[d].slice(0, 3); }).join(', '); }).join(' · ');
  }

  /** [0, 4] -> "Preparação Segunda OU Sexta". */
  function prepNote(days) {
    return days.length ? 'Preparação ' + days.map(function (d) { return WEEKDAYS[d]; }).join(' OU ') : null;
  }

  /** Name tokens for teacher matching (no accents/case, no "da/de/dos", no initials). */
  function nameTokens(value) {
    return normalizeText(String(value).replace(/\./g, ' ')).split(' ').filter(function (t) {
      return t.length > 1 && ['da', 'de', 'do', 'das', 'dos', 'e'].indexOf(t) === -1;
    });
  }

  /**
   * Find the teacher of a form answer. Tries, in order, and only accepts a unique hit:
   * same name; one name contained in the other with the same first name; same first and last
   * name; e-mail local part equal to two of the teacher's names ("docenteexemplo@").
   * @returns {{teacher:object|null, how:string}}
   */
  function matchTeacher(name, email, teachers) {
    const nt = nameTokens(name);
    if (!nt.length) return { teacher: null, how: 'nome vazio' };
    const tk = teachers.map(function (t) { return { t: t, k: nameTokens(t.name || ((t.firstname || '') + ' ' + (t.lastname || ''))) }; })
      .filter(function (x) { return x.k.length; });
    const sub = function (a, b) { return a.every(function (x) { return b.indexOf(x) !== -1; }); };
    const tests = [
      ['exato', function (x) { return x.k.join(' ') === nt.join(' '); }],
      ['aproximado', function (x) { return x.k[0] === nt[0] && (sub(nt, x.k) || sub(x.k, nt)); }],
      ['primeiro e último nome', function (x) { return x.k[0] === nt[0] && x.k[x.k.length - 1] === nt[nt.length - 1]; }]
    ];
    for (let i = 0; i < tests.length; i += 1) {
      const hits = tk.filter(tests[i][1]);
      if (hits.length === 1) return { teacher: hits[0].t, how: tests[i][0] };
      if (hits.length > 1 && i === 0) return { teacher: null, how: 'mais de um professor com esse nome' };
    }
    const local = String(email || '').split('@')[0].toLowerCase().replace(/[^a-z]/g, '');
    if (local) {
      const hits = tk.filter(function (x) {
        return x.k.some(function (a) { return x.k.some(function (b) { return a !== b && a + b === local; }); });
      });
      if (hits.length === 1) return { teacher: hits[0].t, how: 'e-mail' };
    }
    return { teacher: null, how: 'não encontrado' };
  }

  /**
   * Parse the preferences form export (Google Forms CSV, header in row 1).
   * Columns by letter: A data/hora, B e-mail, C nome, D regra, E/H preparação (Regra 1/2),
   * I jornada 8h, J consecutivos, G/L/Q abdicar, M/N/O turnos (Regra 3), R preparação (Capacitação).
   */
  function parsePreferences(text, source) {
    const rows = parseCsv(text).filter(function (r) { return r.some(function (c) { return String(c).trim(); }); });
    if (!rows.length) throw new Error('arquivo vazio');
    const header = rows[0];
    const c = function (letter) { return colIndex(letter); };
    const warnings = [];
    if (!/regra/i.test(header[c('D')] || '')) warnings.push('Coluna D não parece ser a escolha da regra: "' + String(header[c('D')] || '').slice(0, 60) + '"');
    if (!/prepara/i.test(header[c('E')] || '')) warnings.push('Coluna E não parece ser o dia de preparação.');
    const answers = rows.slice(1).map(function (r, i) {
      const cell = function (letter) { return String(r[c(letter)] || '').replace(/\s+/g, ' ').trim(); };
      const ruleText = cell('D');
      const rule = /^regra geral 1/i.test(ruleText) ? 'r1' : /^regra geral 2/i.test(ruleText) ? 'r2'
        : /^regra geral 3/i.test(ruleText) ? 'r3' : /^capacita/i.test(ruleText) ? 'cap' : null;
      return {
        line: i + 2, at: cell('A'), email: cell('B'), name: cell('C'), rule: rule, ruleText: ruleText,
        prep: parseWeekdays(rule === 'r2' ? cell('H') : rule === 'cap' ? cell('R') : cell('E')),
        h8: normalizeText(cell('I')) === 'sim',
        noBlocks: /nao quero/.test(normalizeText(cell('J'))),
        // "Reunião docente (quarta 16h45) conta como dia presencial?" — F (Regra 1), K (Regra 2),
        // P (Regra 3); Capacitação has no such question.
        meeting: normalizeText(rule === 'r1' ? cell('F') : rule === 'r2' ? cell('K') : rule === 'r3' ? cell('P') : '') === 'sim',
        meetingNo: normalizeText(rule === 'r1' ? cell('F') : rule === 'r2' ? cell('K') : rule === 'r3' ? cell('P') : '') === 'nao',
        shifts: { manha: parseWeekdays(cell('M')), tarde: parseWeekdays(cell('N')), noite: parseWeekdays(cell('O')) }
      };
    }).filter(function (a) { return a.name; });
    return { source: source || null, answers: answers, warnings: warnings };
  }

  /** Answer assumed for a teacher who is in EduPage but not in the form: Regra 1, Segunda OU Sexta. */
  const DEFAULT_ANSWER = { line: null, at: '', email: '', name: '', rule: 'r1', ruleText: 'padrão (sem resposta)',
    prep: [0, 4], h8: false, noBlocks: false };

  /** "20/10/2026 06:32:25" -> sortable number (0 when unparseable). */
  function formTime(value) {
    const m = String(value).match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/);
    return m ? Number(m[3] + m[2] + m[1] + m[4] + m[5] + m[6]) : 0;
  }

  /**
   * Plan: for every teacher, the managed relations (Regra Geral 1, Regra Geral 2 and its two
   * extras, Capacitação, every "Preparação …") must contain them exactly where the form
   * says. A teacher registered in EduPage without an answer counts as Regra Geral 1 + "Preparação
   * Segunda OU Sexta" (DEFAULT_ANSWER). Every mismatch is reported.
   */
  async function planPreferences() {
    if (!S.prefsCsv) return;
    S.busy = true;
    render();
    try {
      const t = await fetchTables({ teachers: ['id', 'short', 'name', 'firstname', 'lastname', 'timeoff'],
        cardrelationships: ['id', 'note', 'typ', 'teacherids', 'disabled'] });
      const teachers = t.teachers || [];
      const relations = t.cardrelationships || [];
      const relByKey = keyIndex(relations, function (r) { return r.note; });
      const issues = [];
      const info = [];
      const shortOf = {};
      teachers.forEach(function (x) { shortOf[x.id] = x.short || x.name; });

      // Managed relations: the general rules plus every "Preparação …".
      const managed = {};
      Object.keys(PREF_RULES).forEach(function (k) {
        const r = relByKey.get(PREF_RULES[k]);
        if (r) managed[r.id] = r;
        else issues.push('Relação "' + PREF_RULES[k] + '" não existe no EduPage.');
      });
      relations.forEach(function (r) { if (/^prepara/i.test(normalizeText(r.note))) managed[r.id] = r; });
      // Notes are the key: two managed relations with the same note are ambiguous.
      const seenNote = {};
      Object.keys(managed).forEach(function (id) {
        const k = matchKey(managed[id].note);
        if (seenNote[k]) issues.push('Duas relações com a nota "' + managed[id].note.trim() + '" (' + seenNote[k] + ', ' + id +
          ') — quem escolher essa opção fica de fora; apague ou renomeie uma no EduPage.');
        else seenNote[k] = id;
      });

      // One answer per teacher (latest wins).
      const byTeacher = {};
      S.prefsCsv.answers.forEach(function (a) {
        const label = a.name + ' (linha ' + a.line + ')';
        if (!a.rule) { issues.push(label + ': regra não reconhecida na coluna D'); return; }
        const m = matchTeacher(a.name, a.email, teachers);
        if (!m.teacher) { issues.push(label + ': professor ' + m.how + ' no EduPage'); return; }
        if (m.how !== 'exato') info.push(label + ' → ' + shortOf[m.teacher.id] + ' (casado por ' + m.how + ')');
        const prev = byTeacher[m.teacher.id];
        if (prev) {
          const keep = formTime(a.at) >= formTime(prev.answer.at) ? a : prev.answer;
          issues.push(shortOf[m.teacher.id] + ': respondeu mais de uma vez — vale a resposta de ' + keep.at);
          byTeacher[m.teacher.id] = { teacher: m.teacher, answer: keep };
          return;
        }
        byTeacher[m.teacher.id] = { teacher: m.teacher, answer: a };
      });

      // Teachers registered in EduPage who did not answer: treated as if they had chosen
      // Regra Geral 1 with preparation "Segunda OU Sexta".
      const defaulted = [];
      teachers.forEach(function (x) {
        if (byTeacher[x.id]) return;
        byTeacher[x.id] = { teacher: x, defaulted: true, answer: Object.assign({}, DEFAULT_ANSWER, {
          prep: DEFAULT_ANSWER.prep.slice(), shifts: { manha: [], tarde: [], noite: [] } }) };
        defaulted.push(shortOf[x.id]);
      });

      // Expected managed relations per teacher.
      const want = {};   // relationId -> {teacherId: true}
      const timeoffItems = [];   // Regra Geral 3 → teachers.timeoff
      const perTeacher = [];
      Object.keys(managed).forEach(function (id) { want[id] = {}; });
      const put = function (note, tid, label) {
        const r = relByKey.get(note);
        if (!r) {
          issues.push(label + ': relação "' + note + '" ' + (relByKey.count(note) > 1 ? 'aparece mais de uma vez' : 'não existe') + ' no EduPage');
          return null;
        }
        if (!want[r.id]) { want[r.id] = {}; managed[r.id] = r; }
        want[r.id][tid] = true;
        return r.note.trim();
      };
      Object.keys(byTeacher).forEach(function (tid) {
        const a = byTeacher[tid].answer;
        const label = shortOf[tid];
        const got = [];
        if (a.rule === 'r1' || a.rule === 'r2' || a.rule === 'cap') {
          got.push(put(a.rule === 'r1' ? PREF_RULES.r1 : a.rule === 'r2' ? PREF_RULES.r2 : PREF_RULES.cap, tid, label));
          if (a.rule === 'r2' && a.h8) got.push(put(PREF_RULES.r2h8, tid, label));
          if (a.rule === 'r2' && a.noBlocks) got.push(put(PREF_RULES.r2blocks, tid, label));
          if (a.prep.length) got.push(put(prepNote(a.prep), tid, label));
          else issues.push(label + ': ' + ({ r1: 'Regra 1', r2: 'Regra 2', cap: 'Capacitação' })[a.rule] + ' sem dia de preparação marcado');
        } else if (a.rule === 'r3') {
          const n = a.shifts.manha.length + a.shifts.tarde.length + a.shifts.noite.length;
          if (n > 3) issues.push(label + ': Regra 3 com ' + n + ' turnos (máximo 3)');
          if (a.shifts.manha.indexOf(0) !== -1 && a.shifts.noite.indexOf(4) !== -1) issues.push(label + ': Regra 3 com segunda-manhã E sexta-noite');
          const next = shiftsTimeoff(a.shifts);
          const cur = byTeacher[tid].teacher.timeoff || [];
          timeoffItems.push({ id: tid, short: label, shifts: shiftsLabel(a.shifts), before: cur, after: next,
            changed: JSON.stringify(cur) !== JSON.stringify(next) });
        }
        perTeacher.push({ id: tid, short: label, rule: a.rule, relations: got.filter(Boolean) });
      });

      // Build the per-relation diff over every teacher (answered or defaulted).
      const answered = {};
      Object.keys(byTeacher).forEach(function (tid) { answered[tid] = true; });
      const items = Object.keys(managed).map(function (id) {
        const r = managed[id];
        const before = (r.teacherids || []).filter(Boolean);
        const kept = before.filter(function (tid) { return !answered[tid] || want[id][tid]; });
        const added = Object.keys(want[id]).filter(function (tid) { return before.indexOf(tid) === -1; });
        const after = kept.concat(added);
        const removed = before.filter(function (tid) { return after.indexOf(tid) === -1; });
        // Every managed relation is switched off when nobody is left in it, on otherwise.
        const disabledBefore = !!r.disabled;
        const disabledAfter = after.length === 0;
        return { id: id, note: r.note.trim(), before: r.teacherids || [], after: after,
          added: added.map(function (x) { return shortOf[x]; }), removed: removed.map(function (x) { return shortOf[x]; }),
          disabledBefore: disabledBefore, disabledAfter: disabledAfter,
          changed: added.length + removed.length > 0 || disabledBefore !== disabledAfter };
      }).sort(function (a, b) { return a.note.localeCompare(b.note); });

      const noAnswer = defaulted;
      S.prefPlan = {
        items: items,
        toUpdate: items.filter(function (i) { return i.changed; }),
        timeoffItems: timeoffItems,
        timeoffToUpdate: timeoffItems.filter(function (i) { return i.changed; }),
        issues: issues,
        info: info,
        perTeacher: perTeacher,
        answered: Object.keys(byTeacher).length - defaulted.length,
        noAnswer: noAnswer
      };
      S.message = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Erro ao comparar preferências: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Confirmed: back up teacherids, write, verify each relation, keep undo. */
  async function applyPreferences() {
    const items = S.prefPlan.toUpdate.slice();
    const toff = S.prefPlan.timeoffToUpdate.slice();
    S.busy = true;
    S.message = { kind: 'info', text: 'Atualizando ' + items.length + ' relação(ões) e o tempo livre de ' + toff.length + ' professor(es)…' };
    render();
    S.prefBackup = { at: new Date().toISOString(), ttgpid: S.ttgpid, doc: S.docName,
      relations: items.map(function (i) { return { id: i.id, note: i.note, teacherids: i.before, disabled: i.disabledBefore }; }),
      timeoff: toff.map(function (i) { return { id: i.id, short: i.short, timeoff: i.before }; }) };
    downloadJson('audit-preferences-before-' + fileStamp() + '.json', S.prefBackup);
    try {
      const res = await writeRelationTeachers(items.map(function (i) {
        return { id: i.id, note: i.note, value: i.after, before: i.before, disabled: i.disabledAfter };
      }), 'set-relation-teachers');
      const res2 = await writeTeacherTimeoff(toff.map(function (i) { return { id: i.id, short: i.short, value: i.after, before: i.before }; }), 'rule3-timeoff');
      const failed = res.failed.concat(res2.failed);
      S.message = failed.length
        ? { kind: 'error', text: 'Gravado, mas a conferência falhou para: ' + failed.join(', ') }
        : { kind: 'ok', text: 'Pronto: ' + items.length + ' relação(ões) e ' + toff.length + ' tempo(s) livre(s) atualizados e conferidos.' };
      if (!failed.length) await planPreferences();
    } catch (e) {
      S.message = { kind: 'error', text: 'Parou com erro: ' + e.message + '. Use "Desfazer".' };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Confirmed: restore teacherids from the backup. */
  async function undoPreferences() {
    S.busy = true;
    render();
    try {
      const res = await writeRelationTeachers(S.prefBackup.relations.map(function (r) {
        return { id: r.id, note: r.note, value: r.teacherids, before: null, disabled: r.disabled };
      }), 'undo-relation-teachers');
      const res2 = await writeTeacherTimeoff(S.prefBackup.timeoff.map(function (r) {
        return { id: r.id, short: r.short, value: r.timeoff, before: null };
      }), 'undo-rule3-timeoff');
      const failed = res.failed.concat(res2.failed);
      S.message = failed.length
        ? { kind: 'error', text: 'Desfazer não conferiu para: ' + failed.join(', ') }
        : { kind: 'ok', text: 'Desfeito: relações e tempos livres anteriores restaurados.' };
      if (!failed.length) { S.prefBackup = null; await planPreferences(); }
    } catch (e) {
      S.message = { kind: 'error', text: 'Desfazer parou com erro: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /**
   * Write `cardrelationships.teacherids` (field-level merge, docs/api-behavior.md §7b) and verify
   * each row by re-fetch (blank "" entries are ignored when comparing).
   */
  async function writeRelationTeachers(items, action) {
    for (let i = 0; i < items.length; i += CHUNK) {
      await send({ op: 'update', data: { table: 'cardrelationships', rows: items.slice(i, i + CHUNK).map(function (it) {
        const row = { id: it.id, teacherids: it.value };
        if (typeof it.disabled === 'boolean') row.disabled = it.disabled;
        return row;
      }) } });
    }
    const now = (await fetchTables({ cardrelationships: ['id', 'teacherids', 'disabled'] })).cardrelationships || [];
    const norm = function (a) { return (a || []).filter(Boolean).slice().sort().join(','); };
    const failed = [];
    items.forEach(function (it) {
      const row = now.find(function (r) { return r.id === it.id; });
      const ok = !!row && norm(row.teacherids) === norm(it.value) &&
        (typeof it.disabled !== 'boolean' || !!row.disabled === it.disabled);
      if (!ok) failed.push(it.note);
      S.audit.push({ at: new Date().toISOString(), action: action, ttgpid: S.ttgpid, doc: S.docName,
        relationId: it.id, note: it.note, before: it.before, after: row ? row.teacherids : null,
        disabled: row ? !!row.disabled : null, verifyOk: ok });
    });
    return { failed: failed };
  }

  /** Write teachers.timeoff (merge; only timeoff is sent) and verify each row by re-fetch. */
  async function writeTeacherTimeoff(items, action) {
    for (let i = 0; i < items.length; i += CHUNK) {
      await send({ op: 'update', data: { table: 'teachers', rows: items.slice(i, i + CHUNK).map(function (it) {
        return { id: it.id, timeoff: it.value };
      }) } });
    }
    const now = items.length ? (await fetchTables({ teachers: ['id', 'timeoff'] })).teachers || [] : [];
    const failed = [];
    items.forEach(function (it) {
      const row = now.find(function (r) { return r.id === it.id; });
      const ok = !!row && JSON.stringify(row.timeoff) === JSON.stringify(it.value);
      if (!ok) failed.push(it.short);
      S.audit.push({ at: new Date().toISOString(), action: action, ttgpid: S.ttgpid, doc: S.docName,
        teacherId: it.id, short: it.short, before: it.before, after: row ? row.timeoff : null, verifyOk: ok });
    });
    return { failed: failed };
  }

  /** Read the preferences form CSV and compare right away (read-only). */
  async function onPrefsFile(files) {
    const file = files && files[0];
    if (!file) return;
    try {
      S.prefsCsv = parsePreferences(await readText(file), file.name);
      S.prefPlan = null;
      S.meetingPlans = {};
      S.message = null;
    } catch (e) {
      S.prefsCsv = null;
      S.message = { kind: 'error', text: file.name + ': ' + e.message };
    }
    render();
    if (S.prefsCsv && S.gsh) { await planPreferences(); await planMeetings(); }
  }

  // ---------------------------------------------------------------- lessons (aulas) from the distribution

  /** Card length limit: one shift has 6 periods (M1–M6, T1–T6, N0–N5). */
  const MAX_DURATION = 6;
  /** Up to this many periods a discipline stays one block; more is split in half. */
  const DEFAULT_BLOCK_MAX = 3;

  /**
   * Default blocks of a lesson: up to DEFAULT_BLOCK_MAX periods together, more split in half
   * (larger half first): 3 → [3], 4 → [2,2], 5 → [3,2], 6 → [3,3].
   * @param {number} periods
   * @returns {number[]}
   */
  function defaultBlocks(periods) {
    return periods <= DEFAULT_BLOCK_MAX ? [periods] : [Math.ceil(periods / 2), Math.floor(periods / 2)];
  }

  /**
   * Every way to cut `periods` into blocks of at most `max` (each in non-increasing order),
   * largest blocks first: 4 → [[4],[3,1],[2,2],[2,1,1],[1,1,1,1]].
   * @param {number} periods
   * @param {number} max
   * @returns {number[][]}
   */
  function blockPartitions(periods, max) {
    if (periods === 0) return [[]];
    const out = [];
    for (let b = Math.min(periods, max); b >= 1; b -= 1) {
      blockPartitions(periods - b, b).forEach(function (rest) { out.push([b].concat(rest)); });
    }
    return out;
  }

  /** "3+2" label of a block list. */
  function blocksLabel(blocks) { return blocks.join('+'); }

  /**
   * Parse a saved "3+2" block list; null when it is not a valid cut of `periods`
   * (wrong sum, block < 1 or > MAX_DURATION).
   * @param {string} value
   * @param {number} periods
   * @returns {number[]|null}
   */
  function parseBlocks(value, periods) {
    if (!/^\d+(\+\d+)*$/.test(String(value || ''))) return null;
    const b = String(value).split('+').map(Number).sort(function (x, y) { return y - x; });
    const sum = b.reduce(function (n, x) { return n + x; }, 0);
    return sum === periods && b.every(function (x) { return x >= 1 && x <= MAX_DURATION; }) ? b : null;
  }

  /**
   * EduPage lessons for a block list: a lesson has one card length (`durationperiods`) and
   * `count` cards, so each distinct size is one lesson: [3,2] → 3×1 + 2×1; [2,2] → 2×2.
   * @param {number[]} blocks
   * @returns {{duration:number, count:number}[]} largest first
   */
  function blockLessons(blocks) {
    const out = [];
    blocks.slice().sort(function (x, y) { return y - x; }).forEach(function (b) {
      const last = out[out.length - 1];
      if (last && last.duration === b) last.count += 1;
      else out.push({ duration: b, count: 1 });
    });
    return out;
  }

  /** Blocks of existing EduPage lessons (each lesson = count × durationperiods), largest first. */
  function lessonsBlocks(lessons) {
    const b = [];
    lessons.forEach(function (l) { for (let i = 0; i < (l.count || 0); i += 1) b.push(l.durationperiods); });
    return b.sort(function (x, y) { return y - x; });
  }

  /** Manual-map key of a discipline's block choice (per subject and number of periods). */
  function blockKey(subjectName, periods) { return matchKey(subjectName) + '|' + periods; }
  /** Lesson room pool: use the subject's rooms (Ótima/Normal set in "Salas × Disc."). */
  const LESSON_ROOMS = [['*subject']];
  /** Fields re-read to verify created lessons. */
  const LESSON_FIELDS = ['id', 'subjectid', 'teacherids', 'classids', 'groupids', 'count', 'durationperiods', 'metaclassroomidss'];

  /**
   * Semester of the open document from its name ("Horarios 2027-1" -> 1), or null.
   * @param {string} name
   * @returns {1|2|null}
   */
  function docSemester(name) {
    const m = String(name || '').match(/\d{4}\s*[-/.]\s*([12])\s*$/);
    return m ? Number(m[1]) : null;
  }

  /**
   * Is a distribution row offered in this semester? Uses the P/U flags ("oferta"); for an
   * older JSON without them, the presence of that semester's teacher.
   */
  function offeredIn(d, sem) {
    if (Array.isArray(d.oferta)) return d.oferta.indexOf('S' + sem) !== -1;
    return !!(sem === 1 ? d.professorS1 : d.professorS2);
  }

  /**
   * Class row of a turma: same short/name ("INF-1AM"); when the sheet omits the shift
   * ("ECA-5"), the only class "ECA-5<letters>". Ambiguous or missing -> {cls:null, why}.
   */
  function findClass(turma, classes) {
    const t = normalizeText(turma).replace(/\s+/g, '');
    if (!t) return { cls: null, why: 'turma vazia' };
    const exact = classes.filter(function (c) { return normalizeText(c.short).replace(/\s+/g, '') === t || normalizeText(c.name).replace(/\s+/g, '') === t; });
    if (exact.length === 1) return { cls: exact[0] };
    if (exact.length > 1) return { cls: null, why: 'mais de uma turma "' + turma + '"' };
    const esc = function (x) { return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
    const short = function (c) { return normalizeText(c.short).replace(/\s+/g, ''); };
    const course = (t.match(/^([a-z]+)-/) || [])[1];
    if (!/\d$/.test(t.replace(/[a-z]+$/, '')) || /^[a-z]+--/.test(t)) {
      // No year ("TSI--AN"): the operator picks one of the course's classes.
      const ofCourse = course ? classes.filter(function (c) { return new RegExp('^' + esc(course) + '-\\d').test(short(c)); }) : [];
      return { cls: null, candidates: ofCourse, why: 'turma "' + turma + '" sem ano' + (ofCourse.length ? '' : ' e sem turmas do curso no EduPage') };
    }
    const re = new RegExp('^' + esc(t) + '[a-z]+$');
    const loose = classes.filter(function (c) { return re.test(short(c)); });
    if (loose.length === 1) return { cls: loose[0], approx: true };
    return { cls: null, candidates: loose, why: loose.length ? 'turma "' + turma + '" ambígua (' + loose.map(function (c) { return c.short; }).join(', ') + ')'
      : 'turma "' + turma + '" não existe no EduPage' };
  }

  /** Group of a class: "G1" -> "Grupo 1"; no grupo -> the entire-class group. */
  function findGroup(cls, grupo, groups) {
    const own = groups.filter(function (g) { return g.classid === cls.id; });
    if (!grupo) {
      const e = own.filter(function (g) { return g.entireclass; });
      return e.length === 1 ? { group: e[0] } : { group: null, why: cls.short + ' sem "Turma completa"' };
    }
    const n = String(grupo).match(/(\d+)/);
    const want = n ? 'grupo ' + n[1] : normalizeText(grupo);
    const hit = own.filter(function (g) { return normalizeText(g.name) === want; });
    return hit.length === 1 ? { group: hit[0] } : { group: null, why: 'grupo "' + grupo + '" não existe em ' + cls.short };
  }

  /** "ECA-1AN" or "ECA-1AN/G1" label of a class group. */
  function groupLabel(cls, group) {
    return cls.short + (group.entireclass ? '' : '/' + String(group.name).replace(/^Grupo\s*/i, 'G'));
  }

  /** The class's "Grupo N" groups, in number order (the division used for G1/G2 splits). */
  function divisionGroups(cls, groups) {
    return groups.filter(function (g) { return g.classid === cls.id && /^grupo\s*\d+$/i.test(String(g.name).trim()); })
      .sort(function (a, b) { return Number(a.name.replace(/\D/g, '')) - Number(b.name.replace(/\D/g, '')); });
  }

  /** Manual turma choice: one lesson in every candidate class. */
  const ALL_CLASSES = '__all';

  /** Labels of the decisions for repeated rows. */
  const LESSON_CHOICES = {
    co: 'Uma aula com todos os professores',
    groups: 'Dividir em grupos (1ª linha = G1, 2ª = G2…)',
    separate: 'Aulas separadas, turma inteira'
  };

  /**
   * Plan the lessons of the loaded distribution for the open document's semester.
   * One lesson per (subject, groups): rows of a joint class merge into one lesson with both
   * classes. Each lesson: count 1 card, duration = total − EAD periods, the semester's teacher,
   * rooms from the subject. Anything that cannot be resolved exactly is an issue and is not
   * created (fail closed); an empty teacher cell creates the lesson without a teacher (warned).
   */
  async function planLessons() {
    if (!S.csv || !S.csv.disciplinas.length) return;
    S.busy = true;
    S.message = { kind: 'info', text: 'Lendo disciplinas, turmas, grupos, professores e aulas do EduPage…' };
    render();
    try {
      const t = await fetchTables({
        globals: ['tt_name'],
        subjects: ['id', 'name', 'short', 'metaclassroomids'],
        classes: ['id', 'name', 'short'],
        groups: ['id', 'name', 'classid', 'entireclass'],
        teachers: ['id', 'short', 'name', 'firstname', 'lastname'],
        classrooms: ['id', 'name', 'short'],
        lessons: PREV_LESSON_FIELDS,
        cards: ['id', 'lessonid', 'period']
      });
      S.docName = (t.globals && t.globals[0] && t.globals[0].tt_name) || S.docName;
      ensurePrevBackups(); // "Ajustar" writes to the same undo stack as the previous-timetable switch
      const placedLesson = {};
      (t.cards || []).forEach(function (c) { if (c.period !== '' && c.period != null) placedLesson[c.lessonid] = true; });
      const sem = docSemester(S.docName);
      if (!sem) throw new Error('não sei o semestre do horário "' + S.docName + '" (esperado "… 2027-1" ou "… 2027-2")');
      const subjects = t.subjects || [], classes = t.classes || [], groups = t.groups || [], teachers = t.teachers || [];
      const subjectByKey = keyIndex(subjects, function (s) { return s.name; });
      const subjectById = {};
      subjects.forEach(function (s) { subjectById[s.id] = s; });
      const teacherCache = {};
      const issues = [], info = [], noTeacher = [];
      const recsByKey = {}, keyOrder = [], order = [], turmaCases = [], eadOnly = [], seenTurmaCase = {};
      let offered = 0, otherSem = 0;
      ensureManualMap();

      S.csv.disciplinas.forEach(function (d) {
        if (!offeredIn(d, sem)) { otherSem += 1; return; }
        offered += 1;
        const where = d.disciplina + ' (' + (d.turma || '?') + (d.grupo ? '/' + d.grupo : '') + ')';
        const tc = d.turmaConjunta;
        const prefix = tc && tc.prefixo ? tc.prefixo : turmaPrefix(d.turma);
        if (!prefix) { issues.push(where + ': turma sem curso.'); return; }
        const subjectName = prefix + ' - ' + d.disciplina;
        const subject = subjectByKey.get(subjectName);
        if (!subject) {
          issues.push(where + ': disciplina "' + subjectName + '" ' + (subjectByKey.count(subjectName) ? 'aparece mais de uma vez' : 'não existe') + ' no EduPage (Cadastros → Disciplinas).');
          return;
        }
        // Only presential periods enter the timetable: a 100% EAD row has no lesson. Column D
        // "A pres./B semi-pres." gives them directly (A); otherwise total − EAD.
        const total = d.totalPeriodosSemanais;
        const semi = Number.isInteger(d.periodosPresenciais);
        const duration = semi ? d.periodosPresenciais
          : total === null || total === undefined ? null : total - (d.duracaoEad || 0);
        if (semi) info.push(where + ': ' + d.periodosPresenciais + ' pres./' + d.periodosSemiPresenciais + ' semi-pres. → aula com ' + d.periodosPresenciais + ' período(s).');
        if (duration === 0) { eadOnly.push(where + ' — ' + total + ' período(s), ' + (semi ? 'nenhum presencial' : 'todos EAD')); return; }
        if (duration === null || !Number.isInteger(duration) || duration < 1) {
          issues.push(where + ': duração inválida (total ' + total + ', EAD ' + d.duracaoEad + ').');
          return;
        }
        // Teacher of this semester.
        const tName = sem === 1 ? d.professorS1 : d.professorS2;
        let teacher = null;
        if (tName) {
          if (!teacherCache[tName]) teacherCache[tName] = matchTeacher(tName, null, teachers);
          const m = teacherCache[tName];
          if (!m.teacher) { issues.push(where + ': professor "' + tName + '" ' + m.how + ' no EduPage.'); return; }
          teacher = m.teacher;
        }
        // Class: exact, the only one without the shift, or the operator's choice (Decidir…).
        const fc = findClass(d.turma, classes);
        let targets = [];
        if (fc.cls) {
          targets = [fc.cls];
          if (fc.approx) info.push(where + ': turma "' + d.turma + '" → ' + fc.cls.short + '.');
        } else if (fc.candidates && fc.candidates.length) {
          const base = 'turma|' + matchKey(d.disciplina) + '|' + normalizeText(d.turma) + '|' + normalizeText(d.grupo || '');
          seenTurmaCase[base] = (seenTurmaCase[base] || 0) + 1;
          const caseKey = base + '|' + seenTurmaCase[base];
          const saved = S.manualMap.lessons[caseKey];
          const pick = fc.candidates.filter(function (c) { return normalizeText(c.short) === normalizeText(saved); });
          const valid = saved === SKIP || saved === ALL_CLASSES || pick.length === 1;
          turmaCases.push({ caseKey: caseKey, where: where, why: fc.why, teacher: teacher ? teacher.short : 'sem professor',
            candidates: fc.candidates.map(function (c) { return c.short; }), choice: valid ? saved : '', decided: valid });
          if (!valid) return;   // fail closed until the operator picks a class
          if (saved === SKIP) { info.push(where + ': ignorada por decisão manual.'); return; }
          targets = saved === ALL_CLASSES ? fc.candidates : pick;
        } else {
          issues.push(where + ': ' + fc.why + '.');
          return;
        }
        const joint = !!(tc && tc.prefixo);
        targets.forEach(function (cls) {
          const fg = findGroup(cls, d.grupo, groups);
          if (!fg.group) { issues.push(where + ': ' + fg.why + '.'); return; }
          // Resolved row; rows are grouped per lesson key below.
          const lessonKey = subject.id + '|' + (joint ? 'joint' : fg.group.id);
          if (!recsByKey[lessonKey]) { recsByKey[lessonKey] = []; keyOrder.push(lessonKey); }
          recsByKey[lessonKey].push({ where: where, subject: subject, cls: cls, group: fg.group,
            groupLabel: groupLabel(cls, fg.group), duration: duration, teacher: teacher, joint: joint });
        });
      });

      /** One lesson item from rows that share it (joint parts, or a co-teaching decision). */
      const merge = function (recs, extra) {
        const r0 = recs[0];
        const it = Object.assign({ key: r0.subject.id + '|' + recs.map(function (r) { return r.group.id; }).join(','),
          subjectId: r0.subject.id, subjectName: r0.subject.name, subjectShort: r0.subject.short,
          classIds: [], classShorts: [], groupIds: [], groupLabels: [], teacherIds: [], teacherNames: [],
          duration: r0.duration, joint: r0.joint, sources: [] }, extra || {});
        recs.forEach(function (r) {
          if (r.duration !== it.duration) issues.push(it.subjectName + ': duração diferente entre as linhas (' + it.duration + ' × ' + r.duration + '); usada ' + it.duration + '.');
          if (it.classIds.indexOf(r.cls.id) === -1) { it.classIds.push(r.cls.id); it.classShorts.push(r.cls.short); }
          if (it.groupIds.indexOf(r.group.id) === -1) { it.groupIds.push(r.group.id); it.groupLabels.push(r.groupLabel); }
          if (r.teacher && it.teacherIds.indexOf(r.teacher.id) === -1) { it.teacherIds.push(r.teacher.id); it.teacherNames.push(r.teacher.short); }
          it.sources.push(r.where);
        });
        return it;
      };

      // Several rows for the same subject + turma/grupo: the operator decides (Resolver…) between
      // one lesson with every teacher, a split into Grupo 1/2/…, or separate lessons.
      const cases = [];
      keyOrder.forEach(function (key) {
        const recs = recsByKey[key];
        if (recs[0].joint || recs.length === 1) { order.push(merge(recs)); return; }
        const r0 = recs[0];
        const caseKey = matchKey(r0.subject.name) + '|' + normalizeText(r0.groupLabel);
        const division = r0.group.entireclass ? divisionGroups(r0.cls, groups) : [];
        const options = ['co'];
        if (division.length === recs.length) options.push('groups');
        options.push('separate');
        const saved = S.manualMap.lessons[caseKey];
        const choice = options.indexOf(saved) !== -1 ? saved : 'co';
        const names = recs.map(function (r) { return r.teacher ? r.teacher.short : 'sem professor'; });
        cases.push({ caseKey: caseKey, subjectName: r0.subject.name, groupLabel: r0.groupLabel, rows: names,
          options: options, choice: choice, decided: options.indexOf(saved) !== -1,
          division: division.map(function (g) { return groupLabel(r0.cls, g); }),
          sameTeacher: names.every(function (n) { return n === names[0]; }) });
        if (choice === 'co') {
          order.push(merge(recs, { coTeaching: true }));
        } else if (choice === 'groups') {
          recs.forEach(function (r, i) {
            order.push(merge([Object.assign({}, r, { group: division[i], groupLabel: groupLabel(r.cls, division[i]) })], { split: true }));
          });
        } else {
          recs.forEach(function (r, i) { order.push(merge([r], { part: (i + 1) + '/' + recs.length })); });
        }
      });

      // Blocks (cards): the operator's choice for the discipline ("Blocos…"), else the default.
      const blockRows = {}, blockOrder = [];
      const planned = order.filter(function (it) {
        const key = blockKey(it.subjectName, it.duration);
        const saved = S.manualMap.blocks[key];
        const manual = saved ? parseBlocks(saved, it.duration) : null;
        if (saved && !manual) info.push(it.subjectName + ': blocos salvos "' + saved + '" não valem para ' + it.duration + ' períodos — usado o padrão.');
        const blocks = manual || defaultBlocks(it.duration);
        if (it.duration >= 2) {
          if (!blockRows[key]) {
            blockRows[key] = { key: key, subjectName: it.subjectName, subjectShort: it.subjectShort, periods: it.duration,
              choice: blocksLabel(blocks), defaultLabel: blocksLabel(defaultBlocks(it.duration)), manual: !!manual, groups: [],
              options: blockPartitions(it.duration, MAX_DURATION).map(blocksLabel) };
            blockOrder.push(key);
          }
          blockRows[key].groups.push(it.groupLabels.join(' + '));
        }
        if (blocks.some(function (b) { return b > MAX_DURATION; })) {
          issues.push(it.subjectName + ' (' + it.groupLabels.join(', ') + '): bloco de ' + blocksLabel(blocks) +
            ' períodos não cabe em um turno (máx. ' + MAX_DURATION + ') — escolha os blocos em "Blocos…".');
          return false;
        }
        it.blocks = blocks;
        it.blocksManual = !!manual;
        it.lessons = blockLessons(blocks);
        return true;
      });
      order.splice(0, order.length);
      planned.forEach(function (it) { order.push(it); });

      // Joint lessons must have both courses; different teachers on the two rows are kept, but flagged.
      order.forEach(function (it) {
        if (it.joint && it.classIds.length < 2) info.push(it.subjectName + ': conjunta com só uma turma ofertada neste semestre (' + it.classShorts.join(', ') + ').');
        if (it.joint && it.teacherIds.length > 1) info.push(it.subjectName + ': professores diferentes nas duas turmas — a aula fica com ' + it.teacherNames.join(' + ') + '.');
        if (!it.teacherIds.length) noTeacher.push(it.subjectName + ' (' + it.groupLabels.join(', ') + ')');
        const s = subjectById[it.subjectId];
        if (!(s.metaclassroomids || []).some(function (x) { return /^\*\d+$/.test(String(x)); })) {
          info.push(it.subjectName + ': disciplina sem salas — a aula fica sem sala (Cadastros → Salas × Disciplinas).');
        }
      });

      // Simultaneous (second) room from "Alocação Salas de Aula - Disciplinas": a lesson pool
      // [["*subject"], [optimal…, "*normal", normal…]] — it cannot live on the subject.
      const roomsLoaded = !!(S.roomsCsv && S.subjectRoomsCsv);
      let roomIssues = [];
      let sim = { bySubject: {} };
      if (roomsLoaded) { ensureManualMap(); sim = simultaneousSlots(subjects, t.classrooms || []); roomIssues = sim.issues; }
      const roomShort = {};
      (t.classrooms || []).forEach(function (c) { roomShort[c.id] = c.short; });
      order.forEach(function (it) {
        const slot = sim.bySubject[it.subjectId];
        it.rooms = slot ? [LESSON_ROOMS[0], slot] : LESSON_ROOMS;
        it.simLabel = slot ? slot.map(function (x) { return x === NORMAL_MARKER ? '· Normal:' : (roomShort[x] || x); }).join(' ') : '';
      });

      // Already in the document: same subject and same groups (each existing lesson used once).
      const existing = {}, pairSize = {};
      (t.lessons || []).forEach(function (l) {
        const k = l.subjectid + '|' + (l.groupids || []).slice().sort().join(',');
        (existing[k] = existing[k] || []).push(l);
        pairSize[k] = (pairSize[k] || 0) + 1;
      });
      const toReblock = [];
      // An item may be several lessons (3+2). Two passes, so the order of the items does not matter:
      // first every item takes lessons of its own teachers (separate lessons of one subject × group
      // differ only in teacher), then items still without a lesson take one other lesson of the pair
      // (the difference is reported).
      const poolOf = function (it) { return existing[it.subjectId + '|' + it.groupIds.slice().sort().join(',')] || []; };
      const take = function (pool, list) { list.forEach(function (l) { pool.splice(pool.indexOf(l), 1); }); return list; };
      const mineOf = {};
      order.forEach(function (it, i) {
        const pool = poolOf(it);
        const tk = it.teacherIds.slice().sort().join(',');
        mineOf[i] = take(pool, pool.filter(function (l) { return (l.teacherids || []).slice().sort().join(',') === tk; }).slice(0, it.lessons.length));
      });
      order.forEach(function (it, i) { if (!mineOf[i].length) mineOf[i] = take(poolOf(it), poolOf(it).slice(0, 1)); });
      order.forEach(function (it, i) {
        const mine = mineOf[i];
        if (!mine.length) return;
        it.existingId = mine[0].id;
        it.existingIds = mine.map(function (l) { return l.id; });
        // Existing lessons: only the simultaneous slot is added/updated (never removed).
        const roomLessons = it.rooms.length > 1 ? mine.filter(function (l) { return JSON.stringify(l.metaclassroomidss || []) !== JSON.stringify(it.rooms); }) : [];
        if (roomLessons.length) {
          it.roomUpdate = { after: it.rooms, lessons: roomLessons.map(function (l) { return { id: l.id, before: l.metaclassroomidss || [] }; }) };
        }
        const diff = [];
        const have = blocksLabel(lessonsBlocks(mine));
        let fix = '';
        if (have !== blocksLabel(it.blocks)) {
          diff.push('blocos ' + have + ' → planejado ' + blocksLabel(it.blocks));
          // Re-blockable only when every lesson of the subject × groups is this item's, none is
          // placed and they agree in teachers, rooms and terms (same rule as the switch).
          const why = pairSize[it.subjectId + '|' + it.groupIds.slice().sort().join(',')] !== mine.length ? 'há aulas de outra linha na mesma turma'
            : mine.some(function (l) { return placedLesson[l.id]; }) ? 'cartão já alocado'
              : isMixed(mine) ? 'aulas com professor/sala/termo diferentes' : '';
          const sum = function (b) { return b.reduce(function (n, x) { return n + x; }, 0); };
          if (!why) {
            toReblock.push({ key: it.subjectId + '|' + it.groupIds.slice().sort().join(','), cur: it.subjectName, subjectId: it.subjectId,
              lessons: mine, labels: it.groupLabels, target: it.blocks, have: have, manual: !!it.blocksManual, blockKey: blockKey(it.subjectName, it.duration),
              loadChange: sum(lessonsBlocks(mine)) !== sum(it.blocks) });
          }
          fix = why ? ' — não ajustável: ' + why + '.' : ' — use "Ajustar".';
        }
        mine.forEach(function (l) {
          if ((l.teacherids || []).slice().sort().join(',') !== it.teacherIds.slice().sort().join(',') && diff.indexOf('professores diferentes') === -1) diff.push('professores diferentes');
        });
        if (diff.length) info.push(it.subjectName + ' (' + it.groupLabels.join(', ') + '): já existe (' + it.existingIds.join(', ') + ') com ' + diff.join(', ') + (fix || ' — não alterada.'));
      });

      const toCreate = order.filter(function (it) { return !it.existingId; });
      // "Ajustar" selection: kept across re-plans; new rows start ticked only when the operator
      // chose the blocks ("Blocos…") or the load changed (column D), not for the default cut.
      // Nor when the operator switched the pair to the previous timetable (Horário anterior), so
      // "Ajustar" does not silently revert that choice.
      const pick = {};
      toReblock.forEach(function (r) {
        r.fromPrev = S.prevBackups.some(function (b) {
          return b.kind !== 'add' && b.items.some(function (i) { return i.subjectid + '|' + (i.groupids || []).slice().sort().join(',') === r.key; });
        });
        pick[r.key] = r.key in S.reblockPick ? S.reblockPick[r.key] : (r.manual || r.loadChange) && !r.fromPrev;
      });
      S.reblockPick = pick;
      S.lessonPlan = {
        semester: sem, offered: offered, otherSemester: otherSem, items: order,
        toCreate: toCreate,
        toReblock: toReblock,
        toCreateLessons: toCreate.reduce(function (n, it) { return n + it.lessons.length; }, 0),
        blockRows: blockOrder.map(function (k) { return blockRows[k]; }),
        manualBlocks: blockOrder.filter(function (k) { return blockRows[k].manual; }).length,
        issues: issues, info: info, noTeacher: noTeacher, cases: cases, turmaCases: turmaCases, eadOnly: eadOnly,
        roomsLoaded: roomsLoaded, roomIssues: roomIssues,
        withSim: order.filter(function (it) { return it.rooms.length > 1; }),
        toUpdateRooms: order.filter(function (it) { return it.roomUpdate; }),
        toUpdateRoomLessons: order.reduce(function (n, it) { return n + (it.roomUpdate ? it.roomUpdate.lessons.length : 0); }, 0),
        turmaPending: turmaCases.filter(function (c) { return !c.decided; }).length,
        undecided: cases.filter(function (c) { return !c.decided; }).length, existingLessons: (t.lessons || []).length
      };
      S.message = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Erro ao planejar as aulas: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /**
   * Confirmed: add the planned lessons in chunks (the server creates their unplaced cards),
   * then re-read every new lesson and its cards and verify each field.
   */
  async function applyCreateLessons() {
    // One EduPage lesson per block size of each planned item (3+2 → two lessons).
    const rows = [];
    S.lessonPlan.toCreate.forEach(function (it) { it.lessons.forEach(function (part) { rows.push({ item: it, part: part }); }); });
    S.busy = true;
    S.message = { kind: 'info', text: 'Criando ' + rows.length + ' aula(s)…' };
    render();
    const created = [];
    try {
      for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK);
        const json = await send({ op: 'add', data: { table: 'lessons', rows: chunk.map(function (r) {
          const it = r.item;
          return { subjectid: it.subjectId, teacherids: it.teacherIds, classids: it.classIds, groupids: it.groupIds,
            count: r.part.count, durationperiods: r.part.duration, metaclassroomidss: it.rooms };
        }) } });
        const ids = (json.r && json.r.data) || [];
        if (ids.length !== chunk.length) throw new Error('o EduPage devolveu ' + ids.length + ' id(s) para ' + chunk.length + ' aula(s)');
        chunk.forEach(function (r, k) { created.push({ id: ids[k], item: r.item, part: r.part }); });
      }
    } catch (e) {
      S.message = { kind: 'error', text: 'Parou com erro: ' + e.message + '. ' + created.length + ' aula(s) foram criadas antes do erro (veja "Desfazer criação").' };
    }
    try {
      const now = await fetchTables({ lessons: LESSON_FIELDS, cards: ['id', 'lessonid'] });
      const byId = {}, cardsOf = {};
      (now.lessons || []).forEach(function (l) { byId[l.id] = l; });
      (now.cards || []).forEach(function (c) { cardsOf[c.lessonid] = (cardsOf[c.lessonid] || 0) + 1; });
      const same = function (a, b) { return (a || []).slice().sort().join(',') === (b || []).slice().sort().join(','); };
      const failed = [];
      created.forEach(function (c) {
        const l = byId[c.id], it = c.item;
        const ok = !!l && l.subjectid === it.subjectId && same(l.teacherids, it.teacherIds) && same(l.classids, it.classIds) &&
          same(l.groupids, it.groupIds) && l.count === c.part.count && l.durationperiods === c.part.duration &&
          JSON.stringify(l.metaclassroomidss) === JSON.stringify(it.rooms) && cardsOf[c.id] === c.part.count;
        if (!ok) failed.push(it.subjectName + ' (' + it.groupLabels.join(', ') + ')');
        S.audit.push({ at: new Date().toISOString(), action: 'create-lesson', ttgpid: S.ttgpid, doc: S.docName, lessonId: c.id,
          subject: it.subjectName, groups: it.groupLabels, teachers: it.teacherNames, sources: it.sources,
          blocks: blocksLabel(it.blocks), planned: c.part, after: l || null, cards: cardsOf[c.id] || 0, verifyOk: ok });
      });
      S.createdLessons = { at: new Date().toISOString(), ttgpid: S.ttgpid, doc: S.docName,
        lessons: created.map(function (c) { return { id: c.id, subject: c.item.subjectName, groups: c.item.groupLabels }; }) };
      if (created.length) downloadJson('audit-lessons-created-' + fileStamp() + '.json', S.createdLessons);
      if (!S.message || S.message.kind !== 'error') {
        S.message = failed.length
          ? { kind: 'error', text: 'Criadas, mas a conferência falhou para: ' + failed.join(', ') }
          : { kind: 'ok', text: 'Pronto: ' + created.length + ' aula(s) criada(s) com seus cartões (não alocados), conferidas relendo do EduPage.' };
      }
      S.lessonPlan = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Criadas, mas não consegui conferir: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /**
   * Confirmed: add/update the simultaneous room slot of existing lessons. Backs up each lesson's
   * pool and its cards' rooms, writes `lessons.metaclassroomidss` (field merge), verifies by re-read.
   */
  async function applyLessonRooms() {
    const items = S.lessonPlan.toUpdateRooms.slice();
    S.busy = true;
    S.message = { kind: 'info', text: 'Gravando a sala simultânea de ' + S.lessonPlan.toUpdateRoomLessons + ' aula(s)…' };
    render();
    try {
      const targets = [];
      items.forEach(function (it) {
        it.roomUpdate.lessons.forEach(function (l) { targets.push({ it: it, id: l.id, before: l.before }); });
      });
      const ids = targets.map(function (x) { return x.id; });
      const cards = ((await fetchTables({ cards: ['id', 'lessonid', 'classroomids'] })).cards || [])
        .filter(function (c) { return ids.indexOf(c.lessonid) !== -1; });
      S.lessonRoomsBackup = { at: new Date().toISOString(), ttgpid: S.ttgpid, doc: S.docName,
        lessons: targets.map(function (x) { return { id: x.id, subject: x.it.subjectName, groups: x.it.groupLabels, metaclassroomidss: x.before }; }),
        cards: cards };
      downloadJson('audit-lesson-rooms-before-' + fileStamp() + '.json', S.lessonRoomsBackup);
      const failed = await writeLessonRooms(targets.map(function (x) {
        return { id: x.id, label: x.it.subjectName + ' (' + x.it.groupLabels.join(', ') + ')', value: x.it.roomUpdate.after, before: x.before };
      }), 'lesson-simultaneous-room');
      S.message = failed.length
        ? { kind: 'error', text: 'Gravado, mas a conferência falhou para: ' + failed.join(', ') + '. Use "Desfazer salas simultâneas".' }
        : { kind: 'ok', text: 'Pronto: sala simultânea de ' + targets.length + ' aula(s) gravada e conferida relendo do EduPage.' };
      if (!failed.length) { const msg = S.message; await planLessons(); S.message = msg; }
    } catch (e) {
      S.message = { kind: 'error', text: 'Parou com erro: ' + e.message + '. Use "Desfazer salas simultâneas".' };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Confirmed: restore the backed-up lesson pools. */
  async function undoLessonRooms() {
    S.busy = true;
    render();
    try {
      const failed = await writeLessonRooms(S.lessonRoomsBackup.lessons.map(function (l) {
        return { id: l.id, label: l.subject + ' (' + l.groups.join(', ') + ')', value: l.metaclassroomidss, before: null };
      }), 'undo-lesson-simultaneous-room');
      S.message = failed.length
        ? { kind: 'error', text: 'Desfazer não conferiu para: ' + failed.join(', ') }
        : { kind: 'ok', text: 'Desfeito: salas de ' + S.lessonRoomsBackup.lessons.length + ' aula(s) restauradas.' };
      if (!failed.length) { S.lessonRoomsBackup = null; const msg = S.message; await planLessons(); S.message = msg; }
    } catch (e) {
      S.message = { kind: 'error', text: 'Desfazer parou com erro: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** update lessons {id, metaclassroomidss} in chunks and verify each by re-read. Returns failed labels. */
  async function writeLessonRooms(items, action) {
    for (let i = 0; i < items.length; i += CHUNK) {
      await send({ op: 'update', data: { table: 'lessons', rows: items.slice(i, i + CHUNK).map(function (it) {
        return { id: it.id, metaclassroomidss: it.value };
      }) } });
    }
    const now = (await fetchTables({ lessons: LESSON_FIELDS })).lessons || [];
    const failed = [];
    items.forEach(function (it) {
      const row = now.find(function (l) { return l.id === it.id; });
      const ok = !!row && JSON.stringify(row.metaclassroomidss || []) === JSON.stringify(it.value);
      if (!ok) failed.push(it.label);
      S.audit.push({ at: new Date().toISOString(), action: action, ttgpid: S.ttgpid, doc: S.docName, lessonId: it.id,
        label: it.label, before: it.before, after: row ? row.metaclassroomidss : null, verifyOk: ok });
    });
    return failed;
  }

  /** Confirmed: remove the lessons created in this session (their cards go with them). */
  async function undoCreateLessons() {
    const ids = S.createdLessons.lessons.map(function (l) { return l.id; });
    S.busy = true;
    S.message = { kind: 'info', text: 'Desfazendo…' };
    render();
    try {
      for (let i = 0; i < ids.length; i += CHUNK) {
        await send({ op: 'remove', data: { table: 'lessons', ids: ids.slice(i, i + CHUNK) } });
      }
      const now = await fetchTables({ lessons: ['id'], cards: ['id', 'lessonid'] });
      const left = (now.lessons || []).filter(function (l) { return ids.indexOf(l.id) !== -1; });
      const orphan = (now.cards || []).filter(function (c) { return ids.indexOf(c.lessonid) !== -1; });
      ids.forEach(function (id) {
        S.audit.push({ at: new Date().toISOString(), action: 'undo-create-lesson', ttgpid: S.ttgpid, lessonId: id,
          verifyOk: !left.some(function (l) { return l.id === id; }) });
      });
      S.message = left.length || orphan.length
        ? { kind: 'error', text: left.length + ' aula(s) e ' + orphan.length + ' cartão(ões) continuam lá depois de desfazer.' }
        : { kind: 'ok', text: 'Desfeito: ' + ids.length + ' aula(s) removida(s), com seus cartões.' };
      if (!left.length) S.createdLessons = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Desfazer parou com erro: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  // ---------------------------------------------------------------- previous timetable (aSc XML) × current lessons

  /** Lesson fields read for the comparison, kept in the backup and restored by undo. */
  const PREV_LESSON_FIELDS = ['id', 'subjectid', 'teacherids', 'classids', 'groupids', 'count', 'durationperiods', 'metaclassroomidss',
    'termsdefid', 'weeksdefid', 'daysdefid', 'seminargroup'];
  /** "… EAD" / "… Assíncrono": the EAD part of a discipline, kept as its own subject in older timetables. */
  const EAD_SUFFIX = /\s+(EAD|Ass[ií]ncrono)\.?\s*$/i;

  /** Decode the XML entities used in attribute values. */
  function xmlDecode(value) {
    return String(value).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, function (m, e) {
      const k = e.toLowerCase();
      if (k === 'amp') return '&';
      if (k === 'lt') return '<';
      if (k === 'gt') return '>';
      if (k === 'quot') return '"';
      if (k === 'apos') return "'";
      return String.fromCodePoint(k.charAt(1) === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
    });
  }

  /**
   * Parse an "aSc Timetables 2012 XML" export (one `<tag a="…"/>` element per row).
   * Only the tables the comparison needs are read.
   * @param {string} text
   * @returns {{subjects:object[], classes:object[], groups:object[], teachers:object[], lessons:object[]}}
   */
  function parseAscXml(text) {
    if (!/<timetable[\s>]/.test(text)) throw new Error('não parece um XML do aSc Timetables (sem <timetable>)');
    const out = { subject: [], class: [], group: [], teacher: [], lesson: [] };
    const re = /<(subject|class|group|teacher|lesson)\s([^>]*?)\/?>/g;
    let m;
    while ((m = re.exec(text))) {
      const row = {};
      const attr = /(?:^|\s)([A-Za-z_]+)="([^"]*)"/g;
      let a;
      while ((a = attr.exec(m[2]))) row[a[1]] = xmlDecode(a[2]);
      out[m[1]].push(row);
    }
    if (!out.lesson.length) throw new Error('nenhuma aula (<lesson>) no XML');
    return { subjects: out.subject, classes: out.class, groups: out.group, teachers: out.teacher, lessons: out.lesson };
  }

  /**
   * "INF4/MCT4 - Geografia II" → {prefixes:["INF4","MCT4"], discipline:"Geografia II"};
   * a name without a course prefix ("Reunião Docente") → prefixes [].
   */
  function splitSubjectName(name) {
    const m = String(name).trim().match(/^([A-Za-z]+\d*(?:\/[A-Za-z]+\d*)*)\s*-\s*(.+)$/);
    return m ? { prefixes: m[1].toUpperCase().split('/'), discipline: m[2].trim() } : { prefixes: [], discipline: String(name).trim() };
  }

  /** Subject key that ignores the order of joint prefixes, case, accents, punctuation and connectors. */
  function subjectPairKey(name) {
    const s = splitSubjectName(name);
    return s.prefixes.slice().sort().join('/') + '|' + matchKey(s.discipline);
  }

  /** Cards of one aSc lesson: periodsperweek ÷ periodspercard, a remainder is one shorter card (5 ÷ 2 → 2+2+1). */
  function ascLessonBlocks(lesson) {
    const per = Number(lesson.periodspercard) || 1;
    const week = Number(lesson.periodsperweek) || 0;
    const n = Math.floor(week / per + 1e-9);
    const rem = Math.round(week - n * per);
    const blocks = [];
    for (let i = 0; i < n; i += 1) blocks.push(per);
    if (rem > 0) blocks.push(rem);
    return blocks;
  }

  /** "ECA-1AN" (entire class) or "ECA-1AN/G1" of a group row, from class shorts by id. */
  function labelOfGroup(group, classShortById) {
    const cls = classShortById[group.classid] || '?';
    return String(group.entireclass) === '1' || group.entireclass === true ? cls : cls + '/' + String(group.name).replace(/^Grupo\s*/i, 'G');
  }

  /**
   * Lessons of the previous timetable as one entry per subject × groups (several lessons of the
   * same pair are merged): {name, labels, labelKey, blocks (largest first), periods, teachers}.
   * @param {object} x output of parseAscXml
   */
  function ascPairs(x) {
    const subj = {}, subjShort = {}, cls = {}, grp = {}, tch = {};
    x.subjects.forEach(function (s) { subj[s.id] = s.name; subjShort[s.id] = s.short || ''; });
    x.classes.forEach(function (c) { cls[c.id] = c.short || c.name; });
    x.groups.forEach(function (g) { grp[g.id] = g; });
    x.teachers.forEach(function (t) { tch[t.id] = t; });
    const byKey = {}, order = [];
    x.lessons.forEach(function (l) {
      const name = subj[l.subjectid];
      if (!name) return;
      const labels = String(l.groupids || '').split(',').filter(Boolean)
        .map(function (id) { return grp[id] ? labelOfGroup(grp[id], cls) : '?'; }).sort();
      const key = name + '|' + labels.join(',');
      if (!byKey[key]) {
        byKey[key] = { name: name, short: subjShort[l.subjectid], labels: labels, labelKey: labels.join(','), blocks: [], teachers: [], teacherRefs: [] };
        order.push(key);
      }
      const p = byKey[key];
      p.blocks = p.blocks.concat(ascLessonBlocks(l));
      String(l.teacherids || '').split(',').filter(Boolean).forEach(function (id) {
        const t = tch[id];
        const n = t ? t.short || t.name : id;
        if (p.teachers.indexOf(n) === -1) {
          p.teachers.push(n);
          p.teacherRefs.push({ name: t ? t.name || ((t.firstname || '') + ' ' + (t.lastname || '')).trim() : '', short: n });
        }
      });
    });
    return order.map(function (k) {
      const p = byKey[k];
      p.blocks.sort(function (a, b) { return b - a; });
      p.periods = p.blocks.reduce(function (n, b) { return n + b; }, 0);
      return p;
    });
  }

  /** Load the previous timetable's XML and compare it right away. */
  async function onAscFile(files) {
    const file = files && files[0];
    if (!file) return;
    try {
      const parsed = parseAscXml(await readText(file));
      S.prevXml = { source: file.name, pairs: ascPairs(parsed), lessons: parsed.lessons.length };
      S.prevPlan = null;
      S.prevChoices = {};
      S.prevAdds = {};
      S.message = null;
    } catch (e) {
      S.prevXml = null;
      S.message = { kind: 'error', text: file.name + ': ' + e.message };
    }
    render();
    if (S.prevXml && S.gsh) await planPrevious();
  }

  /**
   * What "Adicionar" would write for a previous-timetable pair that has no lesson here: the subject
   * (an existing one, or a new one with the XML's name and short), the groups of its labels and the
   * teachers of the XML lesson (full name, then short). Anything not exact makes the row not
   * addable (fail closed). `ctx.shorts` (normalized short → subject key) also reserves the shorts
   * of subjects this plan will create.
   * @param {object} p pair from ascPairs
   * @param {{subjectsByKey:object, shorts:object, classes:object[], groups:object[], teachers:object[]}} ctx
   * @returns {{ok:boolean, why:string, subjectId:string|null, create:{name:string, short:string}|null,
   *   groupIds:string[], classIds:string[], teacherIds:string[], teacherNames:string[]}}
   */
  function resolvePrevAdd(p, ctx) {
    const out = { ok: false, why: '', subjectId: null, create: null, groupIds: [], classIds: [], teacherIds: [], teacherNames: [] };
    const problems = [];
    const key = subjectPairKey(p.name);
    const hits = ctx.subjectsByKey[key] || [];
    if (hits.length > 1) problems.push('mais de uma disciplina "' + p.name + '" no EduPage');
    else if (hits.length === 1) out.subjectId = hits[0].id;
    else {
      const sp = splitSubjectName(p.name);
      const short = p.short || (sp.prefixes.join('/') + '-' + subjectShort(sp.discipline));
      const owner = ctx.shorts[normalizeText(short)];
      if (owner && owner !== key) problems.push('a abreviatura "' + short + '" já é de outra disciplina');
      else {
        ctx.shorts[normalizeText(short)] = key;
        out.create = { name: p.name, short: short };
      }
    }
    p.labels.forEach(function (label) {
      const parts = label.split('/');
      const cls = ctx.classes.filter(function (c) { return normalizeText(c.short) === normalizeText(parts[0]); });
      if (cls.length !== 1) { problems.push('turma ' + parts[0] + (cls.length ? ' repetida' : ' não existe')); return; }
      const g = findGroup(cls[0], parts[1] || '', ctx.groups);
      if (!g.group) { problems.push(g.why); return; }
      out.groupIds.push(g.group.id);
      if (out.classIds.indexOf(cls[0].id) === -1) out.classIds.push(cls[0].id);
    });
    (p.teacherRefs || []).forEach(function (ref) {
      let t = ref.name ? matchTeacher(ref.name, '', ctx.teachers).teacher : null;
      if (!t) {
        const byShort = ctx.teachers.filter(function (x) { return normalizeText(x.short) === normalizeText(ref.short); });
        t = byShort.length === 1 ? byShort[0] : null;
      }
      if (!t) problems.push('professor "' + (ref.name || ref.short) + '" não encontrado');
      else if (out.teacherIds.indexOf(t.id) === -1) { out.teacherIds.push(t.id); out.teacherNames.push(t.short || t.name); }
    });
    if (!p.blocks.length || p.blocks.some(function (b) { return b > MAX_DURATION; })) problems.push('blocos ' + blocksLabel(p.blocks) + ' inválidos');
    out.ok = !problems.length;
    out.why = problems.join('; ');
    return out;
  }

  /**
   * Compare the previous timetable with the lessons of the open document (read-only).
   * Subjects match by subjectPairKey (unique hit only); groups by their labels. Only pairs with the
   * same subject, the same groups and the same number of periods can switch to the old blocks.
   */
  async function planPrevious() {
    if (!S.prevXml) return;
    S.busy = true;
    S.message = { kind: 'info', text: 'Lendo as aulas deste horário…' };
    render();
    try {
      const t = await fetchTables({
        globals: ['tt_name'],
        subjects: ['id', 'name', 'short'],
        classes: ['id', 'name', 'short'],
        groups: ['id', 'name', 'classid', 'entireclass'],
        teachers: ['id', 'short', 'name', 'firstname', 'lastname'],
        lessons: PREV_LESSON_FIELDS,
        cards: ['id', 'lessonid', 'period']
      });
      if (t.globals && t.globals[0]) S.docName = t.globals[0].tt_name || S.docName;
      ensurePrevBackups();
      // Every subject (also those without lessons) and its short, for "Adicionar".
      const addCtx = { subjectsByKey: {}, shorts: {}, classes: t.classes || [], groups: t.groups || [], teachers: t.teachers || [] };
      (t.subjects || []).forEach(function (s) {
        const k = subjectPairKey(s.name);
        (addCtx.subjectsByKey[k] = addCtx.subjectsByKey[k] || []).push(s);
        if (s.short) addCtx.shorts[normalizeText(s.short)] = k;
      });
      const subjById = {}, clsShort = {}, grpById = {}, placed = {};
      (t.subjects || []).forEach(function (s) { subjById[s.id] = s; });
      (t.classes || []).forEach(function (c) { clsShort[c.id] = c.short || c.name; });
      (t.groups || []).forEach(function (g) { grpById[g.id] = g; });
      (t.cards || []).forEach(function (c) { if (c.period !== '' && c.period != null) placed[c.lessonid] = true; });

      // Current lessons per subject × groups.
      const cur = {}, curOrder = [], bySubjectKey = {}, pairsOfSubject = {};
      (t.lessons || []).forEach(function (l) {
        const s = subjById[l.subjectid];
        if (!s) return;
        const labels = (l.groupids || []).map(function (id) { return grpById[id] ? labelOfGroup(grpById[id], clsShort) : '?'; }).sort();
        const key = s.id + '|' + labels.join(',');
        if (!cur[key]) {
          cur[key] = { key: key, subject: s, labels: labels, lessons: [] };
          curOrder.push(key);
          (pairsOfSubject[s.id] = pairsOfSubject[s.id] || []).push(cur[key]);
          const sk = subjectPairKey(s.name);
          bySubjectKey[sk] = bySubjectKey[sk] || [];
          if (bySubjectKey[sk].indexOf(s) === -1) bySubjectKey[sk].push(s);
        }
        cur[key].lessons.push(l);
      });
      curOrder.forEach(function (k) { cur[k].blocks = lessonsBlocks(cur[k].lessons); });

      const plan = { total: S.prevXml.pairs.length, same: 0, blocks: [], load: [], names: [], turmas: [], absent: [], ead: [], other: [], fresh: [] };
      S.prevXml.pairs.forEach(function (p) {
        const sp = splitSubjectName(p.name);
        const base = { xml: p.name, labels: p.labels, oldBlocks: p.blocks, periods: p.periods, teachers: p.teachers };
        if (!sp.prefixes.length || !p.labels.length) { plan.other.push(base); return; }
        if (EAD_SUFFIX.test(sp.discipline)) {
          const main = bySubjectKey[subjectPairKey(p.name.replace(EAD_SUFFIX, ''))];
          plan.ead.push(Object.assign(base, { cur: main && main.length === 1 ? main[0].name : '' }));
          return;
        }
        const hits = bySubjectKey[subjectPairKey(p.name)] || [];
        if (hits.length > 1) { plan.absent.push(Object.assign(base, { why: 'mais de uma disciplina com esse nome: ' + hits.map(function (s) { return s.name; }).join(', ') })); return; }
        if (!hits.length) {
          // A joint subject that became one subject per course ("INF4/MCT4 - X" → "INF4 - X" + "MCT4 - X").
          if (sp.prefixes.length > 1) {
            const parts = sp.prefixes.map(function (px) { return bySubjectKey[px + '|' + matchKey(sp.discipline)] || []; });
            if (parts.every(function (h) { return h.length === 1; })) {
              parts.forEach(function (h) {
                (pairsOfSubject[h[0].id] || []).forEach(function (c) {
                  if (c.labels.every(function (x) { return p.labels.indexOf(x) !== -1; })) c.matched = true;
                });
              });
              plan.names.push(Object.assign(base, { kind: 'conjunta separada', cur: parts.map(function (h) { return h[0].name; }).join(' + ') }));
              return;
            }
          }
          // Similar name with the same prefixes: a suggestion only, never switched.
          const want = matchKey(sp.discipline);
          const pre = sp.prefixes.slice().sort().join('/');
          let best = null, score = 0;
          Object.keys(bySubjectKey).forEach(function (k) {
            if (k.split('|')[0] !== pre || bySubjectKey[k].length !== 1) return;
            const sc = similarity(want, k.split('|')[1]);
            if (sc > score) { score = sc; best = bySubjectKey[k][0]; }
          });
          if (best && score >= 0.8) {
            if (cur[best.id + '|' + p.labelKey]) cur[best.id + '|' + p.labelKey].matched = true;
            plan.names.push(Object.assign(base, { kind: 'nome parecido (não casado)', cur: best.name }));
            return;
          }
          const add = resolvePrevAdd(p, addCtx);
          plan.absent.push(Object.assign(base, { addKey: p.name + '|' + p.labelKey, add: add,
            why: add.subjectId ? 'disciplina existe, sem aula' : 'disciplina não existe neste horário' }));
          return;
        }
        const s = hits[0];
        if (s.name !== p.name) {
          const sameOrder = splitSubjectName(s.name).prefixes.join('/') === sp.prefixes.join('/');
          plan.names.push(Object.assign({}, base, { kind: sameOrder ? 'grafia' : 'ordem da conjunta', cur: s.name }));
        }
        const c = cur[s.id + '|' + p.labelKey];
        if (!c) {
          (pairsOfSubject[s.id] || []).forEach(function (x) { x.inTurmas = true; });
          plan.turmas.push(Object.assign(base, { cur: s.name, curLabels: (pairsOfSubject[s.id] || []).map(function (x) { return x.labels.join(' + '); }) }));
          return;
        }
        c.matched = true;
        const curPeriods = c.blocks.reduce(function (n, b) { return n + b; }, 0);
        if (curPeriods !== p.periods) {
          plan.load.push(Object.assign(base, { key: c.key, cur: s.name, subjectId: s.id, curBlocks: c.blocks, curPeriods: curPeriods, lessons: c.lessons,
            placed: c.lessons.some(function (l) { return placed[l.id]; }),
            mixed: isMixed(c.lessons) }));
        } else if (blocksLabel(c.blocks) !== blocksLabel(p.blocks)) {
          plan.blocks.push(Object.assign(base, { key: c.key, cur: s.name, subjectId: s.id, curBlocks: c.blocks, lessons: c.lessons,
            placed: c.lessons.some(function (l) { return placed[l.id]; }),
            mixed: isMixed(c.lessons) }));
        } else {
          plan.same += 1;
        }
      });
      curOrder.forEach(function (k) {
        const c = cur[k];
        if (!c.matched && !c.inTurmas && c.labels.length) plan.fresh.push({ cur: c.subject.name, labels: c.labels, curBlocks: c.blocks });
      });
      // Drop choices of pairs that are no longer different.
      const keys = plan.blocks.concat(plan.load).map(function (r) { return r.key; });
      Object.keys(S.prevChoices).forEach(function (k) { if (keys.indexOf(k) === -1) delete S.prevChoices[k]; });
      const addKeys = plan.absent.filter(function (r) { return r.add && r.add.ok; }).map(function (r) { return r.addKey; });
      Object.keys(S.prevAdds).forEach(function (k) { if (addKeys.indexOf(k) === -1) delete S.prevAdds[k]; });
      S.prevPlan = plan;
      S.message = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Erro ao comparar com o horário anterior: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /**
   * Undo records of the switches made in this document, newest last. Saved in localStorage per
   * timetable name after every chunk, so a page reload (e.g. after "documento fechado") keeps them.
   */
  function prevBackupsKey() { return scopedKey('edu-tools-prev-backups-' + (S.docName || S.ttgpid)); }

  /** Load the undo records once the timetable name is known (never throws). */
  function ensurePrevBackups() {
    const key = prevBackupsKey();
    if (S.prevBackupsKey === key) return;
    S.prevBackupsKey = key;
    S.prevBackups = readStoredBackups(key).records;
  }

  /** Stored undo records `{records, dropped}`. Never throws. */
  function readStoredBackups(key) {
    try {
      const v = JSON.parse(localStorage.getItem(key) || 'null');
      if (v && Array.isArray(v.records)) return { records: v.records, dropped: Array.isArray(v.dropped) ? v.dropped : [] };
    } catch (e) { /* ignore */ }
    return { records: [], dropped: [] };
  }

  /**
   * Persist the undo records, merged with what another tab of the same timetable saved meanwhile:
   * records are identified by `id`, the copy with the higher `rev` wins (`changed` records get
   * `rev + 1` first), dropped ids are stored too so an undone record never comes back. Never throws:
   * sets and returns `S.prevSaveOk`, so messages never promise a saved undo that is not there.
   * @param {...object} changed records modified by the caller
   * @returns {boolean}
   */
  function savePrevBackups() {
    Array.prototype.forEach.call(arguments, function (b) { if (b) b.rev = (b.rev || 0) + 1; });
    try {
      const key = prevBackupsKey();
      const stored = readStoredBackups(key);
      stored.dropped.forEach(function (id) { S.prevBackupsDropped[id] = true; });
      const byId = {};
      stored.records.concat(S.prevBackups).forEach(function (b) {
        if (!b || !b.id || S.prevBackupsDropped[b.id]) return;
        const cur = byId[b.id];
        if (!cur || (b.rev || 0) > (cur.rev || 0) || (cur !== b && S.prevBackups.indexOf(b) !== -1 && (b.rev || 0) === (cur.rev || 0))) byId[b.id] = b;
      });
      S.prevBackups = Object.keys(byId).map(function (id) { return byId[id]; })
        .sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
      const dropped = Object.keys(S.prevBackupsDropped).slice(-200);
      if (S.prevBackups.length || dropped.length) localStorage.setItem(key, JSON.stringify({ records: S.prevBackups, dropped: dropped }));
      else localStorage.removeItem(key);
      S.prevSaveOk = true;
    } catch (e) {
      S.prevSaveOk = false;
    }
    return S.prevSaveOk;
  }

  /** A switch that did not end verified (in any tab) blocks new switches until it is undone or discarded. */
  function prevFailed() { return S.prevBackups.filter(function (b) { return b.failed; })[0] || null; }

  /** Remove an undo record (after a verified undo, or discarded by the operator) and persist. */
  function dropPrevBackup(b) {
    S.prevBackupsDropped[b.id] = true;
    S.prevBackups = S.prevBackups.filter(function (x) { return x !== b; });
    return savePrevBackups();
  }

  /**
   * After undoing a switch, older records of the same pairs must point at the re-added lessons'
   * new ids (undo re-adds a removed lesson with a new id).
   * @param {{from:string, id:string}[]} restored
   */
  function remapOlderBackups(restored) {
    const changed = [];
    restored.forEach(function (m) {
      S.prevBackups.forEach(function (r) {
        const before = JSON.stringify(r.items);
        r.items.forEach(function (it) {
          it.added = it.added.map(function (x) { return x === m.from ? m.id : x; });
          it.restored.forEach(function (x) { if (x.id === m.from) x.id = m.id; });
          const original = it.before.some(function (l) { return l.id === m.from; });
          if (original && it.removed.indexOf(m.from) === -1 && !it.restored.some(function (x) { return x.from === m.from; })) {
            it.restored.push({ from: m.from, id: m.id });
          }
        });
        if (JSON.stringify(r.items) !== before && changed.indexOf(r) === -1) changed.push(r);
      });
    });
    return changed;
  }

  /** Confirmed: forget the newest undo record (lessons stay as they are; the downloaded backup remains). */
  function discardPrevBackup(confirmedId) {
    savePrevBackups(); // act on the newest copy saved by any tab
    if (!confirmedRecordIsNewest(confirmedId)) return null;
    const b = prevLast();
    S.audit.push({ at: new Date().toISOString(), action: 'discard-undo-record', ttgpid: S.ttgpid, doc: S.docName, record: b });
    const saved = dropPrevBackup(b);
    S.message = { kind: saved ? 'ok' : 'error', text: 'Registro de desfazer de ' + b.at + ' descartado; as aulas ficam como estão.' +
      (saved ? '' : ' Atenção: não consegui gravar isso neste navegador.') };
    return render();
  }

  /**
   * After merging other tabs' records: is the newest record still the one the operator confirmed?
   * Sets an explanatory message when not (already undone elsewhere, or a newer switch exists).
   * @param {string} [confirmedId] record id stored with the confirmation
   */
  function confirmedRecordIsNewest(confirmedId) {
    const b = prevLast();
    if (b && (!confirmedId || b.id === confirmedId)) return true;
    S.message = { kind: 'error', text: b ? 'A lista de trocas mudou (outra aba): a mais recente agora é a de ' + b.at + '. Nada foi feito; confirme de novo.'
      : 'Nada a fazer: o registro já foi desfeito ou descartado (em outra aba).' };
    render();
    return false;
  }

  /** Newest undo record, or null. */
  function prevLast() { return S.prevBackups[S.prevBackups.length - 1] || null; }

  /**
   * Pairs the operator chose to switch to the previous timetable — "Blocos diferentes" and "Carga
   * diferente" (old load and blocks) — never pairs with placed cards or mixed lessons.
   */
  function prevToSwitch() {
    if (!S.prevPlan) return [];
    return S.prevPlan.blocks.concat(S.prevPlan.load).filter(function (r) { return S.prevChoices[r.key] === 'old' && !r.placed && !r.mixed; });
  }

  /**
   * Fields that must be equal on every lesson of a pair before it can be re-blocked (a switch
   * reuses and copies lessons, so it must not merge lessons of different teachers, rooms or terms).
   */
  function lessonSignature(l) {
    const ids = function (x) { return (x || []).slice().sort().join(','); };
    return JSON.stringify([ids(l.teacherids), ids(l.classids), ids(l.groupids), l.metaclassroomidss || [],
      l.termsdefid, l.weeksdefid, l.daysdefid, l.seminargroup || null]);
  }

  /**
   * Write steps that turn a pair's current lessons into the old blocks. Lessons are reused largest
   * first (`update` durationperiods/count), missing sizes are added as copies of the first lesson,
   * surplus lessons are removed.
   * @returns {{updates:object[], adds:object[], removes:string[]}}
   */
  function reblockSteps(lessons, blocks) {
    const cur = lessons.slice().sort(function (a, b) { return b.durationperiods - a.durationperiods; });
    const want = blockLessons(blocks);
    const steps = { updates: [], adds: [], removes: [] };
    for (let i = 0; i < Math.max(cur.length, want.length); i += 1) {
      const l = cur[i], w = want[i];
      if (l && w) {
        if (l.durationperiods !== w.duration || l.count !== w.count) steps.updates.push({ id: l.id, durationperiods: w.duration, count: w.count });
      } else if (w) {
        const src = cur[0];
        steps.adds.push({ row: { subjectid: src.subjectid, teacherids: src.teacherids || [], classids: src.classids || [], groupids: src.groupids || [],
          metaclassroomidss: src.metaclassroomidss || [], count: w.count, durationperiods: w.duration } });
      } else {
        steps.removes.push(l.id);
      }
    }
    return steps;
  }

  /**
   * Send the steps of several pairs (updates, then adds, then removes, in chunks). `log.added(i, id,
   * from)` and `log.removed(i, id)` run as soon as each chunk succeeds, so a failure part-way still
   * leaves an exact record of what was created or deleted (undo depends on it).
   */
  async function sendReblock(stepsList, log) {
    const updates = [], adds = [], removes = [];
    stepsList.forEach(function (st, i) {
      st.updates.forEach(function (u) { updates.push(u); });
      st.adds.forEach(function (a) { adds.push({ i: i, row: a.row, from: a.from }); });
      st.removes.forEach(function (id) { removes.push({ i: i, id: id }); });
    });
    for (let i = 0; i < updates.length; i += CHUNK) {
      await send({ op: 'update', data: { table: 'lessons', rows: updates.slice(i, i + CHUNK) } });
    }
    for (let i = 0; i < adds.length; i += CHUNK) {
      const chunk = adds.slice(i, i + CHUNK);
      const json = await send({ op: 'add', data: { table: 'lessons', rows: chunk.map(function (a) { return a.row; }) } });
      const ids = (json.r && json.r.data) || [];
      chunk.forEach(function (a, k) { if (ids[k]) log.added(a.i, ids[k], a.from); });
      // More ids than rows: the server created lessons we cannot attribute to a pair. Record them
      // (undo removes them) and stop (the length check below throws).
      ids.slice(chunk.length).forEach(function (id) { log.extra(id); });
      if (ids.length !== chunk.length) throw new Error('o EduPage devolveu ' + ids.length + ' id(s) para ' + chunk.length + ' aula(s)');
    }
    for (let i = 0; i < removes.length; i += CHUNK) {
      const chunk = removes.slice(i, i + CHUNK);
      await send({ op: 'remove', data: { table: 'lessons', ids: chunk.map(function (r) { return r.id; }) } });
      chunk.forEach(function (r) { log.removed(r.i, r.id); });
    }
  }

  /**
   * Re-read every lesson of each pair (same subject and the same groups — not only the ids we
   * expect, so stray lessons are seen) with its blocks, card counts and placed cards.
   * @param {{subjectid:string, groupids:string[]}[]} pairs
   */
  async function readPairs(pairs) {
    const now = await fetchTables({ lessons: PREV_LESSON_FIELDS, cards: ['id', 'lessonid', 'period'] });
    const cardsOf = {}, placed = {};
    (now.cards || []).forEach(function (c) {
      cardsOf[c.lessonid] = (cardsOf[c.lessonid] || 0) + 1;
      if (c.period !== '' && c.period != null) placed[c.lessonid] = true;
    });
    const gk = function (ids) { return (ids || []).slice().sort().join(','); };
    const out = pairs.map(function (p) {
      const rows = (now.lessons || []).filter(function (l) { return l.subjectid === p.subjectid && gk(l.groupids) === gk(p.groupids); });
      return { rows: rows, blocks: lessonsBlocks(rows), cardsOk: rows.every(function (l) { return cardsOf[l.id] === l.count; }),
        placed: rows.some(function (l) { return placed[l.id]; }) };
    });
    out.allIds = (now.lessons || []).map(function (l) { return l.id; });
    out.placedIds = Object.keys(placed);
    return out;
  }

  /** Do the lessons of a pair differ in teachers, classes, groups, rooms or term/week/day fields? */
  function isMixed(rows) {
    return rows.some(function (l) { return lessonSignature(l) !== lessonSignature(rows[0]); });
  }

  /** Keep the write's message, but never hide a failed re-plan (S.message holds planPrevious's error). */
  function withReplanError(msg) {
    const re = S.message && S.message.kind === 'error' ? S.message.text : null;
    if (!re) return msg;
    return { kind: 'error', text: (msg ? msg.text + ' ' : '') + 'Releitura falhou: ' + re };
  }

  /** Same lessons (ids, sizes and counts) as when the plan was made? */
  function sameLessons(rows, planned) {
    const sig = function (list) { return list.map(function (l) { return l.id + ':' + l.durationperiods + 'x' + l.count; }).sort().join(' '); };
    return sig(rows) === sig(planned);
  }

  /**
   * Confirmed: switch the chosen pairs to the previous timetable's blocks. Re-reads the pairs and
   * stops if anything changed since "Comparar" → backup download → update/add/remove (progress
   * recorded per chunk) → re-read whole pairs and verify blocks, cards and term/week/day fields →
   * audit with before/after rows → re-plan.
   */
  function applyPrevBlocks() {
    return applyReblock(prevToSwitch().map(function (r) {
      return { cur: r.cur, subjectId: r.subjectId, lessons: r.lessons, labels: r.labels, target: r.oldBlocks };
    }), { action: 'lesson-blocks-from-previous', source: S.prevXml.source, done: function () { S.prevChoices = {}; },
      okText: ' aula(s) com os blocos/carga do horário anterior, conferidas relendo do EduPage.' });
  }

  /** Existing lessons ticked for "Ajustar" in Criar aulas. */
  function reblockPicked() {
    return S.lessonPlan ? S.lessonPlan.toReblock.filter(function (r) { return S.reblockPick[r.key]; }) : [];
  }

  /** Confirmed (Criar aulas → "Ajustar"): existing lessons to the planned blocks (manual "Blocos…" or column D). */
  function applyReblockLessons() {
    return applyReblock(reblockPicked(), { action: 'lesson-blocks-from-plan', source: 'Criar aulas (planilha + Blocos…)',
      done: function () {}, okText: ' aula(s) existente(s) com os blocos planejados, conferidas relendo do EduPage.' });
  }

  /**
   * Confirmed: re-block existing lessons (one entry per subject × groups) to `target` blocks.
   * Re-reads the pairs and stops if anything changed since the plan → backup download →
   * update/add/remove (progress recorded per chunk, in the undo stack "Desfazer trocas") → re-read
   * whole pairs and verify blocks, cards and every field → audit with before/after rows → re-plan.
   * @param {{cur:string, subjectId:string, lessons:object[], labels:string[], target:number[]}[]} items
   * @param {{action:string, source:string, okText:string, done:function()}} opts
   */
  async function applyReblock(items, opts) {
    savePrevBackups(); // merge records another tab saved meanwhile (a failed switch there blocks here too)
    if (prevFailed()) {
      S.message = { kind: 'error', text: 'Uma troca não terminou conferida. Use "Desfazer trocas" antes de trocar de novo.' };
      return render();
    }
    S.busy = true;
    S.message = { kind: 'info', text: 'Conferindo e trocando os blocos de ' + items.length + ' aula(s)…' };
    render();
    let msg = null;
    try {
      const pairOf = function (r) { return { subjectid: r.subjectId, groupids: r.lessons[0].groupids || [] }; };
      const fresh = await readPairs(items.map(pairOf));
      const stale = items.filter(function (r, i) {
        return fresh[i].placed || !sameLessons(fresh[i].rows, r.lessons) || isMixed(fresh[i].rows);
      });
      if (stale.length) {
        msg = { kind: 'error', text: 'Nada foi gravado: o horário mudou desde a comparação (' +
          stale.map(function (r) { return r.cur + ' ' + r.labels.join('+'); }).join(', ') + '). Compare de novo.' };
        return;
      }
      const at = new Date().toISOString();
      const backup = { id: at + '-' + Math.random().toString(36).slice(2, 8), at: at, ttgpid: S.ttgpid, doc: S.docName,
        source: opts.source, failed: true, orphans: [],
        items: items.map(function (r, i) {
          return { subject: r.cur, subjectid: r.subjectId, groupids: pairOf(r).groupids, groups: r.labels, before: fresh[i].rows,
            beforeBlocks: blocksLabel(fresh[i].blocks), target: blocksLabel(r.target), added: [], removed: [], restored: [] };
        }) };
      downloadJson('audit-lesson-blocks-before-' + fileStamp() + '.json', backup);
      S.prevBackups.push(backup);
      savePrevBackups(backup);
      await sendReblock(items.map(function (r, i) { return reblockSteps(fresh[i].rows, r.target); }), {
        added: function (i, id) { backup.items[i].added.push(id); savePrevBackups(backup); },
        removed: function (i, id) { backup.items[i].removed.push(id); savePrevBackups(backup); },
        extra: function (id) { backup.orphans.push(id); savePrevBackups(backup); }
      });
      const check = await readPairs(backup.items);
      const failed = [];
      backup.items.forEach(function (it, i) {
        // Every lesson of the pair (updated or added) keeps the source's teachers, rooms, terms….
        const src = lessonSignature(it.before[0]);
        const sameFields = check[i].rows.every(function (l) { return lessonSignature(l) === src; });
        const ok = check[i].cardsOk && sameFields && blocksLabel(check[i].blocks) === it.target;
        if (!ok) failed.push(it.subject + ' (' + it.groups.join(', ') + ')');
        S.audit.push({ at: new Date().toISOString(), action: opts.action, ttgpid: S.ttgpid, doc: S.docName,
          source: backup.source, subject: it.subject, groups: it.groups, before: it.before, after: check[i].rows,
          added: it.added, removed: it.removed, beforeBlocks: it.beforeBlocks, afterBlocks: blocksLabel(check[i].blocks),
          target: it.target, verifyOk: ok });
      });
      backup.failed = failed.length > 0;
      savePrevBackups(backup);
      msg = failed.length
        ? { kind: 'error', text: 'Trocado, mas a conferência falhou para: ' + failed.join(', ') + '. Use "Desfazer trocas".' }
        : { kind: 'ok', text: 'Pronto: ' + items.length + opts.okText };
    } catch (e) {
      const pending = !!prevFailed();
      msg = { kind: 'error', text: 'Parou com erro: ' + e.message.replace(/\.$/, '') + '. ' +
        (!pending ? '' : S.prevSaveOk
          ? 'O desfazer fica salvo neste navegador: depois de recarregar, use "Desfazer trocas" em Aulas → Horário anterior.'
          : 'Atenção: não consegui salvar o desfazer neste navegador — NÃO recarregue; use "Desfazer trocas" agora (o backup baixado tem o estado de antes).') };
    } finally {
      if (msg && msg.kind === 'ok') opts.done();
      S.busy = false;
      await replanAfterWrite();
      S.message = withReplanError(msg);
      render();
    }
  }

  /**
   * Re-plan the tabs that show lessons after a write (Horário anterior and Criar aulas, when
   * loaded). Leaves the first re-plan error in S.message (see withReplanError).
   */
  async function replanAfterWrite() {
    let err = null;
    if (S.prevXml) { await planPrevious(); if (S.message && S.message.kind === 'error') err = S.message; }
    if (S.lessonPlan) { await planLessons(); if (!err && S.message && S.message.kind === 'error') err = S.message; }
    S.message = err;
  }

  /** Pairs of "Não estão neste horário" the operator chose to add (only rows that resolved exactly). */
  function prevToAdd() {
    if (!S.prevPlan) return [];
    return S.prevPlan.absent.filter(function (r) { return S.prevAdds[r.addKey] && r.add && r.add.ok; });
  }

  /**
   * Confirmed: add the chosen pairs of the previous timetable that have no lesson here, with the
   * old blocks, the XML's teachers and no room. Re-reads and stops if anything changed since
   * "Comparar" → backup download → create missing subjects (no weekly distribution, as in
   * Disciplinas) → add lessons (progress recorded per chunk, in the same undo stack as the
   * switches) → re-read and verify → audit → re-plan.
   */
  async function applyPrevAdds() {
    savePrevBackups(); // merge records another tab saved meanwhile
    if (prevFailed()) {
      S.message = { kind: 'error', text: 'Uma troca não terminou conferida. Use "Desfazer trocas" antes de gravar de novo.' };
      return render();
    }
    const items = prevToAdd();
    S.busy = true;
    S.message = { kind: 'info', text: 'Conferindo e adicionando ' + items.length + ' aula(s) do horário anterior…' };
    render();
    let msg = null;
    try {
      const now = await fetchTables({ subjects: ['id', 'name', 'short'], groups: ['id'], teachers: ['id'], lessons: ['id', 'subjectid'] });
      const has = function (rows, id) { return (rows || []).some(function (x) { return x.id === id; }); };
      const stale = items.filter(function (r) {
        const a = r.add;
        if (a.subjectId) {
          if (!has(now.subjects, a.subjectId) || (now.lessons || []).some(function (l) { return l.subjectid === a.subjectId; })) return true;
        } else if ((now.subjects || []).some(function (x) {
          return subjectPairKey(x.name) === subjectPairKey(a.create.name) || normalizeText(x.short) === normalizeText(a.create.short);
        })) return true;
        return !a.groupIds.every(function (id) { return has(now.groups, id); }) || !a.teacherIds.every(function (id) { return has(now.teachers, id); });
      });
      if (stale.length) {
        msg = { kind: 'error', text: 'Nada foi gravado: o horário mudou desde a comparação (' +
          stale.map(function (r) { return r.xml + ' ' + r.labels.join('+'); }).join(', ') + '). Compare de novo.' };
        return;
      }
      const at = new Date().toISOString();
      const backup = { id: at + '-' + Math.random().toString(36).slice(2, 8), at: at, ttgpid: S.ttgpid, doc: S.docName,
        source: S.prevXml.source, kind: 'add', failed: true, orphans: [], createdSubjects: [],
        items: items.map(function (r) {
          return { subject: r.xml, subjectid: r.add.subjectId, groupids: r.add.groupIds.slice(), groups: r.labels, teachers: r.add.teacherNames,
            before: [], beforeBlocks: '', target: blocksLabel(r.oldBlocks), added: [], removed: [], restored: [] };
        }) };
      downloadJson('audit-lessons-from-previous-before-' + fileStamp() + '.json', backup);
      S.prevBackups.push(backup);
      savePrevBackups(backup);

      // Missing subjects, one per name (two groups of one new subject share it).
      const creates = [];
      items.forEach(function (r, i) {
        if (r.add.subjectId) return;
        let c = creates.filter(function (x) { return x.name === r.add.create.name; })[0];
        if (!c) { c = { name: r.add.create.name, short: r.add.create.short, items: [] }; creates.push(c); }
        c.items.push(i);
      });
      for (let i = 0; i < creates.length; i += CHUNK) {
        const chunk = creates.slice(i, i + CHUNK);
        const json = await send({ op: 'add', data: { table: 'subjects', rows: chunk.map(function (c) { return { name: c.name, short: c.short }; }) } });
        const ids = (json.r && json.r.data) || [];
        chunk.forEach(function (c, k) {
          if (!ids[k]) return;
          backup.createdSubjects.push({ id: ids[k], name: c.name, short: c.short });
          c.items.forEach(function (j) { backup.items[j].subjectid = ids[k]; });
        });
        savePrevBackups(backup);
        if (ids.length !== chunk.length) throw new Error('o EduPage devolveu ' + ids.length + ' id(s) para ' + chunk.length + ' disciplina(s)');
        await send({ op: 'update', data: { table: 'subjects', rows: ids.map(function (id) {
          return { id: id, constraints: { distributionlevel: SUBJECT_DISTRIBUTION } };
        }) } });
      }

      await sendReblock(items.map(function (r, i) {
        const a = r.add;
        return { updates: [], removes: [], adds: blockLessons(r.oldBlocks).map(function (w) {
          return { row: { subjectid: backup.items[i].subjectid, teacherids: a.teacherIds, classids: a.classIds, groupids: a.groupIds,
            metaclassroomidss: [], count: w.count, durationperiods: w.duration } };
        }) };
      }), {
        added: function (i, id) { backup.items[i].added.push(id); savePrevBackups(backup); },
        removed: function () { /* adds only */ },
        extra: function (id) { backup.orphans.push(id); savePrevBackups(backup); }
      });

      const check = await readPairs(backup.items);
      const subjNow = (await fetchTables({ subjects: ['id', 'name', 'short', 'constraints'] })).subjects || [];
      const same = function (a, b) { return (a || []).slice().sort().join(',') === (b || []).slice().sort().join(','); };
      const failed = [];
      backup.items.forEach(function (it, i) {
        const a = items[i].add;
        const made = backup.createdSubjects.filter(function (c) { return c.id === it.subjectid; })[0];
        const srow = subjNow.filter(function (x) { return x.id === it.subjectid; })[0];
        const subjectOk = made ? !!srow && srow.name === made.name && srow.short === made.short &&
          !!srow.constraints && srow.constraints.distributionlevel === SUBJECT_DISTRIBUTION : !!srow;
        const rowsOk = check[i].rows.every(function (l) {
          return same(l.teacherids, a.teacherIds) && same(l.classids, a.classIds) && same(l.groupids, a.groupIds) &&
            JSON.stringify(l.metaclassroomidss || []) === '[]';
        });
        const ok = subjectOk && rowsOk && check[i].cardsOk && !isMixed(check[i].rows) && blocksLabel(check[i].blocks) === it.target;
        if (!ok) failed.push(it.subject + ' (' + it.groups.join(', ') + ')');
        S.audit.push({ at: new Date().toISOString(), action: 'lesson-from-previous', ttgpid: S.ttgpid, doc: S.docName, source: backup.source,
          subject: it.subject, subjectId: it.subjectid, createdSubject: made || null, groups: it.groups, teachers: it.teachers,
          before: [], after: check[i].rows, added: it.added, target: it.target, afterBlocks: blocksLabel(check[i].blocks), verifyOk: ok });
      });
      backup.failed = failed.length > 0;
      savePrevBackups(backup);
      msg = failed.length
        ? { kind: 'error', text: 'Adicionado, mas a conferência falhou para: ' + failed.join(', ') + '. Use "Desfazer trocas".' }
        : { kind: 'ok', text: 'Pronto: ' + items.length + ' aula(s) do horário anterior adicionada(s)' +
          (backup.createdSubjects.length ? ' (' + backup.createdSubjects.length + ' disciplina(s) criada(s))' : '') +
          ', sem sala, conferidas relendo do EduPage.' };
    } catch (e) {
      const pending = !!prevFailed();
      msg = { kind: 'error', text: 'Parou com erro: ' + e.message.replace(/\.$/, '') + '. ' +
        (!pending ? '' : S.prevSaveOk
          ? 'O desfazer fica salvo neste navegador: depois de recarregar, use "Desfazer trocas" em Aulas → Horário anterior.'
          : 'Atenção: não consegui salvar o desfazer neste navegador — NÃO recarregue; use "Desfazer trocas" agora (o backup baixado tem o estado de antes).') };
    } finally {
      if (msg && msg.kind === 'ok') S.prevAdds = {};
      S.busy = false;
      await replanAfterWrite();
      S.message = withReplanError(msg);
      render();
    }
  }

  /**
   * After an add's lessons were removed by undo: remove the subjects it created, unless another
   * lesson uses them now (those stay). Verified by re-read; the record is cleared only then.
   * @returns {Promise<object[]>} created subjects kept because they are in use
   */
  async function removeCreatedSubjects(b) {
    const now = await fetchTables({ subjects: ['id'], lessons: ['id', 'subjectid'] });
    const exists = function (id) { return (now.subjects || []).some(function (x) { return x.id === id; }); };
    const used = function (id) { return (now.lessons || []).some(function (l) { return l.subjectid === id; }); };
    const toRemove = b.createdSubjects.filter(function (c) { return exists(c.id) && !used(c.id); });
    const kept = b.createdSubjects.filter(function (c) { return exists(c.id) && used(c.id); });
    if (toRemove.length) await send({ op: 'remove', data: { table: 'subjects', ids: toRemove.map(function (c) { return c.id; }) } });
    const after = (await fetchTables({ subjects: ['id'] })).subjects || [];
    const left = toRemove.filter(function (c) { return after.some(function (x) { return x.id === c.id; }); });
    S.audit.push({ at: new Date().toISOString(), action: 'undo-subjects-from-previous', ttgpid: S.ttgpid, doc: S.docName,
      removed: toRemove, kept: kept, verifyOk: !left.length });
    if (left.length) throw new Error('disciplina(s) ainda no EduPage: ' + left.map(function (c) { return c.name; }).join(', '));
    b.createdSubjects = [];
    savePrevBackups(b);
    return kept;
  }

  /**
   * Confirmed: restore the lessons of the last switch. Idempotent: built from the backup's progress
   * record (added ids still to remove, removed lessons still to re-add, restored id mapping), which
   * is updated per chunk, so a retry after a failure never duplicates lessons.
   */
  async function undoPrevBlocks(confirmedId) {
    savePrevBackups(); // another tab may hold newer progress of this record
    if (!confirmedRecordIsNewest(confirmedId)) return;
    const b = prevLast();
    S.busy = true;
    S.message = { kind: 'info', text: 'Desfazendo…' };
    render();
    let msg = null;
    try {
      // Fail closed if the pairs changed since the switch (a placed card, or lessons not left by it).
      const expected = function (it) {
        return it.before.map(function (l) {
          const r = it.restored.filter(function (x) { return x.from === l.id; })[0];
          return r ? r.id : (it.removed.indexOf(l.id) === -1 ? l.id : null);
        }).filter(Boolean).concat(it.added).sort().join(',');
      };
      const fresh = await readPairs(b.items);
      // Lessons the server created beyond the reported ids (any subject): remove those still there.
      const orphansBefore = (b.orphans || []).slice();
      const orphans = orphansBefore.filter(function (id) { return fresh.allIds.indexOf(id) !== -1; });
      const changed = b.items.filter(function (it, i) {
        const ids = fresh[i].rows.map(function (l) { return l.id; }).filter(function (id) { return orphans.indexOf(id) === -1; });
        return fresh[i].placed || ids.sort().join(',') !== expected(it);
      });
      // An orphan (possibly of another subject) with a placed card is not ours to delete anymore.
      const placedOrphans = orphans.filter(function (id) { return fresh.placedIds.indexOf(id) !== -1; });
      if (placedOrphans.length) {
        msg = { kind: 'error', text: 'Nada foi desfeito: a(s) aula(s) extra ' + placedOrphans.join(', ') + ' criada(s) pela troca já têm cartão alocado. ' +
          'Desaloque ou apague no EduPage e tente de novo, ou use "Descartar registro".' };
        return;
      }
      if (changed.length) {
        msg = { kind: 'error', text: 'Nada foi desfeito: ' + changed.map(function (it) { return it.subject + ' ' + it.groups.join('+'); }).join(', ') +
          ' mudou depois da troca (cartão alocado ou aulas alteradas). Ajuste no EduPage pelo backup baixado e use "Descartar registro".' };
        return;
      }
      b.orphans = orphans;
      const steps = b.items.map(function (it, i) {
        const idOf = function (l) { const r = it.restored.filter(function (x) { return x.from === l.id; })[0]; return r ? r.id : l.id; };
        return {
          updates: it.before.filter(function (l) { return it.removed.indexOf(l.id) === -1; })
            .map(function (l) { return { id: idOf(l), durationperiods: l.durationperiods, count: l.count }; }),
          adds: it.before.filter(function (l) { return it.removed.indexOf(l.id) !== -1; }).map(function (l) {
            return { from: l.id, row: { subjectid: l.subjectid, teacherids: l.teacherids || [], classids: l.classids || [], groupids: l.groupids || [],
              metaclassroomidss: l.metaclassroomidss || [], count: l.count, durationperiods: l.durationperiods } };
          }),
          removes: it.added.slice().concat(i === 0 ? b.orphans : [])
        };
      });
      await sendReblock(steps, {
        added: function (i, id, from) {
          const it = b.items[i];
          it.removed = it.removed.filter(function (x) { return x !== from; });
          it.restored.push({ from: from, id: id });
          savePrevBackups(b);
        },
        removed: function (i, id) {
          b.items[i].added = b.items[i].added.filter(function (x) { return x !== id; });
          b.orphans = b.orphans.filter(function (x) { return x !== id; });
          savePrevBackups(b);
        },
        extra: function (id) { b.orphans.push(id); savePrevBackups(b); }
      });
      const check = await readPairs(b.items);
      const failed = [];
      b.items.forEach(function (it, i) {
        const src = it.before.length ? lessonSignature(it.before[0]) : null; // an add has no lessons before
        const ok = check[i].cardsOk && check[i].rows.length === it.before.length && blocksLabel(check[i].blocks) === it.beforeBlocks &&
          check[i].rows.every(function (l) { return lessonSignature(l) === src; });
        if (!ok) failed.push(it.subject + ' (' + it.groups.join(', ') + ')');
        S.audit.push({ at: new Date().toISOString(), action: 'undo-lesson-blocks-from-previous', ttgpid: S.ttgpid, doc: S.docName,
          subject: it.subject, groups: it.groups, before: it.before, after: check[i].rows, restored: it.restored, orphans: i === 0 ? orphansBefore : [],
          afterBlocks: blocksLabel(check[i].blocks), target: it.beforeBlocks, verifyOk: ok });
      });
      msg = failed.length
        ? { kind: 'error', text: 'Desfazer não conferiu para: ' + failed.join(', ') + '. Pode tentar de novo.' }
        : { kind: 'ok', text: b.kind === 'add' ? 'Desfeito: ' + b.items.length + ' aula(s) adicionada(s) do horário anterior removida(s).'
          : 'Desfeito: ' + b.items.length + ' aula(s) com os blocos de antes.' };
      if (!failed.length && (b.createdSubjects || []).length) {
        const kept = await removeCreatedSubjects(b);
        if (kept.length) msg.text += ' A(s) disciplina(s) ' + kept.map(function (c) { return c.name; }).join(', ') + ' ficou(aram): outras aulas usam.';
      }
      if (!failed.length) {
        dropPrevBackup(b);
        const remapped = remapOlderBackups([].concat.apply([], b.items.map(function (it) { return it.restored; })));
        if (!savePrevBackups.apply(null, remapped)) {
          msg = { kind: 'error', text: msg.text + ' Atenção: não consegui gravar o registro neste navegador; depois de recarregar, "Descartar registro" desta troca.' };
        }
      }
    } catch (e) {
      msg = { kind: 'error', text: 'Desfazer parou com erro: ' + e.message.replace(/\.$/, '') + '. Pode tentar de novo (também depois de recarregar).' };
    } finally {
      S.busy = false;
      await replanAfterWrite();
      S.message = withReplanError(msg);
      render();
    }
  }


  // ---------------------------------------------------------------- tempo livre em lote

  const BULK_TIMEOFF_TYPES = { subjects: 'Disciplina', teachers: 'Professor', classrooms: 'Sala' };
  const BULK_TIMEOFF_FIELDS = {
    subjects: ['id', 'name', 'short', 'timeoff'],
    teachers: ['id', 'name', 'short', 'timeoff'],
    classrooms: ['id', 'name', 'short', 'timeoff']
  };
  const BULK_PERIODS = Array.from({ length: 18 }, function (_, i) {
    const shift = Math.floor(i / 6);
    return { number: i + 1, label: ['M', 'T', 'N'][shift] + (i % 6 + (shift === 2 ? 0 : 1)) };
  });
  const BULK_TIMEOFF_MODES = {
    '1': 'Liberar períodos marcados', '0': 'Bloquear períodos marcados', only: 'Disponível apenas nos períodos marcados'
  };
  const bulkTimeoff = {
    entities: null, query: '', type: '', selected: new Set(), slots: new Set(), value: '1', plan: null, backup: null
  };

  /** Expand trailing days and periods using the editor's last-value rule. */
  function expandBulkTimeoff(timeoff) {
    const isGrid = function (days) {
      return Array.isArray(days) && days.length > 0 && days.length <= WEEKDAYS.length &&
        days.every(function (day) { return typeof day === 'string' && /^[01?OD]{1,19}$/.test(day); });
    };
    if (!Array.isArray(timeoff) || !timeoff.length || !timeoff.every(function (weeks) {
      return Array.isArray(weeks) && weeks.length > 0 && weeks.every(isGrid);
    })) return null;
    return timeoff.map(function (weeks) {
      return weeks.map(function (days) {
        return WEEKDAYS.map(function (_, index) {
          const day = days[Math.min(index, days.length - 1)];
          return day.padEnd(19, day.slice(-1));
        });
      });
    });
  }

  /** Normalize server compression across terms and weeks for semantic comparison. */
  function canonicalBulkTimeoff(timeoff) {
    const expanded = expandBulkTimeoff(timeoff);
    if (!expanded) return null;
    const trimTrailing = function (values, separator) {
      while (values.length > 1 && values.at(-1) === values.at(-2)) values.pop();
      return values.join(separator);
    };
    return trimTrailing(expanded.map(function (weeks) {
      return trimTrailing(weeks.map(function (days) {
        return days.map(function (day) { return day.slice(1); }).join(',');
      }), ';');
    }), '|');
  }

  /** Compare the actual periods, excluding the unused first character. */
  function sameBulkTimeoff(a, b) {
    const first = canonicalBulkTimeoff(a);
    return first !== null && first === canonicalBulkTimeoff(b);
  }

  /** Match names and abbreviations with a case-insensitive regex. */
  function matchBulkEntities(entities, query, type, selected) {
    const pattern = new RegExp(query, 'i');
    return entities.filter(function (row) {
      return (!type || row.table === type) && !selected.has(row.key) &&
        (pattern.test(row.name || '') || pattern.test(row.short || ''));
    });
  }

  /** Read the three catalog tables and identify rows by table and ID. */
  async function fetchBulkEntities() {
    const tables = await fetchTables(BULK_TIMEOFF_FIELDS);
    return Object.keys(BULK_TIMEOFF_TYPES).flatMap(function (table) {
      if (!tables[table]) throw new Error('O EduPage não retornou a tabela ' + table + '.');
      return tables[table].map(function (row) {
        return { table: table, id: row.id, key: table + ':' + row.id, name: row.name, short: row.short, timeoff: row.timeoff };
      });
    });
  }

  /** Display both a name and an abbreviation when they differ. */
  function bulkEntityLabel(row) {
    const name = row.name || row.short || row.id;
    return BULK_TIMEOFF_TYPES[row.table] + ' · ' + name + (row.short && row.short !== name ? ' (' + row.short + ')' : '');
  }

  /** Build the per-entity diff for partial edits or exclusive availability. */
  function planBulkTimeoff(entities, selected, slots, value) {
    const items = [], issues = [];
    const changesBySlot = WEEKDAYS.flatMap(function (_, day) {
      return BULK_PERIODS.flatMap(function (period) {
        const marked = slots.has(day + ':' + period.number);
        if (!marked && value !== 'only') return [];
        return [{ day: day, period: period.number, label: period.label, value: value === 'only' ? (marked ? '1' : '0') : value }];
      });
    });
    selected.forEach(function (key) {
      const row = entities.get(key);
      if (!row) { issues.push('Cadastro ausente: ' + key); return; }
      const expanded = expandBulkTimeoff(row.timeoff);
      if (!expanded) { issues.push(bulkEntityLabel(row) + ' tem uma grade de tempo livre em formato desconhecido.'); return; }
      const grids = expanded.flat();
      const changes = changesBySlot.filter(function (slot) {
        return grids.some(function (days) { return days[slot.day][slot.period] !== slot.value; });
      });
      if (!changes.length) return;
      const after = expanded.map(function (weeks) {
        return weeks.map(function (days) {
          const grid = days.map(function (day) { return day.split(''); });
          changes.forEach(function (slot) { grid[slot.day][slot.period] = slot.value; });
          return grid.map(function (day) { return day.join(''); });
        });
      });
      items.push(Object.assign({}, row, { before: row.timeoff, after: after, slots: changes }));
    });
    return { items: items, issues: issues, value: value };
  }

  /** Read a fresh catalog and optionally produce the exact changes for review. */
  async function readBulkTimeoff(preview) {
    if (locked()) return;
    S.busy = true;
    S.message = null;
    bulkTimeoff.plan = null;
    render();
    try {
      const entities = await fetchBulkEntities();
      const byKey = new Map(entities.map(function (row) { return [row.key, row]; }));
      bulkTimeoff.entities = entities.sort(function (a, b) { return bulkEntityLabel(a).localeCompare(bulkEntityLabel(b), 'pt-BR'); });
      if (preview) {
        bulkTimeoff.plan = planBulkTimeoff(byKey, bulkTimeoff.selected, bulkTimeoff.slots, bulkTimeoff.value);
      } else {
        bulkTimeoff.selected.forEach(function (key) { if (!byKey.has(key)) bulkTimeoff.selected.delete(key); });
      }
    } catch (e) {
      S.message = { kind: 'error', text: 'Erro ao ler o tempo livre: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Apply a confirmed plan or restore the backup, with re-read and conflict checks. */
  async function writeBulkTimeoff(items, undo) {
    S.busy = true;
    S.message = null;
    bulkTimeoff.plan = null;
    render();
    const source = undo ? 'after' : 'before', target = undo ? 'before' : 'after';
    try {
      const current = new Map((await fetchBulkEntities()).map(function (row) { return [row.key, row]; }));
      const pending = items.filter(function (item) {
        const row = current.get(item.key);
        if (undo && row && sameBulkTimeoff(row.timeoff, item[target])) return false;
        if (!row || !sameBulkTimeoff(row.timeoff, item[source])) {
          throw new Error('O cadastro mudou desde a revisão: ' + bulkEntityLabel(item) + '.');
        }
        return true;
      });
      if (!undo) {
        const backup = { at: new Date().toISOString(), ttgpid: S.ttgpid, doc: S.docName, items: items };
        downloadJson('audit-tempo-livre-lote-before-' + fileStamp() + '.json', backup);
        bulkTimeoff.backup = backup;
      }
      if (pending.some(function (item) { return item.table === 'teachers'; })) S.prefPlan = null;
      for (const table of Object.keys(BULK_TIMEOFF_TYPES)) {
        const rows = pending.filter(function (item) { return item.table === table; })
          .map(function (item) { return { id: item.id, timeoff: item[target] }; });
        for (let i = 0; i < rows.length; i += CHUNK) {
          await send({ op: 'update', data: { table: table, rows: rows.slice(i, i + CHUNK) } });
        }
      }
      const now = new Map((await fetchBulkEntities()).map(function (row) { return [row.key, row]; }));
      const failed = [];
      items.forEach(function (item) {
        const row = now.get(item.key);
        const verifyOk = !!row && sameBulkTimeoff(row.timeoff, item[target]);
        if (!verifyOk) failed.push(bulkEntityLabel(item));
        S.audit.push({ at: new Date().toISOString(), ttgpid: S.ttgpid, doc: S.docName, action: undo ? 'undo-bulk-timeoff' : 'bulk-timeoff',
          table: item.table, id: item.id, name: item.name, before: current.get(item.key)?.timeoff, after: row?.timeoff, verifyOk: verifyOk });
      });
      S.teachers = S.teachers.map(function (row) {
        const fresh = now.get('teachers:' + row.id);
        return fresh ? Object.assign({}, row, { timeoff: fresh.timeoff }) : row;
      });
      if (!failed.length && undo) bulkTimeoff.backup = null;
      S.message = failed.length
        ? { kind: 'error', text: 'A conferência falhou para: ' + failed.join(', ') + '.' }
        : { kind: 'ok', text: 'Tempo livre ' + (undo ? 'restaurado' : 'gravado') + ' e conferido em ' + items.length + ' cadastro(s).' };
    } catch (e) {
      S.message = { kind: 'error', text: 'Tempo livre em lote: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  // ---------------------------------------------------------------- atendimentos

  const ATTENDANCE_SUBJECT = { name: 'Atendimento', short: 'Atend' };
  const ATTENDANCE_SUBJECT_SETTINGS = { constraints: { distributionlevel: SUBJECT_DISTRIBUTION } };
  const ATTENDANCE_FIELDS = {
    globals: ['tt_name'],
    subjects: ['id', 'name', 'short', 'timeoff', 'constraints', 'metaclassroomids'],
    teachers: ['id', 'name', 'firstname', 'lastname', 'short', 'email', 'timeoff'],
    periods: ['period', 'short', 'starttime', 'endtime'],
    lessons: PREV_LESSON_FIELDS,
    cards: ['id', 'lessonid', 'period', 'days', 'weeks', 'classroomids', 'locked']
  };

  /** Normalize an hour from either the form or the live timetable to HH:MM. */
  function attendanceClock(value) {
    const match = String(value || '').trim().match(/^(\d{1,2}):([0-5]\d)(?::00)?$/);
    return match && Number(match[1]) <= 23 ? match[1].padStart(2, '0') + ':' + match[2] : '';
  }

  /** Normalize the date formats used by the legacy Google Forms export. */
  function attendanceTimestamp(value) {
    const date = String(value || '').trim();
    const br = date.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    const gmt = date.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+([AP]M)\s+GMT([+-]\d+)$/i);
    if (br) {
      return Date.UTC(Number(br[3]), Number(br[2]) - 1, Number(br[1]), Number(br[4]), Number(br[5]), Number(br[6] || 0));
    }
    if (gmt) {
      return Date.UTC(Number(gmt[1]), Number(gmt[2]) - 1, Number(gmt[3]),
        Number(gmt[4]) % 12 + (gmt[7].toUpperCase() === 'PM' ? 12 : 0) - Number(gmt[8]), Number(gmt[5]), Number(gmt[6]));
    }
    return /^\d{4}-\d{2}-\d{2}[T ]/.test(date) ? Date.parse(date) : NaN;
  }

  /** Read the legacy Forms grid (one column per hour range, selected weekdays in each cell). */
  function parseAttendanceCsv(text) {
    const [header = [], ...rows] = parseCsv(text);
    const keys = header.map(function (value) { return normalizeText(value).replace(/[^a-z0-9]+/g, ' ').trim(); });
    const timestampIndex = keys.findIndex(function (key) { return /^(carimbo|timestamp|data(?: e)? hora)\b/.test(key); });
    const emailIndex = keys.findIndex(function (key) { return /\b(e mail|email|usuario)\b/.test(key); });
    const nameIndex = keys.findIndex(function (key) { return /^(nome( completo| (?:do )?professor)?|professor)$/.test(key); });
    const columns = header.flatMap(function (value, column) {
      const range = value.match(/(\d{1,2}:\d{2})\s*[-–—]\s*(\d{1,2}:\d{2})/);
      const start = range && attendanceClock(range[1]), end = range && attendanceClock(range[2]);
      return start && end && start < end ? [{ column: column, start: start, end: end }] : [];
    });
    const issues = [];
    const invalidSlot = keys.some(function (key, column) {
      return /^(manha|tarde|noite)\b/.test(key) && !columns.some(function (slot) { return slot.column === column; });
    });
    if (timestampIndex < 0 || emailIndex < 0 || !columns.length || invalidSlot) {
      issues.push('CSV inválido: use o formulário de atendimentos com carimbo de data/hora, e-mail e colunas de horário (ex.: 07:30 - 08:15).');
      return { answers: [], issues: issues, blocked: true };
    }

    const latest = new Map();
    rows.forEach(function (row, index) {
      if (!row.some(function (value) { return value.trim(); })) return;
      const line = index + 2;
      const email = String(row[emailIndex] || '').trim().toLowerCase();
      const at = attendanceTimestamp(row[timestampIndex]);
      if (!email || !Number.isFinite(at)) {
        issues.push('Linha ' + line + ': e-mail ou carimbo de data/hora inválido.');
        // An undated response for a known login cannot safely be ordered against another.
        if (email) latest.set(email, { at: Infinity, invalid: true });
        return;
      }
      if (latest.get(email)?.at > at) return;
      latest.set(email, { line: line, email: email, at: at, name: String(row[nameIndex] || '').trim(), row: row });
    });

    const answers = Array.from(latest.values()).filter(function (answer) { return !answer.invalid; }).map(function (answer) {
      const errors = [];
      const slots = columns.flatMap(function (column) {
        const cell = String(answer.row[column.column] || '').trim();
        if (!cell) return [];
        const parts = cell.split(/[,;\n]+/).map(function (value) {
          return normalizeText(value).replace(/[- ]feira$/, '').replace(/\.$/, '');
        }).filter(Boolean);
        const days = parts.map(function (part) {
          return WEEKDAYS.findIndex(function (label) {
            const name = normalizeText(label);
            return name === part || name.slice(0, 3) === part;
          });
        });
        if (!days.length || days.includes(-1)) {
          errors.push('dia inválido em ' + column.start + '–' + column.end + ' (' + cell + ')');
          return [];
        }
        return days.map(function (day) { return { day: day, start: column.start, end: column.end }; });
      });
      return { line: answer.line, at: answer.at, email: answer.email, name: answer.name, slots: slots, errors: errors };
    });
    return { answers: answers, issues: issues, blocked: false };
  }

  /** Grid periods from the open timetable, excluding breaks and repeated period numbers. */
  function attendancePeriods(data) {
    const rows = (data.periods || []).filter(function (row) {
      return Number.isInteger(Number(row.period)) && Number(row.period) >= 1 && Number(row.period) <= BULK_PERIODS.length;
    });
    return rows.filter(function (row) {
      return rows.filter(function (other) { return Number(row.period) === Number(other.period); }).length === 1;
    }).map(function (row) {
      const number = Number(row.period);
      return { number: number, label: row.short || BULK_PERIODS[number - 1].label,
        starttime: attendanceClock(row.starttime), endtime: attendanceClock(row.endtime) };
    }).sort(function (a, b) { return a.number - b.number; });
  }

  /** Resolve an operator choice, an exact address, or a unique EduPage name/short as a login. */
  function attendanceTeacher(answer, teachers, overrides) {
    if (overrides && Object.hasOwn(overrides, answer.email) && overrides[answer.email]) {
      const teacher = teachers.find(function (row) { return String(row.id) === String(overrides[answer.email]); });
      return teacher ? { teacher: teacher, how: 'seleção manual' } : { how: 'professor escolhido não encontrado' };
    }
    const exact = teachers.filter(function (teacher) { return normalizeText(teacher.email) === answer.email; });
    if (exact.length) return exact.length === 1 ? { teacher: exact[0], how: '' } : { how: 'e-mail ambíguo' };
    if (answer.name) return matchTeacher(answer.name, answer.email, teachers);
    const login = matchKey(answer.email.split('@')[0]).replace(/ /g, '');
    if (!login) return { how: 'nome de usuário inválido' };
    const matching = teachers.filter(function (teacher) {
      const tokens = nameTokens(teacher.name || (teacher.firstname || '') + ' ' + (teacher.lastname || ''));
      const variants = [matchKey(teacher.short).replace(/ /g, ''), tokens.join('')];
      tokens.forEach(function (first, i) {
        tokens.slice(i + 1).forEach(function (last) { variants.push(first + last); });
      });
      return variants.includes(login);
    });
    return matching.length === 1 ? { teacher: matching[0], how: 'nome de usuário' }
      : { how: matching.length ? 'nome de usuário ambíguo' : 'professor não encontrado' };
  }

  /** Resolve form requests as complete teacher rows, or one teacher's manual grid. */
  function attendanceRequests(data, input, periods, issues, info, unmatched) {
    const teachers = data.teachers || [];
    if (!input.csv) {
      if (!input.teacherId) return [];
      const teacher = teachers.find(function (row) { return String(row.id) === String(input.teacherId); });
      if (!teacher) { issues.push('Professor selecionado não encontrado no EduPage.'); return []; }
      if (!input.slots.length) return [{ teacher: teacher, slots: [] }];
      const slots = input.slots.map(function (key) {
        const match = String(key).match(/^([0-4]):(\d+)$/);
        const period = match && periods.find(function (p) { return p.number === Number(match[2]); });
        return period ? { day: Number(match[1]), period: period } : null;
      });
      if (slots.includes(null)) {
        issues.push('A seleção contém um período que não existe na grade atual.');
        return [];
      }
      return [{ teacher: teacher, slots: slots }];
    }

    const latest = new Map();
    input.csv.answers.forEach(function (answer) {
      const resolved = attendanceTeacher(answer, teachers, input.teacherOverrides);
      if (!resolved.teacher?.id) {
        if (answer.slots.length || answer.errors.length) {
          const label = (answer.name ? answer.name + ' · ' : '') + answer.email;
          unmatched.push({ login: answer.email, label: label });
          issues.push('Linha ' + answer.line + ' (' + label + '): ' + resolved.how + '.');
        }
        return;
      }
      const previous = latest.get(resolved.teacher.id);
      if (!previous || answer.at > previous.answer.at || (answer.at === previous.answer.at && answer.line > previous.answer.line)) {
        latest.set(resolved.teacher.id, { answer: answer, resolved: resolved });
      }
    });
    return Array.from(latest.values()).flatMap(function (entry) {
      const answer = entry.answer, teacher = entry.resolved.teacher;
      const errors = answer.errors.slice();
      const slots = answer.slots.map(function (slot) {
        const matches = periods.filter(function (period) { return period.starttime === slot.start && period.endtime === slot.end; });
        if (matches.length !== 1) {
          const problem = 'horário ' + slot.start + '–' + slot.end + (matches.length ? ' ambíguo' : ' não encontrado');
          if (!errors.includes(problem)) errors.push(problem);
        }
        return { day: slot.day, period: matches[0] };
      });
      if (errors.length) {
        issues.push('Linha ' + answer.line + ' (' + answer.email + '): ' + errors.join('; ') + '.');
        return [];
      }
      if (slots.length && entry.resolved.how && entry.resolved.how !== 'exato') {
        info.push('Linha ' + answer.line + ': ' + answer.email + ' → ' + (teacher.name || teacher.short) + ' (' + entry.resolved.how + ').');
      }
      return [{ teacher: teacher, slots: slots }];
    });
  }

  /** Resolve the attendance subject, allowing its established singular or plural spelling. */
  function attendanceSubject(subjects, issues) {
    const matches = subjects.filter(function (subject) { return /^atendimentos?$/.test(matchKey(subject.name)); });
    if (matches.length === 1 && matches[0].id) return matches[0];
    if (matches.length) issues.push('Mais de uma disciplina de Atendimento ou cadastro sem ID. Revise em Cadastros → Disciplinas.');
    else if (subjects.some(function (subject) { return matchKey(subject.short) === matchKey(ATTENDANCE_SUBJECT.short); })) {
      issues.push('A abreviação Atend já pertence a outra disciplina. Revise em Cadastros → Disciplinas.');
    }
    return null;
  }

  /** Index placed lessons by teacher/day/period and find attendance cards still unplaced. */
  function attendanceOccupancy(data, subject) {
    const lessons = new Map(data.lessons.map(function (lesson) { return [lesson.id, lesson]; }));
    const occupied = new Map(), unplaced = new Set();
    data.cards.forEach(function (card) {
      const lesson = lessons.get(card.lessonid);
      if (!lesson) return;
      const period = Number(card.period);
      const duration = Number(lesson.durationperiods) || 1;
      (lesson.teacherids || []).filter(Boolean).forEach(function (teacherId) {
        if (!period || !/^[01]{5}$/.test(card.days) || !card.days.includes('1')) {
          if (lesson.subjectid === subject?.id) unplaced.add(teacherId);
          return;
        }
        WEEKDAYS.forEach(function (_, day) {
          if (card.days.charAt(day) !== '1') return;
          for (let offset = 0; offset < duration && period + offset <= BULK_PERIODS.length; offset += 1) {
            const key = teacherId + ':' + day + ':' + (period + offset);
            if (!occupied.has(key)) occupied.set(key, []);
            occupied.get(key).push({ lesson: lesson, card: card });
          }
        });
      });
    });
    return { occupied: occupied, unplaced: unplaced };
  }

  /** Existing attendance slots of a teacher, as the manual grid keys (day:period) it uses. */
  function attendanceTeacherSlots(data, teacherId) {
    if (!data || !teacherId) return [];
    const subjectIds = new Set((data.subjects || []).filter(function (subject) {
      return /^atendimentos?$/.test(matchKey(subject.name));
    }).map(function (subject) { return subject.id; }));
    const periods = new Set(attendancePeriods(data).map(function (period) { return period.number; }));
    const slots = new Set();
    attendanceOccupancy(data, { id: null }).occupied.forEach(function (rows, key) {
      const parts = key.split(':');
      if (parts[0] !== String(teacherId) || !periods.has(Number(parts[2]))) return;
      if (rows.some(function (row) { return subjectIds.has(row.lesson.subjectid); })) slots.add(parts[1] + ':' + parts[2]);
    });
    return Array.from(slots).sort(function (a, b) {
      const left = a.split(':').map(Number), right = b.split(':').map(Number);
      return left[0] - right[0] || left[1] - right[1];
    });
  }

  /** Day/period keys covered by one placed card, or null when the open grid cannot represent it. */
  function attendanceCardSlots(card, duration, periodNumbers) {
    const period = Number(card.period);
    if (!period || !/^[01]{5}$/.test(card.days || '')) return [];
    const slots = [];
    for (let day = 0; day < WEEKDAYS.length; day += 1) {
      if (card.days.charAt(day) !== '1') continue;
      for (let offset = 0; offset < (Number(duration) || 1); offset += 1) {
        const number = period + offset;
        if (!periodNumbers.has(number)) return null;
        slots.push({ day: day, period: number });
      }
    }
    return slots;
  }

  /**
   * Attendance lessons the manual grid now excludes. A lesson is removed when every slot of its
   * teacher is unchecked; a card that still has a checked slot cannot be split safely and is
   * reported instead. Shared legacy cards keep the other teachers and only lose this one.
   */
  function attendanceRemovalPlan(data, subject, teacher, desired, periods, issues) {
    const periodNumbers = new Set(periods.map(function (period) { return period.number; }));
    const byNumber = new Map(periods.map(function (period) { return [period.number, period]; }));
    const teacherName = teacher.name || teacher.short || teacher.id;
    const removals = [];
    data.lessons.filter(function (lesson) {
      return lesson.subjectid === subject?.id &&
        (lesson.teacherids || []).some(function (id) { return String(id) === String(teacher.id); });
    }).forEach(function (lesson) {
      const cards = data.cards.filter(function (card) { return card.lessonid === lesson.id; });
      if (cards.some(function (card) { return (card.period || card.days) && card.weeks !== '1'; })) {
        issues.push(teacherName + ': um cartão de atendimento usa semanas específicas; ele foi mantido.');
        return;
      }
      const slots = [];
      let visible = true;
      cards.forEach(function (card) {
        const covered = attendanceCardSlots(card, lesson.durationperiods, periodNumbers);
        if (covered === null) { visible = false; return; }
        covered.forEach(function (slot) {
          if (!slots.some(function (other) { return other.day === slot.day && other.period === slot.period; })) slots.push(slot);
        });
      });
      if (!visible) {
        issues.push(teacherName + ': um cartão de atendimento usa um período fora da grade atual; ele foi mantido.');
        return;
      }
      if (!slots.length) return;
      const kept = slots.filter(function (slot) { return desired.has(slot.day + ':' + slot.period); });
      if (kept.length === slots.length) return;
      if (kept.length) {
        const label = slots.map(function (slot) {
          return WEEKDAYS[slot.day] + ' ' + byNumber.get(slot.period).label;
        }).join(', ');
        issues.push(teacherName + ': o cartão de ' + label +
          ' mistura períodos marcados e desmarcados; ajuste esse cartão manualmente no EduPage.');
        return;
      }
      const teacherIds = (lesson.teacherids || []).map(String);
      const remaining = teacherIds.filter(function (id) { return id !== String(teacher.id); });
      const removeLesson = remaining.length === 0;
      if (removeLesson && (!cards.length || Number(lesson.count) !== cards.length)) {
        const label = slots.map(function (slot) {
          return WEEKDAYS[slot.day] + ' ' + byNumber.get(slot.period).label;
        }).join(', ');
        issues.push(teacherName + ': o atendimento de ' + label +
          ' tem cartões inconsistentes; remova-o manualmente no EduPage.');
        return;
      }
      removals.push({
        teacherId: teacher.id, teacherName: teacherName,
        lessonId: lesson.id, lessonBefore: lesson, cardsBefore: cards,
        teacherIdsBefore: teacherIds, teacherIdsAfter: remaining,
        removeLesson: removeLesson,
        slots: slots.sort(function (a, b) { return a.day - b.day || a.period - b.period; }).map(function (slot) {
          const period = byNumber.get(slot.period);
          return { day: slot.day, period: slot.period, periodLabel: period.label,
            starttime: period.starttime, endtime: period.endtime };
        })
      });
    });
    return removals;
  }

  /** Number of weekly slots a removal batch clears. */
  function attendanceRemovalSlots(removals) {
    return (removals || []).reduce(function (n, item) { return n + (item.slots || []).length; }, 0);
  }

  /** Build the read-only preview and the exact operations, with references for server-generated IDs. */
  function buildAttendancePlan(data, input) {
    const issues = input.csv ? input.csv.issues.slice() : [];
    const info = [], items = [], toCreate = [], toRemove = [], existing = [], operations = [];
    const p = { items: items, toCreate: toCreate, toRemove: toRemove, removeSlots: 0, existing: existing,
      operations: operations, issues: issues, info: info, subject: null, subjectToCreate: null,
      blocked: !!input.csv?.blocked, unmatched: [] };
    if (p.blocked) return p;
    const periods = attendancePeriods(data);
    if (!['subjects', 'teachers', 'periods', 'lessons', 'cards'].every(function (key) { return Array.isArray(data[key]); }) || !periods.length) {
      issues.push('O EduPage não forneceu os cadastros e a grade necessários para planejar atendimentos.');
      p.blocked = true;
      return p;
    }
    const beforeSubject = issues.length;
    p.subject = attendanceSubject(data.subjects, issues);
    if (issues.length > beforeSubject) { p.blocked = true; return p; }

    const subjects = new Map(data.subjects.map(function (subject) { return [subject.id, subject]; }));
    const occupancy = attendanceOccupancy(data, p.subject);
    const seen = new Set();
    const requests = attendanceRequests(data, input, periods, issues, info, p.unmatched);
    requests.forEach(function (request) {
      const teacher = request.teacher;
      const availability = expandBulkTimeoff(teacher.timeoff);
      request.slots.forEach(function (slot) {
        const period = slot.period, key = teacher.id + ':' + slot.day + ':' + period.number;
        if (seen.has(key)) return;
        seen.add(key);
        const item = { teacherId: teacher.id, teacherName: teacher.name || teacher.short || teacher.id,
          day: slot.day, period: period.number, periodLabel: period.label, starttime: period.starttime, endtime: period.endtime };
        const placed = occupancy.occupied.get(key) || [];
        const same = placed.find(function (row) { return row.lesson.subjectid === p.subject?.id; });
        const conflict = placed.find(function (row) { return row.lesson.subjectid !== p.subject?.id; });
        if (conflict) {
          item.detail = 'conflito com ' + (subjects.get(conflict.lesson.subjectid)?.name || 'outra aula');
        } else if (same) {
          item.status = 'existing';
          item.lessonId = same.lesson.id; item.cardId = same.card.id;
          existing.push(item);
        } else if (occupancy.unplaced.has(teacher.id)) {
          item.detail = 'já tem um cartão de atendimento sem período no EduPage';
        } else if (availability?.some(function (weeks) {
          return weeks.some(function (days) { return days[slot.day][period.number] === '0'; });
        })) {
          item.detail = 'período bloqueado no tempo livre do professor';
        } else {
          item.status = 'create';
          toCreate.push(item);
        }
        if (item.detail) {
          item.status = 'conflict';
          issues.push(item.teacherName + ', ' + WEEKDAYS[item.day] + ' ' + item.periodLabel + ': ' + item.detail + '.');
        }
        items.push(item);
      });
    });

    if (!input.csv && requests.length === 1) {
      attendanceRemovalPlan(data, p.subject, requests[0].teacher,
        new Set(input.slots.map(String)), periods, issues).forEach(function (item) { toRemove.push(item); });
      p.removeSlots = attendanceRemovalSlots(toRemove);
    }

    if (toCreate.length && !p.subject) {
      p.subjectToCreate = { ...ATTENDANCE_SUBJECT };
      operations.push({ op: 'add', table: 'subjects', ref: 'new-subject', before: null, after: p.subjectToCreate });
      operations.push({ op: 'update', table: 'subjects', subjectRef: 'new-subject', before: null, after: ATTENDANCE_SUBJECT_SETTINGS });
    }
    toCreate.forEach(function (item) {
      const key = item.teacherId + ':' + item.day + ':' + item.period;
      item.lesson = { subjectid: p.subject?.id || null, teacherids: [item.teacherId], classids: [], groupids: [],
        count: 1, durationperiods: 1, metaclassroomidss: [['*teacher']] };
      item.card = { period: String(item.period), days: dayMask(item.day), weeks: '1', locked: false, classroomids: [] };
      operations.push({ op: 'add', table: 'lessons', ref: key, subjectRef: p.subject ? null : 'new-subject', before: null, after: item.lesson });
      operations.push({ op: 'update', table: 'cards', lessonRef: key, before: null, after: item.card,
        slot: { label: item.periodLabel, starttime: item.starttime, endtime: item.endtime } });
    });
    toRemove.forEach(function (item) {
      operations.push(item.removeLesson
        ? { op: 'remove', table: 'lessons', lessonId: item.lessonId, before: item.lessonBefore, after: null }
        : { op: 'update', table: 'lessons', lessonId: item.lessonId,
            before: { id: item.lessonId, teacherids: item.teacherIdsBefore },
            after: { id: item.lessonId, teacherids: item.teacherIdsAfter } });
    });
    return p;
  }

  /** Refresh the preview and teacher/period selectors without writing to EduPage. */
  async function planAttendance() {
    if (locked()) return;
    S.busy = true;
    S.attendancePlan = null;
    S.message = null;
    render();
    try {
      S.attendanceData = await fetchTables(ATTENDANCE_FIELDS);
      S.attendancePlan = buildAttendancePlan(S.attendanceData, S.attendanceInput);
    } catch (e) {
      S.message = { kind: 'error', text: 'Erro ao ler os atendimentos: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Compare the saved lesson fields with the requested creation payload. */
  function verifiedAttendanceLesson(lesson, expected) {
    return !!lesson && lesson.subjectid === expected.subjectid && Number(lesson.count) === 1 &&
      Number(lesson.durationperiods) === 1 && JSON.stringify(lesson.teacherids) === JSON.stringify(expected.teacherids) &&
      !(lesson.classids || []).some(Boolean) && !(lesson.groupids || []).some(Boolean) &&
      JSON.stringify(lesson.metaclassroomidss) === JSON.stringify(expected.metaclassroomidss);
  }

  /** Compare the saved placement with the requested one-period, roomless and unlocked card. */
  function verifiedAttendanceCard(card, expected) {
    return !!card && String(card.period) === expected.period && card.days === expected.days && card.weeks === expected.weeks &&
      card.locked === expected.locked && !(card.classroomids || []).some(Boolean);
  }

  /** Compare every lesson field that removing/restoring a teacher must leave untouched. */
  function sameAttendanceLessonCore(lesson, expected) {
    return !!lesson && lesson.subjectid === expected.subjectid &&
      Number(lesson.count) === Number(expected.count) && Number(lesson.durationperiods) === Number(expected.durationperiods) &&
      JSON.stringify(lesson.classids || []) === JSON.stringify(expected.classids || []) &&
      JSON.stringify(lesson.groupids || []) === JSON.stringify(expected.groupids || []) &&
      JSON.stringify(lesson.metaclassroomidss || []) === JSON.stringify(expected.metaclassroomidss || []) &&
      lesson.termsdefid === expected.termsdefid && lesson.weeksdefid === expected.weeksdefid &&
      lesson.daysdefid === expected.daysdefid && (lesson.seminargroup || null) === (expected.seminargroup || null);
  }

  /** Writable lesson fields for re-adding a lesson deleted by the batch. */
  function attendanceLessonRow(lesson) {
    return { subjectid: lesson.subjectid, teacherids: lesson.teacherids, classids: lesson.classids || [],
      groupids: lesson.groupids || [], count: lesson.count, durationperiods: lesson.durationperiods,
      metaclassroomidss: lesson.metaclassroomidss || [], termsdefid: lesson.termsdefid,
      weeksdefid: lesson.weeksdefid, daysdefid: lesson.daysdefid, seminargroup: lesson.seminargroup || null };
  }

  /** Card fields restored on the cards re-created with a deleted lesson. */
  function attendanceCardRow(card) {
    return { period: card.period, days: card.days, weeks: card.weeks, locked: !!card.locked,
      classroomids: (card.classroomids || []).slice() };
  }

  /** Stable description of a card's placement, for verifying a restored set of cards. */
  function attendanceCardState(card) {
    return JSON.stringify([String(card.period || ''), card.days || '', card.weeks || '', !!card.locked,
      (card.classroomids || []).slice().sort()]);
  }

  /** Stop an apply or undo when the open timetable no longer matches the confirmation. */
  function assertAttendanceDocument(data, target) {
    if (S.ttgpid !== target.ttgpid || (data.globals?.[0]?.tt_name || '') !== target.doc) {
      throw new Error('O documento aberto mudou. Confira o horário antes de continuar.');
    }
  }

  /** Serialize attendance writes across panels in the same browser origin. */
  async function withAttendanceLock(action, approved) {
    const locks = window.navigator?.locks;
    if (!locks) return action(approved);
    try {
      await locks.request(scopedKey('edu-tools-attendance-' + S.ttgpid), { ifAvailable: true }, function (lock) {
        if (!lock) throw new Error('Outra aba está gravando atendimentos neste horário. Confira a prévia novamente.');
        return action(approved);
      });
    } catch (e) {
      S.message = { kind: 'error', text: 'Atendimentos: ' + e.message };
      render();
    }
  }

  /** Record each write, including partial progress, for a guarded undo and the audit report. */
  async function applyAttendance(approvedOperations) {
    if (S.busy || S.attendanceBackup?.incomplete) return;
    const target = { ttgpid: S.ttgpid, doc: S.docName };
    S.busy = true;
    S.message = null;
    render();
    let backup;
    try {
      const fresh = await fetchTables(ATTENDANCE_FIELDS);
      assertAttendanceDocument(fresh, target);
      const plan = buildAttendancePlan(fresh, S.attendanceInput);
      S.attendanceData = fresh;
      S.attendancePlan = plan;
      if (plan.blocked || (!plan.toCreate.length && !plan.toRemove.length) ||
          JSON.stringify(plan.operations) !== JSON.stringify(approvedOperations)) {
        throw new Error('O horário ou a seleção mudou desde a prévia. Confira o plano atualizado.');
      }

      backup = { ...target, at: new Date().toISOString(), operations: approvedOperations, createdSubject: null, items: [], removals: [],
        incomplete: true, uncertain: false };
      downloadJson('audit-atendimentos-before-' + fileStamp() + '.json', backup);
      S.attendanceBackup = backup;
      let subjectId = plan.subject?.id;

      for (const item of plan.toRemove) {
        backup.uncertain = true;
        backup.removals.push(item);
        if (item.removeLesson) {
          await send({ op: 'remove', data: { table: 'lessons', ids: [item.lessonId] } });
        } else {
          await send({ op: 'update', data: { table: 'lessons', rows: [{ id: item.lessonId, teacherids: item.teacherIdsAfter }] } });
        }
        const afterRemoval = await fetchTables(ATTENDANCE_FIELDS);
        assertAttendanceDocument(afterRemoval, target);
        const lesson = afterRemoval.lessons.find(function (row) { return row.id === item.lessonId; });
        const cards = afterRemoval.cards.filter(function (row) { return row.lessonid === item.lessonId; });
        const verifyOk = item.removeLesson
          ? !lesson && !cards.length
          : !!lesson && JSON.stringify(lesson.teacherids) === JSON.stringify(item.teacherIdsAfter) &&
            sameAttendanceLessonCore(lesson, item.lessonBefore);
        S.audit.push({ at: new Date().toISOString(), action: item.removeLesson ? 'attendance-remove-lesson' : 'attendance-remove-teacher',
          ...target, subjectId: subjectId, lessonId: item.lessonId, before: item.lessonBefore,
          after: item.removeLesson ? null : { teacherids: item.teacherIdsAfter }, verifyOk: verifyOk });
        if (!verifyOk) throw new Error('O atendimento ' + item.lessonId + ' não foi removido como esperado.');
        backup.uncertain = false;
      }

      if (plan.subjectToCreate) {
        backup.uncertain = true;
        const response = await send({ op: 'add', data: { table: 'subjects', rows: [plan.subjectToCreate] } });
        const ids = response.r?.data;
        subjectId = Array.isArray(ids) && ids[0];
        if (typeof subjectId !== 'string' || !subjectId || fresh.subjects.some(function (s) { return s.id === subjectId; })) {
          throw new Error('O EduPage não devolveu um novo ID para a disciplina.');
        }
        backup.createdSubject = { id: subjectId, beforeUpdate: null, after: null };
        backup.uncertain = ids.length !== 1;
        if (backup.uncertain) throw new Error('O EduPage devolveu IDs inesperados ao criar a disciplina.');
        const created = (await fetchTables({ subjects: ATTENDANCE_FIELDS.subjects })).subjects?.find(function (s) { return s.id === subjectId; });
        if (!created || created.name !== plan.subjectToCreate.name || created.short !== plan.subjectToCreate.short) {
          throw new Error('A disciplina criada não confere com a prévia.');
        }
        backup.createdSubject.beforeUpdate = created;
        backup.createdSubject.after = { ...created, constraints: { ...created.constraints, ...ATTENDANCE_SUBJECT_SETTINGS.constraints } };
        await send({ op: 'update', data: { table: 'subjects', rows: [{ id: subjectId, ...ATTENDANCE_SUBJECT_SETTINGS }] } });
        const updated = (await fetchTables({ subjects: ATTENDANCE_FIELDS.subjects })).subjects?.find(function (s) { return s.id === subjectId; });
        if (!updated || updated.name !== plan.subjectToCreate.name || updated.short !== plan.subjectToCreate.short ||
            updated.constraints?.distributionlevel !== SUBJECT_DISTRIBUTION) {
          throw new Error('A distribuição semanal da disciplina criada não confere com a prévia.');
        }
        backup.createdSubject.after = updated;
        S.audit.push({ at: new Date().toISOString(), action: 'attendance-create-subject', ...target,
          subjectId: subjectId, before: null, after: updated, verifyOk: true });
      }

      const knownIds = new Set(fresh.lessons.map(function (lesson) { return lesson.id; }));
      for (let index = 0; index < plan.toCreate.length; index += CHUNK) {
        const chunk = plan.toCreate.slice(index, index + CHUNK);
        const rows = chunk.map(function (item) { return { ...item.lesson, subjectid: subjectId }; });
        backup.uncertain = true;
        const addResponse = await send({ op: 'add', data: { table: 'lessons', rows: rows } });
        const ids = addResponse.r?.data;
        const saved = rows.map(function (row, i) {
          const id = Array.isArray(ids) && ids[i];
          if (typeof id !== 'string' || !id || knownIds.has(id)) return null;
          knownIds.add(id);
          const entry = { lessonId: id, lesson: row, card: chunk[i].card, lessonAfter: null, cardBefore: null, cardAfter: null };
          backup.items.push(entry);
          return entry;
        });
        backup.uncertain = !Array.isArray(ids) || ids.length !== rows.length || saved.includes(null);
        if (backup.uncertain) throw new Error('O EduPage devolveu IDs inesperados ao criar os atendimentos.');

        const created = await fetchTables({ lessons: ATTENDANCE_FIELDS.lessons, cards: ATTENDANCE_FIELDS.cards });
        for (const item of saved) {
          const lesson = created.lessons.find(function (row) { return row.id === item.lessonId; });
          const cards = created.cards.filter(function (row) { return row.lessonid === item.lessonId; });
          if (!verifiedAttendanceLesson(lesson, item.lesson) || cards.length !== 1 || !cards[0].id ||
              cards[0].period || cards[0].days || cards[0].weeks || cards[0].locked || (cards[0].classroomids || []).some(Boolean)) {
            throw new Error('Novo atendimento ' + item.lessonId + ' não tem a aula e o cartão esperados.');
          }
          item.lessonAfter = lesson;
          item.cardBefore = cards[0];
        }
        const cardRows = saved.map(function (item) { return { id: item.cardBefore.id, ...item.card }; });
        await send({ op: 'update', data: { table: 'cards', rows: cardRows } });
        const placed = await fetchTables({ cards: ATTENDANCE_FIELDS.cards });
        let chunkOk = true;
        for (const item of saved) {
          const card = placed.cards.find(function (row) { return row.id === item.cardBefore.id && row.lessonid === item.lessonId; });
          const verifyOk = verifiedAttendanceCard(card, item.card);
          if (verifyOk) item.cardAfter = card;
          else chunkOk = false;
          S.audit.push({ at: new Date().toISOString(), action: 'attendance-create', ...target, subjectId: subjectId,
            lessonId: item.lessonId, cardIds: [item.cardBefore.id], before: null,
            after: { lesson: item.lessonAfter, card: card || null }, verifyOk: verifyOk });
        }
        if (!chunkOk) throw new Error('A conferência falhou para um ou mais cartões de atendimento.');
      }

      const now = await fetchTables(ATTENDANCE_FIELDS);
      assertAttendanceDocument(now, target);
      for (const item of backup.items) {
        const lesson = now.lessons.find(function (row) { return row.id === item.lessonId; });
        const cards = now.cards.filter(function (row) { return row.lessonid === item.lessonId; });
        if (!verifiedAttendanceLesson(lesson, item.lesson) || cards.length !== 1 ||
            cards[0].id !== item.cardBefore.id || !verifiedAttendanceCard(cards[0], item.card)) {
          throw new Error('O atendimento ' + item.lessonId + ' mudou antes da conferência final.');
        }
      }
      for (const item of backup.removals) {
        const lesson = now.lessons.find(function (row) { return row.id === item.lessonId; });
        const cards = now.cards.filter(function (row) { return row.lessonid === item.lessonId; });
        const unchanged = item.removeLesson
          ? !lesson && !cards.length
          : !!lesson && JSON.stringify(lesson.teacherids) === JSON.stringify(item.teacherIdsAfter) &&
            sameAttendanceLessonCore(lesson, item.lessonBefore);
        if (!unchanged) throw new Error('O atendimento ' + item.lessonId + ' mudou antes da conferência final.');
      }
      backup.incomplete = false;
      S.attendanceData = now;
      S.attendancePlan = buildAttendancePlan(now, S.attendanceInput);
      const createdCount = backup.items.length, removedCount = attendanceRemovalSlots(backup.removals);
      S.message = { kind: 'ok', text: [
        createdCount ? createdCount + ' atendimento(s) alocado(s)' : '',
        removedCount ? removedCount + ' atendimento(s) removido(s)' : ''
      ].filter(Boolean).join(' e ') + ' e conferido(s) no EduPage.' };
    } catch (e) {
      if (backup) {
        S.audit.push({ at: new Date().toISOString(), action: 'attendance-sync', ...target, after: backup, verifyOk: false, error: e.message });
        downloadJson('audit-atendimentos-progress-' + fileStamp() + '.json', backup);
      }
      S.message = { kind: 'error', text: 'Atendimentos: ' + e.message + (backup ? ' Consulte o relatório ou use Desfazer para as alterações identificadas.' : '') };
    } finally {
      S.busy = false;
      render();
    }
  }

  /** Restore the card placements of a lesson re-created by undo. */
  async function restoreAttendanceCards(item, lessonId) {
    const now = await fetchTables({ lessons: ATTENDANCE_FIELDS.lessons, cards: ATTENDANCE_FIELDS.cards });
    const cards = now.cards.filter(function (row) { return row.lessonid === lessonId; });
    if (cards.length < item.cardsBefore.length) throw new Error('O atendimento restaurado não tem todos os cartões.');
    await send({ op: 'update', data: { table: 'cards', rows: item.cardsBefore.map(function (card, index) {
      return { id: cards[index].id, ...attendanceCardRow(card) };
    }) } });
  }

  /** Undo one lesson deletion; the new lesson id stays in the backup so a retry does not duplicate it. */
  async function restoreAttendanceRemovedLesson(item) {
    let now = await fetchTables(ATTENDANCE_FIELDS);
    if (item.restoredId) {
      const restored = now.lessons.find(function (row) { return row.id === item.restoredId; });
      if (!restored || !sameAttendanceLessonCore(restored, item.lessonBefore)) {
        throw new Error('O atendimento ' + item.lessonId + ' mudou antes de desfazer.');
      }
    } else {
      const original = now.lessons.find(function (row) { return row.id === item.lessonId; });
      if (original) {
        if (!sameAttendanceLessonCore(original, item.lessonBefore)) {
          throw new Error('O atendimento ' + item.lessonId + ' mudou antes de desfazer.');
        }
        return;
      }
      const response = await send({ op: 'add', data: { table: 'lessons', rows: [attendanceLessonRow(item.lessonBefore)] } });
      const ids = response.r?.data;
      const id = Array.isArray(ids) && ids[0];
      if (!Array.isArray(ids) || ids.length !== 1 || typeof id !== 'string' || !id ||
          now.lessons.some(function (row) { return row.id === id; })) {
        throw new Error('O EduPage não devolveu um novo ID ao restaurar o atendimento.');
      }
      item.restoredId = id;
      now = await fetchTables(ATTENDANCE_FIELDS);
      const created = now.lessons.find(function (row) { return row.id === id; });
      if (!created || !sameAttendanceLessonCore(created, item.lessonBefore)) {
        throw new Error('O atendimento restaurado não confere com o backup.');
      }
    }
    await restoreAttendanceCards(item, item.restoredId);
  }

  /** Undo one teacher removal, skipping a lesson that already has the teacher back. */
  async function restoreAttendanceRemovedTeacher(item) {
    let now = await fetchTables(ATTENDANCE_FIELDS);
    const lesson = now.lessons.find(function (row) { return row.id === item.lessonId; });
    if (!lesson) throw new Error('O atendimento ' + item.lessonId + ' não existe mais.');
    if (JSON.stringify(lesson.teacherids) === JSON.stringify(item.teacherIdsBefore)) {
      if (!sameAttendanceLessonCore(lesson, item.lessonBefore)) {
        throw new Error('O atendimento ' + item.lessonId + ' mudou antes de desfazer.');
      }
      return;
    }
    if (JSON.stringify(lesson.teacherids) !== JSON.stringify(item.teacherIdsAfter) ||
        !sameAttendanceLessonCore(lesson, item.lessonBefore)) {
      throw new Error('O atendimento ' + item.lessonId + ' mudou antes de desfazer.');
    }
    await send({ op: 'update', data: { table: 'lessons', rows: [{ id: item.lessonId, teacherids: item.teacherIdsBefore }] } });
    now = await fetchTables(ATTENDANCE_FIELDS);
    const restored = now.lessons.find(function (row) { return row.id === item.lessonId; });
    if (!restored || JSON.stringify(restored.teacherids) !== JSON.stringify(item.teacherIdsBefore) ||
        !sameAttendanceLessonCore(restored, item.lessonBefore)) {
      throw new Error('O atendimento ' + item.lessonId + ' não foi restaurado como esperado.');
    }
  }

  /** Remove only the still-identical rows created in the approved attendance batch. */
  async function undoAttendance(approvedBackup) {
    const backup = S.attendanceBackup;
    if (!backup || backup !== approvedBackup || S.busy) return;
    S.busy = true;
    S.message = null;
    render();
    try {
      const fields = { ...ATTENDANCE_FIELDS, cardrelationships: ['id', 'subjectids'] };
      const fresh = await fetchTables(fields);
      assertAttendanceDocument(fresh, backup);
      const removable = backup.items.filter(function (item) {
        const lesson = fresh.lessons.find(function (row) { return row.id === item.lessonId; });
        const cards = fresh.cards.filter(function (row) { return row.lessonid === item.lessonId; });
        if (!lesson && !cards.length) return false;
        const card = cards[0];
        const sameLesson = item.lessonAfter ? JSON.stringify(lesson) === JSON.stringify(item.lessonAfter) : verifiedAttendanceLesson(lesson, item.lesson);
        const sameCard = card && (item.cardAfter ? JSON.stringify(card) === JSON.stringify(item.cardAfter)
          : item.cardBefore ? card.id === item.cardBefore.id &&
            (JSON.stringify(card) === JSON.stringify(item.cardBefore) || verifiedAttendanceCard(card, item.card))
          : !Number(card.period) && !card.days && !card.weeks && !card.locked && !(card.classroomids || []).some(Boolean));
        if (!sameLesson || cards.length !== 1 || !sameCard) {
          throw new Error('O atendimento ' + item.lessonId + ' foi alterado. Revise-o no EduPage antes de desfazer.');
        }
        return true;
      }).map(function (item) { return item.lessonId; });
      for (let index = 0; index < removable.length; index += CHUNK) {
        await send({ op: 'remove', data: { table: 'lessons', ids: removable.slice(index, index + CHUNK) } });
      }
      let now = await fetchTables(fields);
      const undone = new Set(backup.items.map(function (item) { return item.lessonId; }));
      if (now.lessons.some(function (l) { return undone.has(l.id); }) || now.cards.some(function (c) { return undone.has(c.lessonid); })) {
        throw new Error('Ainda há aulas ou cartões do lote no EduPage.');
      }

      for (const item of backup.removals || []) {
        if (item.removeLesson) await restoreAttendanceRemovedLesson(item);
        else await restoreAttendanceRemovedTeacher(item);
      }
      if ((backup.removals || []).length) {
        now = await fetchTables(fields);
        assertAttendanceDocument(now, backup);
        if (now.lessons.some(function (l) { return undone.has(l.id); }) || now.cards.some(function (c) { return undone.has(c.lessonid); })) {
          throw new Error('Ainda há aulas ou cartões do lote no EduPage.');
        }
        for (const item of backup.removals) {
          const lesson = now.lessons.find(function (row) {
            return row.id === (item.removeLesson ? item.restoredId : item.lessonId);
          });
          const cards = item.removeLesson
            ? now.cards.filter(function (row) { return row.lessonid === item.restoredId; }) : [];
          const restored = item.removeLesson
            ? !!lesson && sameAttendanceLessonCore(lesson, item.lessonBefore) &&
              JSON.stringify(cards.map(attendanceCardState).sort()) === JSON.stringify(item.cardsBefore.map(attendanceCardState).sort())
            : !!lesson && JSON.stringify(lesson.teacherids) === JSON.stringify(item.teacherIdsBefore) &&
              sameAttendanceLessonCore(lesson, item.lessonBefore);
          if (!restored) throw new Error('O atendimento ' + item.lessonId + ' não foi restaurado como esperado.');
        }
      }

      let keptSubject = false;
      if (backup.createdSubject) {
        const id = backup.createdSubject.id;
        const row = now.subjects.find(function (subject) { return subject.id === id; });
        if (row) {
          const changed = ![backup.createdSubject.beforeUpdate, backup.createdSubject.after].some(function (snapshot) {
            return snapshot && JSON.stringify(row) === JSON.stringify(snapshot);
          });
          const used = now.lessons.some(function (lesson) { return lesson.subjectid === id; }) ||
            !now.cardrelationships || now.cardrelationships.some(function (relation) { return (relation.subjectids || []).includes(id); });
          if (backup.uncertain || changed || used) keptSubject = true;
          else {
            await send({ op: 'remove', data: { table: 'subjects', ids: [id] } });
            now = await fetchTables(fields);
            if (now.subjects.some(function (subject) { return subject.id === id; })) throw new Error('A disciplina de atendimento ainda existe.');
          }
        }
      }

      const restoredCount = attendanceRemovalSlots(backup.removals);
      const undoneCount = backup.items.length;
      const done = [];
      if (undoneCount) done.push(undoneCount + ' criação(ões) removida(s)');
      if (restoredCount) done.push(restoredCount + ' atendimento(s) restaurado(s)');
      S.audit.push({ at: new Date().toISOString(), action: 'attendance-undo', ttgpid: backup.ttgpid, doc: backup.doc,
        before: backup, after: { lessonIds: [], restored: (backup.removals || []).map(function (item) {
          return { lessonId: item.lessonId, restoredId: item.restoredId || null };
        }), keptSubject: keptSubject }, verifyOk: !backup.uncertain });
      S.attendanceData = now;
      S.attendancePlan = buildAttendancePlan(now, S.attendanceInput);
      S.attendanceBackup = null;
      S.message = { kind: backup.uncertain ? 'error' : 'ok',
        text: 'Lote desfeito: ' + (done.join(' e ') || 'nenhuma alteração identificada') + '.' +
          (keptSubject ? ' A disciplina foi preservada.' : '') +
          (backup.uncertain ? ' Confira no EduPage a etapa sem resposta completa antes de repetir o lote.' : '') };
    } catch (e) {
      S.message = { kind: 'error', text: 'Desfazer atendimentos: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  // ---------------------------------------------------------------- reuniões (docente, ensino)

  /**
   * Weekly meetings: each is one subject without class and one lesson whose single card is
   * placed and locked at a fixed time and room.
   *  - docente: teachers = every teacher, minus those who answered "Não" (F/K/P); no answer,
   *    blank or a rule without the question (Capacitação) keeps the meeting.
   *  - ensino: teachers = the management team, ticked by the operator in the panel (saved per
   *    timetable; defaults to the teachers already in the lesson).
   */
  const MEETINGS = {
    docente: { subject: 'Reunião Docente', short: 'RD', room: { name: 'Auditório' }, day: 2, dayLabel: 'quarta', startShort: 'T5', duration: 2, source: 'form' },
    ensino: { subject: 'Reunião de Ensino', short: 'RE', room: { short: 'S05' }, day: 1, dayLabel: 'terça', startShort: 'M5', duration: 2, source: 'manual' }
  };

  /** Day bitmask (0 = Monday): 2 -> "00100". */
  function dayMask(day) { return '00000'.split('').map(function (c, i) { return i === day ? '1' : '0'; }).join(''); }

  /** True when a teacher's timeoff blocks any of the given period numbers on that day. */
  function timeoffBlocks(timeoff, day, periods) {
    // Grid [[[mon, tue, wed, thu, fri]]]; "fully available" is [[["1"]]] (one cell for everything).
    const days = Array.isArray(timeoff) && Array.isArray(timeoff[0]) && Array.isArray(timeoff[0][0]) ? timeoff[0][0] : null;
    if (!days || !days.length) return false;
    const str = String(days.length === 1 ? days[0] : days[day] == null ? '' : days[day]);
    if (str.length === 1) return str === '0';
    return periods.some(function (p) { return str.charAt(p) === '0'; });
  }

  /** localStorage key of the manually ticked teachers of a meeting (per timetable name). */
  function meetingPickKey(kind) { return scopedKey('edu-tools-meeting-' + kind + '-' + (S.docName || S.ttgpid)); }

  /** Saved manual selection (teacher ids) or null. Never throws. */
  function loadMeetingPick(kind) {
    try { const v = JSON.parse(localStorage.getItem(meetingPickKey(kind)) || 'null'); return Array.isArray(v) ? v : null; } catch (e) { return null; }
  }

  /** Persist the manual selection. Never throws. */
  function saveMeetingPick(kind, ids) {
    try { localStorage.setItem(meetingPickKey(kind), JSON.stringify(ids)); } catch (e) { /* ignore */ }
  }

  /** Read everything the meeting plans need (one fetch for both meetings). */
  async function fetchMeetingData() {
    return fetchTables({
      subjects: ['id', 'name', 'short'],
      classrooms: ['id', 'name', 'short'],
      periods: ['id', 'period', 'short', 'starttime', 'endtime'],
      teachers: ['id', 'short', 'name', 'firstname', 'lastname', 'timeoff'],
      lessons: LESSON_FIELDS,
      cards: ['id', 'lessonid', 'period', 'days', 'weeks', 'classroomids', 'locked']
    });
  }

  /** Re-read EduPage and rebuild both meeting plans (read-only). */
  async function planMeetings() {
    S.busy = true;
    render();
    try {
      S.meetingData = await fetchMeetingData();
      Object.keys(MEETINGS).forEach(function (kind) { S.meetingPlans[kind] = buildMeetingPlan(kind, S.meetingData); });
      S.message = null;
    } catch (e) {
      S.message = { kind: 'error', text: 'Erro ao planejar as reuniões: ' + e.message };
    } finally {
      S.busy = false;
      render();
    }
  }

  /**
   * Plan one meeting from fetched data: subject/lesson/card to create or fix and the teacher diff.
   * Pure apart from reading the form (S.prefsCsv) and the saved manual selection.
   */
  function buildMeetingPlan(kind, t) {
    const M = MEETINGS[kind];
    const issues = [], info = [];
    const teachers = t.teachers || [];
    const shortOf = {};
    teachers.forEach(function (x) { shortOf[x.id] = x.short || x.name; });

    // Room: by abbreviation, or by name without the "Bloco - " prefix.
    const rooms = (t.classrooms || []).filter(function (c) {
      return M.room.short ? normalizeText(c.short) === normalizeText(M.room.short)
        : matchKey(String(c.name).replace(/^.* - /, '')) === matchKey(M.room.name);
    });
    const roomLabel = M.room.short || M.room.name;
    if (rooms.length !== 1) issues.push(rooms.length ? 'Mais de uma sala "' + roomLabel + '": ' + rooms.map(function (c) { return c.name; }).join(', ') : 'Sala "' + roomLabel + '" não existe no EduPage (Cadastros → Salas).');
    const room = rooms.length === 1 ? rooms[0] : null;

    // Consecutive periods from the start one.
    const periods = (t.periods || []).slice().sort(function (a, b) { return Number(a.period) - Number(b.period); });
    const startIdx = periods.findIndex(function (p) { return p.short === M.startShort; });
    const span = startIdx === -1 ? [] : periods.slice(startIdx, startIdx + M.duration);
    if (span.length !== M.duration) issues.push('Períodos ' + M.startShort + '… não encontrados no EduPage.');
    const startPeriod = span.length ? String(span[0].period) : null;
    const spanLabel = span.map(function (p) { return p.short; }).join('–') + (span.length ? ' (' + span[0].starttime + '–' + span[span.length - 1].endtime + ')' : '');
    const periodNumbers = span.map(function (p) { return Number(p.period); });
    if (periodNumbers.some(function (p) { return !Number.isInteger(p) || p < 1 || p > 18; })) {
      issues.push('Períodos fora da grade de tempo livre do EduPage.');
    }
    // A new meeting subject is available only during its two scheduled periods.
    const subjectTimeoff = [[Array.from({ length: 5 }, function (_, day) {
      return Array.from({ length: 19 }, function (_, period) {
        return day === M.day && periodNumbers.includes(period) ? '1' : '0';
      }).join('');
    })]];

    // Subject, lesson, card.
    const subjects = (t.subjects || []).filter(function (x) { return matchKey(x.name) === matchKey(M.subject); });
    if (subjects.length > 1) issues.push('Mais de uma disciplina "' + M.subject + '" no EduPage.');
    const subject = subjects.length === 1 ? subjects[0] : null;
    let short = M.short;
    if (!subject && (t.subjects || []).some(function (x) { return normalizeText(x.short) === normalizeText(short); })) short = M.short + '-Reun';
    const lessons = subject ? (t.lessons || []).filter(function (l) { return l.subjectid === subject.id; }) : [];
    if (lessons.length > 1) issues.push('A disciplina "' + M.subject + '" tem ' + lessons.length + ' aulas — deixe só uma.');
    const lesson = lessons.length === 1 ? lessons[0] : null;
    const cards = lesson ? (t.cards || []).filter(function (c) { return c.lessonid === lesson.id; }) : [];
    if (lesson && cards.length !== 1) issues.push('A aula de "' + M.subject + '" tem ' + cards.length + ' cartões (esperado 1).');
    const card = cards.length === 1 ? cards[0] : null;

    // Teachers.
    let wanted = [];
    const notCounted = [];
    if (M.source === 'form') {
      if (!S.prefsCsv) issues.push('Carregue o CSV do formulário de preferências.');
      else {
        const latest = {};
        S.prefsCsv.answers.forEach(function (a) {
          const m = matchTeacher(a.name, a.email, teachers);
          if (!m.teacher) { if (a.meetingNo) issues.push(a.name + ' (linha ' + a.line + '): respondeu Não, mas o professor ' + m.how + ' no EduPage — não dá para tirá-lo.'); return; }
          const prev = latest[m.teacher.id];
          if (!prev || formTime(a.at) >= formTime(prev.at)) latest[m.teacher.id] = a;
        });
        // Default: every teacher has the meeting; only an explicit "Não" removes it.
        teachers.forEach(function (x) {
          if (latest[x.id] && latest[x.id].meetingNo) notCounted.push(shortOf[x.id]);
          else wanted.push(x.id);
        });
      }
    } else {
      const saved = loadMeetingPick(kind);
      const known = {};
      teachers.forEach(function (x) { known[x.id] = true; });
      wanted = (saved || (lesson ? lesson.teacherids : []) || []).filter(function (id) { return id && known[id]; });
      if (!wanted.length) issues.push('Marque os professores da gestão.');
    }
    wanted.sort(function (a, b) { return String(shortOf[a]).localeCompare(String(shortOf[b])); });
    wanted.forEach(function (id) {
      const tch = teachers.find(function (x) { return x.id === id; });
      if (tch && timeoffBlocks(tch.timeoff, M.day, periodNumbers)) {
        info.push(shortOf[id] + ': o tempo livre bloqueia ' + M.dayLabel + ' ' + spanLabel + ' — o cartão travado vai conflitar.');
      }
    });

    // Diff.
    const sameIds = function (a, b) { return (a || []).filter(Boolean).slice().sort().join(',') === (b || []).filter(Boolean).slice().sort().join(','); };
    const poolWanted = room ? [[room.id]] : null;
    const wantCard = room && startPeriod ? { period: startPeriod, days: dayMask(M.day), weeks: '1', classroomids: [room.id], locked: true } : null;
    const changes = [];
    if (!subject) changes.push('criar a disciplina "' + M.subject + '" (' + short + ') com tempo livre só em ' + M.dayLabel + ' ' + spanLabel);
    if (!lesson) changes.push('criar a aula (sem turma, ' + M.duration + ' períodos, ' + wanted.length + ' professores)');
    const lessonPatch = {};
    if (lesson) {
      if (!sameIds(lesson.teacherids, wanted)) lessonPatch.teacherids = wanted;
      if (lesson.durationperiods !== M.duration) lessonPatch.durationperiods = M.duration;
      if (poolWanted && JSON.stringify(lesson.metaclassroomidss) !== JSON.stringify(poolWanted)) lessonPatch.metaclassroomidss = poolWanted;
      if ((lesson.classids || []).filter(Boolean).length) info.push('A aula existente tem turma(s); não alterei.');
    }
    const added = wanted.filter(function (id) { return !lesson || (lesson.teacherids || []).indexOf(id) === -1; }).map(function (id) { return shortOf[id]; });
    const removed = lesson ? (lesson.teacherids || []).filter(function (id) { return id && wanted.indexOf(id) === -1; }).map(function (id) { return shortOf[id] || id; }) : [];
    if (lesson && lessonPatch.teacherids) changes.push('professores: +' + added.length + ' / −' + removed.length);
    if (lessonPatch.durationperiods) changes.push('duração → ' + M.duration);
    if (lessonPatch.metaclassroomidss) changes.push('sala → ' + (room && room.name));
    const cardOk = !!(card && wantCard && card.period === wantCard.period && card.days === wantCard.days &&
      JSON.stringify(card.classroomids) === JSON.stringify(wantCard.classroomids) && card.locked === true);
    if (!lesson || !cardOk) changes.push('cartão em ' + M.dayLabel + ' ' + spanLabel + ', ' + (room ? room.name : '?') + ', travado');

    return {
      kind: kind, subject: subject, short: short, subjectTimeoff: subjectTimeoff, lesson: lesson, card: card, room: room, spanLabel: spanLabel,
      wanted: wanted, wantedNames: wanted.map(function (id) { return shortOf[id]; }), added: added, removed: removed,
      notCounted: notCounted, lessonPatch: lessonPatch, wantCard: wantCard, cardOk: cardOk,
      teachers: teachers.map(function (x) { return { id: x.id, short: shortOf[x.id] }; }).sort(function (a, b) { return String(a.short).localeCompare(String(b.short)); }),
      changes: changes, issues: issues, info: info,
      blocked: issues.length > 0 || !wantCard || (lesson && !card)
    };
  }

  /** Toggle a teacher in a manually picked meeting; saved per timetable, plan rebuilt locally. */
  function toggleMeetingTeacher(kind, id, on) {
    const p = S.meetingPlans[kind];
    if (!p || !S.meetingData) return;
    const ids = p.wanted.filter(function (x) { return x !== id; });
    if (on) ids.push(id);
    saveMeetingPick(kind, ids);
    S.meetingPlans[kind] = buildMeetingPlan(kind, S.meetingData);
    render();
  }

  /**
   * Confirmed: create the subject (if missing) and the lesson (if missing) or update it, then
   * place + lock its card; back up the before-state, verify by re-read, keep undo.
   */
  async function applyMeeting(kind) {
    const M = MEETINGS[kind];
    const p = S.meetingPlans[kind];
    S.busy = true;
    S.message = { kind: 'info', text: 'Gravando "' + M.subject + '"…' };
    render();
    const backup = { at: new Date().toISOString(), ttgpid: S.ttgpid, doc: S.docName, meeting: kind,
      createdSubject: null, createdLesson: null,
      lesson: p.lesson ? JSON.parse(JSON.stringify(p.lesson)) : null, card: p.card ? JSON.parse(JSON.stringify(p.card)) : null };
    S.meetingBackups[kind] = backup;
    try {
      let subjectId = p.subject && p.subject.id;
      if (!subjectId) {
        const j = await send({ op: 'add', data: { table: 'subjects', rows: [{ name: M.subject, short: p.short, timeoff: p.subjectTimeoff }] } });
        subjectId = j.r && j.r.data && j.r.data[0];
        if (!subjectId) throw new Error('o EduPage não devolveu o id da disciplina');
        backup.createdSubject = subjectId;
        await send({ op: 'update', data: { table: 'subjects', rows: [{ id: subjectId, constraints: { distributionlevel: SUBJECT_DISTRIBUTION } }] } });
        const subjects = (await fetchTables({ subjects: ['id', 'timeoff'] })).subjects || [];
        const created = subjects.find(function (x) { return x.id === subjectId; });
        if (!created || JSON.stringify(created.timeoff) !== JSON.stringify(p.subjectTimeoff)) {
          throw new Error('o tempo livre da disciplina criada não confere');
        }
      }
      let lessonId = p.lesson && p.lesson.id;
      if (!lessonId) {
        const j = await send({ op: 'add', data: { table: 'lessons', rows: [{ subjectid: subjectId, teacherids: p.wanted, classids: [], groupids: [],
          count: 1, durationperiods: M.duration, metaclassroomidss: [[p.room.id]] }] } });
        lessonId = j.r && j.r.data && j.r.data[0];
        if (!lessonId) throw new Error('o EduPage não devolveu o id da aula');
        backup.createdLesson = lessonId;
      } else if (Object.keys(p.lessonPatch).length) {
        await send({ op: 'update', data: { table: 'lessons', rows: [Object.assign({ id: lessonId }, p.lessonPatch)] } });
      }
      const cards = ((await fetchTables({ cards: ['id', 'lessonid'] })).cards || []).filter(function (c) { return c.lessonid === lessonId; });
      if (cards.length !== 1) throw new Error('a aula ficou com ' + cards.length + ' cartões');
      await send({ op: 'update', data: { table: 'cards', rows: [Object.assign({ id: cards[0].id }, p.wantCard)] } });
      downloadJson('audit-meeting-' + kind + '-before-' + fileStamp() + '.json', backup);

      const now = await fetchTables({ lessons: LESSON_FIELDS, cards: ['id', 'lessonid', 'period', 'days', 'weeks', 'classroomids', 'locked'] });
      const l = (now.lessons || []).find(function (x) { return x.id === lessonId; });
      const c = (now.cards || []).find(function (x) { return x.lessonid === lessonId; });
      const sameIds = function (a, b) { return (a || []).filter(Boolean).slice().sort().join(',') === (b || []).filter(Boolean).slice().sort().join(','); };
      const ok = !!l && !!c && l.subjectid === subjectId && sameIds(l.teacherids, p.wanted) && l.durationperiods === M.duration &&
        JSON.stringify(l.metaclassroomidss) === JSON.stringify([[p.room.id]]) && c.period === p.wantCard.period &&
        c.days === p.wantCard.days && JSON.stringify(c.classroomids) === JSON.stringify(p.wantCard.classroomids) && c.locked === true;
      S.audit.push({ at: new Date().toISOString(), action: 'meeting-' + kind, ttgpid: S.ttgpid, doc: S.docName, subjectId: subjectId,
        lessonId: lessonId, teachers: p.wantedNames, before: { lesson: backup.lesson, card: backup.card },
        after: { lesson: l || null, card: c || null, subjectTimeoff: backup.createdSubject ? p.subjectTimeoff : null }, verifyOk: ok });
      S.message = ok
        ? { kind: 'ok', text: 'Pronto: "' + M.subject + '" com ' + p.wanted.length + ' professor(es), ' + M.dayLabel + ' ' + p.spanLabel + ', ' + p.room.name + ', travada. Conferida relendo do EduPage.' }
        : { kind: 'error', text: 'Gravado, mas a conferência falhou. Use "Desfazer" ou me envie o relatório.' };
    } catch (e) {
      S.message = { kind: 'error', text: 'Parou com erro: ' + e.message + '. Use "Desfazer".' };
    }
    const msg = S.message;
    await planMeetings();
    S.message = msg;
    render();
  }

  /** Confirmed: remove what was created, or restore the previous lesson and card. */
  async function undoMeeting(kind) {
    const b = S.meetingBackups[kind];
    S.busy = true;
    render();
    try {
      if (b.createdLesson) await send({ op: 'remove', data: { table: 'lessons', ids: [b.createdLesson] } });
      else if (b.lesson) {
        await send({ op: 'update', data: { table: 'lessons', rows: [{ id: b.lesson.id, teacherids: b.lesson.teacherids,
          durationperiods: b.lesson.durationperiods, metaclassroomidss: b.lesson.metaclassroomidss }] } });
        if (b.card) await send({ op: 'update', data: { table: 'cards', rows: [{ id: b.card.id, period: b.card.period, days: b.card.days,
          weeks: b.card.weeks, classroomids: b.card.classroomids, locked: b.card.locked }] } });
      }
      if (b.createdSubject) {
        const used = ((await fetchTables({ lessons: ['id', 'subjectid'] })).lessons || []).filter(function (l) { return l.subjectid === b.createdSubject; });
        if (!used.length) await send({ op: 'remove', data: { table: 'subjects', ids: [b.createdSubject] } });
      }
      S.audit.push({ at: new Date().toISOString(), action: 'undo-meeting-' + kind, ttgpid: S.ttgpid, doc: S.docName, backup: b });
      S.meetingBackups[kind] = null;
      S.message = { kind: 'ok', text: 'Desfeito: "' + MEETINGS[kind].subject + '" como antes.' };
    } catch (e) {
      S.message = { kind: 'error', text: 'Desfazer parou com erro: ' + e.message };
    }
    const msg = S.message;
    await planMeetings();
    S.message = msg;
    render();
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
    return { tool: 'edupage-tools', version: VERSION, ttgpid: S.ttgpid, doc: S.docName, audit: S.audit, backup: S.backup,
      manualMap: S.manualMap, attendanceBackup: S.attendanceBackup };
  }

  // ---------------------------------------------------------------- UI

  const UI = {};

  /** Tabs, in workflow order. `group` puts them under one of TAB_GROUPS (two-level nav). */
  const TABS = [
    { id: 'teachers', label: 'Disponibilidade', group: 'profs' },
    { id: 'prefs', label: 'Preferências', group: 'profs' },
    { id: 'bulkTimeoff', label: 'Tempo livre em lote', group: 'profs' },
    { id: 'subjects', label: 'Disciplinas', group: 'cad' },
    { id: 'rooms', label: 'Salas', group: 'cad' },
    { id: 'subjectRooms', label: 'Salas × Disciplinas', group: 'cad' },
    { id: 'lessons', label: 'Criar aulas', group: 'aulas' },
    { id: 'meetings', label: 'Reuniões', group: 'aulas' },
    { id: 'attendance', label: 'Atendimentos', group: 'aulas' },
    { id: 'prev', label: 'Horário anterior', group: 'aulas' }
  ];

  /** Top-level groups of the nav; the second row shows only the tabs of the open group. */
  const TAB_GROUPS = [
    { id: 'profs', label: 'Professores' },
    { id: 'cad', label: 'Cadastros' },
    { id: 'aulas', label: 'Aulas' }
  ];

  /** Panel stylesheet. One accent (blue) for actions, amber only for writes, muted everything else. */
  const CSS = [
    ':host{all:initial}',
    '*{box-sizing:border-box}',
    '.panel{position:fixed;right:16px;bottom:16px;width:480px;max-height:82vh;display:flex;flex-direction:column;',
    'background:#0f1117;color:#e5e7eb;border:1px solid #273449;border-radius:14px;z-index:2147483646;',
    'font:12.5px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 16px 48px rgba(0,0,0,.5);overflow:hidden}',
    ':host([hidden]){display:none}',
    '.panel.side-panel{inset:0;width:auto;max-height:none;border:0;border-radius:0;box-shadow:none}',
    '.side-panel .hdr{cursor:default}',
    '.side-panel .doc{max-width:none;min-width:0}',
    '.side-panel .grp{padding-inline:3px}',
    '.side-panel .subtabs{gap:0 12px;flex-wrap:wrap;overflow:visible}',
    '.hdr{display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:move;border-bottom:1px solid #1f2937}',
    '.title{font-weight:650;font-size:13px;color:#f8fafc}',
    '.doc{font-size:11.5px;color:#93c5fd;background:#0c1a33;border:1px solid #1e3a8a;border-radius:99px;padding:1px 9px;',
    'max-width:190px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.doc.bad{color:#fecaca;background:#450a0a;border-color:#7f1d1d}',
    '.spin{width:12px;height:12px;border:2px solid #334155;border-top-color:#93c5fd;border-radius:50%;animation:s .8s linear infinite;visibility:hidden}',
    '.spin.on{visibility:visible}@keyframes s{to{transform:rotate(360deg)}}',
    '.icon{margin-left:auto;background:none;border:none;color:#9ca3af;font-size:16px;line-height:1;padding:2px 6px;cursor:pointer;border-radius:6px}',
    '.icon:hover{background:#1f2937;color:#e5e7eb}',
    '.tabs{border-bottom:1px solid #1f2937;padding:8px 12px 0}',
    '.groups{display:grid;grid-template-columns:repeat(3,1fr);gap:3px;padding:3px;background:#0b0d13;border:1px solid #1f2937;border-radius:10px}',
    '.grp{background:none;border:none;border-radius:7px;color:#9ca3af;padding:6px 8px;font:inherit;font-size:12px;font-weight:550;cursor:pointer;',
    'display:flex;align-items:center;justify-content:center;gap:6px}',
    '.grp:hover{color:#e5e7eb;background:#131a26}.grp.on{color:#f8fafc;background:#1e293b;box-shadow:inset 0 0 0 1px #334155}',
    '.dot{width:6px;height:6px;border-radius:50%;background:#f59e0b}',
    '.subtabs{display:flex;gap:16px;padding:0 2px;margin-top:6px;overflow-x:auto;scrollbar-width:none}',
    '.tab{flex:0 0 auto;background:none;border:none;border-bottom:2px solid transparent;color:#9ca3af;padding:6px 0 8px;',
    'font:inherit;font-size:12px;cursor:pointer;display:flex;align-items:center;gap:5px;white-space:nowrap}',
    '.tab:hover{color:#e5e7eb}.tab.on{color:#f8fafc;border-bottom-color:#3b82f6}',
    '.grp:focus-visible,.tab:focus-visible{outline:2px solid #3b82f6;outline-offset:1px}',
    '.badge{font-size:10.5px;min-width:17px;padding:0 5px;border-radius:99px;background:#1f2937;color:#cbd5e1;text-align:center}',
    '.badge.warn{background:#78350f;color:#fde68a}.badge.ok{background:#052e16;color:#86efac}',
    '.bulk-search{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}',
    '.bulk-field,.bulk-review{display:grid;gap:5px;min-width:0}',
    '.bulk-field:has(select[multiple]){grid-template-rows:auto 1fr}',
    '.bulk-input{width:100%;min-width:0;border:1px solid #334155;border-radius:6px;background:#0c1421;color:#e5e7eb;padding:5px;font:inherit;color-scheme:dark}',
    '.bulk-input[multiple]{height:132px}',
    '.bulk-input option{padding:3px}',
    '.bulk-input:focus-visible,.bulk-grid input:focus-visible{outline:2px solid #93c5fd;outline-offset:1px}',
    '.bulk-note{color:#9ca3af}.bulk-note.error{color:#fcd34d}.bulk-note:empty{display:none}',
    '.bulk-transfer{display:flex;flex-wrap:wrap;gap:6px}.bulk-transfer button{width:auto}',
    '.bulk-grid{width:100%;border-collapse:collapse;text-align:center}',
    '.bulk-grid th,.bulk-grid td{padding:2px;border-bottom:1px solid #253042}',
    '.bulk-grid tbody th{text-align:left;font-weight:500}',
    '.bulk-grid label{display:inline-flex;align-items:center;gap:3px;cursor:pointer}',
    '.bulk-grid input{width:16px;height:16px;margin:2px;vertical-align:middle;accent-color:#2563eb}',
    '.bulk-review td{white-space:normal;overflow-wrap:anywhere}',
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
    '.callout{display:flex;align-items:center;gap:10px;background:#1c1405;border:1px solid #78350f;border-radius:10px;padding:8px 10px;color:#fde68a;font-size:12px}',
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
    '.overlay{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:2147483647;display:flex;align-items:center;justify-content:center;',
    'font:12.5px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#e5e7eb}',
    '.modal{width:min(820px,94vw);max-height:88vh;display:flex;flex-direction:column;background:#0f1117;border:1px solid #273449;border-radius:14px;box-shadow:0 24px 64px rgba(0,0,0,.6)}',
    '.mh{display:flex;align-items:center;padding:12px 16px;border-bottom:1px solid #1f2937}.mh h3{margin:0;font-size:14px;color:#f8fafc}',
    '.mb{padding:12px 16px;overflow:auto;display:flex;flex-direction:column;gap:10px}',
    '.mb h4{margin:6px 0 0;font-size:12px;color:#93c5fd;font-weight:600}',
    '.mf{display:flex;justify-content:flex-end;gap:8px;padding:10px 16px;border-top:1px solid #1f2937}',
    '.rrow{display:grid;grid-template-columns:1fr 1fr;gap:10px;align-items:center;padding:5px 0;border-bottom:1px solid #161b26}',
    '.rlabel{font-size:12px}.rlabel small{display:block;color:#6b7280}',
    'select{width:100%;background:#0b0d12;color:#e5e7eb;border:1px solid #374151;border-radius:7px;padding:5px;font:inherit;font-size:12px}',
    'select.sugg{border-color:#1d4ed8}',
    '.modal.wide{width:min(1120px,96vw)}',
    '.navchips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;position:sticky;top:-12px;background:#0f1117;padding:6px 0;z-index:1}',
    '.navchips input{flex:1 1 200px;width:auto;max-width:280px;margin-left:auto}',
    '.chipbtn{font:inherit;font-size:11.5px;background:#111827;border:1px solid #273449;border-radius:99px;padding:2px 10px;color:#93c5fd;cursor:pointer}',
    '.chipbtn:hover{border-color:#1d4ed8}',
    '.dsec{display:flex;flex-direction:column;gap:6px;scroll-margin-top:44px}.dsec h4{display:flex;gap:6px;align-items:center}',
    '.dsec table{border:1px solid #1f2937;border-radius:8px}',
    '.blk{font:11px ui-monospace,Menlo,monospace;padding:0 6px;border-radius:4px;background:#1f2937;color:#e5e7eb}',
    '.blk.old{background:#3a2a16;color:#fde68a}.blk.new{background:#0c1a33;color:#bfdbfe}',
    '.seg{display:inline-flex;gap:10px}.seg label{display:inline-flex;gap:4px;align-items:center;cursor:pointer;color:#cbd5e1}',
    '.chk{display:inline-flex;gap:4px;align-items:center;cursor:pointer;color:#cbd5e1}',
    '.seg input{margin:0;accent-color:#b45309}',
    'input[type=search]{width:100%;box-sizing:border-box;background:#0b0d12;color:#e5e7eb;border:1px solid #374151;border-radius:7px;padding:6px 8px;font:inherit;font-size:12px}',
    '.picks{display:grid;grid-template-columns:repeat(3,1fr);gap:2px 8px}.pick{font-size:12px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}'
  ].join('');

  /** Build the panel once in its floating or Chrome side-panel layout. */
  function buildUI() {
    const host = document.createElement('div');
    host.id = 'edu-tools-host';
    if (SIDE_PANEL) host.hidden = true;
    document.documentElement.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<style>' + CSS + '</style>' +
      '<div class="panel' + (SIDE_PANEL ? ' side-panel' : '') + '" id="panel">' +
      '<div class="hdr" id="hdr"><span class="title" title="Ferramentas EduPage v' + VERSION + '">EduPage</span>' +
      '<span class="doc" id="doc"></span><span class="spin" id="spin"></span>' +
      (SIDE_PANEL ? '' : '<button class="icon" data-action="min" title="Minimizar">–</button>') + '</div>' +
      '<div class="tabs" id="tabs"></div>' +
      '<div class="body" id="body"></div>' +
      '<div class="foot" id="foot"></div>' +
      '</div>' +
      // Hidden file inputs, triggered by the visible buttons.
      '<input type="file" id="fileDist" multiple accept=".csv,text/csv,.json,application/json" hidden>' +
      '<input type="file" id="fileRooms" accept=".csv,text/csv" hidden>' +
      '<input type="file" id="fileSubjectRooms" accept=".csv,text/csv" hidden>' +
      '<input type="file" id="filePrefs" accept=".csv,text/csv" hidden>' +
      '<input type="file" id="fileAttendance" accept=".csv,text/csv" hidden>' +
      '<input type="file" id="fileAsc" accept=".xml,text/xml,application/xml" hidden>';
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
    bindFile('fileRooms', function (files) { onRoomFile('rooms', files && files[0]); });
    bindFile('fileSubjectRooms', function (files) { onRoomFile('subjectRooms', files && files[0]); });
    bindFile('filePrefs', function (files) { onPrefsFile(files); });
    bindFile('fileAttendance', function (files) { onAttendanceFile(files && files[0]); });
    bindFile('fileAsc', function (files) { onAscFile(files); });
    shadow.addEventListener('click', function (ev) {
      const btn = ev.target.closest('[data-action]');
      if (btn && !btn.disabled) onAction(btn.getAttribute('data-action'), btn);
    });
    try { S.tab = localStorage.getItem('edu-tools-tab') || 'teachers'; } catch (e) { S.tab = 'teachers'; }
    if (!TABS.some(function (t) { return t.id === S.tab; })) S.tab = 'teachers';
    if (!SIDE_PANEL) makeDraggable();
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
  function ask(kind, text, data) {
    S.confirm = { kind: kind, text: text, data: data };
    return render();
  }

  /** Dispatch panel buttons. */
  function onAction(action, btn) {
    if (action.indexOf('tab:') === 0) {
      S.tab = action.slice(4);
      S.groupTab[TABS.filter(function (t) { return t.id === S.tab; })[0].group] = S.tab;
      try { localStorage.setItem('edu-tools-tab', S.tab); } catch (e) { /* ignore */ }
      return render();
    }
    if (action.indexOf('meeting:') === 0) {
      const kind = action.slice(8);
      const cap = kind.charAt(0).toUpperCase() + kind.slice(1);
      return ask('meeting' + cap, 'Gravar "' + MEETINGS[kind].subject + '" em "' + S.docName + '": ' + S.meetingPlans[kind].changes.join('; ') + '?');
    }
    if (action.indexOf('undoMeeting:') === 0) {
      const kind = action.slice(12);
      const cap = kind.charAt(0).toUpperCase() + kind.slice(1);
      return ask('undoMeeting' + cap, 'Desfazer a última gravação de "' + MEETINGS[kind].subject + '"?');
    }
    if (action.indexOf('mteach:') === 0) {
      const parts = action.split(':');
      return toggleMeetingTeacher(parts[1], parts.slice(2).join(':'), !!btn.checked);
    }
    if (action.indexOf('pick:') === 0) {
      const input = UI.shadow.getElementById(action.slice(5));
      if (input) input.click();
      return null;
    }
    switch (action) {
      case 'planAttendance':
        if (!locked()) return planAttendance();
        return;
      case 'applyAttendance': {
        const p = S.attendancePlan;
        if (locked() || !p || p.blocked || (!p.toCreate.length && !p.removeSlots) || S.attendanceBackup?.incomplete) return;
        const parts = [];
        if (p.toCreate.length) parts.push('criar e alocar ' + p.toCreate.length + ' atendimento(s)');
        if (p.removeSlots) parts.push('remover ' + p.removeSlots + ' atendimento(s)');
        const text = parts.join(' e ');
        return ask('applyAttendance', text.charAt(0).toUpperCase() + text.slice(1) + ' da prévia em "' +
          S.docName + '" (' + S.ttgpid + ')?', p.operations);
      }
      case 'undoAttendance':
        if (locked() || !S.attendanceBackup) return;
        return ask('undoAttendance', 'Desfazer o último lote de atendimentos em "' + S.docName + '"?', S.attendanceBackup);
      case 'min':
        UI.panel.classList.toggle('min');
        return null;
      case 'dismiss':
        S.message = null;
        return render();
      case 'refresh':
        S.message = null;
        return refresh();
      case 'readBulkTimeoff':
        return readBulkTimeoff(false);
      case 'previewBulkTimeoff':
        return readBulkTimeoff(true);
      case 'applyBulkTimeoff': {
        const plan = bulkTimeoff.plan;
        if (locked() || !plan || plan.issues.length || !plan.items.length) return;
        return ask('bulkTimeoff', 'Gravar as alterações da prévia em ' +
          plan.items.length + ' cadastro(s) de "' + S.docName + '" (' + S.ttgpid + ')?', plan.items);
      }
      case 'undoBulkTimeoff': {
        const backup = bulkTimeoff.backup;
        if (locked() || !backup || backup.ttgpid !== S.ttgpid) return;
        return ask('undoBulkTimeoff', 'Restaurar o tempo livre anterior de ' + backup.items.length + ' cadastro(s) de "' +
          backup.doc + '"?', backup.items);
      }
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
          applyAttendance: function (operations) { return withAttendanceLock(applyAttendance, operations); },
          undoAttendance: function (backup) { return withAttendanceLock(undoAttendance, backup); },
          bulkTimeoff: function (items) { return writeBulkTimeoff(items, false); },
          undoBulkTimeoff: function (items) { return writeBulkTimeoff(items, true); },
          createSubjects: applyCreateSubjects, undoSubjects: undoCreateSubjects,
          renameShorts: applyRenameShorts, undoRenameShorts: undoRenameShorts,
          createRooms: applyCreateRooms, undoRooms: undoCreateRooms,
          assignRooms: applySubjectRooms, undoAssignRooms: undoSubjectRooms,
          applyPrefs: applyPreferences, undoPrefs: undoPreferences,
          createLessons: applyCreateLessons, undoLessons: undoCreateLessons,
          lessonRooms: applyLessonRooms, undoLessonRooms: undoLessonRooms,
          prevBlocks: applyPrevBlocks, prevAdds: applyPrevAdds, reblockLessons: applyReblockLessons, undoPrevBlocks: undoPrevBlocks, discardPrevBackup: discardPrevBackup,
          meetingDocente: function () { return applyMeeting('docente'); }, meetingEnsino: function () { return applyMeeting('ensino'); },
          undoMeetingDocente: function () { return undoMeeting('docente'); }, undoMeetingEnsino: function () { return undoMeeting('ensino'); }
        }[pending && pending.kind];
        return run ? run(pending.data) : render();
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
      case 'renameShorts':
        return ask('renameShorts', 'Corrigir ' + S.subjectPlan.toRename.length + ' abreviação(ões) repetida(s) em "' + S.docName + '"? Um backup é baixado antes.');
      case 'undoRenameShorts':
        return ask('undoRenameShorts', 'Restaurar as abreviações de antes?');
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
      case 'planSubjectRooms':
        S.message = null;
        return planSubjectRooms();
      case 'assignRooms':
        return ask('assignRooms', 'Gravar as salas de ' + S.subjectRoomPlan.toUpdate.length + ' disciplina(s) em "' +
          S.docName + '"? As salas atuais delas são substituídas; um backup é baixado antes.');
      case 'undoAssignRooms':
        return ask('undoAssignRooms', 'Restaurar as salas anteriores de ' + S.subjectRoomsBackup.subjects.length + ' disciplina(s)?');
      case 'planPrefs':
        S.message = null;
        return planPreferences();
      case 'applyPrefs': {
        const p = S.prefPlan;
        return ask('applyPrefs', 'Atualizar os professores de ' + p.toUpdate.length + ' relação(ões) e o tempo livre (Regra 3) de ' +
          p.timeoffToUpdate.length + ' professor(es) em "' + S.docName + '"? Um backup é baixado antes.');
      }
      case 'undoPrefs':
        return ask('undoPrefs', 'Restaurar as relações e os tempos livres de antes?');
      case 'prefIssuesCopy':
        return copyText(S.prefPlan ? S.prefPlan.issues.concat(S.prefPlan.info).join('\n') : '', 'Relatório copiado.');
      case 'planLessons':
        S.message = null;
        return planLessons();
      case 'createLessons':
        return ask('createLessons', 'Criar ' + S.lessonPlan.toCreateLessons + ' aula(s) (com cartões não alocados) no horário "' +
          S.docName + '" (' + S.ttgpid + ')? A lista vai num arquivo de auditoria.');
      case 'undoLessons':
        return ask('undoLessons', 'Apagar as ' + S.createdLessons.lessons.length + ' aula(s) criadas agora, com seus cartões?');
      case 'reblockLessons':
        return ask('reblockLessons', 'Ajustar ' + reblockPicked().length + ' aula(s) existente(s) de "' + S.docName + '" (' + S.ttgpid + ') aos blocos planejados (' +
          reblockPicked().map(function (r) { return r.cur + ' ' + r.labels.join('+') + ': ' + r.have + ' → ' + blocksLabel(r.target); }).join('; ') +
          ')? Pode criar ou remover aulas quando os tamanhos mudam. Um backup é baixado antes; "Desfazer trocas" volta.');
      case 'lessonRooms':
        return ask('lessonRooms', 'Gravar a sala simultânea em ' + S.lessonPlan.toUpdateRoomLessons + ' aula(s) existente(s) de "' +
          S.docName + '"? A sala da disciplina continua no 1º espaço; um backup é baixado antes.');
      case 'undoLessonRooms':
        return ask('undoLessonRooms', 'Restaurar as salas de antes em ' + S.lessonRoomsBackup.lessons.length + ' aula(s)?');
      case 'planMeeting':
        S.message = null;
        return planMeetings();
      case 'openLessonResolver':
        return openLessonResolver();
      case 'lessonResolverApply':
        return applyLessonResolver();
      case 'planPrev':
        S.message = null;
        return planPrevious();
      case 'openPrevDashboard':
        return openPrevDashboard();
      case 'prevDashboardSave':
        return savePrevDashboard();
      case 'prevBlocks':
      {
        const sw = prevToSwitch();
        const loads = sw.filter(function (r) { return S.prevPlan.load.indexOf(r) !== -1; });
        return ask('prevBlocks', 'Trocar para o horário anterior ' + sw.length + ' aula(s) de "' + S.docName + '" (' + S.ttgpid + ')' +
          (loads.length ? ', das quais ' + loads.length + ' mudam de carga (' + loads.map(function (r) {
            return r.cur + ' ' + r.labels.join('+') + ': ' + blocksLabel(r.curBlocks) + ' → ' + blocksLabel(r.oldBlocks);
          }).join('; ') + ')' : '') +
          '? Pode criar ou remover aulas quando os tamanhos mudam (3+2 = duas aulas). Um backup é baixado antes.');
      }
      case 'prevAdds': {
        const adds = prevToAdd();
        const news = adds.filter(function (r) { return !r.add.subjectId; }).map(function (r) { return r.add.create.name; })
          .filter(function (n, i, all) { return all.indexOf(n) === i; });
        return ask('prevAdds', 'Adicionar ' + adds.length + ' aula(s) do horário anterior em "' + S.docName + '" (' + S.ttgpid + '), com os blocos, ' +
          'turmas e professores do XML e sem sala?' + (news.length ? ' Cria também ' + news.length + ' disciplina(s): ' + news.join(', ') + '.' : '') +
          ' Um backup é baixado antes.');
      }
      case 'undoPrevBlocks':
        if (prevLast().kind === 'add') {
          return ask('undoPrevBlocks', 'Remover as ' + prevLast().items.length + ' aula(s) adicionada(s) do horário anterior' +
            ((prevLast().createdSubjects || []).length ? ' e as disciplinas criadas junto' : '') + '?' +
            (S.prevBackups.length > 1 ? ' Há ' + S.prevBackups.length + ' registros para desfazer, do mais recente para o mais antigo.' : '') +
            (prevLast().ttgpid !== S.ttgpid ? ' Foi feito com o documento aberto como ttgpid ' + prevLast().ttgpid + ' (agora ' + S.ttgpid + '): confira que é o mesmo horário.' : ''),
            prevLast().id);
        }
        return ask('undoPrevBlocks', 'Voltar os blocos de ' + prevLast().items.length + ' aula(s) para como estavam antes da ' +
          (S.prevBackups.length > 1 ? 'última troca (há ' + S.prevBackups.length + ' trocas para desfazer, da mais recente para a mais antiga)?' : 'troca?') +
          (prevLast().ttgpid !== S.ttgpid ? ' A troca foi feita com o documento aberto como ttgpid ' + prevLast().ttgpid + ' (agora ' + S.ttgpid + '): confira que é o mesmo horário.' : ''),
          prevLast().id);
      case 'discardPrevBackup':
        return ask('discardPrevBackup', 'Descartar o registro de desfazer da troca de ' + prevLast().at + ' (' + prevLast().items.length +
          ' aula(s))? As aulas ficam como estão; o arquivo de backup baixado continua com o estado de antes.' +
          (S.prevBackups.length > 1 ? ' As trocas mais antigas das mesmas aulas podem deixar de poder ser desfeitas.' : ''),
          prevLast().id);
      case 'openBlockResolver':
        return openBlockResolver();
      case 'blockResolverApply':
        return applyBlockResolver();
      case 'lessonIssuesCopy':
        return copyText(S.lessonPlan ? S.lessonPlan.issues.concat(S.lessonPlan.info).join('\n') : '', 'Relatório copiado.');
      case 'openResolver':
        return openResolver();
      case 'resolverClose':
        return closeResolver();
      case 'resolverApply':
        return applyResolver();
      case 'clearManual':
        ensureManualMap();
        S.manualMap = { subjects: {}, rooms: {}, lessons: S.manualMap.lessons || {}, blocks: S.manualMap.blocks || {} };
        saveManualMap();
        return planSubjectRooms();
      case 'issuesCopy':
        return copyText(S.subjectRoomPlan ? S.subjectRoomPlan.issues.join('\n') : '', 'Inconsistências copiadas.');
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
    if (id === 'subjects' && S.subjectPlan) { const n = S.subjectPlan.toCreate.length + S.subjectPlan.toRename.length; return [n || '✓', n ? 'warn' : 'ok']; }
    if (id === 'rooms' && S.roomPlan) { const n = S.roomPlan.toCreate.length; return [n || '✓', n ? 'warn' : 'ok']; }
    if (id === 'prefs' && S.prefPlan) {
      const n = S.prefPlan.toUpdate.length + S.prefPlan.timeoffToUpdate.length;
      return [n || '✓', n ? 'warn' : 'ok'];
    }
    if (id === 'meetings' && Object.keys(S.meetingPlans).length) { const n = Object.keys(S.meetingPlans).filter(function (k) { return S.meetingPlans[k] && S.meetingPlans[k].changes.length; }).length; return [n || '✓', n ? 'warn' : 'ok']; }
    if (id === 'attendance' && S.attendancePlan) {
      const p = S.attendancePlan;
      const n = p.toCreate.length + p.removeSlots;
      return [n || (p.issues.length ? '!' : '✓'), n || p.issues.length ? 'warn' : 'ok'];
    }
    if (id === 'prev' && S.prevPlan) { const n = prevToSwitch().length; return [n || '✓', n ? 'warn' : 'ok']; }
    if (id === 'lessons' && S.lessonPlan) { const n = S.lessonPlan.toCreateLessons + S.lessonPlan.toUpdateRoomLessons + reblockPicked().length; return [n || '✓', n ? 'warn' : 'ok']; }
    if (id === 'subjectRooms' && S.subjectRoomPlan) {
      const p = S.subjectRoomPlan;
      const n = p.toUpdate.length;
      return [n || '✓', n ? 'warn' : 'ok'];
    }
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
    const cur = TABS.filter(function (t) { return t.id === S.tab; })[0];
    const groups = el('div', 'groups');
    groups.setAttribute('role', 'tablist');
    TAB_GROUPS.forEach(function (g) {
      const own = TABS.filter(function (t) { return t.group === g.id; });
      // A group opens on its last used tab (or its first).
      const target = own.filter(function (t) { return t.id === S.groupTab[g.id]; })[0] || own[0];
      const b = el('button', 'grp' + (cur.group === g.id ? ' on' : ''));
      b.type = 'button';
      b.setAttribute('data-action', 'tab:' + target.id);
      b.setAttribute('aria-pressed', String(cur.group === g.id));
      b.appendChild(el('span', null, g.label));
      // Something to do in a tab of another group: a small amber dot.
      if (cur.group !== g.id && own.some(function (t) { const x = tabBadge(t.id); return x && x[1] === 'warn'; })) {
        const d = el('span', 'dot');
        d.title = 'Há pendências neste grupo';
        b.appendChild(d);
      }
      groups.appendChild(b);
    });
    UI.tabs.appendChild(groups);
    const sub = el('div', 'subtabs');
    TABS.filter(function (t) { return t.group === cur.group; }).forEach(function (t) {
      const b = el('button', 'tab' + (S.tab === t.id ? ' on' : ''));
      b.type = 'button';
      b.setAttribute('data-action', 'tab:' + t.id);
      b.appendChild(el('span', null, t.label));
      const badge = tabBadge(t.id);
      if (badge) b.appendChild(el('span', 'badge ' + badge[1], String(badge[0])));
      sub.appendChild(b);
    });
    UI.tabs.appendChild(sub);

    UI.body.innerHTML = '';
    ({ teachers: renderTeachers, bulkTimeoff: renderBulkTimeoff, subjects: renderSubjectsTab, rooms: renderRooms, subjectRooms: renderSubjectRooms, prefs: renderPrefs, lessons: renderLessons, meetings: renderMeetings, attendance: renderAttendance, prev: renderPrevious })[S.tab]();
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
    add(UI.body, el('p', 'lede', 'Deixa todos os professores disponíveis em todos os períodos. Atenção: isso apaga também os turnos da Regra 3 (Professores → Preferências).'));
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
          ['Abreviações repetidas (sem solução automática)', p.duplicateShorts],
          ['Abreviações estendidas para não repetir', p.renamedShorts],
          ['Planilha', S.csv.warnings]
        ]));
      add(UI.body, p.toCreate.length
        ? button('Criar ' + p.toCreate.length + ' disciplina(s)', 'createSubjects', 'primary', locked())
        : el('div', 'done', '✓ Todas as disciplinas já existem'));
      if (p.toRename.length) {
        add(UI.body, button('Corrigir ' + p.toRename.length + ' abreviação(ões) repetida(s)', 'renameShorts',
          p.toCreate.length ? 'secondary' : 'primary', locked()));
      }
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
        S.createdSubjects ? ['Desfazer criação', 'undoSubjects', 'danger', locked()] : null,
        S.renameBackup ? ['Desfazer abreviações', 'undoRenameShorts', 'danger', locked()] : null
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

  /** Tab "Salas × Disciplinas": subject-room CSV -> metaclassroomids. */
  function renderSubjectRooms() {
    add(UI.body, el('p', 'lede', 'Preferenciais → Ótima · Viáveis → Normal · sem linha no CSV → salas comuns.'));
    add(UI.body,
      picker('fileRooms', 'Escolher CSV de salas…', S.roomsCsv ? [shortFile(S.roomsCsv.source) + ' · ' + S.roomsCsv.rooms.length + ' salas'] : []),
      picker('fileSubjectRooms', 'Escolher CSV de salas por disciplina…',
        S.subjectRoomsCsv ? [shortFile(S.subjectRoomsCsv.source) + ' · ' + S.subjectRoomsCsv.rows.length + ' linhas'] : []));
    if (!S.roomsCsv || !S.subjectRoomsCsv) {
      add(UI.body, el('div', 'empty', 'Carregue os dois CSVs ("Alocação Salas de Aula - Salas" e "- Disciplinas").'));
      add(UI.body, S.subjectRoomsBackup ? links([['Desfazer salas', 'undoAssignRooms', 'danger', locked()]]) : null);
      return;
    }
    const p = S.subjectRoomPlan;
    if (!p) {
      add(UI.body, button('Comparar com o EduPage', 'planSubjectRooms', 'secondary', locked()));
      return;
    }
    const pending = p.unmatchedRows.length + Object.keys(p.unresolvedRooms).length;
    const show = function (ids) {
      return ids.map(function (x) { return x === NORMAL_MARKER ? '· Normal:' : (p.roomShort[x] || x); }).join(' ');
    };
    add(UI.body, kpis([
      [p.toUpdate.length, 'a gravar', p.toUpdate.length ? 'warn' : 'ok'],
      [p.items.length - p.defaults, 'casadas'],
      [p.defaults, 'salas comuns'],
      [pending, 'pendências', pending ? 'warn' : 'ok']
    ]));
    if (pending) {
      const c = el('div', 'callout');
      c.appendChild(el('span', null, pending + ' linha(s) ou sala(s) sem par. Resolva antes de gravar ou elas ficam de fora.'));
      c.appendChild(button('Resolver…', 'openResolver', 'secondary', locked()));
      add(UI.body, c);
    }
    add(UI.body,
      fold('Plano', p.items.length, function (c) {
        c.appendChild(table(['Disciplina', 'Salas (Ótima · Normal)', ''], p.items.map(function (it) {
          return { cls: it.same ? 'mute' : null, cells: [it.name, show(it.after),
            { node: el('span', 'tag' + (it.same ? '' : ' new'), it.same ? 'igual' : (it.isDefault ? 'comuns' : (it.isJoint ? 'conjunta' : 'nova'))) }] };
        }), ['40%', '46%', '14%']));
      }),
      fold('Inconsistências', p.issues.length, function (c) { c.appendChild(list(p.issues)); }),
      fold('Avisos', (p.info || []).length, function (c) { c.appendChild(list(p.info)); }));
    add(UI.body, p.toUpdate.length
      ? button('Gravar salas de ' + p.toUpdate.length + ' disciplina(s)', 'assignRooms', 'primary', locked())
      : el('div', 'done', '✓ Salas já estão como no CSV'));
    const manualCount = Object.keys(S.manualMap.subjects).length + Object.keys(S.manualMap.rooms).length;
    add(UI.body, links([
      ['Comparar de novo', 'planSubjectRooms', null, locked()],
      p.issues.length ? ['Copiar inconsistências', 'issuesCopy'] : null,
      manualCount ? ['Limpar ' + manualCount + ' casamento(s) manual(is)', 'clearManual', null, locked()] : null,
      S.subjectRoomsBackup ? ['Desfazer salas', 'undoAssignRooms', 'danger', locked()] : null
    ]));
  }

  /** Tab "Preferências": preferences form → relation members + Regra 3 timeoff. */
  function renderPrefs() {
    add(UI.body, el('p', 'lede', 'Regra 1/2 e dia de preparação → professores das relações · Regra 3 → tempo livre do professor.'));
    const P = S.prefsCsv;
    add(UI.body, picker('filePrefs', 'Escolher CSV do formulário…', P ? ['Formulário · ' + P.answers.length + ' respostas'] : []));
    if (!P) { add(UI.body, el('div', 'empty', 'Respostas do "Formulário para Coleta de Preferências" (CSV do Google Forms).')); return; }
    const p = S.prefPlan;
    if (!p) { add(UI.body, button('Comparar com o EduPage', 'planPrefs', 'secondary', locked())); return; }
    add(UI.body, kpis([
      [p.answered, 'casadas'],
      [p.toUpdate.length, 'relações a alterar', p.toUpdate.length ? 'warn' : 'ok'],
      [p.timeoffToUpdate.length, 'tempos livres (R3)', p.timeoffToUpdate.length ? 'warn' : 'ok'],
      [p.issues.length, 'inconsistências', p.issues.length ? 'warn' : 'ok']
    ]));
    if (p.issues.length) {
      const c = el('div', 'callout');
      c.appendChild(el('span', null, p.issues.length + ' inconsistência(s): professores não encontrados ou respostas incompatíveis. Elas ficam de fora.'));
      add(UI.body, c);
    }
    add(UI.body,
      fold('Inconsistências', p.issues.length, function (c) { c.appendChild(list(p.issues)); }, true),
      fold('Mudanças nas relações', p.toUpdate.length, function (c) {
        c.appendChild(table(['Relação', 'Entram', 'Saem', ''], p.toUpdate.map(function (it) {
          const state = it.disabledBefore === it.disabledAfter ? '' : (it.disabledAfter ? 'desativa' : 'ativa');
          return { cells: [it.note, { text: it.added.join(', ') || '—', cls: 'k' }, it.removed.join(', ') || '—',
            state ? { node: el('span', 'tag' + (it.disabledAfter ? '' : ' new'), state) } : ''] };
        }), ['34%', '28%', '24%', '14%']));
      }),
      fold('Tempo livre — Regra 3', p.timeoffItems.length, function (c) {
        c.appendChild(table(['Professor', 'Turnos indisponíveis', ''], p.timeoffItems.map(function (it) {
          return { cls: it.changed ? null : 'mute', cells: [{ text: it.short, cls: 'k' }, it.shifts,
            { node: el('span', 'tag' + (it.changed ? ' new' : ''), it.changed ? 'muda' : 'igual') }] };
        }), ['30%', '56%', '14%']));
      }),
      fold('Avisos e casamentos aproximados', p.info.length, function (c) { c.appendChild(list(p.info)); }),
      fold('Sem resposta → Regra 1 + Preparação Segunda OU Sexta', p.noAnswer.length, function (c) { c.appendChild(list(p.noAnswer)); }),
      fold('Avisos do arquivo', P.warnings.length, function (c) { c.appendChild(list(P.warnings)); }, true));
    const n = p.toUpdate.length + p.timeoffToUpdate.length;
    add(UI.body, n
      ? button('Aplicar preferências (' + p.toUpdate.length + ' relações · ' + p.timeoffToUpdate.length + ' tempos livres)', 'applyPrefs', 'primary', locked())
      : el('div', 'done', '✓ Relações e tempos livres já estão como no formulário'));
    add(UI.body, links([
      ['Comparar de novo', 'planPrefs', null, locked()],
      (p.issues.length || p.info.length) ? ['Copiar relatório', 'prefIssuesCopy'] : null,
      S.prefBackup ? ['Desfazer', 'undoPrefs', 'danger', locked()] : null
    ]));
  }

  /** Tab "Aulas": distribution rows of this semester -> lessons with one unplaced card. */
  function renderLessons() {
    const sem = docSemester(S.docName);
    add(UI.body, el('p', 'lede', 'Uma aula por disciplina × turma/grupo do ' + (sem ? sem + 'º' : '?') +
      ' semestre: períodos presenciais em blocos (até 3 juntos, mais = metade/metade; ajuste em "Blocos…"), professor do S' + (sem || '?') + ', salas da disciplina + sala simultânea (quando houver). O gerador aloca os cartões.'));
    const chips = !S.csv ? [] : (S.csv.files ? S.csv.files.map(function (f) { return shortFile(f.source) + ' · ' + f.total; })
      : [shortFile(S.csv.source) + ' · ' + S.csv.total]);
    add(UI.body, picker('fileDist', 'Escolher CSVs de distribuição…', chips),
      picker('fileRooms', 'CSV de salas (para as simultâneas)…', S.roomsCsv ? [shortFile(S.roomsCsv.source) + ' · ' + S.roomsCsv.rooms.length + ' salas'] : []),
      picker('fileSubjectRooms', 'CSV de salas por disciplina (simultâneas)…',
        S.subjectRoomsCsv ? [shortFile(S.subjectRoomsCsv.source) + ' · ' + S.subjectRoomsCsv.rows.length + ' linhas'] : []));
    if (!S.csv) {
      add(UI.body, el('div', 'empty', 'Os mesmos CSVs de Cadastros → Disciplinas (carregue todos os cursos juntos, por causa das conjuntas).'));
      add(UI.body, S.createdLessons ? links([['Desfazer criação', 'undoLessons', 'danger', locked()]]) : null);
      return;
    }
    const p = S.lessonPlan;
    if (!p) {
      add(UI.body, el('div', 'empty', S.busy ? 'Comparando com o EduPage…' : 'Crie as disciplinas antes (Cadastros → Disciplinas).'),
        button('Comparar com o EduPage', 'planLessons', 'secondary', locked()));
      add(UI.body, S.createdLessons ? links([['Desfazer criação', 'undoLessons', 'danger', locked()]]) : null);
      return;
    }
    add(UI.body, kpis([
      [p.toCreate.length, 'novas', p.toCreate.length ? 'warn' : 'ok'],
      [p.items.length - p.toCreate.length, 'já existem'],
      [p.issues.length + p.turmaPending, 'pendências', p.issues.length + p.turmaPending ? 'warn' : 'ok'],
      [p.otherSemester, 'outro semestre']
    ]));
    if (p.issues.length) {
      const c = el('div', 'callout');
      c.appendChild(el('span', null, p.issues.length + ' linha(s) não viram aula: disciplina, turma, grupo ou professor sem par, ou duração inválida.'));
      add(UI.body, c);
    }
    if (p.cases.length || p.turmaCases.length) {
      const c = el('div', 'callout');
      const parts = [];
      if (p.turmaCases.length) parts.push(p.turmaCases.length + ' linha(s) com turma a escolher' + (p.turmaPending ? ' (' + p.turmaPending + ' pendente(s), não criadas)' : ''));
      if (p.cases.length) parts.push(p.cases.length + ' disciplina(s) em mais de uma linha na mesma turma' +
        (p.undecided ? ' (' + p.undecided + ' sem decisão: por enquanto uma aula com todos os professores)' : ''));
      c.appendChild(el('span', null, parts.join(' · ') + '.'));
      c.appendChild(button('Decidir…', 'openLessonResolver', 'secondary', locked()));
      add(UI.body, c);
    }
    if (!p.roomsLoaded) {
      const c = el('div', 'callout');
      c.appendChild(el('span', null, 'Sem os dois CSVs de salas, as aulas ficam só com as salas da disciplina (sem a sala simultânea).'));
      add(UI.body, c);
    }
    add(UI.body,
      fold('Salas simultâneas', p.withSim.length, function (c) {
        c.appendChild(table(['Disciplina', 'Turma', 'Sala simultânea', ''], p.withSim.map(function (it) {
          const state = !it.existingId ? 'nova' : it.roomUpdate ? 'gravar' : 'igual';
          return { cls: state === 'igual' ? 'mute' : null, cells: [{ text: it.subjectShort, cls: 'k' }, it.groupLabels.join(' + '), it.simLabel,
            { node: el('span', 'tag' + (state === 'igual' ? '' : ' new'), state) }] };
        }), ['26%', '24%', '36%', '14%']));
      }),
      fold('Pendências', p.issues.length, function (c) { c.appendChild(list(p.issues)); }, true),
      fold('Aulas', p.items.length, function (c) {
        c.appendChild(table(['Disciplina', 'Turma', 'Professor', 'Dur.', ''], p.items.map(function (it) {
          return { cls: it.existingId ? 'mute' : null, cells: [{ text: it.subjectShort, cls: 'k' }, it.groupLabels.join(' + '),
            it.teacherNames.join(' + ') || '—', blocksLabel(it.blocks) + (it.blocksManual ? '*' : ''),
            { node: el('span', 'tag' + (it.existingId ? '' : ' new'), it.existingId ? 'existe' : (it.joint ? 'conjunta'
              : it.coTeaching ? 'co-docência' : it.split ? 'grupo' : it.part ? 'parte ' + it.part : 'nova')) }] };
        }), ['27%', '26%', '25%', '8%', '14%']));
      }),
      warningsFold([
        ['Sem professor na planilha (criadas sem professor)', p.noTeacher],
        ['Só EAD — sem aula no horário', p.eadOnly],
        ['Sala simultânea não aplicada', p.roomIssues],
        ['Avisos', p.info]
      ]));
    add(UI.body, p.toCreate.length
      ? button('Criar ' + p.toCreateLessons + ' aula(s)', 'createLessons', 'primary', locked())
      : el('div', 'done', '✓ Todas as aulas da planilha já existem'));
    if (p.toReblock.length) {
      // Ticks update S.reblockPick and the button in place (a re-render would close the fold).
      const blocked = locked() || !!prevFailed();
      const go = button('', 'reblockLessons', p.toCreate.length ? 'secondary' : 'primary', true);
      const checks = [];
      const sync = function () {
        const n = reblockPicked().length;
        go.textContent = n ? 'Ajustar ' + n + ' aula(s) existente(s) aos blocos' : 'Marque as aulas existentes a ajustar';
        go.disabled = blocked || !n;
      };
      const setAll = function (fn) {
        p.toReblock.forEach(function (r, i) { S.reblockPick[r.key] = fn(r); checks[i].checked = S.reblockPick[r.key]; });
        sync();
      };
      add(UI.body,
        fold('Aulas existentes com blocos diferentes', p.toReblock.length, function (c) {
          c.appendChild(el('p', 'lede', 'Já criadas com outra divisão. Vêm marcadas as que você mudou em "Blocos…" (*) e as que mudaram de carga ' +
            '(ex.: coluna D pres./semi-pres.); a divisão padrão só muda se você marcar. "anterior" = você trocou para o horário anterior; não vem marcada.'));
          const bulk = el('div', 'links');
          [['Todas', function () { return true; }], ['Só manuais e carga', function (r) { return (r.manual || r.loadChange) && !r.fromPrev; }],
            ['Nenhuma', function () { return false; }]].forEach(function (b) {
            const btn = el('button', 'link', b[0]);
            btn.type = 'button';
            btn.addEventListener('click', function () { setAll(b[1]); });
            bulk.appendChild(btn);
          });
          c.appendChild(bulk);
          c.appendChild(table(['', 'Disciplina', 'Turma', 'Atual', 'Planejado'], p.toReblock.map(function (r) {
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = !!S.reblockPick[r.key];
            cb.setAttribute('aria-label', 'Ajustar ' + r.cur + ' ' + r.labels.join(' + '));
            cb.addEventListener('change', function () { S.reblockPick[r.key] = cb.checked; sync(); });
            checks.push(cb);
            return { cells: [{ node: cb }, { text: r.cur + (r.fromPrev ? ' · anterior' : ''), cls: 'k' }, r.labels.join(' + '), { node: blockPill(r.have, 'new') },
              { node: blockPill(blocksLabel(r.target) + (r.manual ? '*' : ''), 'old') }] };
          }), ['7%', '41%', '24%', '14%', '14%']));
        }, p.toReblock.some(function (r) { return S.reblockPick[r.key]; })),
        go);
      sync();
    }
    if (p.toUpdateRooms.length) {
      add(UI.body, button('Gravar sala simultânea em ' + p.toUpdateRoomLessons + ' aula(s) existente(s)', 'lessonRooms',
        p.toCreate.length ? 'secondary' : 'primary', locked()));
    }
    add(UI.body, links([
      ['Comparar de novo', 'planLessons', null, locked()],
      p.blockRows.length ? ['Blocos…' + (p.manualBlocks ? ' (' + p.manualBlocks + ' manuais)' : ''), 'openBlockResolver', null, locked()] : null,
      (p.issues.length || p.info.length) ? ['Copiar relatório', 'lessonIssuesCopy'] : null,
      S.createdLessons ? ['Desfazer criação', 'undoLessons', 'danger', locked()] : null,
      S.lessonRoomsBackup ? ['Desfazer salas simultâneas', 'undoLessonRooms', 'danger', locked()] : null,
      prevLast() ? [undoPrevLabel(), 'undoPrevBlocks', 'danger', locked()] : null
    ]));
  }

  /** Show a per-entity diff with the exact slots that will change. */
  function renderBulkTimeoffPreview(plan) {
    if (!plan) return null;
    if (plan.issues.length) return el('div', 'callout', plan.issues.join(' · '));
    if (!plan.items.length) return el('div', 'done', 'Os períodos escolhidos já estão configurados.');
    const action = BULK_TIMEOFF_MODES[plan.value];
    const section = el('div', 'bulk-review');
    add(section, fold(action, plan.items.length, function (body) {
      body.appendChild(table(['Cadastro', 'Períodos a alterar'], plan.items.map(function (item) {
        const describe = function (value) {
          return WEEKDAYS.flatMap(function (day, index) {
            const periods = item.slots.filter(function (slot) { return slot.day === index && slot.value === value; });
            return periods.length ? [day.slice(0, 3) + ' ' + periods.map(function (slot) { return slot.label; }).join(', ')] : [];
          }).join(' · ');
        };
        const free = describe('1'), blocked = describe('0');
        return { cells: [bulkEntityLabel(item), [free && 'Liberar ' + free, blocked && 'Bloquear ' + blocked].filter(Boolean).join(' / ')] };
      }), ['55%', '45%']));
    }, true), button('Gravar ' + plan.items.length + ' cadastro(s)', 'applyBulkTimeoff', 'primary', locked()));
    return section;
  }

  /** Build the shared weekly checkbox table with bulk toggles for each day and period. */
  function weeklyCheckboxGrid(periods, slots, disabled, onChange, label) {
    const grid = el('table', 'bulk-grid');
    grid.setAttribute('aria-label', label);
    const cells = new Map();
    const groups = [];

    /** Keep each row and day control in sync with its cells. */
    function updateGroupChecks() {
      groups.forEach(function (group) {
        const count = group.keys.filter(function (key) { return slots.has(key); }).length;
        group.input.checked = count === group.keys.length;
        group.input.indeterminate = count > 0 && count < group.keys.length;
      });
    }

    /** Change the chosen cells together and invalidate the old preview once. */
    function setSlots(keys, checked) {
      keys.forEach(function (key) {
        if (checked) slots.add(key);
        else slots.delete(key);
        cells.get(key).checked = checked;
      });
      updateGroupChecks();
      onChange();
    }

    /** Create an accessible header toggle for a group of periods. */
    function slotGroup(text, description, keys) {
      const controlLabel = el('label');
      const input = el('input');
      input.type = 'checkbox';
      input.disabled = disabled;
      input.setAttribute('aria-label', description);
      input.addEventListener('change', function () { setSlots(keys, input.checked); });
      groups.push({ input: input, keys: keys });
      controlLabel.title = description;
      add(controlLabel, input, el('span', null, text));
      return controlLabel;
    }

    const header = el('thead');
    const titles = el('tr');
    titles.appendChild(el('th', null, 'Período'));
    WEEKDAYS.forEach(function (day, index) {
      const heading = el('th');
      heading.scope = 'col';
      heading.appendChild(slotGroup(day.slice(0, 3), 'Todos os períodos de ' + day,
        periods.map(function (period) { return index + ':' + period.number; })));
      titles.appendChild(heading);
    });
    header.appendChild(titles);
    const body = el('tbody');
    periods.forEach(function (period) {
      const row = el('tr');
      const heading = el('th');
      heading.scope = 'row';
      heading.appendChild(slotGroup(period.label, period.label + ' em todos os dias',
        WEEKDAYS.map(function (_, index) { return index + ':' + period.number; })));
      row.appendChild(heading);
      WEEKDAYS.forEach(function (day, index) {
        const cell = el('td');
        const input = el('input');
        const key = index + ':' + period.number;
        input.type = 'checkbox';
        input.setAttribute('aria-label', day + ' ' + period.label);
        input.checked = slots.has(key);
        input.disabled = disabled;
        input.addEventListener('change', function () { setSlots([key], input.checked); });
        cells.set(key, input);
        cell.appendChild(input);
        row.appendChild(cell);
      });
      body.appendChild(row);
    });
    updateGroupChecks();
    add(grid, header, body);
    return grid;

  }

  /** Let the operator match, transfer and edit a single batch of weekly slots. */
  function renderBulkTimeoff() {
    const bulk = bulkTimeoff;
    const disabled = locked();
    if (!bulk.entities) {
      add(UI.body, button('Carregar disciplinas, professores e salas', 'readBulkTimeoff', 'secondary', disabled));
      return;
    }

    const search = el('div', 'bulk-search');
    const queryLabel = el('label', 'bulk-field', 'Expressão regular');
    const query = el('input', 'bulk-input');
    query.type = 'text';
    query.placeholder = 'Ex. ^(RD|RE)$';
    query.value = bulk.query;
    query.disabled = disabled;
    queryLabel.appendChild(query);

    const typeLabel = el('label', 'bulk-field', 'Tipo de cadastro');
    const type = el('select', 'bulk-input');
    [['', 'Todos'], ['subjects', 'Disciplinas'], ['teachers', 'Professores'], ['classrooms', 'Salas']].forEach(function (entry) {
      const option = el('option', null, entry[1]);
      option.value = entry[0];
      type.appendChild(option);
    });
    type.value = bulk.type;
    type.disabled = disabled;
    typeLabel.appendChild(type);
    add(search, queryLabel, typeLabel);

    const note = el('div', 'bulk-note');
    note.setAttribute('role', 'status');
    const boxes = el('div', 'bulk-search');
    const matchedLabel = el('label', 'bulk-field');
    const matchedTitle = el('span', null, 'Encontrados');
    const selectedLabel = el('label', 'bulk-field');
    const selectedTitle = el('span', null, 'Selecionados');
    const matched = el('select', 'bulk-input'), selected = el('select', 'bulk-input');
    [matched, selected].forEach(function (list) { list.multiple = true; list.size = 7; list.disabled = disabled; });
    add(matchedLabel, matchedTitle, matched);
    add(selectedLabel, selectedTitle, selected);
    add(boxes, matchedLabel, selectedLabel);

    const transfer = el('div', 'bulk-transfer');
    const addPicked = el('button', 'secondary', 'Adicionar →');
    const addAll = el('button', 'secondary', 'Adicionar todos →');
    const removePicked = el('button', 'secondary', '← Remover');
    add(transfer, addPicked, addAll, removePicked);

    const grid = weeklyCheckboxGrid(BULK_PERIODS, bulk.slots, disabled, invalidatePreview, 'Períodos de tempo livre');

    const mode = el('select', 'bulk-input');
    Object.entries(BULK_TIMEOFF_MODES).forEach(function (entry) {
      const option = el('option', null, entry[1]);
      option.value = entry[0];
      mode.appendChild(option);
    });
    mode.value = bulk.value;
    mode.disabled = disabled;
    const modeLabel = el('label', 'bulk-field', 'Ação');
    modeLabel.appendChild(mode);
    const preview = button('Conferir alterações', 'previewBulkTimeoff', 'secondary');
    const review = el('div');
    add(review, renderBulkTimeoffPreview(bulk.plan));

    function updateButtons() {
      addPicked.disabled = disabled || !matched.selectedOptions.length;
      addAll.disabled = disabled || !matched.options.length;
      removePicked.disabled = disabled || !selected.selectedOptions.length;
      preview.disabled = disabled || !bulk.selected.size || !bulk.slots.size;
    }

    function invalidatePreview() {
      bulk.plan = null;
      review.replaceChildren();
      updateButtons();
    }

    function fillList(list, rows) {
      list.replaceChildren(...rows.map(function (row) {
        const option = el('option', null, bulkEntityLabel(row));
        option.value = row.key;
        option.title = option.textContent;
        return option;
      }));
    }

    function updateLists() {
      let rows = [];
      note.classList.remove('error');
      try {
        rows = matchBulkEntities(bulk.entities, bulk.query, bulk.type, bulk.selected);
        note.textContent = rows.length ? '' : 'Nenhum cadastro disponível para esta busca.';
        query.removeAttribute('aria-invalid');
      } catch {
        note.textContent = 'Expressão regular inválida.';
        note.classList.add('error');
        query.setAttribute('aria-invalid', 'true');
      }
      matchedTitle.textContent = 'Encontrados (' + rows.length + ')';
      selectedTitle.textContent = 'Selecionados (' + bulk.selected.size + ')';
      fillList(matched, rows);
      fillList(selected, bulk.entities.filter(function (row) { return bulk.selected.has(row.key); }));
      updateButtons();
    }

    function transferRows(options, intoBatch) {
      Array.from(options).forEach(function (option) {
        if (intoBatch) bulk.selected.add(option.value);
        else bulk.selected.delete(option.value);
      });
      invalidatePreview();
      updateLists();
    }

    query.addEventListener('input', function () { bulk.query = query.value; updateLists(); });
    type.addEventListener('change', function () { bulk.type = type.value; updateLists(); });
    matched.addEventListener('change', updateButtons);
    selected.addEventListener('change', updateButtons);
    addPicked.addEventListener('click', function () { transferRows(matched.selectedOptions, true); });
    addAll.addEventListener('click', function () { transferRows(matched.options, true); });
    removePicked.addEventListener('click', function () { transferRows(selected.selectedOptions, false); });
    mode.addEventListener('change', function () { bulk.value = mode.value; invalidatePreview(); });
    updateLists();

    add(UI.body, search, note, boxes, transfer, el('div', 'lbl', 'Períodos a alterar em todas as semanas e etapas'), grid, modeLabel, preview, review,
      links([['Reler cadastros', 'readBulkTimeoff', 'ghost', disabled]].concat(bulk.backup
        ? [['Desfazer último lote', 'undoBulkTimeoff', 'danger', disabled]] : [])));
  }

  /** Load the legacy Google Forms export and refresh the preview against EduPage. */
  async function onAttendanceFile(file) {
    if (!file || locked() || S.attendanceMode !== 'csv') return;
    S.attendanceFile = null;
    S.attendanceInput.csv = null;
    S.attendancePlan = null;
    S.busy = true;
    render();
    try {
      S.attendanceInput.csv = parseAttendanceCsv(await readText(file));
      S.attendanceFile = { name: file.name, csv: S.attendanceInput.csv };
    } catch (e) {
      S.message = { kind: 'error', text: file.name + ': ' + e.message };
    } finally {
      S.busy = false;
    }
    if (S.attendanceInput.csv) return planAttendance();
    render();
  }

  /** Create a labeled teacher select for manual scheduling or resolving a CSV login. */
  function attendanceTeacherSelect(label, value) {
    const field = el('label', 'bulk-field', label);
    const select = el('select', 'bulk-input');
    const teacherName = function (row) { return row.name || [row.firstname, row.lastname].filter(Boolean).join(' ') || row.short || row.id; };
    const placeholder = el('option', null, 'Selecione um professor');
    placeholder.value = '';
    select.appendChild(placeholder);
    (S.attendanceData?.teachers || []).slice().sort(function (a, b) {
      return teacherName(a).localeCompare(teacherName(b), 'pt-BR');
    }).forEach(function (row) {
      const name = teacherName(row);
      const option = el('option', null, row.short && row.short !== name ? name + ' (' + row.short + ')' : name);
      option.value = row.id;
      select.appendChild(option);
    });
    select.value = value;
    select.disabled = locked();
    field.appendChild(select);
    return { field: field, select: select };
  }

  /** Show the CSV importer or a professor's weekly checkbox grid, with one shared preview. */
  function renderAttendance() {
    const disabled = locked();
    const source = el('label', 'bulk-field', 'Forma de preenchimento');
    const mode = el('select', 'bulk-input');
    [['csv', 'Importar CSV'], ['manual', 'Preencher por professor']].forEach(function (entry) {
      const option = el('option', null, entry[1]);
      option.value = entry[0];
      mode.appendChild(option);
    });
    mode.value = S.attendanceMode;
    mode.disabled = disabled;
    mode.addEventListener('change', function () {
      S.attendanceMode = mode.value;
      S.attendanceInput.csv = mode.value === 'csv' ? S.attendanceFile?.csv || null : null;
      S.attendancePlan = null;
      S.message = null;
      if (S.attendanceInput.csv || (mode.value === 'manual' && !S.attendanceData)) return planAttendance();
      render();
    });
    source.appendChild(mode);
    add(UI.body, source);

    const review = el('div');
    add(review, renderAttendancePreview(S.attendancePlan));
    if (S.attendanceMode === 'csv') {
      const file = S.attendanceFile;
      add(UI.body, el('p', 'lede', 'Importe as respostas em CSV do formulário de horários de atendimento.'),
        picker('fileAttendance', 'Escolher CSV de atendimentos…', file ? [file.name] : []),
        file ? links([['Atualizar prévia', 'planAttendance', null, disabled]]) : null);
    } else if (!S.attendanceData) {
      add(UI.body, button('Carregar professores e períodos', 'planAttendance', 'secondary', disabled));
    } else {
      const control = attendanceTeacherSelect('Professor', S.attendanceInput.teacherId);
      const teacher = control.select;
      teacher.addEventListener('change', function () {
        S.attendanceInput.teacherId = teacher.value;
        S.attendanceInput.slots = attendanceTeacherSlots(S.attendanceData, teacher.value);
        S.attendancePlan = null;
        S.message = null;
        render();
        UI.body.querySelector('#attendance-teacher').focus();
      });
      teacher.id = 'attendance-teacher';
      add(UI.body, control.field);
      if (teacher.value) {
        const slots = new Set(S.attendanceInput.slots);
        const preview = button('Conferir atendimentos', 'planAttendance', 'secondary', disabled || !slots.size);
        const grid = weeklyCheckboxGrid(attendancePeriods(S.attendanceData), slots, disabled, function () {
          S.attendanceInput.slots = Array.from(slots);
          S.attendancePlan = null;
          preview.disabled = disabled || !slots.size;
          review.replaceChildren();
        }, 'Períodos de atendimento');
        add(UI.body, el('p', 'lede', 'Os atendimentos já alocados para o professor vêm marcados; ajuste os períodos e confira.'), grid, preview);
      }
    }
    add(UI.body, review, S.attendanceBackup
      ? links([['Desfazer último lote', 'undoAttendance', 'danger', disabled]]) : null);
  }

  /** Show the appointments the confirmed operation will create and any slots left pending. */
  function renderAttendancePreview(p) {
    if (!p) return null;
    const section = el('div');
    const rows = function (items) {
      return items.map(function (item) {
        const hours = item.starttime && item.endtime ? ' · ' + item.starttime + '–' + item.endtime : '';
        return { cells: [item.teacherName, WEEKDAYS[item.day], item.periodLabel + hours] };
      });
    };
    const linksNeeded = new Map((p.unmatched || []).map(function (entry) { return [entry.login, entry.label]; }));
    (S.attendanceInput.csv?.answers || []).forEach(function (answer) {
      if (S.attendanceInput.teacherOverrides[answer.email]) {
        linksNeeded.set(answer.email, [answer.name, answer.email].filter(Boolean).join(' · '));
      }
    });
    const teacherLinks = linksNeeded.size ? fold('Vincular professores do CSV', linksNeeded.size, function (body) {
      linksNeeded.forEach(function (label, login) {
        const current = S.attendanceInput.teacherOverrides[login] || '';
        const control = attendanceTeacherSelect(label, current);
        control.select.firstChild.textContent = 'Identificação automática';
        control.select.addEventListener('change', function () {
          if (control.select.value) S.attendanceInput.teacherOverrides[login] = control.select.value;
          else delete S.attendanceInput.teacherOverrides[login];
          S.attendanceMappingOpen = true;
          planAttendance();
        });
        add(body, control.field);
      });
    }, S.attendanceMappingOpen) : null;
    if (teacherLinks) teacherLinks.addEventListener('toggle', function () { S.attendanceMappingOpen = teacherLinks.open; });
    const removalRows = p.toRemove.flatMap(function (item) {
      return item.slots.map(function (slot) {
        return { teacherName: item.teacherName, day: slot.day, periodLabel: slot.periodLabel,
          starttime: slot.starttime, endtime: slot.endtime };
      });
    });
    const kpiRows = [[p.toCreate.length, 'a alocar', p.toCreate.length ? 'warn' : 'ok']];
    if (p.removeSlots) kpiRows.push([p.removeSlots, 'a remover', 'warn']);
    kpiRows.push([p.existing.length, 'já alocados', 'ok'], [p.issues.length, 'pendências', p.issues.length ? 'warn' : 'ok']);
    const work = p.toCreate.length || p.removeSlots;
    const actionLabel = p.toCreate.length && p.removeSlots ? 'Alocar ' + p.toCreate.length + ' e remover ' + p.removeSlots
      : p.toCreate.length ? 'Alocar ' + p.toCreate.length + ' atendimento(s)'
      : 'Remover ' + p.removeSlots + ' atendimento(s)';
    add(section, kpis(kpiRows), warningsFold([['Pendências', p.issues], ['Informações', p.info]]),
    teacherLinks,
    p.toCreate.length ? fold('Atendimentos a alocar', p.toCreate.length, function (body) {
      if (p.subjectToCreate) add(body, el('p', 'lede', 'Criar disciplina Atendimento.'));
      add(body, table(['Professor', 'Dia', 'Período'], rows(p.toCreate), ['48%', '18%', '34%']));
    }, true) : null,
    p.toRemove.length ? fold('Atendimentos a remover', p.removeSlots, function (body) {
      add(body, table(['Professor', 'Dia', 'Período'], rows(removalRows), ['48%', '18%', '34%']));
    }, true) : null,
    p.existing.length ? fold('Atendimentos já alocados', p.existing.length, function (body) {
      add(body, table(['Professor', 'Dia', 'Período'], rows(p.existing), ['48%', '18%', '34%']));
    }) : null,
    work && !p.blocked && !S.attendanceBackup?.incomplete
      ? button(actionLabel, 'applyAttendance', 'primary', locked()) : null);
    return section;
  }

  /** Tab "Reuniões": the two weekly meetings (subject + one locked lesson each). */
  function renderMeetings() {
    add(UI.body, el('p', 'lede', 'Cada reunião: disciplina sem turma + 1 aula com o cartão travado no horário fixo. ' +
      'Docente: todos os professores, menos quem respondeu Não no formulário (F/K/P). Ensino: os professores da gestão, marcados aqui.'));
    const P = S.prefsCsv;
    add(UI.body, picker('filePrefs', 'Escolher CSV do formulário…', P ? ['Formulário · ' + P.answers.length + ' respostas'] : []));
    if (!Object.keys(S.meetingPlans).length) {
      add(UI.body, el('div', 'empty', S.busy ? 'Comparando com o EduPage…' : 'O formulário só é necessário para a Reunião Docente.'),
        button('Comparar com o EduPage', 'planMeeting', 'secondary', locked()));
      return;
    }
    Object.keys(MEETINGS).forEach(function (kind) {
      const M = MEETINGS[kind];
      const p = S.meetingPlans[kind];
      if (!p) return;
      add(UI.body, el('div', 'lbl', M.subject + ' · ' + M.dayLabel + ' ' + p.spanLabel + ' · ' + (p.room ? p.room.name : (M.room.short || M.room.name))));
      add(UI.body, kpis([
        [p.wanted.length, 'professores'],
        [p.lesson ? '+' + p.added.length + ' −' + p.removed.length : 'nova', p.lesson ? 'mudança' : 'aula', p.changes.length ? 'warn' : 'ok'],
        [p.issues.length, 'inconsistências', p.issues.length ? 'warn' : 'ok']
      ]));
      if (p.issues.length) {
        const c = el('div', 'callout');
        c.appendChild(el('span', null, p.issues.join(' · ')));
        add(UI.body, c);
      }
      if (M.source === 'manual') {
        const keepOpen = !p.wanted.length || S.meetingPickOpen === kind;
        const d = fold('Professores da gestão (' + p.wanted.length + ' marcados) — total', p.teachers.length, function (c) {
          const box = el('div', 'picks');
          p.teachers.forEach(function (x) {
            const lab = el('label', 'pick');
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = p.wanted.indexOf(x.id) !== -1;
            cb.disabled = locked();
            cb.setAttribute('data-action', 'mteach:' + kind + ':' + x.id);
            lab.appendChild(cb);
            lab.appendChild(document.createTextNode(' ' + x.short));
            box.appendChild(lab);
          });
          c.appendChild(box);
        }, keepOpen);
        if (d) d.addEventListener('toggle', function () { S.meetingPickOpen = d.open ? kind : null; });
        add(UI.body, d);
      }
      add(UI.body,
        fold('O que vai ser gravado', p.changes.length, function (c) { c.appendChild(list(p.changes)); }),
        M.source === 'form' ? fold('Professores na reunião', p.wanted.length + p.removed.length, function (c) {
          c.appendChild(table(['Professor', ''], p.wantedNames.map(function (n) {
            const isNew = p.added.indexOf(n) !== -1;
            return { cls: isNew ? null : 'mute', cells: [{ text: n, cls: 'k' }, { node: el('span', 'tag' + (isNew ? ' new' : ''), isNew ? 'entra' : 'já está') }] };
          }).concat(p.removed.map(function (n) { return { cells: [{ text: n, cls: 'k' }, { node: el('span', 'tag', 'sai') }] }; })), ['70%', '30%']));
        }) : null,
        warningsFold([
          ['Avisos', p.info],
          [kind === 'docente' ? 'Fora da reunião: responderam Não' : 'Fora', p.notCounted]
        ]));
      add(UI.body, p.changes.length
        ? button('Gravar ' + M.subject, 'meeting:' + kind, 'primary', locked() || p.blocked)
        : el('div', 'done', '✓ ' + M.subject + ' já está como planejado'));
      add(UI.body, S.meetingBackups[kind] ? links([['Desfazer ' + M.subject, 'undoMeeting:' + kind, 'danger', locked()]]) : null);
    });
    add(UI.body, links([['Comparar de novo', 'planMeeting', null, locked()]]));
  }

  /** Tab "Anterior": previous timetable (aSc XML) × the lessons of this document. */
  function renderPrevious() {
    add(UI.body, el('p', 'lede', 'Compara o horário anterior (no aSc: Arquivo → Exportar → "aSc Timetables 2012 XML") com as aulas deste horário. ' +
      'Onde a divisão em blocos mudou, escolha manter a atual ou voltar para a antiga.'));
    add(UI.body, picker('fileAsc', 'Escolher XML do horário anterior…',
      S.prevXml ? [S.prevXml.source.replace(/\.xml$/i, '') + ' · ' + S.prevXml.lessons + ' aulas'] : []));
    if (!S.prevXml) {
      add(UI.body, el('div', 'empty', 'Nada é gravado só por carregar o arquivo.'));
      add(UI.body, prevLast() ? links([[undoPrevLabel(), 'undoPrevBlocks', 'danger', locked()], ['Descartar registro', 'discardPrevBackup', null, locked()]]) : null);
      return;
    }
    const p = S.prevPlan;
    if (!p) {
      add(UI.body, el('div', 'empty', S.busy ? 'Comparando com o EduPage…' : 'Ainda não comparado.'),
        button('Comparar com o EduPage', 'planPrev', 'secondary', locked()));
      return;
    }
    const chosen = prevToSwitch().length;
    const pendingUndo = !!prevFailed();
    if (pendingUndo) {
      const c = el('div', 'callout');
      c.appendChild(el('span', null, 'Uma troca não terminou conferida. Use "Desfazer trocas" (pode repetir) antes de trocar de novo; ' +
        'se o desfazer for recusado, ajuste no EduPage pelo backup baixado e use "Descartar registro".'));
      add(UI.body, c);
    }
    add(UI.body, kpis([
      [p.same, 'conferem', 'ok'],
      [p.blocks.length, 'blocos ≠', p.blocks.length ? 'warn' : 'ok'],
      [p.load.length + p.names.length + p.turmas.length, 'outras ≠', (p.load.length + p.names.length + p.turmas.length) ? 'warn' : 'ok'],
      [p.absent.length, 'não estão aqui']
    ]));
    add(UI.body, button('Abrir comparação', 'openPrevDashboard', 'secondary', locked()));
    const toAdd = prevToAdd().length;
    add(UI.body, chosen
      ? button('Trocar ' + chosen + ' aula(s) para o horário anterior', 'prevBlocks', 'primary', locked() || pendingUndo)
      : el('div', p.blocks.length + p.load.length ? 'empty' : 'done', p.blocks.length + p.load.length ? 'Nenhuma troca escolhida: tudo fica como está.'
        : '✓ Blocos e carga conferem com o horário anterior'));
    add(UI.body, toAdd ? button('Adicionar ' + toAdd + ' aula(s) do horário anterior', 'prevAdds', 'primary', locked() || pendingUndo) : null);
    add(UI.body, links([
      ['Comparar de novo', 'planPrev', null, locked()],
      prevLast() ? [undoPrevLabel(), 'undoPrevBlocks', 'danger', locked()] : null,
      prevLast() ? ['Descartar registro', 'discardPrevBackup', null, locked()] : null
    ]));
  }

  /** "Desfazer trocas" link text (how many switches can still be undone). */
  function undoPrevLabel() { return 'Desfazer trocas' + (S.prevBackups.length > 1 ? ' (' + S.prevBackups.length + ')' : ''); }

  /** Small mono pill for a block list ("3+2"); tone "old" or "new". */
  function blockPill(blocks, tone) {
    return el('span', 'blk ' + (tone || ''), Array.isArray(blocks) ? blocksLabel(blocks) : String(blocks));
  }

  /**
   * Full-size comparison (overlay): summary tiles, section chips, a filter, then one table per kind
   * of difference. "Blocos diferentes" has a choice per row (Manter / Antiga), "Não estão neste horário" an
   * "Adicionar" checkbox on rows that resolved exactly; "Salvar escolhas"
   * keeps them in the panel state — nothing is written until the tab's confirm.
   */
  function openPrevDashboard() {
    const p = S.prevPlan;
    if (!p) return;
    closeResolver();
    const overlay = el('div', 'overlay');
    overlay.id = 'resolver';
    const box = el('div', 'modal wide');
    const head = el('div', 'mh');
    head.appendChild(el('h3', null, 'Horário anterior × ' + (S.docName || 'este horário')));
    const x = button('×', 'resolverClose', 'icon');
    x.title = 'Fechar';
    head.appendChild(x);
    box.appendChild(head);
    const body = el('div', 'mb');
    body.appendChild(el('p', 'lede', S.prevXml.source + ' comparado com as aulas de "' + S.docName + '". Cada linha é uma disciplina numa turma ou grupo; ' +
      p.same + ' de ' + p.total + ' conferem e não aparecem. Nomes casam sem acentos, maiúsculas, pontuação e conectivos; conjuntas em qualquer ordem.'));
    body.appendChild(kpis([
      [p.same, 'conferem', 'ok'], [p.blocks.length, 'blocos ≠', 'warn'], [p.load.length, 'carga ≠', p.load.length ? 'warn' : ''],
      [p.names.length, 'nome ≠'], [p.turmas.length, 'turma ≠'], [p.absent.length, 'não estão aqui']
    ]));
    const sections = [
      ['blocks', 'Blocos diferentes', p.blocks], ['load', 'Carga diferente', p.load], ['names', 'Nome diferente', p.names],
      ['turmas', 'Turma/grupo diferente', p.turmas], ['absent', 'Não estão neste horário', p.absent],
      ['ead', 'Partes EAD / assíncronas', p.ead], ['other', 'Sem turma (atendimentos, reuniões…)', p.other], ['fresh', 'Só neste horário', p.fresh]
    ].filter(function (s) { return s[2].length; });
    const nav = el('div', 'navchips');
    const filter = document.createElement('input');
    filter.type = 'search';
    filter.id = 'prevFilter';
    filter.placeholder = 'Filtrar disciplina ou turma…';
    filter.setAttribute('aria-label', 'Filtrar disciplina ou turma');
    const secEls = {};
    sections.forEach(function (s) {
      const chip = el('button', 'chipbtn', s[1] + ' · ' + s[2].length);
      chip.type = 'button';
      chip.addEventListener('click', function () { secEls[s[0]].scrollIntoView({ block: 'start', behavior: 'smooth' }); });
      nav.appendChild(chip);
    });
    nav.appendChild(filter);
    body.appendChild(nav);

    const radios = [], checks = [];
    const groupsText = function (r) { return (r.labels || []).join(' + ') || '—'; };
    const save = button('Salvar escolhas', 'prevDashboardSave', 'primary');
    const count = function () {
      const n = radios.filter(function (r) { return r.checked && r.value === 'old' && !r.disabled; }).length;
      const a = checks.filter(function (c) { return c.checked; }).length;
      const parts = [];
      if (n) parts.push(n + ' para antiga');
      if (a) parts.push(a + ' para adicionar');
      save.textContent = 'Salvar escolhas · ' + (parts.length ? parts.join(', ') : 'manter todas');
    };
    /** Manter / Antiga radios of one row (or why it cannot switch). */
    const choiceCell = function (r) {
      if (r.placed) return { text: 'cartão alocado' };
      if (r.mixed) return { text: 'aulas com professor/sala/termo diferentes' };
      const seg = el('div', 'seg');
      [['keep', 'Manter'], ['old', 'Antiga']].forEach(function (o) {
        const lab = el('label');
        const rb = document.createElement('input');
        rb.type = 'radio';
        rb.name = 'pb-' + r.key;
        rb.value = o[0];
        rb.setAttribute('data-key', r.key);
        rb.checked = (S.prevChoices[r.key] || 'keep') === o[0];
        rb.addEventListener('change', count);
        radios.push(rb);
        lab.appendChild(rb);
        lab.appendChild(document.createTextNode(o[1]));
        seg.appendChild(lab);
      });
      return { node: seg };
    };
    /** "Todas: antiga / Todas: manter" for the visible rows of one section. */
    const bulkChoices = function (rows) {
      const keys = rows.map(function (r) { return r.key; });
      const bulk = el('div', 'links');
      [['Todas: antiga', 'old'], ['Todas: manter', 'keep']].forEach(function (b) {
        const btn = el('button', 'link', b[0]);
        btn.type = 'button';
        btn.addEventListener('click', function () {
          radios.forEach(function (r) {
            if (r.value === b[1] && keys.indexOf(r.getAttribute('data-key')) !== -1 && r.closest('tr').style.display !== 'none') r.checked = true;
          });
          count();
        });
        bulk.appendChild(btn);
      });
      return bulk;
    };
    const build = {
      blocks: function (c) {
        c.appendChild(el('p', 'lede', 'Mesma disciplina, mesmas turmas e mesma carga; só a divisão em cartões mudou. "Antiga" grava a divisão do XML ' +
          '(tamanhos diferentes viram uma aula por tamanho). Não trocam: aulas com cartão já alocado, ou várias aulas do par com professor, sala ou termo diferentes.'));
        c.appendChild(bulkChoices(p.blocks));
        c.appendChild(table(['Disciplina', 'Turma', 'Per.', 'Atual', 'Antiga', 'Usar'], p.blocks.map(function (r) {
          return { cells: [{ text: r.cur, cls: 'k' }, groupsText(r), String(r.periods), { node: blockPill(r.curBlocks, 'new') },
            { node: blockPill(r.oldBlocks, 'old') }, choiceCell(r)] };
        }), ['31%', '19%', '6%', '10%', '10%', '24%']));
      },
      load: function (c) {
        c.appendChild(el('p', 'lede', 'Mesma disciplina e mesmas turmas, mas o número de períodos mudou. "Antiga" grava a carga e os blocos do XML ' +
          '(aumenta ou diminui os cartões); "Manter" deixa a carga atual. Não trocam: aulas com cartão já alocado, ou com professor, sala ou termo diferentes.'));
        c.appendChild(bulkChoices(p.load));
        c.appendChild(table(['Disciplina', 'Turma', 'Atual', 'Antiga', 'Usar'], p.load.map(function (r) {
          return { cells: [{ text: r.cur, cls: 'k' }, groupsText(r), { node: blockPill(r.curBlocks, 'new') },
            { node: blockPill(r.oldBlocks, 'old') }, choiceCell(r)] };
        }), ['34%', '20%', '11%', '11%', '24%']));
      },
      names: function (c) {
        c.appendChild(el('p', 'lede', '"grafia" = só maiúsculas, acentos ou pontuação (a linha também é comparada nas outras seções). ' +
          '"nome parecido" é só sugestão e não é comparado.'));
        c.appendChild(table(['Tipo', 'No XML', 'Neste horário', 'Turma'], p.names.map(function (r) {
          return { cells: [{ node: el('span', 'tag', r.kind) }, r.xml, { text: r.cur, cls: 'k' }, groupsText(r)] };
        }), ['17%', '33%', '33%', '17%']));
      },
      turmas: function (c) {
        c.appendChild(table(['Disciplina', 'Turma no XML', 'Turmas neste horário'], p.turmas.map(function (r) {
          return { cells: [{ text: r.cur, cls: 'k' }, groupsText(r), r.curLabels.join(' | ') || '—'] };
        }), ['40%', '25%', '35%']));
      },
      absent: function (c) {
        c.appendChild(el('p', 'lede', '"Adicionar" cria a aula com os blocos, as turmas e os professores do XML, sem sala; ' +
          'se a disciplina não existe, cria também a disciplina (nome e abreviatura do XML, sem distribuição). ' +
          'Só linhas que casam exatamente (disciplina, turma/grupo e cada professor) podem ser adicionadas.'));
        const bulk = el('div', 'links');
        [['Todas: adicionar', true], ['Nenhuma', false]].forEach(function (b) {
          const btn = el('button', 'link', b[0]);
          btn.type = 'button';
          btn.addEventListener('click', function () {
            checks.forEach(function (cb) { if (cb.closest('tr').style.display !== 'none') cb.checked = b[1]; });
            count();
          });
          bulk.appendChild(btn);
        });
        if (p.absent.some(function (r) { return r.add && r.add.ok; })) c.appendChild(bulk);
        c.appendChild(table(['Disciplina (XML)', 'Turma', 'Blocos', 'Professores', 'Situação', 'Adicionar'], p.absent.map(function (r) {
          let last;
          if (r.add && r.add.ok) {
            const lab = el('label', 'chk');
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.setAttribute('data-add', r.addKey);
            cb.checked = !!S.prevAdds[r.addKey];
            cb.setAttribute('aria-label', 'Adicionar ' + r.xml + ' ' + groupsText(r));
            cb.addEventListener('change', count);
            checks.push(cb);
            lab.appendChild(cb);
            lab.appendChild(document.createTextNode(r.add.create ? 'criar disciplina' : 'sim'));
            last = { node: lab };
          } else {
            last = { text: r.add ? r.add.why : '—' };
          }
          return { cells: [{ text: r.xml, cls: 'k' }, groupsText(r), { node: blockPill(r.oldBlocks, 'old') },
            (r.add && r.add.ok ? r.add.teacherNames : r.teachers).join(', ') || '—', r.why, last] };
        }), ['26%', '12%', '8%', '16%', '16%', '22%']));
      },
      ead: function (c) {
        c.appendChild(el('p', 'lede', 'A parte EAD era uma disciplina à parte; neste horário a carga EAD não vira aula.'));
        c.appendChild(table(['Disciplina (XML)', 'Turma', 'Per.', 'Disciplina presencial'], p.ead.map(function (r) {
          return { cells: [{ text: r.xml, cls: 'k' }, groupsText(r), String(r.periods), r.cur || '—'] };
        }), ['38%', '20%', '8%', '34%']));
      },
      other: function (c) {
        c.appendChild(table(['Disciplina (XML)', 'Turma', 'Per.', 'Professores'], p.other.map(function (r) {
          return { cells: [{ text: r.xml, cls: 'k' }, groupsText(r), String(r.periods), r.teachers.join(', ')] };
        }), ['32%', '18%', '8%', '42%']));
      },
      fresh: function (c) {
        c.appendChild(table(['Disciplina', 'Turma', 'Blocos'], p.fresh.map(function (r) {
          return { cells: [{ text: r.cur, cls: 'k' }, groupsText(r), { node: blockPill(r.curBlocks, 'new') }] };
        }), ['55%', '30%', '15%']));
      }
    };
    sections.forEach(function (s) {
      const sec = el('section', 'dsec');
      const h = el('h4', null, s[1] + ' ');
      h.appendChild(el('span', 'tag', String(s[2].length)));
      sec.appendChild(h);
      build[s[0]](sec);
      secEls[s[0]] = sec;
      body.appendChild(sec);
    });
    filter.addEventListener('input', function () {
      const q = normalizeText(filter.value);
      Array.prototype.forEach.call(body.querySelectorAll('tr'), function (tr) {
        if (!tr.querySelector('td')) return;
        tr.style.display = !q || normalizeText(tr.textContent).indexOf(q) !== -1 ? '' : 'none';
      });
    });
    box.appendChild(body);
    const foot = el('div', 'mf');
    foot.appendChild(button('Cancelar', 'resolverClose', 'ghost'));
    save.style.width = 'auto';
    foot.appendChild(save);
    box.appendChild(foot);
    overlay.appendChild(box);
    overlay.addEventListener('click', function (ev) { if (ev.target === overlay) closeResolver(); });
    UI.shadow.appendChild(overlay);
    S.resolverOpen = true;
    count();
  }

  /** Keep the dashboard's Manter/Antiga choices (panel state only) and close it. */
  function savePrevDashboard() {
    const radios = UI.shadow.querySelectorAll('#resolver input[type=radio]');
    Array.prototype.forEach.call(radios, function (r) {
      if (!r.checked) return;
      const key = r.getAttribute('data-key');
      if (r.value === 'old') S.prevChoices[key] = 'old';
      else delete S.prevChoices[key];
    });
    Array.prototype.forEach.call(UI.shadow.querySelectorAll('#resolver input[type=checkbox][data-add]'), function (cb) {
      const key = cb.getAttribute('data-add');
      if (cb.checked) S.prevAdds[key] = true;
      else delete S.prevAdds[key];
    });
    closeResolver();
    return render();
  }

  // ---------------------------------------------------------------- lesson decisions modal

  /**
   * Modal "Linhas repetidas": one select per subject that appears in several rows of the same
   * turma/grupo. Choices persist per timetable (manual map, bucket `lessons`) and only reach
   * EduPage through "Criar aulas".
   */
  function openLessonResolver() {
    const p = S.lessonPlan;
    if (!p) return;
    closeResolver();
    const overlay = el('div', 'overlay');
    overlay.id = 'resolver';
    const box = el('div', 'modal');
    const head = el('div', 'mh');
    head.appendChild(el('h3', null, 'Decidir turmas e linhas repetidas'));
    const x = button('×', 'resolverClose', 'icon');
    x.title = 'Fechar';
    head.appendChild(x);
    box.appendChild(head);
    const body = el('div', 'mb');
    body.appendChild(el('p', 'lede', 'Turma a escolher: a linha só vira aula depois da escolha. Linhas repetidas: o que elas significam ' +
      '("Dividir" só aparece quando a turma tem tantos grupos quanto linhas). Uma turma escolhida que já tem a disciplina vira ' +
      'linha repetida na próxima comparação. As escolhas ficam salvas para "' + S.docName + '".'));
    if (p.turmaCases.length) {
      body.appendChild(el('h4', null, 'Turma a escolher · ' + p.turmaCases.length));
      p.turmaCases.forEach(function (c) {
        const line = el('div', 'rrow');
        const lab = el('div', 'rlabel', c.where);
        lab.appendChild(el('small', null, c.why + ' · ' + c.teacher));
        line.appendChild(lab);
        const sel = document.createElement('select');
        sel.setAttribute('data-key', c.caseKey);
        sel.setAttribute('data-kind', 'turma');
        sel.appendChild(new Option('— escolher —', ''));
        c.candidates.forEach(function (sh) { sel.appendChild(new Option(sh, sh)); });
        if (c.candidates.length > 1) sel.appendChild(new Option('Todas: ' + c.candidates.join(' + ') + ' (uma aula em cada)', ALL_CLASSES));
        sel.appendChild(new Option('Ignorar esta linha', SKIP));
        sel.value = c.choice || '';
        if (!c.decided) sel.className = 'sugg';
        line.appendChild(sel);
        body.appendChild(line);
      });
    }
    const pending = p.cases.filter(function (c) { return !c.decided; });
    const done = p.cases.filter(function (c) { return c.decided; });
    [['Linhas repetidas — sem decisão', pending], ['Linhas repetidas — já decididas', done]].forEach(function (sec) {
      if (!sec[1].length) return;
      body.appendChild(el('h4', null, sec[0] + ' · ' + sec[1].length));
      sec[1].forEach(function (c) {
        const line = el('div', 'rrow');
        const lab = el('div', 'rlabel', c.subjectName + ' · ' + c.groupLabel);
        lab.appendChild(el('small', null, c.rows.map(function (n, i) { return (i + 1) + 'ª linha: ' + n; }).join(' · ') +
          (c.sameTeacher ? ' — mesmo professor' : '')));
        line.appendChild(lab);
        const sel = document.createElement('select');
        sel.setAttribute('data-key', c.caseKey);
        c.options.forEach(function (o) {
          let text = LESSON_CHOICES[o];
          if (o === 'co') text = c.sameTeacher ? 'Uma aula só (linha duplicada)' : 'Uma aula com ' + c.rows.join(' + ');
          if (o === 'groups') text = 'Dividir: ' + c.division.map(function (g, i) { return g.replace(/^.*\//, '') + ' = ' + c.rows[i]; }).join(' · ');
          if (o === 'separate') text = c.rows.length + ' aulas separadas, turma inteira';
          sel.appendChild(new Option(text, o));
        });
        sel.value = c.choice;
        if (!c.decided) sel.className = 'sugg';
        line.appendChild(sel);
        body.appendChild(line);
      });
    });
    box.appendChild(body);
    const foot = el('div', 'mf');
    foot.appendChild(button('Cancelar', 'resolverClose', 'ghost'));
    const ok = button('Aplicar', 'lessonResolverApply', 'primary');
    ok.style.width = 'auto';
    foot.appendChild(ok);
    box.appendChild(foot);
    overlay.appendChild(box);
    overlay.addEventListener('click', function (ev) { if (ev.target === overlay) closeResolver(); });
    UI.shadow.appendChild(overlay);
    S.resolverOpen = true;
  }

  /** Save every select of the lesson modal (all become decided), persist and re-plan. */
  function applyLessonResolver() {
    const sels = UI.shadow.querySelectorAll('#resolver select');
    Array.prototype.forEach.call(sels, function (sel) {
      const key = sel.getAttribute('data-key');
      if (sel.value) S.manualMap.lessons[key] = sel.value;
      else delete S.manualMap.lessons[key];
    });
    saveManualMap();
    closeResolver();
    return planLessons();
  }

  /**
   * Modal "Blocos por disciplina": one select per discipline × number of periods with every cut
   * into blocks of at most MAX_DURATION. Choosing the default removes the manual entry. Choices
   * persist per timetable (manual map, bucket `blocks`) and only reach EduPage through "Criar aulas".
   */
  function openBlockResolver() {
    const p = S.lessonPlan;
    if (!p) return;
    closeResolver();
    const overlay = el('div', 'overlay');
    overlay.id = 'resolver';
    const box = el('div', 'modal');
    const head = el('div', 'mh');
    head.appendChild(el('h3', null, 'Blocos por disciplina'));
    const x = button('×', 'resolverClose', 'icon');
    x.title = 'Fechar';
    head.appendChild(x);
    box.appendChild(head);
    const body = el('div', 'mb');
    body.appendChild(el('p', 'lede', 'Como os períodos presenciais viram cartões. Padrão: até ' + DEFAULT_BLOCK_MAX +
      ' períodos juntos; mais que isso, metade/metade. Blocos iguais = uma aula com N cartões; tamanhos diferentes (3+2) = ' +
      'uma aula por tamanho. Aulas que já existem só mudam pelo botão "Ajustar" (as que você mudar aqui vêm marcadas). As escolhas ficam salvas para "' + S.docName + '".'));
    const filter = document.createElement('input');
    filter.type = 'search';
    filter.placeholder = 'Filtrar disciplina…';
    body.appendChild(filter);
    const lines = [];
    const rowsSorted = p.blockRows.slice().sort(function (a, b) {
      return (b.manual - a.manual) || a.subjectName.localeCompare(b.subjectName);
    });
    rowsSorted.forEach(function (r) {
      const line = el('div', 'rrow');
      const lab = el('div', 'rlabel', r.subjectName);
      lab.appendChild(el('small', null, r.periods + ' períodos · ' + r.groups.join(' · ')));
      line.appendChild(lab);
      const sel = document.createElement('select');
      sel.setAttribute('data-key', r.key);
      sel.setAttribute('data-default', r.defaultLabel);
      r.options.forEach(function (o) { sel.appendChild(new Option(o + (o === r.defaultLabel ? ' (padrão)' : ''), o)); });
      sel.value = r.choice;
      sel.setAttribute('data-initial', r.choice);
      if (r.manual) sel.className = 'sugg';
      line.appendChild(sel);
      line.setAttribute('data-name', normalizeText(r.subjectName));
      lines.push(line);
      body.appendChild(line);
    });
    filter.addEventListener('input', function () {
      const q = normalizeText(filter.value);
      lines.forEach(function (l) { l.style.display = !q || l.getAttribute('data-name').indexOf(q) !== -1 ? '' : 'none'; });
    });
    box.appendChild(body);
    const foot = el('div', 'mf');
    foot.appendChild(button('Cancelar', 'resolverClose', 'ghost'));
    const ok = button('Aplicar', 'blockResolverApply', 'primary');
    ok.style.width = 'auto';
    foot.appendChild(ok);
    box.appendChild(foot);
    overlay.appendChild(box);
    overlay.addEventListener('click', function (ev) { if (ev.target === overlay) closeResolver(); });
    UI.shadow.appendChild(overlay);
    S.resolverOpen = true;
  }

  /** Save the block selects (default = no manual entry), persist and re-plan. */
  async function applyBlockResolver() {
    const sels = UI.shadow.querySelectorAll('#resolver select');
    const touched = {};
    Array.prototype.forEach.call(sels, function (sel) {
      const key = sel.getAttribute('data-key');
      // Changed in this opening (also back to the default): tick its existing lessons in "Ajustar".
      if (sel.value !== sel.getAttribute('data-initial')) touched[key] = true;
      if (sel.value && sel.value !== sel.getAttribute('data-default')) S.manualMap.blocks[key] = sel.value;
      else delete S.manualMap.blocks[key];
    });
    saveManualMap();
    closeResolver();
    await planLessons();
    if (!S.lessonPlan) return;
    S.lessonPlan.toReblock.forEach(function (r) { if (touched[r.blockKey]) S.reblockPick[r.key] = true; });
    return render();
  }

  // ---------------------------------------------------------------- resolver modal

  /**
   * Open the "Resolver pendências" modal for the current subject-room plan. Built once per
   * opening (not on every render) so the operator's selections are not reset.
   */
  function openResolver() {
    const p = S.subjectRoomPlan;
    if (!p) return;
    closeResolver();
    const overlay = el('div', 'overlay');
    overlay.id = 'resolver';
    const box = el('div', 'modal');
    const head = el('div', 'mh');
    head.appendChild(el('h3', null, 'Resolver pendências'));
    const x = button('×', 'resolverClose', 'icon');
    x.title = 'Fechar';
    head.appendChild(x);
    box.appendChild(head);
    const body = el('div', 'mb');
    body.appendChild(el('p', 'lede', 'Sugestões vêm marcadas em azul; revise. As escolhas ficam salvas para "' + S.docName +
      '" e só vão para o EduPage quando você gravar as salas.'));
    const defaults = {};
    p.defaultIds.forEach(function (id) { defaults[id] = true; });

    body.appendChild(el('h4', null, 'Linhas do CSV sem disciplina · ' + p.unmatchedRows.length));
    if (!p.unmatchedRows.length) body.appendChild(el('div', 'empty', 'Nenhuma.'));
    p.unmatchedRows.forEach(function (row) {
      const prefix = row.key.split(' - ')[0];
      const line = el('div', 'rrow');
      const lab = el('div', 'rlabel', row.key);
      lab.appendChild(el('small', null, row.label.replace(/^.*\(/, '(')));
      line.appendChild(lab);
      const sel = document.createElement('select');
      sel.setAttribute('data-kind', 'subject');
      sel.setAttribute('data-key', matchKey(row.key));
      sel.appendChild(new Option('— sem par —', ''));
      sel.appendChild(new Option('Ignorar esta linha', SKIP));
      const sameCourse = p.subjects.filter(function (s) { return s.name.split(' - ')[0].split('/').indexOf(prefix) !== -1; });
      const others = p.subjects.filter(function (s) { return sameCourse.indexOf(s) === -1; });
      [['Mesmo curso/ano', sameCourse], ['Outras', others]].forEach(function (g) {
        if (!g[1].length) return;
        const og = document.createElement('optgroup');
        og.label = g[0];
        g[1].slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (s) {
          og.appendChild(new Option(s.name + (s.id === row.hintId ? '  (sugestão)' : '') + (defaults[s.id] ? '  • sem linha' : ''), s.id));
        });
        sel.appendChild(og);
      });
      const chosen = S.manualMap.subjects[matchKey(row.key)];
      const chosenRow = chosen && chosen !== SKIP ? p.subjects.find(function (s) { return matchKey(s.name) === matchKey(chosen); }) : null;
      sel.value = chosen === SKIP ? SKIP : (chosenRow ? chosenRow.id : (row.hintId || ''));
      if (!chosen && row.hintId) sel.className = 'sugg';
      line.appendChild(sel);
      body.appendChild(line);
    });

    const roomShorts = Object.keys(p.unresolvedRooms);
    body.appendChild(el('h4', null, 'Salas não encontradas · ' + roomShorts.length));
    if (!roomShorts.length) body.appendChild(el('div', 'empty', 'Nenhuma.'));
    roomShorts.forEach(function (sh) {
      const line = el('div', 'rrow');
      const lab = el('div', 'rlabel', sh);
      lab.appendChild(el('small', null, p.unresolvedRooms[sh]));
      line.appendChild(lab);
      const sel = document.createElement('select');
      sel.setAttribute('data-kind', 'room');
      sel.setAttribute('data-key', normalizeText(sh));
      sel.appendChild(new Option('— sem par —', ''));
      sel.appendChild(new Option('Ignorar esta sala', SKIP));
      p.classrooms.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (c) {
        sel.appendChild(new Option(c.short + ' — ' + c.name, c.id));
      });
      const chosenRoom = S.manualMap.rooms[normalizeText(sh)];
      const roomRow = chosenRoom && chosenRoom !== SKIP ? p.classrooms.find(function (c) { return normalizeText(c.short) === normalizeText(chosenRoom); }) : null;
      sel.value = chosenRoom === SKIP ? SKIP : (roomRow ? roomRow.id : '');
      line.appendChild(sel);
      body.appendChild(line);
    });

    const def = p.subjects.filter(function (s) { return defaults[s.id]; });
    add(body, fold('Disciplinas sem linha no CSV (recebem salas comuns)', def.length, function (c) {
      c.appendChild(list(def.map(function (s) { return s.name; })));
    }));
    box.appendChild(body);
    const foot = el('div', 'mf');
    foot.appendChild(button('Cancelar', 'resolverClose', 'ghost'));
    const ok = button('Aplicar', 'resolverApply', 'primary');
    ok.style.width = 'auto';
    foot.appendChild(ok);
    box.appendChild(foot);
    overlay.appendChild(box);
    overlay.addEventListener('click', function (ev) { if (ev.target === overlay) closeResolver(); });
    UI.shadow.appendChild(overlay);
    S.resolverOpen = true;
  }

  /** Remove the resolver modal, if open. */
  function closeResolver() {
    const old = UI.shadow && UI.shadow.getElementById('resolver');
    if (old) old.remove();
    S.resolverOpen = false;
  }

  /** Read the modal selections into the manual map, persist it and re-plan. */
  function applyResolver() {
    const p = S.subjectRoomPlan;
    const sels = UI.shadow.querySelectorAll('#resolver select');
    Array.prototype.forEach.call(sels, function (sel) {
      const isRoom = sel.getAttribute('data-kind') === 'room';
      const bucket = isRoom ? S.manualMap.rooms : S.manualMap.subjects;
      const key = sel.getAttribute('data-key');
      let value = sel.value;
      if (value && value !== SKIP) {
        const row = isRoom ? p.classrooms.find(function (c) { return c.id === value; }) : p.subjects.find(function (s) { return s.id === value; });
        value = row ? (isRoom ? row.short : row.name) : '';
      }
      if (value) bucket[key] = value;
      else delete bucket[key];
    });
    saveManualMap();
    closeResolver();
    return planSubjectRooms();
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
    S.ttgpid = SIDE_PANEL ? SIDE_PANEL.ttgpid : getTtgpid();
    if (!S.ttgpid) {
      console.error('[edu-tools] ttgpid não encontrado. Abra timetable/online.php?ttgpid=<ID>.');
      return;
    }
    S.gsh = SIDE_PANEL ? true : findGsh();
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
      semiPresentialSplit: semiPresentialSplit,
      defaultBlocks: defaultBlocks,
      blockPartitions: blockPartitions,
      parseBlocks: parseBlocks,
      blockLessons: blockLessons,
      subjectShort: subjectShort,
      turmaPrefix: turmaPrefix,
      parseRooms: parseRooms,
      parseAttendanceCsv: parseAttendanceCsv,
      parseAscXml: parseAscXml,
      ascPairs: ascPairs,
      reblockSteps: reblockSteps,
      subjectPairKey: subjectPairKey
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
