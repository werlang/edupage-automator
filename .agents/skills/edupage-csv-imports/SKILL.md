---
name: edupage-csv-imports
description: Formats of the spreadsheets the operator exports (DISTRIBUIÇÃO DISCIPLINAS, Alocação Salas de Aula - Salas / - Disciplinas, Formulário de Preferências) and the naming/matching rules used to turn them into EduPage subjects, rooms, room priorities, relations and timeoff. Use when parsing a new CSV, changing a mapping, or diagnosing "not matched" reports.
---

# Operator spreadsheets → EduPage

Keep local Google Sheets/Forms exports in the ignored `csv/` directory. Use UTF-8 and preserve quoted fields with newlines. Parse
with a real CSV parser (`parseCsv` in the panel); columns are addressed **by letter** when the
operator specifies letters, and the header text is checked (mismatch → warning, not silence).

## DISTRIBUIÇÃO DISCIPLINAS - Planejamento (one file per course: ECA, FMC, INF, MCT, PED, TSI)

Header row = the one with "Disciplina" in column C (row 7). Columns: C disciplina, D anotação
("Turma conjunta ECA/TSI"), F turma/grupo, Q professor S1, V professor S2, AG total períodos
semanais, AJ duração EAD. Output JSON per row:
`{disciplina, turma, grupo?, professorS1, professorS2, totalPeriodosSemanais, duracaoEad, turmaConjunta?,
periodosPresenciais?, periodosSemiPresenciais?}`.

- `disciplina`: drop the "Matriz <n>/<ano> - " prefix only (names may contain " - ").
- `turma`/`grupo`: split "INF-1AM/G1"; `grupo` only when present. Course + year is enough
  ("ECA-5" → prefix ECA5, no warning); no year ("TSI--AN") → course-only prefix "TSI" (warned);
  no course → not created (warned).
- Numbers use decimal comma ("7,00"). `duracaoEad` = the value if it is an integer, else 0
  ("1,6", "8s" → 0). In TSI, AJ is a different column ("Semanas EAD") — warned.
- Semi-presential: D = "2 pres./1 semi-pres." → `periodosPresenciais: 2, periodosSemiPresenciais: 1`
  (only in FMC so far; "presencial/semipresencial" spellings too). A + B ≠ AG, or D marked while
  AJ (EAD) > 0 → warned (A is still used).
- Rows without disciplina are formula filler — skipped and counted.
- Joint classes: D = "Turma conjunta A/B" → bind rows of courses A and B with the same
  discipline name across files → one subject (needs both files in the same batch).
  No partner found (or inconsistent turmas) → warned and created as a single-course subject
  (own turma prefix, e.g. "ECA10 - Inteligência Artificial").

## Subjects created from it

- Name `"<CURSO><ANO> - <Disciplina>"` (turma "ECA-1AN" → prefix "ECA1", shift letters dropped;
  no year → `"TSI - Tópicos Especiais em IoT III"`, short `TSI-TEIIII`);
  joint: `"TSI1/ECA8 - Produção Textual"` (lower year first).
- Short `"<prefix>-<abbr>"`: initials of words; one word → first 3 letters; Roman numerals don't
  count as words and are appended; connectors (de, da, e, para, à…) ignored; acronyms kept
  ("TCC I" → TCCI); no accents. "Matemática II" → MatII, "Educação Física I" → EFI.
- Created with `constraints.distributionlevel = "off"`.
- Ties: when shorts collide, the new subjects (and existing ones whose short is still the
  tool-generated one) get more letters of the **same word position**, from the last position all
  names share back to the first, until unique: ECA3-ED ×2 → ECA3-EDif / ECA3-EDig;
  PED3-FEI ×2 → PED3-FuEI / PED3-FiEI. Hand-edited shorts are never renamed.

## Lessons (aulas) created from it — panel tab "Aulas"

- Semester from the document name ("Horarios 2027-1" → 1). Column **P** = "V" → offered in S1
  (teacher **Q**), **U** = "V" → offered in S2 (teacher **V**); both = whole year. Rows not
  offered in the semester are skipped and counted. (JSON field `oferta: ["S1","S2"]`.)
- Presential periods per (subject, group) = total (AG) − `duracaoEad`, or `periodosPresenciais`
  when D is "A pres./B semi-pres." (only presential periods enter the timetable; such rows are
  listed as info): 0 = 100% EAD → no lesson, listed as info; invalid → pendência.
  Rooms `[["*subject"]]`.
- Blocks (cards): default up to 3 periods = one block, more = half/half, larger first
  (4 → 2+2, 5 → 3+2, 6 → 3+3). "Blocos…" (modal) overrides per discipline × number of periods
  with any cut into blocks ≤ 6, saved in the manual map bucket `blocks` (key
  `matchKey(subject)|periods`; choosing the default deletes the entry). A lesson has one card
  length, so each block size is one lesson: 2+2 → 1 lesson `count 2, durationperiods 2`;
  3+2 → 2 lessons (3×1, 2×1). A block > 6 → pendência. Existing lessons with a different cut
  or load are listed under "Aulas existentes com blocos diferentes" with a tick per row and
  re-blocked only by "Ajustar" (`applyReblock`, same re-read/backup/verify/undo stack as the
  Horário anterior switch; "Desfazer trocas" is shown in both tabs). Pre-ticked: manual cuts, rows
  changed in this "Blocos…" opening (even back to the default), load changes (column D) — not the
  default cut, and not pairs the operator switched to the previous timetable. Not adjustable: a
  placed card, another row's lesson in the same subject × groups, mixed teachers/rooms/terms.
  Existing lessons are matched to an item by subject + groups,
  preferring lessons of the item's own teachers (separate lessons of one group keep their teacher).
- Class = turma ("INF-1AM"); turma without shift ("ECA-5") → the only "ECA-5<letters>" class.
  Ambiguous ("INF-3" → AM/AT) or without year ("TSI--AN", subject "TSI - …") → the operator picks
  in "Decidir…": one class, all candidates (one lesson each) or ignore; not created until picked.
  A picked class that already has the subject becomes a repeated-row case (next item). Grupo "G1" → group "Grupo 1"; none → "Turma completa".
- Several rows with the same discipline + turma/grupo are ambiguous (2 teachers together, or an
  unmarked G1/G2 split, or separate lessons): the operator decides per case in the "Decidir…"
  modal — one lesson with all teachers (default while undecided), "Dividir" (row i → Grupo i,
  only when the class has as many "Grupo N" groups as rows), or separate whole-class lessons.
  Decisions persist per timetable name (localStorage manual map, bucket `lessons`).
- Joint subject → one lesson with both classes and their entire-class groups.
- Teacher name not matched (e.g. "Substituto Docente Exemplo") → pendência, lesson not created;
  empty cell → lesson without teacher (warned). Existing lesson with the same subject + groups →
  not created, differences only reported.

## Alocação Salas de Aula

- **Salas**: Bloco, Sala, Abreviação, …, Observações. Room name `"<Bloco> - <Sala>"`, short =
  Abreviação. Rows whose Observações start with "Agrega" are **aggregations**, not rooms:
  "Agrega salas 1, 2, 3" → rooms of that block named "Sala…" with trailing number 1,2,3;
  "Labs …" → "Laboratório…"; uppercase words ("CAD") match the abbreviation; no block = any block.
  "Qualquer Sala" (13 common rooms) is the default for subjects without a row.
- **Disciplinas**: Disciplina, Curso, Sem / Ano, Salas Preferenciais (→ Optimal), Salas Viáveis
  (→ Normal), simultâneas ignored. Subject = `"<Curso><Ano> - <Disciplina>"`.
  A joint subject ("MCT4/INF4 - Geografia II") has no row of its own: it takes the rows of its
  course parts ("MCT4 - Geografia II", "INF4 - Geografia II"), Optimal = union of the parts'
  Optimal, Normal = union of their Normal minus Optimal; any unresolved room → not changed.
  Only subjects with no row at all (and no joint parts) get "Qualquer Sala".
- **Simultâneas** ("Salas Preferenciais/Viáveis (Simultânea)"): a second room the lesson needs at
  the same time — it cannot live on the subject. Panel tab "Aulas" sets the lesson pool to
  `[["*subject"], [optimal…, "*normal", normal…]]` (new lessons on creation; existing lessons via
  "Gravar sala simultânea", only adding/updating, never removing a slot). Joint subjects take the
  union of their parts; an unresolved room (e.g. "Metr") → no slot for that subject (resolve it in
  "Salas × Disc." → Resolver, the manual room map is shared).

## Formulário de Preferências

Mapping in `docs/teacher-preferences.md`: D rule; E/H preparation days → "Preparação X OU Y"
relations; I/J Regra 2 extras; M/N/O Regra 3 shifts → `teachers.timeoff` (Wednesday T5–T6 always stays free: Reunião Docente); R Capacitação
preparation; "Garantia de 1 dia Livre" is not managed (G/L/Q "abdicar" has no effect). A teacher in EduPage with no answer counts as
Regra Geral 1 + "Preparação Segunda OU Sexta". F/K/P (reunião de quarta conta como presencial,
per rule): every teacher is in the "Reunião Docente" lesson by default; only an explicit "Não"
removes them (tab Reuniões).

## Matching names (never exact-only, never fuzzy-auto)

- `matchKey`: lowercase, no accents, no punctuation (`,` `_` `:` `-`), no connectors; Roman
  numerals kept. Accept only a **unique** hit.
- Similarity (bigram Dice ≥ 0.75, same prefix) = **suggestion only**, shown to the operator
  (resolver modal); manual choices persist per timetable name.
- Teachers: same name → contained name with same first name → first+last name → e-mail local
  part = two of the teacher's names (`docenteexemplo@` = "Docente Exemplo"). Non-exact matches
  are listed for review; no match → inconsistency (e.g. teacher not registered in EduPage —
  teachers are created in the EduPage admin, never via API).

## Horário anterior (aSc XML) — panel tab "Anterior"

Export from aSc/EduPage: Arquivo → Exportar → "aSc Timetables 2012 XML" (store the export locally under `csv/`). One `<tag a="…"/>` per row; read `subject`, `class`, `group`, `teacher`, `lesson`
(`periodspercard`, `periodsperweek`; cards = week ÷ card, a remainder is one shorter card).

- Compared per subject × groups (labels "ECA-1AN", "ECA-1AN/G1") with the **lessons of the open
  document** (not the CSV plan). Subject key = sorted joint prefixes + `matchKey(discipline)`
  (case, accents, punctuation, connectors and joint order ignored); unique hit only.
- Kinds: same · blocks differ (same subject, groups and periods) · load differs · name differs
  (grafia, ordem da conjunta, conjunta separada "INF4/MCT4 - X" → "INF4 - X" + "MCT4 - X",
  nome parecido ≥ 0.8 = suggestion, not compared) · turma differs · absent · "… EAD"/"… Assíncrono"
  parts · no class (atendimento, reuniões) · only in this document.
- "blocks differ" and "load differs" can switch: per row Manter/Antiga in the comparison overlay
  ("Antiga" on a load row writes the old load *and* blocks — more or fewer cards; Criar aulas
  lists that pair as "anterior" and does not pre-tick it in "Ajustar"). Switch =
  reuse lessons largest first (`update durationperiods/count`), add copies of the first lesson for
  extra sizes, remove surplus lessons. Never switched: a pair with a placed card, or whose lessons
  differ in teachers, classes, groups, rooms or term/week/day fields.
- Apply re-reads the pairs first and writes nothing if any lesson changed since "Comparar".
  Backup download, then the backup records added/removed ids **per chunk** (a failure part-way
  is still undoable). Verify re-reads every lesson of the subject × groups (stray lessons fail it)
  and checks term/week/day fields of added lessons. Audit keeps before/after rows and ids.
- Undo records (`S.prevBackups`, newest last) are saved in localStorage per timetable name after
  every chunk, merged across tabs, so a reload (e.g. after "documento fechado") keeps them; a
  failed save switches the message to "NÃO recarregue". Undo is newest first, idempotent (rebuilt
  from the progress record; re-added ids are mapped, also in older records of the same pair) and
  re-reads the pairs first: a placed card or lessons the record does not expect → no writes.
- Ids returned beyond the rows sent are kept as `orphans` (undo removes them); the switch stops.
- A failed switch blocks new switches until it is undone. If the undo can never match (lessons
  changed by hand), fix it in EduPage from the downloaded backup and "Descartar registro"
  (confirmed, audited).
- Switching does not change Aulas → Blocos… (the cut there is per discipline, not per group).
- "Não estão neste horário" (no lesson of that subject here) can be **added**: checkbox per row in
  the overlay, on rows that resolve exactly — subject by key among *all* subjects (a missing one is
  created with the XML name and short, no distribution; a short owned by another subject blocks
  the row), each label → class short + group (`findGroup`), each XML teacher by full name
  (`matchTeacher`), then unique short. Lessons get the old blocks and no room. Same pattern as the
  switch: re-read first (subject now has lessons / was created by hand → no writes), backup,
  progress per chunk, verify, audit; the record (`kind: 'add'`, `createdSubjects`) is in the same
  undo stack. Undo removes the lessons, then the created subjects that no other lesson uses.
