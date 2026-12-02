---
name: edupage-browser
description: Act inside the operator's real, logged-in EduPage timetable editor (Chrome) from the terminal — read data, inject the tools panel, capture what the UI sends, prove a write on disposable rows, test panel changes and take screenshots. Use whenever a task needs the live EduPage page, the ttdoc accessor, or a browser test of src/edupage-tools.browser.js.
---

# Driving the live EduPage tab (CDP)

General method (how to choose a browser path, shared safety rules, CDP setup, sandbox
workaround): global skill **`browser-control`**. This skill adds what is specific to EduPage.
`tools/cdp/cdp.mjs` is this repo's copy of that skill's script with EduPage defaults
(`--tab` = `online\.php`, `--attach <inputId>=…` inside the tools panel, `--clip panel`).

The working path is **not** an MCP browser and not a fresh Playwright browser (those have no
EduPage session). It is a direct Chrome DevTools Protocol connection to the Chrome the
operator already uses, attached to the open editor tab
(`https://<school>.edupage.org/timetable/online.php?ttgpid=…`). Code runs **inside the page**,
so cookies and `__gsh` just work.

Tool: `node tools/cdp/cdp.mjs` (Node ≥ 22, no dependencies). Helpers in `tools/cdp/snippets/`.
Every option: `node tools/cdp/cdp.mjs --help`.

## 1. Connect

```bash
node tools/cdp/cdp.mjs --list                      # pages; the editor must be there
node tools/cdp/cdp.mjs --expr 'location.href'      # smoke test
```

Endpoint discovery: `$CDP_WS` → `http://127.0.0.1:9222/json/version` → the default profile's
`DevToolsActivePort` file. When it fails, the script prints why (exit 2):

| Symptom | Cause | Fix |
|---|---|---|
| `Permission denied reading …DevToolsActivePort` | your sandbox | read the file outside the sandbox (or ask the operator to `cat` it) and `export CDP_WS=ws://127.0.0.1:<line1><line2>` |
| `TIMEOUT` / hangs on first call | Chrome shows **"Allow remote debugging?"** for a new connection | ask the operator to click Allow, then retry once |
| `TIMEOUT` mid-session | an `alert`/`confirm` is open in the tab, or the tab is busy | ask the operator to close it |
| `no open page matches` | editor not open / different URL | `--list`, then `--tab <regex>` |
| `/json/version` 404 | Chrome uses chrome://inspect remote debugging (no HTTP list) | normal — the file/`CDP_WS` path is used |

Never retry blindly in a loop: one retry after the operator acts, otherwise stop and report.

## 2. Read (always first, always safe)

```bash
node tools/cdp/cdp.mjs --pre tools/cdp/snippets/accessor.js \
  --expr 'window.__ttx.fetch({globals:["tt_name"], teachers:["id","short","name"]})'
```

`__ttx.send(desc)` throws on any `{e: …}` response. Before any write, print the document name:
**the ttgpid changes every time the operator reopens the timetable**, and the operator moves
between documents ("Horarios 2026-2", "Horarios 2027-1"). Writing to the wrong document is the
most likely real-world mistake — say which document you are about to touch.

Unknown fields: ask for many candidate names in `needed_part`; the response's `cdefs` lists the
real columns (with types and Portuguese labels), `needed_combos` returns enum values.
Unknown tables/ops: search the client bundle from inside the page
(`fetch('/global/pics/js/bundles/bundle_ttonline.min.js?v=…')` then `indexOf`) — that is how
`op:"remove"` and `cardrelationships` were found. Avoid huge regexes on the bundle (slow);
use `indexOf` + `slice`.

## 3. Learn a payload from the UI (best evidence)

```bash
node tools/cdp/cdp.mjs --pre tools/cdp/snippets/recorder.js --expr '"recording"'
# ask the operator: "do X once in the EduPage screen and tell me when done"
node tools/cdp/cdp.mjs --expr 'window.__eduWatch.calls'
```

Ask the operator before relying on guesses. A page reload removes the recorder (install again).

## 4. Prove a write before using it on real data

Use **disposable rows** you create in the same run and delete at the end, never real rows:
`probe-*` subject, `PRB-*` class (cascades its own groups), `Sala Probe *` room, lessons of that
probe class with no teacher and no room, a relation with empty `teacherids`. Pattern:

1. read counts/rows → 2. add probe rows → 3. the write under test → 4. re-fetch and diff
**every** field (not just the one you changed) → 5. remove probe rows in a `finally` →
6. re-read counts and compare with step 1.

Writes on real rows only after the operator approved the exact change (AGENTS.md rule 1), with a
before-state backup, a re-fetch verify and an undo path. The panel already does this — prefer
adding a panel tool over ad-hoc writes (skill `edupage-tools-panel`).

## 5. Test the tools panel

```bash
node tools/cdp/cdp.mjs --pre src/edupage-tools.browser.js --wait 3000 --expr 'window.__eduTools.version'
node tools/cdp/cdp.mjs --attach fileDist="csv/A.csv,csv/B.csv" --wait 6000 \
  --expr 'window.__eduTools.state.subjectPlan.toCreate.length'
node tools/cdp/cdp.mjs --expr '1' --shot /tmp/panel.png --clip panel   # then look at the PNG
```

- Bump `VERSION` on every change; the script refuses to reinstall the same version.
- Re-injecting **replaces** the panel and loses its state (loaded CSVs, plans, backups, undo).
  Tell the operator before re-injecting if they were mid-task.
- Click panel buttons from code via the shadow root:
  `document.getElementById('edu-tools-host').shadowRoot.querySelector('[data-action="tab:prefs"]').click()`.
- File inputs: `--attach <inputId>=path[,path]` (ids: `fileDist`, `fileRooms`,
  `fileSubjectRooms`, `filePrefs`).
- Loading a file runs the read-only comparison; **never click a primary (amber) button or
  "Confirmar" in a test** — those write. Read `state.*Plan` instead.
- Look at the screenshot. "It works" means: right numbers in the KPIs, nothing overflowing,
  no stray buttons.

## 6. Things that broke before

- `window.confirm`/`prompt` are blocked by the EduPage page → silent no-ops. Use in-panel confirms.
- A success envelope proves nothing: unknown ids, bad bitmasks, rooms outside the pool are
  dropped/coerced silently, and **`teacherids`/`subjectid` with only unknown ids delete the lesson**.
- `remove subjects` / `remove classes` delete every lesson using them.
- Long expressions: pass them with `--eval file.js`, not giant shell strings; feed files with
  `--attach` (base64 inside), not string interpolation.
- Background tabs (`admin.php`) may never answer — always target `online.php`.
- The operator may edit in the UI while you work; re-read before writing, never act on a stale plan.

Details of every proven behavior: `docs/api-behavior.md`.
