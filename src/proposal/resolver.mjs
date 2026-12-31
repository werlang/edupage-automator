/**
 * Pure resolver for normalized TrocaAula proposals (scope v1: modified
 * professor/classroom/time changes). Resolves labels against fresh EduPage
 * tables into safe lessons/cards update operations and warnings. No DOM or
 * chrome.* APIs are used.
 */

const DAY_BITMASKS = {
    SEG: '10000',
    TER: '01000',
    QUA: '00100',
    QUI: '00010',
    SEX: '00001',
};

const POOL_TOKENS = new Set(['*subject', '*teacher', '*normal']);
const COORDINATOR_REVIEW_FLOWS = new Set(['coordinator_approver', 'coordinator_bypass']);

/**
 * Descriptor used to fetch all tables needed for proposal resolution.
 * Frozen so callers cannot mutate the shared contract.
 */
export const REQUIRED_FETCH_DESCRIPTOR = Object.freeze({
    op: 'fetch',
    needed_part: Object.freeze({
        globals: ['tt_name'],
        subjects: ['id', 'name', 'short', 'edupageid', 'metaclassroomids'],
        teachers: ['id', 'name', 'firstname', 'lastname', 'short', 'edupageid'],
        classes: ['id', 'name', 'short', 'edupageid'],
        groups: ['id', 'name', 'classid', 'entireclass'],
        divisions: ['id', 'classid', 'groupids'],
        classrooms: ['id', 'name', 'short', 'edupageid'],
        lessons: [
            'id', 'subjectid', 'teacherids', 'classids', 'groupids', 'count',
            'durationperiods', 'metaclassroomidss', 'classroomidss',
            'termsdefid', 'weeksdefid', 'daysdefid',
        ],
        cards: ['id', 'lessonid', 'period', 'days', 'weeks', 'classroomids', 'locked'],
        periods: ['id', 'period', 'short', 'starttime', 'endtime'],
        daysdefs: ['id', 'short', 'vals', 'typ'],
        weeksdefs: ['id', 'short', 'vals', 'typ'],
        termsdefs: ['id', 'short', 'vals', 'typ'],
    }),
    needed_combos: Object.freeze({}),
});

/**
 * Normalizes text for loose label comparisons.
 *
 * @param {*} value Raw text.
 * @returns {string} Normalized text.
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
 * Clones plain arrays/objects to keep operation payloads detached from tables.
 *
 * @param {*} value Value to clone.
 * @returns {*} Cloned value.
 */
function cloneValue(value) {
    if (Array.isArray(value)) return value.map(cloneValue);
    if (value && typeof value === 'object') {
        return Object.keys(value).reduce((accumulator, key) => {
            accumulator[key] = cloneValue(value[key]);
            return accumulator;
        }, {});
    }
    return value;
}

/**
 * Normalizes an id list to strings, dropping empty entries.
 *
 * @param {*} value Id list or id.
 * @returns {string[]} Cleaned ids.
 */
function cleanIdList(value) {
    return toArray(value)
        .map(item => (item === undefined || item === null ? '' : String(item).trim()))
        .filter(Boolean);
}

/**
 * Clones a list preserving empty placeholders (for card classroomids).
 *
 * @param {*} value Raw list.
 * @returns {string[]} Cleaned id list preserving ''.
 */
function stringListPreserveEmpty(value) {
    return toArray(value).map(item => (item === undefined || item === null ? '' : String(item)));
}

/**
 * Clones metaclassroomidss slot arrays.
 *
 * @param {*} value Raw slot list.
 * @returns {string[][]} Slot list.
 */
function cloneSlots(value) {
    return toArray(value).map(slot => stringListPreserveEmpty(slot));
}

/**
 * Returns whether two string lists share at least one non-empty value.
 *
 * @param {*} left First list.
 * @param {*} right Second list.
 * @returns {boolean} True on overlap.
 */
function intersects(left, right) {
    const leftSet = new Set(cleanIdList(left));
    if (leftSet.size === 0) return false;
    return cleanIdList(right).some(item => leftSet.has(item));
}

/**
 * Compares two id lists as sets (order-insensitive).
 *
 * @param {*} left First list.
 * @param {*} right Second list.
 * @returns {boolean} True when both contain the same ids.
 */
function sameIdSet(left, right) {
    const leftIds = [...new Set(cleanIdList(left))].sort();
    const rightIds = [...new Set(cleanIdList(right))].sort();
    if (leftIds.length !== rightIds.length) return false;
    return leftIds.every((id, index) => id === rightIds[index]);
}

/**
 * Reads rows for a table from an accessor tables array or keyed object.
 *
 * @param {Record<string, unknown>|Array<Record<string, unknown>>} tables Tables input.
 * @param {string} name Table name.
 * @returns {Record<string, unknown>[]} Table rows.
 */
function getTableRows(tables, name) {
    if (Array.isArray(tables)) {
        const table = tables.find(entry => entry?.id === name || entry?.name === name);
        if (!table) return [];
        if (Array.isArray(table)) return table;
        return toArray(table.data_rows ?? table.rows);
    }
    if (!tables || typeof tables !== 'object') return [];
    const value = tables[name];
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
        return toArray(value.data_rows ?? value.rows);
    }
    return [];
}

/**
 * Adds a deduplicated blocker object.
 *
 * @param {object[]} blockers Blocker accumulator.
 * @param {{ code: string, entityType?: string, entryIndex?: number, message: string }} blocker Blocker payload.
 * @returns {void}
 */
function addBlocker(blockers, blocker) {
    if (blockers.some(existing => existing.code === blocker.code
        && existing.entryIndex === blocker.entryIndex
        && existing.entityType === blocker.entityType
        && existing.message === blocker.message)) {
        return;
    }
    blockers.push(blocker);
}

/**
 * Resolves a slot day/time into EduPage period and day bitmask.
 *
 * @param {{ day: string, start: string, end: string }} slot Normalized slot.
 * @param {Record<string, unknown>[]} periods Fresh periods table.
 * @param {object[]} blockers Blocker accumulator.
 * @param {number} entryIndex Entry index.
 * @param {'original'|'target'} slotRole Slot role for messages.
 * @returns {{ period: string, days: string, durationperiods: number, day: string }|null} Resolved slot.
 */
function resolveSlot(slot, periods, blockers, entryIndex, slotRole) {
    if (!slot || typeof slot !== 'object') {
        addBlocker(blockers, {
            code: 'STALE_ORIGINAL_STATE',
            entityType: 'slot',
            entryIndex,
            message: 'Slot original ausente ou inválido no estado da proposta. Aplique manualmente no TT.',
        });
        return null;
    }

    const day = String(slot.day ?? '').trim().toUpperCase();
    const days = DAY_BITMASKS[day] || null;
    if (!days || !/^[01]{5}$/.test(days)) {
        addBlocker(blockers, {
            code: 'UNSUPPORTED_DAY',
            entityType: 'day',
            entryIndex,
            message: `Dia inválido no slot ${slotRole} (${slot.day ?? 'vazio'}). Aplique manualmente no TT.`,
        });
        return null;
    }

    const start = String(slot.start ?? '').trim();
    const end = String(slot.end ?? '').trim();
    const exactMatches = periods.filter(row => String(row.starttime ?? '').trim() === start
        && String(row.endtime ?? '').trim() === end);

    if (exactMatches.length === 1) {
        const period = String(exactMatches[0].period ?? exactMatches[0].id ?? '').trim();
        if (!period) {
            addBlocker(blockers, {
                code: 'MISSING_ENTITY',
                entityType: 'period',
                entryIndex,
                message: `Período sem identificador para ${day} ${start}-${end}. Aplique manualmente no TT.`,
            });
            return null;
        }
        const explicitDuration = Number(exactMatches[0].durationperiods);
        return {
            period,
            days,
            durationperiods: Number.isInteger(explicitDuration) && explicitDuration > 0 ? explicitDuration : 1,
            day,
        };
    }

    if (exactMatches.length > 1) {
        addBlocker(blockers, {
            code: 'AMBIGUOUS_MATCH',
            entityType: 'period',
            entryIndex,
            message: `Mais de um período corresponde a ${day} ${start}-${end}. Aplique manualmente no TT.`,
        });
        return null;
    }

    const startRows = periods.filter(row => String(row.starttime ?? '').trim() === start);
    const endRows = periods.filter(row => String(row.endtime ?? '').trim() === end);
    if (startRows.length === 0 || endRows.length === 0) {
        addBlocker(blockers, {
            code: 'MISSING_ENTITY',
            entityType: 'period',
            entryIndex,
            message: `Horário ${day} ${start || '?'}-${end || '?'} (${slotRole}) não corresponde a nenhum período do EduPage. Aplique manualmente no TT.`,
        });
        return null;
    }

    if (startRows.length > 1 || endRows.length > 1) {
        addBlocker(blockers, {
            code: 'AMBIGUOUS_MATCH',
            entityType: 'period',
            entryIndex,
            message: `Mais de um período corresponde ao horário ${day} ${start}-${end}. Aplique manualmente no TT.`,
        });
        return null;
    }

    const startRow = startRows[0];
    const endRow = endRows[0];
    const startNumber = Number(startRow.period);
    const endNumber = Number(endRow.period);
    if (!Number.isInteger(startNumber) || !Number.isInteger(endNumber) || endNumber < startNumber) {
        addBlocker(blockers, {
            code: 'MISSING_ENTITY',
            entityType: 'period',
            entryIndex,
            message: `Período inicial/final inválido para ${day} ${start}-${end}. Aplique manualmente no TT.`,
        });
        return null;
    }

    const periodByNumber = new Map();
    for (const row of periods) {
        const number = Number(row.period);
        if (Number.isInteger(number) && number >= startNumber && number <= endNumber) {
            periodByNumber.set(number, row);
        }
    }
    for (let number = startNumber; number <= endNumber; number += 1) {
        if (!periodByNumber.has(number)) {
            addBlocker(blockers, {
                code: 'MISSING_ENTITY',
                entityType: 'period',
                entryIndex,
                message: `Sequência de períodos incompleta entre ${start} e ${end}. Aplique manualmente no TT.`,
            });
            return null;
        }
    }

    const period = String(startRow.period ?? startRow.id ?? '').trim();
    if (!period) {
        addBlocker(blockers, {
            code: 'MISSING_ENTITY',
            entityType: 'period',
            entryIndex,
            message: `Período inicial sem identificador para ${day} ${start}-${end}. Aplique manualmente no TT.`,
        });
        return null;
    }

    return {
        period,
        days,
        durationperiods: endNumber - startNumber + 1,
        day,
    };
}

/**
 * Checks whether a row matches a subject/class-like label.
 *
 * @param {Record<string, unknown>} row Table row.
 * @param {string} label Expected label.
 * @returns {boolean} True on match.
 */
function rowMatchesLabel(row, label) {
    const expected = normalizeText(label);
    if (!expected) return false;
    return normalizeText(row?.name) === expected
        || normalizeText(row?.short) === expected
        || normalizeText(row?.abbreviation) === expected;
}

/**
 * Resolves a subject by name/short/code.
 *
 * @param {{ subject?: string, subjectCode?: string }} entry Normalized entry.
 * @param {Record<string, unknown>[]} subjects Fresh subjects table.
 * @param {object[]} blockers Blocker accumulator.
 * @param {number} entryIndex Entry index.
 * @returns {Record<string, unknown>|null} Matched subject row.
 */
function resolveSubject(entry, subjects, blockers, entryIndex) {
    const subjectLabel = normalizeText(entry?.subject);
    const codeLabel = normalizeText(entry?.subjectCode);
    const matches = subjects.filter(row => {
        if (subjectLabel && (normalizeText(row.name) === subjectLabel || normalizeText(row.short) === subjectLabel)) {
            return true;
        }
        if (codeLabel && normalizeText(row.short) === codeLabel) return true;
        return false;
    });

    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
        addBlocker(blockers, {
            code: 'AMBIGUOUS_MATCH',
            entityType: 'subject',
            entryIndex,
            message: `Mais de uma disciplina corresponde a "${entry?.subject ?? entry?.subjectCode ?? ''}". Aplique manualmente no TT.`,
        });
        return null;
    }
    addBlocker(blockers, {
        code: 'MISSING_ENTITY',
        entityType: 'subject',
        entryIndex,
        message: `Disciplina "${entry?.subject ?? entry?.subjectCode ?? ''}" não encontrada no EduPage. Aplique manualmente no TT.`,
    });
    return null;
}

/**
 * Resolves a class by name/short.
 *
 * @param {string} classLabel Normalized class label.
 * @param {Record<string, unknown>[]} classes Fresh classes table.
 * @param {object[]} blockers Blocker accumulator.
 * @param {number} entryIndex Entry index.
 * @returns {Record<string, unknown>|null} Matched class row.
 */
function resolveClass(classLabel, classes, blockers, entryIndex) {
    const matches = classes.filter(row => rowMatchesLabel(row, classLabel));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
        addBlocker(blockers, {
            code: 'AMBIGUOUS_MATCH',
            entityType: 'class',
            entryIndex,
            message: `Mais de uma turma corresponde a "${classLabel}". Aplique manualmente no TT.`,
        });
        return null;
    }
    addBlocker(blockers, {
        code: 'MISSING_ENTITY',
        entityType: 'class',
        entryIndex,
        message: `Turma "${classLabel}" não encontrada no EduPage. Aplique manualmente no TT.`,
    });
    return null;
}

/**
 * Resolves one or more classes for a normalized entry, supporting shared-class
 * lessons via `entry.classes` or comma-separated `entry.class` labels.
 *
 * @param {{ class?: string, classes?: string[] }} entry Normalized entry.
 * @param {Record<string, unknown>[]} classes Fresh classes table.
 * @param {object[]} blockers Blocker accumulator.
 * @param {number} entryIndex Entry index.
 * @returns {Record<string, unknown>[]|null} Matched class rows or null when any class fails to resolve.
 */
function resolveClasses(entry, classes, blockers, entryIndex) {
    let labels = [];
    if (Array.isArray(entry?.classes) && entry.classes.length > 0) {
        labels = entry.classes
            .map(label => (label === undefined || label === null ? '' : String(label).trim()))
            .filter(Boolean);
    } else if (typeof entry?.class === 'string' && entry.class.trim() !== '') {
        const rawLabel = entry.class.trim();
        const exactMatch = classes.some(row => rowMatchesLabel(row, rawLabel));
        labels = !exactMatch && rawLabel.includes(',')
            ? rawLabel.split(',').map(part => part.trim()).filter(Boolean)
            : [rawLabel];
    }

    if (labels.length === 0) {
        resolveClass(entry?.class ?? '', classes, blockers, entryIndex);
        return null;
    }

    const resolved = [];
    const seenIds = new Set();
    let allResolved = true;
    for (const label of labels) {
        const row = resolveClass(label, classes, blockers, entryIndex);
        if (!row) {
            allResolved = false;
            continue;
        }
        const id = String(row.id);
        if (!seenIds.has(id)) {
            seenIds.add(id);
            resolved.push(row);
        }
    }

    return allResolved && resolved.length > 0 ? resolved : null;
}

/**
 * Resolves the original card group restricted to the class's own groups/divisions.
 *
 * @param {string|null} groupLabel Original group label (null for entire class).
 * @param {Record<string, unknown>} classRow Matched class row.
 * @param {Record<string, unknown>[]} groups Fresh groups table.
 * @param {Record<string, unknown>[]} divisions Fresh divisions table.
 * @param {object[]} blockers Blocker accumulator.
 * @param {number} entryIndex Entry index.
 * @returns {Record<string, unknown>|null} Matched group row.
 */
function resolveGroup(groupLabel, classRow, groups, divisions, blockers, entryIndex) {
    const classId = String(classRow.id);
    const allowedGroupIds = new Set();
    for (const group of groups) {
        if (group?.classid !== undefined && String(group.classid) === classId) {
            allowedGroupIds.add(String(group.id));
        }
    }
    for (const division of divisions) {
        if (division?.classid === undefined || String(division.classid) !== classId) continue;
        for (const groupId of cleanIdList(division.groupids)) {
            allowedGroupIds.add(String(groupId));
        }
    }
    const ownGroups = groups.filter(group => allowedGroupIds.has(String(group.id))
        || (group?.classid !== undefined && String(group.classid) === classId));

    let matches;
    if (groupLabel === null || groupLabel === undefined || normalizeGroupLabel(groupLabel) === '') {
        matches = ownGroups.filter(group => group.entireclass === true
            || normalizeText(group.name) === 'turma completa'
            || normalizeText(group.name) === 'entire class'
            || normalizeText(group.name) === 'entire');
    } else {
        const wanted = normalizeText(groupLabel);
        const wantedNumber = (String(groupLabel).match(/(\d+)/) || [])[1] || null;
        matches = ownGroups.filter(group => {
            const name = normalizeText(group.name);
            if (name === wanted || normalizeText(group.short) === wanted) return true;
            if (wantedNumber && new RegExp(`^grupo\\s*0*${wantedNumber}$`).test(name)) return true;
            return false;
        });
    }

    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
        addBlocker(blockers, {
            code: 'AMBIGUOUS_MATCH',
            entityType: 'group',
            entryIndex,
            message: `Mais de um grupo da turma "${classRow.short || classRow.name || classId}" corresponde a "${groupLabel ?? 'Turma completa'}". Aplique manualmente no TT.`,
        });
        return null;
    }
    addBlocker(blockers, {
        code: 'MISSING_ENTITY',
        entityType: 'group',
        entryIndex,
        message: `Grupo "${groupLabel ?? 'Turma completa'}" não encontrado na turma "${classRow.short || classRow.name || classId}" do EduPage. Aplique manualmente no TT.`,
    });
    return null;
}

/**
 * Normalizes a group label for empty checks.
 *
 * @param {*} value Raw group label.
 * @returns {string} Normalized label.
 */
function normalizeGroupLabel(value) {
    if (value === undefined || value === null) return '';
    return normalizeText(value);
}

/**
 * Matches a teacher row against a name/short/id label.
 *
 * @param {Record<string, unknown>} row Teacher row.
 * @param {string} name Expected name/short/id.
 * @returns {boolean} True on match.
 */
function teacherRowMatchesName(row, name) {
    const expected = normalizeText(name);
    if (!expected) return false;
    const fullName = normalizeText(`${row.firstname || ''} ${row.lastname || ''}`.trim());
    return normalizeText(row.name) === expected
        || normalizeText(row.short) === expected
        || normalizeText(row.abbreviation) === expected
        || normalizeText(fullName) === expected
        || normalizeText(row.id) === expected
        || normalizeText(row.edupageid) === expected;
}

/**
 * Matches a classroom row against a name/short/id label.
 *
 * @param {Record<string, unknown>} row Classroom row.
 * @param {string} name Expected name/short/id.
 * @returns {boolean} True on match.
 */
function classroomRowMatchesName(row, name) {
    const expected = normalizeText(name);
    if (!expected) return false;
    const combinedNameShort = row.name && row.short ? normalizeText(`${row.name} (${row.short})`) : '';
    const combinedShortName = row.name && row.short ? normalizeText(`${row.short} (${row.name})`) : '';
    const parenMatch = String(name ?? '').trim().match(/\s+\(([^()]+)\)\s*$/);
    const parenInner = parenMatch ? normalizeText(parenMatch[1]) : '';
    return normalizeText(row.name) === expected
        || normalizeText(row.short) === expected
        || normalizeText(row.abbreviation) === expected
        || (combinedNameShort !== '' && combinedNameShort === expected)
        || (combinedShortName !== '' && combinedShortName === expected)
        || (parenInner !== '' && (normalizeText(row.short) === parenInner || normalizeText(row.name) === parenInner))
        || normalizeText(row.id) === expected
        || normalizeText(row.edupageid) === expected;
}

/**
 * Resolves entity names against a table with ambiguity/missing blockers.
 *
 * @param {string[]} names Expected labels.
 * @param {Record<string, unknown>[]} rows Fresh table rows.
 * @param {(row: Record<string, unknown>, name: string) => boolean} matcher Row matcher.
 * @param {'teacher'|'classroom'} entityType Entity type label.
 * @param {object[]} blockers Blocker accumulator.
 * @param {number} entryIndex Entry index.
 * @param {string[]} [hintIds=[]] Optional EduPage hint ids (validated against rows only).
 * @returns {{ ids: string[], ok: boolean }} Resolution result.
 */
function resolveEntityNames(names, rows, matcher, entityType, blockers, entryIndex, hintIds = []) {
    const ids = [];
    let ok = true;
    const labelNames = entityType === 'teacher' ? 'Professor' : 'Sala';
    for (const name of toArray(names)) {
        const text = String(name ?? '').trim();
        if (!text) continue;
        const matches = rows.filter(row => matcher(row, text));
        let selected = null;
        if (matches.length === 1) {
            selected = matches[0];
        } else if (matches.length > 1) {
            const hinted = matches.filter(row => hintIds.includes(String(row.id))
                || (row.edupageid !== undefined && hintIds.includes(String(row.edupageid))));
            if (hinted.length === 1) {
                selected = hinted[0];
            } else {
                ok = false;
                addBlocker(blockers, {
                    code: 'AMBIGUOUS_MATCH',
                    entityType,
                    entryIndex,
                    message: `${labelNames} "${text}" é ambíguo no EduPage (${matches.map(row => row.id).join(', ')}). Aplique manualmente no TT.`,
                });
            }
        } else {
            ok = false;
            addBlocker(blockers, {
                code: 'MISSING_ENTITY',
                entityType,
                entryIndex,
                message: `${labelNames} "${text}" não encontrado no EduPage. Aplique manualmente no TT.`,
            });
        }
        if (selected) {
            const id = String(selected.id);
            if (!ids.includes(id)) ids.push(id);
        }
    }
    return { ids, ok };
}

/**
 * Resolves entity change deltas (removed/added names → IDs) and records blockers.
 *
 * @param {object[]} changes Schema changes array.
 * @param {'professor'|'classroom'} changeType Change type.
 * @param {Record<string, unknown>[]} rows Entity rows.
 * @param {(row: Record<string, unknown>, name: string) => boolean} matcher Row matcher.
 * @param {'teacher'|'classroom'} entityType Entity type.
 * @param {object[]} blockers Blocker accumulator.
 * @param {number} entryIndex Entry index.
 * @param {string[]} hintIds Hint ids.
 * @returns {Array<{ removed: { ids: string[], ok: boolean }, added: { ids: string[], ok: boolean } }>} Resolved deltas.
 */
function resolveEntityChangeDeltas(changes, changeType, rows, matcher, entityType, blockers, entryIndex, hintIds) {
    const relevant = toArray(changes).filter(change => change?.type === changeType);
    return relevant.map(change => ({
        removed: resolveEntityNames(change.removed || [], rows, matcher, entityType, blockers, entryIndex, hintIds),
        added: resolveEntityNames(change.added || [], rows, matcher, entityType, blockers, entryIndex, hintIds),
    }));
}

/**
 * Applies professor change deltas to resolved original ids.
 *
 * @param {string[]} originalIds Resolved original ids.
 * @param {object[]} changes Schema changes array.
 * @param {'professor'|'classroom'} changeType Change type.
 * @param {Record<string, unknown>[]} rows Entity rows.
 * @param {(row: Record<string, unknown>, name: string) => boolean} matcher Row matcher.
 * @param {'teacher'|'classroom'} entityType Entity type.
 * @param {object[]} blockers Blocker accumulator.
 * @param {number} entryIndex Entry index.
 * @param {string[]} hintIds Hint ids.
 * @returns {string[]} Target ids.
 */
function applyEntityChanges(originalIds, changes, changeType, rows, matcher, entityType, blockers, entryIndex, hintIds) {
    let target = [...originalIds];
    const deltas = resolveEntityChangeDeltas(changes, changeType, rows, matcher, entityType, blockers, entryIndex, hintIds);
    for (const { removed, added } of deltas) {
        target = target.filter(id => !removed.ids.includes(id) || !removed.ok);
        if (!removed.ok) {
            // Avoid silently dropping an unresolved removal when a blocker was added.
            continue;
        }
        for (const id of added.ids) {
            if (!target.includes(id)) target.push(id);
        }
    }
    return target;
}

/**
 * Applies resolved classroom deltas directly onto a card's positional classroomids,
 * replacing removed rooms in-place so existing slot assignments keep their indices.
 *
 * @param {string[]} originalCardRoomIds Current card classroomids preserving empty slots.
 * @param {Array<{ removed: { ids: string[], ok: boolean }, added: { ids: string[], ok: boolean } }>} deltas Resolved deltas.
 * @returns {string[]} Positional target classroomids.
 */
function applyClassroomChangesToCard(originalCardRoomIds, deltas) {
    const target = stringListPreserveEmpty(originalCardRoomIds);
    for (const { removed, added } of deltas) {
        if (!removed.ok) {
            // Avoid silently dropping an unresolved removal when a blocker was added.
            continue;
        }
        const removedSet = new Set(removed.ids);
        const remaining = new Set(target.filter(id => id && !removedSet.has(id)));
        const toAdd = added.ids.filter(id => !remaining.has(id));

        for (let i = 0; i < target.length; i += 1) {
            if (removedSet.has(target[i])) {
                target[i] = toAdd.length > 0 ? toAdd.shift() : '';
            }
        }

        for (const id of toAdd) {
            const emptyIndex = target.indexOf('');
            if (emptyIndex !== -1) {
                target[emptyIndex] = id;
            } else {
                target.push(id);
            }
        }
    }
    return target;
}

/**
 * Returns the expanded room pool known to be valid for a specific lesson slot index.
 *
 * @param {Record<string, unknown>} lesson Matched lesson row.
 * @param {string[][]} originalPool Original lesson metaclassroomidss slots.
 * @param {string[]} originalCardRoomIds Rooms already assigned to the original card.
 * @param {number} slotIndex Target slot index.
 * @returns {Set<string>} Allowed room ids for this slot.
 */
function getSlotExpandedPool(lesson, originalPool, originalCardRoomIds, slotIndex) {
    const ids = [];
    const rawExpanded = lesson.classroomidss;
    if (Array.isArray(rawExpanded)) {
        if (Array.isArray(rawExpanded[slotIndex])) {
            ids.push(...cleanIdList(rawExpanded[slotIndex]));
        } else if (slotIndex === 0 && rawExpanded.length > 0 && !Array.isArray(rawExpanded[0])) {
            ids.push(...cleanIdList(rawExpanded));
        }
    }
    if (Array.isArray(originalPool[slotIndex])) {
        ids.push(...cleanIdList(originalPool[slotIndex]).filter(item => !POOL_TOKENS.has(item)));
    }
    if (originalCardRoomIds[slotIndex]) {
        ids.push(String(originalCardRoomIds[slotIndex]));
    }
    return new Set(ids);
}

/**
 * Builds an ordered period index for consecutive card chain resolution.
 *
 * @param {Record<string, unknown>[]} periods Fresh periods table.
 * @returns {{ ordered: string[], indexOf: Map<string, number> }} Period order index.
 */
function buildPeriodIndex(periods) {
    const sorted = [...toArray(periods)]
        .filter(row => row && row.period !== undefined && row.period !== null)
        .sort((a, b) => {
            const na = Number(a.period);
            const nb = Number(b.period);
            if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
            return String(a.starttime || '').localeCompare(String(b.starttime || ''));
        });
    const ordered = [];
    const indexOf = new Map();
    for (const row of sorted) {
        const key = String(row.period).trim();
        if (!key || indexOf.has(key)) continue;
        indexOf.set(key, ordered.length);
        ordered.push(key);
    }
    return { ordered, indexOf };
}

/**
 * Finds a chain of consecutive cards of the same lesson on the same day whose
 * combined duration matches the expected block duration (e.g. 2p + 2p = 4p).
 *
 * @param {Record<string, unknown>} lesson Lesson row.
 * @param {Record<string, unknown>} startCard First card in the chain.
 * @param {number} expectedDuration Total expected durationperiods.
 * @param {Record<string, unknown>[]} cardsForGroup Unclaimed cards for this group.
 * @param {{ ordered: string[], indexOf: Map<string, number> }} periodIndex Ordered period index.
 * @param {boolean} checkClassroom Whether to match original classroom set on each card.
 * @param {string[]} originalClassroomSet Expected classroom IDs.
 * @returns {Record<string, unknown>[]|null} Chain of cards or null.
 */
function findConsecutiveCardChain(
    lesson,
    startCard,
    expectedDuration,
    cardsForGroup,
    periodIndex,
    checkClassroom,
    originalClassroomSet,
) {
    const unitDuration = Number(lesson.durationperiods || 1);
    if (!Number.isFinite(unitDuration) || unitDuration <= 0 || unitDuration >= expectedDuration) return null;
    if (expectedDuration % unitDuration !== 0) return null;

    const startIdx = periodIndex.indexOf.get(String(startCard.period ?? '').trim());
    if (startIdx === undefined) return null;

    const chain = [startCard];
    const usedIds = new Set([String(startCard.id)]);
    let covered = unitDuration;
    while (covered < expectedDuration) {
        const nextPeriod = periodIndex.ordered[startIdx + covered];
        if (!nextPeriod) return null;
        const nextCard = cardsForGroup.find(c => !usedIds.has(String(c.id))
            && String(c.lessonid) === String(lesson.id)
            && String(c.days ?? '').trim() === String(startCard.days ?? '').trim()
            && String(c.period ?? '').trim() === nextPeriod
            && (!checkClassroom || sameIdSet(cleanIdList(c.classroomids), originalClassroomSet)));
        if (!nextCard) return null;
        chain.push(nextCard);
        usedIds.add(String(nextCard.id));
        covered += unitDuration;
    }
    return chain;
}

/**
 * Builds the lesson patch before/after objects and ensures each target card room
 * belongs to its corresponding slot in lessons.metaclassroomidss (adding new slots
 * when simultaneous rooms exceed the current slot count).
 *
 * @param {Record<string, unknown>} lesson Matched lesson row.
 * @param {string[]} targetTeacherIds Target teacher ids.
 * @param {string[]} targetRoomIds Target positional card room ids.
 * @param {string[]} [originalCardRoomIds=[]] Rooms already assigned to the original card (implicitly in pool).
 * @returns {{ before: object, after: object }} Lesson patch.
 */
function buildLessonPatch(lesson, targetTeacherIds, targetRoomIds, originalCardRoomIds = [], targetDurationPeriods = null) {
    const originalPool = cloneSlots(lesson.metaclassroomidss);
    const targetPool = cloneSlots(originalPool);
    const targetRooms = stringListPreserveEmpty(targetRoomIds);

    for (let slotIndex = 0; slotIndex < targetRooms.length; slotIndex += 1) {
        const room = targetRooms[slotIndex].trim();
        if (!room || POOL_TOKENS.has(room)) continue;
        while (targetPool.length <= slotIndex) {
            targetPool.push([]);
        }
        const slotExpandedPool = getSlotExpandedPool(lesson, originalPool, originalCardRoomIds, slotIndex);
        if (!slotExpandedPool.has(room) && !targetPool[slotIndex].includes(room)) {
            targetPool[slotIndex].push(room);
        }
    }

    const before = {
        teacherids: cleanIdList(lesson.teacherids),
        groupids: cleanIdList(lesson.groupids),
        metaclassroomidss: originalPool,
    };
    const after = {
        teacherids: cleanIdList(targetTeacherIds),
        groupids: cleanIdList(lesson.groupids),
        metaclassroomidss: targetPool,
    };
    if (targetDurationPeriods !== null && targetDurationPeriods !== undefined) {
        const currentDuration = lesson.durationperiods === undefined || lesson.durationperiods === null
            ? null
            : Number(lesson.durationperiods);
        if (currentDuration !== Number(targetDurationPeriods)) {
            before.durationperiods = currentDuration;
            after.durationperiods = Number(targetDurationPeriods);
        }
    }

    return { before, after };
}

/**
 * Builds an add-lesson payload for a newly split/reblocked 1-card lesson,
 * inheriting timetable metadata from a template lesson when available.
 *
 * @param {object} params Parameters.
 * @returns {object} Payload suitable for EduPage `op: 'add', table: 'lessons'`.
 */
function buildAddLessonPayload({
    subjectId,
    classId,
    classIds,
    groupId,
    groupIds,
    teacherIds,
    durationperiods,
    targetRoomIds,
    templateLesson = null,
}) {
    const rooms = cleanIdList(targetRoomIds);
    const metaclassroomidss = rooms.length > 0
        ? rooms.map(roomId => [roomId])
        : (templateLesson && Array.isArray(templateLesson.metaclassroomidss) && templateLesson.metaclassroomidss.length > 0
            ? cloneSlots(templateLesson.metaclassroomidss)
            : [['*subject']]);
    return {
        subjectid: String(subjectId),
        classids: cleanIdList(classIds ?? [classId]),
        groupids: cleanIdList(groupIds ?? [groupId]),
        teacherids: cleanIdList(teacherIds),
        count: 1,
        durationperiods: Number(durationperiods),
        metaclassroomidss,
        termsdefid: String(templateLesson?.termsdefid || '*5'),
        weeksdefid: String(templateLesson?.weeksdefid || '*3'),
        daysdefid: String(templateLesson?.daysdefid || '*6'),
        capacity: '*',
        seminargroup: templateLesson?.seminargroup ?? null,
    };
}

/**
 * Adds destination collision warnings by simulating all proposal card/lesson
 * changes first (so mutual swaps between proposal cards do not false-positive).
 *
 * @param {object[]} operations Resolved operations.
 * @param {Record<string, unknown>[]} lessons Fresh lessons table.
 * @param {Record<string, unknown>[]} cards Fresh cards table.
 * @returns {object[]} Collision warnings.
 */
function detectCollisions(operations, lessons, cards) {
    const simulatedLessons = lessons.map(cloneValue);
    let simulatedCards = cards.map(cloneValue);
    const lessonsById = new Map(simulatedLessons.map(lesson => [String(lesson.id), lesson]));
    const cardsById = new Map(simulatedCards.map(card => [String(card.id), card]));
    const removedCardIds = new Set();
    const virtualEntries = [];

    operations.forEach((operation, opIndex) => {
        if (operation.kind === 'remove-lesson') {
            for (const cardId of toArray(operation.cardIds)) removedCardIds.add(String(cardId));
            return;
        }
        if (operation.kind === 'detach-card') {
            for (const cardId of toArray(operation.unplaceCardIds || operation.cardIds)) removedCardIds.add(String(cardId));
            const lesson = lessonsById.get(String(operation.lessonId));
            if (lesson && operation.lessonPatch?.after && Object.hasOwn(operation.lessonPatch.after, 'count')) {
                lesson.count = operation.lessonPatch.after.count;
            }
            return;
        }
        if (operation.kind === 'add-lesson' && operation.addLesson && operation.placeCard) {
            const vLessonId = `__new_lesson_${opIndex}`;
            const vCardId = `__new_card_${opIndex}`;
            const vLesson = { id: vLessonId, ...cloneValue(operation.addLesson) };
            const vCard = {
                id: vCardId,
                lessonid: vLessonId,
                period: String(operation.placeCard.period ?? ''),
                days: String(operation.placeCard.days ?? ''),
                weeks: String(operation.placeCard.weeks ?? '1'),
                classroomids: stringListPreserveEmpty(operation.placeCard.classroomids),
            };
            simulatedLessons.push(vLesson);
            simulatedCards.push(vCard);
            lessonsById.set(vLessonId, vLesson);
            cardsById.set(vCardId, vCard);
            virtualEntries.push({ operation, lesson: vLesson, card: vCard });
            return;
        }
        const lesson = lessonsById.get(String(operation.lessonId));
        if (lesson && operation.lessonPatch?.after) {
            for (const field of ['teacherids', 'metaclassroomidss', 'groupids', 'durationperiods', 'count']) {
                if (Object.hasOwn(operation.lessonPatch.after, field)) {
                    lesson[field] = cloneValue(operation.lessonPatch.after[field]);
                }
            }
        }
        for (const patch of toArray(operation.cardPatches)) {
            const card = cardsById.get(String(patch.cardId));
            if (!card || !patch.after) continue;
            for (const field of ['period', 'days', 'classroomids']) {
                if (Object.hasOwn(patch.after, field)) {
                    card[field] = cloneValue(patch.after[field]);
                }
            }
        }
    });

    if (removedCardIds.size > 0) {
        simulatedCards = simulatedCards.filter(card => !removedCardIds.has(String(card.id)));
    }

    const warnings = [];
    const checkTargetCard = (operation, lesson, card, targetPeriod, targetDays, targetClassroomIds) => {
        if (!targetPeriod || !targetDays) return;
        for (const otherCard of simulatedCards) {
            if (String(otherCard.id) === String(card.id)) continue;
            if (String(otherCard.period ?? '') !== targetPeriod
                || String(otherCard.days ?? '') !== targetDays) {
                continue;
            }
            const otherLesson = lessonsById.get(String(otherCard.lessonid));
            if (!otherLesson) continue;

            if (intersects(lesson.classids, otherLesson.classids)) {
                warnings.push({
                    code: 'DESTINATION_COLLISION',
                    type: 'class',
                    entryIndex: operation.entryIndex,
                    cardId: String(card.id),
                    conflictingCardId: String(otherCard.id),
                    conflictingLessonId: String(otherLesson.id),
                    message: `Conflito de turma/horário no destino com o cartão ${otherCard.id} (aula ${otherLesson.id}).`,
                });
            } else if (intersects(lesson.groupids, otherLesson.groupids)) {
                warnings.push({
                    code: 'DESTINATION_COLLISION',
                    type: 'group',
                    entryIndex: operation.entryIndex,
                    cardId: String(card.id),
                    conflictingCardId: String(otherCard.id),
                    conflictingLessonId: String(otherLesson.id),
                    message: `Conflito de grupo/horário no destino com o cartão ${otherCard.id} (aula ${otherLesson.id}).`,
                });
            }

            if (intersects(lesson.teacherids, otherLesson.teacherids)) {
                warnings.push({
                    code: 'DESTINATION_COLLISION',
                    type: 'teacher',
                    entryIndex: operation.entryIndex,
                    cardId: String(card.id),
                    conflictingCardId: String(otherCard.id),
                    conflictingLessonId: String(otherLesson.id),
                    message: `Conflito de professor no horário de destino com o cartão ${otherCard.id} (aula ${otherLesson.id}).`,
                });
            }

            if (intersects(targetClassroomIds, otherCard.classroomids)) {
                warnings.push({
                    code: 'DESTINATION_COLLISION',
                    type: 'classroom',
                    entryIndex: operation.entryIndex,
                    cardId: String(card.id),
                    conflictingCardId: String(otherCard.id),
                    conflictingLessonId: String(otherLesson.id),
                    message: `Conflito de sala no horário de destino com o cartão ${otherCard.id} (aula ${otherLesson.id}).`,
                });
            }
        }
    };

    for (const operation of operations) {
        if (operation.kind !== 'modified') continue;
        const lesson = lessonsById.get(String(operation.lessonId));
        for (const patch of toArray(operation.cardPatches)) {
            const card = cardsById.get(String(patch.cardId));
            if (!lesson || !card || !patch.after) continue;
            checkTargetCard(
                operation,
                lesson,
                card,
                String(patch.after.period ?? card.period ?? ''),
                String(patch.after.days ?? card.days ?? ''),
                cleanIdList(patch.after.classroomids ?? card.classroomids),
            );
        }
    }
    for (const { operation, lesson, card } of virtualEntries) {
        checkTargetCard(
            operation,
            lesson,
            card,
            String(card.period ?? ''),
            String(card.days ?? ''),
            cleanIdList(card.classroomids),
        );
    }

    return warnings;
}

/**
 * Resolves a normalized proposal against fresh EduPage tables into update
 * operations for lessons/cards with blockers and collision warnings.
 *
 * @param {Record<string, unknown>} normalized Normalized proposal envelope (or wrapper with .proposal).
 * @param {Record<string, unknown>|Array<Record<string, unknown>>} tables Fresh EduPage tables keyed by table name or accessor tables array.
 * @returns {{ canExecute: boolean, operations: object[], blockers: object[], warnings: object[], summary: object }} Resolution result.
 */
export function resolveProposal(normalized = {}, tables = {}) {
    const envelope = normalized && typeof normalized === 'object'
        && normalized.proposal && typeof normalized.proposal === 'object'
        && Array.isArray(normalized.proposal.entries)
        ? normalized.proposal
        : (normalized || {});
    const entries = Array.isArray(envelope.entries) ? envelope.entries : [];

    const subjects = getTableRows(tables, 'subjects');
    const teachers = getTableRows(tables, 'teachers');
    const classes = getTableRows(tables, 'classes');
    const groups = getTableRows(tables, 'groups');
    const divisions = getTableRows(tables, 'divisions');
    const classrooms = getTableRows(tables, 'classrooms');
    const lessons = getTableRows(tables, 'lessons');
    const cards = getTableRows(tables, 'cards');
    const periods = getTableRows(tables, 'periods');

    const blockers = toArray(normalized?.blockers ?? envelope?.blockers).map(blocker => (
        blocker && typeof blocker === 'object' ? { ...blocker } : { code: String(blocker), message: String(blocker) }
    ));
    if ((normalized?.canNormalize === false || envelope?.canNormalize === false) && blockers.length === 0) {
        addBlocker(blockers, {
            code: 'UNSUPPORTED_CHANGE_IN_V1',
            message: 'Proposta marcada como não normalizável. Aplique manualmente no TT.',
        });
    }
    const operations = [];
    const resolvedEntries = [];
    const claimedCardIds = new Set();
    const isCoordinatorApproved = COORDINATOR_REVIEW_FLOWS.has(envelope.reviewFlow);
    const periodIndex = buildPeriodIndex(periods);

    if (entries.length === 0) {
        addBlocker(blockers, {
            code: 'MISSING_ENTITY',
            entityType: 'proposal',
            message: 'Proposta sem entradas normalizadas para resolver. Aplique manualmente no TT.',
        });
    }

    const SUPPORTED_KINDS = new Set(['modified', 'split-root', 'split-child', 'removed']);

    entries.forEach((entry, entryIndex) => {
        if (!entry || typeof entry !== 'object') return;

        const kind = entry.kind || 'modified';
        const hasEntryBlockerBefore = blockers.some(blocker => blocker.entryIndex === entryIndex);
        if (!SUPPORTED_KINDS.has(kind)) {
            if (!hasEntryBlockerBefore) {
                addBlocker(blockers, {
                    code: kind === 'snapshot' ? 'SNAPSHOT_BLOCKED' : 'UNSUPPORTED_CHANGE_IN_V1',
                    entryIndex,
                    message: `Entrada do tipo "${kind}" não é suportada na v1. Aplique manualmente no TT.`,
                });
            }
            return;
        }
        if (hasEntryBlockerBefore) return;

        if (entry.confidence === 'low') {
            addBlocker(blockers, {
                code: 'LOW_CONFIDENCE',
                entryIndex,
                message: 'Correspondência com confiança baixa não pode ser executada automaticamente. Aplique manualmente no TT.',
            });
            return;
        }
        if (toArray(entry.missing).length > 0) {
            addBlocker(blockers, {
                code: 'MISSING_ENTITY',
                entityType: 'entry',
                entryIndex,
                message: `A entrada possui pendências não resolvidas (${toArray(entry.missing).join(', ')}). Aplique manualmente no TT.`,
            });
            return;
        }

        const changes = toArray(entry.changes);
        const allowedChangeTypes = kind === 'split-child'
            ? ['time-add', 'time', 'professor', 'classroom']
            : ['time', 'professor', 'classroom'];
        const unsupportedChange = changes.find(change => !allowedChangeTypes.includes(change?.type));
        if (unsupportedChange) {
            addBlocker(blockers, {
                code: 'UNSUPPORTED_CHANGE_IN_V1',
                entryIndex,
                message: `Tipo de alteração "${unsupportedChange.type}" não é suportado na v1. Aplique manualmente no TT.`,
            });
            return;
        }

        const blockerCountBeforeEntry = blockers.length;

        const subject = resolveSubject(entry, subjects, blockers, entryIndex);
        const classRows = resolveClasses(entry, classes, blockers, entryIndex);
        const groupRows = classRows
            ? classRows.map(classRow => resolveGroup(entry.group ?? null, classRow, groups, divisions, blockers, entryIndex))
            : null;
        if (!subject || !classRows || !groupRows || groupRows.some(row => !row)) return;

        const classIdsSorted = [...classRows.map(row => String(row.id))].sort();
        const groupIdsSorted = [...groupRows.map(row => String(row.id))].sort();
        const bucketKey = `${subject.id}::${classIdsSorted.join(',')}::${groupIdsSorted.join(',')}`;

        // split-child has no original card in EduPage; resolve only its target slot, teachers and rooms.
        if (kind === 'split-child') {
            const timeAddChange = changes.find(change => change?.type === 'time-add');
            const targetSlot = entry.target?.slot || timeAddChange?.to || null;
            const targetSlotInfo = resolveSlot(targetSlot, periods, blockers, entryIndex, 'destino');
            const targetTeachers = resolveEntityNames(
                entry.target?.professors || [],
                teachers,
                teacherRowMatchesName,
                'teacher',
                blockers,
                entryIndex,
                toArray(entry.hints?.teacherIds),
            );
            const targetClassrooms = resolveEntityNames(
                entry.target?.classrooms || [],
                classrooms,
                classroomRowMatchesName,
                'classroom',
                blockers,
                entryIndex,
                toArray(entry.hints?.classroomIds),
            );
            if (blockers.length > blockerCountBeforeEntry || !targetSlotInfo) return;
            resolvedEntries.push({
                entryIndex,
                entry,
                kind,
                bucketKey,
                subject,
                classRows,
                groupRows,
                beforeDuration: 0,
                afterDuration: targetSlotInfo.durationperiods,
                targetSlotInfo,
                targetTeacherIds: targetTeachers.ids,
                targetClassroomIds: targetClassrooms.ids,
            });
            return;
        }

        const slot = entry.original?.slot;
        const originalSlotInfo = resolveSlot(slot, periods, blockers, entryIndex, 'original');
        const timeChange = changes.find(change => change?.type === 'time');
        const targetSlot = kind === 'removed' ? slot : (timeChange?.to || slot);
        const targetSlotInfo = kind === 'removed'
            ? originalSlotInfo
            : resolveSlot(targetSlot, periods, blockers, entryIndex, 'destino');
        if (!originalSlotInfo || !targetSlotInfo) return;

        const originalTeachers = resolveEntityNames(
            entry.original?.professors || [],
            teachers,
            teacherRowMatchesName,
            'teacher',
            blockers,
            entryIndex,
            toArray(entry.hints?.teacherIds),
        );
        const originalClassrooms = resolveEntityNames(
            entry.original?.classrooms || [],
            classrooms,
            classroomRowMatchesName,
            'classroom',
            blockers,
            entryIndex,
            toArray(entry.hints?.classroomIds),
        );

        const hasProfessorChange = changes.some(change => change?.type === 'professor');
        let targetTeacherIds = originalTeachers.ids;
        if (hasProfessorChange) {
            targetTeacherIds = applyEntityChanges(
                originalTeachers.ids,
                changes,
                'professor',
                teachers,
                teacherRowMatchesName,
                'teacher',
                blockers,
                entryIndex,
                toArray(entry.hints?.teacherIds),
            );
        }

        const hasClassroomChange = changes.some(change => change?.type === 'classroom');
        const hasTimeChange = Boolean(timeChange);
        const checkAllFields = kind === 'removed' || (!hasProfessorChange && !hasClassroomChange && !hasTimeChange);
        const checkProfessor = hasProfessorChange || checkAllFields;
        const checkClassroom = hasClassroomChange || checkAllFields;
        const checkTime = hasTimeChange || checkAllFields || kind === 'split-root';
        let classroomDeltas = [];
        if (hasClassroomChange) {
            classroomDeltas = resolveEntityChangeDeltas(
                changes,
                'classroom',
                classrooms,
                classroomRowMatchesName,
                'classroom',
                blockers,
                entryIndex,
                toArray(entry.hints?.classroomIds),
            );
        }

        if (blockers.length > blockerCountBeforeEntry) return;

        const expectedClassIds = classRows.map(row => String(row.id));
        const expectedGroupIds = groupRows.map(row => String(row.id));
        const lessonsForGroup = lessons.filter((lesson) => {
            if (String(lesson.subjectid) !== String(subject.id)) return false;
            if (!sameIdSet(lesson.classids, expectedClassIds)) return false;
            if (!sameIdSet(lesson.groupids, expectedGroupIds)) return false;
            return true;
        });

        if (lessonsForGroup.length === 0) {
            addBlocker(blockers, {
                code: 'MISSING_ENTITY',
                entityType: 'lesson',
                entryIndex,
                message: `Aula da disciplina "${entry.subject}" para a turma "${entry.class}" não encontrada no EduPage. Aplique manualmente no TT.`,
            });
            return;
        }

        const cardsForGroup = cards.filter(card => !claimedCardIds.has(String(card.id))
            && lessonsForGroup.some(lesson => String(lesson.id) === String(card.lessonid)));
        const slotPairs = [];
        for (const lesson of lessonsForGroup) {
            for (const card of cardsForGroup) {
                if (String(card.lessonid) !== String(lesson.id)) continue;
                if (String(card.period ?? '').trim() !== originalSlotInfo.period) continue;
                if (String(card.days ?? '').trim() !== originalSlotInfo.days) continue;
                slotPairs.push({ lesson, card });
            }
        }

        let candidatePairs = slotPairs;
        const entrySummary = [
            entry.subject,
            entry.class,
            entry.group,
            slot ? `${slot.day} ${slot.start}–${slot.end}` : null,
        ].filter(Boolean).join(' · ');
        const entryPrefix = entrySummary ? `#${entryIndex} (${entrySummary}): ` : `#${entryIndex}: `;

        if (candidatePairs.length === 0) {
            if (cardsForGroup.length === 0) {
                addBlocker(blockers, {
                    code: 'MISSING_ENTITY',
                    entityType: 'card',
                    entryIndex,
                    message: `${entryPrefix}Cartão original da aula não encontrado no EduPage. Aplique manualmente no TT.`,
                });
                return;
            }
            if (checkTime) {
                addBlocker(blockers, {
                    code: 'STALE_ORIGINAL_STATE',
                    entityType: 'card',
                    entryIndex,
                    message: `${entryPrefix}Estado atual do cartão no EduPage diverge do originalState (cartão ausente no slot original ${originalSlotInfo.day} P${originalSlotInfo.period}). Aplique manualmente no TT.`,
                });
                return;
            }
            candidatePairs = [];
            for (const lesson of lessonsForGroup) {
                for (const card of cardsForGroup) {
                    if (String(card.lessonid) !== String(lesson.id)) continue;
                    candidatePairs.push({ lesson, card });
                }
            }
        }

        const originalClassroomSet = cleanIdList(originalClassrooms.ids);
        let validPairs = [];
        for (const { lesson, card } of candidatePairs) {
            if (checkProfessor && !sameIdSet(lesson.teacherids, originalTeachers.ids)) continue;
            if (checkClassroom && !sameIdSet(cleanIdList(card.classroomids), originalClassroomSet)) continue;
            const lessonDur = lesson.durationperiods === undefined || lesson.durationperiods === null
                ? null
                : Number(lesson.durationperiods);
            if (!checkTime || lessonDur === null || lessonDur === originalSlotInfo.durationperiods) {
                validPairs.push({ lesson, card, chainCards: [card] });
                continue;
            }
            if (lessonDur < originalSlotInfo.durationperiods) {
                const chain = findConsecutiveCardChain(
                    lesson,
                    card,
                    originalSlotInfo.durationperiods,
                    cardsForGroup,
                    periodIndex,
                    checkClassroom,
                    originalClassroomSet,
                );
                if (chain) {
                    validPairs.push({ lesson, card, chainCards: chain });
                }
            }
        }

        if (validPairs.length === 0) {
            const teacherName = id => {
                const row = teachers.find(item => String(item.id) === String(id));
                return row ? `${row.short || row.name} (${id})` : String(id);
            };
            const classroomName = id => {
                const row = classrooms.find(item => String(item.id) === String(id));
                return row ? `${row.short || row.name} (${id})` : String(id);
            };
            const sample = candidatePairs[0];
            const diffs = [];
            if (checkProfessor && (!sample || !sameIdSet(sample.lesson.teacherids, originalTeachers.ids))) {
                const exp = originalTeachers.ids.map(teacherName).join(', ') || '—';
                const cur = sample ? cleanIdList(sample.lesson.teacherids).map(teacherName).join(', ') || '—' : '—';
                diffs.push(`professores: esperado [${exp}], no TT [${cur}]`);
            }
            if (checkClassroom && (!sample || !sameIdSet(cleanIdList(sample.card.classroomids), originalClassroomSet))) {
                const exp = originalClassroomSet.map(classroomName).join(', ') || '—';
                const cur = sample ? cleanIdList(sample.card.classroomids).map(classroomName).join(', ') || '—' : '—';
                diffs.push(`salas: esperado [${exp}], no TT [${cur}]`);
            }
            if (checkTime && (!sample || (sample.lesson.durationperiods !== undefined && sample.lesson.durationperiods !== null
                && Number(sample.lesson.durationperiods) !== originalSlotInfo.durationperiods))) {
                const curDur = sample?.lesson?.durationperiods ?? '?';
                diffs.push(`duração: esperada ${originalSlotInfo.durationperiods}p, no TT ${curDur}p`);
            }
            const ref = sample ? ` [aula ${sample.lesson.id} / cartão ${sample.card.id}]` : '';
            const detail = diffs.length ? diffs.join('; ') : 'estado divergente';
            addBlocker(blockers, {
                code: 'STALE_ORIGINAL_STATE',
                entityType: 'lesson',
                entryIndex,
                message: `${entryPrefix}Estado atual no EduPage diverge do originalState${ref} — ${detail}. Aplique manualmente no TT.`,
            });
            return;
        }
        if (validPairs.length > 1) {
            if (!checkProfessor) {
                const narrowed = validPairs.filter(({ lesson }) => sameIdSet(lesson.teacherids, originalTeachers.ids));
                if (narrowed.length > 0) validPairs = narrowed;
            }
            if (validPairs.length > 1 && !checkClassroom) {
                const narrowed = validPairs.filter(({ card }) => sameIdSet(cleanIdList(card.classroomids), originalClassroomSet));
                if (narrowed.length > 0) validPairs = narrowed;
            }
            if (validPairs.length > 1 && !checkTime) {
                const narrowed = validPairs.filter(({ lesson }) => lesson.durationperiods === undefined
                    || lesson.durationperiods === null
                    || Number(lesson.durationperiods) === originalSlotInfo.durationperiods);
                if (narrowed.length > 0) validPairs = narrowed;
            }
        }
        if (validPairs.length > 1) {
            addBlocker(blockers, {
                code: 'AMBIGUOUS_MATCH',
                entityType: 'lesson',
                entryIndex,
                message: 'Mais de uma aula/cartão idênticos correspondem ao estado original. Aplique manualmente no TT.',
            });
            return;
        }

        const { lesson, card, chainCards = [card] } = validPairs[0];
        for (const c of chainCards) claimedCardIds.add(String(c.id));

        if (!hasProfessorChange) {
            targetTeacherIds = stringListPreserveEmpty(lesson.teacherids);
        }
        const originalCardRoomIds = stringListPreserveEmpty(card.classroomids);
        const targetClassroomIds = hasClassroomChange
            ? applyClassroomChangesToCard(originalCardRoomIds, classroomDeltas)
            : originalCardRoomIds;

        resolvedEntries.push({
            entryIndex,
            entry,
            kind,
            bucketKey,
            subject,
            classRows,
            groupRows,
            lesson,
            card,
            chainCards,
            hasClassroomChange,
            classroomDeltas,
            originalSlotInfo,
            targetSlotInfo,
            hasTimeChange,
            beforeDuration: originalSlotInfo.durationperiods,
            afterDuration: kind === 'removed' ? 0 : targetSlotInfo.durationperiods,
            targetTeacherIds,
            originalCardRoomIds,
            targetClassroomIds,
        });
    });

    // Pass 2: group by (subject, class, group), enforce reblocking invariants and emit operations.
    const buckets = new Map();
    for (const item of resolvedEntries) {
        if (!buckets.has(item.bucketKey)) buckets.set(item.bucketKey, []);
        buckets.get(item.bucketKey).push(item);
    }

    let emittedEntryCount = 0;
    for (const bucketItems of buckets.values()) {
        const isReblocking = bucketItems.some(item => item.kind !== 'modified' || item.beforeDuration !== item.afterDuration);
        if (isReblocking) {
            const sample = bucketItems[0];
            const bucketLabel = [sample.entry.subject, sample.entry.class, sample.entry.group].filter(Boolean).join(' · ');
            if (!isCoordinatorApproved) {
                addBlocker(blockers, {
                    code: 'COORDINATOR_APPROVAL_REQUIRED',
                    entityType: 'lesson',
                    entryIndex: sample.entryIndex,
                    message: `${bucketLabel}: quebra/junção de blocos didáticos exige aprovação da coordenação (coordinator_approver ou coordinator_bypass). Aplique manualmente no TT.`,
                });
                continue;
            }
            const beforeSum = bucketItems.reduce((sum, item) => sum + Number(item.beforeDuration || 0), 0);
            const afterSum = bucketItems.reduce((sum, item) => sum + Number(item.afterDuration || 0), 0);
            if (beforeSum !== afterSum) {
                addBlocker(blockers, {
                    code: 'PERIOD_SUM_MISMATCH',
                    entityType: 'lesson',
                    entryIndex: sample.entryIndex,
                    message: `${bucketLabel}: soma de períodos na quebra/junção de blocos diverge (antes: ${beforeSum}p, depois: ${afterSum}p). A carga total deve ser preservada.`,
                });
                continue;
            }
        }

        // Group removed and duration-changing entries by lessonId so multi-card lessons are handled safely.
        const lessonCardCounts = new Map();
        const removedByLesson = new Map();
        const reblockedByLesson = new Map();
        for (const item of bucketItems) {
            if (!item.lesson) continue;
            const lid = String(item.lesson.id);
            if (!lessonCardCounts.has(lid)) {
                const countFromField = Number(item.lesson.count || 0);
                const countFromCards = cards.filter(c => String(c.lessonid) === lid).length;
                lessonCardCounts.set(lid, Math.max(countFromField, countFromCards, 1));
            }
            if (item.kind === 'removed') {
                if (!removedByLesson.has(lid)) removedByLesson.set(lid, []);
                removedByLesson.get(lid).push(item);
            } else if (item.beforeDuration !== item.afterDuration) {
                if (!reblockedByLesson.has(lid)) reblockedByLesson.set(lid, []);
                reblockedByLesson.get(lid).push(item);
            }
        }

        const templateLesson = bucketItems.find(item => item.kind === 'split-root')?.lesson
            || bucketItems.find(item => item.lesson)?.lesson
            || null;

        // Track multi-card lessons that need cards detached (unplaced + count decremented).
        const detachByLesson = new Map();
        const queueDetach = (lesson, card, entryIndex) => {
            const lid = String(lesson.id);
            if (!detachByLesson.has(lid)) {
                detachByLesson.set(lid, { lesson, cards: [], entryIndex });
            }
            detachByLesson.get(lid).cards.push(card);
        };

        const handledRemovedLessons = new Set();

        for (const item of bucketItems) {
            if (item.kind === 'removed') {
                const lid = String(item.lesson.id);
                const totalCards = lessonCardCounts.get(lid) || 1;
                const removedItems = removedByLesson.get(lid) || [];
                const otherTouched = bucketItems.some(other => other.lesson && String(other.lesson.id) === lid && other.kind !== 'removed');
                if (removedItems.length >= totalCards && !otherTouched) {
                    if (!handledRemovedLessons.has(lid)) {
                        handledRemovedLessons.add(lid);
                        operations.push({
                            entryIndex: item.entryIndex,
                            kind: 'remove-lesson',
                            lessonId: lid,
                            cardIds: removedItems.map(r => String(r.card.id)),
                            lessonPatch: {
                                before: {
                                    teacherids: cleanIdList(item.lesson.teacherids),
                                    groupids: cleanIdList(item.lesson.groupids),
                                    metaclassroomidss: cloneSlots(item.lesson.metaclassroomidss),
                                    durationperiods: Number(item.lesson.durationperiods || item.beforeDuration),
                                    count: totalCards,
                                },
                                after: null,
                            },
                            cardPatches: removedItems.map(r => ({
                                cardId: String(r.card.id),
                                before: {
                                    period: String(r.card.period ?? ''),
                                    days: String(r.card.days ?? ''),
                                    classroomids: stringListPreserveEmpty(r.card.classroomids),
                                },
                                after: null,
                            })),
                            confidence: 'high',
                            notes: `Aula removida na junção de blocos (${item.beforeDuration}p).`,
                            missing: [],
                        });
                    }
                } else {
                    queueDetach(item.lesson, item.card, item.entryIndex);
                }
                emittedEntryCount += 1;
                continue;
            }

            if (item.kind === 'split-child') {
                const childTeachers = item.targetTeacherIds.length > 0
                    ? item.targetTeacherIds
                    : cleanIdList(templateLesson?.teacherids);
                const addLesson = buildAddLessonPayload({
                    subjectId: item.subject.id,
                    classIds: item.classRows.map(row => row.id),
                    groupIds: item.groupRows.map(row => row.id),
                    teacherIds: childTeachers,
                    durationperiods: item.afterDuration,
                    targetRoomIds: item.targetClassroomIds,
                    templateLesson,
                });
                operations.push({
                    entryIndex: item.entryIndex,
                    kind: 'add-lesson',
                    lessonId: null,
                    cardIds: [],
                    addLesson,
                    placeCard: {
                        period: String(item.targetSlotInfo.period),
                        days: String(item.targetSlotInfo.days),
                        weeks: '1',
                        classroomids: cleanIdList(item.targetClassroomIds),
                    },
                    confidence: 'high',
                    notes: `Novo bloco criado na quebra (${item.afterDuration}p em ${item.targetSlotInfo.day} P${item.targetSlotInfo.period}).`,
                    missing: [],
                });
                emittedEntryCount += 1;
                continue;
            }

            // modified or split-root
            const lid = String(item.lesson.id);
            const totalCards = lessonCardCounts.get(lid) || 1;
            const durationChanged = item.beforeDuration !== item.afterDuration;
            const sameLessonReblocks = reblockedByLesson.get(lid) || [];
            const canUpdateLessonDurationInPlace = !durationChanged
                || totalCards === 1
                || (sameLessonReblocks.length === totalCards
                    && sameLessonReblocks.every(r => r.afterDuration === item.afterDuration));

            if (durationChanged && !canUpdateLessonDurationInPlace) {
                // Multi-card lesson with untouched siblings: detach this card and add a dedicated 1-card lesson.
                queueDetach(item.lesson, item.card, item.entryIndex);
                const addLesson = buildAddLessonPayload({
                    subjectId: item.subject.id,
                    classIds: item.classRows.map(row => row.id),
                    groupIds: item.groupRows.map(row => row.id),
                    teacherIds: item.targetTeacherIds,
                    durationperiods: item.afterDuration,
                    targetRoomIds: item.targetClassroomIds,
                    templateLesson: item.lesson,
                });
                operations.push({
                    entryIndex: item.entryIndex,
                    kind: 'add-lesson',
                    lessonId: null,
                    cardIds: [],
                    addLesson,
                    placeCard: {
                        period: item.hasTimeChange ? String(item.targetSlotInfo.period) : String(item.card.period ?? ''),
                        days: item.hasTimeChange ? String(item.targetSlotInfo.days) : String(item.card.days ?? ''),
                        weeks: String(item.card.weeks || '1'),
                        classroomids: cleanIdList(item.targetClassroomIds),
                    },
                    confidence: 'high',
                    notes: `Bloco destacado de aula multi-cartão (${item.beforeDuration}p → ${item.afterDuration}p).`,
                    missing: [],
                });
                emittedEntryCount += 1;
                continue;
            }

            const lessonPatch = buildLessonPatch(
                item.lesson,
                item.targetTeacherIds,
                item.targetClassroomIds,
                item.originalCardRoomIds,
                durationChanged ? item.afterDuration : null,
            );
            const chain = item.chainCards && item.chainCards.length > 0 ? item.chainCards : [item.card];
            const unitDuration = Number(item.lesson.durationperiods || 1);
            const targetStartIdx = periodIndex.indexOf.get(String(item.targetSlotInfo.period));
            const cardPatches = chain.map((chainCard, chainIndex) => {
                const chainOriginalRooms = stringListPreserveEmpty(chainCard.classroomids);
                const chainTargetRooms = item.hasClassroomChange
                    ? applyClassroomChangesToCard(chainOriginalRooms, item.classroomDeltas || [])
                    : chainOriginalRooms;
                const mappedPeriod = item.hasTimeChange
                    ? (chain.length > 1 && targetStartIdx !== undefined
                        ? (periodIndex.ordered[targetStartIdx + (chainIndex * unitDuration)] ?? String(item.targetSlotInfo.period))
                        : String(item.targetSlotInfo.period))
                    : String(chainCard.period ?? '');
                return {
                    cardId: String(chainCard.id),
                    before: {
                        period: String(chainCard.period ?? ''),
                        days: String(chainCard.days ?? ''),
                        classroomids: chainOriginalRooms,
                    },
                    after: {
                        period: mappedPeriod,
                        days: item.hasTimeChange ? String(item.targetSlotInfo.days) : String(chainCard.days ?? ''),
                        classroomids: stringListPreserveEmpty(chainTargetRooms),
                    },
                };
            });
            const notes = [];
            if (durationChanged) {
                notes.push(`Duração do bloco alterada de ${item.beforeDuration}p para ${item.afterDuration}p.`);
            } else if (chain.length > 1) {
                notes.push(`Cadeia de ${chain.length} cartões consecutivos (${unitDuration}p × ${chain.length} = ${item.beforeDuration}p).`);
            } else if (item.originalSlotInfo.durationperiods > 1 && item.originalSlotInfo.period === item.targetSlotInfo.period) {
                notes.push(`Aula de ${item.originalSlotInfo.durationperiods} períodos no slot original.`);
            }
            if (item.originalSlotInfo.period !== item.targetSlotInfo.period || item.originalSlotInfo.days !== item.targetSlotInfo.days) {
                notes.push(`Horário alterado de ${item.originalSlotInfo.day} (${item.originalSlotInfo.period}) para ${item.targetSlotInfo.day} (${item.targetSlotInfo.period}).`);
            }

            operations.push({
                entryIndex: item.entryIndex,
                kind: 'modified',
                lessonId: lid,
                cardIds: chain.map(c => String(c.id)),
                lessonPatch,
                cardPatches,
                confidence: 'high',
                notes: notes.join(' '),
                missing: [],
            });
            emittedEntryCount += 1;
        }

        // Emit detach-card operations for any multi-card lessons that had partial removals/detaches.
        for (const [lid, info] of detachByLesson.entries()) {
            const totalCards = lessonCardCounts.get(lid) || 1;
            const nextCount = totalCards - info.cards.length;
            operations.push({
                entryIndex: info.entryIndex,
                kind: 'detach-card',
                lessonId: lid,
                cardIds: info.cards.map(c => String(c.id)),
                unplaceCardIds: info.cards.map(c => String(c.id)),
                lessonPatch: {
                    before: {
                        teacherids: cleanIdList(info.lesson.teacherids),
                        groupids: cleanIdList(info.lesson.groupids),
                        metaclassroomidss: cloneSlots(info.lesson.metaclassroomidss),
                        count: totalCards,
                    },
                    after: {
                        teacherids: cleanIdList(info.lesson.teacherids),
                        groupids: cleanIdList(info.lesson.groupids),
                        metaclassroomidss: cloneSlots(info.lesson.metaclassroomidss),
                        count: nextCount,
                    },
                },
                cardPatches: info.cards.map(c => ({
                    cardId: String(c.id),
                    before: {
                        period: String(c.period ?? ''),
                        days: String(c.days ?? ''),
                        classroomids: stringListPreserveEmpty(c.classroomids),
                    },
                    after: {
                        period: '',
                        days: '',
                        weeks: '',
                    },
                })),
                confidence: 'high',
                notes: `Destacados ${info.cards.length} cartão(ões) da aula ${lid} (count ${totalCards} → ${nextCount}).`,
                missing: [],
            });
        }
    }

    const warnings = detectCollisions(operations, lessons, cards);
    const lowConfidence = operations.some(operation => operation.confidence === 'low' || toArray(operation.missing).length > 0);
    const canExecute = blockers.length === 0 && !lowConfidence && emittedEntryCount === entries.length && entries.length > 0;
    const summary = {
        entries: entries.length,
        totalEntries: entries.length,
        operations: operations.length,
        totalOperations: operations.length,
        operationsCount: operations.length,
        blockers: blockers.length,
        blockersCount: blockers.length,
        warnings: warnings.length,
        warningsCount: warnings.length,
        lessonsToUpdate: operations.filter(op => op.kind === 'modified' || op.kind === 'detach-card').length,
        lessonsToAdd: operations.filter(op => op.kind === 'add-lesson').length,
        lessonsToRemove: operations.filter(op => op.kind === 'remove-lesson').length,
        cardsToUpdate: operations.filter(op => op.kind === 'modified' || op.kind === 'add-lesson').length,
    };

    return {
        canExecute,
        operations,
        blockers,
        warnings,
        summary,
    };
}

export default resolveProposal;
