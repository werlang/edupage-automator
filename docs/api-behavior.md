# EduPage API — confirmed behavior

Observed behavior of the timetable accessor. The examples below use illustrative identifiers and omit session values.

Legend: ✅ proven by a probe in this run · ⚠️ proven and dangerous · ❔ not proven.

## 1. Envelope and responses

| | Behavior | |
| --- | --- | --- |
| Envelope | `POST /timetable/app/server/ttdoc.js?__func=ttuidocDBIAccessor`, body `{"__args":[null,<ttgpid:number>,<desc>],"__gsh":"<hex>"}` | ✅ |
| Ops | `fetch`, `add`, `update`, `remove`. **There is no `delete`.** | ✅ |
| `add` response | `{"r":{"type":"ttuidocdbi","dbid":"<ttgpid>","tables":[],"data":[ids…]},"ce":{…}}` — ids in request-row order | ✅ |
| `update` / `remove` response | `{"r":{"type":"ttuidocdbi","tables":[]},"ce":{…}}` — no `data`, no echo of rows (content tables included) | ✅ |
| Error response | `{"e":"Error: <code>","em":"undefined"}` — the code lives in `e`; `em` is often the literal string `"undefined"` | ✅ |
| `ce` counters | Every successful write (registry **and** content) bumped `dbi:tt_docs`, `ttdoc:<ttgpid>` and `ttdocs` by 1 | ✅ |
| Silent success | Writes that the server ignores, coerces, or turns into a delete still return the normal success envelope. **Success envelope ≠ intended state.** | ⚠️ |

Consequence for the executor: verify every write by re-fetching the touched rows and
diffing every intended field. Never infer anything from `r.tables`, `ce`, or the absence of `e`.

## 2. Delete = `op:"remove"` with `data.ids`

```json
{"op":"remove","data":{"table":"subjects","ids":["*568"]}}
```

- Shape taken from the EduPage client itself (`ClientDBIBackend.removeRows` →
  `accessor({op:"remove",data:{table,ids},log_module})`). ✅
- `{"op":"delete","data":{"table":…,"rows":[{"id":…}]}}` is rejected with
  `{"e":"Error: 7650338916"}`. ✅
- Multi-id remove works (`ids:["*571","*572","*573","*574"]`). ✅
- Removed ids are **not reused** (after removing `*567/*568` the next add got `*569`). ✅
- Removing a non-existent id: ❔ (not probed).

## 3. `update` is a field-level merge

Sending `{id, <subset of fields>}` changes only those fields; everything else is kept.

| Table | Fields sent alone | Result |
| --- | --- | --- |
| `subjects` | `name` | merge (the EduPage UI itself sends `{id,name}`) ✅ |
| `cards` | `classroomids` / `days` / `period` | merge, other fields kept ✅ |
| `lessons` | `groupids` / `durationperiods` / `teacherids` / `count` / `metaclassroomidss` | merge ✅ |

Array fields (`teacherids`, `groupids`, `classroomids`) are **replaced as a whole** by the
sent array: `[*101] → [*101,*102]` (add), `→ [*1]` (replace), `→ []` (remove all). ✅
Multi-row `update` (several cards in one `rows[]`) works. ✅

## 4. Lessons and cards

- `add lessons` returns only the lesson id. The server **auto-creates `count` cards**,
  unplaced (`period:""`, `days:""`, `weeks:""`, `classroomids:[]`). Find them by re-fetching
  `cards` filtered on `lessonid`. ✅
- Place a card: `update cards {id, period, days, weeks:"1"}`. ✅
- Move a card: `update cards {id, days}` and/or `{id, period}` (partial is fine). ✅
- `durationperiods` change does not touch cards. ✅
- **`lessons.count` is the source of truth for how many cards exist.** ✅
  - `count` up → server adds unplaced cards.
  - `count` down → server removes **unplaced cards first**; when all are placed it removed
    an arbitrary placed card (the first one, not the last).
  - `remove cards` on a single card → server immediately re-creates an unplaced card to keep
    `count` (new id).
  - `add cards` while an unplaced card exists → the unplaced card is consumed (count kept).
  - `count: 0` is ignored (stays 1).
- **To delete one specific slot** (both recipes proven ✅):
  1. `update cards {id:X, period:"", days:"", weeks:""}` then `update lessons {id, count: count-1}`; or
  2. `remove cards [X]` then `update lessons {id, count: count-1}` (removes the re-created unplaced card).
- To delete a whole lesson: `remove lessons [id]` → its cards are removed too (no orphans). ✅
- Split child (Grupo 1 / Grupo 2): `add lessons` with the other `groupids` → own lesson +
  auto card. ✅
- `add lessons` defaults (observed in a disposable timetable): `termsdefid "*5"` (Todo o ano), `weeksdefid "*3"` (Todas as semanas),
  `daysdefid "*6"` (Qualquer dia), `capacity "*"`, `seminargroup null`. ✅
- Without `metaclassroomidss` the lesson has **no rooms** (`[]`). `metaclassroomidss: [["*subject"]]`
  makes it use the subject's `metaclassroomids` (expanded in `classroomidss`). ✅
- Joint lesson: `classids: [A, B]`, `groupids: [entire(A), entire(B)]` → one lesson, one card. ✅
  Several `teacherids` (co-teaching) are stored as sent. ✅
- Simultaneous rooms: `metaclassroomidss: [["*subject"], [r3, "*normal", r4]]` is stored as sent
  (priority marker inside the slot); `classroomidss` expands each slot; the card gets one
  `classroomids` entry per slot (`["", ""]`), and placing it with one room per slot
  (`[r1, r4]`) is accepted. `update lessons {id, metaclassroomidss}` replaces the pool. ✅
  (proven 2026-11-14, disposable rows, counts restored)
- Lesson **without class**: `classids: []`, `groupids: []` is accepted (meeting lessons). Its card
  can be placed and locked: `update cards {id, period:"11", days:"00100", weeks:"1",
  classroomids:[room], locked:true}` → stored as sent; a later `update lessons {teacherids}` keeps
  the card placed and locked. ✅ (proven 2026-11-14, disposable rows, counts restored)
- `periodsperweek` / `periodspercard` are derived (`count × durationperiods`, `durationperiods`).
  **Never write `periodsperweek`**: writing `2.5` changed `count` 1 → 3. ⚠️
- **No conflict check**: two lessons of the same class (entire class vs Grupo 1, or all
  three) placed in the same day/period are all accepted. The executor must detect clashes
  itself. ✅

### Atendimentos no painel

O importador legado criou aulas de um período na turma **Atendimentos**, com o grupo
**Turma completa** e, frequentemente, vários professores no mesmo cartão. A aba **Aulas → Atendimentos**
reconhece esses cartões pela disciplina e pelo professor. Ela cria os novos cartões por professor,
sem turma ou grupo, com `metaclassroomidss: [["*teacher"]]`, sem sala fixa, na semana `"1"`
e com `locked: false`. A prévia sinaliza colisões com aulas, horários bloqueados
no tempo livre do professor e cartões de atendimento sem alocação.

Na seleção manual, escolher o professor marca na grade os horários de atendimento que ele já
tem no horário aberto. Ao aplicar, a grade vira o estado desejado: períodos marcados são criados
e desmarcados são removidos. Num cartão compartilhado, o painel retira apenas o professor; quando
ele é o último, remove a aula e seus cartões. Cartões que misturam períodos marcados e desmarcados
(ou usam semanas específicas) não são divididos: ficam como pendência para ajuste manual. O
desfazer restaura tanto as aulas criadas quanto as removidas.

A confirmação relê os dados e compara as operações antes de escrever. O painel grava
em lotes, verifica as aulas e os cartões e oferece desfazer o último lote na sessão,
removendo apenas registros criados por ele que ainda correspondem ao backup.
O fluxo de gravação foi exercitado com o simulador do accessor em `tests/work/`.

## 5. Classrooms

- The writable room pool is `lessons.metaclassroomidss` (array of slots, each an array of
  room ids or tokens such as `*teacher`, `*subject`). `lessons.classroomidss` is **derived**
  (expanded) and writes to it are ignored. ✅
- `cards.classroomids` is accepted **only for rooms inside the lesson's pool**. ✅
  - In-pool room → stored. Partial `{id, classroomids}` works.
  - Out-of-pool room → stored as `[""]` (assignment silently lost). ⚠️
  - Pool `[]` (e.g. `[["*teacher"]]` with no teacher room) → every room assignment is
    silently dropped to `[]`. ⚠️
  - Card `classroomids` has one entry per pool slot; an unassigned slot is `""`.
- Changing a room therefore needs: target room ∈ pool (else first
  `update lessons {id, metaclassroomidss}`), then `update cards {id, classroomids}`, then verify.
- `remove classrooms` on an assigned room → room is removed from the pool and from the
  card; lesson and card survive. ✅

## 6. Invalid ids — the dangerous part

| Sent | Result | |
| --- | --- | --- |
| `update lessons {teacherids:["*99999"]}` (only unknown ids) | **lesson and its cards deleted** (reproduced twice) | ⚠️ |
| `update lessons {subjectid:"*99999"}` | **lesson and its cards deleted** | ⚠️ |
| `update lessons {teacherids:["*101","*99999"]}` | unknown id silently dropped → `["*101"]` | ⚠️ |
| `update lessons {groupids:["*99999"]}` | ignored, groups kept | ✅ |
| `update lessons {groupids:["*201"]}` (group of another class) | stored as `["*201","<own entire-class group>"]` — cross-class group accepted | ⚠️ |
| `update cards {id:"*999999", …}` | silently ignored | ✅ |
| `update cards {days:"XYZ"}` | coerced to `"10000"` (Monday) | ⚠️ |

Executor rule: **validate every id against a fresh fetch and every bitmask against
`^[01]{5}$` before sending.** The server will not protect the data.

## 7. Registry tables

| Operation | Behavior | |
| --- | --- | --- |
| `add subjects {name, short}` | id in `r.data`; server fills `color`, `timeoff [[["1"]]]`, `constraints`, `contract_weight 1`, `edupageid ""` … | ✅ |
| Duplicate `subjects.short` | accepted — `short` is not a key | ✅ |
| `update subjects {id, constraints:{distributionlevel:"off"}}` | **nested merge**: only that key of the `constraints` subobject changes, the other 6 keys are kept. Captured from the EduPage UI ("Distribuição de cartões pela semana" → off, 48 rows in one request) and reproduced by API on 2026-11-13. Known values: `"strict"` (server default on add), `"off"` | ✅ |
| Multi-row `add` | ids returned in row order | ✅ |
| `add classrooms {name, short}` | defaults `classids []`, `edupageid ""`, `constraints {maxcardspos:1,maxstudentspos:null}`, `timeoff [[["1"]]]` | ✅ |
| `add classes {name, short}` | **cascade**: server creates 5 groups (`Turma completa` entire; `Grupo 1/2` division `1`; `Alunos/Alunas` division `2`) and 3 divisions (`<id>:`, `<id>:1`, `<id>:2`) | ✅ |
| `remove classes` | removes its groups/divisions **and every lesson (and card) of that class** | ⚠️ |
| `remove subjects` while lessons use it | **removes those lessons and cards** | ⚠️ |
| `remove classrooms` while assigned | removes the room from pools/cards only | ✅ |
| `update teachers {id, timeoff}` | **merge**: only `timeoff` changed, all other fields identical; multi-row (25 rows) works. Verified with a batch update | ✅ |
| `add/remove teachers` | not probed on purpose (no EduPage identity, school-scoped risk) | ❔ |

## 7b. Card relationships ("Relações entre cartões")

The following operations were observed on a disposable `cardrelationships` row:

- Fields (`cdefs`): `typ` (combo, e.g. `a_0` "Máximo de dias por semana", `n_4` "Distribuição de
  cartões pela semana"; 104 values, read them with `needed_combos:{cardrelationships:["typ"]}` —
  each `a_*` option lists the params it uses in `data.fields`), `importance`
  (`low|normal|high|strict|optimize|default`), `note`, `subjectids`, `classids`, `teacherids`,
  `classroomids`, `param1`, `param2` (int), `applyto` (intcombo: 0 selected teachers, 1 classes,
  2 global, 14 lessons, …), `positions` (one timeoff-style grid per block, `[[["1111…"]], …]`).
- `add` returns the id in `r.data`; `update` is a field-level merge (`note` alone changed only
  `note`; `param1` + `positions` changed only those); `remove` with `data.ids` works. ✅
- Real rows store "nobody selected" as `[""]` in `teacherids`/`classids`/`subjectids`.
- `disabled` (checkbox, not returned unless requested) switches a relation off/on.
  `update {id, disabled:true|false}` changes only that field (proven 2026-11-13 on a disposable
  row). New relations start with `disabled:false`. ✅

## 8. `timeoff` format (teachers, subjects, classrooms)

`timeoff` is `[[[<day string>, …]]]`: one string per day (Mon → Fri), one char per period
slot (19 chars here for 18 periods), `1` = available, `0` = blocked. The editor's `timeoff_get` and `timeoff_compress` (inspected in the logged-in editor's
`bundle_subst.min.js`) use the last value for missing trailing terms, weeks, days and periods.
For example, one day string applies to every weekday and `[[["1"]]]` means available
everywhere. The editor also displays `?`, `O` and `D` as distinct availability states.
To make a row fully available send `{"id":…,"timeoff":[[["1"]]]}`. ✅

## 9. Still unknown

- Whether the registry is shared across timetable documents.
  Cache counters do not establish database scope.
- Whether the editor's "Salvar" (globals `modified: true`) is required for changes to reach
  the published timetable, and whether API writes are visible to other editors before it.
- Teacher conflicts (a real teacher double-booked) — expected to be accepted like class
  conflicts, not probed to avoid touching real timetables.
- `remove` of a non-existent id; partial failure of a multi-row `add`/`update`.
- Error codes other than `7650338916` (bad op shape) and `5096273150` (closed document).
