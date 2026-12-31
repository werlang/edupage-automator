/**
 * Pure normalizer for TrocaAula API proposal payloads (scope v1).
 * No DOM or chrome.* APIs are used so the module can run in the extension executor
 * page and in Node.js tests.
 */

const BRIDGE_DAYS = ['SEG', 'TER', 'QUA', 'QUI', 'SEX'];
const REVIEW_FLOWS = new Set(['professor', 'coordinator_bypass', 'coordinator_approver']);
const COORDINATOR_REVIEW_FLOWS = new Set(['coordinator_bypass', 'coordinator_approver']);

const DATE_OVERRIDE_FIELDS = [
    'date',
    'dates',
    'startDate',
    'endDate',
    'dateStart',
    'dateEnd',
    'fromDate',
    'toDate',
    'dateFrom',
    'dateTo',
    'dateRange',
    'overrideDate',
    'temporary',
    'startWeek',
    'endWeek',
    'weekStart',
    'weekEnd',
];

const EDU_PAGE_HINT_KEYS = [
    'edupageId',
    'edupageid',
    'edupage_id',
    'eduPageId',
];

/**
 * Normalizes text for loose comparisons without changing display labels.
 *
 * @param {*} value Raw text.
 * @returns {string} Normalized lowercase text.
 */
function normalizeText(value) {
    return String(value ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
}

/**
 * Converts a value or array into an array.
 *
 * @param {*} value Candidate value.
 * @returns {Array} Array value.
 */
function toArray(value) {
    if (Array.isArray(value)) return value;
    if (value === undefined || value === null) return [];
    return [value];
}

/**
 * Extracts a human-readable label from a TrocaAula entity object or primitive.
 *
 * @param {*} entity Entity object, id, or name.
 * @returns {string} Display label.
 */
function entityLabel(entity) {
    if (entity === undefined || entity === null) return '';
    if (typeof entity === 'string' || typeof entity === 'number') return String(entity).trim();
    if (typeof entity !== 'object') return '';
    const value = entity.name
        ?? entity.fullName
        ?? entity.abbreviation
        ?? entity.short
        ?? entity.label
        ?? entity.id
        ?? entity.edupageId
        ?? '';
    return String(value).trim();
}

/**
 * Extracts the TrocaAula id hint of an entity when it is a primitive or object.
 *
 * @param {*} entity Entity value.
 * @returns {string|null} Id string or null.
 */
function entityId(entity) {
    if (entity === undefined || entity === null) return null;
    if (typeof entity === 'string' || typeof entity === 'number') {
        const text = String(entity).trim();
        return text || null;
    }
    if (typeof entity !== 'object') return null;
    const value = entity.id ?? entity.publicId ?? entity.edupageId ?? null;
    if (value === undefined || value === null || String(value).trim() === '') return null;
    return String(value).trim();
}

/**
 * Maps a list of entities to labels.
 *
 * @param {*} list Entity list or single entity.
 * @returns {string[]} Display labels.
 */
function entityLabels(list) {
    return toArray(list).map(entityLabel).filter(Boolean);
}

/**
 * Builds a label-based key for diffing entity lists when ids are absent.
 *
 * @param {*} entity Entity value.
 * @returns {string} Stable comparison key.
 */
function entityKey(entity) {
    const label = normalizeText(entityLabel(entity));
    if (label) return `label:${label}`;
    const id = entityId(entity);
    return id ? `id:${normalizeText(id)}` : '';
}

/**
 * Compares two entity lists by normalized label/id keys.
 *
 * @param {*} left First list.
 * @param {*} right Second list.
 * @returns {{ changed: boolean, removed: string[], added: string[] }} Diff result.
 */
function diffEntityLists(left, right) {
    const leftItems = toArray(left).filter(item => entityKey(item));
    const rightItems = toArray(right).filter(item => entityKey(item));
    const leftKeys = leftItems.map(entityKey);
    const rightKeys = rightItems.map(entityKey);
    const changed = leftKeys.length !== rightKeys.length
        || leftKeys.some((key, index) => key !== rightKeys[index])
        || [...leftKeys].sort().join('\u0000') !== [...rightKeys].sort().join('\u0000');

    if (!changed) {
        return { changed: false, removed: [], added: [] };
    }

    const rightCount = new Map();
    for (const key of rightKeys) rightCount.set(key, (rightCount.get(key) || 0) + 1);
    const leftCount = new Map();
    for (const key of leftKeys) leftCount.set(key, (leftCount.get(key) || 0) + 1);

    const removed = leftItems
        .filter((item) => {
            const key = entityKey(item);
            const count = rightCount.get(key) || 0;
            if (count > 0) {
                rightCount.set(key, count - 1);
                return false;
            }
            return true;
        })
        .map(entityLabel)
        .filter(Boolean);

    const added = rightItems
        .filter((item) => {
            const key = entityKey(item);
            const count = leftCount.get(key) || 0;
            if (count > 0) {
                leftCount.set(key, count - 1);
                return false;
            }
            return true;
        })
        .map(entityLabel)
        .filter(Boolean);

    return { changed: true, removed, added };
}

/**
 * Compares two single entity values (subject/class/group-like).
 *
 * @param {*} left First entity.
 * @param {*} right Second entity.
 * @returns {boolean} True when both represent the same entity.
 */
function sameSingleEntity(left, right) {
    const leftLabel = normalizeText(entityLabel(left));
    const rightLabel = normalizeText(entityLabel(right));
    if (leftLabel && rightLabel && leftLabel === rightLabel) return true;
    const leftIsObject = left && typeof left === 'object';
    const rightIsObject = right && typeof right === 'object';
    if (leftIsObject && rightIsObject) {
        const leftId = entityId(left);
        const rightId = entityId(right);
        if (leftId && rightId && normalizeText(leftId) === normalizeText(rightId)) return true;
    }
    return leftLabel === rightLabel;
}

/**
 * Compares two entity lists for equality.
 *
 * @param {*} left First list.
 * @param {*} right Second list.
 * @returns {boolean} True when lists match by entity keys.
 */
function sameEntityList(left, right) {
    const leftKeys = toArray(left).map(entityKey).filter(Boolean).sort();
    const rightKeys = toArray(right).map(entityKey).filter(Boolean).sort();
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every((key, index) => key === rightKeys[index]);
}

/**
 * Maps dayOfWeek/TrocaAula day to the schema day label.
 *
 * @param {*} value Numeric weekday (0..4) or existing day label.
 * @returns {string|null} Schema day label or null when invalid.
 */
function mapDay(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'string') {
        const upper = value.trim().toUpperCase();
        if (BRIDGE_DAYS.includes(upper)) return upper;
    }
    const number = Number(value);
    if (Number.isInteger(number) && number >= 0 && number <= 4) {
        return BRIDGE_DAYS[number];
    }
    return null;
}

/**
 * Normalizes a group value to a string label or null.
 *
 * @param {*} value Raw group value.
 * @returns {string|null} Group label.
 */
function normalizeGroupValue(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'object') {
        const label = entityLabel(value);
        return label || null;
    }
    return String(value).trim() || null;
}

/**
 * Extracts an explicit EduPage hint id from an entity object.
 *
 * @param {*} entity Entity object.
 * @returns {string|null} Hint id or null.
 */
function edupageHintId(entity) {
    if (!entity || typeof entity !== 'object' || Array.isArray(entity)) return null;
    for (const key of EDU_PAGE_HINT_KEYS) {
        const value = entity[key];
        if (value !== undefined && value !== null && String(value).trim() !== '') {
            return String(value).trim();
        }
    }
    for (const key of Object.keys(entity)) {
        const normalizedKey = key.toLowerCase().replace(/[_-]/g, '');
        if (normalizedKey === 'edupageid') {
            const value = entity[key];
            if (value !== undefined && value !== null && String(value).trim() !== '') {
                return String(value).trim();
            }
        }
    }
    return null;
}

/**
 * Collects explicit EduPage hint ids from one or more entity objects.
 *
 * @param {*} list Entity list or single entity.
 * @returns {string[]} Hint ids.
 */
function edupageHintIds(list) {
    return toArray(list)
        .map(edupageHintId)
        .filter(Boolean);
}

/**
 * Builds optional EduPage id hints preserved from card entity objects.
 *
 * @param {Record<string, unknown>} card Modified card.
 * @returns {Record<string, unknown>|undefined} Hints object or undefined.
 */
function buildHints(card) {
    if (!card || typeof card !== 'object') return undefined;
    const hints = {};
    const cardHint = edupageHintId(card);
    if (cardHint) hints.cardId = cardHint;
    if (card.cardId !== undefined && card.cardId !== null && String(card.cardId).trim() !== '') {
        hints.cardId = hints.cardId || String(card.cardId).trim();
    }

    const subjectHint = edupageHintId(card.subject);
    if (subjectHint) hints.subjectId = subjectHint;
    const classHints = edupageHintIds(card.className ?? card.class);
    if (classHints.length) hints.classIds = classHints;
    const groupHint = edupageHintId(card.group);
    if (groupHint) hints.groupId = groupHint;
    const teacherHints = edupageHintIds(card.professor ?? card.teachers);
    if (teacherHints.length) hints.teacherIds = teacherHints;
    const classroomHints = edupageHintIds(card.classroom ?? card.classrooms);
    if (classroomHints.length) hints.classroomIds = classroomHints;

    return Object.keys(hints).length ? hints : undefined;
}

/**
 * Checks whether a card/original state carries a date-range override marker.
 *
 * @param {*} value Card or original state object.
 * @returns {boolean} True when a date scoping field is present.
 */
function hasDateOverride(value) {
    if (!value || typeof value !== 'object') return false;
    for (const key of DATE_OVERRIDE_FIELDS) {
        if (!Object.hasOwn(value, key)) continue;
        const field = value[key];
        if (field === undefined || field === null || field === '' || field === false) continue;
        if (Array.isArray(field) && field.length === 0) continue;
        if (typeof field === 'string' && field.trim() === '') continue;
        if (typeof field === 'object' && !Array.isArray(field) && Object.keys(field).length === 0) continue;
        return true;
    }
    return false;
}

/**
 * Builds a schema slot object.
 *
 * @param {*} dayValue Day value.
 * @param {*} start Start time.
 * @param {*} end End time.
 * @returns {{ day: string|null, start: string|null, end: string|null }} Schema slot.
 */
function makeSlot(dayValue, start, end) {
    return {
        day: mapDay(dayValue),
        start: start === undefined || start === null || start === '' ? null : String(start),
        end: end === undefined || end === null || end === '' ? null : String(end),
    };
}

/**
 * Adds a blocker object when its code/message has not been recorded yet for the entry.
 *
 * @param {object[]} blockers Blocker accumulator.
 * @param {string} code Stable blocker code.
 * @param {string} message Clear pt-BR explanation.
 * @param {number} entryIndex Zero-based entry index.
 * @returns {void}
 */
function addBlocker(blockers, code, message, entryIndex) {
    if (blockers.some(blocker => blocker.code === code && blocker.entryIndex === entryIndex && blocker.message === message)) {
        return;
    }
    blockers.push({ code, message, entryIndex });
}

/**
 * Reads an originalState value with fallback to the current card value for partial states.
 *
 * @param {Record<string, unknown>|null} originalState Original state object.
 * @param {Record<string, unknown>} card Current card.
 * @param {string} key Property name.
 * @returns {*} Original value or card fallback.
 */
function originalValue(originalState, card, key) {
    if (originalState && Object.hasOwn(originalState, key) && originalState[key] !== undefined) {
        return originalState[key];
    }
    return card?.[key];
}

/**
 * Builds the schema original snapshot from originalState values.
 *
 * @param {Record<string, unknown>|null} originalState Original state object.
 * @param {Record<string, unknown>} card Current card.
 * @returns {Record<string, unknown>|null} Schema original snapshot.
 */
function buildOriginal(originalState, card) {
    if (!originalState) return null;
    return {
        slot: makeSlot(
            originalValue(originalState, card, 'dayOfWeek'),
            originalValue(originalState, card, 'starttime'),
            originalValue(originalState, card, 'endtime'),
        ),
        professors: entityLabels(originalValue(originalState, card, 'professor')),
        classrooms: entityLabels(originalValue(originalState, card, 'classroom')),
    };
}

/**
 * Computes schema-supported changes between originalState (or card fallback) and card.
 *
 * @param {Record<string, unknown>} card Current card.
 * @param {Record<string, unknown>|null} originalState Original state object.
 * @param {object[]} blockers Blocker accumulator.
 * @param {number} entryIndex Entry index.
 * @param {{ addUnsupportedBlockers?: boolean }} [options={}] Behavior toggles.
 * @returns {object[]} Schema change entries.
 */
function buildChanges(card, originalState, blockers, entryIndex, { addUnsupportedBlockers = true } = {}) {
    const changes = [];
    const getOriginal = key => originalValue(originalState, card, key);

    const origDayRaw = getOriginal('dayOfWeek');
    const curDayRaw = card?.dayOfWeek;
    const origDay = mapDay(origDayRaw);
    const curDay = mapDay(curDayRaw);
    if (origDay === null) {
        addBlocker(
            blockers,
            'UNSUPPORTED_DAY',
            'Dia da semana inválido no estado original (apenas segunda a sexta). Aplique manualmente no TT.',
            entryIndex,
        );
    }
    if (curDay === null) {
        addBlocker(
            blockers,
            'UNSUPPORTED_DAY',
            'Dia da semana inválido (apenas segunda a sexta). Aplique manualmente no TT.',
            entryIndex,
        );
    }

    const origStart = getOriginal('starttime');
    const origEnd = getOriginal('endtime');
    const curStart = card?.starttime;
    const curEnd = card?.endtime;
    if (origDayRaw !== curDayRaw || origStart !== curStart || origEnd !== curEnd) {
        changes.push({
            type: 'time',
            from: { day: origDay, start: origStart ?? null, end: origEnd ?? null },
            to: { day: curDay, start: curStart ?? null, end: curEnd ?? null },
        });
    }

    const professorDiff = diffEntityLists(getOriginal('professor'), card?.professor);
    if (professorDiff.changed) {
        changes.push({
            type: 'professor',
            removed: professorDiff.removed,
            added: professorDiff.added,
        });
    }

    const classroomDiff = diffEntityLists(getOriginal('classroom'), card?.classroom);
    if (classroomDiff.changed) {
        changes.push({
            type: 'classroom',
            removed: classroomDiff.removed,
            added: classroomDiff.added,
        });
    }

    const origGroup = normalizeGroupValue(getOriginal('group'));
    const curGroup = normalizeGroupValue(card?.group);
    if (origGroup !== curGroup) {
        changes.push({ type: 'group', from: origGroup, to: curGroup });
        if (addUnsupportedBlockers) {
            addBlocker(
                blockers,
                'UNSUPPORTED_CHANGE_IN_V1',
                'Mudança de grupo não é suportada na v1. Aplique manualmente no TT.',
                entryIndex,
            );
        }
    }

    if (addUnsupportedBlockers) {
        if (!sameSingleEntity(getOriginal('subject'), card?.subject)) {
            addBlocker(
                blockers,
                'UNSUPPORTED_CHANGE_IN_V1',
                'Mudança de disciplina não é suportada na v1. Aplique manualmente no TT.',
                entryIndex,
            );
        }

        const originalClass = originalState && (Object.hasOwn(originalState, 'className') || Object.hasOwn(originalState, 'class'))
            ? (Object.hasOwn(originalState, 'className') ? originalState.className : originalState.class)
            : (card?.className ?? card?.class);
        const currentClass = card?.className ?? card?.class;
        if (!sameEntityList(originalClass, currentClass)) {
            addBlocker(
                blockers,
                'UNSUPPORTED_CHANGE_IN_V1',
                'Mudança de turma não é suportada na v1. Aplique manualmente no TT.',
                entryIndex,
            );
        }
    }

    return changes;
}

/**
 * Normalizes a TrocaAula GET /admin/proposals/:id payload to the proposal schema
 * contract for v1 (only modified professor/classroom/time changes), returning
 * the normalized envelope plus blockers and canNormalize.
 *
 * @param {Record<string, unknown>} apiProposal TrocaAula API proposal payload.
 * @returns {Record<string, unknown>} Normalized proposal contract with blockers and canNormalize.
 */
export function normalizeTrocaAulaProposal(apiProposal = {}) {
    const blockers = [];
    const cards = Array.isArray(apiProposal?.modifiedCards) ? apiProposal.modifiedCards : [];
    const entries = [];

    const reviewFlowValue = apiProposal?.reviewFlow;
    let reviewFlow = REVIEW_FLOWS.has(reviewFlowValue) ? reviewFlowValue : null;
    if (!reviewFlow) {
        if (apiProposal?.reviewBypass?.skipped === true) {
            reviewFlow = 'coordinator_bypass';
        } else if (Array.isArray(apiProposal?.professors)
            && apiProposal.professors.some(professor => professor?.reviewerType === 'coordinator')) {
            reviewFlow = 'coordinator_approver';
        } else if (apiProposal?.reviewBypass?.skipped === false) {
            reviewFlow = 'professor';
        }
    }
    const isCoordinatorApproved = COORDINATOR_REVIEW_FLOWS.has(reviewFlow);

    const cardById = new Map();
    for (const item of cards) {
        if (item && item.id !== undefined && item.id !== null) {
            cardById.set(String(item.id), item);
        }
    }
    const findSplitRootCard = (item) => {
        let current = item;
        const visited = new Set();
        while (current?.parentCardId && !visited.has(String(current.parentCardId))) {
            const parentKey = String(current.parentCardId);
            visited.add(parentKey);
            const parent = cardById.get(parentKey);
            if (!parent) break;
            current = parent;
        }
        return current;
    };

    if (cards.length === 0) {
        addBlocker(
            blockers,
            'EMPTY_PROPOSAL',
            'A proposta não contém alterações para normalizar. Aplique manualmente no TT.',
            -1,
        );
    }

    cards.forEach((card, index) => {
        if (!card || typeof card !== 'object') {
            addBlocker(
                blockers,
                'UNSUPPORTED_CHANGE_IN_V1',
                'Cartão inválido na proposta. Aplique manualmente no TT.',
                index,
            );
            return;
        }

        const originalState = card.originalState && typeof card.originalState === 'object'
            ? card.originalState
            : null;
        const cardId = card.id === undefined || card.id === null ? null : String(card.id);
        const parentId = card.parentCardId ? String(card.parentCardId) : null;
        const hasChildren = cardId !== null && cards.some(other => other && other !== card
            && other.parentCardId && String(other.parentCardId) === cardId);
        const isSplit = Boolean(parentId) || card.isNew === true || hasChildren;
        const hints = buildHints(card);

        const subjectValue = card.subject ?? originalState?.subject ?? '';
        const subject = entityLabel(subjectValue);
        const subjectCode = card.subjectCode
            ?? (subjectValue && typeof subjectValue === 'object' ? (subjectValue.short || null) : null);
        const classValue = card.className ?? card.class ?? originalState?.className ?? originalState?.class ?? '';
        const classLabels = entityLabels(classValue);
        const classLabel = classLabels.join(', ');
        const originalGroup = normalizeGroupValue(originalValue(originalState, card, 'group'));

        const baseEntry = {
            kind: 'modified',
            ...(cardId ? { cardId } : {}),
            ...(parentId ? { parentCardId: parentId } : {}),
            subject,
            subjectCode: subjectCode ?? null,
            class: classLabel,
            ...(classLabels.length > 1 ? { classes: classLabels } : {}),
            group: originalGroup,
            original: buildOriginal(originalState, card),
            changes: [],
            ...(hints ? { hints } : {}),
        };

        if (hasDateOverride(card) || (originalState && hasDateOverride(originalState))) {
            addBlocker(
                blockers,
                'UNSUPPORTED_CHANGE_IN_V1',
                'Alterações com data/faixa de datas (override temporário) não são suportadas na v1. Aplique manualmente no TT.',
                index,
            );
        }

        if (card.removed === true) {
            if (!isCoordinatorApproved) {
                addBlocker(
                    blockers,
                    'UNSUPPORTED_CHANGE_IN_V1',
                    'Remoção de aula/cartão exige aprovação da coordenação e preservação da carga total. Aplique manualmente no TT.',
                    index,
                );
            }
            entries.push({
                ...baseEntry,
                kind: 'removed',
                changes: [],
            });
            return;
        }

        if (isSplit) {
            const isChild = Boolean(parentId) || (card.isNew === true && !hasChildren);
            const rootCard = findSplitRootCard(card);
            const rootOriginalGroup = normalizeGroupValue(
                rootCard?.originalState?.group ?? rootCard?.group ?? originalGroup,
            );
            const currentGroup = normalizeGroupValue(card.group);
            const isGroupedSplit = (rootCard?.originalState && normalizeGroupValue(rootCard.group) !== rootOriginalGroup)
                || currentGroup !== rootOriginalGroup;

            if (isGroupedSplit) {
                addBlocker(
                    blockers,
                    'UNSUPPORTED_CHANGE_IN_V1',
                    'Split de grupo (Grupo 1/Grupo 2) não é suportado automaticamente. Aplique manualmente no TT.',
                    index,
                );
            } else if (!isCoordinatorApproved) {
                addBlocker(
                    blockers,
                    'UNSUPPORTED_CHANGE_IN_V1',
                    'Quebra/junção de blocos didáticos exige aprovação da coordenação (coordinator_approver ou coordinator_bypass). Aplique manualmente no TT.',
                    index,
                );
            }

            if (isChild) {
                const targetSlot = makeSlot(card.dayOfWeek, card.starttime, card.endtime);
                if (targetSlot.day === null) {
                    addBlocker(
                        blockers,
                        'UNSUPPORTED_DAY',
                        'Dia da semana inválido no cartão filho do split. Aplique manualmente no TT.',
                        index,
                    );
                }
                entries.push({
                    ...baseEntry,
                    kind: 'split-child',
                    original: null,
                    target: {
                        slot: targetSlot,
                        professors: entityLabels(card.professor ?? card.professors),
                        classrooms: entityLabels(card.classroom ?? card.classrooms),
                    },
                    changes: [{ type: 'time-add', to: targetSlot }],
                });
            } else {
                entries.push({
                    ...baseEntry,
                    kind: 'split-root',
                    changes: buildChanges(card, originalState, blockers, index, { addUnsupportedBlockers: !isGroupedSplit }),
                });
            }
            return;
        }

        if (!originalState) {
            addBlocker(
                blockers,
                'SNAPSHOT_BLOCKED',
                'Cartão sem histórico de alteração (snapshot) não pode ser executado automaticamente. Aplique manualmente no TT.',
                index,
            );
            entries.push({
                ...baseEntry,
                kind: 'snapshot',
                original: null,
                changes: [],
            });
            return;
        }

        const changes = buildChanges(card, originalState, blockers, index);
        entries.push({
            ...baseEntry,
            kind: 'modified',
            changes,
        });
    });

    const professors = Array.isArray(apiProposal?.professors) ? apiProposal.professors : [];
    const coordinatorApprover = professors.find(professor => professor?.reviewerType === 'coordinator');
    const solicitante = apiProposal?.reviewBypass?.submitterIdentification
        ?? apiProposal?.solicitante
        ?? coordinatorApprover?.id
        ?? null;
    const proposalId = apiProposal?.publicId ?? apiProposal?.proposalId ?? apiProposal?.id ?? null;
    const proposalDate = apiProposal?.date ?? apiProposal?.proposalDate ?? null;
    const status = typeof apiProposal?.status === 'string'
        ? apiProposal.status
        : (apiProposal?.fullyAccepted === true
            ? 'accepted'
            : (apiProposal?.fullyRejected === true ? 'rejected' : 'pending'));

    return {
        source: 'trocaaula-api',
        proposalId: proposalId === null || proposalId === undefined ? null : String(proposalId),
        proposalDate: proposalDate === null || proposalDate === undefined ? null : String(proposalDate),
        solicitante: solicitante === null || solicitante === undefined ? null : String(solicitante),
        status,
        reviewFlow,
        entries,
        blockers,
        canNormalize: blockers.length === 0,
    };
}

export default normalizeTrocaAulaProposal;
