# Proposal schema

Design contract for normalizing a TrocaAula email or proposal API payload. See [the JSON Schema](../src/proposal.schema.json) and the [integration roadmap](gaps.md). All example values are fictional.

## TrocaAula change model

In TrocaAula (`api/helpers/changes-manager.js`, `api/model/card.js`), a proposal (`Proposta de Mudança no Horário`) is a `modifiedCards[]` array where each modified card carries its pre-change `originalState`. Diffs are computed per card across four dimensions, plus removal and splits:

| `entry.kind` / `change.type` | Meaning | Email rendering (`proposal-email-changes.mjml`) |
| --- | --- | --- |
| `modified` + `professor` | Replace, add, or remove professors (`removed[]` / `added[]`). | `Professores:` with `- Name` / `+ Name` |
| `modified` + `classroom` | Change, add, or remove classrooms (`removed[]` / `added[]`). | `Salas:` with `- Room` / `+ Room` |
| `modified` + `time` | Move day and/or start/end time (`from` -> `to` slot). A swap of two lessons appears as two independent `time` entries. | `Horario:` with `- Dia HH:MM - HH:MM` / `+ Dia HH:MM - HH:MM` |
| `modified` + `group` | Change group (`null` <-> `Grupo 1` / `Grupo 2`). | `Grupo:` with `- old` / `+ new` |
| `removed` | Card cancelled / moved to clipboard (`removed: true`). | Inline `Horario:`, `Professores:`, `Salas:` with no `-/+` lines |
| `split-root` + `time-split` | Duration split root (duration > 1 split into multiple parts); root keeps first part. | `Horario:` with `- Dia HH:MM - HH:MM (Split)` and `+` parts |
| `split-child` + `time-add` | New sibling card created by a duration split or a `Grupo 1`/`Grupo 2` split (`isNew: true`, `parentCardId`). | `Horario:` with `+ Dia HH:MM - HH:MM` (or normal diffs for grouped split) |
| `snapshot` | Card without `originalState` ("Sem historico de alteracao. Estado atual:"). **Blocks auto-execution.** | Inline current state only |

A single `modified` entry may combine any subset of `time`, `professor`, `classroom`, and `group` in `changes[]`.

Not supported by TrocaAula: subject change, class/turma change, standalone lesson creation (only split children), or date-range/temporary overrides (changes apply to the regular weekly timetable; `proposalDate` only records the week TrocaAula validated against).

## Envelope

The envelope includes the source, requester's identifier, status and at least one entry. An example requester address is `coordenacao@example.test`. Refer to the [complete fictional proposal](../src/example-proposal.json) for a valid envelope.

- `source`: `"email"` or `"trocaaula-api"`.
- `reviewFlow`: `"professor"` (all involved teachers accepted), `"coordinator_approver"` (teachers + coordinator, e.g. for splits), or `"coordinator_bypass"` (`Aceitação automática sem revisão`).

## Entry examples

Professor + classroom + time move on one card:

```json
{
  "kind": "modified",
  "subject": "DEM2 - Disciplina Exemplo",
  "subjectCode": "DEM2",
  "class": "DEM-2AN",
  "group": null,
  "original": {
    "slot": { "day": "QUA", "start": "19:00", "end": "22:15" },
    "professors": ["Docente A"],
    "classrooms": ["Lab 1"]
  },
  "changes": [
    { "type": "time", "from": { "day": "QUA", "start": "19:00", "end": "22:15" }, "to": { "day": "QUI", "start": "19:00", "end": "22:15" } },
    { "type": "professor", "removed": ["Docente A"], "added": ["Docente B"] },
    { "type": "classroom", "removed": ["Lab 1"], "added": ["Sala 204"] }
  ]
}
```

- `original.slot` is always the **pre-change** day and time (used to locate the existing EduPage card). In TrocaAula emails, the top `Horário:` line always shows this pre-change slot.
- `day`: one of `SEG TER QUA QUI SEX`.
- `start` / `end`: `HH:MM` wall-clock. Executor maps to `period(s)` via `periods.starttime/endtime`.
- `group`: `null` or `"Grupo 1"` / `"Grupo 2"` (e.g. `DEM-1AM - Grupo 1` splits into `class: "DEM-1AM"`, `group: "Grupo 1"`).

See [the complete fictional JSON example](../src/example-proposal.json) for the cases above.

## Operations output (resolver result, needs approval)

Each entry resolves to one or more EduPage table mutations (`lessons` and/or `cards`):

```json
{
  "entryIndex": 0,
  "kind": "modified",
  "lessonId": "*142",
  "cardIds": ["*cardX"],
  "lessonPatch": {
    "before": { "teacherids": ["*12"], "groupids": [] },
    "after": { "teacherids": ["*34"], "groupids": [] }
  },
  "cardPatches": [
    {
      "cardId": "*cardX",
      "before": { "period": "13", "days": "00100", "classroomids": ["*r1"] },
      "after": { "period": "13", "days": "00010", "classroomids": ["*r2"] }
    }
  ],
  "confidence": "high|medium|low",
  "notes": "multi-period 19:00-22:15 spans N1-N4",
  "missing": []
}
```

`confidence=low`, `kind=snapshot`, or non-empty `missing` blocks execution. Structural changes (`removed`, `split-root`, `split-child`) need dedicated resolver and executor handling. See [write behavior](api-behavior.md) for the supported API operations.
