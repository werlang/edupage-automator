# Architecture

## Implemented panel

The panel is a standalone script running in the authenticated aSc EduPage timetable editor. It uses the currently open document and exposes its tools through **Professores**, **Cadastros** and **Aulas**. The optional [CDP client](../tools/cdp/README.md) can drive the editor for approved read-only checks.

The tools follow a common flow:

1. Parse a local file or read the operator's selection.
2. Fetch the open timetable's tables and resolve identifiers.
3. Build a preview with the intended changes and unresolved rows.
4. Ask for approval in the panel. Back up the affected state before sending writes.
5. Re-fetch and verify the changes. Keep the supported undo information and an audit record.

Attendance accepts either the Google Forms CSV layout or a professor and weekly periods selected manually. It recognises existing attendance on the same professor and period, including cards with multiple professors, and flags conflicts. New cards are allocated individually.

The panel speaks directly to the [EduPage timetable accessor](edupage-api.md). Store audit reports and exports locally because their contents can identify people. The [write semantics](api-behavior.md) explain when IDs, server defaults and cascades need special handling.

## Proposed TrocaAula integration

[Proposal schema](proposal-schema.md) defines how to represent a TrocaAula proposal from email or API. The [integration workflow](agent-workflow.md) describes parsing, resolving the original card against timetable metadata and reviewing the resulting operations. [Open work](gaps.md) tracks the parser, resolver and proposal executor separately from the working panel.
