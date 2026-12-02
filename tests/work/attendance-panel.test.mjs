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
  panel.I.S.attendanceInput.teacherOverrides['usuario@example.test'] = 't2';
  await panel.I.planAttendance();
  assert.deepEqual([...panel.I.S.attendancePlan.toCreate.map((item) => [item.teacherId, item.day, Number(item.period)])],
    [['t2', 2, 1], ['t2', 3, 1]]);
  assert.equal(mutations(panel).length, 0);
});

test('manual grid creates the selected teacher slots after approval, and undo restores the document', async () => {
  const db = attendanceDoc([], false);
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
