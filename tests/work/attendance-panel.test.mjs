/** Coverage of the attendance panel's preview, approval and EduPage write boundary. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPanel, lesson, doc } from './panel-harness.mjs';

const csvHeader = 'Carimbo de data/hora,Endereço de e-mail,"MANHÃ [M1] 07:30 - 08:15","NOITE [N0] 18:15 - 19:00"';
const mutations = (panel) => panel.calls.filter((call) => call.op !== 'fetch');

/** Use real period numbers and a legacy grouped attendance shape in a disposable fake document. */
function attendanceDoc(lessons = [], withSubject = true) {
  const db = doc(lessons);
  if (withSubject) db.subjects.push({ id: 'sa', name: 'Atendimento', short: 'Atend' });
  db.periods = [
    { id: '1', period: '1', short: 'M1', starttime: '07:30', endtime: '08:15' },
    { id: '2', period: '2', short: 'M2', starttime: '08:15', endtime: '09:00' },
    { id: '13', period: '13', short: 'N0', starttime: '18:15', endtime: '19:00' }
  ];
  return db;
}

/** Plan through the same UI action used by the manual grid. */
async function planManual(db, slots, hooks) {
  const panel = loadPanel(db, hooks);
  panel.I.S.docName = db.globals[0].tt_name;
  panel.I.S.attendanceMode = 'manual';
  panel.I.S.attendanceInput.teacherId = 't1';
  panel.I.S.attendanceInput.slots = slots;
  await panel.I.onAction('planAttendance');
  return panel;
}

/** Confirm an action through the same footer handler as a click on Confirmar. */
async function confirm(panel, action) {
  panel.I.onAction(action);
  assert.ok(panel.I.S.confirm);
  await panel.I.onAction('confirm');
}

test('legacy CSV keeps newest answers, recognizes a grouped legacy card and resolves a login by selection', async () => {
  const db = attendanceDoc([lesson('legacy', 'sa', 1, 1, { teacherids: ['t1', 't2'], metaclassroomidss: [['*teacher']] })]);
  Object.assign(db.cards[0], { period: '13', days: '01000', weeks: '1', classroomids: [], locked: false });
  const panel = loadPanel(db);
  const csv = [
    csvHeader,
    '02/11/2026 08:00:00,ANA.SOUZA@example.test,,TER',
    '01/11/2026 08:00:00,ana.souza@example.test,"SEG, SEX",',
    '03/11/2026 08:00:00,usuario@example.test,"QUA, QUI",'
  ].join('\n');
  panel.I.S.attendanceInput.csv = panel.T.parseAttendanceCsv(csv);
  await panel.I.planAttendance();
  assert.equal(panel.I.S.attendancePlan.existing.length, 1);
  assert.equal(panel.I.S.attendancePlan.toCreate.length, 0);
  assert.deepEqual([...panel.I.S.attendancePlan.unmatched.map((entry) => entry.login)], ['usuario@example.test']);
  assert.equal(panel.I.S.attendancePlan.toRemove.length, 0);
  panel.I.S.attendanceInput.teacherOverrides['usuario@example.test'] = 't2';
  await panel.I.planAttendance();
  assert.deepEqual([...panel.I.S.attendancePlan.toCreate.map((item) => [item.teacherId, item.day, Number(item.period)])],
    [['t2', 2, 1], ['t2', 3, 1]]);
  assert.equal(mutations(panel).length, 0);
});

test('manual teacher selection imports the attendance slots already placed in the timetable', async () => {
  const db = attendanceDoc([
    lesson('grouped', 'sa', 2, 1, { teacherids: ['t1', 't2'], metaclassroomidss: [['*teacher']] }),
    lesson('regular', 's1', 1, 1, { teacherids: ['t1'] }),
    lesson('unplaced', 'sa', 1, 1, { teacherids: ['t1'] })
  ]);
  Object.assign(db.cards[0], { period: '1', days: '01000', weeks: '1', classroomids: [], locked: false });
  Object.assign(db.cards[1], { period: '2', days: '00001', weeks: '1', classroomids: [], locked: false });
  Object.assign(db.cards[2], { period: '3', days: '10000', weeks: '1', classroomids: [], locked: false });
  const panel = loadPanel(db);
  // The two-period attendance card covers both periods; another subject and a period outside the
  // open grid are ignored. A grouped legacy card serves every teacher listed on it.
  assert.deepEqual([...panel.I.attendanceTeacherSlots(db, 't1')], ['1:1', '1:2']);
  assert.deepEqual([...panel.I.attendanceTeacherSlots(db, 't2')], ['1:1', '1:2']);
  assert.deepEqual([...panel.I.attendanceTeacherSlots(db, 't9')], []);
  assert.deepEqual([...panel.I.attendanceTeacherSlots(db, '')], []);

  panel.I.S.attendanceMode = 'manual';
  panel.I.S.attendanceInput.teacherId = 't1';
  panel.I.S.attendanceInput.slots = panel.I.attendanceTeacherSlots(db, 't1');
  await panel.I.onAction('planAttendance');
  assert.equal(panel.I.S.attendancePlan.existing.length, 2);
  assert.equal(panel.I.S.attendancePlan.toCreate.length, 0);
  assert.equal(mutations(panel).length, 0);
});

test('moving a slot removes the teacher from a shared legacy card and undo puts the teacher back', async () => {
  const db = attendanceDoc([
    lesson('shared', 'sa', 1, 1, { teacherids: ['t1', 't2'], metaclassroomidss: [['*teacher']] }),
    lesson('regular', 's1', 1, 1, { teacherids: ['t2'] })
  ]);
  Object.assign(db.cards[0], { period: '1', days: '10000', weeks: '1', classroomids: [], locked: false });
  Object.assign(db.cards[1], { period: '2', days: '00001', weeks: '1', classroomids: [], locked: false });
  const panel = await planManual(db, ['0:2']);
  assert.equal(panel.I.S.attendancePlan.toCreate.length, 1);
  assert.equal(panel.I.S.attendancePlan.toRemove.length, 1);
  assert.equal(panel.I.S.attendancePlan.removeSlots, 1);
  assert.equal(panel.I.S.attendancePlan.toRemove[0].removeLesson, false);

  await confirm(panel, 'applyAttendance');
  assert.equal(panel.I.S.message.kind, 'ok');
  assert.deepEqual(db.lessons.find((row) => row.id === 'shared').teacherids, ['t2']);
  assert.equal(db.cards.find((card) => card.lessonid === 'shared').period, '1');
  const created = db.lessons.filter((row) => row.id !== 'shared' && row.id !== 'regular');
  assert.equal(created.length, 1);
  assert.deepEqual(created[0].teacherids, ['t1']);
  assert.deepEqual([db.cards.find((card) => card.lessonid === created[0].id).period,
    db.cards.find((card) => card.lessonid === created[0].id).days], ['2', '10000']);

  await confirm(panel, 'undoAttendance');
  assert.deepEqual(db.lessons.find((row) => row.id === 'shared').teacherids, ['t1', 't2']);
  assert.equal(db.lessons.some((row) => row.subjectid === 'sa' && JSON.stringify(row.teacherids) === '["t1"]'), false);
});

test('a failed apply after the removal is undone by putting the teacher back in the shared card', async () => {
  const db = attendanceDoc([lesson('shared', 'sa', 1, 1, { teacherids: ['t1', 't2'] })]);
  Object.assign(db.cards[0], { period: '1', days: '10000', weeks: '1', classroomids: [], locked: false });
  const panel = await planManual(db, ['0:2'], {
    before(desc) {
      if (desc.op === 'add' && desc.data.table === 'lessons') throw new Error('creation failed');
    }
  });
  await confirm(panel, 'applyAttendance');
  assert.equal(panel.I.S.message.kind, 'error');
  assert.deepEqual(db.lessons.find((row) => row.id === 'shared').teacherids, ['t2']);
  assert.equal(panel.I.S.attendanceBackup.removals.length, 1);

  await confirm(panel, 'undoAttendance');
  assert.match(panel.I.S.message.text, /1 atendimento\(s\) restaurado/);
  assert.deepEqual(db.lessons.find((row) => row.id === 'shared').teacherids, ['t1', 't2']);
  assert.equal(panel.I.S.attendanceBackup, null);
});

test('moving the last teacher deletes the old lesson and undo re-adds it with the card placement', async () => {
  const db = attendanceDoc([lesson('solo', 'sa', 1, 1, { teacherids: ['t1'], metaclassroomidss: [['*teacher']] })]);
  Object.assign(db.cards[0], { period: '1', days: '10000', weeks: '1', classroomids: [], locked: false });
  const panel = await planManual(db, ['0:2']);
  assert.equal(panel.I.S.attendancePlan.toRemove[0].removeLesson, true);

  await confirm(panel, 'applyAttendance');
  assert.equal(db.lessons.some((row) => row.id === 'solo'), false);
  assert.equal(db.cards.some((card) => card.lessonid === 'solo'), false);
  const created = db.lessons.find((row) => row.subjectid === 'sa');
  assert.deepEqual([created.teacherids, db.cards.find((card) => card.lessonid === created.id).period], [['t1'], '2']);

  await confirm(panel, 'undoAttendance');
  const restored = db.lessons.filter((row) => row.subjectid === 'sa');
  assert.equal(restored.length, 1);
  assert.notEqual(restored[0].id, 'solo');
  assert.deepEqual(restored[0].teacherids, ['t1']);
  const card = db.cards.find((item) => item.lessonid === restored[0].id);
  assert.deepEqual([card.period, card.days, card.weeks, card.locked], ['1', '10000', '1', false]);
});

test('unchecking every existing slot removes the attendance without creating a lesson', async () => {
  const db = attendanceDoc([lesson('solo', 'sa', 1, 1, { teacherids: ['t1'], metaclassroomidss: [['*teacher']] })]);
  Object.assign(db.cards[0], { period: '1', days: '10000', weeks: '1', classroomids: [], locked: false });
  const panel = await planManual(db, []);
  assert.equal(panel.I.S.attendancePlan.toCreate.length, 0);
  assert.equal(panel.I.S.attendancePlan.removeSlots, 1);

  await confirm(panel, 'applyAttendance');
  assert.equal(panel.I.S.message.kind, 'ok');
  assert.equal(db.lessons.some((row) => row.subjectid === 'sa'), false);
  assert.equal(db.subjects.some((row) => row.id === 'sa'), true);

  await confirm(panel, 'undoAttendance');
  assert.equal(db.lessons.filter((row) => row.subjectid === 'sa').length, 1);
});

test('a card that mixes checked and unchecked slots is reported, never partially removed', async () => {
  const db = attendanceDoc([lesson('block', 'sa', 1, 1, { teacherids: ['t1'], metaclassroomidss: [['*teacher']] })]);
  Object.assign(db.cards[0], { period: '1', days: '10001', weeks: '1', classroomids: [], locked: false });
  const panel = await planManual(db, ['0:1']);
  assert.equal(panel.I.S.attendancePlan.toCreate.length, 0);
  assert.equal(panel.I.S.attendancePlan.toRemove.length, 0);
  assert.equal([...panel.I.S.attendancePlan.issues].some((message) => /mistura períodos/.test(message)), true);
  assert.equal(mutations(panel).length, 0);
});

test('an attendance card outside the open grid is kept and reported', async () => {
  const db = attendanceDoc([lesson('edge', 'sa', 1, 1, { teacherids: ['t1'], metaclassroomidss: [['*teacher']] })]);
  Object.assign(db.cards[0], { period: '3', days: '10000', weeks: '1', classroomids: [], locked: false });
  const panel = await planManual(db, []);
  assert.equal(panel.I.S.attendancePlan.toRemove.length, 0);
  assert.equal([...panel.I.S.attendancePlan.issues].some((message) => /fora da grade/.test(message)), true);
});

test('a week-specific attendance card is kept and reported instead of removed for every week', async () => {
  const db = attendanceDoc([lesson('weekly', 'sa', 1, 1, { teacherids: ['t1'], metaclassroomidss: [['*teacher']] })]);
  Object.assign(db.cards[0], { period: '1', days: '10000', weeks: '010', classroomids: [], locked: false });
  const panel = await planManual(db, []);
  assert.equal(panel.I.S.attendancePlan.toRemove.length, 0);
  assert.equal([...panel.I.S.attendancePlan.issues].some((message) => /semanas específicas/.test(message)), true);
});

test('a multi-card lesson is deleted and undo restores every card placement', async () => {
  const db = attendanceDoc([lesson('multi', 'sa', 1, 2, { teacherids: ['t1'], metaclassroomidss: [['*teacher']] })]);
  Object.assign(db.cards[0], { period: '1', days: '10000', weeks: '1', classroomids: [], locked: false });
  Object.assign(db.cards[1], { period: '2', days: '00100', weeks: '1', classroomids: [], locked: false });
  const panel = await planManual(db, []);
  assert.equal(panel.I.S.attendancePlan.removeSlots, 2);

  await confirm(panel, 'applyAttendance');
  assert.equal(db.lessons.some((row) => row.id === 'multi'), false);

  await confirm(panel, 'undoAttendance');
  const restored = db.lessons.find((row) => row.subjectid === 'sa');
  const cards = db.cards.filter((card) => card.lessonid === restored.id)
    .map((card) => [card.period, card.days]).sort();
  assert.deepEqual(cards, [['1', '10000'], ['2', '00100']]);
});

test('a change to the shared card after planning stops the removal before any write', async () => {
  const db = attendanceDoc([lesson('shared', 'sa', 1, 1, { teacherids: ['t1', 't2'] })]);
  Object.assign(db.cards[0], { period: '1', days: '10000', weeks: '1', classroomids: [], locked: false });
  const panel = await planManual(db, ['0:2']);
  panel.I.onAction('applyAttendance');
  db.lessons.find((row) => row.id === 'shared').teacherids.push('*77');
  await panel.I.onAction('confirm');
  assert.equal(mutations(panel).length, 0);
  assert.equal(panel.I.S.message.kind, 'error');
});

test('manual grid creates the selected teacher slots after approval, and undo restores the document', async () => {  const db = attendanceDoc([], false);
  const panel = await planManual(db, ['0:1', '4:13']);
  assert.equal(mutations(panel).length, 0);
  assert.equal(panel.I.S.attendancePlan.toCreate.length, 2);
  await confirm(panel, 'applyAttendance');
  const subject = db.subjects.find((row) => row.name === 'Atendimento');
  assert.ok(subject);
  assert.deepEqual(db.lessons.map((row) => [row.subjectid, row.teacherids, row.classids, row.durationperiods, row.count]),
    [[subject.id, ['t1'], [], 1, 1], [subject.id, ['t1'], [], 1, 1]]);
  assert.deepEqual(db.cards.map((row) => [row.period, row.days, row.weeks, row.locked]),
    [['1', '10000', '1', false], ['13', '00001', '1', false]]);
  assert.equal(panel.I.S.attendancePlan.toCreate.length, 0);
  assert.equal(panel.I.S.attendancePlan.existing.length, 2);
  await confirm(panel, 'undoAttendance');
  assert.equal(db.subjects.some((row) => row.id === subject.id), false);
  assert.deepEqual(db.lessons, []);
  assert.deepEqual(db.cards, []);
});

test('confirmation rejects a stale preview when an overlapping lesson is placed after planning', async () => {
  const db = attendanceDoc([lesson('other', 's1', 2, 1)]);
  const panel = await planManual(db, ['0:2']);
  assert.equal(panel.I.S.attendancePlan.toCreate.length, 1);
  panel.I.onAction('applyAttendance');
  Object.assign(db.cards[0], { period: '1', days: '10000', weeks: '1' });
  await panel.I.onAction('confirm');
  assert.equal(mutations(panel).length, 0);
  assert.equal(panel.I.S.message.kind, 'error');
});

test('partial allocation can be undone and leaves the existing attendance subject intact', async () => {
  const db = attendanceDoc();
  const panel = await planManual(db, ['2:1'], {
    before(desc) {
      if (desc.op === 'update' && desc.data.table === 'cards') throw new Error('allocation failed');
    }
  });
  await confirm(panel, 'applyAttendance');
  assert.equal(panel.I.S.message.kind, 'error');
  assert.equal(db.lessons.length, 1);
  assert.equal(db.cards[0].period, '');
  await confirm(panel, 'undoAttendance');
  assert.equal(db.subjects.some((row) => row.id === 'sa'), true);
  assert.equal(db.lessons.length, 0);
  assert.equal(db.cards.length, 0);
});

test('a successful response with the wrong placement is reported as a failed allocation', async () => {
  const db = attendanceDoc();
  const panel = await planManual(db, ['2:1'], {
    before(desc) {
      if (desc.op !== 'update' || desc.data.table !== 'cards') return;
      Object.assign(db.cards[0], desc.data.rows[0], { days: '10000' });
      return { ok: true, json: async () => ({ r: {} }) };
    }
  });
  await confirm(panel, 'applyAttendance');
  assert.equal(panel.I.S.message.kind, 'error');
  assert.equal(panel.I.S.audit.some((entry) => entry.action === 'attendance-create' && entry.verifyOk === false), true);
  assert.equal(panel.I.S.attendanceBackup.incomplete, true);
  assert.equal(db.cards[0].days, '10000');
});
