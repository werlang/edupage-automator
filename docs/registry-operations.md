# EduPage registry operations

The registry contains the subjects, classrooms, teachers, classes and groups referenced by lessons. The [API guide](edupage-api.md) covers transport and lookup. The [verified behavior](api-behavior.md#7-registry-tables) covers apply and removal semantics.

## Create a subject

This example uses a fictional row. Resolve any referenced identifiers from the current document.

```json
{
  "op": "add",
  "data": {
    "table": "subjects",
    "rows": [{ "name": "Disciplina Exemplo", "short": "DE" }]
  }
}
```

The service returns created IDs in `r.data`, in row order. It provides defaults for omitted fields and does not enforce unique subject abbreviations. Re-fetch the row and verify the values. Check `cdefs` for the columns the document supports. The server can silently discard unsupported fields.

## Update and remove

Updates merge fields. Array values replace the previous array. Removing a referenced subject or class can remove lessons and cards. Adding a class creates groups and divisions automatically. Use the existing groups from a fresh fetch rather than inventing IDs.

Use `op:"remove"` with `data.ids` for a verified removal. A successful update or removal can return an empty `r.tables`. Cache counters such as `ce` and `changeEvents` can change independently of the affected fields. Verify the result by reading the data again.

Teacher accounts are managed in the EduPage interface. A timetable row created by the accessor does not by itself provision access to EduPage. Registry scope across documents remains unverified.
