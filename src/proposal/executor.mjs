/**
 * Pure executor for resolved TrocaAula proposal operations (scope v1: updates
 * to existing lessons/cards only). No DOM or chrome.* APIs are used; the
 * caller injects the accessor `send` function.
 */

const LESSON_FIELDS = ['id', 'subjectid', 'classids', 'groupids', 'teacherids', 'count', 'durationperiods', 'metaclassroomidss', 'classroomidss'];
const CARD_FIELDS = ['id', 'lessonid', 'period', 'days', 'weeks', 'classroomids', 'locked'];
const POOL_TOKENS = new Set(['*subject', '*teacher', '*normal']);
const DAY_BITMASK_PATTERN = /^[01]{5}$/;

/**
 * Clones plain arrays/objects.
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
 * Converts a value/array into an array.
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
 * Canonical JSON serialization sorting object keys recursively.
 *
 * @param {*} value JSON-compatible value.
 * @returns {string} Canonical JSON string.
 */
function canonicalStringify(value) {
    const canonical = (current) => {
        if (Array.isArray(current)) return current.map(canonical);
        if (current && typeof current === 'object') {
            return Object.keys(current).sort().reduce((accumulator, key) => {
                if (current[key] !== undefined) accumulator[key] = canonical(current[key]);
                return accumulator;
            }, {});
        }
        return current;
    };
    return JSON.stringify(canonical(value));
}

/**
 * Encodes a JS string as UTF-8 bytes.
 *
 * @param {string} text Input text.
 * @returns {number[]} UTF-8 bytes.
 */
function utf8Bytes(text) {
    const bytes = [];
    const source = String(text);
    for (let index = 0; index < source.length; index += 1) {
        let code = source.charCodeAt(index);
        if (code >= 0xd800 && code <= 0xdbff && index + 1 < source.length) {
            const next = source.charCodeAt(index + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
                index += 1;
            }
        }
        if (code < 0x80) {
            bytes.push(code);
        } else if (code < 0x800) {
            bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        } else if (code < 0x10000) {
            bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        } else {
            bytes.push(
                0xf0 | (code >> 18),
                0x80 | ((code >> 12) & 0x3f),
                0x80 | ((code >> 6) & 0x3f),
                0x80 | (code & 0x3f),
            );
        }
    }
    return bytes;
}

/**
 * Pure synchronous SHA-256 implementation (works in browser extension pages
 * and Node without Node-only crypto imports).
 *
 * @param {string} text UTF-8 input text.
 * @returns {string} Lowercase hex digest.
 */
function sha256Hex(text) {
    const constants = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    const initialHash = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    const bytes = utf8Bytes(text);
    const bitLength = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    const highBits = Math.floor(bitLength / 0x100000000);
    const lowBits = bitLength >>> 0;
    bytes.push(
        (highBits >>> 24) & 0xff, (highBits >>> 16) & 0xff, (highBits >>> 8) & 0xff, highBits & 0xff,
        (lowBits >>> 24) & 0xff, (lowBits >>> 16) & 0xff, (lowBits >>> 8) & 0xff, lowBits & 0xff,
    );

    const hash = [...initialHash];
    const rotateRight = (value, bits) => (value >>> bits) | (value << (32 - bits));

    for (let offset = 0; offset < bytes.length; offset += 64) {
        const words = new Array(64).fill(0);
        for (let index = 0; index < 16; index += 1) {
            const position = offset + index * 4;
            words[index] = ((bytes[position] << 24)
                | (bytes[position + 1] << 16)
                | (bytes[position + 2] << 8)
                | bytes[position + 3]) >>> 0;
        }
        for (let index = 16; index < 64; index += 1) {
            const s0 = rotateRight(words[index - 15], 7) ^ rotateRight(words[index - 15], 18) ^ (words[index - 15] >>> 3);
            const s1 = rotateRight(words[index - 2], 17) ^ rotateRight(words[index - 2], 19) ^ (words[index - 2] >>> 10);
            words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
        }

        let [a, b, c, d, e, f, g, h] = hash;
        for (let index = 0; index < 64; index += 1) {
            const s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
            const choice = (e & f) ^ ((~e) & g);
            const temp1 = (h + s1 + choice + constants[index] + words[index]) >>> 0;
            const s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
            const majority = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (s0 + majority) >>> 0;
            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }
        hash[0] = (hash[0] + a) >>> 0;
        hash[1] = (hash[1] + b) >>> 0;
        hash[2] = (hash[2] + c) >>> 0;
        hash[3] = (hash[3] + d) >>> 0;
        hash[4] = (hash[4] + e) >>> 0;
        hash[5] = (hash[5] + f) >>> 0;
        hash[6] = (hash[6] + g) >>> 0;
        hash[7] = (hash[7] + h) >>> 0;
    }

    return hash.map(value => value.toString(16).padStart(8, '0')).join('');
}

/**
 * Normalizes an id list to strings.
 *
 * @param {*} value Id list or id.
 * @returns {string[]} Clean ids.
 */
function cleanIdList(value) {
    return toArray(value)
        .map(item => (item === undefined || item === null ? '' : String(item).trim()))
        .filter(Boolean);
}

/**
 * Normalizes a field value for equality comparisons.
 *
 * @param {string} field Field name.
 * @param {*} value Raw value.
 * @returns {*} Normalized value.
 */
function normalizeFieldValue(field, value) {
    if (field === 'teacherids' || field === 'groupids' || field === 'classroomids') {
        if (Array.isArray(value)) return value.map(item => (item === undefined || item === null ? '' : String(item)));
        if (value === undefined || value === null) return [];
        return [String(value)];
    }
    if (field === 'metaclassroomidss') {
        if (!Array.isArray(value)) return [];
        return value.map(slot => (Array.isArray(slot)
            ? slot.map(item => (item === undefined || item === null ? '' : String(item)))
            : [slot === undefined || slot === null ? '' : String(slot)]));
    }
    if (field === 'period' || field === 'days') {
        if (value === undefined || value === null) return '';
        return String(value);
    }
    if (field === 'durationperiods' || field === 'count') {
        if (value === undefined || value === null || value === '') return null;
        return Number(value);
    }
    return value;
}

/**
 * Compares two values for a field, ignoring null/undefined empty arrays.
 *
 * @param {string} field Field name.
 * @param {*} expected Expected value.
 * @param {*} actual Actual value.
 * @returns {boolean} True when equivalent.
 */
function fieldValuesEqual(field, expected, actual) {
    return JSON.stringify(normalizeFieldValue(field, expected)) === JSON.stringify(normalizeFieldValue(field, actual));
}

/**
 * Extracts a numeric EduPage error code from a response/exception message.
 *
 * @param {*} message Error text.
 * @returns {string|null} Numeric code string or null.
 */
function extractErrorCode(message) {
    const match = String(message ?? '').match(/(\d{6,})/);
    return match ? match[1] : null;
}

/**
 * Unwraps an injected send response into a parsed accessor JSON object.
 *
 * @param {*} response Raw send result.
 * @returns {Promise<object|null>} Parsed JSON response.
 */
async function unwrapSendResponse(response) {
    let value = await response;
    if (value && typeof value === 'object' && typeof value.json === 'function') {
        const parsed = await value.json();
        if (value.ok === false && !parsed?.e && !parsed?.r) {
            return { e: `HTTP ${value.status ?? 500}` };
        }
        return parsed;
    }
    if (value && typeof value === 'object' && value.json && typeof value.json === 'object'
        && !Object.hasOwn(value, 'r') && !Object.hasOwn(value, 'e')) {
        value = value.json;
    }
    if (value && typeof value === 'object' && value.ok === false && !value.r && !value.e) {
        return { e: `HTTP ${value.status ?? 500}` };
    }
    return value;
}

/**
 * Calls the injected accessor send function and unwraps its response.
 *
 * @param {Function} send Injected send(desc) function.
 * @param {object} desc Accessor descriptor.
 * @returns {Promise<object|null>} Parsed response object.
 */
async function callSend(send, desc) {
    return await unwrapSendResponse(send(desc));
}

/**
 * Extracts table rows from a fetch response.
 *
 * @param {object|null} json Accessor JSON response.
 * @returns {Record<string, Record<string, unknown>[]>} Tables keyed by table name.
 */
function extractTables(json) {
    const tables = {};
    const source = json?.r?.tables ?? json?.tables;
    if (Array.isArray(source)) {
        for (const table of source) {
            if (!table || typeof table !== 'object') continue;
            const id = table.id ?? table.name;
            if (!id) continue;
            const rows = table.data_rows ?? table.rows ?? table.data ?? [];
            tables[id] = Array.isArray(rows) ? rows : [];
        }
        return tables;
    }
    if (source && typeof source === 'object' && !Array.isArray(source)) {
        for (const [id, rows] of Object.entries(source)) {
            if (Array.isArray(rows)) tables[id] = rows;
            else if (rows && typeof rows === 'object' && Array.isArray(rows.data_rows)) tables[id] = rows.data_rows;
        }
        return tables;
    }
    if (json && typeof json === 'object') {
        for (const key of ['lessons', 'cards', 'teachers', 'classrooms']) {
            if (Array.isArray(json[key])) tables[key] = json[key];
        }
    }
    return tables;
}

/**
 * Builds the fetch descriptor used for preflight and verification.
 *
 * @returns {object} Fetch descriptor requesting lessons/cards plus id tables for validation.
 */
function buildFetchDescriptor() {
    return {
        op: 'fetch',
        needed_part: {
            lessons: LESSON_FIELDS,
            cards: CARD_FIELDS,
            teachers: ['id', 'name', 'short'],
            classrooms: ['id', 'name', 'short'],
        },
        needed_combos: {},
    };
}

/**
 * Collects the changed fields for a lesson/card patch from allowed field lists.
 *
 * @param {object} before Before patch object.
 * @param {object} after After patch object.
 * @param {string[]} fields Allowed fields.
 * @returns {string[]} Changed field names.
 */
function getChangedFields(before, after, fields) {
    const changed = [];
    for (const field of fields) {
        if (!after || !Object.hasOwn(after, field)) continue;
        const beforeValue = before && Object.hasOwn(before, field) ? before[field] : undefined;
        if (!fieldValuesEqual(field, beforeValue, after[field])) changed.push(field);
    }
    return changed;
}

/**
 * Validates that the planned update rows/payloads contain no forbidden fields,
 * valid day bitmasks and IDs that exist in the fresh fetch.
 *
 * @param {object[]} operations Resolved operations.
 * @param {object[]} lessonUpdates Planned lesson update rows.
 * @param {object[]} cardUpdates Planned card update rows.
 * @param {Record<string, Record<string, unknown>>} freshLessons Fresh lessons by id.
 * @param {Record<string, Record<string, unknown>>} freshCards Fresh cards by id.
 * @param {{ teachers: Set<string>, classrooms: Set<string> }} existingIds Existing fresh IDs.
 * @returns {string[]} Validation error messages.
 */
function validatePlannedWrites(operations, lessonUpdates, cardUpdates, freshLessons, freshCards, existingIds) {
    const errors = [];

    for (const operation of operations) {
        if (operation?.kind !== 'add-lesson') {
            const lessonId = operation?.lessonId;
            if (lessonId === undefined || lessonId === null || !freshLessons[String(lessonId)]) {
                errors.push(`lesson id inexistente no fetch fresco: ${lessonId}`);
            }
        }
        if (operation?.lessonPatch?.after && Object.hasOwn(operation.lessonPatch.after, 'periodsperweek')) {
            errors.push(`periodsperweek nunca pode ser enviado (lesson ${operation?.lessonId ?? ''})`);
        }
        for (const patch of toArray(operation?.cardPatches)) {
            if (patch?.cardId !== undefined && patch?.cardId !== null && !freshCards[String(patch.cardId)]) {
                errors.push(`card id inexistente no fetch fresco: ${patch.cardId}`);
            }
            if (patch?.after && Object.hasOwn(patch.after, 'periodsperweek')) {
                errors.push(`periodsperweek nunca pode ser enviado (card ${patch?.cardId ?? ''})`);
            }
            const afterDays = patch?.after?.days;
            const allowEmptyUnplace = operation?.kind === 'detach-card' && String(afterDays) === '';
            if (afterDays !== undefined && !allowEmptyUnplace && !DAY_BITMASK_PATTERN.test(String(afterDays))) {
                errors.push(`days inválido no cartão ${patch?.cardId ?? ''}: ${afterDays}`);
            }
        }
    }

    for (const row of lessonUpdates) {
        if (Object.hasOwn(row, 'periodsperweek')) {
            errors.push(`periodsperweek nunca pode ser enviado (lesson ${row.id})`);
        }
        for (const teacherId of cleanIdList(row.teacherids)) {
            if (!existingIds.teachers.has(teacherId)) {
                errors.push(`teacherid inexistente no fetch fresco: ${teacherId}`);
            }
        }
        if (Array.isArray(row.metaclassroomidss)) {
            for (const slot of row.metaclassroomidss) {
                for (const roomId of toArray(slot).map(String).filter(Boolean)) {
                    if (POOL_TOKENS.has(roomId)) continue;
                    if (!existingIds.classrooms.has(roomId)) {
                        errors.push(`classroomid inexistente no fetch fresco: ${roomId}`);
                    }
                }
            }
        }
    }

    for (const row of cardUpdates) {
        if (Object.hasOwn(row, 'periodsperweek')) {
            errors.push(`periodsperweek nunca pode ser enviado (card ${row.id})`);
        }
        if (row.days !== undefined && !DAY_BITMASK_PATTERN.test(String(row.days))) {
            errors.push(`days inválido no lote de cartões: ${row.days}`);
        }
        for (const roomId of cleanIdList(row.classroomids)) {
            if (!existingIds.classrooms.has(roomId)) {
                errors.push(`classroomid inexistente no fetch fresco: ${roomId}`);
            }
        }
    }

    // Also validate target IDs declared in operations even when unchanged/not sent.
    for (const operation of operations) {
        const afterLesson = operation?.lessonPatch?.after;
        if (afterLesson) {
            for (const teacherId of cleanIdList(afterLesson.teacherids)) {
                if (!existingIds.teachers.has(teacherId)) {
                    errors.push(`teacherid inexistente no fetch fresco: ${teacherId}`);
                }
            }
        }
        for (const patch of toArray(operation?.cardPatches)) {
            for (const roomId of cleanIdList(patch?.after?.classroomids)) {
                if (!existingIds.classrooms.has(roomId)) {
                    errors.push(`classroomid inexistente no fetch fresco: ${roomId}`);
                }
            }
        }
        if (operation?.kind === 'add-lesson' && operation?.addLesson) {
            if (Object.hasOwn(operation.addLesson, 'periodsperweek')) {
                errors.push('periodsperweek nunca pode ser enviado em add-lesson');
            }
            for (const teacherId of cleanIdList(operation.addLesson.teacherids)) {
                if (!existingIds.teachers.has(teacherId)) {
                    errors.push(`teacherid inexistente no fetch fresco: ${teacherId}`);
                }
            }
            for (const slot of toArray(operation.addLesson.metaclassroomidss)) {
                for (const roomId of toArray(slot).map(String).filter(Boolean)) {
                    if (POOL_TOKENS.has(roomId)) continue;
                    if (!existingIds.classrooms.has(roomId)) {
                        errors.push(`classroomid inexistente no fetch fresco: ${roomId}`);
                    }
                }
            }
            const placeCard = operation.placeCard || {};
            if (placeCard.days !== undefined && !DAY_BITMASK_PATTERN.test(String(placeCard.days))) {
                errors.push(`days inválido em add-lesson: ${placeCard.days}`);
            }
            for (const roomId of cleanIdList(placeCard.classroomids)) {
                if (!existingIds.classrooms.has(roomId)) {
                    errors.push(`classroomid inexistente no fetch fresco: ${roomId}`);
                }
            }
        }
    }

    return [...new Set(errors)];
}

/**
 * Writes update rows in bounded chunks, stopping at the first error.
 *
 * @param {Function} send Accessor send function.
 * @param {'lessons'|'cards'} table Table name.
 * @param {object[]} rows Rows to send.
 * @param {number} chunkSize Maximum rows per request.
 * @param {object[]} log Execution log accumulator.
 * @param {() => void} onChunkSuccess Callback invoked after each successful chunk.
 * @returns {Promise<{ ok: boolean, errorCode?: string, errorSummary?: string }>} Write outcome.
 */
async function writeChunks(send, table, rows, chunkSize, log, onChunkSuccess) {
    for (let offset = 0; offset < rows.length; offset += chunkSize) {
        const chunk = rows.slice(offset, offset + chunkSize);
        const chunkIndex = offset / chunkSize;
        const desc = {
            op: 'update',
            data: {
                table,
                rows: chunk,
            },
        };
        try {
            const json = await callSend(send, desc);
            if (json?.e) {
                const errorSummary = String(json.e);
                log.push({
                    op: 'update',
                    table,
                    chunk: chunkIndex,
                    ids: chunk.map(row => row.id),
                    ok: false,
                    error: errorSummary,
                });
                return {
                    ok: false,
                    errorCode: extractErrorCode(errorSummary) || 'EDUPAGE_WRITE_ERROR',
                    errorSummary,
                };
            }
            onChunkSuccess();
            log.push({
                op: 'update',
                table,
                chunk: chunkIndex,
                ids: chunk.map(row => row.id),
                rowCount: chunk.length,
                ok: true,
            });
        } catch (error) {
            const errorSummary = error?.message || String(error);
            log.push({
                op: 'update',
                table,
                chunk: chunkIndex,
                ids: chunk.map(row => row.id),
                ok: false,
                error: errorSummary,
            });
            return {
                ok: false,
                errorCode: extractErrorCode(errorSummary) || 'WRITE_SEND_FAILED',
                errorSummary,
            };
        }
    }
    return { ok: true };
}

/**
 * Computes a preliminary receipt for a fully verified execution.
 *
 * @param {object} context Receipt inputs.
 * @returns {object} Preliminary receipt with operatorSavedInTT false.
 */
function buildPreliminaryReceipt(context) {
    const {
        operations,
        changedFieldsByOperation,
        verification,
        proposalId,
        proposalHash,
        ttgpid,
        targetOrigin,
        extensionVersion,
    } = context;
    return {
        schemaVersion: 1,
        proposalId: proposalId ?? null,
        proposalHash: proposalHash ?? null,
        ttgpid: ttgpid === undefined || ttgpid === null ? null : String(ttgpid),
        targetOrigin: targetOrigin ?? null,
        operatorConfirmedAt: null,
        operatorSavedInTT: false,
        backupCreated: true,
        operationsCount: operations.length,
        operationsSummary: operations.map((operation, index) => ({
            entryIndex: operation.entryIndex ?? index,
            kind: operation.kind || 'modified',
            lessonId: operation.lessonId,
            cardIds: toArray(operation.cardIds?.length ? operation.cardIds : toArray(operation.cardPatches).map(patch => patch.cardId)).map(String),
            changedFields: [...new Set(changedFieldsByOperation[index] || [])],
            verified: true,
        })),
        verification: {
            allVerified: verification.allVerified === true,
            checkedFieldsCount: verification.checkedFieldsCount,
            verifiedAt: verification.verifiedAt,
        },
        extensionVersion: extensionVersion ?? null,
    };
}

/**
 * Executes resolved proposal operations with preflight drift check, strict
 * pre-send validation, backup capture, chunked writes, field-by-field
 * verification and preliminary receipt creation.
 *
 * @param {object} options Execution inputs.
 * @param {object[]} options.operations Resolver operations.
 * @param {Function} options.send Injected accessor send(desc) function.
 * @param {string|number} options.ttgpid EduPage timetable document id.
 * @param {string} options.targetOrigin EduPage target origin.
 * @param {string} options.proposalId TrocaAula proposal public id.
 * @param {string} options.proposalHash Canonical proposal hash.
 * @param {string} [options.extensionVersion] Extension version.
 * @param {number} [options.chunkSize=20] Maximum rows per write chunk.
 * @returns {Promise<object>} Execution result.
 */
export async function executeProposalOperations({
    operations = [],
    send,
    ttgpid,
    targetOrigin,
    proposalId,
    proposalHash,
    extensionVersion,
    chunkSize = 20,
} = {}) {
    if (typeof send !== 'function') {
        throw new TypeError('executeProposalOperations requires a send(desc) function.');
    }
    const safeOperations = toArray(operations);
    const parsedChunkSize = Number.isInteger(Number(chunkSize)) && Number(chunkSize) > 0
        ? Number(chunkSize)
        : 20;
    const fetchDescriptor = buildFetchDescriptor();
    const log = [];

    // 1. Preflight re-fetch and drift check against every operation's before snapshot.
    let preflightJson;
    try {
        preflightJson = await callSend(send, fetchDescriptor);
    } catch (error) {
        return {
            ok: false,
            stage: 'preflight',
            errorCode: 'PREFLIGHT_DRIFT',
            errorSummary: error?.message || String(error),
            partialWriteOccurred: false,
            log,
        };
    }
    if (preflightJson?.e) {
        return {
            ok: false,
            stage: 'preflight',
            errorCode: extractErrorCode(String(preflightJson.e)) || 'PREFLIGHT_DRIFT',
            errorSummary: String(preflightJson.e),
            partialWriteOccurred: false,
            log,
        };
    }

    const preflightTables = extractTables(preflightJson);
    const freshLessons = {};
    const freshCards = {};
    for (const lesson of toArray(preflightTables.lessons)) {
        if (lesson?.id !== undefined && lesson?.id !== null) freshLessons[String(lesson.id)] = lesson;
    }
    for (const card of toArray(preflightTables.cards)) {
        if (card?.id !== undefined && card?.id !== null) freshCards[String(card.id)] = card;
    }

    for (const operation of safeOperations) {
        const lessonId = operation?.lessonId === undefined || operation?.lessonId === null
            ? null
            : String(operation.lessonId);
        if (lessonId !== null) {
            const freshLesson = freshLessons[lessonId];
            const beforeLesson = operation?.lessonPatch?.before || {};
            if (!freshLesson) {
                return {
                    ok: false,
                    stage: 'preflight',
                    errorCode: 'PREFLIGHT_DRIFT',
                    errorSummary: `Aula ${lessonId} não encontrada no re-fetch de pré-voo.`,
                    partialWriteOccurred: false,
                    log,
                };
            }
            for (const [field, expected] of Object.entries(beforeLesson)) {
                if (expected === undefined) continue;
                if (!fieldValuesEqual(field, expected, freshLesson[field])) {
                    return {
                        ok: false,
                        stage: 'preflight',
                        errorCode: 'PREFLIGHT_DRIFT',
                        errorSummary: `Estado da aula ${lessonId} mudou (${field}).`,
                        partialWriteOccurred: false,
                        log,
                    };
                }
            }
        }

        for (const patch of toArray(operation?.cardPatches)) {
            const cardId = patch?.cardId === undefined || patch?.cardId === null ? null : String(patch.cardId);
            if (cardId === null) continue;
            const freshCard = freshCards[cardId];
            if (!freshCard) {
                return {
                    ok: false,
                    stage: 'preflight',
                    errorCode: 'PREFLIGHT_DRIFT',
                    errorSummary: `Cartão ${cardId} não encontrado no re-fetch de pré-voo.`,
                    partialWriteOccurred: false,
                    log,
                };
            }
            const beforeCard = patch?.before || {};
            for (const [field, expected] of Object.entries(beforeCard)) {
                if (expected === undefined) continue;
                if (!fieldValuesEqual(field, expected, freshCard[field])) {
                    return {
                        ok: false,
                        stage: 'preflight',
                        errorCode: 'PREFLIGHT_DRIFT',
                        errorSummary: `Estado do cartão ${cardId} mudou (${field}).`,
                        partialWriteOccurred: false,
                        log,
                    };
                }
            }
        }
    }

    // Build planned write rows and changed-field summaries.
    const unplaceCardUpdates = [];
    const lessonUpdates = [];
    const cardUpdates = [];
    const removeLessonIds = [];
    const addLessonOps = [];
    const changedFieldsByOperation = [];

    for (const operation of safeOperations) {
        if (operation?.kind === 'remove-lesson') {
            if (operation.lessonId !== undefined && operation.lessonId !== null) {
                removeLessonIds.push(String(operation.lessonId));
            }
            changedFieldsByOperation.push(['remove-lesson']);
            continue;
        }
        if (operation?.kind === 'add-lesson' && operation?.addLesson) {
            addLessonOps.push(operation);
            changedFieldsByOperation.push(['add-lesson', 'period', 'days', 'classroomids']);
            continue;
        }
        if (operation?.kind === 'detach-card') {
            for (const cardId of toArray(operation.unplaceCardIds || operation.cardIds)) {
                unplaceCardUpdates.push({
                    id: String(cardId),
                    period: '',
                    days: '',
                    weeks: '',
                });
            }
            const lessonChanged = getChangedFields(
                operation?.lessonPatch?.before,
                operation?.lessonPatch?.after,
                ['count'],
            );
            if (lessonChanged.length > 0) {
                lessonUpdates.push({
                    id: operation.lessonId,
                    count: operation.lessonPatch.after.count,
                });
            }
            changedFieldsByOperation.push(['unplace-card', ...lessonChanged]);
            continue;
        }

        const lessonChanged = getChangedFields(
            operation?.lessonPatch?.before,
            operation?.lessonPatch?.after,
            ['teacherids', 'metaclassroomidss', 'durationperiods', 'count'],
        );
        const lessonRowChanged = {};
        for (const field of lessonChanged) {
            lessonRowChanged[field] = cloneValue(operation.lessonPatch.after[field]);
        }
        if (lessonChanged.length > 0) {
            lessonUpdates.push({
                id: operation.lessonId,
                ...lessonRowChanged,
            });
        }

        const operationChangedFields = [...lessonChanged];
        for (const patch of toArray(operation?.cardPatches)) {
            const cardChanged = getChangedFields(
                patch?.before,
                patch?.after,
                ['period', 'days', 'classroomids'],
            );
            if (cardChanged.length > 0) {
                const cardRowChanged = {};
                for (const field of cardChanged) {
                    cardRowChanged[field] = cloneValue(patch.after[field]);
                }
                cardUpdates.push({
                    id: patch.cardId,
                    ...cardRowChanged,
                });
            }
            for (const field of cardChanged) {
                if (!operationChangedFields.includes(field)) operationChangedFields.push(field);
            }
        }
        changedFieldsByOperation.push(operationChangedFields);
    }

    // 2. Strict pre-send validation against the fresh fetch.
    const existingTeacherIds = new Set();
    const existingClassroomIds = new Set();
    for (const teacher of toArray(preflightTables.teachers)) {
        if (teacher?.id !== undefined && teacher?.id !== null) existingTeacherIds.add(String(teacher.id));
        if (teacher?.edupageid !== undefined && teacher?.edupageid !== null) existingTeacherIds.add(String(teacher.edupageid));
    }
    for (const classroom of toArray(preflightTables.classrooms)) {
        if (classroom?.id !== undefined && classroom?.id !== null) existingClassroomIds.add(String(classroom.id));
        if (classroom?.edupageid !== undefined && classroom?.edupageid !== null) existingClassroomIds.add(String(classroom.edupageid));
    }
    for (const lesson of Object.values(freshLessons)) {
        for (const id of cleanIdList(lesson.teacherids)) existingTeacherIds.add(id);
        for (const id of cleanIdList(lesson.classroomidss)) {
            if (!POOL_TOKENS.has(id)) existingClassroomIds.add(id);
        }
        for (const slot of toArray(lesson.metaclassroomidss)) {
            for (const id of cleanIdList(slot)) {
                if (!POOL_TOKENS.has(id)) existingClassroomIds.add(id);
            }
        }
    }
    for (const card of Object.values(freshCards)) {
        for (const id of cleanIdList(card.classroomids)) existingClassroomIds.add(id);
    }

    const validationErrors = validatePlannedWrites(
        safeOperations,
        lessonUpdates,
        cardUpdates,
        freshLessons,
        freshCards,
        { teachers: existingTeacherIds, classrooms: existingClassroomIds },
    );
    if (validationErrors.length > 0) {
        return {
            ok: false,
            stage: 'validation',
            errorCode: 'INVALID_WRITE_PAYLOAD',
            errorSummary: validationErrors.join('; '),
            partialWriteOccurred: false,
            log,
        };
    }

    // 3. Complete backup snapshot of touched lesson/card rows.
    const touchedLessonIds = [...new Set(safeOperations
        .map(operation => operation?.lessonId)
        .filter(id => id !== undefined && id !== null)
        .map(String))];
    const touchedCardIds = [...new Set(safeOperations.flatMap(operation => {
        const ids = toArray(operation?.cardIds).map(String);
        const patchIds = toArray(operation?.cardPatches).map(patch => patch?.cardId).filter(id => id !== undefined && id !== null).map(String);
        return [...ids, ...patchIds];
    }))];
    const backup = {
        lessons: touchedLessonIds.map(id => cloneValue(freshLessons[id])).filter(Boolean),
        cards: touchedCardIds.map(id => cloneValue(freshCards[id])).filter(Boolean),
    };

    // 4. Chunked writes in EduPage-safe order:
    //    (a) unplace cards being detached from multi-card lessons
    //    (b) update existing lessons (teacherids, metaclassroomidss, durationperiods, count)
    //    (c) update existing cards (period, days, classroomids)
    //    (d) remove whole lessons
    //    (e) add new lessons, re-fetch their auto-created cards, and place them
    let successfulChunks = 0;
    const onChunkSuccess = () => { successfulChunks += 1; };

    if (unplaceCardUpdates.length > 0) {
        const unplaceWrite = await writeChunks(send, 'cards', unplaceCardUpdates, parsedChunkSize, log, onChunkSuccess);
        if (!unplaceWrite.ok) {
            return {
                ok: false,
                stage: 'write',
                errorCode: unplaceWrite.errorCode,
                errorSummary: unplaceWrite.errorSummary,
                partialWriteOccurred: successfulChunks > 0,
                backup,
                log,
            };
        }
    }

    const lessonsWrite = await writeChunks(send, 'lessons', lessonUpdates, parsedChunkSize, log, onChunkSuccess);
    if (!lessonsWrite.ok) {
        return {
            ok: false,
            stage: 'write',
            errorCode: lessonsWrite.errorCode,
            errorSummary: lessonsWrite.errorSummary,
            partialWriteOccurred: successfulChunks > 0,
            backup,
            log,
        };
    }

    const cardsWrite = await writeChunks(send, 'cards', cardUpdates, parsedChunkSize, log, onChunkSuccess);
    if (!cardsWrite.ok) {
        return {
            ok: false,
            stage: 'write',
            errorCode: cardsWrite.errorCode,
            errorSummary: cardsWrite.errorSummary,
            partialWriteOccurred: successfulChunks > 0,
            backup,
            log,
        };
    }

    if (removeLessonIds.length > 0) {
        const uniqueRemoveIds = [...new Set(removeLessonIds)];
        const removeDesc = {
            op: 'remove',
            data: { table: 'lessons', ids: uniqueRemoveIds },
        };
        try {
            const res = await callSend(send, removeDesc);
            if (res?.e) {
                const errorCode = extractErrorCode(String(res.e)) || 'WRITE_ERROR';
                log.push({ stage: 'write', table: 'lessons', op: 'remove', count: uniqueRemoveIds.length, ok: false, errorCode });
                return {
                    ok: false,
                    stage: 'write',
                    errorCode,
                    errorSummary: String(res.e),
                    partialWriteOccurred: successfulChunks > 0,
                    backup,
                    log,
                };
            }
            onChunkSuccess();
            log.push({ stage: 'write', table: 'lessons', op: 'remove', count: uniqueRemoveIds.length, ok: true });
        } catch (error) {
            const errorCode = extractErrorCode(error?.message) || 'WRITE_ERROR';
            log.push({ stage: 'write', table: 'lessons', op: 'remove', count: uniqueRemoveIds.length, ok: false, errorCode });
            return {
                ok: false,
                stage: 'write',
                errorCode,
                errorSummary: error?.message || String(error),
                partialWriteOccurred: successfulChunks > 0,
                backup,
                log,
            };
        }
    }

    const createdLessons = [];
    if (addLessonOps.length > 0) {
        const addRows = addLessonOps.map(op => cloneValue(op.addLesson));
        const addDesc = {
            op: 'add',
            data: { table: 'lessons', rows: addRows },
        };
        let addRes;
        try {
            addRes = await callSend(send, addDesc);
        } catch (error) {
            const errorCode = extractErrorCode(error?.message) || 'WRITE_ERROR';
            log.push({ stage: 'write', table: 'lessons', op: 'add', count: addRows.length, ok: false, errorCode });
            return {
                ok: false,
                stage: 'write',
                errorCode,
                errorSummary: error?.message || String(error),
                partialWriteOccurred: successfulChunks > 0,
                backup,
                log,
            };
        }
        const createdIds = Array.isArray(addRes?.r?.data) ? addRes.r.data.map(String) : [];
        if (addRes?.e || createdIds.length !== addLessonOps.length) {
            const errorCode = addRes?.e ? (extractErrorCode(String(addRes.e)) || 'WRITE_ERROR') : 'ADD_LESSON_ID_MISMATCH';
            const errorSummary = addRes?.e ? String(addRes.e) : `Esperados ${addLessonOps.length} IDs em add lessons, recebidos ${createdIds.length}.`;
            log.push({ stage: 'write', table: 'lessons', op: 'add', count: addRows.length, ok: false, errorCode });
            return {
                ok: false,
                stage: 'write',
                errorCode,
                errorSummary,
                partialWriteOccurred: successfulChunks > 0,
                backup,
                log,
            };
        }
        onChunkSuccess();
        // Record the created IDs so a later failure still shows which lessons exist.
        log.push({ stage: 'write', table: 'lessons', op: 'add', count: addRows.length, ids: createdIds, ok: true });

        // Fetch fresh cards to find auto-created unplaced cards for each new lesson.
        let postAddCardsJson;
        try {
            postAddCardsJson = await callSend(send, {
                op: 'fetch',
                needed_part: { cards: CARD_FIELDS },
                // The extension bridge rejects any fetch without needed_combos.
                needed_combos: {},
            });
        } catch (error) {
            return {
                ok: false,
                stage: 'write',
                errorCode: extractErrorCode(error?.message) || 'POST_ADD_FETCH_FAILED',
                errorSummary: error?.message || String(error),
                partialWriteOccurred: true,
                backup,
                log,
            };
        }
        const postAddCards = toArray(extractTables(postAddCardsJson).cards);
        const placeCardUpdates = [];
        for (let i = 0; i < addLessonOps.length; i += 1) {
            const op = addLessonOps[i];
            const newLessonId = createdIds[i];
            const autoCard = postAddCards.find(card => String(card.lessonid) === newLessonId);
            if (!autoCard) {
                return {
                    ok: false,
                    stage: 'write',
                    errorCode: 'AUTO_CARD_NOT_FOUND',
                    errorSummary: `Cartão automático da nova aula ${newLessonId} não encontrado após add lessons.`,
                    partialWriteOccurred: true,
                    backup,
                    log,
                };
            }
            const newCardId = String(autoCard.id);
            createdLessons.push({ op, newLessonId, newCardId });
            const place = op.placeCard || {};
            placeCardUpdates.push({
                id: newCardId,
                period: String(place.period ?? ''),
                days: String(place.days ?? ''),
                weeks: String(place.weeks ?? '1'),
                classroomids: cleanIdList(place.classroomids),
            });
        }

        const placeWrite = await writeChunks(send, 'cards', placeCardUpdates, parsedChunkSize, log, onChunkSuccess);
        if (!placeWrite.ok) {
            return {
                ok: false,
                stage: 'write',
                errorCode: placeWrite.errorCode,
                errorSummary: placeWrite.errorSummary,
                partialWriteOccurred: true,
                backup,
                log,
            };
        }
    }

    // 5. Fresh re-read and field-by-field verification.
    let verifyJson;
    try {
        verifyJson = await callSend(send, fetchDescriptor);
    } catch (error) {
        return {
            ok: false,
            stage: 'verify',
            errorCode: extractErrorCode(error?.message) || 'VERIFICATION_FETCH_FAILED',
            errorSummary: error?.message || String(error),
            partialWriteOccurred: true,
            backup,
            log,
        };
    }
    if (verifyJson?.e) {
        return {
            ok: false,
            stage: 'verify',
            errorCode: extractErrorCode(String(verifyJson.e)) || 'VERIFICATION_FETCH_FAILED',
            errorSummary: String(verifyJson.e),
            partialWriteOccurred: true,
            backup,
            log,
        };
    }

    const verifyTables = extractTables(verifyJson);
    const verifiedLessons = {};
    const verifiedCards = {};
    for (const lesson of toArray(verifyTables.lessons)) {
        if (lesson?.id !== undefined && lesson?.id !== null) verifiedLessons[String(lesson.id)] = lesson;
    }
    for (const card of toArray(verifyTables.cards)) {
        if (card?.id !== undefined && card?.id !== null) verifiedCards[String(card.id)] = card;
    }

    const verification = {
        allVerified: true,
        checkedFieldsCount: 0,
        verifiedAt: new Date().toISOString(),
        checks: [],
        mismatches: [],
    };

    const recordCheck = (table, id, field, expected, actual, exists) => {
        verification.checkedFieldsCount += 1;
        const ok = exists && fieldValuesEqual(field, expected, actual);
        const check = {
            table,
            id: String(id),
            field,
            expected: cloneValue(expected),
            actual: cloneValue(actual),
            ok,
        };
        verification.checks.push(check);
        if (!ok) {
            verification.allVerified = false;
            verification.mismatches.push(check);
        }
    };

    safeOperations.forEach((operation, operationIndex) => {
        if (operation?.kind === 'remove-lesson') {
            const lessonId = operation?.lessonId === undefined || operation?.lessonId === null ? null : String(operation.lessonId);
            if (lessonId !== null) {
                verification.checkedFieldsCount += 1;
                const ok = !verifiedLessons[lessonId];
                const check = {
                    table: 'lessons',
                    id: lessonId,
                    field: 'removed',
                    expected: true,
                    actual: ok,
                    ok,
                };
                verification.checks.push(check);
                if (!ok) {
                    verification.allVerified = false;
                    verification.mismatches.push(check);
                }
            }
            return;
        }
        if (operation?.kind === 'add-lesson') {
            return;
        }
        if (operation?.kind === 'detach-card') {
            const lessonId = operation?.lessonId === undefined || operation?.lessonId === null ? null : String(operation.lessonId);
            if (lessonId !== null && operation?.lessonPatch?.after && Object.hasOwn(operation.lessonPatch.after, 'count')) {
                const verifiedLesson = verifiedLessons[lessonId];
                recordCheck('lessons', lessonId, 'count', operation.lessonPatch.after.count, verifiedLesson?.count, Boolean(verifiedLesson));
            }
            return;
        }
        const lessonId = operation?.lessonId === undefined || operation?.lessonId === null ? null : String(operation.lessonId);
        const afterLesson = operation?.lessonPatch?.after || {};
        const changedLessonFields = getChangedFields(
            operation?.lessonPatch?.before,
            afterLesson,
            ['teacherids', 'metaclassroomidss', 'durationperiods', 'count'],
        );
        if (lessonId !== null) {
            const verifiedLesson = verifiedLessons[lessonId];
            for (const field of changedLessonFields) {
                recordCheck('lessons', lessonId, field, afterLesson[field], verifiedLesson?.[field], Boolean(verifiedLesson));
            }
        }
        for (const patch of toArray(operation?.cardPatches)) {
            const cardId = patch?.cardId === undefined || patch?.cardId === null ? null : String(patch.cardId);
            if (cardId === null) continue;
            const afterCard = patch?.after || {};
            const changedCardFields = getChangedFields(patch?.before, afterCard, ['period', 'days', 'classroomids']);
            const verifiedCard = verifiedCards[cardId];
            for (const field of changedCardFields) {
                recordCheck('cards', cardId, field, afterCard[field], verifiedCard?.[field], Boolean(verifiedCard));
            }
        }
        void operationIndex;
    });

    for (const { op, newLessonId, newCardId } of createdLessons) {
        const verifiedLesson = verifiedLessons[newLessonId];
        recordCheck('lessons', newLessonId, 'durationperiods', op.addLesson.durationperiods, verifiedLesson?.durationperiods, Boolean(verifiedLesson));
        recordCheck('lessons', newLessonId, 'count', op.addLesson.count, verifiedLesson?.count, Boolean(verifiedLesson));
        recordCheck('lessons', newLessonId, 'teacherids', op.addLesson.teacherids, verifiedLesson?.teacherids, Boolean(verifiedLesson));
        recordCheck('lessons', newLessonId, 'metaclassroomidss', op.addLesson.metaclassroomidss, verifiedLesson?.metaclassroomidss, Boolean(verifiedLesson));

        const verifiedCard = verifiedCards[newCardId];
        const place = op.placeCard || {};
        recordCheck('cards', newCardId, 'period', place.period, verifiedCard?.period, Boolean(verifiedCard));
        recordCheck('cards', newCardId, 'days', place.days, verifiedCard?.days, Boolean(verifiedCard));
        recordCheck('cards', newCardId, 'classroomids', cleanIdList(place.classroomids), verifiedCard?.classroomids, Boolean(verifiedCard));
    }

    if (!verification.allVerified) {
        return {
            ok: false,
            stage: 'verify',
            errorCode: 'VERIFICATION_MISMATCH',
            errorSummary: `A releitura divergiu em ${verification.mismatches.length} campo(s).`,
            partialWriteOccurred: true,
            backup,
            verification,
            log,
        };
    }

    const preliminaryReceipt = buildPreliminaryReceipt({
        operations: safeOperations,
        changedFieldsByOperation,
        verification,
        proposalId,
        proposalHash,
        ttgpid,
        targetOrigin,
        extensionVersion,
    });

    return {
        ok: true,
        backup,
        verification: {
            allVerified: true,
            checkedFieldsCount: verification.checkedFieldsCount,
            verifiedAt: verification.verifiedAt,
        },
        preliminaryReceipt,
        log,
    };
}

/**
 * Builds the final execution receipt with operator confirmation fields and a
 * canonical SHA-256 receiptHash. Receipt content avoids PII/secrets.
 *
 * @param {object} preliminaryReceipt Preliminary receipt from executeProposalOperations.
 * @param {{ operatorConfirmedAt?: string, operatorSavedInTT?: boolean }} [options={}] Operator confirmation options.
 * @returns {object} Final receipt with receiptHash.
 */
export function buildFinalReceipt(preliminaryReceipt, { operatorConfirmedAt, operatorSavedInTT } = {}) {
    const base = cloneValue(preliminaryReceipt || {});
    delete base.receiptHash;
    base.operatorConfirmedAt = operatorConfirmedAt || new Date().toISOString();
    base.operatorSavedInTT = operatorSavedInTT === true;
    const receiptHash = sha256Hex(canonicalStringify(base));
    return {
        ...base,
        receiptHash,
    };
}

export default executeProposalOperations;
