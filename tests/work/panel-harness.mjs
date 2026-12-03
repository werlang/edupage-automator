/**
 * Loads src/edupage-tools.browser.js in a vm with a fake in-memory EduPage accessor, so the panel's
 * plan/apply/undo code runs without a browser. Test-only: exposes internals through
 * `window.__internals` by patching the source copy in memory (the file on disk is untouched).
 */
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = new URL('../../src/edupage-tools.browser.js', import.meta.url);

/**
 * @param {object} db tables {lessons, cards, subjects, classes, groups, teachers, globals}
 * @param {{before?: function(object, object[]): object|undefined}} [hooks] `before(desc)` may throw or return a response
 * @param {object} [store] localStorage contents; pass the same object to simulate a page reload
 */
export function loadPanel(db, hooks, store = {}) {
  hooks = hooks || {};
  let src = fs.readFileSync(SRC, 'utf8')
    .replace(/\n    buildUI\(\);/, '\n')
    .replace(/\n    render\(\);\n    refresh\(\);/, '\n')
    .replace(/\n  init\(\);\n\}\)\(\);\s*$/, '\n  window.__internals = { S, planPrevious, applyPrevBlocks, applyPrevAdds, prevToAdd, applyReblockLessons, applyBlockResolver, UI, undoPrevBlocks, discardPrevBackup, prevToSwitch, planLessons, onAction, planPreferences, parsePreferences, bulkTimeoff, matchBulkEntities, planAttendance, onAttendanceFile, attendanceTeacherSlots };\n  init();\n})();\n');
  if (!src.includes('window.__internals')) throw new Error('panel source layout changed: cannot expose internals');
  let nextId = 1000;
  const calls = [];
  const ok = (json) => ({ ok: true, status: 200, json: async () => json });
  const fetch = async (url, init) => {
    const desc = JSON.parse(init.body).__args[2];
    calls.push(desc);
    if (hooks.before) { const r = hooks.before(desc, calls); if (r) return r; }
    if (desc.op === 'fetch') {
      return ok({ r: { tables: Object.keys(desc.needed_part).map((id) => ({ id, data_rows: structuredClone(db[id] || []) })) } });
    }
    const t = desc.data.table;
    if (desc.op === 'add') {
      const ids = desc.data.rows.map((row) => {
        const id = '*' + nextId++;
        db[t].push(Object.assign({ id, termsdefid: '*5', weeksdefid: '*3', daysdefid: '*6', seminargroup: null }, structuredClone(row)));
        for (let i = 0; i < row.count; i++) db.cards.push({ id: 'c' + nextId++, lessonid: id, period: '' });
        return id;
      });
      return ok({ r: { data: ids } });
    }
    if (desc.op === 'update') {
      // Strict: an unknown id is an error (the real server's behavior is unproven; never rely on it).
      const unknown = desc.data.rows.filter((row) => !db[t].some((x) => x.id === row.id));
      if (unknown.length) return ok({ e: 'unknown id ' + unknown.map((r) => r.id).join(',') });
      desc.data.rows.forEach((row) => {
        const l = db[t].find((x) => x.id === row.id);
        Object.assign(l, structuredClone(row));
        if (row.count != null) {
          const mine = db.cards.filter((c) => c.lessonid === l.id);
          for (let i = mine.length; i < row.count; i++) db.cards.push({ id: 'c' + nextId++, lessonid: l.id, period: '' });
          let extra = mine.length - row.count;
          db.cards = db.cards.filter((c) => !(extra > 0 && c.lessonid === l.id && c.period === '' && extra-- > 0));
        }
      });
      return ok({ r: {} });
    }
    if (desc.op === 'remove') {
      const unknown = desc.data.ids.filter((id) => !db[t].some((x) => x.id === id));
      if (unknown.length) return ok({ e: 'unknown id ' + unknown.join(',') });
      db[t] = db[t].filter((x) => !desc.data.ids.includes(x.id));
      db.cards = db.cards.filter((c) => !desc.data.ids.includes(c.lessonid));
      return ok({ r: {} });
    }
    throw new Error('unknown op ' + desc.op);
  };
  const ctx = {
    console, URLSearchParams, URL, structuredClone, setTimeout, Blob: class {},
    location: { search: '?ttgpid=1', href: 'https://x/timetable/online.php?ttgpid=1' },
    document: { cookie: '', querySelectorAll: () => [], scripts: [], getElementById: () => null, createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} } },
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { if (store.__failSet) throw new Error('QuotaExceededError'); store[k] = v; }, removeItem: (k) => { delete store[k]; } },
    sessionStorage: { getItem: () => null },
    EduPage: { gsh: 'abcdef12' },
    fetch
  };
  ctx.window = ctx;
  ctx.URL.createObjectURL = () => 'blob:x';
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return { T: ctx.__eduTools, I: ctx.__internals, db, calls, store };
}

/** Lesson row with the server's default term/week/day fields. */
export function lesson(id, subjectid, dur, count, extra = {}) {
  return Object.assign({ id, subjectid, teacherids: ['t1'], classids: ['k1'], groupids: ['g1'], count, durationperiods: dur,
    metaclassroomidss: [['*subject']], termsdefid: '*5', weeksdefid: '*3', daysdefid: '*6', seminargroup: null }, extra);
}

/** Document with two subjects of class ECA-1AN (entire class) and the given lessons (unplaced cards). */
export function doc(lessons) {
  const db = {
    globals: [{ tt_name: 'Fake 2027-1' }],
    subjects: [{ id: 's1', name: 'ECA1 - Cálculo I', short: 'ECA1-CalI' }, { id: 's2', name: 'ECA1 - Física I', short: 'ECA1-FI' }],
    classes: [{ id: 'k1', name: 'ECA-1AN', short: 'ECA-1AN' }],
    groups: [{ id: 'g1', name: 'Turma completa', classid: 'k1', entireclass: true }],
    teachers: [{ id: 't1', short: 'Ana', name: 'Ana Souza', firstname: 'Ana', lastname: 'Souza' },
      { id: 't2', short: 'Beto', name: 'Beto Lima', firstname: 'Beto', lastname: 'Lima' }],
    classrooms: [],
    lessons: structuredClone(lessons),
    cards: []
  };
  db.lessons.forEach((l) => { for (let i = 0; i < l.count; i++) db.cards.push({ id: l.id + 'c' + i, lessonid: l.id, period: '' }); });
  return db;
}

/**
 * Previous-timetable pairs as `ascPairs` returns them: `[name, blocks, extra?]`, where `extra` may
 * override labels, short or teacherRefs ([{name, short}]; default Ana Souza).
 */
export function prevXml(pairs) {
  return { source: 'old.xml', lessons: pairs.length, pairs: pairs.map(([name, blocks, extra = {}]) => {
    const p = Object.assign({ name, short: '', labels: ['ECA-1AN'], blocks, periods: blocks.reduce((a, b) => a + b, 0),
      teacherRefs: [{ name: 'Ana Souza', short: 'Ana' }] }, extra);
    p.labelKey = p.labels.join(',');
    p.teachers = p.teacherRefs.map((t) => t.short);
    return p;
  }) };
}

/** "id:dur×count" of every lesson of a subject, sorted, plus its total periods. */
export function shape(db, subjectid) {
  const ls = db.lessons.filter((l) => l.subjectid === subjectid);
  return { lessons: ls.map((l) => l.durationperiods + 'x' + l.count).sort().join(' '),
    periods: ls.reduce((n, l) => n + l.durationperiods * l.count, 0), cards: db.cards.filter((c) => ls.some((l) => l.id === c.lessonid)).length };
}
