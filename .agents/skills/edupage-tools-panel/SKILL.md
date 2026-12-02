---
name: edupage-tools-panel
description: Structure, conventions and change checklist for src/edupage-tools.browser.js, the paste-in-console panel the operator uses on the EduPage editor (tabs in three groups: Professores → Disponibilidade, Preferências, Tempo livre em lote; Cadastros → Disciplinas, Salas, Salas × Disciplinas; Aulas → Criar aulas, Reuniões, Atendimentos, Horário anterior). Use when adding a tool/tab, changing a plan/apply/undo flow, or polishing the panel UI.
---

# The tools panel (`src/edupage-tools.browser.js`)

One IIFE, no dependencies. Both the local Chrome extension and the editor's DevTools
console load the same script. To build the extension, run `node tools/build-chrome-extension.mjs`.
Its transport is implemented in `extension/edupage-bridge.mjs`. Use `edupage-browser` for
read-only validation against the live editor.

## Layout of the file

| Section | What lives there |
|---|---|
| header comment | usage + one line per tool — keep it in sync |
| `VERSION`, `S` (state) | bump `VERSION` on every change (same version refuses to reinstall) |
| page context / transport | `getTtgpid`, `findGsh`, `apiError`, `send` (throws, fail closed), `fetchTables` |
| one section per tool | pure parsing → `plan*()` (read-only) → `apply*()` (write) → `undo*()` |
| UI | `TABS`, `CSS`, `buildUI`, `onAction`, building blocks, one `render<Tab>()` per tab, resolver modal |
| boot | `init()`, `window.__eduTools` console API (expose pure functions for tests) |

## Pattern every tool follows

1. **Input**: hidden `<input type=file id=…>` in `buildUI` + `bindFile` + `picker(id, label, chips)`.
   Loading a file parses it and immediately runs the read-only `plan*()`.
2. **plan\*()**: `S.busy = true` → `fetchTables(...)` → compute `{items, toUpdate|toCreate,
   issues[], info[]}` → `S.xPlan` → `render()`. Never writes. Every mismatch becomes a
   human-readable entry in `issues` (blocking) or `info` (review); nothing is dropped silently.
   Fail closed: partial data (e.g. one room of a row missing) → do not change that row, report it.
3. **apply\*()**: only from `onAction('confirm')` after `ask(kind, text)` (footer confirm with the
   document name). Download a `audit-*-before-*.json` backup → write in `CHUNK` (50) rows →
   re-fetch and verify each row → push to `S.audit` → keep `S.xBackup` for undo → re-plan.
4. **undo\*()**: confirm → restore from backup → verify. Refuse when the undo would cascade
   (e.g. removing subjects/rooms already used by lessons).
5. Register the confirm kind in the `run` map inside `onAction('confirm')`, the tab in `TABS`
   (with its `group`, one of `TAB_GROUPS`; use the existing tab groups and labels),
   its badge in `tabBadge`, its renderer in `render()`.

## UI conventions (operator asked for "functional but not cluttered")

- One tab per tool; tab shape: one-line `lede` → `picker` → `kpis([...])` → one **primary**
  button only when there is work (`done` text otherwise, never "Criar 0") → secondary actions as
  `links([...])`.
- Lists, warnings, previews go in `fold(title, count, fill)` (collapsed; hidden when 0). Group
  warning kinds with `warningsFold`. Tables: `table(head, rows, widths)` (ellipsis + title).
- Messages/confirmations only in the footer (`S.message`, `S.confirm`); never `alert/confirm/prompt`.
- Portuguese UI text, short. Amber = writes, blue = navigation/secondary, red link = undo.
- Persist operator choices that must survive reinjection in `localStorage` keyed by the
  **timetable name** (`S.docName`), wrapped in try/catch (see `manualMap`).

## Change checklist

1. `node --check src/edupage-tools.browser.js` and `node --test tests/work/` (the panel tests load the
   file in a vm with a fake EduPage accessor: `tests/work/panel-harness.mjs`; add a test for every
   plan/apply/undo bug fixed).
2. Bump `VERSION`; update the header comment and, if behavior changed, `docs/`.
3. Inject in the live tab, load the real CSVs with `--attach`, assert on `window.__eduTools.state`
   (plans, issues) — read-only. Compare with an independent computation (e.g. a quick Python
   pass over the CSV) when the logic is non-trivial.
4. Screenshot the tab (`--shot … --clip panel`) and look at it.
5. Writes: prove the payload on disposable rows (skill `edupage-browser` §4) before wiring it.
6. Leave the page clean: no pending `S.confirm`, no probe rows, no test entries in localStorage.
