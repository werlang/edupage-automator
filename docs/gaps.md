# Open work

## TrocaAula proposals

- Implement a parser for the email and a normalizer for the TrocaAula API payload. Both should validate against the [proposal schema](proposal-schema.md).
- Implement a resolver that matches subjects, classes, groups, rooms, teachers, lessons and cards against a fresh timetable fetch. Expose ambiguities and missing IDs in the diff.
- Implement an approved proposal executor with backups, per-row verification, audit output and a guarded undo. Exercise split and cancellation combinations separately from ordinary field updates.

The tools panel already supports registry imports, timeoff, lesson creation, attendance placement and the earlier-timetable comparison. The [documented EduPage write behavior](api-behavior.md) is the starting point for the proposal executor.

## EduPage questions

- Whether registry state is shared across timetable documents.
- Which editor actions, if any, are required to publish changes to the school timetable.
- Which additional term, week and day configurations require explicit handling when creating or reblocking lessons.
