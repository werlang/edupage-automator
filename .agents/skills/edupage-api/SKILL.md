---
name: edupage-api
description: Wire protocol and proven write semantics of the EduPage ttdoc accessor (fetch/add/update/remove on subjects, teachers, classes, classrooms, groups, lessons, cards, cardrelationships) and the rules that keep writes safe. Use before building or changing any payload, resolver or executor that touches EduPage data.
---

# EduPage accessor — what is proven

Authoritative: `docs/api-behavior.md` (✅ proven / ⚠️ dangerous / ❔ unknown). See also `docs/edupage-api.md` and `docs/registry-operations.md`.

## Envelope

`POST /timetable/app/server/ttdoc.js?__func=ttuidocDBIAccessor`
`{"__args":[null,<ttgpid:number>,<desc>],"__gsh":"<hex>"}` — from inside the page (skill
`edupage-browser`). Error = `{"e":"Error: <code>","em":"undefined"}` → read `e`.

| op | desc | returns |
|---|---|---|
| fetch | `{op:"fetch", needed_part:{table:[fields]}, needed_combos:{table:[fields]}}` | `r.tables[]` with `data_rows`, `cdefs`, `combos` |
| add | `{op:"add", data:{table, rows:[{…}]}}` | `r.data` = new ids in row order |
| update | `{op:"update", data:{table, rows:[{id, …only changed fields}]}}` | nothing useful |
| remove | `{op:"remove", data:{table, ids:[…]}}` | nothing useful |

There is **no** `op:"delete"` (rejected with `Error: 7650338916`).

## Semantics you can rely on

- `update` is a **field merge** on every table tested (subjects, cards, lessons, teachers,
  cardrelationships); nested `constraints` merges per key. Arrays are replaced whole.
- `add lessons` auto-creates `count` unplaced cards; `lessons.count` owns the number of cards.
  Remove one slot = unplace (or remove) the card **then** `count - 1`.
- Rooms: writable pool is `lessons.metaclassroomidss` / `subjects.metaclassroomids`
  (`[...Optimal, "*normal", ...Normal]`); `cards.classroomids` must be inside the pool.
- `add classes` creates 5 groups + 3 divisions. Removed ids are never reused.
- `timeoff` / `positions`: `[[["…19 chars per weekday…"]]]`, char i = period number i
  (1–6 manhã, 7–12 tarde, 13–18 noite; 0 unused), `1` free / `0` blocked.
- The **ttgpid changes** when the document is reopened; key data by names (timetable name,
  subject name, relation note), not by ttgpid.

## Dangerous (the server will not protect you)

- `update lessons {teacherids:[only unknown ids]}` or `{subjectid: unknown}` → **deletes the lesson**.
- `remove subjects`/`remove classes` → deletes every lesson (and card) that uses them.
- Unknown ids dropped silently; bad `days` coerced to Monday; out-of-pool room stored as `""`;
  cross-class group accepted; no clash detection.

## Rules for every write (AGENTS.md §2)

1. Plan from a fresh fetch; validate every id exists and every bitmask matches `^[01]{5}$` /
   19-char strings **before** sending.
2. Show the operator the exact diff and the target document name; write only after approval.
3. Back up the before-state of every touched row (download JSON).
4. Write in chunks (≤ 50 rows), stop on the first error (`5096273150` closed document,
   `2500673596` session) — no blind retries.
5. Re-fetch and compare every intended field; report per-row verify; keep an undo.
6. New behavior? Prove it on disposable rows first and add it to `docs/api-behavior.md`.

## Tables used so far

`subjects(name, short, constraints{distributionlevel}, metaclassroomids, timeoff, …)`,
`teachers(firstname, lastname, name, short, timeoff, edupageid — never create teachers via API)`,
`classes`, `groups`, `divisions`, `classrooms`, `lessons`, `cards`, `periods`, `daysdefs`,
`weeksdefs`, `termsdefs`, `cardrelationships(typ, importance, note, teacherids, classids,
subjectids, classroomids, param1, param2, applyto, positions)`; mainDBI
(`/rpr/server/maindbi.js?__func=mainDBIAccessor`, `__args[1]` = school year) has `tt_docs`,
`timetables`.
