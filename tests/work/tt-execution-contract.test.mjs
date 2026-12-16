/** Shared schemaVersion 1 contract test using only fictional fixture data. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { normalizeTrocaAulaProposal } from '../../src/proposal/normalizer.mjs';
import { resolveProposal } from '../../src/proposal/resolver.mjs';
import { buildFinalReceipt, executeProposalOperations } from '../../src/proposal/executor.mjs';

const fixture = JSON.parse(fs.readFileSync(
  new URL('./fixtures/tt-execution-contract.v1.json', import.meta.url),
  'utf8'
));

const POOL_TOKENS = new Set(['*subject', '*teacher', '*normal']);

/**
 * Builds canonical JSON (sorted keys recursively) for receipt/hash cross-checks.
 *
 * @param {*} value JSON-compatible value.
 * @returns {string} Canonical JSON.
 */
function canonicalJson(value) {
  const walk = (current) => {
    if (Array.isArray(current)) return current.map(walk);
    if (current && typeof current === 'object') {
      return Object.keys(current).sort().reduce((accumulator, key) => {
        if (current[key] !== undefined) accumulator[key] = walk(current[key]);
        return accumulator;
      }, {});
    }
    return current;
  };
  return JSON.stringify(walk(value));
}

/**
 * Builds fictional EduPage tables matching the shared fixture entities.
 *
 * @returns {Record<string, object[]>} Fresh EduPage tables.
 */
function makeTables() {
  return {
    globals: [{ tt_name: 'Horário Fictício Contrato' }],
    subjects: [
      { id: '*sub-1', name: 'Disciplina Fictícia A', short: 'DIFA' },
      { id: '*sub-2', name: 'Disciplina Fictícia B', short: 'DIFB' },
      { id: '*sub-3', name: 'Disciplina Fictícia C', short: 'DIFC' },
      { id: '*sub-4', name: 'Disciplina Fictícia D', short: 'DIFD' },
      { id: '*sub-5', name: 'Disciplina Fictícia E', short: 'DIFE' }
    ],
    teachers: [
      { id: '*prof-1', name: 'Docente Fictício A', short: 'A' },
      { id: '*prof-2', name: 'Docente Fictício B', short: 'B' },
      { id: '*prof-3', name: 'Docente Fictício C', short: 'C' },
      { id: '*prof-4', name: 'Docente Fictício D', short: 'D' },
      { id: '*prof-5', name: 'Docente Fictício E', short: 'E' }
    ],
    classes: [
      { id: '*class-1', name: 'TUR-FIC-1', short: 'TUR-FIC-1' },
      { id: '*class-2', name: 'TUR-FIC-2', short: 'TUR-FIC-2' },
      { id: '*class-3', name: 'TUR-FIC-3', short: 'TUR-FIC-3' }
    ],
    groups: [
      { id: '*grp-1', name: 'Turma completa', classid: '*class-1', entireclass: true },
      { id: '*grp-2', name: 'Turma completa', classid: '*class-2', entireclass: true },
      { id: '*grp-3', name: 'Turma completa', classid: '*class-3', entireclass: true }
    ],
    divisions: [
      { id: '*class-1:', classid: '*class-1', groupids: ['*grp-1'] },
      { id: '*class-2:', classid: '*class-2', groupids: ['*grp-2'] },
      { id: '*class-3:', classid: '*class-3', groupids: ['*grp-3'] }
    ],
    classrooms: [
      { id: '*room-1', name: 'Sala Fictícia 1', short: 'S1' },
      { id: '*room-2', name: 'Sala Fictícia 2', short: 'S2' },
      { id: '*room-3', name: 'Sala Fictícia 3', short: 'S3' }
    ],
    periods: [
      { id: '*p-19', period: '13', short: 'N0', starttime: '19:00', endtime: '19:45' },
      { id: '*p-20', period: '14', short: 'N1', starttime: '19:45', endtime: '20:30' }
    ],
    lessons: [
      {
        id: '*l-1', subjectid: '*sub-1', teacherids: ['*prof-1'], classids: ['*class-1'], groupids: ['*grp-1'],
        count: 1, durationperiods: 1, metaclassroomidss: [['*room-1']], classroomidss: ['*room-1']
      },
      {
        id: '*l-2', subjectid: '*sub-2', teacherids: ['*prof-3'], classids: ['*class-1'], groupids: ['*grp-1'],
        count: 1, durationperiods: 1, metaclassroomidss: [['*room-1']], classroomidss: ['*room-1']
      },
      {
        id: '*l-3', subjectid: '*sub-3', teacherids: ['*prof-4'], classids: ['*class-2'], groupids: ['*grp-2'],
        count: 1, durationperiods: 1, metaclassroomidss: [['*room-3']], classroomidss: ['*room-3']
      },
      {
        id: '*l-4', subjectid: '*sub-4', teacherids: ['*prof-5'], classids: ['*class-3'], groupids: ['*grp-3'],
        count: 1, durationperiods: 1, metaclassroomidss: [['*room-1']], classroomidss: ['*room-1']
      },
      {
        id: '*l-5', subjectid: '*sub-5', teacherids: ['*prof-5'], classids: ['*class-3'], groupids: ['*grp-3'],
        count: 1, durationperiods: 1, metaclassroomidss: [['*room-3']], classroomidss: ['*room-3']
      }
    ],
    cards: [
      { id: '*k-1', lessonid: '*l-1', period: '13', days: '00100', weeks: '1', classroomids: ['*room-1'], locked: false },
      { id: '*k-2', lessonid: '*l-2', period: '14', days: '00100', weeks: '1', classroomids: ['*room-1'], locked: false },
      { id: '*k-3', lessonid: '*l-3', period: '13', days: '00100', weeks: '1', classroomids: ['*room-3'], locked: false },
      { id: '*k-4', lessonid: '*l-4', period: '14', days: '00100', weeks: '1', classroomids: ['*room-1'], locked: false },
      { id: '*k-5', lessonid: '*l-5', period: '14', days: '00010', weeks: '1', classroomids: ['*room-3'], locked: false }
    ]
  };
}

/**
 * Flattens pool slots to plain classroom ids.
 *
 * @param {*} value Nested slot structure.
 * @returns {string[]} Room ids excluding tokens.
 */
function flattenRoomPool(value) {
  if (Array.isArray(value)) return value.flatMap(flattenRoomPool);
  if (value === undefined || value === null) return [];
  const text = String(value);
  return text && !POOL_TOKENS.has(text) ? [text] : [];
}

/**
 * Creates an in-memory accessor simulator for contract execution.
 *
 * @param {Record<string, object[]>} initialTables Initial tables.
 * @returns {{ send: Function, db: Record<string, object[]> }} Simulator.
 */
function createSimulator(initialTables) {
  const db = structuredClone(initialTables);
  const send = async (desc) => {
    if (desc?.op === 'fetch') {
      const tables = Object.entries(desc.needed_part || {}).map(([id]) => ({
        id,
        data_rows: structuredClone(db[id] || [])
      }));
      return { r: { type: 'ttuidocdbi', dbid: fixture.ttgpid, tables } };
    }
    if (desc?.op === 'update') {
      const table = desc.data.table;
      for (const row of desc.data.rows || []) {
        if (table === 'lessons') {
          const lesson = db.lessons.find(item => item.id === row.id);
          if (!lesson) continue;
          const { id, ...fields } = structuredClone(row);
          Object.assign(lesson, fields);
          if (Object.hasOwn(fields, 'metaclassroomidss')) {
            lesson.classroomidss = [...new Set(flattenRoomPool(fields.metaclassroomidss))];
          }
        } else if (table === 'cards') {
          const card = db.cards.find(item => item.id === row.id);
          if (!card) continue;
          const { id, ...fields } = structuredClone(row);
          if (Object.hasOwn(fields, 'classroomids')) {
            const lesson = db.lessons.find(item => item.id === card.lessonid);
            const pool = new Set([
              ...flattenRoomPool(lesson?.metaclassroomidss),
              ...(Array.isArray(lesson?.classroomidss) ? lesson.classroomidss : []).filter(room => !POOL_TOKENS.has(room))
            ]);
            fields.classroomids = fields.classroomids.map(room => (!room || pool.has(room) ? room : ''));
          }
          Object.assign(card, fields);
        }
      }
      return { r: { type: 'ttuidocdbi', tables: [] } };
    }
    throw new Error(`Unsupported contract simulator op: ${desc?.op}`);
  };
  return { send, db };
}

test('shared fixture hashes and envelope examples are self-consistent', () => {
  assert.equal(fixture.schemaVersion, 1);
  const expectedProposalHash = createHash('sha256')
    .update(canonicalJson({
      modifiedCards: fixture.proposal.modifiedCards || [],
      acceptedAt: fixture.proposal.acceptedAt || null
    }))
    .digest('hex');
  assert.equal(expectedProposalHash, fixture.proposalHash);
  assert.equal(fixture.completeReceipt.proposalHash, fixture.proposalHash);
  assert.equal(fixture.startRequest.proposalId, fixture.proposalId);
  assert.equal(fixture.completeReceipt.proposalId, fixture.proposalId);
  assert.equal(fixture.completeReceipt.ttgpid, fixture.ttgpid);
  assert.equal(fixture.completeReceipt.operatorSavedInTT, true);
  assert.equal(fixture.completeReceipt.verification.allVerified, true);

  const { receiptHash, ...receiptWithoutHash } = fixture.completeReceipt;
  const expectedReceiptHash = createHash('sha256').update(canonicalJson(receiptWithoutHash)).digest('hex');
  assert.equal(receiptHash, expectedReceiptHash);
  assert.equal(fixture.failRequest.proposalId, fixture.proposalId);
  assert.equal(fixture.failRequest.idempotencyKey, fixture.startRequest.idempotencyKey);
  assert.equal(JSON.stringify(fixture).includes('@'), false);
});

test('fixture v1 payload normalizes, resolves, executes and produces a contract-compatible receipt', async () => {
  const tables = makeTables();
  const normalized = normalizeTrocaAulaProposal(fixture.proposal);
  assert.equal(normalized.source, 'trocaaula-api');
  assert.equal(normalized.canNormalize, true, JSON.stringify(normalized.blockers));
  assert.equal(normalized.entries.length, 5);
  const changeTypes = normalized.entries.flatMap(entry => entry.changes.map(change => change.type));
  assert.ok(changeTypes.includes('professor'));
  assert.ok(changeTypes.includes('classroom'));
  assert.equal(changeTypes.filter(type => type === 'time').length, 3);

  const resolved = resolveProposal(normalized, tables);
  assert.equal(resolved.canExecute, true, JSON.stringify(resolved.blockers));
  assert.deepEqual(resolved.blockers, []);
  assert.deepEqual(resolved.warnings, []);
  assert.equal(resolved.operations.length, 5);
  assert.deepEqual(
    resolved.operations.map(operation => operation.lessonId),
    ['*l-1', '*l-2', '*l-3', '*l-4', '*l-5']
  );
  const roomOperation = resolved.operations[1];
  assert.ok(roomOperation.lessonPatch.after.metaclassroomidss.flat().includes('*room-2'));
  assert.deepEqual(roomOperation.cardPatches[0].after.classroomids, ['*room-2']);

  const simulator = createSimulator(tables);
  const execution = await executeProposalOperations({
    operations: resolved.operations,
    send: simulator.send,
    ttgpid: fixture.ttgpid,
    targetOrigin: fixture.targetOrigin,
    proposalId: fixture.proposalId,
    proposalHash: fixture.completeReceipt.proposalHash,
    extensionVersion: fixture.extensionVersion,
    chunkSize: 20
  });
  assert.equal(execution.ok, true, JSON.stringify(execution));
  assert.equal(execution.verification.allVerified, true);
  assert.equal(execution.verification.checkedFieldsCount, fixture.completeReceipt.verification.checkedFieldsCount);
  assert.deepEqual(execution.backup.lessons.map(lesson => lesson.id).sort(), ['*l-1', '*l-2', '*l-3', '*l-4', '*l-5']);
  assert.deepEqual(execution.backup.cards.map(card => card.id).sort(), ['*k-1', '*k-2', '*k-3', '*k-4', '*k-5']);

  const finalReceipt = buildFinalReceipt(execution.preliminaryReceipt, {
    operatorConfirmedAt: fixture.completeReceipt.operatorConfirmedAt,
    operatorSavedInTT: true
  });
  assert.equal(finalReceipt.schemaVersion, fixture.completeReceipt.schemaVersion);
  assert.equal(finalReceipt.proposalId, fixture.completeReceipt.proposalId);
  assert.equal(finalReceipt.proposalHash, fixture.completeReceipt.proposalHash);
  assert.equal(finalReceipt.ttgpid, fixture.completeReceipt.ttgpid);
  assert.equal(finalReceipt.targetOrigin, fixture.completeReceipt.targetOrigin);
  assert.equal(finalReceipt.operatorConfirmedAt, fixture.completeReceipt.operatorConfirmedAt);
  assert.equal(finalReceipt.operatorSavedInTT, true);
  assert.equal(finalReceipt.backupCreated, true);
  assert.equal(finalReceipt.operationsCount, fixture.completeReceipt.operationsCount);
  assert.deepEqual(finalReceipt.operationsSummary, fixture.completeReceipt.operationsSummary);
  assert.equal(finalReceipt.verification.allVerified, true);
  assert.equal(finalReceipt.verification.checkedFieldsCount, fixture.completeReceipt.verification.checkedFieldsCount);
  assert.equal(finalReceipt.extensionVersion, fixture.completeReceipt.extensionVersion);
  assert.match(finalReceipt.receiptHash, /^[a-f0-9]{64}$/);
  const { receiptHash, ...receiptWithoutHash } = finalReceipt;
  assert.equal(
    receiptHash,
    createHash('sha256').update(canonicalJson(receiptWithoutHash)).digest('hex')
  );
  assert.equal(JSON.stringify(finalReceipt).includes('@'), false);
});

test('unsupported fixture payload is refused with removed/split/group/snapshot blockers', () => {
  const tables = makeTables();
  const normalized = normalizeTrocaAulaProposal(fixture.unsupportedProposal);
  assert.equal(normalized.canNormalize, false);
  assert.deepEqual(
    normalized.entries.map(entry => entry.kind),
    ['removed', 'split-root', 'split-child', 'modified', 'snapshot']
  );
  assert.ok(normalized.blockers.some(blocker => blocker.code === 'UNSUPPORTED_CHANGE_IN_V1'));
  assert.ok(normalized.blockers.some(blocker => blocker.code === 'SNAPSHOT_BLOCKED'));

  const resolved = resolveProposal(normalized, tables);
  assert.equal(resolved.canExecute, false);
  assert.equal(resolved.operations.length, 0);
  assert.ok(resolved.blockers.some(blocker => blocker.code === 'UNSUPPORTED_CHANGE_IN_V1'));
  assert.ok(resolved.blockers.some(blocker => blocker.code === 'SNAPSHOT_BLOCKED'));
});
