/** Fictional fixtures and accessor simulator for executor tests only (no real data). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildFinalReceipt, executeProposalOperations } from '../../src/proposal/executor.mjs';
import { validateDescriptor } from '../../extension/edupage-bridge.mjs';

const POOL_TOKENS = new Set(['*subject', '*teacher', '*normal']);

/**
 * Builds a fictional EduPage database fixture.
 *
 * @returns {Record<string, object[]>} Keyed tables.
 */
function makeDb() {
    return {
        globals: [{ tt_name: 'Horário Fictício' }],
        subjects: [{ id: '*s1', name: 'DEM2 - Disciplina Exemplo', short: 'DEM2' }],
        teachers: [
            { id: '*t1', name: 'Docente A', short: 'A' },
            { id: '*t2', name: 'Docente B', short: 'B' },
        ],
        classes: [{ id: '*c1', name: 'DEM-2AN', short: 'DEM-2AN' }],
        groups: [{ id: '*g1', name: 'Turma completa', classid: '*c1', entireclass: true }],
        divisions: [{ id: '*c1:', classid: '*c1', groupids: ['*g1'] }],
        classrooms: [
            { id: '*r1', name: 'Lab 1', short: 'L1' },
            { id: '*r2', name: 'Sala 204', short: 'S204' },
        ],
        periods: [
            { id: '*p1', period: '1', short: 'M1', starttime: '07:30', endtime: '08:15' },
            { id: '*p2', period: '2', short: 'M2', starttime: '08:15', endtime: '09:00' },
            { id: '*p13', period: '13', short: 'N0', starttime: '19:00', endtime: '19:45' },
            { id: '*p14', period: '14', short: 'N1', starttime: '19:45', endtime: '20:30' },
        ],
        lessons: [
            {
                id: '*l1',
                subjectid: '*s1',
                teacherids: ['*t1'],
                classids: ['*c1'],
                groupids: ['*g1'],
                count: 1,
                durationperiods: 1,
                metaclassroomidss: [['*r1']],
                classroomidss: ['*r1'],
                termsdefid: '*5',
                weeksdefid: '*3',
                daysdefid: '*6',
            },
        ],
        cards: [
            {
                id: '*k1',
                lessonid: '*l1',
                period: '13',
                days: '00100',
                weeks: '1',
                classroomids: ['*r1'],
                locked: false,
            },
        ],
    };
}

/**
 * Flattens room ids from metaclassroomidss slots.
 *
 * @param {*} value Slots value.
 * @returns {string[]} Room ids excluding tokens.
 */
function flattenRoomPool(value) {
    if (Array.isArray(value)) return value.flatMap(flattenRoomPool);
    if (value === undefined || value === null) return [];
    const text = String(value);
    return text && !POOL_TOKENS.has(text) ? [text] : [];
}

/**
 * Creates an in-memory simulator faithful to the documented accessor behavior
 * used by the executor tests.
 *
 * @param {Record<string, object[]>} initialDb Initial database.
 * @param {{ before?: Function, ignoreCards?: boolean }} [hooks={}] Simulator hooks.
 * @returns {{ send: Function, db: Record<string, object[]>, calls: object[] }} Simulator API.
 */
function createSimulator(initialDb = makeDb(), hooks = {}) {
    const db = structuredClone(initialDb);
    const calls = [];

    const fetchResponse = (neededPart) => {
        const tables = Object.entries(neededPart || {}).map(([id]) => ({
            id,
            data_rows: structuredClone(db[id] || []),
        }));
        return {
            r: {
                type: 'ttuidocdbi',
                dbid: '1001',
                tables,
            },
        };
    };

    const send = async (desc) => {
        calls.push(structuredClone(desc));
        // Reject what the Chrome extension bridge rejects, before any hook or table logic.
        validateDescriptor(desc);
        if (hooks.before) {
            const response = await hooks.before(desc, db, calls);
            if (response) return response;
        }
        if (desc?.op === 'fetch') {
            return fetchResponse(desc.needed_part);
        }
        if (desc?.op === 'add') {
            const table = desc.data.table;
            const rows = desc.data.rows || [];
            const ids = [];
            if (table === 'lessons') {
                for (const row of rows) {
                    const newLessonId = `*l_new_${db.lessons.length + 1}`;
                    const lesson = { id: newLessonId, ...structuredClone(row) };
                    lesson.classroomidss = [...new Set(flattenRoomPool(lesson.metaclassroomidss))];
                    db.lessons.push(lesson);
                    ids.push(newLessonId);
                    const count = Number(lesson.count || 1);
                    for (let i = 0; i < count; i += 1) {
                        db.cards.push({
                            id: `*k_new_${db.cards.length + 1}`,
                            lessonid: newLessonId,
                            period: '',
                            days: '',
                            weeks: '',
                            classroomids: [],
                            locked: false,
                        });
                    }
                }
            }
            return { r: { type: 'ttuidocdbi', tables: [], data: ids } };
        }
        if (desc?.op === 'remove') {
            const table = desc.data.table;
            const ids = new Set((desc.data.ids || []).map(String));
            if (table === 'lessons') {
                db.lessons = db.lessons.filter(l => !ids.has(String(l.id)));
                db.cards = db.cards.filter(c => !ids.has(String(c.lessonid)));
            }
            return { r: { type: 'ttuidocdbi', tables: [] } };
        }
        if (desc?.op === 'update') {
            const table = desc.data.table;
            const rows = desc.data.rows || [];
            if (table === 'lessons') {
                for (const row of rows) {
                    const lesson = db.lessons.find(item => item.id === row.id);
                    if (!lesson) continue;
                    const { id, ...fields } = structuredClone(row);
                    Object.assign(lesson, fields);
                    if (Object.hasOwn(fields, 'metaclassroomidss')) {
                        lesson.classroomidss = [...new Set(flattenRoomPool(lesson.metaclassroomidss))];
                    }
                    if (Object.hasOwn(fields, 'count')) {
                        const targetCount = Number(fields.count);
                        const owned = db.cards.filter(c => String(c.lessonid) === String(lesson.id));
                        let excess = owned.length - targetCount;
                        // EduPage removes unplaced cards first
                        for (const card of owned) {
                            if (excess <= 0) break;
                            if (!card.period && !card.days) {
                                db.cards = db.cards.filter(c => c.id !== card.id);
                                excess -= 1;
                            }
                        }
                    }
                }
                return { r: { type: 'ttuidocdbi', tables: [] } };
            }
            if (table === 'cards') {
                if (hooks.ignoreCards) {
                    return { r: { type: 'ttuidocdbi', tables: [] } };
                }
                for (const row of rows) {
                    const card = db.cards.find(item => item.id === row.id);
                    if (!card) continue;
                    const { id, ...fields } = structuredClone(row);
                    if (Object.hasOwn(fields, 'classroomids')) {
                        const lesson = db.lessons.find(item => item.id === card.lessonid);
                        const pool = new Set([
                            ...flattenRoomPool(lesson?.metaclassroomidss),
                            ...(Array.isArray(lesson?.classroomidss) ? lesson.classroomidss : []).filter(room => !POOL_TOKENS.has(room)),
                        ]);
                        const rooms = (Array.isArray(fields.classroomids) ? fields.classroomids : []).map(room => (
                            !room || pool.has(room) ? room : ''
                        ));
                        fields.classroomids = rooms.every(room => room === '') && rooms.length > 0 ? [''] : rooms;
                    }
                    Object.assign(card, fields);
                }
                return { r: { type: 'ttuidocdbi', tables: [] } };
            }
        }
        throw new Error(`Unsupported simulator operation: ${desc?.op}`);
    };

    return { send, db, calls };
}

/**
 * Builds a baseline resolved operation for *l1/*k1.
 *
 * @param {Record<string, unknown>} [overrides={}] Operation overrides.
 * @returns {object} Operation.
 */
function makeOperation(overrides = {}) {
    return {
        entryIndex: 0,
        kind: 'modified',
        lessonId: '*l1',
        cardIds: ['*k1'],
        lessonPatch: {
            before: {
                teacherids: ['*t1'],
                groupids: ['*g1'],
                metaclassroomidss: [['*r1']],
            },
            after: {
                teacherids: ['*t2'],
                groupids: ['*g1'],
                metaclassroomidss: [['*r1']],
            },
        },
        cardPatches: [{
            cardId: '*k1',
            before: { period: '13', days: '00100', classroomids: ['*r1'] },
            after: { period: '13', days: '00010', classroomids: ['*r1'] },
        }],
        confidence: 'high',
        notes: '',
        missing: [],
        ...overrides,
    };
}

/**
 * Runs the executor with deterministic fixture options.
 *
 * @param {object[]} operations Operations.
 * @param {object} simulator Simulator.
 * @param {Record<string, unknown>} [overrides={}] Executor option overrides.
 * @returns {Promise<object>} Execution result.
 */
function execute(operations, simulator, overrides = {}) {
    return executeProposalOperations({
        operations,
        send: simulator.send,
        ttgpid: '1001',
        targetOrigin: 'https://escola.edupage.org',
        proposalId: 'PropFict000001',
        proposalHash: 'a'.repeat(64),
        extensionVersion: '1.32.0',
        chunkSize: 20,
        ...overrides,
    });
}

/**
 * Canonical JSON serialization used to independently verify receiptHash.
 *
 * @param {*} value JSON-compatible value.
 * @returns {string} Canonical JSON.
 */
function canonical(value) {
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

test('preflight, chunked writes, field verification and preliminary receipt succeed', async () => {
    const simulator = createSimulator();
    const result = await execute([makeOperation()], simulator);

    assert.equal(result.ok, true);
    assert.equal(result.backup.lessons.length, 1);
    assert.equal(result.backup.lessons[0].id, '*l1');
    assert.deepEqual(result.backup.lessons[0].teacherids, ['*t1']);
    assert.equal(result.backup.cards.length, 1);
    assert.equal(result.backup.cards[0].id, '*k1');
    assert.equal(result.backup.cards[0].days, '00100');

    assert.equal(result.verification.allVerified, true);
    assert.equal(result.verification.checkedFieldsCount, 2);
    assert.equal(typeof result.verification.verifiedAt, 'string');
    assert.ok(Array.isArray(result.log));
    assert.equal(result.log.filter(entry => entry.ok).length, 2);

    assert.equal(simulator.db.lessons[0].teacherids[0], '*t2');
    assert.equal(simulator.db.cards[0].days, '00010');

    const receipt = result.preliminaryReceipt;
    assert.equal(receipt.schemaVersion, 1);
    assert.equal(receipt.proposalId, 'PropFict000001');
    assert.equal(receipt.proposalHash, 'a'.repeat(64));
    assert.equal(receipt.ttgpid, '1001');
    assert.equal(receipt.targetOrigin, 'https://escola.edupage.org');
    assert.equal(receipt.operatorConfirmedAt, null);
    assert.equal(receipt.operatorSavedInTT, false);
    assert.equal(receipt.operationsCount, 1);
    assert.deepEqual(receipt.operationsSummary[0].changedFields.sort(), ['days', 'teacherids']);
    assert.equal(receipt.verification.allVerified, true);
});

test('out-of-pool room lesson patch is applied before card update and verifies', async () => {
    const simulator = createSimulator();
    const operation = makeOperation({
        lessonPatch: {
            before: {
                teacherids: ['*t1'],
                groupids: ['*g1'],
                metaclassroomidss: [['*r1']],
            },
            after: {
                teacherids: ['*t1'],
                groupids: ['*g1'],
                metaclassroomidss: [['*r1', '*r2']],
            },
        },
        cardPatches: [{
            cardId: '*k1',
            before: { period: '13', days: '00100', classroomids: ['*r1'] },
            after: { period: '13', days: '00100', classroomids: ['*r2'] },
        }],
    });

    const result = await execute([operation], simulator);

    assert.equal(result.ok, true);
    assert.deepEqual(simulator.db.cards[0].classroomids, ['*r2']);
    assert.ok(simulator.db.lessons[0].metaclassroomidss.flat().includes('*r2'));
    const updateCalls = simulator.calls.filter(call => call.op === 'update');
    assert.deepEqual(updateCalls.map(call => call.data.table), ['lessons', 'cards']);
});

test('out-of-pool room silently dropped to [""] is detected during verification', async () => {
    const simulator = createSimulator();
    const operation = makeOperation({
        lessonPatch: {
            before: {
                teacherids: ['*t1'],
                groupids: ['*g1'],
                metaclassroomidss: [['*r1']],
            },
            after: {
                teacherids: ['*t1'],
                groupids: ['*g1'],
                metaclassroomidss: [['*r1']],
            },
        },
        cardPatches: [{
            cardId: '*k1',
            before: { period: '13', days: '00100', classroomids: ['*r1'] },
            after: { period: '13', days: '00100', classroomids: ['*r2'] },
        }],
    });

    const result = await execute([operation], simulator);

    assert.equal(result.ok, false);
    assert.equal(result.stage, 'verify');
    assert.equal(result.errorCode, 'VERIFICATION_MISMATCH');
    assert.equal(result.partialWriteOccurred, true);
    assert.equal(result.verification.allVerified, false);
    assert.deepEqual(simulator.db.cards[0].classroomids, ['']);
    assert.ok(result.verification.mismatches.some(mismatch => mismatch.field === 'classroomids'));
    assert.ok(result.backup.cards[0]);
});

test('silent failure on card update is detected on re-read', async () => {
    const simulator = createSimulator(makeDb(), { ignoreCards: true });
    const result = await execute([makeOperation()], simulator);

    assert.equal(result.ok, false);
    assert.equal(result.stage, 'verify');
    assert.equal(result.errorCode, 'VERIFICATION_MISMATCH');
    assert.equal(result.partialWriteOccurred, true);
    assert.equal(result.verification.allVerified, false);
    assert.ok(result.verification.mismatches.some(mismatch => mismatch.field === 'days'));
    assert.equal(simulator.db.cards[0].days, '00100');
});

test('preflight drift aborts before any write', async () => {
    const db = makeDb();
    db.cards[0].days = '00010';
    const simulator = createSimulator(db);
    const result = await execute([makeOperation()], simulator);

    assert.equal(result.ok, false);
    assert.equal(result.stage, 'preflight');
    assert.equal(result.errorCode, 'PREFLIGHT_DRIFT');
    assert.equal(result.partialWriteOccurred, false);
    assert.equal(simulator.calls.some(call => call.op === 'update'), false);
    assert.equal(result.backup, undefined);
});

test('closed document error on write stops immediately with error code and no further writes', async () => {
    const simulator = createSimulator(makeDb(), {
        before(desc) {
            if (desc.op === 'update') {
                return { e: 'Error: 5096273150', em: 'undefined' };
            }
            return null;
        },
    });
    const operation = makeOperation({
        lessonPatch: {
            before: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']] },
            after: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']] },
        },
    });
    const result = await execute([operation], simulator);

    assert.equal(result.ok, false);
    assert.equal(result.stage, 'write');
    assert.equal(result.errorCode, '5096273150');
    assert.match(result.errorSummary, /5096273150/);
    assert.equal(result.partialWriteOccurred, false);
    assert.ok(result.backup);
    assert.equal(result.log.length, 1);
    assert.equal(result.log[0].ok, false);
    assert.equal(simulator.calls.filter(call => call.op === 'update').length, 1);
});

test('chunking stops at first failing chunk and reports partialWriteOccurred', async () => {
    const db = makeDb();
    for (let index = 2; index <= 5; index += 1) {
        db.lessons.push({
            ...structuredClone(db.lessons[0]),
            id: `*l${index}`,
        });
        db.cards.push({
            ...structuredClone(db.cards[0]),
            id: `*k${index}`,
            lessonid: `*l${index}`,
        });
    }
    const simulator = createSimulator(db);
    const originalBefore = simulator.send;
    let cardsUpdates = 0;
    const failingSimulator = {
        ...simulator,
        send: async (desc) => {
            if (desc.op === 'update' && desc.data.table === 'cards') {
                cardsUpdates += 1;
                if (cardsUpdates === 2) {
                    simulator.calls.push(structuredClone(desc));
                    return { e: 'Error: 2500673596', em: 'undefined' };
                }
            }
            return originalBefore(desc);
        },
    };

    const operations = Array.from({ length: 5 }, (_, index) => ({
        entryIndex: index,
        kind: 'modified',
        lessonId: `*l${index + 1}`,
        cardIds: [`*k${index + 1}`],
        cardPatches: [{
            cardId: `*k${index + 1}`,
            before: { period: '13', days: '00100', classroomids: ['*r1'] },
            after: { period: '13', days: '00010', classroomids: ['*r1'] },
        }],
        confidence: 'high',
        notes: '',
        missing: [],
    }));

    const result = await execute(operations, failingSimulator, { chunkSize: 2 });

    assert.equal(result.ok, false);
    assert.equal(result.stage, 'write');
    assert.equal(result.errorCode, '2500673596');
    assert.equal(result.partialWriteOccurred, true);
    const cardWriteCalls = failingSimulator.calls.filter(call => call.op === 'update' && call.data.table === 'cards');
    assert.equal(cardWriteCalls.length, 2);
    assert.equal(cardWriteCalls[0].data.rows.length, 2);
    assert.equal(cardWriteCalls[1].data.rows.length, 2);
    assert.equal(result.log.filter(entry => entry.table === 'cards').length, 2);
    assert.equal(result.log[0].ok, true);
    assert.equal(result.log[1].ok, false);
    assert.equal(simulator.db.cards.find(card => card.id === '*k1').days, '00010');
    assert.equal(simulator.db.cards.find(card => card.id === '*k3').days, '00100');
});

test('strict pre-send validation rejects unknown teacher/classroom ids and invalid day bitmask', async () => {
    const invalidTeacher = makeOperation({
        lessonPatch: {
            before: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']] },
            after: { teacherids: ['*t999'], groupids: ['*g1'], metaclassroomidss: [['*r1']] },
        },
    });
    const simulatorTeacher = createSimulator();
    const teacherResult = await execute([invalidTeacher], simulatorTeacher);
    assert.equal(teacherResult.ok, false);
    assert.equal(teacherResult.stage, 'validation');
    assert.equal(teacherResult.partialWriteOccurred, false);
    assert.match(teacherResult.errorSummary, /teacherid inexistente/);
    assert.equal(simulatorTeacher.calls.some(call => call.op === 'update'), false);

    const invalidClassroom = makeOperation({
        lessonPatch: {
            before: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']] },
            after: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']] },
        },
        cardPatches: [{
            cardId: '*k1',
            before: { period: '13', days: '00100', classroomids: ['*r1'] },
            after: { period: '13', days: '00100', classroomids: ['*r999'] },
        }],
    });
    const simulatorClassroom = createSimulator();
    const classroomResult = await execute([invalidClassroom], simulatorClassroom);
    assert.equal(classroomResult.ok, false);
    assert.equal(classroomResult.stage, 'validation');
    assert.match(classroomResult.errorSummary, /classroomid inexistente/);
    assert.equal(simulatorClassroom.calls.some(call => call.op === 'update'), false);

    const invalidDays = makeOperation({
        lessonPatch: {
            before: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']] },
            after: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']] },
        },
        cardPatches: [{
            cardId: '*k1',
            before: { period: '13', days: '00100', classroomids: ['*r1'] },
            after: { period: '13', days: 'XYZ', classroomids: ['*r1'] },
        }],
    });
    const simulatorDays = createSimulator();
    const daysResult = await execute([invalidDays], simulatorDays);
    assert.equal(daysResult.ok, false);
    assert.equal(daysResult.stage, 'validation');
    assert.match(daysResult.errorSummary, /days inválido/);
    assert.equal(simulatorDays.calls.some(call => call.op === 'update'), false);
});

test('periodsperweek is rejected by validation and never included in update payloads', async () => {
    const simulator = createSimulator();
    const operation = makeOperation();
    operation.lessonPatch.after.periodsperweek = 2.5;

    const result = await execute([operation], simulator);

    assert.equal(result.ok, false);
    assert.equal(result.stage, 'validation');
    assert.match(result.errorSummary, /periodsperweek nunca pode ser enviado/);
    assert.equal(simulator.calls.some(call => call.op === 'update'), false);

    const cleanResult = await execute([makeOperation()], createSimulator());
    assert.equal(cleanResult.ok, true);
});

test('buildFinalReceipt sets operator fields, computes canonical SHA-256 hash and contains no PII/secrets', async () => {
    const simulator = createSimulator();
    const result = await execute([makeOperation()], simulator);
    assert.equal(result.ok, true);

    const finalReceipt = buildFinalReceipt(result.preliminaryReceipt, {
        operatorConfirmedAt: '2030-03-10T12:00:00.000Z',
        operatorSavedInTT: true,
    });

    assert.equal(finalReceipt.operatorConfirmedAt, '2030-03-10T12:00:00.000Z');
    assert.equal(finalReceipt.operatorSavedInTT, true);
    assert.match(finalReceipt.receiptHash, /^[a-f0-9]{64}$/);

    const { receiptHash, ...withoutHash } = finalReceipt;
    const expectedHash = createHash('sha256').update(canonical(withoutHash)).digest('hex');
    assert.equal(receiptHash, expectedHash);

    const again = buildFinalReceipt(result.preliminaryReceipt, {
        operatorConfirmedAt: '2030-03-10T12:00:00.000Z',
        operatorSavedInTT: true,
    });
    assert.equal(again.receiptHash, finalReceipt.receiptHash);

    const serialized = JSON.stringify(finalReceipt);
    assert.equal(serialized.includes('Docente'), false);
    assert.equal(serialized.includes('@'), false);
    assert.equal(serialized.includes('__gsh'), false);
    assert.equal(serialized.includes('"link"'), false);
    assert.equal(serialized.includes('"gsh"'), false);
});

test('executes 4p -> 2p + 2p block split (update durationperiods + add lesson + place auto-card) and verifies', async () => {
    const simulator = createSimulator();
    simulator.db.lessons[0].durationperiods = 4;

    const ops = [
        {
            entryIndex: 0,
            kind: 'modified',
            lessonId: '*l1',
            cardIds: ['*k1'],
            lessonPatch: {
                before: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']], durationperiods: 4 },
                after: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']], durationperiods: 2 },
            },
            cardPatches: [{
                cardId: '*k1',
                before: { period: '13', days: '00100', classroomids: ['*r1'] },
                after: { period: '13', days: '00100', classroomids: ['*r1'] },
            }],
        },
        {
            entryIndex: 1,
            kind: 'add-lesson',
            lessonId: null,
            cardIds: [],
            addLesson: {
                subjectid: '*s1',
                classids: ['*c1'],
                groupids: ['*g1'],
                teacherids: ['*t1'],
                count: 1,
                durationperiods: 2,
                metaclassroomidss: [['*r1']],
                termsdefid: '*5',
                weeksdefid: '*3',
                daysdefid: '*6',
                capacity: '*',
                seminargroup: null,
            },
            placeCard: {
                period: '13',
                days: '00010',
                weeks: '1',
                classroomids: ['*r1'],
            },
        },
    ];

    const result = await execute(ops, simulator);
    assert.equal(result.ok, true);
    assert.equal(result.verification.allVerified, true);
    assert.equal(simulator.db.lessons[0].durationperiods, 2);
    assert.equal(simulator.db.lessons.length, 2);
    const addedLesson = simulator.db.lessons[1];
    assert.equal(addedLesson.durationperiods, 2);
    const addedCard = simulator.db.cards.find(c => c.lessonid === addedLesson.id);
    assert.equal(addedCard.period, '13');
    assert.equal(addedCard.days, '00010');
    assert.deepEqual(addedCard.classroomids, ['*r1']);
    const addEntry = result.log.find(e => e.table === 'lessons' && e.op === 'add');
    assert.deepEqual(addEntry.ids, [addedLesson.id]);
});

test('executes 3p + 2p -> 5p block merge (update durationperiods + remove-lesson) and verifies', async () => {
    const simulator = createSimulator();
    simulator.db.lessons[0].durationperiods = 3;
    simulator.db.lessons.push({
        id: '*l2',
        subjectid: '*s1',
        teacherids: ['*t2'],
        classids: ['*c1'],
        groupids: ['*g1'],
        count: 1,
        durationperiods: 2,
        metaclassroomidss: [['*r2']],
        classroomidss: ['*r2'],
        termsdefid: '*5',
        weeksdefid: '*3',
        daysdefid: '*6',
    });
    simulator.db.cards.push({
        id: '*k2',
        lessonid: '*l2',
        period: '14',
        days: '00010',
        weeks: '1',
        classroomids: ['*r2'],
        locked: false,
    });

    const ops = [
        {
            entryIndex: 0,
            kind: 'modified',
            lessonId: '*l1',
            cardIds: ['*k1'],
            lessonPatch: {
                before: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']], durationperiods: 3 },
                after: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']], durationperiods: 5 },
            },
            cardPatches: [{
                cardId: '*k1',
                before: { period: '13', days: '00100', classroomids: ['*r1'] },
                after: { period: '13', days: '00100', classroomids: ['*r1'] },
            }],
        },
        {
            entryIndex: 1,
            kind: 'remove-lesson',
            lessonId: '*l2',
            cardIds: ['*k2'],
            lessonPatch: {
                before: { teacherids: ['*t2'], groupids: ['*g1'], metaclassroomidss: [['*r2']], durationperiods: 2, count: 1 },
                after: null,
            },
            cardPatches: [{
                cardId: '*k2',
                before: { period: '14', days: '00010', classroomids: ['*r2'] },
                after: null,
            }],
        },
    ];

    const result = await execute(ops, simulator);
    assert.equal(result.ok, true);
    assert.equal(result.verification.allVerified, true);
    assert.equal(simulator.db.lessons.length, 1);
    assert.equal(simulator.db.lessons[0].durationperiods, 5);
    assert.equal(simulator.db.cards.some(c => c.id === '*k2'), false);
});

test('executes detach-card from multi-card lesson by unplacing before decrementing count', async () => {
    const simulator = createSimulator();
    simulator.db.lessons[0].count = 2;
    simulator.db.cards.push({
        id: '*k1_keep',
        lessonid: '*l1',
        period: '13',
        days: '10000',
        weeks: '1',
        classroomids: ['*r1'],
        locked: false,
    });

    const ops = [
        {
            entryIndex: 0,
            kind: 'detach-card',
            lessonId: '*l1',
            cardIds: ['*k1'],
            unplaceCardIds: ['*k1'],
            lessonPatch: {
                before: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']], count: 2 },
                after: { teacherids: ['*t1'], groupids: ['*g1'], metaclassroomidss: [['*r1']], count: 1 },
            },
            cardPatches: [{
                cardId: '*k1',
                before: { period: '13', days: '00100', classroomids: ['*r1'] },
                after: { period: '', days: '', weeks: '' },
            }],
        },
    ];

    const result = await execute(ops, simulator);
    assert.equal(result.ok, true);
    assert.equal(simulator.db.lessons[0].count, 1);
    assert.equal(simulator.db.cards.some(c => c.id === '*k1'), false);
    assert.equal(simulator.db.cards.some(c => c.id === '*k1_keep'), true);
});
