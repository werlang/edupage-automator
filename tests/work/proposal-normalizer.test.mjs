/** Fictional fixtures for normalizer tests only (no real school data). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTrocaAulaProposal } from '../../src/proposal/normalizer.mjs';

const subject = { id: 'sub-1', name: 'Disciplina Exemplo', short: 'DEM1' };
const otherSubject = { id: 'sub-2', name: 'Outra Disciplina', short: 'DEM2' };
const classroomA = { id: 'room-1', name: 'Sala 1' };
const classroomB = { id: 'room-2', name: 'Sala 2' };
const professorA = { id: 'prof-1', name: 'Docente A' };
const professorB = { id: 'prof-2', name: 'Docente B' };
const className = { id: 'class-1', name: 'TUR-1A' };
const otherClass = { id: 'class-2', name: 'TUR-2B' };

/**
 * Builds a fictional modified card with matching full originalState.
 *
 * @param {Record<string, unknown>} [overrides={}] Card overrides.
 * @returns {Record<string, unknown>} Modified card.
 */
function makeCard(overrides = {}) {
    const originalState = {
        subject,
        className,
        professor: [professorA],
        classroom: [classroomA],
        dayOfWeek: 2,
        starttime: '19:00',
        endtime: '19:45',
        group: null,
        ...(overrides.originalState || {}),
    };
    const base = {
        id: 'card-1',
        subject,
        className,
        professor: [professorA],
        classroom: [classroomA],
        dayOfWeek: 2,
        starttime: '19:00',
        endtime: '19:45',
        group: null,
        removed: false,
        isNew: false,
        parentCardId: null,
        originalState,
        ...overrides,
    };
    return base;
}

/**
 * Builds a fictional TrocaAula API proposal payload.
 *
 * @param {Array<object>} modifiedCards Modified cards.
 * @param {Record<string, unknown>} [overrides={}] Proposal overrides.
 * @returns {Record<string, unknown>} API proposal payload.
 */
function makeApiProposal(modifiedCards, overrides = {}) {
    return {
        id: 'PropFict000001',
        date: '2030-03-10',
        status: 'accepted',
        reviewFlow: 'professor',
        reviewBypass: null,
        professors: [{ id: 'prof-1', status: 'accepted' }],
        modifiedCards,
        ...overrides,
    };
}

test('normalizes professor-only modified card', () => {
    const result = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({ professor: [professorB] }),
    ]));

    assert.equal(result.source, 'trocaaula-api');
    assert.equal(result.proposalId, 'PropFict000001');
    assert.equal(result.proposalDate, '2030-03-10');
    assert.equal(result.canNormalize, true);
    assert.deepEqual(result.blockers, []);
    assert.equal(result.entries.length, 1);
    const entry = result.entries[0];
    assert.equal(entry.kind, 'modified');
    assert.equal(entry.subject, 'Disciplina Exemplo');
    assert.equal(entry.subjectCode, 'DEM1');
    assert.equal(entry.class, 'TUR-1A');
    assert.equal(entry.group, null);
    assert.deepEqual(entry.original.slot, { day: 'QUA', start: '19:00', end: '19:45' });
    assert.deepEqual(entry.original.professors, ['Docente A']);
    assert.deepEqual(entry.original.classrooms, ['Sala 1']);
    assert.deepEqual(entry.changes, [
        { type: 'professor', removed: ['Docente A'], added: ['Docente B'] },
    ]);
});

test('normalizes classroom-only modified card', () => {
    const result = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({ classroom: [classroomB] }),
    ]));

    assert.equal(result.canNormalize, true);
    assert.equal(result.blockers.length, 0);
    assert.deepEqual(result.entries[0].changes, [
        { type: 'classroom', removed: ['Sala 1'], added: ['Sala 2'] },
    ]);
});

test('normalizes time-only modified card with day mapping', () => {
    const result = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({ dayOfWeek: 3, starttime: '19:45', endtime: '20:30' }),
    ]));

    assert.equal(result.canNormalize, true);
    assert.deepEqual(result.entries[0].changes, [
        {
            type: 'time',
            from: { day: 'QUA', start: '19:00', end: '19:45' },
            to: { day: 'QUI', start: '19:45', end: '20:30' },
        },
    ]);
});

test('normalizes double time swap as two independent modified time entries', () => {
    const cardA = makeCard({
        id: 'card-a',
        dayOfWeek: 3,
        starttime: '19:00',
        endtime: '19:45',
    });
    const cardB = makeCard({
        id: 'card-b',
        subject: otherSubject,
        professor: [professorB],
        classroom: [classroomB],
        dayOfWeek: 2,
        starttime: '19:00',
        endtime: '19:45',
        originalState: {
            subject: otherSubject,
            classroom: [classroomB],
            professor: [professorB],
            dayOfWeek: 3,
            starttime: '19:00',
            endtime: '19:45',
            group: null,
        },
    });

    const result = normalizeTrocaAulaProposal(makeApiProposal([cardA, cardB]));

    assert.equal(result.canNormalize, true);
    assert.equal(result.entries.length, 2);
    assert.equal(result.entries[0].kind, 'modified');
    assert.equal(result.entries[1].kind, 'modified');
    assert.equal(result.entries[0].changes[0].type, 'time');
    assert.equal(result.entries[0].changes[0].to.day, 'QUI');
    assert.equal(result.entries[1].changes[0].type, 'time');
    assert.equal(result.entries[1].changes[0].to.day, 'QUA');
});

test('normalizes combined professor, classroom and time changes', () => {
    const result = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({
            professor: [professorB],
            classroom: [classroomB],
            dayOfWeek: 4,
            starttime: '19:00',
            endtime: '19:45',
        }),
    ]));

    assert.equal(result.canNormalize, true);
    assert.deepEqual(result.entries[0].changes.map(change => change.type), ['time', 'professor', 'classroom']);
});

test('refuses removed cards with UNSUPPORTED_CHANGE_IN_V1', () => {
    const result = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({ removed: true }),
    ]));

    assert.equal(result.canNormalize, false);
    assert.equal(result.entries[0].kind, 'removed');
    assert.ok(result.blockers.some(blocker => blocker.code === 'UNSUPPORTED_CHANGE_IN_V1'));
    assert.match(result.blockers[0].message, /manual/i);
});

test('refuses split-root and split-child duration/group families', () => {
    const root = makeCard({
        id: 'split-root',
        dayOfWeek: 2,
        starttime: '19:00',
        endtime: '19:45',
        originalState: {
            dayOfWeek: 2,
            starttime: '19:00',
            endtime: '20:30',
            group: null,
        },
    });
    const child = makeCard({
        id: 'split-child',
        parentCardId: 'split-root',
        isNew: true,
        originalState: undefined,
        dayOfWeek: 3,
        starttime: '19:00',
        endtime: '19:45',
    });
    delete child.originalState;

    const result = normalizeTrocaAulaProposal(makeApiProposal([root, child]));

    assert.equal(result.canNormalize, false);
    assert.deepEqual(result.entries.map(entry => entry.kind), ['split-root', 'split-child']);
    assert.equal(result.blockers.filter(blocker => blocker.code === 'UNSUPPORTED_CHANGE_IN_V1').length, 2);
    assert.equal(result.entries[1].original, null);
    assert.equal(result.entries[1].changes[0].type, 'time-add');
});

test('refuses grouped split siblings with same slot and group change', () => {
    const root = makeCard({
        id: 'group-root',
        group: 'Grupo 1',
        originalState: { group: null, dayOfWeek: 2, starttime: '19:00', endtime: '19:45' },
    });
    const sibling = makeCard({
        id: 'group-sibling',
        parentCardId: 'group-root',
        isNew: true,
        group: 'Grupo 2',
        originalState: undefined,
    });
    delete sibling.originalState;

    const result = normalizeTrocaAulaProposal(makeApiProposal([root, sibling]));

    assert.equal(result.canNormalize, false);
    assert.ok(result.entries.some(entry => entry.kind === 'split-root'));
    assert.ok(result.entries.some(entry => entry.kind === 'split-child'));
    assert.ok(result.blockers.some(blocker => blocker.code === 'UNSUPPORTED_CHANGE_IN_V1'));
});

test('refuses group change in a normal modified card', () => {
    const result = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({
            group: 'Grupo 1',
            originalState: { group: null, dayOfWeek: 2, starttime: '19:00', endtime: '19:45' },
        }),
    ]));

    assert.equal(result.canNormalize, false);
    assert.ok(result.blockers.some(blocker => blocker.code === 'UNSUPPORTED_CHANGE_IN_V1'));
    assert.ok(result.entries[0].changes.some(change => change.type === 'group'));
});

test('refuses snapshot card without originalState', () => {
    const card = makeCard();
    delete card.originalState;

    const result = normalizeTrocaAulaProposal(makeApiProposal([card]));

    assert.equal(result.canNormalize, false);
    assert.equal(result.entries[0].kind, 'snapshot');
    assert.ok(result.blockers.some(blocker => blocker.code === 'SNAPSHOT_BLOCKED'));
});

test('refuses subject and class changes', () => {
    const subjectChanged = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({ subject: otherSubject }),
    ]));
    assert.equal(subjectChanged.canNormalize, false);
    assert.ok(subjectChanged.blockers.some(blocker => blocker.code === 'UNSUPPORTED_CHANGE_IN_V1'));

    const classChanged = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({ className: otherClass }),
    ]));
    assert.equal(classChanged.canNormalize, false);
    assert.ok(classChanged.blockers.some(blocker => blocker.code === 'UNSUPPORTED_CHANGE_IN_V1'));
});

test('refuses invalid dayOfWeek outside 0..4 with UNSUPPORTED_DAY', () => {
    const result = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({
            dayOfWeek: 5,
            originalState: { dayOfWeek: 5, starttime: '19:00', endtime: '19:45' },
        }),
    ]));

    assert.equal(result.canNormalize, false);
    assert.ok(result.blockers.some(blocker => blocker.code === 'UNSUPPORTED_DAY'));
});

test('refuses date-range overrides', () => {
    const result = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({ startDate: '2030-03-10', endDate: '2030-03-17' }),
    ]));

    assert.equal(result.canNormalize, false);
    assert.ok(result.blockers.some(blocker => blocker.code === 'UNSUPPORTED_CHANGE_IN_V1'));
});

test('preserves optional EduPage hints from card entity objects without trusting them', () => {
    const result = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({
            edupageId: '*card-hint',
            subject: { ...subject, edupageId: '*subject-hint' },
            className: { ...className, edupageId: '*class-hint' },
            professor: [{ ...professorA, edupageId: '*teacher-hint' }],
            classroom: [{ ...classroomA, edupageId: '*room-hint' }],
            originalState: {
                subject: { ...subject, edupageId: '*subject-hint' },
                className: { ...className, edupageId: '*class-hint' },
                professor: [{ ...professorA, edupageId: '*teacher-hint' }],
                classroom: [{ ...classroomA, edupageId: '*room-hint' }],
                dayOfWeek: 2,
                starttime: '19:00',
                endtime: '19:45',
                group: null,
            },
        }),
    ]));

    assert.equal(result.canNormalize, true);
    assert.deepEqual(result.entries[0].hints, {
        cardId: '*card-hint',
        subjectId: '*subject-hint',
        classIds: ['*class-hint'],
        teacherIds: ['*teacher-hint'],
        classroomIds: ['*room-hint'],
    });
});

test('uses publicId and infers coordinator_bypass solicitante/reviewFlow metadata', () => {
    const result = normalizeTrocaAulaProposal(makeApiProposal([makeCard()], {
        id: undefined,
        publicId: 'PublicId123456',
        reviewFlow: undefined,
        reviewBypass: {
            skipped: true,
            submitterIdentification: 'coordenacao@example.test',
        },
    }));

    assert.equal(result.proposalId, 'PublicId123456');
    assert.equal(result.reviewFlow, 'coordinator_bypass');
    assert.equal(result.solicitante, 'coordenacao@example.test');
    assert.equal(result.canNormalize, true);
});

test('allows coordinator-approved duration split without blockers and preserves split-child target', () => {
    const root = makeCard({
        id: 'split-root',
        dayOfWeek: 2,
        starttime: '19:00',
        endtime: '20:30',
        originalState: {
            dayOfWeek: 2,
            starttime: '19:00',
            endtime: '22:00',
            group: null,
        },
    });
    const child = makeCard({
        id: 'split-child',
        parentCardId: 'split-root',
        isNew: true,
        originalState: undefined,
        dayOfWeek: 3,
        starttime: '19:00',
        endtime: '20:30',
        professor: [{ id: 'p1', name: 'Docente A' }],
        classroom: [{ id: 'r1', name: 'Sala 1' }],
    });
    delete child.originalState;

    const result = normalizeTrocaAulaProposal(makeApiProposal([root, child], {
        reviewFlow: 'coordinator_bypass',
    }));

    assert.equal(result.canNormalize, true);
    assert.deepEqual(result.blockers, []);
    assert.deepEqual(result.entries.map(e => e.kind), ['split-root', 'split-child']);
    assert.deepEqual(result.entries[1].target, {
        slot: { day: 'QUI', start: '19:00', end: '20:30' },
        professors: ['Docente A'],
        classrooms: ['Sala 1'],
    });
});

test('still refuses coordinator-approved grouped split (Grupo 1 / Grupo 2)', () => {
    const root = makeCard({
        id: 'group-root',
        group: 'Grupo 1',
        originalState: { group: null, dayOfWeek: 2, starttime: '19:00', endtime: '19:45' },
    });
    const sibling = makeCard({
        id: 'group-sibling',
        parentCardId: 'group-root',
        isNew: true,
        group: 'Grupo 2',
        originalState: undefined,
    });
    delete sibling.originalState;

    const result = normalizeTrocaAulaProposal(makeApiProposal([root, sibling], {
        reviewFlow: 'coordinator_approver',
    }));

    assert.equal(result.canNormalize, false);
    assert.ok(result.blockers.some(blocker => blocker.code === 'UNSUPPORTED_CHANGE_IN_V1'));
});

test('normalizes shared-class modified card preserving display class string and classes array', () => {
    const sharedClasses = [className, otherClass];
    const result = normalizeTrocaAulaProposal(makeApiProposal([
        makeCard({
            className: sharedClasses,
            classroom: [classroomA, classroomB],
            originalState: {
                className: sharedClasses,
                classroom: [classroomA],
            },
        }),
    ]));

    assert.equal(result.canNormalize, true);
    assert.deepEqual(result.blockers, []);
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].class, 'TUR-1A, TUR-2B');
    assert.deepEqual(result.entries[0].classes, ['TUR-1A', 'TUR-2B']);
    assert.deepEqual(result.entries[0].changes, [
        { type: 'classroom', removed: [], added: ['Sala 2'] },
    ]);
});
