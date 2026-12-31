/** Fictional fixtures for resolver tests only (no real school data). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REQUIRED_FETCH_DESCRIPTOR, resolveProposal } from '../../src/proposal/resolver.mjs';
import { normalizeTrocaAulaProposal } from '../../src/proposal/normalizer.mjs';

/**
 * Builds a fictional EduPage tables fixture.
 *
 * @returns {Record<string, object[]>} Keyed EduPage tables.
 */
function makeTables() {
    return {
        globals: [{ tt_name: 'Horário Fictício' }],
        subjects: [
            { id: '*s1', name: 'DEM2 - Disciplina Exemplo', short: 'DEM2' },
            { id: '*s2', name: 'DEM1 - Projeto Exemplo', short: 'DEM1' },
            { id: '*s3', name: 'DEM3 - Laboratório', short: 'DEM3' },
        ],
        teachers: [
            { id: '*t1', name: 'Docente A', short: 'A', firstname: 'Docente', lastname: 'A' },
            { id: '*t2', name: 'Docente B', short: 'B', firstname: 'Docente', lastname: 'B' },
            { id: '*t3', name: 'Docente C', short: 'C', firstname: 'Docente', lastname: 'C' },
        ],
        classes: [
            { id: '*c1', name: 'DEM-2AN', short: 'DEM-2AN' },
            { id: '*c2', name: 'DEM-1AM', short: 'DEM-1AM' },
        ],
        groups: [
            { id: '*g1', name: 'Turma completa', classid: '*c1', entireclass: true },
            { id: '*g2', name: 'Grupo 1', classid: '*c1', entireclass: false },
            { id: '*g3', name: 'Turma completa', classid: '*c2', entireclass: true },
            { id: '*g4', name: 'Grupo 1', classid: '*c2', entireclass: false },
        ],
        divisions: [
            { id: '*c1:', classid: '*c1', groupids: ['*g1'] },
            { id: '*c1:1', classid: '*c1', groupids: ['*g2'] },
            { id: '*c2:', classid: '*c2', groupids: ['*g3'] },
            { id: '*c2:1', classid: '*c2', groupids: ['*g4'] },
        ],
        classrooms: [
            { id: '*r1', name: 'Lab 1', short: 'L1' },
            { id: '*r2', name: 'Sala 204', short: 'S204' },
            { id: '*r3', name: 'Sala 205', short: 'S205' },
        ],
        periods: [
            { id: '*p1', period: '1', short: 'M1', starttime: '07:30', endtime: '08:15' },
            { id: '*p2', period: '2', short: 'M2', starttime: '08:15', endtime: '09:00' },
            { id: '*p13', period: '13', short: 'N0', starttime: '19:00', endtime: '19:45' },
            { id: '*p14', period: '14', short: 'N1', starttime: '19:45', endtime: '20:30' },
            { id: '*p15', period: '15', short: 'N2', starttime: '20:30', endtime: '21:15' },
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
            },
            {
                id: '*l2',
                subjectid: '*s2',
                teacherids: ['*t2'],
                classids: ['*c1'],
                groupids: ['*g1'],
                count: 1,
                durationperiods: 1,
                metaclassroomidss: [['*r2']],
                classroomidss: ['*r2'],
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
            {
                id: '*k2',
                lessonid: '*l2',
                period: '13',
                days: '00010',
                weeks: '1',
                classroomids: ['*r2'],
                locked: false,
            },
        ],
    };
}

/**
 * Builds a normalized modified entry for resolver tests.
 *
 * @param {Record<string, unknown>} [overrides={}] Entry overrides.
 * @returns {Record<string, unknown>} Normalized entry.
 */
function makeEntry(overrides = {}) {
    return {
        kind: 'modified',
        subject: 'DEM2 - Disciplina Exemplo',
        subjectCode: 'DEM2',
        class: 'DEM-2AN',
        group: null,
        original: {
            slot: { day: 'QUA', start: '19:00', end: '19:45' },
            professors: ['Docente A'],
            classrooms: ['Lab 1'],
        },
        changes: [],
        ...overrides,
    };
}

/**
 * Builds a normalized proposal envelope.
 *
 * @param {Array<object>} entries Entries.
 * @param {object} [overrides={}] Envelope overrides.
 * @returns {Record<string, unknown>} Normalized proposal.
 */
function makeNormalized(entries, overrides = {}) {
    return {
        source: 'trocaaula-api',
        proposalId: 'PropFict000001',
        proposalDate: '2030-03-10',
        solicitante: null,
        status: 'accepted',
        reviewFlow: 'professor',
        entries,
        blockers: [],
        canNormalize: true,
        ...overrides,
    };
}

/**
 * Builds a TrocaAula API card fixture for integration normalization tests.
 *
 * @param {Record<string, unknown>} [overrides={}] Overrides.
 * @returns {Record<string, unknown>} Raw modified card.
 */
function makeRawCard(overrides = {}) {
    return {
        id: 'card-1',
        subject: { id: 'sub-1', name: 'DEM2 - Disciplina Exemplo', short: 'DEM2' },
        className: { id: 'class-1', name: 'DEM-2AN' },
        professor: [{ id: 'prof-1', name: 'Docente A' }],
        classroom: [{ id: 'room-1', name: 'Lab 1' }],
        dayOfWeek: 2,
        starttime: '19:00',
        endtime: '19:45',
        group: null,
        originalState: {
            subject: { id: 'sub-1', name: 'DEM2 - Disciplina Exemplo', short: 'DEM2' },
            className: { id: 'class-1', name: 'DEM-2AN' },
            professor: [{ id: 'prof-1', name: 'Docente A' }],
            classroom: [{ id: 'room-1', name: 'Lab 1' }],
            dayOfWeek: 2,
            starttime: '19:00',
            endtime: '19:45',
            group: null,
        },
        ...overrides,
    };
}

test('exports REQUIRED_FETCH_DESCRIPTOR with all required tables', () => {
    assert.equal(REQUIRED_FETCH_DESCRIPTOR.op, 'fetch');
    assert.deepEqual(Object.keys(REQUIRED_FETCH_DESCRIPTOR.needed_part).sort(), [
        'globals', 'subjects', 'teachers', 'classes', 'groups', 'divisions',
        'classrooms', 'lessons', 'cards', 'periods', 'daysdefs', 'weeksdefs', 'termsdefs',
    ].sort());
    assert.deepEqual(REQUIRED_FETCH_DESCRIPTOR.needed_combos, {});
});

test('resolves exact modified professor change into a lesson update', () => {
    const result = resolveProposal(makeNormalized([
        makeEntry({
            changes: [{ type: 'professor', removed: ['Docente A'], added: ['Docente B'] }],
        }),
    ]), makeTables());

    assert.equal(result.canExecute, true);
    assert.deepEqual(result.blockers, []);
    assert.deepEqual(result.warnings, []);
    assert.equal(result.operations.length, 1);
    const op = result.operations[0];
    assert.equal(op.lessonId, '*l1');
    assert.deepEqual(op.cardIds, ['*k1']);
    assert.equal(op.confidence, 'high');
    assert.deepEqual(op.missing, []);
    assert.deepEqual(op.lessonPatch.before.teacherids, ['*t1']);
    assert.deepEqual(op.lessonPatch.after.teacherids, ['*t2']);
    assert.deepEqual(op.cardPatches[0].before, {
        period: '13',
        days: '00100',
        classroomids: ['*r1'],
    });
    assert.deepEqual(op.cardPatches[0].after, {
        period: '13',
        days: '00100',
        classroomids: ['*r1'],
    });
    assert.equal(result.summary.entries, 1);
    assert.equal(result.summary.operations, 1);
});

test('resolves time move into target period/days bitmask', () => {
    const result = resolveProposal(makeNormalized([
        makeEntry({
            changes: [{
                type: 'time',
                from: { day: 'QUA', start: '19:00', end: '19:45' },
                to: { day: 'QUI', start: '19:00', end: '19:45' },
            }],
        }),
    ]), makeTables());

    assert.equal(result.canExecute, true);
    const op = result.operations[0];
    assert.equal(op.cardPatches[0].after.period, '13');
    assert.equal(op.cardPatches[0].after.days, '00010');
    assert.equal(op.cardPatches[0].before.days, '00100');
});

test('resolves classroom change and generates metaclassroomidss patch when room is out of pool', () => {
    const result = resolveProposal(makeNormalized([
        makeEntry({
            changes: [{ type: 'classroom', removed: ['Lab 1'], added: ['Sala 204'] }],
        }),
    ]), makeTables());

    assert.equal(result.canExecute, true);
    const op = result.operations[0];
    assert.deepEqual(op.cardPatches[0].after.classroomids, ['*r2']);
    assert.ok(Array.isArray(op.lessonPatch.after.metaclassroomidss));
    assert.ok(op.lessonPatch.after.metaclassroomidss.flat().includes('*r2'));
    assert.ok(op.lessonPatch.after.metaclassroomidss.flat().includes('*r1'));
    assert.deepEqual(op.lessonPatch.before.metaclassroomidss, [['*r1']]);
});

test('mutual time swap has no false collision warnings', () => {
    const tables = makeTables();
    const result = resolveProposal(makeNormalized([
        makeEntry({
            changes: [{
                type: 'time',
                from: { day: 'QUA', start: '19:00', end: '19:45' },
                to: { day: 'QUI', start: '19:00', end: '19:45' },
            }],
        }),
        makeEntry({
            subject: 'DEM1 - Projeto Exemplo',
            subjectCode: 'DEM1',
            group: null,
            original: {
                slot: { day: 'QUI', start: '19:00', end: '19:45' },
                professors: ['Docente B'],
                classrooms: ['Sala 204'],
            },
            changes: [{
                type: 'time',
                from: { day: 'QUI', start: '19:00', end: '19:45' },
                to: { day: 'QUA', start: '19:00', end: '19:45' },
            }],
        }),
    ]), tables);

    assert.equal(result.canExecute, true);
    assert.equal(result.operations.length, 2);
    assert.deepEqual(result.warnings, []);
    assert.equal(result.operations[0].cardPatches[0].after.days, '00010');
    assert.equal(result.operations[1].cardPatches[0].after.days, '00100');
});

test('detects real destination collision with an external lesson', () => {
    const tables = makeTables();
    tables.subjects.push({ id: '*s9', name: 'DEM9 - Externo', short: 'DEM9' });
    tables.lessons.push({
        id: '*l9',
        subjectid: '*s9',
        teacherids: ['*t1'],
        classids: ['*c1'],
        groupids: ['*g1'],
        count: 1,
        durationperiods: 1,
        metaclassroomidss: [['*r1']],
        classroomidss: ['*r1'],
    });
    tables.cards.push({
        id: '*k9',
        lessonid: '*l9',
        period: '13',
        days: '00010',
        weeks: '1',
        classroomids: ['*r1'],
        locked: false,
    });

    const result = resolveProposal(makeNormalized([
        makeEntry({
            changes: [{
                type: 'time',
                from: { day: 'QUA', start: '19:00', end: '19:45' },
                to: { day: 'QUI', start: '19:00', end: '19:45' },
            }],
        }),
    ]), tables);

    assert.equal(result.canExecute, true);
    assert.ok(result.warnings.length > 0);
    assert.ok(result.warnings.every(warning => warning.code === 'DESTINATION_COLLISION'));
    assert.ok(result.warnings.some(warning => warning.type === 'class'));
    assert.ok(result.warnings.some(warning => warning.type === 'teacher'));
    assert.ok(result.warnings.some(warning => warning.type === 'classroom'));
});

test('resolves group restricted to its own class (isolated by class)', () => {
    const tables = makeTables();
    tables.subjects.push({ id: '*s4', name: 'DEM4 - Grupo', short: 'DEM4' });
    tables.lessons.push(
        {
            id: '*l-own',
            subjectid: '*s4',
            teacherids: ['*t1'],
            classids: ['*c1'],
            groupids: ['*g2'],
            count: 1,
            durationperiods: 1,
            metaclassroomidss: [['*r1']],
            classroomidss: ['*r1'],
        },
        {
            id: '*l-other',
            subjectid: '*s4',
            teacherids: ['*t1'],
            classids: ['*c2'],
            groupids: ['*g4'],
            count: 1,
            durationperiods: 1,
            metaclassroomidss: [['*r1']],
            classroomidss: ['*r1'],
        },
    );
    tables.cards.push(
        { id: '*k-own', lessonid: '*l-own', period: '13', days: '00100', weeks: '1', classroomids: ['*r1'], locked: false },
        { id: '*k-other', lessonid: '*l-other', period: '13', days: '00100', weeks: '1', classroomids: ['*r1'], locked: false },
    );

    const result = resolveProposal(makeNormalized([
        makeEntry({
            subject: 'DEM4 - Grupo',
            subjectCode: 'DEM4',
            class: 'DEM-2AN',
            group: 'Grupo 1',
        }),
    ]), tables);

    assert.equal(result.canExecute, true);
    assert.equal(result.operations[0].lessonId, '*l-own');
    assert.deepEqual(result.operations[0].cardIds, ['*k-own']);
});

test('reports ambiguity for duplicate subject/entity matches', () => {
    const tables = makeTables();
    tables.subjects.push({ id: '*s1-dup', name: 'DEM2 - Disciplina Exemplo', short: 'DEM2' });

    const result = resolveProposal(makeNormalized([makeEntry()]), tables);

    assert.equal(result.canExecute, false);
    assert.ok(result.blockers.some(blocker => blocker.code === 'AMBIGUOUS_MATCH'));
    assert.equal(result.operations.length, 0);
});

test('reports missing entity when a classroom/teacher/period does not exist', () => {
    const tables = makeTables();
    tables.classrooms = tables.classrooms.filter(room => room.id !== '*r1');

    const result = resolveProposal(makeNormalized([makeEntry()]), tables);

    assert.equal(result.canExecute, false);
    assert.ok(result.blockers.some(blocker => blocker.code === 'MISSING_ENTITY'));
});

test('reports STALE_ORIGINAL_STATE when EduPage current teachers differ from originalState', () => {
    const tables = makeTables();
    tables.lessons[0].teacherids = ['*t2'];

    const result = resolveProposal(makeNormalized([makeEntry()]), tables);

    assert.equal(result.canExecute, false);
    assert.ok(result.blockers.some(blocker => blocker.code === 'STALE_ORIGINAL_STATE'));
    assert.equal(result.operations.length, 0);
});

test('reports STALE_ORIGINAL_STATE when original card slot moved in EduPage', () => {
    const tables = makeTables();
    tables.cards[0].days = '00010';

    const result = resolveProposal(makeNormalized([makeEntry()]), tables);

    assert.equal(result.canExecute, false);
    assert.ok(result.blockers.some(blocker => blocker.code === 'STALE_ORIGINAL_STATE'));
});

test('propagates normalizer blockers and resolves normalized TrocaAula payload end to end', () => {
    const tables = makeTables();
    const payload = {
        id: 'PropFict000001',
        date: '2030-03-10',
        reviewFlow: 'professor',
        professors: [{ id: 'prof-1', status: 'accepted' }],
        modifiedCards: [makeRawCard({
            professor: [{ id: 'prof-2', name: 'Docente B' }],
            classroom: [{ id: 'room-2', name: 'Sala 204' }],
            dayOfWeek: 3,
        })],
    };
    const normalized = normalizeTrocaAulaProposal(payload);
    const result = resolveProposal(normalized, tables);

    assert.equal(result.canExecute, true);
    assert.equal(result.operations.length, 1);
    assert.deepEqual(result.operations[0].lessonPatch.after.teacherids, ['*t2']);
    assert.deepEqual(result.operations[0].cardPatches[0].after.days, '00010');
    assert.deepEqual(result.operations[0].cardPatches[0].after.classroomids, ['*r2']);
    assert.ok(result.operations[0].lessonPatch.after.metaclassroomidss.flat().includes('*r2'));
});

test('allows professor change in series when untouched classroom and slot already changed', () => {
    const tables = makeTables();
    tables.cards[0].classroomids = ['*r2'];
    tables.cards[0].days = '00010';
    tables.cards[0].period = '14';

    const entry = makeEntry({
        changes: [{ type: 'professor', removed: ['Docente A'], added: ['Docente B'] }],
    });
    const result = resolveProposal(makeNormalized([entry]), tables);

    assert.equal(result.canExecute, true);
    assert.equal(result.blockers.length, 0);
    assert.deepEqual(result.operations[0].lessonPatch.after.teacherids, ['*t2']);
    assert.deepEqual(result.operations[0].cardPatches[0].after.classroomids, ['*r2']);
    assert.equal(result.operations[0].cardPatches[0].after.days, '00010');
    assert.equal(result.operations[0].cardPatches[0].after.period, '14');
});

test('allows classroom change in series when untouched professor already changed without reverting it', () => {
    const tables = makeTables();
    tables.lessons[0].teacherids = ['*t2'];

    const entry = makeEntry({
        changes: [{ type: 'classroom', removed: ['Lab 1'], added: ['Sala 204'] }],
    });
    const result = resolveProposal(makeNormalized([entry]), tables);

    assert.equal(result.canExecute, true);
    assert.equal(result.blockers.length, 0);
    assert.deepEqual(result.operations[0].lessonPatch.after.teacherids, ['*t2']);
    assert.deepEqual(result.operations[0].cardPatches[0].after.classroomids, ['*r2']);
});

test('blocks time change with STALE_ORIGINAL_STATE when card moved from X to Z', () => {
    const tables = makeTables();
    tables.cards[0].days = '00001';

    const entry = makeEntry({
        changes: [{
            type: 'time',
            from: { day: 'QUA', start: '19:00', end: '19:45' },
            to: { day: 'QUI', start: '19:00', end: '19:45' },
        }],
    });
    const result = resolveProposal(makeNormalized([entry]), tables);

    assert.equal(result.canExecute, false);
    assert.ok(result.blockers.some(blocker => blocker.code === 'STALE_ORIGINAL_STATE'));
});

test('multi-slot classroom replacement keeps slot order and patches the replaced slot', () => {
    const tables = makeTables();
    tables.classrooms.push(
        { id: '*50', name: 'S02', short: 'S02' },
        { id: '*62', name: 'Lab B', short: 'Lab B' },
        { id: '*69', name: 'Lab A', short: 'Lab A' },
        { id: '*82', name: 'S05', short: 'S05' },
    );
    tables.lessons[0].metaclassroomidss = [['*subject'], ['*69', '*62']];
    tables.lessons[0].classroomidss = [['*82'], ['*69', '*62']];
    tables.cards[0].classroomids = ['*82', '*69'];

    const result = resolveProposal(makeNormalized([
        makeEntry({
            original: {
                slot: { day: 'QUA', start: '19:00', end: '19:45' },
                professors: ['Docente A'],
                classrooms: ['Lab A', 'S05'], // reversed order vs card.classroomids
            },
            changes: [{ type: 'classroom', removed: ['S05'], added: ['S02'] }],
        }),
    ]), tables);

    assert.equal(result.canExecute, true);
    const op = result.operations[0];
    assert.deepEqual(op.cardPatches[0].before.classroomids, ['*82', '*69']);
    assert.deepEqual(op.cardPatches[0].after.classroomids, ['*50', '*69']);
    assert.deepEqual(op.lessonPatch.before.metaclassroomidss, [['*subject'], ['*69', '*62']]);
    assert.deepEqual(op.lessonPatch.after.metaclassroomidss, [['*subject', '*50'], ['*69', '*62']]);
});

test('multi-slot classroom replacement in slot 1 patches slot 1 even when room exists in slot 0', () => {
    const tables = makeTables();
    tables.classrooms.push(
        { id: '*50', name: 'S02', short: 'S02' },
        { id: '*62', name: 'Lab B', short: 'Lab B' },
        { id: '*69', name: 'Lab A', short: 'Lab A' },
        { id: '*82', name: 'S05', short: 'S05' },
    );
    tables.lessons[0].metaclassroomidss = [['*subject'], ['*69', '*62']];
    tables.lessons[0].classroomidss = [['*82', '*50'], ['*69', '*62']];
    tables.cards[0].classroomids = ['*82', '*69'];

    const result = resolveProposal(makeNormalized([
        makeEntry({
            original: {
                slot: { day: 'QUA', start: '19:00', end: '19:45' },
                professors: ['Docente A'],
                classrooms: ['S05', 'Lab A'],
            },
            changes: [{ type: 'classroom', removed: ['Lab A'], added: ['S02'] }],
        }),
    ]), tables);

    assert.equal(result.canExecute, true);
    const op = result.operations[0];
    assert.deepEqual(op.cardPatches[0].after.classroomids, ['*82', '*50']);
    assert.deepEqual(op.lessonPatch.after.metaclassroomidss, [['*subject'], ['*69', '*62', '*50']]);
});

test('adding a simultaneous classroom creates a new slot in lessons.metaclassroomidss', () => {
    const tables = makeTables();
    tables.classrooms.push(
        { id: '*66', name: 'Lab Metr', short: 'Lab Metr' },
        { id: '*67', name: 'Lab CNC', short: 'Lab CNC' },
        { id: '*68', name: 'Lab Solda', short: 'Lab Solda' },
    );
    tables.lessons[0].metaclassroomidss = [['*subject'], ['*68']];
    tables.lessons[0].classroomidss = [['*67', '*66'], ['*68']];
    tables.cards[0].classroomids = ['*67', '*68'];

    const result = resolveProposal(makeNormalized([
        makeEntry({
            original: {
                slot: { day: 'QUA', start: '19:00', end: '19:45' },
                professors: ['Docente A'],
                classrooms: ['Lab CNC', 'Lab Solda'],
            },
            changes: [{ type: 'classroom', removed: [], added: ['Lab Metr'] }],
        }),
    ]), tables);

    assert.equal(result.canExecute, true);
    const op = result.operations[0];
    assert.deepEqual(op.cardPatches[0].after.classroomids, ['*67', '*68', '*66']);
    assert.deepEqual(op.lessonPatch.after.metaclassroomidss, [['*subject'], ['*68'], ['*66']]);
});

test('pure classroom removal leaves an empty placeholder in its slot without shifting remaining rooms', () => {
    const tables = makeTables();
    tables.classrooms.push(
        { id: '*62', name: 'Lab B', short: 'Lab B' },
        { id: '*69', name: 'Lab A', short: 'Lab A' },
        { id: '*82', name: 'S05', short: 'S05' },
    );
    tables.lessons[0].metaclassroomidss = [['*subject'], ['*69', '*62']];
    tables.lessons[0].classroomidss = [['*82'], ['*69', '*62']];
    tables.cards[0].classroomids = ['*82', '*69'];

    const result = resolveProposal(makeNormalized([
        makeEntry({
            original: {
                slot: { day: 'QUA', start: '19:00', end: '19:45' },
                professors: ['Docente A'],
                classrooms: ['S05', 'Lab A'],
            },
            changes: [{ type: 'classroom', removed: ['S05'], added: [] }],
        }),
    ]), tables);

    assert.equal(result.canExecute, true);
    const op = result.operations[0];
    assert.deepEqual(op.cardPatches[0].after.classroomids, ['', '*69']);
    assert.deepEqual(op.lessonPatch.after.metaclassroomidss, [['*subject'], ['*69', '*62']]);
});

test('adding a classroom reuses an empty slot before appending a new slot', () => {
    const tables = makeTables();
    tables.classrooms.push(
        { id: '*66', name: 'Lab Metr', short: 'Lab Metr' },
        { id: '*67', name: 'Lab CNC', short: 'Lab CNC' },
        { id: '*68', name: 'Lab Solda', short: 'Lab Solda' },
    );
    tables.lessons[0].metaclassroomidss = [['*subject'], ['*68']];
    tables.lessons[0].classroomidss = [['*67'], ['*68']];
    tables.cards[0].classroomids = ['*67', ''];

    const result = resolveProposal(makeNormalized([
        makeEntry({
            original: {
                slot: { day: 'QUA', start: '19:00', end: '19:45' },
                professors: ['Docente A'],
                classrooms: ['Lab CNC'],
            },
            changes: [{ type: 'classroom', removed: [], added: ['Lab Metr'] }],
        }),
    ]), tables);

    assert.equal(result.canExecute, true);
    const op = result.operations[0];
    assert.deepEqual(op.cardPatches[0].after.classroomids, ['*67', '*66']);
    assert.deepEqual(op.lessonPatch.after.metaclassroomidss, [['*subject'], ['*68', '*66']]);
});

test('resolves coordinator-approved 4p -> 2p + 2p block split preserving period sum', () => {
    const tables = makeTables();
    tables.periods.push(
        { id: '*p16', period: '16', starttime: '21:15', endtime: '22:00' },
    );
    tables.lessons[0].durationperiods = 4;
    tables.lessons[0].count = 1;

    const normalized = {
        ...makeNormalized([
            makeEntry({
                kind: 'split-root',
                original: {
                    slot: { day: 'QUA', start: '19:00', end: '22:00' },
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [{
                    type: 'time',
                    from: { day: 'QUA', start: '19:00', end: '22:00' },
                    to: { day: 'QUA', start: '19:00', end: '20:30' },
                }],
            }),
            {
                kind: 'split-child',
                subject: 'DEM2 - Disciplina Exemplo',
                subjectCode: 'DEM2',
                class: 'DEM-2AN',
                group: null,
                original: null,
                target: {
                    slot: { day: 'QUI', start: '19:00', end: '20:30' },
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [{ type: 'time-add', to: { day: 'QUI', start: '19:00', end: '20:30' } }],
            },
        ]),
        reviewFlow: 'coordinator_bypass',
    };

    const result = resolveProposal(normalized, tables);
    assert.equal(result.canExecute, true);
    assert.deepEqual(result.blockers, []);
    assert.equal(result.operations.length, 2);
    assert.equal(result.operations[0].kind, 'modified');
    assert.equal(result.operations[0].lessonPatch.before.durationperiods, 4);
    assert.equal(result.operations[0].lessonPatch.after.durationperiods, 2);
    assert.equal(result.operations[1].kind, 'add-lesson');
    assert.equal(result.operations[1].addLesson.durationperiods, 2);
    assert.equal(result.operations[1].addLesson.count, 1);
    assert.equal(result.operations[1].placeCard.period, '13');
    assert.equal(result.operations[1].placeCard.days, '00010');
});

test('resolves coordinator-approved 3p + 2p -> 5p block merge with remove-lesson', () => {
    const tables = makeTables();
    tables.periods.push(
        { id: '*p16', period: '16', starttime: '21:15', endtime: '22:00' },
        { id: '*p17', period: '17', starttime: '22:00', endtime: '22:45' },
    );
    tables.lessons[0].durationperiods = 3;
    tables.lessons[0].count = 1;
    tables.lessons.push({
        id: '*l_extra',
        subjectid: '*s1',
        teacherids: ['*t1'],
        classids: ['*c1'],
        groupids: ['*g1'],
        count: 1,
        durationperiods: 2,
        metaclassroomidss: [['*r1']],
        classroomidss: [['*r1']],
    });
    tables.cards.push({
        id: '*k_extra',
        lessonid: '*l_extra',
        period: '13',
        days: '00010',
        weeks: '1',
        classroomids: ['*r1'],
        locked: false,
    });

    const normalized = {
        ...makeNormalized([
            makeEntry({
                original: {
                    slot: { day: 'QUA', start: '19:00', end: '21:15' },
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [{
                    type: 'time',
                    from: { day: 'QUA', start: '19:00', end: '21:15' },
                    to: { day: 'QUA', start: '19:00', end: '22:45' },
                }],
            }),
            makeEntry({
                kind: 'removed',
                original: {
                    slot: { day: 'QUI', start: '19:00', end: '20:30' },
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [],
            }),
        ]),
        reviewFlow: 'coordinator_approver',
    };

    const result = resolveProposal(normalized, tables);
    assert.equal(result.canExecute, true);
    assert.deepEqual(result.blockers, []);
    const modOp = result.operations.find(op => op.kind === 'modified');
    const remOp = result.operations.find(op => op.kind === 'remove-lesson');
    assert.ok(modOp);
    assert.equal(modOp.lessonPatch.before.durationperiods, 3);
    assert.equal(modOp.lessonPatch.after.durationperiods, 5);
    assert.ok(remOp);
    assert.equal(remOp.lessonId, '*l_extra');
});

test('blocks block split/merge when period sum is not preserved (PERIOD_SUM_MISMATCH)', () => {
    const tables = makeTables();
    tables.periods.push(
        { id: '*p16', period: '16', starttime: '21:15', endtime: '22:00' },
    );
    tables.lessons[0].durationperiods = 4;

    const normalized = {
        ...makeNormalized([
            makeEntry({
                kind: 'split-root',
                original: {
                    slot: { day: 'QUA', start: '19:00', end: '22:00' },
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [{
                    type: 'time',
                    from: { day: 'QUA', start: '19:00', end: '22:00' },
                    to: { day: 'QUA', start: '19:00', end: '20:30' },
                }],
            }),
            {
                kind: 'split-child',
                subject: 'DEM2 - Disciplina Exemplo',
                subjectCode: 'DEM2',
                class: 'DEM-2AN',
                group: null,
                original: null,
                target: {
                    slot: { day: 'QUI', start: '19:00', end: '19:45' }, // 1p instead of 2p!
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [{ type: 'time-add', to: { day: 'QUI', start: '19:00', end: '19:45' } }],
            },
        ]),
        reviewFlow: 'coordinator_bypass',
    };

    const result = resolveProposal(normalized, tables);
    assert.equal(result.canExecute, false);
    assert.ok(result.blockers.some(b => b.code === 'PERIOD_SUM_MISMATCH'));
});

test('blocks block split/merge when not approved by coordinator (COORDINATOR_APPROVAL_REQUIRED)', () => {
    const tables = makeTables();
    tables.lessons[0].durationperiods = 2;
    tables.lessons.push({
        id: '*l_extra',
        subjectid: '*s1',
        teacherids: ['*t1'],
        classids: ['*c1'],
        groupids: ['*g1'],
        count: 1,
        durationperiods: 1,
        metaclassroomidss: [['*r1']],
        classroomidss: [['*r1']],
    });
    tables.cards.push({
        id: '*k_extra',
        lessonid: '*l_extra',
        period: '13',
        days: '00010',
        weeks: '1',
        classroomids: ['*r1'],
        locked: false,
    });

    const normalized = {
        ...makeNormalized([
            makeEntry({
                original: {
                    slot: { day: 'QUA', start: '19:00', end: '20:30' },
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [{
                    type: 'time',
                    from: { day: 'QUA', start: '19:00', end: '20:30' },
                    to: { day: 'QUA', start: '19:00', end: '21:15' },
                }],
            }),
            makeEntry({
                kind: 'removed',
                original: {
                    slot: { day: 'QUI', start: '19:00', end: '19:45' },
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [],
            }),
        ]),
        reviewFlow: 'professor',
    };

    const result = resolveProposal(normalized, tables);
    assert.equal(result.canExecute, false);
    assert.ok(result.blockers.some(b => b.code === 'COORDINATOR_APPROVAL_REQUIRED'));
});

test('detaches card safely from multi-card lesson instead of mutating untouched sibling duration', () => {
    const tables = makeTables();
    tables.lessons[0].durationperiods = 2;
    tables.lessons[0].count = 2;
    // Untouched sibling card on Monday for the same lesson *l1
    tables.cards.push({
        id: '*k1_sib',
        lessonid: '*l1',
        period: '13',
        days: '10000',
        weeks: '1',
        classroomids: ['*r1'],
        locked: false,
    });
    // Separate 1p lesson on Thursday to merge with *k1 (2p + 1p -> 3p)
    tables.lessons.push({
        id: '*l_one',
        subjectid: '*s1',
        teacherids: ['*t1'],
        classids: ['*c1'],
        groupids: ['*g1'],
        count: 1,
        durationperiods: 1,
        metaclassroomidss: [['*r1']],
        classroomidss: [['*r1']],
    });
    tables.cards.push({
        id: '*k_one',
        lessonid: '*l_one',
        period: '13',
        days: '00010',
        weeks: '1',
        classroomids: ['*r1'],
        locked: false,
    });

    const normalized = {
        ...makeNormalized([
            makeEntry({
                original: {
                    slot: { day: 'QUA', start: '19:00', end: '20:30' },
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [{
                    type: 'time',
                    from: { day: 'QUA', start: '19:00', end: '20:30' },
                    to: { day: 'QUA', start: '19:00', end: '21:15' },
                }],
            }),
            makeEntry({
                kind: 'removed',
                original: {
                    slot: { day: 'QUI', start: '19:00', end: '19:45' },
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [],
            }),
        ]),
        reviewFlow: 'coordinator_bypass',
    };

    const result = resolveProposal(normalized, tables);
    assert.equal(result.canExecute, true);
    const detachOp = result.operations.find(op => op.kind === 'detach-card');
    const addOp = result.operations.find(op => op.kind === 'add-lesson');
    const remOp = result.operations.find(op => op.kind === 'remove-lesson');
    assert.ok(detachOp);
    assert.equal(detachOp.lessonId, '*l1');
    assert.deepEqual(detachOp.unplaceCardIds, ['*k1']);
    assert.equal(detachOp.lessonPatch.after.count, 1);
    assert.ok(addOp);
    assert.equal(addOp.addLesson.durationperiods, 3);
    assert.ok(remOp);
    assert.equal(remOp.lessonId, '*l_one');
});

test('matches consecutive 2p + 2p cards of the same lesson as a 4p merged TrocaAula block and moves both', () => {
    const tables = makeTables();
    tables.periods.push({ id: '*p16', period: '16', starttime: '21:15', endtime: '22:00' });
    tables.lessons[0].durationperiods = 2;
    tables.lessons[0].count = 2;
    // Card 1: QUA P13-P14 (19:00-20:30), Card 2: QUA P15-P16 (20:30-22:00)
    tables.cards[0].period = '13';
    tables.cards[0].days = '00100';
    tables.cards.push({
        id: '*k1_part2',
        lessonid: '*l1',
        period: '15',
        days: '00100',
        weeks: '1',
        classroomids: ['*r1'],
        locked: false,
    });

    const result = resolveProposal(makeNormalized([
        makeEntry({
            original: {
                slot: { day: 'QUA', start: '19:00', end: '22:00' },
                professors: ['Docente A'],
                classrooms: ['Lab 1'],
            },
            changes: [{
                type: 'time',
                from: { day: 'QUA', start: '19:00', end: '22:00' },
                to: { day: 'QUI', start: '19:00', end: '22:00' },
            }],
        }),
    ]), tables);

    assert.equal(result.canExecute, true);
    assert.deepEqual(result.blockers, []);
    assert.equal(result.operations.length, 1);
    const op = result.operations[0];
    assert.deepEqual(op.cardIds, ['*k1', '*k1_part2']);
    assert.equal(op.cardPatches.length, 2);
    assert.equal(op.cardPatches[0].after.period, '13');
    assert.equal(op.cardPatches[0].after.days, '00010');
    assert.equal(op.cardPatches[1].after.period, '15');
    assert.equal(op.cardPatches[1].after.days, '00010');
});

test('resolves shared-class lesson from classes array and from comma-separated class string', () => {
    const tables = makeTables();
    tables.lessons.push({
        id: '*l_shared',
        subjectid: '*s3',
        teacherids: ['*t1'],
        classids: ['*c1', '*c2'],
        groupids: ['*g1', '*g3'],
        count: 1,
        durationperiods: 1,
        metaclassroomidss: [['*r1']],
        classroomidss: ['*r1'],
    });
    tables.cards.push({
        id: '*k_shared',
        lessonid: '*l_shared',
        period: '14',
        days: '00010',
        weeks: '1',
        classroomids: ['*r1'],
        locked: false,
    });

    const fromArray = resolveProposal(makeNormalized([
        makeEntry({
            subject: 'DEM3 - Laboratório',
            subjectCode: 'DEM3',
            class: 'DEM-2AN, DEM-1AM',
            classes: ['DEM-2AN', 'DEM-1AM'],
            original: {
                slot: { day: 'QUI', start: '19:45', end: '20:30' },
                professors: ['Docente A'],
                classrooms: ['Lab 1'],
            },
            changes: [{ type: 'classroom', removed: [], added: ['Sala 204'] }],
        }),
    ]), tables);

    assert.equal(fromArray.canExecute, true);
    assert.deepEqual(fromArray.blockers, []);
    assert.equal(fromArray.operations.length, 1);
    assert.equal(fromArray.operations[0].lessonId, '*l_shared');
    assert.deepEqual(fromArray.operations[0].cardPatches[0].after.classroomids, ['*r1', '*r2']);
    assert.deepEqual(fromArray.operations[0].lessonPatch.after.metaclassroomidss, [['*r1'], ['*r2']]);

    const fromCommaString = resolveProposal(makeNormalized([
        makeEntry({
            subject: 'DEM3 - Laboratório',
            subjectCode: 'DEM3',
            class: 'DEM-1AM, DEM-2AN',
            original: {
                slot: { day: 'QUI', start: '19:45', end: '20:30' },
                professors: ['Docente A'],
                classrooms: ['Lab 1'],
            },
            changes: [{ type: 'classroom', removed: ['Lab 1'], added: ['Sala 205'] }],
        }),
    ]), tables);

    assert.equal(fromCommaString.canExecute, true);
    assert.deepEqual(fromCommaString.blockers, []);
    assert.equal(fromCommaString.operations[0].lessonId, '*l_shared');
    assert.deepEqual(fromCommaString.operations[0].cardPatches[0].after.classroomids, ['*r3']);
});

test('does not match a shared-class lesson for a single-class entry and blocks missing class in shared entry', () => {
    const tables = makeTables();
    tables.lessons.push({
        id: '*l_shared',
        subjectid: '*s3',
        teacherids: ['*t1'],
        classids: ['*c1', '*c2'],
        groupids: ['*g1', '*g3'],
        count: 1,
        durationperiods: 1,
        metaclassroomidss: [['*r1']],
        classroomidss: ['*r1'],
    });
    tables.cards.push({
        id: '*k_shared',
        lessonid: '*l_shared',
        period: '14',
        days: '00010',
        weeks: '1',
        classroomids: ['*r1'],
        locked: false,
    });

    const singleClass = resolveProposal(makeNormalized([
        makeEntry({
            subject: 'DEM3 - Laboratório',
            subjectCode: 'DEM3',
            class: 'DEM-2AN',
            original: {
                slot: { day: 'QUI', start: '19:45', end: '20:30' },
                professors: ['Docente A'],
                classrooms: ['Lab 1'],
            },
            changes: [{ type: 'classroom', removed: ['Lab 1'], added: ['Sala 205'] }],
        }),
    ]), tables);

    assert.equal(singleClass.canExecute, false);
    assert.ok(singleClass.blockers.some(b => b.code === 'MISSING_ENTITY' && b.entityType === 'lesson'));

    const missingSecondClass = resolveProposal(makeNormalized([
        makeEntry({
            subject: 'DEM3 - Laboratório',
            subjectCode: 'DEM3',
            class: 'DEM-2AN, TURMA-INEXISTENTE',
            classes: ['DEM-2AN', 'TURMA-INEXISTENTE'],
            original: {
                slot: { day: 'QUI', start: '19:45', end: '20:30' },
                professors: ['Docente A'],
                classrooms: ['Lab 1'],
            },
            changes: [{ type: 'classroom', removed: ['Lab 1'], added: ['Sala 205'] }],
        }),
    ]), tables);

    assert.equal(missingSecondClass.canExecute, false);
    assert.ok(missingSecondClass.blockers.some(
        b => b.code === 'MISSING_ENTITY' && b.entityType === 'class' && b.message.includes('TURMA-INEXISTENTE'),
    ));
});

test('emits all classids and groupids when splitting a shared-class lesson', () => {
    const tables = makeTables();
    tables.lessons.push({
        id: '*l_shared',
        subjectid: '*s3',
        teacherids: ['*t1'],
        classids: ['*c1', '*c2'],
        groupids: ['*g1', '*g3'],
        count: 1,
        durationperiods: 2,
        metaclassroomidss: [['*r1']],
        classroomidss: ['*r1'],
    });
    tables.cards.push({
        id: '*k_shared',
        lessonid: '*l_shared',
        period: '13',
        days: '00100',
        weeks: '1',
        classroomids: ['*r1'],
        locked: false,
    });

    const normalized = {
        source: 'trocaaula-api',
        reviewFlow: 'coordinator_bypass',
        canNormalize: true,
        blockers: [],
        entries: [
            makeEntry({
                kind: 'split-root',
                subject: 'DEM3 - Laboratório',
                subjectCode: 'DEM3',
                class: 'DEM-2AN, DEM-1AM',
                classes: ['DEM-2AN', 'DEM-1AM'],
                original: {
                    slot: { day: 'QUA', start: '19:00', end: '20:30' },
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [{
                    type: 'time',
                    from: { day: 'QUA', start: '19:00', end: '20:30' },
                    to: { day: 'QUA', start: '19:00', end: '19:45' },
                }],
            }),
            {
                kind: 'split-child',
                subject: 'DEM3 - Laboratório',
                subjectCode: 'DEM3',
                class: 'DEM-2AN, DEM-1AM',
                classes: ['DEM-2AN', 'DEM-1AM'],
                group: null,
                original: null,
                target: {
                    slot: { day: 'QUI', start: '19:00', end: '19:45' },
                    professors: ['Docente A'],
                    classrooms: ['Lab 1'],
                },
                changes: [{ type: 'time-add', to: { day: 'QUI', start: '19:00', end: '19:45' } }],
            },
        ],
    };

    const result = resolveProposal(normalized, tables);
    assert.equal(result.canExecute, true);
    assert.deepEqual(result.blockers, []);
    const addOp = result.operations.find(op => op.kind === 'add-lesson');
    assert.ok(addOp);
    assert.deepEqual(addOp.addLesson.classids, ['*c1', '*c2']);
    assert.deepEqual(addOp.addLesson.groupids, ['*g1', '*g3']);
});
