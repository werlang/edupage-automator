/** Regression tests for the panel's lesson blocks and the "Anterior" (previous timetable) tab. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPanel, lesson, doc, prevXml, shape } from './panel-harness.mjs';

/** Load, set the previous timetable, compare, and choose "Antiga" for every different pair. */
async function planned(lessons, pairs, hooks) {
  const P = loadPanel(doc(lessons), hooks);
  P.I.S.gsh = 'abcdef12';
  P.I.S.prevXml = prevXml(pairs);
  await P.I.planPrevious();
  P.I.S.prevPlan.blocks.forEach((r) => { P.I.S.prevChoices[r.key] = 'old'; });
  return P;
}

const writes = (calls) => calls.filter((c) => c.op !== 'fetch').length;

test('pure block helpers: default cut, lessons per size, partitions, saved cuts', () => {
  const { T } = loadPanel(doc([]));
  assert.deepEqual(JSON.parse(JSON.stringify([3, 4, 5, 6, 7].map((n) => T.defaultBlocks(n)))), [[3], [2, 2], [3, 2], [3, 3], [4, 3]]);
  assert.deepEqual(JSON.parse(JSON.stringify(T.blockLessons([3, 2]))), [{ duration: 3, count: 1 }, { duration: 2, count: 1 }]);
  assert.deepEqual(JSON.parse(JSON.stringify(T.blockLessons([2, 2]))), [{ duration: 2, count: 2 }]);
  assert.deepEqual([...T.blockPartitions(4, 6).map((b) => b.join('+'))], ['4', '3+1', '2+2', '2+1+1', '1+1+1+1']);
  assert.deepEqual([...T.parseBlocks('2+3', 5)], [3, 2]);
  assert.equal(T.parseBlocks('2+2', 5), null);
  assert.equal(T.parseBlocks('7', 7), null);
});

test('column D semi-presential mark: variants parse, conflicts with EAD (AJ) are warned', () => {
  const { T } = loadPanel(doc([]));
  assert.deepEqual({ ...T.semiPresentialSplit('2 pres./1 semi-pres.') }, { presenciais: 2, semiPresenciais: 1 });
  assert.deepEqual({ ...T.semiPresentialSplit('2 presencial/1 semipresencial') }, { presenciais: 2, semiPresenciais: 1 });
  assert.equal(T.semiPresentialSplit('Turma conjunta ECA/TSI'), null);
  const row = (cells) => { const r = new Array(37).fill(''); Object.entries(cells).forEach(([i, v]) => { r[i] = v; }); return r.join(','); };
  const csv = [row({ 2: 'Disciplina' }), row({ 2: 'Matriz 1 - X', 3: '2 pres./1 semi-pres.', 5: 'FMC-1AN', 15: 'V', 32: '3', 35: '1' })].join('\n');
  const d = T.parseDistribution(csv, 'FMC');
  assert.equal(d.disciplinas[0].periodosPresenciais, 2);
  assert.ok(d.warnings.some((w) => /coluna D .*EAD \(AJ\) = 1/.test(w)), d.warnings.join('\n'));
});

test('aSc XML: attributes need a separator (old-periodsperweek does not overwrite periodsperweek)', () => {
  const { T } = loadPanel(doc([]));
  const x = T.parseAscXml('<timetable><subject id="S" name="A &amp; B"/><lesson id="L" subjectid="S" periodsperweek="2.0" old-periodsperweek="9" periodspercard="2"/></timetable>');
  assert.equal(x.subjects[0].name, 'A & B');
  assert.equal(x.lessons[0].periodsperweek, '2.0');
});

test('switch to old blocks and undo round-trip', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [2, 2]]]);
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '2x2', periods: 4, cards: 2 });
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
  assert.equal(P.I.S.prevBackups.length, 0);
});

test('partial failure: lessons added before the error are recorded and undo removes them', async () => {
  let failRemove = true;
  const P = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)],
    [['ECA1 - Cálculo I', [3, 1]], ['ECA1 - Física I', [5]]],
    { before: (d) => { if (d.op === 'remove' && failRemove) throw new Error('Document was closed'); } });
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'error');
  assert.equal(P.I.S.prevBackups.at(-1).failed, true);
  assert.equal(P.I.S.prevBackups.at(-1).items[0].added.length, 1, 'the added 1-period lesson must be in the backup');
  failRemove = false;
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
  assert.deepEqual(shape(P.db, 's2'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
});

test('undo retry after the re-add succeeded but a later step failed: no duplicate', async () => {
  let failUndoRemove = false;
  const P = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)],
    [['ECA1 - Cálculo I', [3, 1]], ['ECA1 - Física I', [5]]],
    { before: (d) => { if (failUndoRemove && d.op === 'remove') { failUndoRemove = false; throw new Error('HTTP 500'); } } });
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  failUndoRemove = true; // undo re-adds Física's removed lesson, then fails removing Cálculo's added one
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'error');
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
  assert.deepEqual(shape(P.db, 's2'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
});

test('an add that reports fewer ids than rows stops the switch and leaves it to undo', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]], {
    before: (d) => {
      if (d.op !== 'add') return undefined;
      P.db.lessons.push(lesson('ghost', 's1', 1, 1)); // created on the server…
      P.db.cards.push({ id: 'gc', lessonid: 'ghost', period: '' });
      return { ok: true, status: 200, json: async () => ({ r: { data: [] } }) }; // …but no id returned
    }
  });
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'error');
  assert.equal(P.I.S.prevBackups.at(-1).failed, true);
});

test('no new switch while a failed one is not undone', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]],
    { before: (d) => { if (d.op === 'add') throw new Error('HTTP 500'); } });
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.prevBackups.at(-1).failed, true);
  P.I.S.prevPlan.blocks.forEach((r) => { P.I.S.prevChoices[r.key] = 'old'; });
  const n = writes(P.calls);
  await P.I.applyPrevBlocks();
  assert.equal(writes(P.calls), n);
  assert.match(P.I.S.message.text, /Desfazer trocas/);
});

test('a stray lesson in the pair after "Comparar" stops the switch before any write', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  P.db.lessons.push(lesson('stray', 's1', 1, 1));
  P.db.cards.push({ id: 'sc', lessonid: 'stray', period: '' });
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'error');
  assert.equal(writes(P.calls), 0);
});

test('pairs whose lessons have different teachers are never switched', async () => {
  const P = await planned([lesson('b', 's2', 3, 1, { teacherids: ['t1'] }), lesson('c', 's2', 2, 1, { teacherids: ['t2'] })],
    [['ECA1 - Física I', [5]]]);
  assert.equal(P.I.S.prevPlan.blocks[0].mixed, true);
  assert.equal(P.I.prevToSwitch().length, 0);
});

test('a change after "Comparar" (placed card) stops the switch before any write', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [2, 2]]]);
  P.db.cards[0].period = '3';
  await P.I.applyPrevBlocks();
  assert.equal(writes(P.calls), 0);
  assert.equal(P.I.S.message.kind, 'error');
  assert.deepEqual(shape(P.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
});

test('"Só neste horário" lists new groups of a subject that matched', async () => {
  const db = doc([lesson('a', 's1', 4, 1), lesson('n', 's1', 4, 1, { classids: ['k2'], groupids: ['g2'] })]);
  db.classes.push({ id: 'k2', name: 'ECA-1AT', short: 'ECA-1AT' });
  db.groups.push({ id: 'g2', name: 'Turma completa', classid: 'k2', entireclass: true });
  db.cards.push({ id: 'nc', lessonid: 'n', period: '' });
  const P = loadPanel(db);
  P.I.S.gsh = 'x';
  P.I.S.prevXml = prevXml([['ECA1 - Cálculo I', [4]]]);
  await P.I.planPrevious();
  assert.equal(P.I.S.prevPlan.same, 1);
  assert.deepEqual([...P.I.S.prevPlan.fresh.map((r) => r.labels.join('+'))], ['ECA-1AT']);
});

test('Aulas: separate lessons of one subject × group keep their own teacher (no duplicate creation)', async () => {
  const db = doc([lesson('a', 's1', 5, 1, { teacherids: ['t1'] }), lesson('b', 's1', 5, 1, { teacherids: ['t2'] })]);
  const P = loadPanel(db);
  P.I.S.gsh = 'x';
  P.I.S.docName = 'Fake 2027-1';
  const row = (t) => ({ disciplina: 'Cálculo I', turma: 'ECA-1AN', professorS1: t, professorS2: null, totalPeriodosSemanais: 5, duracaoEad: 0, oferta: ['S1'] });
  P.I.S.csv = { disciplinas: [row('Ana Souza'), row('Beto Lima')] };
  P.I.S.manualMap = { subjects: {}, rooms: {}, lessons: { 'eca1 calculo i|eca-1an': 'separate' }, blocks: {} };
  P.I.S.manualMapKey = 'edu-tools-manual-map-Fake 2027-1';
  await P.I.planLessons();
  const p = P.I.S.lessonPlan;
  assert.ok(p, P.I.S.message && P.I.S.message.text);
  assert.equal(p.cases[0].choice, 'separate');
  assert.equal(p.toCreate.length, 0, 'both teachers already have their lesson');
});

test('Aulas: matching existing lessons does not depend on row order (no duplicate for the second teacher)', async () => {
  const db = doc([lesson('b', 's1', 5, 1, { teacherids: ['t2'] })]); // only Beto's lesson exists
  const P = loadPanel(db);
  P.I.S.gsh = 'x';
  P.I.S.docName = 'Fake 2027-1';
  const row = (t) => ({ disciplina: 'Cálculo I', turma: 'ECA-1AN', professorS1: t, professorS2: null, totalPeriodosSemanais: 5, duracaoEad: 0, oferta: ['S1'] });
  P.I.S.csv = { disciplinas: [row('Ana Souza'), row('Beto Lima')] };
  P.I.S.manualMap = { subjects: {}, rooms: {}, lessons: { 'eca1 calculo i|eca-1an': 'separate' }, blocks: {} };
  P.I.S.manualMapKey = 'edu-tools-manual-map-Fake 2027-1';
  await P.I.planLessons();
  assert.deepEqual([...P.I.S.lessonPlan.toCreate.map((it) => it.teacherIds.join(','))], ['t1'], 'only Ana needs a lesson');
});

test('a teacher change after "Comparar" (pair now mixed) stops the switch before any write', async () => {
  const P = await planned([lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)], [['ECA1 - Física I', [5]]]);
  P.db.lessons.find((l) => l.id === 'c').teacherids = ['t2'];
  await P.I.applyPrevBlocks();
  assert.equal(writes(P.calls), 0);
  assert.equal(P.I.S.message.kind, 'error');
});

test('undo verify fails when a re-added lesson lost its term/week fields', async () => {
  const P = await planned([lesson('b', 's2', 3, 1, { termsdefid: '*7' }), lesson('c', 's2', 2, 1, { termsdefid: '*7' })], [['ECA1 - Física I', [5]]]);
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  await P.I.undoPrevBlocks(); // the fake server re-adds with the default term "*5"
  assert.equal(P.I.S.message.kind, 'error');
  assert.equal(P.I.S.prevBackups.length, 1, 'backup kept for another try / manual fix');
});

test('undo refuses when a card of the pair was placed after the switch', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  const n = writes(P.calls);
  P.db.cards.find((c) => c.lessonid !== 'a').period = '5';
  await P.I.undoPrevBlocks();
  assert.equal(writes(P.calls), n);
  assert.equal(P.I.S.message.kind, 'error');
  assert.deepEqual(shape(P.db, 's1'), { lessons: '1x1 3x1', periods: 4, cards: 2 });
});

test('a failed re-read after the switch is reported, not hidden behind "Pronto"', async () => {
  let fetches = 0, failAfter = Infinity;
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [2, 2]]], {
    before: (d) => { if (d.op === 'fetch' && ++fetches > failAfter) throw new Error('Document was closed'); }
  });
  failAfter = fetches + 2; // stale check + verify succeed, the re-plan fails
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'error');
  assert.match(P.I.S.message.text, /Pronto.*Releitura falhou: .*Document was closed/);
});

test('the undo record survives a page reload after "documento fechado"', async () => {
  let closed = true;
  const P = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)],
    [['ECA1 - Cálculo I', [3, 1]], ['ECA1 - Física I', [5]]],
    { before: (d) => (d.op === 'remove' && closed ? { ok: true, status: 200, json: async () => ({ e: '5096273150' }) } : undefined) });
  await P.I.applyPrevBlocks();
  assert.match(P.I.S.message.text, /fechado \(5096273150\)\. Recarregue a página\. O desfazer fica salvo/);
  closed = false;
  const R = loadPanel(P.db, null, P.store); // reload: same server, same browser storage
  R.I.S.gsh = 'x';
  R.I.S.prevXml = prevXml([['ECA1 - Cálculo I', [3, 1]]]);
  await R.I.planPrevious();
  assert.equal(R.I.S.prevBackups.length, 1);
  await R.I.undoPrevBlocks();
  assert.equal(R.I.S.message.kind, 'ok', R.I.S.message.text);
  assert.deepEqual(shape(R.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
  assert.deepEqual(shape(R.db, 's2'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
  assert.equal(JSON.parse(R.store['edu-tools-prev-backups-Fake 2027-1']).records.length, 0, 'no record left after the undo');
});

test('two switches in a row are undone newest first, both restored', async () => {
  const P = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  P.I.S.prevXml = prevXml([['ECA1 - Física I', [5]]]);
  await P.I.planPrevious();
  P.I.S.prevPlan.blocks.forEach((r) => { P.I.S.prevChoices[r.key] = 'old'; });
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.equal(P.I.S.prevBackups.length, 2);
  await P.I.undoPrevBlocks();
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
  assert.deepEqual(shape(P.db, 's2'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
});

test('extra ids returned by add are kept as orphans and removed by undo', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]], {
    before: (d) => {
      if (d.op !== 'add') return undefined;
      P.db.lessons.push(lesson('x1', 's1', 1, 1), lesson('x2', 's1', 1, 1));
      P.db.cards.push({ id: 'x1c', lessonid: 'x1', period: '' }, { id: 'x2c', lessonid: 'x2', period: '' });
      return { ok: true, status: 200, json: async () => ({ r: { data: ['x1', 'x2'] } }) };
    }
  });
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'error');
  assert.deepEqual([...P.I.S.prevBackups.at(-1).items[0].added], ['x1']);
  assert.deepEqual([...P.I.S.prevBackups.at(-1).orphans], ['x2']);
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
});

test('verify fails when an added lesson lost its teacher or rooms', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]], {
    before: (d) => { if (d.op === 'add') d.data.rows.forEach((r) => { r.teacherids = []; }); }
  });
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'error');
  assert.equal(P.I.S.prevBackups.at(-1).failed, true);
});

test('added lessons copy the teacher read just before writing, not the one from "Comparar"', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  P.db.lessons[0].teacherids = ['t2'];
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.ok(P.db.lessons.filter((l) => l.subjectid === 's1').every((l) => l.teacherids.join() === 't2'));
});

test('a size/count change after "Comparar" stops the switch before any write', async () => {
  const P = await planned([lesson('a', 's1', 2, 2)], [['ECA1 - Cálculo I', [3, 1]]]);
  P.db.lessons[0].count = 1;
  P.db.cards.pop();
  await P.I.applyPrevBlocks();
  assert.equal(writes(P.calls), 0);
  assert.equal(P.I.S.message.kind, 'error');
});

test('Aulas: an item with only another teacher\'s lesson reuses it and reports the difference', async () => {
  const P = loadPanel(doc([lesson('b', 's1', 5, 1, { teacherids: ['t2'] })]));
  P.I.S.gsh = 'x';
  P.I.S.docName = 'Fake 2027-1';
  P.I.S.csv = { disciplinas: [{ disciplina: 'Cálculo I', turma: 'ECA-1AN', professorS1: 'Ana Souza', professorS2: null, totalPeriodosSemanais: 5, duracaoEad: 0, oferta: ['S1'] }] };
  await P.I.planLessons();
  const p = P.I.S.lessonPlan;
  assert.equal(p.toCreate.length, 0);
  assert.ok(p.info.some((x) => /professores diferentes/.test(x)), p.info.join('\n'));
});

test('a subject in another class is listed under "turma diferente", not again under "Só neste horário"', async () => {
  const db = doc([lesson('n', 's1', 4, 1, { classids: ['k2'], groupids: ['g2'] })]);
  db.classes.push({ id: 'k2', name: 'ECA-1AT', short: 'ECA-1AT' });
  db.groups.push({ id: 'g2', name: 'Turma completa', classid: 'k2', entireclass: true });
  db.cards.push({ id: 'nc', lessonid: 'n', period: '' });
  const P = loadPanel(db);
  P.I.S.gsh = 'x';
  P.I.S.prevXml = prevXml([['ECA1 - Cálculo I', [4]]]);
  await P.I.planPrevious();
  assert.equal(P.I.S.prevPlan.turmas.length, 1);
  assert.equal(P.I.S.prevPlan.fresh.length, 0);
});

/** Reload helper: same server and browser storage, compare again so the records load. */
async function reload(P, pairs) {
  const R = loadPanel(P.db, null, P.store);
  R.I.S.gsh = 'x';
  R.I.S.prevXml = prevXml(pairs);
  await R.I.planPrevious();
  return R;
}

test('an undo that can never match is not a dead end: "Descartar registro" unblocks new switches', async () => {
  let swallow = true;
  const P = await planned([lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)], [['ECA1 - Física I', [5]]], {
    before: (d) => {
      if (d.op !== 'remove' || !swallow) return undefined;
      P.db.lessons = P.db.lessons.filter((l) => !d.data.ids.includes(l.id)); // committed…
      P.db.cards = P.db.cards.filter((c) => !d.data.ids.includes(c.lessonid));
      throw new Error('Failed to fetch'); // …but the answer was lost
    }
  });
  await P.I.applyPrevBlocks();
  swallow = false;
  const n = writes(P.calls);
  await P.I.undoPrevBlocks();
  assert.equal(writes(P.calls), n, 'undo refuses: the removed lesson is not in the record');
  assert.match(P.I.S.message.text, /Descartar registro/);
  P.I.discardPrevBackup();
  assert.equal(P.I.S.prevBackups.length, 0);
  assert.equal(JSON.parse(P.store['edu-tools-prev-backups-Fake 2027-1']).records.length, 0);
  assert.equal(P.I.S.audit.at(-1).action, 'discard-undo-record');
});

test('undo refuses (no writes) when a lesson added by the switch was deleted by hand', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  await P.I.applyPrevBlocks();
  const added = P.I.S.prevBackups.at(-1).items[0].added[0];
  P.db.lessons = P.db.lessons.filter((l) => l.id !== added);
  P.db.cards = P.db.cards.filter((c) => c.lessonid !== added);
  const n = writes(P.calls);
  await P.I.undoPrevBlocks();
  assert.equal(writes(P.calls), n);
  assert.equal(P.I.S.message.kind, 'error');
});

test('two switches of the same pair: undoing both restores the original (ids remapped)', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  await P.I.applyPrevBlocks();
  P.I.S.prevXml = prevXml([['ECA1 - Cálculo I', [2, 2]]]);
  await P.I.planPrevious();
  P.I.S.prevPlan.blocks.forEach((r) => { P.I.S.prevChoices[r.key] = 'old'; });
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '2x2', periods: 4, cards: 2 });
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
});

test('if the undo record cannot be saved, the message says not to reload', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]],
    { before: (d) => (d.op === 'add' ? { ok: true, status: 200, json: async () => ({ e: '5096273150' }) } : undefined) });
  P.store.__failSet = true;
  await P.I.applyPrevBlocks();
  assert.match(P.I.S.message.text, /NÃO recarregue/);
  assert.doesNotMatch(P.I.S.message.text, /fica salvo/);
});

test('two tabs of the same timetable keep both undo records', async () => {
  const A = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  const B = loadPanel(A.db, null, A.store);
  B.I.S.gsh = 'x';
  B.I.S.prevXml = prevXml([['ECA1 - Física I', [5]]]);
  await B.I.planPrevious();
  B.I.S.prevPlan.blocks.forEach((r) => { B.I.S.prevChoices[r.key] = 'old'; });
  await A.I.applyPrevBlocks();
  assert.equal(A.I.S.message.kind, 'ok', A.I.S.message.text);
  await B.I.applyPrevBlocks();
  assert.equal(B.I.S.message.kind, 'ok', B.I.S.message.text);
  const R = await reload(A, [['ECA1 - Cálculo I', [3, 1]]]);
  assert.equal(R.I.S.prevBackups.length, 2);
});

test('a successful switch stays successful after a reload (new switches allowed)', async () => {
  const P = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  await P.I.applyPrevBlocks();
  const R = await reload(P, [['ECA1 - Física I', [5]]]);
  R.I.S.prevPlan.blocks.forEach((r) => { R.I.S.prevChoices[r.key] = 'old'; });
  await R.I.applyPrevBlocks();
  assert.equal(R.I.S.message.kind, 'ok', R.I.S.message.text);
});

test('a removal by the switch survives a reload, so undo after reload re-adds it', async () => {
  const P = await planned([lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)], [['ECA1 - Física I', [5]]]);
  await P.I.applyPrevBlocks();
  const R = await reload(P, [['ECA1 - Física I', [5]]]);
  await R.I.undoPrevBlocks();
  assert.equal(R.I.S.message.kind, 'ok', R.I.S.message.text);
  assert.deepEqual(shape(R.db, 's2'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
});

test('undo progress survives a reload mid-undo (no duplicate re-add on retry)', async () => {
  let failRemove = false;
  const P = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)],
    [['ECA1 - Cálculo I', [3, 1]], ['ECA1 - Física I', [5]]],
    { before: (d) => (failRemove && d.op === 'remove' ? { ok: true, status: 200, json: async () => ({ e: '5096273150' }) } : undefined) });
  await P.I.applyPrevBlocks();
  failRemove = true;
  await P.I.undoPrevBlocks(); // re-adds Física's lesson, then the remove fails
  const R = await reload(P, [['ECA1 - Física I', [5]]]);
  await R.I.undoPrevBlocks();
  assert.equal(R.I.S.message.kind, 'ok', R.I.S.message.text);
  assert.deepEqual(shape(R.db, 's2'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
  assert.deepEqual(shape(R.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
});

test('a failed re-read after undo is reported, not hidden behind "Desfeito"', async () => {
  let fetches = 0, failAfter = Infinity;
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [2, 2]]], {
    before: (d) => { if (d.op === 'fetch' && ++fetches > failAfter) throw new Error('Document was closed'); }
  });
  await P.I.applyPrevBlocks();
  failAfter = fetches + 2; // pre-check + verify succeed, the re-plan fails
  await P.I.undoPrevBlocks();
  assert.match(P.I.S.message.text, /Desfeito.*Releitura falhou/);
});

test('seminargroup "" and null count as the same (no false verify failure)', async () => {
  const P = await planned([lesson('a', 's1', 4, 1, { seminargroup: '' })], [['ECA1 - Cálculo I', [3, 1]]]);
  await P.I.applyPrevBlocks(); // the fake server adds lessons with seminargroup null
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
});

/** Compare with new previous-timetable pairs, choose "Antiga" for all, switch; must verify. */
async function switchTo(P, pairs) {
  P.I.S.prevXml = prevXml(pairs);
  await P.I.planPrevious();
  P.I.S.prevPlan.blocks.forEach((r) => { P.I.S.prevChoices[r.key] = 'old'; });
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
}
const undoOk = async (P) => { await P.I.undoPrevBlocks(); assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text); };

test('stack: a lesson kept by the older switch and removed by the newer one is remapped', async () => {
  const P = loadPanel(doc([lesson('a', 's1', 3, 1), lesson('b', 's1', 2, 1)]));
  P.I.S.gsh = 'x';
  await switchTo(P, [['ECA1 - Cálculo I', [4, 1]]]);
  await switchTo(P, [['ECA1 - Cálculo I', [5]]]);
  await undoOk(P);
  await undoOk(P);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
});

test('stack: a restored id removed again and re-added is remapped in older records', async () => {
  const P = loadPanel(doc([lesson('a', 's1', 3, 1), lesson('b', 's1', 2, 1)]));
  P.I.S.gsh = 'x';
  await switchTo(P, [['ECA1 - Cálculo I', [4, 1]]]);
  await switchTo(P, [['ECA1 - Cálculo I', [3, 2]]]);
  await switchTo(P, [['ECA1 - Cálculo I', [5]]]);
  await undoOk(P);
  await switchTo(P, [['ECA1 - Cálculo I', [5]]]);
  await undoOk(P);
  await undoOk(P);
  await undoOk(P);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
});

/** Switch with an add that reports one extra id; the extra lesson is created in `extraSubject`. */
async function switchWithOrphan(extraSubject) {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]], {
    before: (d) => {
      if (d.op !== 'add') return undefined;
      P.db.lessons.push(lesson('x1', 's1', 1, 1), lesson('x2', extraSubject, 1, 1));
      P.db.cards.push({ id: 'x1c', lessonid: 'x1', period: '' }, { id: 'x2c', lessonid: 'x2', period: '' });
      return { ok: true, status: 200, json: async () => ({ r: { data: ['x1', 'x2'] } }) };
    }
  });
  await P.I.applyPrevBlocks();
  return P;
}

test('an orphan deleted by hand does not make undo fail forever', async () => {
  const P = await switchWithOrphan('s1');
  P.db.lessons = P.db.lessons.filter((l) => l.id !== 'x2');
  P.db.cards = P.db.cards.filter((c) => c.lessonid !== 'x2');
  await undoOk(P);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
});

test('an orphan outside the switched pairs is removed by undo and audited', async () => {
  const P = await switchWithOrphan('s2');
  await undoOk(P);
  assert.equal(P.db.lessons.some((l) => l.id === 'x2'), false);
  assert.ok(P.I.S.audit.some((a) => a.action === 'undo-lesson-blocks-from-previous' && a.orphans.includes('x2')));
});

test('two tabs: a record undone in one tab does not come back from the other', async () => {
  const A = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  await A.I.applyPrevBlocks();
  const B = await reload(A, [['ECA1 - Cálculo I', [3, 1]]]);
  await undoOk(B);
  await switchTo(A, [['ECA1 - Física I', [5]]]);
  assert.deepEqual([...A.I.S.prevBackups.map((b) => b.items[0].subject)], ['ECA1 - Física I']);
});

test('two tabs: a failed switch in one tab blocks new switches in the other', async () => {
  let fail = false;
  const A = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)], [['ECA1 - Cálculo I', [3, 1]]],
    { before: (d) => (fail && d.op === 'add' ? { ok: true, status: 200, json: async () => ({ e: 'boom' }) } : undefined) });
  const B = await reload(A, [['ECA1 - Física I', [5]]]);
  B.I.S.prevPlan.blocks.forEach((r) => { B.I.S.prevChoices[r.key] = 'old'; });
  fail = true;
  await A.I.applyPrevBlocks();
  fail = false;
  const n = writes(A.calls);
  await B.I.applyPrevBlocks();
  assert.equal(writes(A.calls), n);
  assert.match(B.I.S.message.text, /não terminou conferida/);
});

test('a failed save at the end of an undo is reported', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  await P.I.applyPrevBlocks();
  P.store.__failSet = true;
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'error');
  assert.match(P.I.S.message.text, /Desfeito.*não consegui gravar/);
});

test('undo confirm warns when the record was made under another ttgpid; discard warns about older records', async () => {
  const P = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  await P.I.applyPrevBlocks();
  await switchTo(P, [['ECA1 - Cálculo I', [4]]]);
  P.I.S.ttgpid = '999';
  P.I.onAction('undoPrevBlocks');
  assert.match(P.I.S.confirm.text, /ttgpid 1 \(agora 999\)/);
  P.I.S.confirm = null;
  P.I.onAction('discardPrevBackup');
  assert.match(P.I.S.confirm.text, /mais antigas/);
});

test('two tabs: a stale tab saving after newer undo progress does not roll that progress back', async () => {
  let failRemove = false;
  const db = doc([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1), lesson('d', 's3', 4, 1)]);
  db.subjects.push({ id: 's3', name: 'ECA1 - Química I', short: 'ECA1-QI' });
  const A = loadPanel(db, { before: (d) => (failRemove && d.op === 'remove' ? { ok: true, status: 200, json: async () => ({ e: '5096273150' }) } : undefined) });
  A.I.S.gsh = 'x';
  await switchTo(A, [['ECA1 - Cálculo I', [3, 1]], ['ECA1 - Física I', [5]]]);
  const B = await reload(A, [['ECA1 - Química I', [2, 2]]]);
  B.I.S.prevPlan.blocks.forEach((r) => { B.I.S.prevChoices[r.key] = 'old'; });
  failRemove = true;
  await A.I.undoPrevBlocks(); // re-adds Física's lesson, then fails
  failRemove = false;
  await B.I.applyPrevBlocks(); // B saves with its stale copy of A's record
  const R = await reload(A, [['ECA1 - Física I', [5]]]);
  await undoOk(R); // B's switch
  await undoOk(R); // A's half-undone switch
  assert.deepEqual(shape(R.db, 's2'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
});

test('a stale tab finishes an undo another tab started', async () => {
  let failRemove = false;
  const A = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)],
    [['ECA1 - Cálculo I', [3, 1]], ['ECA1 - Física I', [5]]],
    { before: (d) => (failRemove && d.op === 'remove' ? { ok: true, status: 200, json: async () => ({ e: '5096273150' }) } : undefined) });
  await A.I.applyPrevBlocks();
  const B = await reload(A, [['ECA1 - Física I', [5]]]); // B loads the record now
  failRemove = true;
  await A.I.undoPrevBlocks();
  failRemove = false;
  await undoOk(B);
  assert.deepEqual(shape(B.db, 's2'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
});

test('a failed record that is not the newest still blocks new switches', async () => {
  let fail = true;
  const P = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)], [['ECA1 - Cálculo I', [3, 1]]],
    { before: (d) => (fail && d.op === 'add' ? { ok: true, status: 200, json: async () => ({ e: 'boom' }) } : undefined) });
  await P.I.applyPrevBlocks();
  fail = false;
  P.I.S.prevBackups.unshift(P.I.S.prevBackups.pop()); // the failed record is now the older one
  P.I.S.prevBackups[0].at = '2000-01-01T00:00:00.000Z';
  const n = writes(P.calls);
  P.I.S.prevXml = prevXml([['ECA1 - Física I', [5]]]);
  await P.I.planPrevious();
  P.I.S.prevPlan.blocks.forEach((r) => { P.I.S.prevChoices[r.key] = 'old'; });
  P.I.S.prevBackups.push({ id: 'ok-1', at: '2999-01-01T00:00:00.000Z', ttgpid: '1', failed: false, orphans: [], items: [] });
  await P.I.applyPrevBlocks();
  assert.equal(writes(P.calls), n);
});

test('older records remapped by an undo are saved (undo the older one after a reload)', async () => {
  const P = loadPanel(doc([lesson('a', 's1', 4, 1)]));
  P.I.S.gsh = 'x';
  await switchTo(P, [['ECA1 - Cálculo I', [3, 1]]]);
  await switchTo(P, [['ECA1 - Cálculo I', [2, 2]]]);
  await undoOk(P);
  const R = await reload(P, [['ECA1 - Cálculo I', [3, 1]]]);
  await undoOk(R);
  assert.deepEqual(shape(R.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
});

test('undo audit keeps orphans that were already deleted by hand', async () => {
  const P = await switchWithOrphan('s1');
  P.db.lessons = P.db.lessons.filter((l) => l.id !== 'x2');
  P.db.cards = P.db.cards.filter((c) => c.lessonid !== 'x2');
  await undoOk(P);
  assert.ok(P.I.S.audit.some((a) => a.action === 'undo-lesson-blocks-from-previous' && a.orphans.includes('x2')));
});

test('undo refuses when an orphan outside the pairs got a placed card', async () => {
  const P = await switchWithOrphan('s2');
  P.db.cards.find((c) => c.lessonid === 'x2').period = '3';
  const n = writes(P.calls);
  await P.I.undoPrevBlocks();
  assert.equal(writes(P.calls), n);
  assert.match(P.I.S.message.text, /cartão alocado/);
});

/** Two tabs: A switches Cálculo, then B switches Física; A still shows only its own record. */
async function twoTabRecords() {
  const A = await planned([lesson('a', 's1', 4, 1), lesson('b', 's2', 3, 1), lesson('c', 's2', 2, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  await A.I.applyPrevBlocks();
  const B = await reload(A, [['ECA1 - Física I', [5]]]);
  B.I.S.prevPlan.blocks.forEach((r) => { B.I.S.prevChoices[r.key] = 'old'; });
  await B.I.applyPrevBlocks();
  assert.equal(B.I.S.message.kind, 'ok', B.I.S.message.text);
  return { A, B };
}

test('two tabs: discard acts only on the record the operator confirmed', async () => {
  const { A } = await twoTabRecords();
  A.I.onAction('discardPrevBackup');
  A.I.onAction('confirm');
  assert.match(A.I.S.message.text, /lista de trocas mudou/);
  const stored = JSON.parse(A.store['edu-tools-prev-backups-Fake 2027-1']);
  assert.equal(stored.records.length, 2, 'nothing discarded');
});

test('two tabs: undo acts only on the record the operator confirmed', async () => {
  const { A } = await twoTabRecords();
  A.I.onAction('undoPrevBlocks');
  const n = writes(A.calls);
  await A.I.onAction('confirm');
  assert.equal(writes(A.calls), n);
  assert.match(A.I.S.message.text, /lista de trocas mudou/);
});

test('two tabs: undo of a record already undone in the other tab says so (no crash)', async () => {
  const A = await planned([lesson('a', 's1', 4, 1)], [['ECA1 - Cálculo I', [3, 1]]]);
  await A.I.applyPrevBlocks();
  const B = await reload(A, [['ECA1 - Cálculo I', [3, 1]]]);
  await undoOk(B);
  A.I.onAction('undoPrevBlocks');
  await A.I.onAction('confirm');
  assert.match(A.I.S.message.text, /já foi desfeito/);
});

// ---------------------------------------------------------------- "Não estão neste horário" → Adicionar

/** Load, set the previous timetable, compare, and tick "Adicionar" on every addable absent row. */
async function plannedAdds(db, pairs, hooks, store) {
  const P = loadPanel(db, hooks, store);
  P.I.S.gsh = 'abcdef12';
  P.I.S.prevXml = prevXml(pairs);
  await P.I.planPrevious();
  P.I.S.prevPlan.absent.forEach((r) => { if (r.add && r.add.ok) P.I.S.prevAdds[r.addKey] = true; });
  return P;
}

test('add: an existing subject without lessons gets the old blocks; undo removes them and keeps the subject', async () => {
  const P = await plannedAdds(doc([lesson('a', 's1', 2, 1)]), [['ECA1 - Cálculo I', [2]], ['ECA1 - Física I', [2, 2]]]);
  const r = P.I.S.prevPlan.absent[0];
  assert.equal(r.add.ok, true, r.add.why);
  assert.equal(r.add.subjectId, 's2');
  await P.I.applyPrevAdds();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's2'), { lessons: '2x2', periods: 4, cards: 2 });
  const l = P.db.lessons.find((x) => x.subjectid === 's2');
  assert.deepEqual([...l.teacherids, ...l.groupids, ...l.classids], ['t1', 'g1', 'k1']);
  assert.ok(P.I.S.audit.some((a) => a.action === 'lesson-from-previous' && a.verifyOk));
  assert.equal(P.I.S.prevPlan.absent.length, 0);
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.equal(shape(P.db, 's2').lessons, '');
  assert.ok(P.db.subjects.some((s) => s.id === 's2'));
  assert.equal(P.I.S.prevBackups.length, 0);
});

test('add: a missing subject is created (XML short, no distribution) and undo removes it with its lessons', async () => {
  const P = await plannedAdds(doc([]), [['ECA1 - Química Geral', [3, 2], { short: 'ECA1-QG' }]]);
  await P.I.applyPrevAdds();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  const s = P.db.subjects.find((x) => x.name === 'ECA1 - Química Geral');
  assert.equal(s.short, 'ECA1-QG');
  assert.equal(s.constraints.distributionlevel, 'off');
  assert.equal(shape(P.db, s.id).lessons, '2x1 3x1');
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.ok(!P.db.subjects.some((x) => x.id === s.id));
  assert.equal(P.db.lessons.length, 0);
});

test('add: a teacher is matched by full name when the XML short differs', async () => {
  const P = await plannedAdds(doc([]), [['ECA1 - Física I', [2], { teacherRefs: [{ name: 'Beto Lima', short: 'B. Lima' }] }]]);
  assert.deepEqual([...P.I.S.prevPlan.absent[0].add.teacherIds], ['t2']);
});

test('add: an unknown teacher or a taken short makes the row not addable (no writes)', async () => {
  const P = await plannedAdds(doc([]), [
    ['ECA1 - Física I', [2], { teacherRefs: [{ name: 'Maria Ninguém', short: 'Maria' }] }],
    ['ECA1 - Outra', [2], { short: 'ECA1-FI' }]
  ]);
  const [a, b] = P.I.S.prevPlan.absent;
  assert.equal(a.add.ok, false);
  assert.match(a.add.why, /professor "Maria Ninguém" não encontrado/);
  assert.equal(b.add.ok, false);
  assert.match(b.add.why, /abreviatura "ECA1-FI"/);
  P.I.S.prevAdds[a.addKey] = true;
  assert.equal(P.I.prevToAdd().length, 0);
});

test('add: a subject created by hand after "Comparar" stops the add before any write', async () => {
  const P = await plannedAdds(doc([]), [['ECA1 - Química Geral', [2], { short: 'ECA1-QG' }]]);
  P.db.subjects.push({ id: 'sx', name: 'ECA1 - Química Geral', short: 'X' });
  const before = writes(P.calls);
  await P.I.applyPrevAdds();
  assert.equal(P.I.S.message.kind, 'error');
  assert.match(P.I.S.message.text, /Nada foi gravado/);
  assert.equal(writes(P.calls), before);
});

test('add: a failure after the subject was created is undone (subject removed) and blocks new writes until then', async () => {
  const P = await plannedAdds(doc([]), [['ECA1 - Química Geral', [2], { short: 'ECA1-QG' }]], {
    before: (d) => (d.op === 'add' && d.data.table === 'lessons' ? { ok: true, status: 200, json: async () => ({ e: 'boom' }) } : undefined)
  });
  await P.I.applyPrevAdds();
  assert.equal(P.I.S.message.kind, 'error');
  assert.ok(P.db.subjects.some((x) => x.name === 'ECA1 - Química Geral'));
  assert.ok(P.I.S.prevBackups[0].failed);
  P.I.S.prevAdds[P.I.S.prevPlan.absent[0].addKey] = true;
  const n = writes(P.calls);
  await P.I.applyPrevAdds();
  assert.match(P.I.S.message.text, /não terminou conferida/);
  assert.equal(writes(P.calls), n);
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.ok(!P.db.subjects.some((x) => x.name === 'ECA1 - Química Geral'));
  assert.equal(P.I.S.prevBackups.length, 0);
});

test('add: two groups of one new subject share a single created subject', async () => {
  const db = doc([]);
  db.groups.push({ id: 'g2', name: 'Grupo 1', classid: 'k1', entireclass: false });
  const P = await plannedAdds(db, [
    ['ECA1 - Química Geral', [2], { short: 'ECA1-QG' }],
    ['ECA1 - Química Geral', [2], { short: 'ECA1-QG', labels: ['ECA-1AN/G1'] }]
  ]);
  assert.equal(P.I.prevToAdd().length, 2);
  await P.I.applyPrevAdds();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  const made = P.db.subjects.filter((x) => x.name === 'ECA1 - Química Geral');
  assert.equal(made.length, 1);
  assert.deepEqual(P.db.lessons.map((l) => l.groupids[0]).sort(), ['g1', 'g2']);
});

test('add: undo keeps a created subject that another lesson uses now', async () => {
  const P = await plannedAdds(doc([]), [['ECA1 - Química Geral', [2], { short: 'ECA1-QG' }]]);
  await P.I.applyPrevAdds();
  const s = P.db.subjects.find((x) => x.name === 'ECA1 - Química Geral');
  P.db.lessons.push(lesson('hand', s.id, 1, 0, { groupids: ['gX'] }));
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.match(P.I.S.message.text, /ficou/);
  assert.ok(P.db.subjects.some((x) => x.id === s.id));
  assert.deepEqual(P.db.lessons.map((l) => l.id), ['hand']);
});

test('add: undo record survives a reload and the subject removal can be retried', async () => {
  const store = {};
  let failRemove = true;
  const hooks = { before: (d) => (failRemove && d.op === 'remove' && d.data.table === 'subjects' ? { ok: true, status: 200, json: async () => ({ e: 'boom' }) } : undefined) };
  const P = await plannedAdds(doc([]), [['ECA1 - Química Geral', [2], { short: 'ECA1-QG' }]], hooks, store);
  await P.I.applyPrevAdds();
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'error');
  assert.equal(P.db.lessons.length, 0);
  failRemove = false;
  const Q = loadPanel(P.db, hooks, store);
  Q.I.S.gsh = 'abcdef12';
  Q.I.S.prevXml = prevXml([['ECA1 - Química Geral', [2], { short: 'ECA1-QG' }]]);
  await Q.I.planPrevious();
  await Q.I.undoPrevBlocks();
  assert.equal(Q.I.S.message.kind, 'ok', Q.I.S.message.text);
  assert.ok(!Q.db.subjects.some((x) => x.name === 'ECA1 - Química Geral'));
});

// ---------------------------------------------------------------- "Carga diferente" → Manter / Antiga

/** Load, compare, and choose "Antiga" on every "Carga diferente" row. */
async function plannedLoad(lessons, pairs) {
  const P = loadPanel(doc(lessons));
  P.I.S.gsh = 'abcdef12';
  P.I.S.prevXml = prevXml(pairs);
  await P.I.planPrevious();
  P.I.S.prevPlan.load.forEach((r) => { P.I.S.prevChoices[r.key] = 'old'; });
  return P;
}

test('load: "Antiga" raises the load to the old blocks; undo restores the current load', async () => {
  const P = await plannedLoad([lesson('a', 's1', 2, 1)], [['ECA1 - Cálculo I', [3, 2]]]);
  assert.equal(P.I.S.prevPlan.load.length, 1);
  assert.equal(P.I.prevToSwitch().length, 1);
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
  assert.equal(P.I.S.prevPlan.load.length, 0);
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '2x1', periods: 2, cards: 1 });
});

test('load: "Antiga" lowers the load (surplus lessons removed); undo re-adds them', async () => {
  const P = await plannedLoad([lesson('a', 's1', 3, 1), lesson('b', 's1', 2, 1)], [['ECA1 - Cálculo I', [2]]]);
  await P.I.applyPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '2x1', periods: 2, cards: 1 });
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '2x1 3x1', periods: 5, cards: 2 });
});

test('load: "Manter" (no choice) writes nothing; a placed card or mixed teachers cannot switch', async () => {
  const P = loadPanel(doc([lesson('a', 's1', 2, 1), lesson('b', 's2', 2, 1), lesson('c', 's2', 1, 1, { teacherids: ['t2'] })]));
  P.db.cards.find((c) => c.lessonid === 'a').period = '3';
  P.I.S.gsh = 'abcdef12';
  P.I.S.prevXml = prevXml([['ECA1 - Cálculo I', [3]], ['ECA1 - Física I', [2]]]);
  await P.I.planPrevious();
  assert.equal(P.I.S.prevPlan.load.length, 2);
  assert.equal(P.I.prevToSwitch().length, 0);
  P.I.S.prevPlan.load.forEach((r) => { P.I.S.prevChoices[r.key] = 'old'; });
  assert.equal(P.I.prevToSwitch().length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(P.I.S.prevPlan.load.map((r) => [r.placed, r.mixed]))), [[true, false], [false, true]]);
});

test('load: a change after "Comparar" stops the switch before any write', async () => {
  const P = await plannedLoad([lesson('a', 's1', 2, 1)], [['ECA1 - Cálculo I', [3]]]);
  P.db.lessons[0].durationperiods = 1;
  const n = writes(P.calls);
  await P.I.applyPrevBlocks();
  assert.match(P.I.S.message.text, /Nada foi gravado/);
  assert.equal(writes(P.calls), n);
});

test('load: an "Antiga" choice survives "Comparar de novo"', async () => {
  const P = await plannedLoad([lesson('a', 's1', 2, 1)], [['ECA1 - Cálculo I', [3]]]);
  await P.I.planPrevious();
  assert.equal(P.I.prevToSwitch().length, 1);
});

// ---------------------------------------------------------------- Criar aulas → "Ajustar" existing lessons

/** Plan Criar aulas for one CSV row of Cálculo I (ECA-1AN) over the given lessons and manual blocks. */
async function plannedLessons(lessons, row = {}, blocks = {}) {
  const P = loadPanel(doc(lessons));
  P.I.S.gsh = 'x';
  P.I.S.docName = 'Fake 2027-1';
  P.I.S.csv = { disciplinas: [Object.assign({ disciplina: 'Cálculo I', turma: 'ECA-1AN', professorS1: 'Ana Souza', professorS2: null,
    totalPeriodosSemanais: 4, duracaoEad: 0, oferta: ['S1'] }, row)] };
  P.I.S.manualMap = { subjects: {}, rooms: {}, lessons: {}, blocks };
  P.I.S.manualMapKey = 'edu-tools-manual-map-Fake 2027-1';
  await P.I.planLessons();
  assert.ok(P.I.S.lessonPlan, P.I.S.message && P.I.S.message.text);
  return P;
}

test('Ajustar: manual blocks re-block the existing lesson; undo restores it', async () => {
  const P = await plannedLessons([lesson('a', 's1', 4, 1)], {}, { 'eca1 calculo i|4': '2+2' });
  assert.equal(P.I.S.lessonPlan.toReblock.length, 1);
  await P.I.applyReblockLessons();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '2x2', periods: 4, cards: 2 });
  assert.equal(P.I.S.lessonPlan.toReblock.length, 0, 're-planned: nothing left to adjust');
  assert.ok(P.I.S.audit.some((a) => a.action === 'lesson-blocks-from-plan' && a.verifyOk));
  await P.I.undoPrevBlocks();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '4x1', periods: 4, cards: 1 });
});

test('Ajustar: column D (2 pres./1 semi-pres.) lowers an existing 3-period lesson to 2', async () => {
  const P = await plannedLessons([lesson('a', 's1', 3, 1)], { totalPeriodosSemanais: 3, periodosPresenciais: 2, periodosSemiPresenciais: 1 });
  assert.equal(P.I.S.lessonPlan.toReblock.length, 1);
  await P.I.applyReblockLessons();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '2x1', periods: 2, cards: 1 });
});

test('Ajustar: a placed card or another row\'s lesson in the pair is not adjustable (reported)', async () => {
  const P = await plannedLessons([lesson('a', 's1', 4, 1)], {}, { 'eca1 calculo i|4': '2+2' });
  P.db.cards.find((c) => c.lessonid === 'a').period = '2';
  await P.I.planLessons();
  assert.equal(P.I.S.lessonPlan.toReblock.length, 0);
  assert.ok(P.I.S.lessonPlan.info.some((x) => /não ajustável: cartão já alocado/.test(x)), P.I.S.lessonPlan.info.join('\n'));
  const Q = await plannedLessons([lesson('a', 's1', 4, 1), lesson('b', 's1', 4, 1, { teacherids: ['t2'] })], {}, { 'eca1 calculo i|4': '2+2' });
  assert.equal(Q.I.S.lessonPlan.toReblock.length, 0);
  assert.ok(Q.I.S.lessonPlan.info.some((x) => /há aulas de outra linha/.test(x)), Q.I.S.lessonPlan.info.join('\n'));
});

test('Ajustar: a change after "Comparar" stops before any write', async () => {
  const P = await plannedLessons([lesson('a', 's1', 4, 1)], {}, { 'eca1 calculo i|4': '2+2' });
  P.db.lessons[0].count = 2;
  const n = writes(P.calls);
  await P.I.applyReblockLessons();
  assert.match(P.I.S.message.text, /Nada foi gravado/);
  assert.equal(writes(P.calls), n);
});

test('Ajustar: the default cut is listed but not ticked; a tick survives "Comparar de novo"', async () => {
  const P = await plannedLessons([lesson('a', 's1', 4, 1)]); // default 4 → 2+2, no manual blocks
  const r = P.I.S.lessonPlan.toReblock[0];
  assert.equal(r.manual || r.loadChange, false);
  assert.equal(P.I.S.reblockPick[r.key], false);
  const n = writes(P.calls);
  P.I.onAction('reblockLessons');
  assert.match(P.I.S.confirm.text, /Ajustar 0 aula/);
  P.I.S.confirm = null;
  P.I.S.reblockPick[r.key] = true;
  await P.I.planLessons();
  assert.equal(P.I.S.reblockPick[r.key], true);
  await P.I.applyReblockLessons();
  assert.equal(P.I.S.message.kind, 'ok', P.I.S.message.text);
  assert.ok(writes(P.calls) > n);
  assert.deepEqual(shape(P.db, 's1'), { lessons: '2x2', periods: 4, cards: 2 });
});

test('Ajustar: a pair switched to the previous timetable is listed but not ticked', async () => {
  const P = await plannedLessons([lesson('a', 's1', 2, 1)], { totalPeriodosSemanais: 1 });
  P.I.S.prevXml = prevXml([['ECA1 - Cálculo I', [2]]]);
  P.I.S.prevBackups.push({ id: 'r1', at: '2026-01-01', kind: undefined, failed: false, items: [{ subjectid: 's1', groupids: ['g1'], before: [], added: [], removed: [], restored: [] }] });
  P.I.S.reblockPick = {};
  await P.I.planLessons();
  const r = P.I.S.lessonPlan.toReblock[0];
  assert.equal(r.loadChange, true);
  assert.equal(r.fromPrev, true);
  assert.equal(P.I.S.reblockPick[r.key], false);
});

test('Blocos…: a row changed in the modal (even back to the default cut) is ticked in "Ajustar"', async () => {
  const P = await plannedLessons([lesson('a', 's1', 4, 1)], {}, { 'eca1 calculo i|4': '3+1' });
  // Existing 4×1; saved choice 3+1; the operator picks 2+2 (= default, so it is not stored as manual).
  P.I.S.reblockPick[P.I.S.lessonPlan.toReblock[0].key] = false; // the operator had unticked it
  const sel = { value: '2+2', getAttribute: (k) => ({ 'data-key': 'eca1 calculo i|4', 'data-default': '2+2', 'data-initial': '3+1' })[k] };
  P.I.UI.shadow = { querySelectorAll: () => { P.I.UI.shadow = null; return [sel]; } };
  await P.I.applyBlockResolver();
  const r = P.I.S.lessonPlan.toReblock[0];
  assert.equal(r.manual, false);
  assert.equal(P.I.S.reblockPick[r.key], true);
});

test('Preferências: "Garantia de 1 dia Livre" is not managed (left as it is, even for whoever waived)', async () => {
  const db = doc([]);
  db.cardrelationships = [
    { id: 'r1', note: 'Regra Geral 1: Tentativa segundo dia livre (efetivo)', typ: 'a_0', teacherids: [], disabled: true },
    { id: 'r2', note: 'Regra Geral 2: Máximo de 4 Períodos Consecutivos', typ: 'a_6', teacherids: [], disabled: true },
    { id: 'r3', note: 'Regra Geral 2: Jornada máxima 8h', typ: 'a_19', teacherids: [], disabled: true },
    { id: 'r4', note: 'Regra 2: Evita mais de 3 perídos (blocos de 4+ da mesma disciplina)', typ: 'a_10', teacherids: [], disabled: true },
    { id: 'r5', note: 'Capacitação: 2 dias Livres', typ: 'a_0', teacherids: [], disabled: true },
    { id: 'r6', note: 'Preparação Segunda OU Sexta', typ: 'a_0', teacherids: [], disabled: true },
    { id: 'g', note: 'Garantia de 1 dia Livre', typ: 'a_0', teacherids: ['t2'], disabled: false }
  ];
  const P = loadPanel(db);
  P.I.S.gsh = 'abcdef12';
  // Columns A..R; Ana answers Regra 1 with preparation Segunda, Sexta and waives it (G); Beto has no answer.
  const row = (cells) => { const r = new Array(18).fill(''); Object.entries(cells).forEach(([i, v]) => { r[i] = v; }); return r.map((c) => '"' + c + '"').join(','); };
  const csv = [row({ 0: 'Carimbo', 1: 'E-mail', 2: 'Nome', 3: 'Escolha a regra', 4: 'Dias de preparação' }),
    row({ 0: '20/10/2026 06:32:25', 1: 'ana@x', 2: 'Ana Souza', 3: 'Regra Geral 1', 4: 'Segunda, Sexta', 6: 'Sim, abdico' })].join('\n');
  P.I.S.prefsCsv = P.I.parsePreferences(csv, 'form.csv');
  await P.I.planPreferences();
  const p = P.I.S.prefPlan;
  assert.ok(p, 'plan built');
  assert.ok(!p.items.some((i) => i.id === 'g'), 'Garantia must not be in the managed relations');
  assert.ok(!p.issues.concat(p.info).some((x) => /Garantia/.test(x)), p.issues.concat(p.info).join('\n'));
  assert.deepEqual([...p.items.find((i) => i.id === 'r6').after].sort(), ['t1', 't2']);
});

test('creating meeting subjects blocks every slot outside the meeting', async () => {
  const db = doc([]);
  db.classrooms = [{ id: 'aud', name: 'Auditório' }, { id: 's05', short: 'S05' }];
  db.periods = [
    { period: 5, short: 'M5' }, { period: 6, short: 'M6' },
    { period: 11, short: 'T5' }, { period: 12, short: 'T6' }
  ];
  const { I } = loadPanel(db);
  I.S.gsh = 'abcdef12';
  I.S.docName = 'Meetings';
  I.S.prefsCsv = { answers: [] };
  await I.onAction('planMeeting');
  I.onAction('mteach:ensino:t1', { checked: true });

  for (const [kind, short, day, first] of [['docente', 'RD', 2, 11], ['ensino', 'RE', 1, 5]]) {
    I.onAction('meeting:' + kind);
    await I.onAction('confirm');
    assert.equal(I.S.message.kind, 'ok', I.S.message.text);
    const { timeoff } = db.subjects.find((subject) => subject.short === short);
    const unavailable = '0'.repeat(19);
    const expected = Array(5).fill(unavailable);
    expected[day] = '0'.repeat(first) + '11' + '0'.repeat(17 - first);
    assert.deepEqual(timeoff, [[expected]]);
  }
});

test('bulk timeoff matches by name or abbreviation and applies a mixed batch with undo', async () => {
  const db = doc([]);
  const full = [[['1']]];
  const existing = [[[...Array(4).fill('1'.repeat(19)), '1'.repeat(13) + '0' + '1'.repeat(5)]]];
  Object.assign(db.teachers[0], { timeoff: full });
  Object.assign(db.subjects[0], { timeoff: existing });
  db.classrooms = [{ id: db.subjects[0].id, name: 'Laboratório', short: 'LAB', timeoff: full }];
  const { I, calls } = loadPanel(db);
  I.S.gsh = 'abcdef12';
  I.S.docName = 'Fake 2027-1';
  await I.onAction('readBulkTimeoff');
  const bulk = I.bulkTimeoff;
  const matches = I.matchBulkEntities(bulk.entities, 'cálculo|^ana$|^lab$', '', bulk.selected);
  assert.equal(matches.length, 3);
  assert.equal(I.matchBulkEntities(bulk.entities, '^lab$', 'classrooms', bulk.selected).length, 1);
  assert.throws(() => I.matchBulkEntities(bulk.entities, '[', '', bulk.selected), { name: 'SyntaxError' });
  matches.forEach((row) => bulk.selected.add(row.key));
  assert.equal(I.matchBulkEntities(bulk.entities, '^lab$', '', bulk.selected).length, 0);

  bulk.slots.add('1:5');
  bulk.slots.add('4:18');
  bulk.value = '0';
  await I.onAction('previewBulkTimeoff');
  assert.equal(bulk.plan.items.length, 3);
  assert.equal(bulk.plan.items[0].slots.find((slot) => slot.period === 18).label, 'N5');
  I.onAction('applyBulkTimeoff');
  assert.equal(writes(calls), 0);
  await I.onAction('confirm');
  assert.equal(I.S.message.kind, 'ok', I.S.message.text);
  for (const row of [db.subjects[0], db.teachers[0], db.classrooms[0]]) {
    const days = row.timeoff[0][0];
    assert.equal(days[1], '111110' + '1'.repeat(13));
    assert.equal(days[4][18], '0');
  }
  assert.equal(db.subjects[0].timeoff[0][0][4][13], '0');
  assert.equal(db.teachers[0].timeoff[0][0][4][13], '1');
  assert.equal(db.teachers[1].timeoff, undefined);

  I.onAction('undoBulkTimeoff');
  await I.onAction('confirm');
  assert.equal(I.S.message.kind, 'ok', I.S.message.text);
  assert.deepEqual(db.subjects[0].timeoff, existing);
  assert.deepEqual(db.teachers[0].timeoff, full);
  assert.deepEqual(db.classrooms[0].timeoff, full);
});

test('bulk timeoff can restrict availability to selected slots and rejects stale or unknown grids', async () => {
  const db = doc([]);
  db.subjects[0].timeoff = [[['1']]];
  const { I, calls } = loadPanel(db);
  I.S.gsh = 'abcdef12';
  await I.onAction('readBulkTimeoff');
  const bulk = I.bulkTimeoff;
  bulk.selected.add('subjects:s1');
  bulk.slots.add('2:11');
  bulk.slots.add('2:12');
  bulk.value = 'only';
  await I.onAction('previewBulkTimeoff');
  const expected = Array(5).fill('1' + '0'.repeat(18));
  expected[2] = '1' + '0'.repeat(10) + '11' + '0'.repeat(6);
  assert.equal(JSON.stringify(bulk.plan.items[0].after), JSON.stringify([[expected]]));

  db.subjects[0].timeoff = [[['0']]];
  I.onAction('applyBulkTimeoff');
  await I.onAction('confirm');
  assert.match(I.S.message.text, /mudou desde a revisão/);
  assert.equal(writes(calls), 0);

  db.subjects[0].timeoff = [[['1', 'X']]];
  await I.onAction('previewBulkTimeoff');
  assert.match(bulk.plan.issues[0], /formato desconhecido/);
  I.onAction('applyBulkTimeoff');
  assert.equal(I.S.confirm, null);
  assert.equal(writes(calls), 0);
});

test('bulk timeoff preserves compact day defaults and other weeks, and accepts a compressed response', async () => {
  const db = doc([]);
  const before = [[['1', '10?', '1D'], ['1O']]];
  db.teachers[0].timeoff = before;
  const { I } = loadPanel(db, {
    before(desc) {
      if (desc.op !== 'fetch' || db.teachers[0].timeoff === before) return;
      // Mimic the server compressing repeated trailing periods and days.
      const compress = (values) => {
        const array = [...values].map((value) => Array.isArray(value) ? compress(value) : value);
        while (array.length > 1 && JSON.stringify(array.at(-1)) === JSON.stringify(array.at(-2))) array.pop();
        return typeof values === 'string' ? array.join('') : array;
      };
      db.teachers[0].timeoff = compress(db.teachers[0].timeoff.map((weeks) =>
        weeks.map((days) => days.map(compress))));
    }
  });
  I.S.gsh = 'abcdef12';
  await I.onAction('readBulkTimeoff');
  I.bulkTimeoff.selected.add('teachers:t1');
  I.bulkTimeoff.slots.add('3:17');
  await I.onAction('previewBulkTimeoff');
  const { after } = I.bulkTimeoff.plan.items[0];
  assert.equal(after[0][0][1], '10' + '?'.repeat(17));
  assert.equal(after[0][0][4], '1' + 'D'.repeat(18));
  assert.equal(after[0][0][3], '1' + 'D'.repeat(16) + '1D');
  assert.equal(after[0][1][3], '1' + 'O'.repeat(16) + '1O');
  I.onAction('applyBulkTimeoff');
  await I.onAction('confirm');
  assert.equal(I.S.message.kind, 'ok', I.S.message.text);
});
