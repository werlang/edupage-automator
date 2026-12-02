# EduPage timetable API

See [confirmed write behavior](api-behavior.md) and [registry operations](registry-operations.md) for verification notes. The examples use fictional identifiers and omit session values.

## Endpoint and envelope

- Base: `https://<school>.edupage.org`
- Accessor: `POST /timetable/app/server/ttdoc.js?__func=ttuidocDBIAccessor`,
  `Content-Type: application/json; charset=UTF-8`
- Envelope: `{"__args":[null,<ttgpid>,{"op":"fetch|add|update|remove",...}],"__gsh":"<hex>"}`
- Auth: cookies `PHPSESSID`, `ASC` (plus `egdid`, `edusrs`, `erfp`, `hsid`) and body `__gsh`.
  In-page MCP inherits the cookies; `__gsh` via window/script scan.
- `ttgpid` identifies the open editor document and is returned in `r.dbid`. It can change when a document is reopened. Read it from the current page. If the document was closed, stop and reopen it before preparing a new preview.

## Two classes of tables

| Class | Examples | Writes return | `ce` channel on write |
| --- | --- | --- | --- |
| content | `lessons`, `cards` | `add`: `r.data: [ids]`; `update`/`remove`: no `data`; `r.tables: []` always | `dbi:tt_docs`, `ttdoc:<ttgpid>`, `ttdocs` |
| registry | `subjects`, `teachers`, `classes`, `classrooms`, `groups` | same | same |

Cache-event counters can vary across requests. They do not establish whether data is shared across documents or verify field updates.

## Response envelopes

Fetch:

```json
{"r":{"type":"ttuidocdbi","dbid":"1001",
  "tables":[{"id":"subjects","cdefs":[],"data_rows":[],"data_columns":[]}]},
 "changeEvents":{"ttdoc:1001":101,"dbi:timetables":102,"ttonline_logo":103}}
```

Write (`add subjects`, illustrative):

```json
{"r":{"type":"ttuidocdbi","dbid":"1001","tables":[],"data":["*567"]},
 "ce":{"dbi:tt_docs":104,"ttdoc:1001":101,"ttdocs":105}}
```

- `r.data`: server-assigned ids for `add`, in row order. Absent on `update`/`remove`.
- Errors: `{"e":"Error: <code>","em":"undefined"}` — read the code from `e`, not `em`/`en`.
- `r.tables`: **not guaranteed on writes**. Never infer success or failure from it.
- `ce` / `changeEvents`: opaque cache-invalidation counters. Liveness signal only —
  it did not change for a write that changed data, so it cannot verify a field update.

## `cdefs` is the authoritative row shape

Every fetched table returns `cdefs`: writable columns with types (`string`, `int`, `time`,
`color`, `checkbox`, `tableid`, `tableids`, `tableidss`, `stringarray`, `intarray`,
`subarray`, `subobject`, `enum`, …), plus `combos` for enum suggestions.
`id` never appears in `cdefs`; it is server-assigned.

Read `cdefs` from the target document when building rows. Fields outside `cdefs` are accepted
and silently discarded.

## Write semantics (observed)

- Omitted fields are defaulted by the server (`color`, `timeoff`, `constraints`,
  `contract_weight`, `temporary`, `seminargroups`, `edupageid: ""`).
- Unknown fields are **silently dropped**, not rejected. A typo yields a successful
  partial write.
- `update` is a field-level **merge** on every table probed; array fields are replaced whole.
- Invalid ids/values are not rejected: they are dropped, coerced, or — for
  `lessons.teacherids`/`subjectid` with only unknown ids — **delete the lesson**.
  See `docs/api-behavior.md` §6.
- No uniqueness validation on `subjects.short`.
- API-created rows carry `edupageid: ""`; synced rows carry a value such as `-100`.
- Therefore: after every write, re-fetch and diff **every field you intended to set**.
  An OK response is not proof.

## Tables and mutation ownership

- `teachers(id,firstname,lastname,name,short,color,timeoff,constraints,customfields,edupageid,classids,bell)`
- `subjects(id,name,short,color,picture_url,constraints,timeoff,customfields,contract_weight,temporary,temporary_key,edupageid,seminargroups)`
- `classes(id,name,short,teacherid,teacherids,classroomids,classroomid,bell,color,constraints,timeoff,customfields,printsubjectpictures,edupageid)`
- `classrooms(id,name,short,buildingid,sharedroom,needssupervision,bell,color,constraints,nearbyclassroomids,timeoff,customfields,classids)`
- `groups(id,name,classid,entireclass,ascttdivision,okgroup,color)`
- `divisions(id,classid,ascttdivision,groupids)` — derived from class + groups
- `lessons(id,subjectid,teacherids,groupids,classids,count,durationperiods,classroomidss,termsdefid,weeksdefid,daysdefid,terms,seminargroup,bell,groupnames,metaclassroomidss_expanded,classdata)`
- `cards(id,lessonid,locked,period,days,weeks,classroomids)`
- `periods(id,name,short,starttime,endtime,...)`
- `daysdefs(id,short,vals,typ)`, `weeksdefs`, `termsdefs`

Mutation ownership:

| Change | Table.field |
| --- | --- |
| professor replace/add/remove | `lessons.teacherids` |
| group assign/change | `lessons.groupids` |
| duration split root | `lessons.durationperiods` |
| day/time move | `cards.days` + `cards.period` |
| classroom change/add/remove | `cards.classroomids` (room must be in `lessons.metaclassroomidss`) |
| card removal/cancel | unplace the card (`period/days/weeks ""`) or `remove cards`, **then** `lessons.count - 1` |
| whole lesson removal | `lessons` (`op:remove`, `data.ids`) — cards go with it |
| split child | `op:add` `lessons` (cards are auto-created from `count`) |

`lessons.metaclassroomidss` is the writable room pool (room ids or tokens like `*teacher`,
`*subject`); `lessons.classroomidss` is its derived expansion and is read-only.
Assignments live on `cards.classroomids`; a room outside the pool is stored as `""`.

## Periods and bitmasks

- Days: `SEG 10000, TER 01000, QUA 00100, QUI 00010, SEX 00001`.
- Read `daysdefs`, `weeksdefs` and `termsdefs` from the timetable when needed. Their identifiers are document-specific.
- Use `periods.period` for the number and `starttime`/`endtime` for wall-clock matching. A grid may use labels such as M1, T1 and N0.

- Multi-period lesson: `durationperiods = N`, card `period` = **first** period.
  `19:00-22:15` → `durationperiods 4`, `period "14"`, covers `14..17`.

## Proven operations (details: `docs/api-behavior.md`)

- `fetch` — all tables above, including `cdefs`/`combos`.
- `add lessons` (auto-creates `count` unplaced cards), `add cards`.
- `update lessons` partial (`teacherids`, `groupids`, `durationperiods`, `count`, `metaclassroomidss`).
- `update cards` partial (`period`, `days`, `classroomids`), multi-row.
- `remove` on `lessons`, `cards`, `subjects`, `classes`, `classrooms` (with the cascades listed there).
- `add` / `update` on `subjects`, `add` on `classrooms` and `classes` (class add cascades groups + divisions).

## Unproven operations

- Provisioning or removing a teacher account through this accessor.
- Whether registry tables are document-scoped or school-wide.
- Whether the editor's "Salvar" is needed for changes to reach the published timetable.

## Errors

| Code | Meaning | Recovery |
| --- | --- | --- |
| `5096273150` | `Document was closed` | reopen the target document and rebuild the preview |
| `7650338916` | malformed descriptor (seen for `op:"delete"` + `rows`) | fix the payload; use `op:"remove"` + `ids` |
| `2500673596` | `Reload` / session error | re-auth, new `__gsh` |
| `401/403` | missing/invalid cookies | re-open the timetable page |
| *(none)* | unknown field, unknown id, bad bitmask, room outside pool | **not reported** — and may delete or corrupt rows; validate before, verify after |
