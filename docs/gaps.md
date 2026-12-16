# Open work

## TrocaAula proposals

### Implemented (v1)

- `src/proposal/normalizer.mjs` normalizes the TrocaAula API payload (`GET /admin/proposals/:id`) to the [proposal schema](proposal-schema.md), preserving optional EduPage `hints` and producing pt-BR blockers.
- `src/proposal/resolver.mjs` resolves normalized entries against fresh EduPage tables (subjects, classes, class-scoped groups/divisions, teachers, rooms, periods/days, lessons/cards), detects missing/ambiguous/stale state, adds missing rooms to `lessons.metaclassroomidss`, and reports destination collisions including swap-aware awareness of proposal cards leaving a slot.
- `src/proposal/executor.mjs` runs the approved operations with preflight re-fetch/drift check, strict pre-send validation, full backup, bounded chunked updates stopping at the first error, field-by-field re-read verification, and canonical SHA-256 preliminary/final receipts.
- `extension/executor.html` + `extension/executor.mjs` provide the dedicated MV3 executor tab with Gate 1 (target/diff/warnings/blockers + confirmation), Gate 2 (manual EduPage save confirmation, never auto-complete), lease heartbeat, `chrome.storage.session` checkpoint recovery, backup download and admin retry handling. `extension/trocaaula-bridge.js` bridges the `/admin` page to the extension over the same-origin `trocaaula-tt-bridge` protocol.
- The shared contract fixture lives at `tests/work/fixtures/tt-execution-contract.v1.json` (schemaVersion 1) with cross-repo checks in both repositories.

### Out of scope for v1 / LIMITS

- `removed` cards (cancellations/removals) are explicitly blocked with `UNSUPPORTED_CHANGE_IN_V1` and must be applied manually in the TT.
- Structural splits (`split-root` / `split-child`, duration splits and grouped `Grupo 1`/`Grupo 2` splits) are explicitly blocked with `UNSUPPORTED_CHANGE_IN_V1`.
- `group` changes are explicitly blocked with `UNSUPPORTED_CHANGE_IN_V1`.
- `snapshot` cards without `originalState` are explicitly blocked with `SNAPSHOT_BLOCKED`.
- Subject/class changes, date-range/temporary overrides and email proposal parsing are not supported; email proposals remain manual input only.
- Collision warnings remain advisory for human review at Gate 1; the EduPage server does not enforce timetable conflicts.
- Only existing lesson/card updates are automated (`update lessons` with `teacherids`/`metaclassroomidss` and `update cards` with `period`/`days`/`classroomids`); no `add`/`remove` operations are executed by the v1 executor.

The tools panel already supports registry imports, timeoff, lesson creation, attendance placement and the earlier-timetable comparison. The [documented EduPage write behavior](api-behavior.md) is the starting point for the proposal executor.

## EduPage questions

- Whether registry state is shared across timetable documents.
- Which editor actions, if any, are required to publish changes to the school timetable.
- Whether additional term, week and day configurations require explicit handling when creating or reblocking lessons.
