# Proposed TrocaAula integration workflow

This document defines the agent-assisted integration design. The repository ships the normalized [proposal schema](../src/proposal.schema.json), a [fictional example](../src/example-proposal.json) and a panel for the existing batch tools. See [remaining work](gaps.md) for the proposal pipeline.

1. Confirm the target in the logged-in EduPage timetable editor at `/timetable/online.php?ttgpid=…`.
2. Normalize the proposal email or TrocaAula payload to the [schema](proposal-schema.md). Preserve the original slot, kind of change and review flow.
3. Fetch the relevant subjects, classes, groups, teachers, rooms, periods, lessons and cards. Resolve using the original subject, class, group and slot. A missing or ambiguous match, absent identifiers or an entry of kind `snapshot` blocks execution.
4. Present an `operations[]` diff with the target document, before and after values and the proposal's review flow. Require explicit approval. Server acceptance alone is insufficient to verify changes.
5. Build payloads from the approved identifiers and documented [API behavior](api-behavior.md). Check the target again, retain the before state, write in bounded chunks and stop on the first error.
6. Re-fetch and verify each intended field. Keep a local audit with proposal context and verification results. Redact or replace personal data before sharing examples.

For connection and read-only inspection, see [Chrome connection](../tools/cdp/README.md) and the [browser skill](../.agents/skills/edupage-browser/SKILL.md).
